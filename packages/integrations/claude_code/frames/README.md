# Claude Code — data reference

Workflow defaults in this reference apply only when the deployment sets
`workflows.enabled: true` in `noemata.json` (default `false`; setup offers
`true`). Sync instances never schedule. Workflow overlays that you commit can
disable individual rules or configure the site-specific opt-ins.

Recommendation workflows attach `recommend: { title, body, name?, where?, attributes? }`
to a detection, optionally with alert lifecycle settings. Events use
`noemata.detection.<kind>`; recommendation attributes enrich the same event.
Use `emit.log.body` for custom event bodies and `recommend.body` for advice.
Detector `emit` and `alert.emit` independently replace or disable their defaults.
Identity-change properties use `change: { name, of, from, to }`.

This pack turns [Claude Code](https://www.anthropic.com/claude-code)'s
telemetry into a queryable semantic layer plus a set of dashboards. This
document is the reference for **what data exists and how to query it** — every
table, scalar, and coverage figure below was verified against a live ingest.
Setup, environment variables, and privacy gates live in
[INTEGRATION.md](INTEGRATION.md).

## Where the data comes from

Two channels produce four sources:

| Source          | Physical table     | Discriminator                                        | Sees                                                            |
| --------------- | ------------------ | ---------------------------------------------------- | --------------------------------------------------------------- |
| **Metrics**     | `otel_metrics_sum` | `ServiceName = 'claude-code'`                        | Every process with telemetry on (incl. spawn noise)             |
| **Events**      | `otel_logs`        | `ScopeName = 'com.anthropic.claude_code.events'`     | Every process with telemetry on                                 |
| **Spans**       | `otel_traces`      | `ServiceName = 'claude-code'`                        | Processes with the traces exporter on (the integration sets it) |
| **Transcripts** | `otel_logs`        | `ScopeName = 'com.anthropic.claude_code.transcript'` | Only machines a Noemata collector tails                         |

1. **Native OTLP** — Claude Code's built-in exporter. Metrics, event logs, and
   spans use Claude Code's default `service.name = 'claude-code'`. Commands
   launched by Claude Code inherit the settings `env`, so Noemata leaves
   `OTEL_SERVICE_NAME` unset. The integration install removes the `claude-code` value written
   by earlier versions and preserves a different user value.
   Metrics are sums exported every ~10 s (Noemata sets
   `OTEL_METRIC_EXPORT_INTERVAL`) with delta aggregation temporality, so every
   counter on `metrics_sum` declares `temporality: "delta"` and lowers to a
   single `sumIf`.
2. **Filelog transcripts** — the collector tails
   `~/.claude/projects/<workspace>/<session>.jsonl`, the on-disk session
   transcripts Claude Code always writes (even with telemetry off). Each line
   becomes an `otel_logs` row with the same `service.name`, the transcript
   scope, and the shared keys normalized to the native events' vocabulary
   (`sessionId → session.id`, `requestId → request_id`, `promptId → prompt.id`,
   `version → app.version`, `entrypoint → app.entrypoint`,
   `toolUseID → tool_use_id`, `retryAttempt → attempt`,
   `apiErrorStatus → status_code`; `model` lifted out of the nested `message`
   blob). Transcript-unique fields keep their on-disk JSONL names. Under
   `redact_content` this stream is allowlisted down to structure — no `message`,
   `toolUseResult`, `attachment`, titles or `Body`, with `role`, `stop_reason`,
   `message.id` and `usage.*` lifted out of `message` first.
   Transcript tailing accepts complete JSONL records up to 4 MiB and waits for
   the terminating newline before parsing; a larger individual record is not
   ingested.

One `otel_logs` table therefore carries two streams, told apart by scope
(`IsEvent` / `IsTranscript` on the logs view). `EventName` is populated on
both — the event's `event.name` for native events, `transcript.<type>` for
transcript lines.

**Coverage is a ladder, not a set.** Distinct sessions over a 7-day window:
metrics 832 (`session.count` counts spawns) ⊃ events 205 (lifecycle events
fire on token-less spawns too) ⊃ token-spending 54 ≈ spans 54. Transcripts sit
on a different axis: 61 sessions (52 conversational), covering only
collector-local machines, while OTLP arrives from every surface (CLI, desktop,
VS Code, SDK). **No single source is the session universe** — treat each as a
facet, and reconcile with the transcript-led rollup in
[Join spine](#join-spine).

## The views

Three base views extend the `@opentelemetry/views/*` semantic layer:

| View                         | Physical table     | Extends                            | Time column |
| ---------------------------- | ------------------ | ---------------------------------- | ----------- |
| `@claude_code/views/logs`    | `otel_logs`        | `@opentelemetry/views/logs`        | `Timestamp` |
| `@claude_code/views/metrics` | `otel_metrics_sum` | `@opentelemetry/views/metrics_sum` | `TimeUnix`  |
| `@claude_code/views/spans`   | `otel_traces`      | `@opentelemetry/views/traces`      | `Timestamp` |

The `@claude_code` frame imports the tables its pages, workflows, and
resources read from the three views. Queries can address those tables by name.
Frame queries bind the page's time range. `{Name:Type}` placeholders resolve
from context, including route parameters and state.

**Each view declares one table per stream** — a stated grain, an identity key,
a source predicate, and its own scoped scalars. Query the stream, not the raw
signal: `from: "tool_executions"`, not `from: "logs"` plus
`where EventName = 'tool_result'`. Stream predicates are native equality on
`ScopeName` / `EventName` / `MetricName` / `SpanName`, so they stay
projection-eligible. `EventName` is the physical column the collector
populates; the `@opentelemetry/views/logs` scalar that falls back to
`LogAttributes['event.name']` is `EventLabel`, and a stream `where` naming it
decompresses the attribute map of every row in the window.

Scalars belong to the stream that owns them — `HookName` exists on
`hook_executions`, not on every log row. Only cross-stream identity and
context lives at the import level, available on every table of that view:

| View          | Shared scalars                                                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **logs**      | `IsEvent`, `IsTranscript`, `SessionId`, `InstallationId`, `UserEmail`, `UserAccountId`, `OrganizationId`, `Repository`, `Model`, `ModelFamily`, `PromptId`, `RequestId`, `AppVersion`, `TerminalType`, `Entrypoint`                                                                              |
| **metrics**   | `SessionId`, `InstallationId`, `UserEmail`, `UserAccountId`, `OrganizationId`, `Model`, `ModelFamily`, `Effort`, `QuerySource`, `RequestClass`, `SkillName`, `McpServerName`, `McpToolName`, `AgentName`, `AppVersion`, `Entrypoint`, `TerminalType`; `SessionCount`, `UserCount`, `CostPerMTok` |
| **spans**     | `SessionId`, `InstallationId`, `UserEmail`, `UserAccountId`, `OrganizationId`, `Model`, `ModelFamily`, `AppVersion`, `Entrypoint`, `TerminalType`; `SpanSessionCount`                                                                                                                            |
| **all three** | `Surface`, `SurfaceVersion`, `DeploymentMode`, `LastActive`, and the display-label family `ModelLabel` / `UserLabel` / `EntrypointLabel`                                                                                                                                                         |

`Effort`, `QuerySource`/`RequestClass`, and the attribution dims
(`SkillName`, `McpServerName`, `McpToolName`, `AgentName`) are view-wide on
metrics but stream-scoped on logs (`llm_requests`, `api_errors`, `responses`,
`messages`). On metric datapoints `RequestClass` is `''` where no
`query_source` was recorded — a real share of cost/token rows, not an error.

**Reach for a `*Label` before writing a `coalesce`.** Every dimension whose
empty string carries a meaning has a label scalar that spells the meaning out
once: `AgentLabel` = `main loop`; `subagent_runs` uses `SubagentLabel` =
`unknown`. `SkillLabel` = `direct`, `McpServerLabel` =
`none`, `RequestClassLabel` = `unattributed`, `EffortLabel` = `unset`,
`HookLabel` = `(unnamed)`, `SessionLabel` = `Session <first 8 characters of
the ID>`, and
`ModelLabel` / `UserLabel` / `EntrypointLabel` = `unknown`. `ModelLabel` also
strips the `claude-` prefix. A panel that re-derives one of these inline is
asserting a second, silently different vocabulary for the same absence.

**List sessions from `sessions`, not `transcripts`.** `sessions` holds every
transcript row plus the native `user_prompt` and `api_request` events, so a
session without a collected transcript is listed and one that only started is
not. `SessionLabel`, `SessionWorkspace`, `SessionBranch`, `SessionEntrypoint`
and `MessageCount` are the per-session forms a session row needs; title,
workspace, branch and messages come only from transcript rows. Show
`TranscriptMessageCount`, which is null without transcript rows, instead of
`MessageCount`, which is 0. `ConversationState` is `not_collected`, `redacted`
or `available`.

**Only message lines carry `entrypoint` and `cwd` on `transcripts`.** `user`,
`assistant`, `attachment` and `system` lines have both. Bookkeeping lines
(`last-prompt`, `agent-name`, `custom-title`, `pr-link`, `bridge-session`,
`cost-state`, `queue-operation`, `mode`, …) have neither. The Sessions page's
per-bucket chart filters on `Entrypoint != ''` for every breakdown. This keeps
bookkeeping-only rows from adding sessions under `unknown` or to the total;
the `By workspace` breakdown uses the same filter.

**Counting scalars are named for the stream they count**, because the same
question has a different answer per signal: `EventSessionCount`, `SpanSessionCount`,
`TranscriptSessionCount`, and metrics' `SessionCount` / `ActiveSessionCount`. A query
selects the one belonging to the table it reads; reaching across views is how a
panel ends up comparing spawns against conversations.

**`Surface` is the host app, `Entrypoint` is how it was launched.**
`claude.surface`, `claude.app.version` and `claude.deployment_mode` are
resource attributes on all three signals, so `SurfaceVersion` is the desktop or
extension build while `AppVersion` is the Claude Code version inside it — two
different numbers, both wanted in a version-regression cut. `DeploymentMode`
separates first-party (`1p`) from Bedrock/Vertex deployments.

**`Model` is a SKU; `ModelFamily` is not.** Group by `ModelFamily` (`opus-5`,
`haiku-4-5`) whenever the question is "which model", and reach for `Model` only
when the SKU carries the finding — it is what separates `claude-opus-5` from
`claude-opus-5[1m]`, which are priced differently. **Events flatten that
distinction**: `claude-opus-5[1m]` reaches metrics and spans but never
`llm_requests`, so a per-SKU cost panel must read metrics (widest coverage — no
traces beta needed) or spans, never events. Measured over 16 days the 1m SKU is
1.1% of spend, so the events-side flattening distorts a per-_family_ panel
negligibly and a per-SKU one completely.

Inherited on top of that: physical columns (`Timestamp`/`TimeUnix`,
`ServiceName`, `ScopeName`, `EventName`, `TraceId`, `SpanId`, `ParentSpanId`,
`SpanName`, `StatusCode`, `MetricName`, `Value`) plus the OTel views' own
scalars — `IsError`, `LogCount` (logs); `DurationMs`, `DurationP50`/`P90`/
`P95`/`P99`, `Throughput`, `ErrorRate` (spans); `Sum`, `Rate`, `Delta`
(metrics).

## Entities

An entity is an identity that appears across streams — the things the data is
_about_. The identity keys double as the join spine (below); every entity is a
breakdown dimension on the streams that reference it, whether or not it has a
surface of its own. "Shipped surface" is what this pack renders **today**:
`frame` = a routed page, `peek` = the drawer opened from rows, `panel` = a
dedicated table or panel on a hub section, `dimension` = breakdown/facet only.

| Entity           | Identity                               | Facts live in                                                                                                      | Shipped surface                                                                                                                                          |
| ---------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Session**      | `SessionId`                            | every stream; titles/slug/git context on `transcripts`, spend on metrics                                           | frames `sessions` + `sessions/{SessionId}` + unified peek                                                                                                |
| **User**         | `UserEmail` (route)                    | every native signal (`UserAccountId`, `OrganizationId` alongside), and transcripts since the collector stamps them | frames `users` + `users/{UserEmail}` + Work leaderboard                                                                                                  |
| **Installation** | `InstallationId`                       | every native signal; transcripts when the collector adds identity fields                                           | dimension; detection records appear on a user page when `UserEmail` is available                                                                         |
| **Model**        | `ModelFamily` (SKU: `Model`)           | `llm_requests`, metrics, `subagent_runs` (`FinalModel`/`WorkerFamily`), `messages`                                 | dimension (cost/usage breakdowns, per-session models table)                                                                                              |
| **Tool**         | `ToolName`                             | `tool_executions`/`tool_decisions`/`tool_definitions` (events), `tool_spans`, `code_edits`                         | frames `tools` + `tools/{ToolName}`                                                                                                                      |
| **MCP server**   | `McpServerName` (every stream)         | `mcp_connections`, `tool_executions`, `tool_spans`, attribution on `llm_requests` + metrics                        | frames `mcp/servers` + `mcp/servers/{McpServerName}`                                                                                                     |
| **MCP tool**     | `McpToolName`                          | `tool_executions`, `tool_spans`, attribution                                                                       | frames under `mcp/servers/{McpServerName}/tools`                                                                                                         |
| **Skill**        | `SkillName`                            | `tool_spans` (see limits — `skill_activations` is often empty), attribution on `llm_requests` + metrics            | frames `skills` + `skills/{SkillName}` + usage breakdown arm                                                                                             |
| **Agent**        | `AgentName` (every stream)             | `subagent_runs`, attribution, `tool_spans`, `RequestClass = 'agent'`                                               | frames `agents` + `agents/{AgentName}` + Usage class arm                                                                                                 |
| **Workspace**    | `Workspace` / `Worktree`               | **transcripts only** — no cwd on metrics/events/spans; spend attributes via session join                           | dimension — the Work section dropped the per-workspace panel                                                                                             |
| **Repository**   | `Repository` (`owner/name`)            | metrics and events from Claude Code 2.1.269 or later, with `OTEL_METRICS_INCLUDE_REPOSITORY` set by the install    | Cost panels; `unknown` when absent. Claude Code reads the Git remote once per process, so a session that changes repositories keeps the first repository |
| **Branch**       | `GitBranch`                            | transcripts only                                                                                                   | session facts only                                                                                                                                       |
| **PR**           | `PrNumber` + `PrRepository`            | `session_prs` (roster + URL); `pull_requests` metric (count only)                                                  | panel on Work (external links) + outcome badges                                                                                                          |
| **Hook**         | `HookName` (= `<HookEvent>:<Matcher>`) | `hook_executions`, `hook_registrations`                                                                            | frames `hooks` + `hooks/{HookName}`                                                                                                                      |
| **Plugin**       | `PluginName`                           | `plugin_loads` (version, marketplace, capability counts)                                                           | stream only — no surface yet                                                                                                                             |
| **Entrypoint**   | `Entrypoint`                           | everywhere                                                                                                         | dimension + via-badge                                                                                                                                    |
| **Surface**      | `Surface` (metrics), `TerminalType`    | native signals                                                                                                     | dimension                                                                                                                                                |
| **Version**      | `AppVersion`                           | everywhere                                                                                                         | dimension                                                                                                                                                |
| **Organization** | `OrganizationId`                       | every native signal                                                                                                | dimension                                                                                                                                                |

Not entities, deliberately: an **API request** (`RequestId`) and an
**interaction** (`PromptId`) are stream grains with drawers, not nouns with
pages; an **error** has no stable identity (digest by kind × error-string
prefix); a **commit** is a count with no hash. Entities with data but no
surface (plugins) and entities whose page tier is still design-stage (models)
are listed so the gap is visible — see
`dev-docs/claude-code-semantic-layer.md` §2 for the target tiers.

## Event streams

`events` (`IsEvent`) carries `EventSessionCount`, `LastActive`, and `SessionOrder` — the blessed sort key, ordering
rows by `(EventTimestamp, EventSequence)` — plus its two parts and the `EventCount`
count. **Order by `SessionOrder`, not by either part alone.** `EventTimestamp`
(the event's own `event.timestamp`) is not a total order: 26% of adjacent event
pairs share an identical one, so ordering by it leaves a quarter of the stream
arbitrarily arranged. `EventSequence` is per-process, not per-session — it
resets to zero when a resumed session starts a new process (measured: 347
resets across 283 of 1,456 sessions in 16 days), so it cannot carry the
ordering by itself either. Together they do: the timestamp orders across
processes, the counter breaks ties within one. What `SessionOrder` does **not**
give you is a monotonic turn counter — after a resume the sequence still
restarts, so `row_number()` over it numbers each process's turns, not the
session's. It also carries the cross-stream
reliability measures — `ApiErrorCount`, `EventToolCallCount`, `EventToolFailureCount`,
`EventToolFailureRate`, `HookErrorCount`, `McpConnectionFailureCount` — each
carrying its own `EventName` discriminator, so a panel wanting several reads one
scan instead of one per stream (those streams interleave in the same
granules, so per-stream scans read strictly more). The two tool counts take an
`Event` prefix because `tool_executions` already owns `ToolCallCount` /
`ToolFailureCount`, and a union scalar reusing a child's name collides with any
frame aliasing it. Every event row carries the shared
identity set plus `PromptId` (~100%). Each stream below filters `events` by
`EventName`.

| Stream               | `EventName`                          | Grain · key                                              | Scoped scalars                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | ------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request_events`     | `api_request`, `compaction`          | one API call or compaction, the source of `llm_requests` | `AgentId`, `PromptTokens` (input + cache reads + cache writes), `ApiCacheWrite5mTokens`, `ApiCacheWrite1hTokens`, `IsConversationRequest` (main conversation or subagent), `InputTokenPrice`, `CacheReadPriceRatio`, `ApiInputCost`, `ApiCacheWriteCost`, `ApiCacheReadCost`, `ApiOutputCost`                                                                                                                                                                                                                                               |
| `llm_requests`       | `api_request`                        | one Messages API call · `RequestId`                      | `ApiCost`, `CostUsdMicros`, `ApiInputTokens`, `ApiOutputTokens`, `ApiCacheReadTokens`, `ApiCacheCreationTokens`, `Effort`, `QuerySource`, `RequestClass`, `Speed`, `DurationMs`, `ClientRequestId`, `AgentName`, `SkillName`, `McpServerName`, `McpToolName`, the `*Label` forms of each; `ApiRequestCount`, `ApiCostTotal`, `ApiInputCostTotal`, `ApiCacheWriteCostTotal`, `ApiCacheReadCostTotal`, `ApiOutputCostTotal`, `ApiTokensTotal`, `ApiDurationP50`, `ApiDurationP95`, `OutputTokensPerSecond`, `ApiSeconds`, `PeakContextTokens` |
| `api_errors`         | `api_error`, `api_retries_exhausted` | one failed call / exhausted retry chain                  | `ErrorKind`, `ApiStatusCode`, `ErrorMessage`, `Attempt`, `TotalAttempts`, `TotalRetryDurationMs`, `QuerySource`, `DurationMs`; `ApiErrorCount` (from `events`)                                                                                                                                                                                                                                                                                                                                                                              |
| `tool_executions`    | `tool_result`                        | one completed tool call · `ToolUseId`                    | `ToolName`, `McpServerName`, `McpToolName`, `ToolUseId`, `ToolSuccess`, `DurationMs`, `ToolInput`, `ToolInputHash`, `ToolInputLabel`, `ToolParameters`, `ToolInputBytes`, `ToolResultBytes`, `ErrorMessage`, `ErrorType`, `McpServerScope`, `IsMcpToolCall`; `ToolCallCount`, `ToolFailureCount`, `ToolFailureRate`, `ToolDurationP50`, `ToolDurationP95`                                                                                                                                                                                   |
| `tool_decisions`     | `tool_decision`                      | one permission decision · `ToolUseId`                    | `Decision`, `DecisionSource`, `ToolName`, `McpServerName`, `McpToolName`, `ToolUseId`, `ToolParameters`, `ToolSource`, `IsHumanDecision`; `ToolDecisionCount`, `AcceptedDecisionCount`, `RejectedDecisionCount`, `HumanDecisionCount`, `HumanRejectionCount`, `AutoAcceptShare` (config **accepts** only — config also denies)                                                                                                                                                                                                              |
| `prompts`            | `user_prompt`                        | one human prompt · `PromptId`                            | `PromptText` (gated), `PromptLength`, `MessageUuid`, `CommandName`, `CommandSource`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `responses`          | `assistant_response`                 | one assistant response · `MessageUuid`                   | `ResponseText` (gated), `ResponseLength`, `MessageUuid`, `QuerySource`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `hook_executions`    | `hook_execution_complete`            | one hook batch run                                       | `HookName`, `HookLabel`, `HookEvent`, `HookSource`, `HookDefinitions` ‡, `HookCommands` ‡, `HookDurationMs`, `HookCount`, `HookBlockingCount`, `NumSuccess`, `NumCancelled`, `NumNonBlockingError`, `ManagedOnly`, `SafeMode`; `HookRunCount`, `HookDurationP95`, `BlockedHookCount`, `HookErrorCount` (from `events`), `HookDurationTotal`                                                                                                                                                                                                 |
| `hook_registrations` | `hook_registered`                    | one hook registered at startup                           | `HookName`, `HookEvent`, `HookSource`, `HookType`, `HookMatcher`; `HookRegistrationCount`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `system_prompts` ‡   | `system_prompt`                      | **one request** · `SystemPromptHash`                     | `SystemPrompt`, `SystemPromptBody`, `SystemPromptHash`, `SystemPromptLength`, `SystemPromptTruncated`; `SystemPromptCount`, `UniqueSystemPromptCount` (over `SystemPromptBody` — see below)                                                                                                                                                                                                                                                                                                                                                 |
| `tool_definitions` ‡ | `tool`                               | one distinct tool definition · `ToolHash`                | `ToolName`, `ToolHash`, `ToolSchema`, `ToolDescription`, `ToolSchemaBytes`, `ToolSchemaTruncated`; `ToolDefinitionCount`, `UniqueToolDefinitionCount`, `ToolSchemaMaxBytes`                                                                                                                                                                                                                                                                                                                                                                 |

‡ Detailed tracing only — see [Detailed tracing](#detailed-tracing).
| `subagent_runs` | `subagent_completed` | one completed sub-agent | `AgentName`, `SubagentLabel`, `AgentSource`, `AgentTotalTokens`, `AgentToolUses`, `IsAsyncAgent`, `IsBuiltIn`, `FinalModel`, `WorkerFamily`, `ModelSwapped`, `DurationMs`; `SubagentCount`, `AgentTokens`, `AgentDurationP50`, `AgentDurationP95`, `AgentToolUseTotal` |
| `skill_activations` | `skill_activated` | one skill invocation | `SkillName`, `SkillSource`, `SkillTrigger`; `ActivationCount` |
| `mcp_connections` | `mcp_server_connection` | one server connection attempt | `McpServerName`, `McpServerFallbackName` (`server_name`), `McpConnectionStatus`, `McpTransport`, `McpServerScope`, `IsMcpPlugin`, `ErrorMessage`, `ErrorCode`, `DurationMs` (the connection lifetime on `disconnected` rows); `ConnectionCount`, `McpConnectDurationP95` (`connected` and `failed` rows only) |
| `plugin_loads` | `plugin_loaded` | one plugin load at startup | `PluginName`, `PluginVersion`, `PluginScope`, `MarketplaceName`, `EnabledVia`, `HasMcp`, `HasHooks`, `HostOwnedMcp`, `AgentPathCount`, `CommandPathCount`, `SkillPathCount`, `SafeMode` |
| `compactions` | `compaction` | one context compaction | `Trigger`, `PreTokens`, `PostTokens`, `Success`, `DurationMs` |
| `retention_sweeps` | `retention_sweep` | one local-history cleanup pass | `SweepResult`, `RetentionDays`, `UsedDefaultRetention`, `FilesPastCutoff`, `FilesRetainedFresh`, `SessionFilesDeleted`, `TranscriptsDeleted`, `ArtifactsDeleted`, `SweepErrors`; `SweepCount`, `TranscriptsSwept`, `SweepErrorTotal` |
| `lifecycle_events` | `at_mention`, `permission_mode_changed`, `auth`, `internal_error` | misc lifecycle, keyed by `EventName` | `MentionType`, `Success`, `FromMode`, `ToMode` |

Honest use:

- **Attribution is sparse by design.** `AgentName` / `SkillName` /
  `McpServerName` / `McpToolName` on `llm_requests` are set on ~25–32% of
  rows — those are the requests made _inside_ that context. Absence means the
  main loop, not missing data.
- **`SkillName` follows the most recent activation and sticks to the end of the
  turn.** It is therefore the cost of the turns a skill _governs_, not of the
  work it performs, and it over-credits a skill that activates early in a long
  turn. Measured over 16 days, 93% of skill-bearing prompts saw exactly one
  skill, so the two readings usually coincide — but say which one a panel means
  when it is spending money on the answer.
- **`ToolInput` is present on 100% of `tool_executions`**, `ToolParameters` on
  66%. An error drawer needs no transcript join for the payload.
- **`mcp_connections.McpServerName` is populated.** The scalar reads
  `mcp_server.name`, which the collector alias writes at ingest — measured 66 of
  66 connection rows over 3 days, every one also carrying the vendor's own
  `server_name`. Rows ingested before the alias landed have only `server_name`
  and have since aged out; no `coalesce` bridge is needed, and adding one would
  cost the index pruning that scopes the `mcp/servers/{McpServerName}` route.
- **Metrics carry MCP identity.** The `mcp_server.name` and `mcp_tool.name`
  attributes on token and cost datapoints hold the server and tool names (for
  example `playwright`), so the Cost tab can break cost down by MCP server.
  Per-call counts and durations come from `tool_executions` or `tool_spans`.
- **No tool dimension on metrics at all.** The token/cost datapoints carry
  `skill.name`, `agent.name`, `mcp_server.name` and `mcp_tool.name` — there is
  no `tool.name`, so tools cannot be measured in tokens or cost by any route.
- **`ToolInputHash` identifies a repeated input.** Under `redact_content` the
  collector stores `tool_input_hash`, a SHA-256 of the session ID and the tool
  input, so equal inputs have equal hashes only within one session.
  `ToolInputLabel` shows `removed by redact_content` for such a row.
- **MCP tool names are rebuilt from `tool_parameters`.** Events report the
  raw `tool_name` attribute as `mcp_tool` for every MCP call. On
  `tool_executions` and `tool_decisions`, `ToolName` is
  `mcp__<server>__<tool>`, built from the `mcp_server_name` and
  `mcp_tool_name` fields of `tool_parameters`. `McpServerName` replaces every
  character outside `a-zA-Z0-9_-` with `_`, as Claude Code does in span tool
  names, so `ToolName` matches `tool_spans.ToolName` (905 of 905 MCP calls
  over 7 days). `tool_parameters` carries these fields only when
  `OTEL_LOG_TOOL_DETAILS=1` is set. Otherwise, `ToolName` stays `mcp_tool`.
  Under `redact_content` the collector copies both fields to `mcp_server.name`
  and `mcp_tool.name` before it drops `tool_parameters`.
  `IsMcpToolCall` covers both spellings.
- **`QuerySource` is signal-dependent, not version-dependent.** One build emits
  two vocabularies at once: events and spans carry `sdk`,
  `agent:builtin:<name>`, `prompt_suggestion`, `generate_session_title`,
  `web_fetch_apply`, `web_search_tool`, `compact`, while **metric datapoints of
  the same sessions carry only `main` / `subagent` / `auxiliary`** (measured
  over 3 days: 8 distinct values on events, 3 on metrics). So a raw
  `QuerySource` breakdown is not comparable across signals. Group by
  **`RequestClass`** — the same `multiIf` on logs, metrics and spans — and keep
  raw `QuerySource` for the events-side long tail only. On spans it drops the
  `AgentName != ''` arm the other two carry, because `AgentName` is scoped to
  `tool_spans` and `RequestClass` is defined on `llm_request_spans`; a
  span-answered agent share is therefore a floor. `RequestClassLabel` exists on
  logs and metrics only, for the same reason.
- **`DecisionSource` values**: `config` (99.7%), `user_temporary`,
  `user_permanent`, `hook`, `user_reject`. Human decisions are the
  `user_`-prefixed ones — 0.46% of all decisions.
- `api_request` carries **no `attempt`** — retry chains come from
  `llm_request_spans.Attempt` or `api_errors`.
- `hook_execution_start` carries nothing `hook_execution_complete` doesn't;
  the stream uses `_complete` only. Events without a stream of their own
  (`hook_execution_start`, `tool_use_permission_decision`, …) are still
  reachable from `events` by `EventName`.
- **`tool_definitions` is deduped per process; `system_prompts` is not.**
  Claude Code emits each distinct `ToolHash` about once per session (measured:
  1,450 rows over 973 session×hash pairs), so `ToolDefinitionCount` counts sessions
  that were offered that tool, not invocations. `system_prompt` fires **per
  request** — 7,794 rows carrying 7,773 distinct hashes — because the prompt
  embeds a per-request `x-anthropic-billing-header` line, so the hash is unique
  per call and `SystemPromptCount` is a request count.
- **Do not use `SystemPromptHash` to count distinct prompts.** The hash
  includes a per-request billing header. A distinct count returned 7,773 for
  42 prompt bodies in the measured window. `UniqueSystemPromptCount` counts
  distinct `SystemPromptBody` values with the header removed. Prompt length is
  also unsuitable: the 42 bodies had 82 lengths because the header length
  varies. The hash remains the
  **join key**: `SystemPromptHash` → `llm_request_spans.SystemPromptHash` for
  the full text behind a call, `ToolHash` → the `tools` array on the same span
  for the exact schema it was offered. Spans carry no prompt text, so there is
  no honest distinct-prompt measure on `llm_request_spans` and none is defined.
  For an MCP tool, `ToolName` comes from the `name` field of the definition
  JSON, which holds the `mcp__<server>__<tool>` name.
- **`retention_sweeps` is why a transcript disappears.** Claude Code deletes
  its own local history on a `cleanupPeriodDays` schedule (`RetentionDays`, 30
  by default), and each sweep reports what it removed. It is the only record of
  a deletion that already happened, so a transcript-sourced gap is explained
  here rather than by the ClickHouse TTL — the two windows are independent.
- Never filter events by severity — they are uniformly info-level. And never
  key "all events" on `EventName != ''`: a record ingested without the
  collector's `event.name` lift has an empty `EventName` column, which the
  `events` streams read directly (measured 2026-09-14: no such events rows
  within the 30-day retention). Equality on a known name excludes them.

## Transcript streams

`transcripts` (`IsTranscript`) carries `TranscriptType`, `Cwd`, `Worktree`,
`Workspace`, `GitBranch`, `IsSidechain`, `Slug`, `OriginalTimestamp`
(the line's own `timestamp` — prefer it over ingest time), and the per-session
rollup scalars `SessionTitle` (custom title wins over AI title), `SessionLabel`,
`SessionWorkspace`, `SessionBranch`, `SessionEntrypoint`, `LastActive`,
`MessageCount` and `TranscriptSessionCount` — session-row lookups (title, git context,
message count) stay a single scan of this union stream. Each stream below
filters by `EventName = 'transcript.<type>'`, the column form of
`TranscriptType`. A `where` on `TranscriptType` reads `LogAttributes`, which
costs the scan its projection.

| Stream            | `TranscriptType`                                                                                                                | Grain · key                                         | Scoped scalars                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messages`        | `user`, `assistant`                                                                                                             | one conversation row · (`SessionId`, `MessageUuid`) | `MessageUuid`, `ParentUuid`, `MessageRole`, `MessageContent`, `StopReason`, `MessageInputTokens`, `MessageOutputTokens`, `MessageCacheReadTokens`, `Effort`, `AttributionSkill`, `AttributionMcpServer`, `AttributionMcpTool`, `ToolUseResult`, `SourceToolAssistantUuid`, `PromptSource`, `Origin`, `IsMeta`, `PermissionMode`, `IsApiErrorMessage`, `IsCompactSummary`, `ToolDenialKind`; `MessageCount` |
| `session_titles`  | `ai-title`, `custom-title`                                                                                                      | one title emission (re-emitted continuously)        | `AiTitle`, `CustomTitle`                                                                                                                                                                                                                                                                                                                                                                                   |
| `session_prs`     | `pr-link`                                                                                                                       | one PR link (dedupe by `PrNumber`)                  | `PrNumber`, `PrUrl`, `PrRepository`                                                                                                                                                                                                                                                                                                                                                                        |
| `system_notices`  | `system`                                                                                                                        | one system row                                      | `Subtype`, `Level`, `NoticeHookCount`, `HookErrors`, `HookInfos`, `HookAdditionalContext`, `PreventedContinuation`, `HasOutput`, `ToolUseId`, `NoticeStopReason`, `RetrySource`, `RetryAttempt`, `MaxRetries`, `RetryInMs`, `ErrorMessage`                                                                                                                                                                 |
| `attachments`     | `attachment`                                                                                                                    | one injected context item (skill/MCP listings)      | `Attachment`                                                                                                                                                                                                                                                                                                                                                                                               |
| `session_markers` | `last-prompt`, `mode`, `queue-operation`, `file-history-snapshot`, `frame-link`, `teleported-from`, `worktree-state`, `summary` | one lifecycle marker, keyed by `TranscriptType`     | `LastPrompt`, `LeafUuid`, `Mode`, `Operation`, `Content`, `FrameUrl`, `FrameLinkPath`, `FrameLinkTitle`                                                                                                                                                                                                                                                                                                    |

Honest use:

- **`messages` holds two shapes.** 94% of `user` rows are tool-result carriers
  (`ToolUseResult` + `SourceToolAssistantUuid`); the rest are human messages
  (`PromptId`, `PromptSource`, `Origin`, `IsMeta`, `PermissionMode`). Split by
  predicate, e.g. `ToolUseResult = ''` for human turns.
- Message-level attribution (`AttributionSkill` / `AttributionMcpServer` /
  `AttributionMcpTool`) covers ~24–29% of rows; `Effort` ~95%.
- `session_titles` is re-emitted continuously — read it with `argMax` /
  `anyIf`, never `count`. A `CustomTitle` wins over an `AiTitle`.
- The **original message time** is `LogAttributes['timestamp']`, not the row's
  ingest `Timestamp`. Order conversation feeds by it; ingest time reflects when
  the collector read the line, which diverges sharply on resume (below).
- Transcripts are the **only** source of `Cwd`/`Worktree`/`Workspace`,
  `GitBranch`, PR rosters, and session titles — no other signal carries them.
- **Group by `Workspace`, never by the basename of `Cwd`.** `Cwd` is wherever
  the session happened to be, which is often a subdirectory of the tree it was
  working in, so its basename both splits one workspace across many names and
  merges unrelated ones under a shared child name. Measured over 16 days: `w0`
  was the basename of 11 different directories (26.5k rows) and `frames` of 19.
  `Worktree` is the `…/worktrees/<name>` segment (`''` when the path carries
  none); `Workspace` is that name, falling back to the **last two** path
  segments — which collapses a worktree's subdirectories onto one label and
  keeps `pool-b3/w0` distinct from `pool-mg3/w0`.
- **`Workspace` is a label, not an identity.** Two segments is short enough for
  a legend (≤39 chars measured) but not unique: sessions that `cd` into the
  same-named subdirectory of different trees still share one — measured 0.18%
  of transcript rows, all `@frames/@<pack>` paths. When a grouping has to be
  exact, group by `Cwd`.
- **`InstallationId` identifies a Claude Code installation.** It comes from
  Claude Code's `user.id`, a random ID stored in `~/.claude.json` or
  `CLAUDE_CONFIG_DIR`. A Claude apps gateway places the identity provider's
  subject in `user.id`. `UserEmail` identifies a person for OAuth sign-ins,
  cloud sessions, and gateways. API key, `apiKeyHelper`, Bedrock, Vertex, and
  Foundry authentication provide no person identity.
- **Transcript identity fields come from the collector.** When Noemata writes
  the collector configuration, the integration adds `InstallationId`, `UserEmail`, and `OrganizationId` from
  `~/.claude.json`. Claude Code's transcript JSONL does not contain these
  fields. The pack does not ingest transcripts from external collectors. Older
  transcript rows may have empty identity fields. Managed settings with
  `forceLoginMethod: "gateway"` make the collector configuration omit transcript identity fields.
  Claude Code stores the gateway identity in its credential store.
  `~/.claude.json` may still contain an earlier claude.ai account. Use native
  signal records when transcript identity is empty.
- **Email addresses in transcript content are not identity.** Measured across
  120 recent transcript files, 466 occur inside
  `message.content[].input.command` and a few hundred more in message bodies,
  tool stdout and file contents — whatever address a command or file happened to
  contain (`git config user.email`, a `Co-Authored-By:` trailer), not the
  session's owner. They are content, so `redact_content` removes them, and
  reaching them means a regex over bodies. **Do not mine them for attribution**
  — the stamped `UserEmail` above is the only honest source.

## Span streams

The integration enables the traces exporter for the processes it configures
(see INTEGRATION.md); sessions from machines or surfaces it doesn't reach may
carry no spans, so events remain the coverage floor. Each stream filters
`traces` by `SpanName`, and inherits `DurationMs` and the duration quantiles
from the OTel traces view.

| Stream                 | `SpanName`                         | Grain · key                                  | Scoped scalars                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ---------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `interaction_spans`    | `claude_code.interaction`          | one prompt→response cycle · `TraceId` (root) | `InteractionDurationMs`, `InteractionSeq`, `PromptText` (gated), `PromptLength`; `InteractionCount`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `llm_request_spans`    | `claude_code.llm_request`          | one API call · `RequestId`                   | `RequestId`, `ClientRequestId`, `TtftMs`, `Attempt`, `IsRetry`, `IsFailure`, `ErrorMessage`, `ApiStatusCode`, `StopReason`, `Speed`, `LlmContext`, `SpanInputTokens`, `SpanOutputTokens`, `SpanCacheReadTokens`, `SpanCacheCreationTokens`, `AgentId`, `ParentAgentId`, `GenAiSystem`, `GenAiRequestModel`, `GenAiResponseId`, `FinishReasons`, and ‡ `QuerySource`, `SystemPromptHash`, `SystemPromptLength`, `SystemPromptPreview`, `UserSystemPrompt`, `NewContext`, `NewContextMessages`, `NewContextTruncated`, `NewContextOriginalLength`, `SystemReminders`, `SystemReminderCount`, `SystemRemindersTruncated`, `SystemRemindersOriginalLength`, `UserSystemPromptTruncated`, `ModelOutput`, `ModelOutputTruncated`, `HasToolCall`, `ToolsOffered`, `ToolsCount`, ‡ `RequestClass`; `LlmRequestCount`, `LlmFailureCount`, `LlmFailureRate`, `RetryRate`, `TtftP50`, `TtftP95`, ‡ `ToolCallShare`, `ToolsCountP50`, `SystemPromptLengthP50` |
| `tool_spans`           | `claude_code.tool`                 | one tool dispatch · `ToolUseId`              | `ToolName`, `ToolUseId`, `GenAiToolCallId`, `IsMcpTool`, `McpServerName`, `McpToolName`, `ToolFilePath`, `ToolCommand`, `SkillName`, `AgentName`, `AgentId`, `ParentAgentId`, and ‡ `ToolInput`, `ToolResult`; `ToolCallCount`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `tool_execution_spans` | `claude_code.tool.execution`       | inner execution phase · `ToolUseId`          | `ToolUseId`, `IsFailure`, `ErrorMessage`; `ToolExecutionCount`, `ExecutionFailureCount`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `approval_waits`       | `claude_code.tool.blocked_on_user` | one permission wait (child of a tool span)   | `Decision`, `DecisionSource`; `BlockedCount`, `BlockedSeconds`, `ApprovalWaitP50`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `hook_spans` ‡         | `claude_code.hook`                 | one hook batch run (sibling of a tool span)  | `HookEvent`, `HookName`, `HookDefinitions`, `HookCommands`, `HookCount`, `NumSuccess`, `NumBlocking`, `NumNonBlockingError`, `NumCancelled`, `IsBlocking`, `IsFailure`; `HookSpanCount`, `HookBlockCount`, `HookFailureCount`, `HookBlockRate`, `HookFailureRate`, `HookSpanSeconds`, `HookSpanDurationP50`, `HookSpanDurationP95`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

‡ Detailed tracing only — see [Detailed tracing](#detailed-tracing).

Hierarchy: `interaction → llm_request → tool → tool.execution + blocked_on_user`.
`hook` spans hang off the **interaction**, not the tool they guard — a
`PreToolUse` hook is the tool span's older sibling, so correlate them by time
or by `hook_name`'s tool suffix, never by parentage.
Interaction spans are parentless roots, so one trace ≈ one interaction;
`LlmContext = 'standalone'` (2%) calls root their own traces —
`interaction` 66%, `tool` 32% for the rest.

Honest use:

- **`tool_spans.AgentName` is live but sparse.** It maps to
  `SpanAttributes['agent.name']`, which the collector now aliases from the
  vendor's `subagent_type` — measured 46 of 8,427 tool spans over 3 days, i.e.
  only the spans dispatched inside a sub-agent. Absence means the main loop.
  For a per-agent total, read `subagent_runs` or metrics: they see every run,
  not only the ones that dispatched a tool.
- **`tool_spans` is the only place real MCP names exist** —
  `mcp__<server>__<tool>`, parsed into `McpServerName` / `McpToolName`.
  Coverage of the detail attributes: `ToolFilePath` 33%, `ToolCommand` 58%,
  `AgentId` 38%, `SkillName` 2%.
- `tool_execution_spans` carry **no `ToolName`** — join to the parent tool span
  on `ToolUseId`. 13% of tool failures exist only here (events under-report).
- **Other services can link to `tool_execution_spans`.** Claude Code sets
  `TRACEPARENT` for a Bash command to its `claude_code.tool.execution` span.
  A program that starts a separate trace and links its root span to that
  context, such as `@noemata/vitest-instrumentation`, records the tool span in
  `Links.SpanId`. The session frame's `linked_spans` table reads
  `@opentelemetry/views/traces` across services with `disable_auto_scope`. It
  selects spans whose `Links.SpanId` contains a tool execution span ID and
  whose start time falls between the session's first tool execution and one
  hour after its last. The extra hour includes programs a command started in
  the background. `ToolExecutionSpanId` contains the first matching link. On
  2026-11-24, a 4.5-hour session with 539 tool executions and one linked
  `vitest run` span took 0.26–0.45 s and read 3.5M rows when the session filter
  used the stored `session.id` column. With the attribute-map filter, a warm
  query took 0.7 s.
- **`approval_waits` fire on every tool call**, not just prompted ones — 85%
  are under 100 ms, so a raw sum measures idle time, not friction.
  `Decision` is `'unknown'` for auto-approved calls and `DecisionSource` is
  `'unknown'` on 100% of observed spans, and the spans
  carry no tool keys. Who decided and about what is **events-side**
  (`tool_decisions`); the span truth is the wait duration, and the honest
  headline is `ApprovalWaitP50` (median over waits ≥ 2 s).

## Detailed tracing

A deeper tier on top of the traces beta, enabled by `ENABLE_BETA_TRACING_DETAILED`
**plus** `BETA_TRACING_ENDPOINT` (see
[INTEGRATION.md](INTEGRATION.md#detailed-tracing-beta) for the setup and its
caveats — notably that it reroutes the whole log and span stream to that
endpoint). Everything marked ‡ above is absent without it. It adds:

| Addition                                                                                                     | Where                           | Also needs              |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------- | ----------------------- |
| `hook_spans` — the `claude_code.hook` span                                                                   | new span stream                 | —                       |
| `HookDefinitions` / `HookCommands` — the hook config that ran                                                | `hook_spans`, `hook_executions` | `OTEL_LOG_TOOL_DETAILS` |
| `ToolsOffered` / `ToolsCount` — the tool roster offered to a call, as `[{name, hash}]`                       | `llm_request_spans`             | —                       |
| `SystemPromptHash` / `SystemPromptLength`                                                                    | `llm_request_spans`             | —                       |
| `tool_definitions` — the full JSON schema behind each `hash`                                                 | new event stream                | —                       |
| `system_prompts` — the full prompt behind each hash                                                          | new event stream                | `OTEL_LOG_USER_PROMPTS` |
| `SystemPromptPreview` (first 500 chars), `UserSystemPrompt` (caller-supplied, once per session)              | `llm_request_spans`             | `OTEL_LOG_USER_PROMPTS` |
| `NewContext` / `NewContextMessages`, `SystemReminders` / `SystemReminderCount`, `ModelOutput`, `HasToolCall` | `llm_request_spans`             | `OTEL_LOG_USER_PROMPTS` |
| `ToolInput`                                                                                                  | `tool_spans`                    | `OTEL_LOG_TOOL_DETAILS` |
| `ToolResult`                                                                                                 | `tool_spans`                    | `OTEL_LOG_TOOL_CONTENT` |

Honest use:

- **`NewContext` is a delta, not a transcript.** It holds only what entered the
  conversation since the previous call in the same `QuerySource` — the user
  turn, or the tool results that triggered this one — with system reminders
  split out into `SystemReminders`. Reconstructing a full conversation is still
  a transcript job.
- **`ModelOutput` is empty when the turn ended in a tool call**; check
  `HasToolCall` before reading absence as a failure. Auxiliary calls
  (`QuerySource = 'generate_session_title'`, …) put their raw JSON reply here.
- **`ToolInput` / `ToolResult` are stored with their `[TOOL INPUT: <tool>]`
  header line stripped** by the view; the raw attributes keep it.
- **Everything content-bearing truncates at 60 KB** (`CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH`),
  with a `[TRUNCATED …]` marker appended and a `*_truncated` /
  `*_original_length` attribute pair on the span. Only the `*_truncated` flags
  the views expose (`SystemPromptTruncated`, `ToolSchemaTruncated`) are scoped;
  the rest are reachable raw from `SpanAttributes`.
- **The tier is per-process, not per-session.** A session that starts before
  the settings change, or runs on a surface the integration didn't configure,
  is simply missing the ‡ fields — so gate panels on emptiness rather than
  assuming a uniform window.

## Metric streams

Counters read the exporter's non-nullable `Value` column and declare
`nullable: false`. Their delta samples need no monotonicity guarantee.

Each stream filters `metrics_sum` by `MetricName` and scopes exactly the
datapoint attributes that metric carries. **Measures live at the view level**
(every aggregate below the table is on `metrics_sum` itself, its `MetricName`
condition built in) and are inherited by every stream: a single-metric panel
may query its stream for the scoped dimensions, and a multi-measure panel
queries `metrics_sum` directly — one scan for any number of measures. Claude
Code's metrics interleave in the same granules, so per-metric scans do **not**
read less: two split scans read ~2× the rows of one union scan
(`EXPLAIN ESTIMATE`: 235,664 vs 121,864 over 24 h). Never join per-metric
streams to combine measures.

View-level measures: `Cost`, `CostOrNull`, `Tokens`, `TokensOrNull`,
`InputTokens`, `OutputTokens`, `CacheReadTokens`, `CacheCreationTokens`,
`CacheWriteShare`, `CostPerMTok`, `ActiveSessionCount`, `SessionStartCount`,
`FreshSessionCount`, `ResumedSessionCount`, `LinesAdded`, `LinesRemoved`,
`LinesChanged`, `CommitCount`, `PullRequestCount`, `EditDecisionCount`, `AcceptedEditCount`,
`RejectedEditCount`, `EditAcceptRate`, `CliActiveSeconds`.

| Stream           | `MetricName`                          | Scoped dimensions                                                            |
| ---------------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| `token_usage`    | `claude_code.token.usage`             | `TokenType`                                                                  |
| `cost_usage`     | `claude_code.cost.usage`              | —                                                                            |
| `session_starts` | `claude_code.session.count`           | `StartType` (`fresh` \| `resume`)                                            |
| `line_changes`   | `claude_code.lines_of_code.count`     | `ChangeType` (`added` \| `removed`)                                          |
| `code_edits`     | `claude_code.code_edit_tool.decision` | `EditDecision`, `EditLanguage`, `EditTool` (`Edit` \| `Write`), `EditSource` |
| `commits`        | `claude_code.commit.count`            | —                                                                            |
| `pull_requests`  | `claude_code.pull_request.count`      | —                                                                            |
| `active_time`    | `claude_code.active_time.total`       | `ActiveType` (`cli` \| `user`)                                               |

`TokenType` is `input` / `output` / `cacheRead` / `cacheCreation`. The
attribution dims (`SkillName`, `McpServerName` + `McpToolName`, `AgentName`)
and `RequestClass` live at the import level — like `Model` and `Effort`, they
are recorded on token and cost datapoints (29% / 26% / 23% of token rows for
the trio) and read `''` elsewhere — so **attributed spend works from metrics
alone**, on any stream or on `metrics_sum` directly, with no join to events
or spans.

## Join spine

| Key                      | Where it lives                                                                       | Agreement                             |
| ------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------- |
| `SessionId`              | every stream of every view                                                           | universal                             |
| `PromptId` (`prompt.id`) | all event streams (~100%) and `messages` human rows — **not on spans**               | the interaction key                   |
| `RequestId`              | `llm_requests`, `llm_request_spans`, `messages` assistant rows                       | events ↔ spans 98%                    |
| `ToolUseId`              | `tool_executions`, `tool_decisions`, `tool_spans`, `tool_execution_spans` (all 100%) | tool-name resolution events ↔ spans   |
| `MessageUuid`            | `messages` (transcript `uuid`), `responses`, `prompts`                               | 72% globally ≈ the transcript gap     |
| `TraceId`                | span streams; one trace ≈ one interaction                                            | span-side only                        |
| `Links.SpanId`           | spans of other services ↔ `tool_execution_spans.SpanId`                              | only services that link `TRACEPARENT` |

- **Interaction identity is `PromptId`**, not the trace. Spans carry no
  `prompt.id`, so bridge them through the request: `interaction_spans` share a
  `TraceId` with the `llm_request_spans` beneath them, and those join
  `llm_requests` on `RequestId`, which carries `PromptId`.
- `responses.MessageUuid` is the events↔transcripts bridge — it matches
  `messages.MessageUuid`.
- **Ordering**: `SessionOrder` on events — `(EventTimestamp, EventSequence)`,
  because neither part is a total order on its own (ties in the first, process
  resets in the second); `OriginalTimestamp` on transcripts. Both beat ingest
  `Timestamp`.
- The canonical **session rollup** leads with transcripts grouped by session
  and **left-joins** metrics grouped by session for cost and tokens.
  Transcripts lead because Claude Code always writes one, even with telemetry
  off, so a metrics-led rollup silently drops telemetry-less sessions. Keep
  both sides time- and filter-bound — no unbound scan.
- For per-session queries, filter with single-key equality:
  `SessionId = {SessionId:String}` is a raw map access and prunes via the map
  bloom-filter indexes. Wrapping it in `coalesce`/`nullif` disqualifies the
  index and forces a full scan.

## Session and message identity

A transcript `uuid` is unique **within a session, not globally**. Resuming a
session copies the transcript prefix into the new session's file with the
`uuid`s kept and `sessionId` rewritten — 97% of repeated uuids over 7 days are
these copies, concentrated in ~14 sessions of 149–1,145 copied lines each,
matching the `resume` starts the metrics record (desktop and VS Code resume
implicitly on reopen). The copies are legitimate rows of the resumed session's
transcript, not ingest duplicates.

- **Message identity is (`SessionId`, `MessageUuid`).** `messages.MessageCount`
  counts distinct `uuid` values within each session.
- **Per-session queries need no deduplication** — within one session the uuid
  is already unique.
- **Cross-session** "distinct authored messages" is `uniq(MessageUuid)`:
  the copies collapse into their original.
- **Copied rows keep their original timestamps**, so a resumed session's
  `min(timestamp)` is the _original_ conversation's start. "Session started"
  needs the fresh-start marker (`session_starts` where
  `StartType = 'fresh'`), not the row minimum.

## Measures

One row per measure, not per statistic — a quantile or `-OrNull` variant is a
_view scalar_ of its measure, listed in that row. Columns: **Kind** —
`counter` (additive sum), `count` (event count), `distinct` (distinct
identities), `duration` (a distribution; read via quantiles), `share`/`ratio`
(0–1 or per-category; never stacked, never trended as a category property),
`rate` (per-second). **Source** — the native metric, or the stream a derived
measure reads. **Slice by** — the dimensions/entities that can break it down
or filter it (identity dims — user, session, version, entrypoint — apply to
every row and are not repeated). Blank ≠ zero everywhere: `-OrNull` variants
render `—` on telemetry gaps; plain forms keep true zeros for rollups.

### Spend & tokens

| Measure           | Kind    | Source                                                                               | Slice by                                                     | View scalars                                                                                                                      | Notes                                                                                                                                                             |
| ----------------- | ------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cost              | counter | native `claude_code.cost.usage`; per-request `llm_requests`                          | model, effort, `RequestClass`/`QuerySource`, skill/MCP/agent | `Cost`, `CostOrNull`, `ApiCost` (row), `ApiCostTotal`                                                                             | List-price estimate for subscription users — a what-if, not a bill                                                                                                |
| Tokens            | counter | native `claude_code.token.usage`; per-request `llm_requests`; per-message `messages` | token type, model, effort, skill/MCP/agent                   | `Tokens`, `TokensOrNull`, `InputTokens`, `OutputTokens`, `CacheReadTokens`, `CacheCreationTokens`, `Api*Tokens`, `Message*Tokens` | Transcript fallback covers telemetry-off sessions                                                                                                                 |
| Cache-write share | share   | derived from `token.usage`                                                           | model                                                        | `CacheWriteShare`                                                                                                                 | The cache metric that moves (1.2–2.9% daily). The cache _hit_ rate, cache reads ÷ (input + cache reads + cache writes), ranged from 93% to 99% daily over 14 days |
| Cost per Mtok     | ratio   | derived `Cost / Tokens`                                                              | model (categorical)                                          | `CostPerMTok`                                                                                                                     | Varies with the token mix of each model; the usage tab draws it per model over time                                                                               |
| Attributed spend  | counter | import-level attribution dims on metrics; per-request on `llm_requests`              | skill, MCP server, MCP tool, agent                           | via `SkillName`/`McpServerName`/`McpToolName`/`AgentName`                                                                         | ~25–32% coverage = requests made _inside_ that context; absence = the main loop                                                                                   |

### Turns, cache misses, and compactions

`claude_code.templates.json` ships four relations. Read one in the `from` of a query, in any frame whose view imports `request_events` and `llm_requests`:

```json
{
  "@expr/query": {
    "from": { "@expr/use": "@frames/@claude_code/claude_code.templates.json#/expr/turns" },
    "select": ["UserEmail", { "as": { "MedianTurnCost": "median(TurnCost)" } }],
    "group_by": "UserEmail"
  }
}
```

| Relation                | One row per                                     | Main columns                                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turns`                 | `PromptId`                                      | `TurnStart`, `TurnCost`, `TurnRequestCount`, `SubagentCount`, `SubagentCost`, `TurnModel`, `TurnEffort`, `ModelFamilies`, `TurnPeakContextTokens`, `IdleBeforeSeconds`, `InputCost`, `CacheWriteCost`, `CacheReadCost`, `OutputCost`, `UnsplitCost` |
| `explained_turns`       | turn with a cost above zero                     | the `turns` columns and `TurnReasons`                                                                                                                                                                                                               |
| `conversation_requests` | main-conversation or subagent request           | `PromptTokens`, `RequestClass`, `IdleBeforeSeconds`, `CacheOutcome` (`first`, `hit`, `compacted`, `miss`), `CacheMissCause`, `RebuiltTokens`, `RebuildCost`                                                                                         |
| `cache_misses`          | `conversation_requests` row with outcome `miss` | the same columns                                                                                                                                                                                                                                    |
| `compaction_costs`      | compaction                                      | `CompactedAt`, `ContextBeforeTokens`, `ContextAfterTokens`, `SummaryCost`, `RebuildCost`, `SavingPerRequest`, `BreakEvenRequestCount`, `LaterRequestCount`, `CacheHadExpired`, `AvoidedRebuildCost`, `NetSaving`                                    |

- **Cost by token type** divides the recorded `cost_usd`; the pack ships no Claude price table. Output costs 5 times the input price, 5-minute cache writes 1.25 times, and 1-hour cache writes 2 times. A cache read costs `CacheReadPriceRatio` times the input price: 0.025 for Fable and Mythos 5.1 and 5.2, 0.05 for Opus 5.5 and Sonnet 5.5, and 0.1 for other models. Add a model with another ratio to that scalar. For any model, `InputTokenPrice * 1000000` must equal its input list price.
- `web_search_tool` requests include a search fee, so their cost has no split. `turns` reports it as `UnsplitCost`.
- **A cache miss** is a request that read at least 2,000 tokens and 5% less from cache than the smaller of its own context and the context of the previous request in the same conversation. Over 14 days the rule matched `cache_outcome` on all 1,457 hits and all 5 misses that did not follow a compaction. Claude Code reported one more miss, after a compaction, which the rule marks `compacted`. Claude Code reports `cache_outcome` from 2.1.345, for the main conversation only; the rule also covers older versions and subagents.
- `CacheMissCause` is Claude Code's `cache_miss_cause` when it reports one. Otherwise it is `ttl_expired_5m`, `ttl_expired_1h`, `model_changed`, or `unknown`.
- `TurnReasons` lists conditions that apply to a turn: at least 50 requests; subagents costing at least 25% of the turn; a cache rebuild after at least an hour idle when input and cache writes cost at least 40% of the turn; output costing at least 40% of the turn; or a peak context of at least 200,000 tokens. The field is empty when no condition applies.
- The Overview attributes a cost change to turns, requests per turn, and cost per request using logarithmic mean weights. For total costs `now` and `before`, `L = (now - before) / ln(now / before)`; each factor contributes `L * ln(factor now / factor before)`. The three effects sum to the total change, independent of factor order. The table is empty when either period has no cost.
- `RebuildCost` is the price of writing the lost tokens minus the price of reading them.
- The request after a compaction has the outcome `compacted`, and its rebuild is in `compaction_costs`, so the two relations never count the same dollars.
- Claude Code can write a compaction summary before the cache expires and apply it at the next prompt. `SummaryCost` adds every summary request since the previous compaction. A summary that no compaction used appears only in `llm_requests`, with `QuerySource = 'compact'`.
- `NetSaving` compares the compaction with keeping the context at the same size for `LaterRequestCount` requests. When the cache had already expired, `AvoidedRebuildCost` adds the price of rebuilding the full context.
- A turn belongs to the window that contains its start. The relations read three days before and after the window, so an idle gap of more than three days has no previous request: its request has the outcome `first`, and its turn has no `IdleBeforeSeconds`.

### Latency & throughput

| Measure               | Kind     | Source                                             | Slice by                             | View scalars                                        | Notes                                                                                       |
| --------------------- | -------- | -------------------------------------------------- | ------------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Time to first token   | duration | `llm_request_spans`                                | model, effort, speed                 | `TtftMs`; `TtftP50`, `TtftP95`                      | The latency truth                                                                           |
| Generation throughput | rate     | derived on `llm_requests` (Σ output / Σ duration)  | model                                | `OutputTokensPerSecond`                             | The honest rate metric                                                                      |
| Request duration      | duration | `llm_requests`                                     | model                                | `DurationMs`; `ApiDurationP50`, `ApiDurationP95`    | **Verbosity, not latency** (corr 0.85–0.99 with output tokens) — drawer field, never a KPI  |
| Interaction duration  | duration | `interaction_spans`                                | —                                    | `InteractionDurationMs`                             | Identity is `PromptId` (events); an event-side span is max−min `EventTimestamp` per prompt  |
| Tool duration         | duration | `tool_executions`; `tool_spans` for per-MCP detail | tool, MCP server/tool                | `DurationMs`; `ToolDurationP50`, `ToolDurationP95`  | Events for coverage; spans for real MCP names                                               |
| Hook overhead         | counter  | `hook_executions` (time summed)                    | hook, hook event, tool (via matcher) | `HookDurationMs`; `HookRunCount`, `HookDurationP95` | Top three hooks ≈ 88% of the total                                                          |
| Session open time     | duration | derived, min→max `Timestamp` over the session      | —                                    | `OpenSeconds`                                       | Resumed sessions inherit copied-prefix timestamps — the row minimum is the _original_ start |

### Reliability

| Measure               | Kind  | Source                                                                            | Slice by                               | View scalars                                                           | Notes                                                                                                                                                                                                                                                      |
| --------------------- | ----- | --------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool failures         | ratio | `tool_executions`; `tool_execution_spans` for span-only cases                     | tool (events), MCP server/tool (spans) | `ToolFailureCount`, `ToolFailureRate`; `ExecutionFailureCount` (spans) | 13% of failures are span-only; MCP tools fail ~6.6× the built-in rate                                                                                                                                                                                      |
| API errors            | count | `api_errors`                                                                      | model, `ErrorKind`, status code        | `ApiErrorCount`                                                        | Single digits per week — a count, never a rate                                                                                                                                                                                                             |
| Retries               | count | `llm_request_spans` (`Attempt`); `api_errors` exhausted; `system_notices` markers | model                                  | `Attempt`, `IsRetry`, `RetryRate`, `TotalAttempts`                     | 0.47% — drawer field; events' `api_request` carries no attempt                                                                                                                                                                                             |
| LLM failures          | ratio | `llm_request_spans`                                                               | model                                  | `LlmFailureCount`, `LlmFailureRate`                                    |                                                                                                                                                                                                                                                            |
| MCP connection health | count | `mcp_connections`                                                                 | server, transport, scope               | `ConnectionCount`, `McpConnectionStatus`, `ErrorMessage`/`ErrorCode`   | Real `McpServerName` — per-server health works from events                                                                                                                                                                                                 |
| Hook failures         | count | `hook_executions` counters                                                        | hook                                   | `HookBlockingCount`, `NumNonBlockingError`, `NumCancelled`             | Near-zero in practice — digest, don't rate                                                                                                                                                                                                                 |
| Compactions           | count | `compactions`; `system_notices` rows with `Subtype = 'compact_boundary'`          | trigger                                | `PreTokens`, `PostTokens`, `Success`                                   | Rare; `PreTokens − PostTokens` = context reclaimed. The native event undercounts: in 7 d, 25 events in 18 sessions against 51 `compact_boundary` rows in 29 sessions, and every session with an event has a boundary. Count boundaries for a session total |

### Friction & governance

| Measure                     | Kind                   | Source                                                                                                                                | Slice by                                                                                                                                                                                                                                                                                                     | View scalars                                                                    | Notes                                                                                                                                                             |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval wait               | duration               | `approval_waits`                                                                                                                      | session — spans carry no tool keys                                                                                                                                                                                                                                                                           | `ApprovalWaitP50` (median over ≥ 2 s waits); `BlockedCount`, `BlockedSeconds`   | Fires on **every** tool call, 85% < 100 ms — an unfiltered sum measures overnight idling; span `source` is `'unknown'` universally, so who-decided is events-side |
| Tool decisions              | count                  | `session_tool_executions`                                                                                                             | `tool_executions`                                                                                                                                                                                                                                                                                            | `SessionId`, `IsMcpToolCall`                                                    | Tool-call count and MCP share on the session Tools tab                                                                                                            |
| `session_approval_waits`    | `approval_waits`       | `SessionId`                                                                                                                           | Blocked time on the session Tools tab                                                                                                                                                                                                                                                                        |
| `session_llm_request_spans` | `llm_request_spans`    | `SessionId`                                                                                                                           | Request count and retry rate on the session Reliability tab                                                                                                                                                                                                                                                  |
| `tool_decisions`            | tool, decision, source | `ToolDecisionCount`, `AcceptedDecisionCount`, `RejectedDecisionCount`, `HumanDecisionCount`, `HumanRejectionCount`, `AutoAcceptShare` | An accept rate over **all** decisions measures the allowlist, not the human: 16 days gave 51,083 `config` accepts against 75 `user_*` decisions of any kind, 2 of them rejections. Read `HumanDecisionCount`/`HumanRejectionCount` for friction and `AutoAcceptShare` for coverage; never a bare accept rate |
| Edit acceptance             | ratio                  | native `claude_code.code_edit_tool.decision`                                                                                          | language, edit tool, decision                                                                                                                                                                                                                                                                                | `EditDecisionCount`, `AcceptedEditCount`, `RejectedEditCount`, `EditAcceptRate` | Pinned ≈ 1 (1,078 of 1,080 decisions accepted over 7 days); the tools KPI is informative only when it drops                                                       |

### Output & activity

| Measure             | Kind     | Source                                                        | Slice by                            | View scalars                                                                                                                                                                                                                            | Notes                                                                                                                                                                                                                                                                                                             |
| ------------------- | -------- | ------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lines changed       | counter  | native `claude_code.lines_of_code.count`                      | change type, model                  | `LinesChanged`, `LinesAdded`, `LinesRemoved`                                                                                                                                                                                            |                                                                                                                                                                                                                                                                                                                   |
| Commits             | counter  | native `claude_code.commit.count`                             | —                                   | `CommitCount`                                                                                                                                                                                                                           | No hash attribute — a count, not a roster                                                                                                                                                                                                                                                                         |
| Pull requests       | counter  | native `claude_code.pull_request.count`; roster `session_prs` | PR → repository                     | `PullRequestCount`; `PrNumber`, `PrUrl`, `PrRepository`                                                                                                                                                                                 | The metric counts; the transcript stream carries the linkable roster                                                                                                                                                                                                                                              |
| Sessions            | distinct | several universes — pick deliberately                         | entrypoint, workspace (transcripts) | `ActiveSessionCount` (spent tokens — the conversation count), `SessionCount` (any datapoint, incl. noise), `TranscriptSessionCount`, `SessionStartCount`/`FreshSessionCount`/`ResumedSessionCount` (process spawns, ~12× conversations) | Each scalar answers a different question — label accordingly                                                                                                                                                                                                                                                      |
| Users               | distinct | any signal                                                    | —                                   | `UserCount`                                                                                                                                                                                                                             | Counts people: account ID (`user.account_id`), then email, then installation ID (`user.id`) when neither is set                                                                                                                                                                                                   |
| Messages            | distinct | `messages`                                                    | role, model, sidechain              | `MessageCount` (`uniq(uuid)`)                                                                                                                                                                                                           | Per-session counting needs no dedup; cross-session, resume copies collapse                                                                                                                                                                                                                                        |
| Interactions        | count    | distinct `PromptId` on events; `interaction_spans`            | —                                   | `InteractionCount` (spans)                                                                                                                                                                                                              | Events cover more sessions than spans                                                                                                                                                                                                                                                                             |
| Stream volumes      | count    | one per stream                                                | that stream's dims                  | `EventCount`, `ApiRequestCount`, `ToolCallCount`, `HookRunCount`, `SubagentCount`, `ActivationCount`, `ConnectionCount`, `ToolExecutionCount`, `LlmRequestCount`                                                                        | Plain row counts, scoped to their stream                                                                                                                                                                                                                                                                          |
| Agent time          | counter  | native `claude_code.active_time.total`                        | —                                   | `CliActiveSeconds`                                                                                                                                                                                                                      | Sums across concurrent processes — a workload total that can exceed wall clock. `type='user'` is reported by almost nothing: 3 sessions and 126 s over 16 days, against 787 sessions and 308 ks of `cli`. A human-vs-agent utilization ratio built on it reads ~0 by absence, not by measurement — don't ship one |
| Context per request | counter  | `llm_requests` (input + cache-read per row, over time)        | model; session trajectory           | `ApiInputTokens`, `ApiCacheReadTokens`                                                                                                                                                                                                  | The context-growth story; pairs with compactions                                                                                                                                                                                                                                                                  |

## Breakdown dimensions worth knowing

`ModelFamily` (`Model` for the SKU) · `Effort` · `RequestClass` (stable) and
`QuerySource` (long tail) ·
`TokenType` · `Entrypoint` (`cli` / `claude-desktop` /
`claude-vscode` / `sdk-ts` / `sdk-cli`, and `''` — see below) · `Surface` and
`SurfaceVersion` · `DeploymentMode` ·
`AppVersion` · `TerminalType` · `Workspace` / `Worktree` and `GitBranch` (transcripts only)
· `ToolName` · `McpServerName` / `McpToolName` (tool events, spans or
connections) · `SkillName` · `AgentName` · `HookEvent`
(PreToolUse, PostToolUse, …) · `DecisionSource` · `EditLanguage` ·
`StartType` · `OrganizationId` and `UserEmail` for team deployments.

**Automated fleets do not announce themselves.** A batch run can multiply
session counts without moving any per-session number — one day in the sampled
16 contributed 2,217 sessions against a ~40/day baseline — so every
session-counted rollup is exposed to it. No single dimension separates them:
`Entrypoint` was `''` for 717 of those sessions (1 prompt and ~2 requests
each), yet other harness runs wear honest `sdk-ts` / `sdk-cli` values, and on
that same day 433 sessions carried `claude-desktop` at 21 requests each against
a 258-request weekly norm. Treat `Entrypoint = ''` as one fleet's signature,
not as "is a robot", and reach for per-session shape (requests per session, one
prompt, no sub-agents) when the split has to be right.

## Example queries

Cost per model over time — from the metric stream:

```json
{
  "@expr/timeseries_query": {
    "from": "cost_usage",
    "select": ["Cost", "Model"],
    "where": "Model != ''",
    "group_by": "Model"
  }
}
```

Attributed spend per skill, no joins:

```json
{
  "@expr/query": {
    "from": "cost_usage",
    "select": ["SkillName", "Cost"],
    "where": "SkillName != ''",
    "group_by": "SkillName",
    "order_by": { "by": { "Cost": "desc" } },
    "limit": 15
  }
}
```

Tool reliability and latency from events (works even where spans are absent):

```json
{
  "@expr/query": {
    "from": "tool_executions",
    "select": ["ToolName", "ToolCallCount", "ToolFailureRate", "ToolDurationP95"],
    "group_by": "ToolName",
    "order_by": { "by": { "ToolCallCount": "desc" } },
    "limit": 20
  }
}
```

TTFT per model — the latency truth, spans only:

```json
{
  "@expr/timeseries_query": {
    "from": "llm_request_spans",
    "select": ["TtftP95", "Model"],
    "where": "Model != ''",
    "group_by": "Model"
  }
}
```

One session's conversation, ordered by the original message time:

```json
{
  "@expr/unbound_query": {
    "from": "messages",
    "select": ["MessageUuid", "MessageRole", "MessageContent"],
    "where": "SessionId = {SessionId:String}",
    "group_by": "MessageUuid"
  }
}
```

## Frames in this pack

`sessions/session.templates.json` owns the `token_breakdown` and
`model_cost_breakdown` expressions shared by the session treemap and donut
choices. Both read the caller's session-scoped view without a time window.
`mcp/servers/tools.templates.json#/expr/mcp_tool_usage` supplies both MCP tool
tables from the caller's `tool_spans` view and selected time range.

Session rows expose `SessionLabel`, `SessionWorkspace`, `SessionBranch`, `CostOrNull`, and `TokensOrNull`. Usage breakdowns retain `Key`, `Amount`, `L1`, and `L2` where multiple control choices share one output shape.

The three base views ship no page file — pure semantic layer, importable from
any user frame (`"imports": {"@claude_code/views/logs": {"tables": ["tool_executions"]}}`); every other route
has a `*.page.json` that renders. Each entity is a listing plus a page beneath it:

| Frame                                                            | Kind       | Primary entities                                                                    |
| ---------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| `@claude_code/views/{logs,metrics,spans}`                        | base views | all — they define the streams and scalars                                           |
| `@claude_code`                                                   | hub page   | alerts and changes, cost and why it changed, reliability, workspaces, branches, PRs |
| `@claude_code/{overview,cost,work,reliability}`                  | section    | one hub section, rendered in its outlet                                             |
| `@claude_code/sessions[/{SessionId}]`                            | entity     | one session (conversation, spend, tools, reliability, linked spans, timeline)       |
| `@claude_code/tools[/{ToolName}]`                                | entity     | one tool (calls, failures, durations, recent invocations)                           |
| `@claude_code/mcp/servers[/{McpServerName}]`                     | entity     | one MCP server (dispatches, connection attempts, its tools)                         |
| `@claude_code/mcp/servers/{McpServerName}/tools[/{McpToolName}]` | entity     | one MCP tool, under the server that exposes it                                      |
| `@claude_code/skills[/{SkillName}]`                              | entity     | one skill (invocations, attributed spend, sessions)                                 |
| `@claude_code/hooks[/{HookName}]`                                | entity     | one hook (runs, duration, how it is registered)                                     |
| `@claude_code/agents[/{AgentName}]`                              | entity     | one sub-agent (cost, tokens, requests, runs, tool uses)                             |
| `@claude_code/users[/{UserEmail}]`                               | entity     | one person (spend, sessions, surfaces, tools)                                       |

**Every entity with a page has a listing above it.** `sessions/`, `tools/`,
`skills/`, `hooks/`, `agents/` and `mcp/servers/` are routes, not namespaces —
each is a place you can navigate to and link at, and the hub answers fleet
questions rather than holding the inventories. Hub panels that show a slice of
an entity carry an `aside` link to its listing (the overview's sessions table →
`sessions`, its tool-activity panel → `tools`).

**One entity, one key — normalized at ingest.** Claude Code spells the same
identity differently per signal (`agent.name` on requests, `agent_type` on
`subagent_completed`, `subagent_type` on tool spans; `mcp_server.name` on
attribution but `server_name` on connections; `skill.name` on events but
`skill_name` on spans). The collector aliases each onto the canonical key
(`IDENTITY_ALIASES` in `claude_code.ts`), so every stream carries one column and
a route param scopes them all with no `disable_auto_scope` escape hatch. The
source key is **kept** — unlike the transcript renames these are the vendor's
own attributes, so the stored record still mirrors what Claude Code emitted.
The span-side MCP server is derived from the `mcp__<server>__<tool>` name rather
than an attribute, so the view names it `McpServerName` to match.

**This is ingest-forward.** Rows already in ClickHouse keep only their original
key — measured at the change: 0 of 140 `subagent_completed` and 0 of 426
`mcp_server_connection` rows carried the canonical one. The agent and MCP-server
surfaces are therefore sparse until the collector restarts and the 7-day
retention rolls over. Nothing errors in the meantime; the panels read empty.

The `@claude_code` hub declares its four sections in `routes.children`. Its page
is the query bar above an `@block/tabs` `children` strip, which takes each
trigger's title and URL from `routes.children` and renders the section in the
page's outlet. `overview` is `routes.default`, so `@claude_code` and
`@claude_code/overview` render the same screen; every other section is
addressable at `@claude_code/<key>`. Each section body is authored in its own
file under `tabs/` (e.g. `tabs/cost.templates.json`), which exports a `body`
template composed from per-panel templates, and the section pulls it in with
`@block/use`. Cross-section pieces (badges, the unified `session_peek`, the
sessions table) live in the shared `claude_code.templates.json`. The sessions
table is a partial: `page_size` sizes it for its host, and `link_to_all` decides
whether its header carries the "All sessions" link. The hub shows the link; the
listing does not. Each row links to `@claude_code/sessions/{SessionId}`.

**A page holds layout; a templates file holds panels.** Every entity page
follows the hub's shape — the `.page.json` keeps only its chrome and the grid
that arranges things, and each panel is a `@block/use` into a sibling templates
file. The listing's panels live in the plural file, the detail page's in the
singular one, both in the entity's unparameterized directory so the two sit
side by side:

| Entity    | Listing panels                       | Detail panels                       |
| --------- | ------------------------------------ | ----------------------------------- |
| sessions  | `sessions/sessions.templates.json`   | `sessions/session.templates.json`   |
| tools     | `tools/tools.templates.json`         | `tools/tool.templates.json`         |
| skills    | `skills/skills.templates.json`       | `skills/skill.templates.json`       |
| hooks     | `hooks/hooks.templates.json`         | `hooks/hook.templates.json`         |
| agents    | `agents/agents.templates.json`       | `agents/agent.templates.json`       |
| users     | `users/users.templates.json`         | `users/user.templates.json`         |
| MCP       | `mcp/servers/servers.templates.json` | `mcp/servers/server.templates.json` |
| MCP tools | `mcp/servers/tools.templates.json`   | `mcp/servers/tool.templates.json`   |

Place a `*.templates.overrides.json` file beside one of these files to replace
one named template. The integration install restores the base file and preserves the
override. To replace the full layout, including its sections, override the
page's `page` field. To change the data, override a view scalar
is `views/logs.frame.overrides.json`. A template is named for the node id it
renders, so `#/block/tools_table` is the panel whose table declares
`id: "tools_table"` — find the panel in the UI, and you have the template to
override.

**Where a `@block/use` carries an `id`, the template's root is a wrapper that
declares none** — a stat grid, a `@block/context`, a section body. The id names the
use site so errors and inspection report `overview_kpis` rather than a
positional path. Panels whose own block already declares that id take no
second alias; the runtime refuses the duplicate.

The sessions table renders rows from a minimal `sessions` scan while two
`defer` entries load additional columns. The `details` entry loads titles,
branches, and message counts for the visible page. The `usage` entry loads cost
and token totals for the whole window and scales each progress bar to the
largest session with `max(...) OVER ()`. Rows show last-active time, the session
title with its branch as the description, message count, and token and cost
bars. The peek drawer shows workspace, entrypoint, open time, models, outcome,
and cumulative cost. Deferred columns are not sortable.

**Do not add an existence guard on the session key of `transcripts` or
`events`.** `WHERE SessionId != ''` is a `Map` subscript, which drops the scan
off the `proj_service_time` projection onto the base table. Transcript lines
with type `file-history-snapshot` or `file-history-delta` have no session ID.
`sessions` carries the guard itself, so its lists hold no row for them.

**The table is deliberately unsorted.** Sorting runs over `from` before a defer
joins in, so making a deferred column sortable means lifting it into the base
scan. Measured at 24 h on the live deployment, that costs the first paint: the
420 ms rows-first scan becomes 1.4 s for last-active/title/messages/tokens/cost,
and 3.9 s if workspace, branch and entrypoint come along too — the attribute-map
lookups are what hurt. Rows arriving fast is worth more here than a sortable
header.

| Section         | What it answers                                                                                                                                                                                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**    | Cost, cost per turn, cache-miss cost, and active users; cost changes by turns, requests per turn, and cost per request; largest changes by model, user, or repository; cost by model, tokens by type, TTFT p50/p95, API errors, and recent sessions                                                                       |
| **Cost**        | Cost by model → effort / skill / request class / repository / user, with a cost ⇄ tokens toggle and second-level breakdown; most expensive turns and their cost drivers; cache misses by cause; context at each session's first request; outliers by dimension; cache hit rate; and cost per 1M tokens                    |
| **Work**        | How a team works and what it produces: period-over-period KPIs (active users, active sessions, lines, PRs, commits, agent time), the active-users leaderboard beside recent active sessions, skills / MCP servers / tools by invocations off `tool_spans`, commits vs PRs as a grouped bar, lines of code, entrypoint mix |
| **Reliability** | API latency and TTFT percentiles, generation speed and request volume by breakdown, tool failures by tool, MCP connection failures by server, and API errors. KPIs use one scan over the `events` union (API errors, retry rate, tool failure rate, hook errors, and MCP connection failures)                             |

| Route                                           | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@claude_code`                                  | The hub above, showing its `routes.default` section (`overview`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `@claude_code/{overview,cost,work,reliability}` | One hub section, rendered in its outlet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `@claude_code/sessions`                         | Every session in the window: active sessions over time (`?sessions_by=` entrypoint / workspace / none) over the browsable history, plus the sessions table                                                                                                                                                                                                                                                                                                                                                                                |
| `@claude_code/sessions/{SessionId}`             | One session, showing its `routes.default` section (`cost`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `@claude_code/sessions/{SessionId}/…`           | One session section: `conversation`, `cost` (totals, cost by turn, context per request, turn cost drivers, compaction costs, spend by source and model), `tools` (sub-agents and skills), `reliability`, `linked` (other services' spans linked to session tool executions; selecting a row opens its trace), and `timeline` (a span waterfall labelled by turn, model, tool, hook event, or permission decision, with prompt, command, file, or error details). Selecting a span opens a drawer with its status, timing, and attributes. |
| `@claude_code/users`                            | Everyone with telemetry: spend over time by person (`?users_by=` cost / tokens / active sessions) and the leaderboard                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@claude_code/users/{UserEmail}`                | One person: spend (`?user_spend_by=` model / request class / skill / repository), surfaces they work on, their sessions, the tools they dispatch                                                                                                                                                                                                                                                                                                                                                                                          |

**The user page reads transcripts scoped.** Route params auto-scope every view
table, and the collector stamps `UserEmail` onto transcript rows, so
`users/{UserEmail}` narrows them to that person like any other stream. Rows
ingested before the stamping landed carry `''` and drop out of the page — for
one real user, every day from 2026-08-24 on has as many stamped sessions as it
has transcript rows at all, and every day before it has none. That history ages
out with Claude Code's own transcript retention, so the page reads
`transcripts` directly instead of declaring a `disable_auto_scope` copy of it.

The session page's sections live in `sessions/session.templates.json`, and its
Tools and Reliability sections reuse the hub sections' KPI templates, scoped to
the session by the frame's `SessionId` param. `validate` renders every
section a page declares, so each of these is checked on every run; a panel
behind an inline `@block/tabs` is checked only when it is the open tab.

## Detection rules (`detectors.workflows.json`)

The file defines 20 alerts and recommendations and 5 change events. A rule ships only when a person can act on it. Provider latency, output speed, and retry rates have charts on the Reliability tab and no rule.

- A rule with parameters uses a template in `workflows.templates.json`. Every other rule holds its `execute` inline.
- A `detectors.workflows.overrides.json` file can change `enabled`, `schedule`, and template parameters, or replace an inline `execute`.
- Rules marked with † need a deployment-specific value and ship disabled.
- `limit` caps the tracked instances. Every group stays available for recovery evaluation. `context_exhaustion` tracks 50 sessions; every other limited rule tracks 20 instances.
- Change events carry no alert level. They appear under "Alerts and changes" on the Overview and in `@opentelemetry/views/changes`.

| Rule                      | Kind           | Behavior                                                                                                                                                                                                                          |
| ------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cache_miss_cost`         | alert          | Cache misses of one user cost more than $10 extra in 24 hours, with at least three misses (`threshold`). In 30 days of live data, six calendar days passed $10.                                                                   |
| `session_cost_outlier`    | alert          | A session costs at least $1 and more than 10 times the median of the sessions in the same 15 minutes.                                                                                                                             |
| `user_cost_outlier`       | alert          | A user spends at least $5 in 6 hours and more than 5 times the median of all users.                                                                                                                                               |
| † `spend_over_budget`     | alert          | The forecast for the calendar month (UTC) exceeds `monthly_budget`, $5,000 by default; critical above 1.25 times the budget. The forecast is the spend so far plus the average day of the last seven days for each remaining day. |
| `runaway_loop`            | alert          | One session repeats the same tool and input hash at least ten times in 15 minutes; critical.                                                                                                                                      |
| `compaction_storm`        | alert          | At least five compactions in one session in one hour.                                                                                                                                                                             |
| `context_exhaustion`      | alert          | A request uses more than 90% of its model's context window (`threshold`).                                                                                                                                                         |
| `llm_failure_rate`        | alert          | More than 20% of a model's requests end in an API error other than 429, with at least three errors, for two runs. Reads native events, so it works without tracing.                                                               |
| `rate_limited`            | alert          | One user has more than 20 requests with status 429 in 24 hours (`threshold`).                                                                                                                                                     |
| `tool_failure_rate`       | alert          | More than 30% of a tool's calls fail in five minutes with at least five calls; resolves under 20%. Bash is excluded, because a failing command is normal agent work.                                                              |
| `hook_failures`           | alert          | A hook has blocking or non-blocking errors in three consecutive five-minute runs.                                                                                                                                                 |
| `mcp_connection_failing`  | alert          | Any failed MCP connection attempt in two consecutive runs.                                                                                                                                                                        |
| `permission_mode_bypass`  | alert          | A session switches to `bypassPermissions`.                                                                                                                                                                                        |
| `context_overhead`        | recommendation | Sessions of an installation start with a median of more than 50,000 tokens over seven days, and sending that context again cost at least $5. The recommendation states both numbers.                                              |
| `mcp_server_unused`       | recommendation | An installation connects to a server in at least ten sessions over seven days, calls no tools on it, and makes other tool calls.                                                                                                  |
| `mcp_server_slow_connect` | recommendation | Daily connection p95 exceeds ten seconds per MCP server.                                                                                                                                                                          |
| `hook_slow`               | recommendation | Daily hook p95 exceeds five seconds.                                                                                                                                                                                              |
| `human_rejection_repeat`  | recommendation | At least five human rejections of one tool per day.                                                                                                                                                                               |
| `claude_code_outdated`    | recommendation | The version on an installation and host stays behind the deployment's newest version for seven days.                                                                                                                              |
| `telemetry_coverage`      | recommendation | Over seven days, an installation has transcripts without events or events without spans.                                                                                                                                          |
| `new_app_version`         | change         | An app version not seen in 30 days.                                                                                                                                                                                               |
| `new_model_sku`           | change         | A model not seen in 30 days appears in cost metrics.                                                                                                                                                                              |
| `new_user`                | change         | A `user.email` not seen in 30 days.                                                                                                                                                                                               |
| `new_mcp_server`          | change         | An MCP server not seen in 30 days connects.                                                                                                                                                                                       |
| `new_extension`           | change         | A plugin, hook, skill, or agent not seen in 30 days is used.                                                                                                                                                                      |

`claude_code_outdated` compares numeric release components and prerelease identifiers, orders a prerelease below its release, and ignores build metadata. The seven days are counted per installation and host, so a version change does not restart them.

`ContextWindowTokens` on `request_events` is 200,000 for Haiku 4.5 and earlier model generations and 1,000,000 for other models. Claude Code does not report the window, and a session with a lower compaction limit compacts before `context_exhaustion` fires. In 7 days of live data, no session passed 47% of the window.

Rule guides show evidence for one instance. Rules grouped by user show the panels of that user's page. `guides.templates.json` holds the panels that only guides use.

Detection records set `noemata.frame_id` when their group columns identify a frame route. The runtime infers the page from route column names. `runaway_loop`, `mcp_connection_failing`, and `new_mcp_server` set `observed_route`. Rules that group by `InstallationId` and `UserEmail` set the user's page when an email is available. See [record conventions](/docs/reference/alert-events) for the emitted attributes.

## Resources

The pack ships an `acceleration.resources.json` file in the folder of each view
frame. Each file defines one entry per stored column, projection and rollup
over the tables of that view:

- `@frames/@claude_code/views/logs/` holds the `logs_*` stored columns, the
  `logs_by_service_time` projection, and the rollups of `events`,
  `transcripts`, and the event tables of `views/logs.frame.json`.
- `@frames/@claude_code/views/spans/` holds the `traces_*` stored columns and
  the rollups of `llm_request_spans`, `tool_spans`, and `approval_waits`.
- `@frames/@claude_code/views/metrics/` holds the `metrics_sum_*` stored
  columns and the rollups of `metrics_sum` and `cost_usage`.

Every page frame of the pack imports the three views, so each page reads the
entries of all three files. Every entry ships with `enabled: false`; a disabled
entry is validated and is not installed. Enable entries in an
`acceleration.resources.overrides.json` file beside the pack file that declares
them, such as `@frames/@claude_code/views/logs/acceleration.resources.overrides.json`.
The integration install preserves override files. An override entry can set
`enabled` alone. An override entry with the same kind key replaces the fields
it names, so `rollup.variants` is replaced as a whole:

```json
{
  "resources": {
    "logs_session_id": { "enabled": true },
    "tool_executions": {
      "enabled": true,
      "rollup": {
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "1h": { "grain": "1h", "retention": "400d" }
        }
      }
    }
  }
}
```

The identity of a resource is `<file path>#<key>`, such as
`@frames/@claude_code/views/logs/acceleration.resources.json#tool_executions`.

Stored-column entries are named `<table>_<attribute key>`, with `.` written as `_`:

- `logs_*` (`LogAttributes`): `session_id`, `user_email`, `user_id`, `event_name`, `model`, `tool_name`, `success`, `duration_ms`, `app_version`, `app_entrypoint`, `query_source`, `effort`, `agent_name`, `skill_name`, `mcp_server_name`, `hook_name`, `hook_event`, `status`, `status_code`, `decision`, `cost_usd`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `num_non_blocking_error`, `customTitle`, `aiTitle`, `gitBranch`, `uuid`, `parentUuid`, `request_id`. Entry names preserve key spelling, for example `logs_customTitle`. The hooks page reads `num_non_blocking_error`; the sessions table reads `customTitle`, `aiTitle`, `gitBranch` and `uuid`; the message list reads `uuid`, `parentUuid` and `request_id`. Store these columns to avoid reading the full `LogAttributes` map.
- `traces_*` (`SpanAttributes`): `tool_name`, `skill_name`, `user_email`, `user_id`, `app_entrypoint`, `gen_ai_request_model`, `success`, `ttft_ms`, `tools_count`, `system_prompt_length`. `traces_session_id` comes from `@opentelemetry/views/traces`, and `logs_host_name` from `@opentelemetry/views/logs`.
- `metrics_sum_*` (`Attributes`): `session_id`, `user_email`, `user_id`, `model`, `type`, `effort`, `query_source`, `agent_name`, `skill_name`, `mcp_server_name`, `app_entrypoint`, `decision`, `language`.

Rules for the stored columns and projection:

- View tables read an enabled, installed stored column when their scalars, aggregates or `where` use its expression. A query that writes the expression itself also reads the stored column when it reads raw rows, except inside a lambda, subquery or `WITH` entry, or in an unaliased select item. A table-qualified expression also reads the source map.
- Enable all stored columns for a table together. A query reads the attribute map unless every key it reads has a stored column, so a partial set can be slower. On a copy of live data, a query reading seven attributes took 1,061 ms without stored columns, 78 ms with all seven, and 1,233–1,324 ms with any one column.
- `logs_by_service_time` is a `projection` entry on `logs`, ordered by `ServiceName` and `Timestamp`. It stores `ScopeName`, `EventName`, `SeverityNumber`, `SeverityText` and every `logs_*` stored column of the file, 3% of the size of a `SELECT *` projection. Enable it together with every `logs_*` column entry: an enabled projection item needs an enabled `column` entry that stores its expression. A `SELECT *` projection on the table does not contain stored columns, so a query that reads one cannot use it. Measured on a copy of live data, it gained little for this pack's queries.
- No skip-index entries ship. On a stored column an index pruned granules without reducing CPU in every case measured on a copy of live data.

Each rollup entry ships the variants `1m` for 7 days, `5m` for 30 days, `15m` for 90 days and `1h` for 400 days. A query level reads an enabled, installed rollup when it names only the rollup's dimensions and stored measures and holds its `where` ("How queries read resources" in `@frames/@noemata/docs/accelerators/database-resources.md`). A query can write an aggregate inline under an alias and read the rollup when the rollup stores the required states for a listed measure. If the rollup stores only the aggregate without its `If` condition, the condition must read dimensions. A whole inline `WHERE` condition or `GROUP BY` expression can read the dimension that stores its definition. A `WHERE` condition that matches a condition in the rollup's `where` is dropped. Other inline expressions read raw rows. Filtered measures limit stored rows. An unfiltered aggregate such as `ApiRequestCount` (`count()`) or `min`/`max` of the timestamp retains every table row.

| Entry                  | From                 | Dimensions                                                                                                                                                    | Stores measures for                                                                                                                                                        |
| ---------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `usage`                | `metrics_sum`        | `Model`, `Effort`, `QuerySource`, `AgentName`, `SkillName`, `McpServerName`, `Entrypoint`, `UserEmail`, `Repository`, `Surface`, `MetricType`, `EditLanguage` | Cost, token, line, commit, PR, edit-decision, CLI-active-time and distinct session and user measures by any of those dimensions; the Overview, Usage, Work and Users pages |
| `session_usage`        | `metrics_sum`        | `SessionId`                                                                                                                                                   | Spend, tokens, models, edit decisions and outcome per session: the session-outlier chart, deferred session columns, session pages                                          |
| `model_first_seen`     | `cost_usage`         | `Model`                                                                                                                                                       | `new_model_sku`                                                                                                                                                            |
| `llm_requests`         | `llm_requests`       | `Model`, `Effort`, `QuerySource`, `AgentName`, `SkillName`, `McpServerName`                                                                                   | Requests, cost, duration quantiles and output rate by those dimensions; Reliability, Usage invocations, agent pages                                                        |
| `session_llm_requests` | `llm_requests`       | `SessionId`                                                                                                                                                   | `context_exhaustion`, per-session request counts and API time                                                                                                              |
| `tool_executions`      | `tool_executions`    | `ToolName`, `ToolSuccess`, `ErrorType`                                                                                                                        | Tool call, failure, duration and distinct session measures, failure table, MCP share; `tool_failure_rate`                                                                  |
| `tool_decisions`       | `tool_decisions`     | `ToolName`                                                                                                                                                    | `human_rejection_repeat`                                                                                                                                                   |
| `api_errors`           | `api_errors`         | `ErrorKind`, `ApiStatusCode`                                                                                                                                  | API error charts                                                                                                                                                           |
| `hook_executions`      | `hook_executions`    | `HookName`, `HookSource`, `HookEvent`                                                                                                                         | Hook run, block, error and duration measures; Hooks pages; `hook_failures`, `hook_slow`                                                                                    |
| `hook_registrations`   | `hook_registrations` | `HookSource`, `HookType`, `HookMatcher`, `HookName`, `HookEvent`                                                                                              | Registration table                                                                                                                                                         |
| `subagent_runs`        | `subagent_runs`      | `AgentName`, `AgentSource`, `IsAsyncAgent`                                                                                                                    | Agent tables and charts, agent pages                                                                                                                                       |
| `skill_activations`    | `skill_activations`  | `SkillName`                                                                                                                                                   | Skill activation counts                                                                                                                                                    |
| `plugin_loads`         | `plugin_loads`       | `PluginName`, `MarketplaceName`                                                                                                                               | Plugin load counts                                                                                                                                                         |
| `mcp_connections`      | `mcp_connections`    | `InstallationId`, `McpServerName`, `McpServerFallbackName`, `McpConnectionStatus`, `McpTransport`, `McpServerScope`, `HasSessionId`                           | Connection charts; `mcp_connection_failing`, `mcp_server_slow_connect`, `mcp_server_unused`                                                                                |
| `installations`        | `events`             | `InstallationId`, `UserEmail`, `HostName`, `AppVersion`                                                                                                       | Reliability event KPIs; `claude_code_outdated`, `new_app_version`, `new_user`                                                                                              |
| `event_sessions`       | `events`             | `SessionId`, `UserEmail`                                                                                                                                      | Per-session event counts (API errors, tool failures, hook errors, MCP connection failures)                                                                                 |
| `transcript_sessions`  | `sessions`           | `SessionId`, `UserEmail`                                                                                                                                      | Session, active-session, and user-session lists (`LastActive`)                                                                                                             |
| `transcript_volume`    | `sessions`           | `Entrypoint`                                                                                                                                                  | Sessions page active-session chart, `MessageCount`                                                                                                                         |
| `compactions`          | `compactions`        | `SessionId`                                                                                                                                                   | `compaction_storm`                                                                                                                                                         |
| `llm_request_spans`    | `llm_request_spans`  | `GenAiRequestModel`                                                                                                                                           | TTFT and retry measures; Reliability KPIs                                                                                                                                  |
| `tool_spans`           | `tool_spans`         | `ToolName`, `SkillName`, `Entrypoint`, `UserEmail`, `StatusCode`                                                                                              | Tool, skill and MCP adoption charts with distinct session and tool counts, tool pages                                                                                      |
| `approval_waits`       | `approval_waits`     | `InstallationId`, `UserEmail`, `LongWait`                                                                                                                     | Blocked-time KPIs                                                                                                                                                          |

Rules for the rollups:

- Distinct-count measures use `uniq` sketches. The rollups store `SessionCount`, `UserCount` and `ActiveSessionCount` (`usage`); `EventSessionCount` (`tool_executions`); `SpanSessionCount` and MCP/skill tool counts (`tool_spans`); `SessionCount` and `MessageCount` (`transcript_volume`); and event-level `uniq(SessionId)` counts (`event_entrypoints`, `mcp_connections`).
- `usage` stores `MetricType` (`Attributes['type']`) and `EditLanguage` (`Attributes['language']`) under `as`. `TokenType` and `ChangeType` read `MetricType`, and `EditLanguage` is the same expression as the `code_edits` scalar.
- A filtered measure stores its filter as a hidden dimension. `AcceptedEditCount` filters `Attributes['decision']`; `usage` therefore needs no `decision` or `MetricName` dimension.
- Timestamp `min` and `max` expressions are stored under `as` for the `*FirstAt` and `*LastAt` fields used by `appears` detections. A query that writes `min(Timestamp)` or `max(Timestamp)` under an alias reads the state stored under `as`; a query that writes `min(_ts)` or `max(_ts)` reads raw rows.
- A dimension defined under `as` as a boolean (`HasSessionId`, `LongWait`) stores the condition without storing the id or the length. A query that writes the condition itself as a whole `WHERE` condition, such as `WHERE DurationMs >= 2000`, reads the dimension.
- `usage` serves scalars over its dimensions, such as `ModelFamily` over `Model`, and `code_edits`, whose `MetricName` condition is the filter of the stored edit-decision measures.
- Define each new measure as a named scalar on the view. Select the scalar in queries and list it under `measures` in the rollup.

## Known limits

- `telemetry_coverage` requires a nonempty `InstallationId`. `mcp_server_unused` requires other tool calls from the same installation and matches servers by the normalized name (`claude.ai Claude Docs` becomes `claude_ai_Claude_Docs`).
- **`skill_activations` fires again, and it is the only source of the
  invocation trigger.** The `skill_activated` event was absent from earlier
  builds (zero rows over 7 days when this pack was written) and is present now
  — 97 rows over 18 sessions in 3 days, carrying `SkillTrigger`
  (`user-slash` / `claude-proactive` / `nested-skill`) and `SkillSource`. The
  shipped skill surfaces count invocations: `skill_name` is set only on the
  `Skill` tool span that loads the skill, and the tool spans dispatched while
  the skill is active don't carry it. A panel that wants to show how a skill
  was reached reads `skill_activations`, the only stream with the trigger.
  Gate on emptiness rather than assuming either state.
- **The human veto is structurally absent from the stream.** `user_abort`
  never fires — zero rows in 16 days — so an Esc interrupt exists only as
  `[Request interrupted by user` text inside a transcript message body, and is
  reachable only by content match, not by any scalar. Formal rejections are
  rarer still (2 in 16 days). A dashboard that reports "friction" from
  `tool_decisions` alone is reporting the allowlist.
- **Approvals are not worth a panel here.** Measured over 7 days: ~19 k
  decisions, reject rate between 0 and 0.12 % — flat and near zero. The
  permission data is still on `tool_decisions` for anyone who needs it; nothing
  ships a surface for it, because a metric that never moves reads as broken
  rather than healthy.
- **No plan-limit telemetry.** Claude Code passes the 5h/weekly window
  utilization only to a status-line hook, not OTLP. The plan itself is on every
  signal as `anthropic.plan`. Nothing here reports window utilization:
  clock-aligned 5-hour buckets were tried and dropped, because a fixed bucket
  is not the rolling window it looks like.
- **Span coverage follows the environment.** The integration sets the traces
  flags for the processes it configures; sessions from machines or surfaces it
  doesn't reach may carry no spans. TTFT, per-MCP-tool detail, approval waits,
  and the session timeline are span-sourced — events remain the coverage
  floor for tools and reliability.
- **Content is gated.** `PromptText`, `ResponseText`, `ToolCommand`, and
  `ToolFilePath` appear only when the content gates are on
  (`redact_content: false`, the default — see INTEGRATION.md). Under
  `redact_content: true` they are empty, and so is every transcript-sourced
  message body and `ErrorMessage`: the session transcript surfaces render
  structure only. Counts, hashes, lengths, timings, tokens, status codes,
  decisions and tool/skill/MCP names are unaffected.

## Weekly report

`reports.workflows.json` emits one `noemata.report` record for the deployment every Monday at 07:00 UTC. A week without cost emits none. Use `reports.workflows.overrides.json` to change its schedule or disable it. The record lands in `@opentelemetry/views/extractions`; the workflow does not send notifications.

The body states the cost and its change from the week before, the number of turns and their average cost, the three models and three users whose cost changed most, the three most expensive turns with their reasons, the extra cost of cache misses, and the minutes spent in approval waits of at least two seconds. The report contains user emails and session IDs, but no session titles. `report.cost_usd` holds the cost.

## Icon

`icon-light.svg` and `icon-dark.svg` hold the Claude mark from [Simple Icons](https://simpleicons.org/icons/claude) 12.14.0, as bundled by `react-icons` 5.7.0 (`SiClaude`). Simple Icons publishes the project under [CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md) and lists no separate license or brand guidelines for this mark. The license waives no trademark rights, and the Simple Icons [disclaimer](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md) asks users to seek permission from the brand where required. Claude is a trademark of Anthropic, PBC. The pack uses the mark only to identify the integration. The files scale the mark to 20 of 24 units and fill it with the muted text colors `#52525b` (light) and `#a1a1aa` (dark).
