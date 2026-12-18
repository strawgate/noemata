# Codex data reference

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

The frame pack is verified against Codex 0.142.5 and 0.160.0 data from CLI, desktop, IDE, exec, SDK, child-agent, MCP, skill, app, and automated-reviewer flows. Codex schemas change without a compatibility guarantee; verify new fields against live data before adding them here.

## Collected sources

| Source             | Identification                                                                                                                     | Contents                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native events      | `service.name = 'codex'`, `ScopeName = 'codex_otel.log_only'`                                                                      | Conversation starts, prompts, API and stream activity, tool decisions and results, startup, and transport failures.                                      |
| Native sums        | `service.name = 'codex'` in `otel_metrics_sum`                                                                                     | Thread, turn, tool, MCP, reviewer, skill, feature, compaction, WebSocket, shell, SQLite, and memory counters.                                            |
| Native histograms  | `service.name = 'codex'` in `otel_metrics_histogram`                                                                               | Token usage, turn responsiveness, tool and MCP latency, Responses API latency, reviewer work, startup phases, skill selection, and app catalog activity. |
| Rollout transcript | `ScopeName = 'com.openai.codex.transcript'`, `EventName = 'codex.transcript.<type>'` or `'codex.transcript.<type>.<payload type>'` | Thread metadata, turn context, events, response items, world state, compactions, conversation content, token snapshots, and completed work items.        |
| Session index      | `ScopeName = 'com.openai.codex.transcript'`, `EventName = 'codex.session_index'`                                                   | Optional thread title and index update time.                                                                                                             |

The collector tails new records from `CODEX_HOME/sessions/**/rollout-*.jsonl` and `CODEX_HOME/session_index.jsonl`; `CODEX_HOME` defaults to `~/.codex`. Existing file contents are not backfilled when collection begins. A complete JSONL record must be at most 4 MiB and end with a newline.

## Normalized identity

- `service.name` is `codex` for every native Codex surface.
- `codex.surface` is `cli`, `desktop`, `ide`, `exec`, `sdk`, or `mcp` when the source service identifies one of those launch paths.
- `session.id` comes from native `conversation.id`, the rollout filename, or the session-index `id`.
- `SessionId` reads `LogAttributes['session.id']`. The text index on `mapValues(LogAttributes)` can use a comparison on it, so `@codex/threads/{SessionId}` reads only the granules that hold the thread.
- Native records retain Codex attributes such as `originator`, `session_source`, `model`, `app.version`, and `auth_mode` when emitted.
- Transcript records receive available `user.id`, `user.account_id`, `user.email`, and default `organization.id` claims from `auth.json` when Noemata writes the collector configuration. Tokens and API keys are discarded. The `logs` view reads `user.id` as `AccountId`: the OpenAI account ID (`user-…`) from the `auth.json` claims, not an installation ID.

## Log semantic layer

`@codex/views/logs` imports `@opentelemetry/views/logs` and exposes these tables:

| Table                | Row set and derived fields                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native_events`      | Native Codex events with API status, duration, success, event kind, tool, call, agent, MCP server, startup `McpServers` inventory, `StartupPhase`, `StartupStatus`, `IsStartupFailure` (status `failed` or `join_failed`), decision, error, response-token fields including `CacheWriteTokens`, `ServiceTier` (`standard` when Codex sends no tier, `fast` for `priority`), and the aggregate `ConversationStartCount`. |
| `sandbox_outcomes`   | `codex.sandbox_outcome` events with outcome and per-group escalation count.                                                                                                                                                                                                                                                                                                                                             |
| `threads`            | Every rollout record plus the native `codex.user_prompt` and `codex.sse_event` events. Use it to list threads: `HasTranscript`, `LastActive`, `ThreadResponseCount`, and `ThreadTokens` (the transcript total, or the sum of response tokens without one). `TranscriptTurnCount` and `TranscriptMessageCount` are null without a transcript. `ConversationState` is `not_collected`, `redacted`, or `available`.        |
| `transcripts`        | All rollout records except session-index entries, with record type, payload type, ordinal, model, surface, response role and content kinds, visible-conversation classification, thread activity, message count, and turn count.                                                                                                                                                                                        |
| `session_meta`       | Thread source, parent thread, child-agent flag, working directory, worktree, workspace, Git branch, repository (the last two path segments of a network Git remote, without its host or credentials; empty for local paths), provider, Codex version, context window, and dynamic-tool count. The view exposes per-thread workspace, branch, repository, parent, source, CLI version, and model provider scalars.       |
| `session_titles`     | Optional session-index titles keyed by thread ID. `ThreadTitle` holds the latest indexed title, and `ThreadLabel` uses `Thread` and the last 8 characters of the ID when the title is empty.                                                                                                                                                                                                                            |
| `turn_contexts`      | Turn ID, model, reasoning effort, approval policy, approvals reviewer, raw sandbox policy, sandbox mode, network access, collaboration mode, personality, and working directory.                                                                                                                                                                                                                                        |
| `task_events`        | Started, completed, and aborted turns with duration, time to first token, and abort reason.                                                                                                                                                                                                                                                                                                                             |
| `token_updates`      | Last-turn and cumulative token snapshots, model context window, context utilization, rate-limit plan and utilization, reset time, and credit balance.                                                                                                                                                                                                                                                                   |
| `response_records`   | Transcript `token_usage_record`, `turn_context`, and `compacted` records, plus completed native responses for their service tier. Fields: `IsResponseRecord`, `IsCompactionRecord`, `RecordTurnId`, `RootTurnId`, `ResponseId`, `RecordModel`, `RecordEffort`, `RecordServiceTier`, and the `Record*Tokens` counts.                                                                                                     |
| `item_events`        | Completed work items with type, status, duration, turn identity, exit code, changed-file count, and aggregate command, file-change, and MCP work-item measures.                                                                                                                                                                                                                                                         |
| `command_executions` | Command, working directory, source, exit code, success, failures, and latency.                                                                                                                                                                                                                                                                                                                                          |
| `mcp_item_calls`     | MCP server, tool, read-only hint, status, and failure counts from transcript work items.                                                                                                                                                                                                                                                                                                                                |
| `file_changes`       | File-change batches and changed-file counts.                                                                                                                                                                                                                                                                                                                                                                            |
| `extension_calls`    | Extension kind and action.                                                                                                                                                                                                                                                                                                                                                                                              |
| `response_items`     | Messages, reasoning, function calls, custom tool calls, matching outputs, content-kind metadata, and whether a user-role message is visible conversation content.                                                                                                                                                                                                                                                       |
| `compactions`        | Explicit compacted records. The matching completed context-compaction work item remains available through `item_events`.                                                                                                                                                                                                                                                                                                |

`native_events`, `transcripts` and `session_titles` select their rows on the physical `EventName` column. The collector sets it from each native event's `event.name`, to `codex.session_index` for session-index entries, and to `codex.transcript.<type>` for a rollout record, extended with `.<payload type>` when the record's payload has a `type` (`event_msg`, `response_item`). The transcript streams select their rows on that column — `token_updates` on `codex.transcript.event_msg.token_count`, `response_items` on the `codex.transcript.response_item` prefix — so a scan does not parse `payload` for every row. A rollout record ingested by a collector without the payload-type statement carries only `codex.transcript.<type>` and appears in none of the `event_msg` or `response_item` streams. The `@opentelemetry/views/logs` scalar `EventLabel` falls back to `LogAttributes['event.name']`, so a filter on it reads the attribute map of every row in the window.

`HostName` is the Kubernetes node name when set and `host.name` otherwise; the version workflows and the `host_versions` rollup read `HostName`. `IsFailedRequest` marks a native event with `success = 'false'` or a non-2xx `ApiStatusCode`; `ModelRequestFailureCount` and the failure table on `@codex/reliability` read it. `token_updates` carries `MaxRateLimitUsed`, the highest primary rate-limit use.

Current rollout record types include `event_msg`, `response_item`, `session_meta`, `turn_context`, `world_state`, `compacted`, and `token_usage_record`. A `token_usage_record` holds the turn ID, response ID, model, and token usage of one response; no table reads it. Current completed work-item types include `CommandExecution`, `Reasoning`, `McpToolCall`, `AgentMessage`, `FileChange`, `Extension`, `UserMessage`, and `ContextCompaction`.

## Metric semantic layer

Codex 0.142.5 exports the measures used by this pack with delta aggregation temporality. Every counter and distribution in the views declares `temporality: "delta"`.

Counters read the exporter's non-nullable `Value` column and declare
`nullable: false`. Distributions and their readings do not accept counter guarantees.

`@codex/views/metrics_sum` exposes:

- `codex_counters` for the full normalized sum stream.
- `tool_metrics` for `codex.tool.call` and `codex.tool.unified_exec`.
- `mcp_metrics` for MCP calls, errors, and protocol discovery.
- `review_metrics` for automated reviewer decisions.
- `skill_metrics` for skill injection and shadow selection.

The base counter table retains feature state, WebSocket, SQLite, and shell-snapshot dimensions for ad hoc queries. Measures include threads started, conversation turns, tool calls and failures, MCP calls and failures, reviewer decisions and denials, skill injections and failures, skill selection, compactions, WebSocket requests and failures, shell snapshots, SQLite initialization failures, and memory events.

`@codex/views/metrics_histogram` exposes:

- `token_usage` for total tokens, tokens per turn, and the token-type composition.
- `turn_performance` for end-to-end duration, time to first token, and time to first message.
- `tool_performance` and `mcp_performance` for latency distributions.
- `model_performance` for Responses API inference and client-overhead latency. Codex defines these metrics, but Codex 0.142.5 and 0.160.0 did not emit them on the surfaces observed in live data, so the chart is usually empty.
- `review_performance` for automated reviewer duration and token usage.
- `startup_performance` for startup-phase duration.
- `skill_selection` for selection latency, catalog size, and selected entries. Codex 0.177 removed the `codex.skills.shadow_selection` metrics these measures read, so they are empty for newer versions.
- `app_performance` for installed-app duration and connector/tool counts.

Common metric dimensions include surface, originator, session source, model, app version, auth mode, tool, command category, sandbox, MCP server and tool, status, reviewer action and decision, risk, approval source, skill, invocation type, selection method, startup phase, app operation outcome, and trigger.

## Interpretation rules

- `token_type = 'total'` is the non-overlapping total used for token totals and tokens per turn. Cached input is a subset of input, and reasoning output is a subset of output. Summing every token type overcounts usage.
- Transcript `total_token_usage` values are cumulative snapshots. Thread totals use the latest snapshot; they are never summed.
- Thread message counts include visible user and assistant messages. They exclude developer messages and user-role records that contain only injected context.
- Transcript compactions use explicit `compacted` records. The native compaction measure uses `codex.task.compact`; `codex.rollout_compression.materialize` describes rollout storage materialization.
- Native metric rows currently have no reliable thread ID. Use them for aggregate model, surface, tool, MCP, skill, reviewer, startup, and reliability analysis. Use transcript tables for a specific thread.
- Desktop transcripts can record injected plugin recommendations, `AGENTS.md` instructions, and environment context as separate user-role messages. The conversation view hides records whose content kinds contain only injected context; `response_items` retains them for ad hoc queries.
- The pack estimates each completed response (`codex.sse_event` with `response.completed`) from the model, requested service tier, and date in `llm_pricing.arrow`. Live data from Codex 0.142.5 to 0.178.0-alpha.5 contained no `codex.turn_cost` events. Cached input and cache-write tokens are subsets of input tokens; reasoning tokens are a subset of output tokens. Models with long-context rates in the table (GPT-5.4, GPT-5.5, GPT-5.6, and GPT-6) use those rates above 272,000 input tokens. Estimates exclude regional processing and data-residency surcharges.
- Codex reports cache writes in `cache_write_token_count` and provides no cache lifetime. The estimate uses the 30-minute rate for every cache write. OpenAI's 12-hour cache-write rate is twice the 30-minute rate, so the estimate understates those costs by half.
- `service_tier` records the requested tier. Codex 0.162 sends `priority` for Fast mode, `flex`, `ultrafast` (from 0.162.0, for gpt-6-astra and gpt-6.1-sol), or no tier for standard processing. A Fast request downgraded by the API is still priced at Fast rates. The observed live data contained only empty and `priority` values.
- All responses in the observed live data had `auth_mode = 'Chatgpt'`. ChatGPT sign-ins use plan limits and credits rather than per-token billing; their estimates show API-equivalent costs. Responses without a matching price row count as unpriced and are excluded from cost totals. The Cost tab shows the unpriced count beside each total, and `unpriced_model` records a recommendation for each model without a price.
- The managed integration exports native logs and metrics. It does not enable a trace exporter, and the pack has no trace view.
- Session-index titles are sparse, especially for child agents. A thread without a title shows the last 8 characters of its ID, because threads created within about a minute share the first 8.
- Ephemeral threads, such as `codex exec --ephemeral` runs and the desktop app's helper requests, write no rollout file. They appear only in native events. In 7 days of live data, 163 of 189 threads had no transcript. The thread table lists them after the threads with a transcript.
- The collector removes credentials from the Git remote URL in `session_meta` records, in both `Payload` and `Body`. With `collect.collector: external`, the URL is stored as Codex wrote it.
- Under `redact_content`, message text, tool arguments and results, commands, file changes, reasoning, instructions, error messages, and thread titles are not stored. Scalars that read those fields are empty.
- A sandbox policy without `network_access` uses the Codex policy default: disabled for `read-only` and `workspace-write`, enabled for `danger-full-access`. Unknown policy types remain `unknown`.
- Rollout JSONL is an undocumented operational format. Unknown record and item types remain available in `transcripts` and `item_events` even before a specialized table is added.

## Price table

`llm_pricing.arrow` ships with the pack at `@frames/@codex/llm_pricing.arrow`. `packages/integrations/codex/llm_pricing.json` contains the same rows for review. Each row holds a model, service tier (`standard`, `fast`, `flex`, or `ultrafast`), validity dates, and USD rates per 1M tokens for input, cached input, cache writes, and output. Rows can include separate long-context rates. `valid_from` is inclusive, and `valid_until` is exclusive. A null `valid_from` means the row has no lower date bound; a null `valid_until` marks the current rate.

- Refresh with `pnpm --filter @noemata/dev-cli update:codex-pricing`. The script reads LiteLLM's model price catalog, fails when models.dev reports different standard rates, and prints the rows that changed. A changed rate closes the current row on the run date and opens a new row on the same date.
- A model that OpenAI no longer lists on its pricing page keeps its current row, so responses from a model that is still served keep their last list price. The script never adds `valid_until` for a model that LiteLLM drops.
- Compare the changed rows with https://developers.openai.com/api/docs/pricing before committing. Backdate a price change by editing `valid_from` and `valid_until` in `llm_pricing.json`, then rebuild the Arrow file with `node apps/dev-cli/scripts/update_codex_pricing.ts --arrow-only`.
- `response_costs` reads `session.id`, `model`, `auth_mode`, `event.kind`, `service_tier`, and four token counts from `LogAttributes`. Without a projection, ClickHouse reads each granule's attribute map because Codex rows share granules with other services. On the demo deployment, the seven-day query took about 5 s without a projection. The query sets `query_plan_direct_read_from_text_index = 0`, because a `WHERE` clause over text-indexed attribute maps disqualifies every projection. With an existing projection ordered by `ScopeName`, the query took 0.45 s; without a projection, the setting changed the time from 4.6–4.8 s to 3.5–4.7 s.
- For deployments without a suitable projection, enable the stored columns for these attributes (`logs_session_id`, `logs_model`, `logs_event_kind`, `logs_service_tier`, `logs_auth_mode`, and the four `native_events_*` token columns) with `logs_by_service_time`. On a local ClickHouse 26.8 copy of one day of live `otel_logs` (3.2M rows across services, four threads), the stored columns reduced query CPU time by about 65%, and the projection reduced rows read from 2.8M to 25k. The stored columns added about 5% to insert time; the projection added about 10%.

## Turns, cache misses, and compactions

`codex.templates.json` ships five relations: `turns`, `explained_turns`, `conversation_requests`, `cache_misses`, and `compaction_costs`. Use a relation in the `from` of a query with `{ "@expr/use": "@frames/@codex/codex.templates.json#/expr/turns" }`. The frame's view must import `response_records`. The Codex relations use the same column names as the Claude Code relations where their data overlaps.

- The relations read `token_usage_record` transcript records, which Codex writes from 0.153.0. Threads without transcripts have no rows. `response_costs` estimates cost for those threads by thread and model.
- `turns` has one row per `RootTurnId`. It includes child-thread responses in the turn that started them, reported by `SubagentCount` and `SubagentCost`. Thread routes filter out child threads, so both columns are 0 on those routes.
- Costs use `llm_pricing.arrow` and the long-context rate of each response. A response record has no service tier, so the relations match it to a native response in the same thread with the same input and output token counts within one second. If there is no match or matching native responses have different tiers, the relations use the tier of the latest earlier native response of the same model in the thread, then the earliest later native response, then `standard`. `UnpricedRequestCount` counts responses without a price row. `TurnCost` excludes them and is null when no response has a price.
- `CacheOutcome` applies the Claude Code cache-miss rule. Codex does not report cache lifetime or miss cause, so `CacheMissCause` is `model_changed`, `idle_over_1h`, or `unknown`. `IdleBeforeSeconds` measures from the previous response to the current response.
- `TurnReasons` lists conditions that apply to a turn: at least 50 requests; subagents costing at least 25% of the turn; a cache rebuild after at least an hour idle when input and cache writes cost at least 40% of the turn; output costing at least 40% of the turn; or a peak context of at least 200,000 tokens. The field is empty when no condition applies.
- The Overview attributes a cost change to turns, responses per turn, and cost per response using logarithmic mean weights. For total costs `now` and `before`, `L = (now - before) / ln(now / before)`; each factor contributes `L * ln(factor now / factor before)`. The three effects sum to the total change, independent of factor order. The table is empty when either period has no cost.
- `priced_responses` returns one row per native `response.completed` event with its list price. Its `transform` parameter moves the window. Cost totals use native events; turn costs use transcript records. Event-export gaps can lower cost totals relative to turn costs. In one live thread, 989 of 2,063 transcript responses had native events, and all missing events were from one day.
- `thread_repositories` returns each thread's repository from `session_meta`. The query reads up to 30 days before the selected window to include repositories for threads that started earlier. Threads without a transcript have no repository. In a 7-day sample of live data, 152 of 167 threads had no repository and accounted for 3% of the cost.
- Native events carry the user email; native metrics do not. Per-person numbers come from events, and metric measures such as `TokensPerTurn` cannot be split by user. API-key sign-ins report no email.
- A `compacted` record follows the response that performed the compaction. That response's cost is `SummaryCost`, and its input is `ContextBeforeTokens`. Child threads can copy a parent's `compacted` records without a preceding response; `compaction_costs` excludes those records.
- The relations read three days before and after the query window. After a longer gap, the next request has the outcome `first`.

## Frame composition

- Each hub tab exports reusable section templates such as `kpis`, `charts`, and `breakdowns`, then composes its `body` from local `@block/use` references.
- `codex.templates.json` defines the shared previous-period and `response_costs` expressions, parameterized tool and MCP detail KPIs, thread header queries, thread peek, badges, and thread table. `response_costs` returns estimated cost and response counts by thread, model, service tier, and sign-in.
- `codex.templates.json#/expr/visible_thread_titles` fills deferred thread titles from the caller's `visible` rows and `session_titles` view. A thread without a title shows the last 8 characters of its ID.
- `threads/thread.templates.json` owns the thread tabs and reuses the page-level thread context for identity and usage data. Activity and reliability KPIs share one query per source view, and both usage charts share one ordered token query.
- Add routes and overlays by composing these templates so that period semantics, sparse-title fallbacks, and query reuse remain consistent.

## Installed routes

| Route                                                         | Purpose                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@codex`                                                      | Alerts and changes, estimated cost, cost per turn, cache-miss cost, active users, cost drivers, active threads, token composition, completed work items, and responsiveness.                                                                                |
| `@codex/cost`                                                 | Estimated cost by model, thread, user, and repository; most expensive turns and their cost drivers; cache misses by cause; context at each thread's first request; tokens by model and type; context and rate-limit utilization; and context-heavy threads. |
| `@codex/work`                                                 | Commands, file changes, child threads, MCP work items, extension items, and execution failures.                                                                                                                                                             |
| `@codex/extensibility`                                        | Skill injection and selection, MCP activity, installed app catalog, and extension work.                                                                                                                                                                     |
| `@codex/reliability`                                          | Model transport, tool, MCP, turn, reviewer, Responses API, and startup reliability.                                                                                                                                                                         |
| `@codex/threads`                                              | Thread inventory and parent-child structure.                                                                                                                                                                                                                |
| `@codex/threads/{SessionId}`                                  | Conversation, activity, cost by turn, context per request, compaction costs, configuration, and reliability for one thread.                                                                                                                                 |
| `@codex/tools` and `@codex/tools/{ToolName}`                  | Tool inventory, call volume, failures, latency, surfaces, and native events.                                                                                                                                                                                |
| `@codex/mcp/servers` and `@codex/mcp/servers/{McpServerName}` | MCP server and tool activity, failures, and latency.                                                                                                                                                                                                        |
| `@codex/skills` and `@codex/skills/{SkillName}`               | Skill injections, failures, model and surface coverage, and shadow-selection behavior.                                                                                                                                                                      |
| `@codex/users` and `@codex/users/{UserEmail}`                 | Estimated cost, threads, responses, and tokens by user; each user page shows cost by model and repository, expensive turns, and threads.                                                                                                                    |

## Resources

The pack ships an `acceleration.resources.json` file in the folder of each view frame. Each file defines one entry per stored column, projection and rollup over the tables of that view:

- `@frames/@codex/views/logs/` holds the `logs_*` and `native_events_*` stored columns, the `logs_by_service_time` projection, and the rollups of the tables of `views/logs.frame.json`, such as `native_events`, `transcripts`, and `token_updates`.
- `@frames/@codex/views/metrics_sum/` holds the `metrics_sum_*` stored columns and the rollups of `codex_counters`, `tool_metrics`, `mcp_metrics`, `review_metrics`, and `skill_metrics`.
- `@frames/@codex/views/metrics_histogram/` holds the `metrics_histogram_*` stored columns and the rollups of the `*_performance`, `token_usage`, and `skill_selection` tables.

A page reads the entries of each view it imports. Every entry ships with `enabled: false`; a disabled entry is validated and is not installed. Enable entries in an `acceleration.resources.overrides.json` file beside the pack file that declares them, such as `@frames/@codex/views/metrics_sum/acceleration.resources.overrides.json`. The integration install preserves override files. An override entry can set `enabled` alone. An override entry with the same kind key replaces the fields it names, so `rollup.variants` is replaced as a whole. This `views/metrics_sum/acceleration.resources.overrides.json` enables one stored column and one rollup:

```json
{
  "resources": {
    "metrics_sum_tool": { "enabled": true },
    "tool_calls": {
      "enabled": true,
      "rollup": {
        "variants": {
          "1m": { "grain": "1m", "retention": "7d" },
          "1h": { "grain": "1h", "retention": "400d" }
        }
      }
    }
  }
}
```

The identity of a resource is `<file path>#<key>`, such as `@frames/@codex/views/metrics_sum/acceleration.resources.json#tool_calls`.

Stored-column entries are named `<table>_<attribute key>`, with dots in the key written as `_`:

- `logs_*` over `LogAttributes`: `session_id`, `conversation_id`, `event_name`, `originator`, `model`, `app_version`, `tool_name`, `mcp_server`, `success`, `http_response_status_code`, `error_message`, `id`, `log_file_name` (`log.file.name`), `event_kind`, `service_tier`, `auth_mode`. Over `ResourceAttributes`: `codex_surface`, `host_name`.
- `native_events_*` on `logs`, storing the expressions of the `native_events` token scalars as `Nullable(UInt64)`: `input_tokens` (`InputTokens`, `toUInt64OrNull(LogAttributes['input_token_count'])`), `cached_input_tokens` (`CachedInputTokens`), `cache_write_tokens` (`CacheWriteTokens`), `output_tokens` (`OutputTokens`). They are bound to `logs` so that `logs_by_service_time` can store them; queries on `native_events` read them through its chain. The thread ID expression reads `session.id`, `conversation.id`, `id` and `log.file.name`; store all four columns to avoid Map reads. The `payload` attribute contains rollout JSON and has no stored column.
- `metrics_sum_*` over `Attributes`: `originator`, `session_source`, `model`, `tool`, `success`, `server`, `status`, `action`, `decision`, `risk_level`, `skill`, `invoke_type`. Over `ResourceAttributes`: `codex_surface`.
- `metrics_histogram_*` over `Attributes`: `originator`, `model`, `token_type`, `tool`, `server`, `action`, `decision`, `risk_level`, `phase`. Over `ResourceAttributes`: `codex_surface`.

Rules for the stored columns and projection:

- View tables read an enabled, installed stored column when their scalars, aggregates or `where` use its expression. A query that writes the expression itself also reads the stored column when it reads raw rows, except inside a lambda, subquery or `WITH` entry, or in an unaliased select item. A table-qualified expression also reads the source map.
- Enable the stored columns of a table as a set. A query reads the whole attribute map unless every subscript it reads is stored, so a partial set gives no gain and can be slower. On a copy of live data, a query reading `session.id`, `conversation.id`, `id` and `log.file.name` took 438 ms with the map, 408 ms with the first two stored, and 46 ms with all four.
- `logs_by_service_time` is a `projection` entry on `logs`, ordered by `ServiceName` and `Timestamp`. It stores `ScopeName`, `EventName`, `SeverityNumber`, `SeverityText` and every `logs_*` and `native_events_*` stored column of the file, 3% of the size of a `SELECT *` projection. Enable it together with every `logs_*` and `native_events_*` column entry: an enabled projection item needs an enabled `column` entry that stores its expression. A `SELECT *` projection on the table does not contain stored columns, so a query that reads one cannot use it.
- No skip-index entries ship. On a stored column an index pruned granules without reducing CPU in every case measured on a copy of live data.

Each rollup entry ships the variants `1m` for 7 days, `5m` for 30 days, `15m` for 90 days and `1h` for 400 days. A query level reads an enabled, installed rollup when it names only the rollup's dimensions and stored measures and holds its `where` ("How queries read resources" in `@frames/@noemata/docs/accelerators/database-resources.md`). A query can write an aggregate inline under an alias and read the rollup when the rollup stores the required states for a listed measure. If the rollup stores only the aggregate without its `If` condition, the condition must read dimensions. A whole inline `WHERE` condition or `GROUP BY` expression can read the dimension that stores its definition. A `WHERE` condition that matches a condition in the rollup's `where` is dropped. Other inline expressions read raw rows. A rollup for one metric measure does not need a `MetricName` dimension because the measure filters select that metric's rows. Rollups for panels that filter `MetricName IN (…)` to a subset (`counter_rates`, `skill_injections`, `skill_selection_stats`, `app_catalog`) store `MetricName`. `FirstSeen` and `LastSeen` use `min` and `max` of `toDateTime64(Timestamp, 3, 'UTC')`.

| Entry                    | From                  | Dimensions                                                                                  | Stores measures for                                                                            |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `native_failures`        | `native_events`       | `EventName`, `ApiStatusCode`, `ErrorMessage`                                                | Model transport failures table; keeps only failing API, WebSocket and SSE events               |
| `model_requests`         | `native_events`       | none                                                                                        | Model request failure rate, `model_request_failures` workflow                                  |
| `host_versions`          | `native_events`       | `HostName`, `AppVersion`                                                                    | `codex_outdated` workflow, `new_app_version` workflow (first and last seen)                    |
| `mcp_native_calls`       | `native_events`       | `SessionId`, `McpServerName`, `McpServers`                                                  | `mcp_server_unused` workflow, native arm and startup inventory                                 |
| `thread_activity`        | `threads`             | `SessionId`                                                                                 | Thread tables and header (turns, messages, last activity)                                      |
| `thread_counts`          | `threads`             | `Surface`                                                                                   | Distinct active threads and turns (overview, threads page)                                     |
| `child_threads`          | `session_meta`        | `IsSubagent`, `Workspace`                                                                   | Child thread counts, threads by kind, work page workspaces                                     |
| `thread_tokens`          | `token_updates`       | `SessionId`                                                                                 | Thread token totals, peak context, `context_utilization_high`                                  |
| `token_pressure`         | `token_updates`       | `RateLimitPlan`                                                                             | Context and rate-limit pressure KPIs and chart, `rate_limit_utilization_high`                  |
| `work_items`             | `item_events`         | `ItemType`, `ItemStatus`                                                                    | Work page KPIs, item mix and summary, `command_failure_rate`                                   |
| `command_sources`        | `command_executions`  | `CommandSource`                                                                             | Command execution by source                                                                    |
| `turn_outcomes`          | `task_events`         | none                                                                                        | Turn outcome KPIs, abort rate                                                                  |
| `turn_context_flags`     | `turn_contexts`       | `SessionId`, `ApprovalPolicy`, `SandboxMode`, `NetworkAccess`, `TurnModel`                  | `relaxed_permissions` and `new_model` workflows                                                |
| `compaction_counts`      | `compactions`         | `SessionId`                                                                                 | `compaction_storm` workflow                                                                    |
| `mcp_item_servers`       | `mcp_item_calls`      | `McpServerName`, `McpSuccess`                                                               | `mcp_call_errors` and `new_mcp_server` workflows                                               |
| `startup_failures`       | `native_events`       | `AppVersion`; keeps only `codex.startup_phase` events with status `failed` or `join_failed` | `startup_failures` workflow                                                                    |
| `sandbox_escalations`    | `sandbox_outcomes`    | `SessionId`                                                                                 | `sandbox_escalations` workflow                                                                 |
| `tool_calls`             | `tool_metrics`        | `ToolName`, `Surface`                                                                       | Tools page and tool detail call counts and failures                                            |
| `mcp_calls`              | `mcp_metrics`         | `McpServerName`, `McpToolName`, `MetricStatus`                                              | MCP server pages and extensibility MCP tables                                                  |
| `reviewer_decisions`     | `review_metrics`      | `GuardianAction`, `GuardianRiskLevel`, `GuardianDecision`                                   | Automated reviewer decisions                                                                   |
| `skill_injections`       | `skill_metrics`       | `MetricName`, `SkillName`, `SkillInvokeType`, `SkillStatus`                                 | Skills page and extensibility skill counts                                                     |
| `skill_injection_detail` | `skill_metrics`       | `SkillName`, `Model`, `Surface`, `SessionSource`, `SkillInvokeType`, `SkillStatus`          | Skill detail page                                                                              |
| `skill_models`           | `skill_metrics`       | `SkillName`; keeps only `codex.skill.injected` rows with a model                            | Skill detail distinct model count                                                              |
| `counter_rates`          | `codex_counters`      | `MetricName`                                                                                | Reliability failure-rate KPIs (tool, MCP, reviewer)                                            |
| `token_totals`           | `token_usage`         | `Model`, `Surface`                                                                          | Token totals and tokens per turn, by model and surface                                         |
| `token_types`            | `token_usage`         | none                                                                                        | Token composition (uncached input, cached input, output excluding reasoning, reasoning output) |
| `turn_latency`           | `turn_performance`    | none                                                                                        | Turn duration and time to first token                                                          |
| `tool_latency`           | `tool_performance`    | `ToolName`                                                                                  | Tool latency                                                                                   |
| `mcp_latency`            | `mcp_performance`     | `McpServerName`, `McpToolName`                                                              | MCP latency                                                                                    |
| `model_latency`          | `model_performance`   | none                                                                                        | Responses API latency                                                                          |
| `reviewer_latency`       | `review_performance`  | `GuardianAction`, `GuardianRiskLevel`, `GuardianDecision`                                   | Reviewer latency and tokens                                                                    |
| `startup_latency`        | `startup_performance` | `StartupPhase`                                                                              | Startup phase latency                                                                          |
| `skill_selection_stats`  | `skill_selection`     | `MetricName`                                                                                | Skill selection latency and catalog sizes                                                      |
| `app_catalog`            | `app_performance`     | `MetricName`                                                                                | Installed connector and tool counts                                                            |

Rollup `where` clauses and filtered measures limit the rows each rollup stores. `native_failures` stores rows that match the failure-table filter. `ActiveThreadCount`, `ChildThreadCount` and `ModelCount` use `uniq` states; `thread_counts`, `child_threads` and `skill_models` store sketches instead of `SessionId` or `Model` dimensions. The `thread_*` rollups group by `SessionId`. The `mcp_native_calls` rollup stores `ConversationStartCount` and `EventToolCallCount` for `mcp_server_unused`. It stores tool-result and conversation-start events.

No rollup can store these queries:

- The thread detail page (`threads/{SessionId}`) reads one thread without a time window, and the tool detail table reads per-row events.
- `extension_calls` queries read `work_items` through `ItemType`; no separate rollup exists.

## Detection rules (`detectors.workflows.json`)

All 17 rule guides include evidence cells between **Levels** and **Next steps**.
Thread rules show context use or estimated response cost alongside the thread page's activity
and configuration panels. Other cells show evidence on the hub for MCP servers,
rate-limit plans, app versions, hosts, users, deployment request and command failures,
or models (`new_model` and `unpriced_model`). Where relevant, the cells reuse the hub's Reliability
charts, failures table, and Work breakdowns. Templates filter by the instance's
groups through `detection_group` and shade firing windows. Thread and MCP
server guides bind `SessionId` or `McpServer` in `extend` and link to the thread
or server page from their prose. The
**Next steps** paragraphs refer to the evidence cells and hub tabs.

Fleet currency compares numeric release components and prerelease identifiers,
orders a prerelease below its release, and ignores build metadata.
The seven-day grace is keyed by host; version changes do not reset it.

The September 7 historical replay of `codex_outdated` persisted one successful daily
run with a 8262ms p95 in `noemata_wt_noemata20` (replay `f72c651c-3860-484b-b54c-e8cc118401b2`).
This is a single-sample measurement.

The September 7 accelerated replay persisted these complete daily schedules in
`noemata_wt_noemata20`. Durations are exact p95s of persisted run records; all
runs completed successfully.

| Rule                       | Runs |    p95 | Replay                                 |
| -------------------------- | ---: | -----: | -------------------------------------- |
| `context_utilization_high` |  288 | 5987ms | `6a050726-0167-4185-ae27-6a2061414cde` |

Configured limits cap alert or recommendation admission; every group remains
available for recovery evaluation. Context, compaction, sandbox-escalation,
and thread-cost rules admit at most 20 instances each.

`mcp_server_unused` reads the comma-separated `McpServers` inventory from native `codex.conversation_starts` events. Live validation found this inventory on 58 starts over seven days; `session_meta.dynamic_tools` was absent. Only threads with recorded MCP calls establish coverage. Calls from either native events or transcript MCP items suppress the recommendation for that server across the deployment. Threads without call coverage do not establish that a server is unused. Missing user IDs prevent per-user attribution.

The 2026-09-07 historical replay measured a 12.93s whole-invocation p95 for `mcp_server_unused` across one daily occurrence, with no failures. Replay `b4d5c2b9-1da8-4728-862f-dce2728fa1fe` stores its output in `noemata_wt_noemata20`; this is a one-sample measurement.

`detectors.workflows.json` defines each rule. A rule with parameters uses a template in `workflows.templates.json`; every other rule holds its `execute` inline. The `Default` column records whether each workflow runs after installation and what it records. Rules marked with † need a deployment-specific threshold and remain disabled. A `detectors.workflows.overrides.json` overlay can change `enabled` and `schedule`. It can change template parameters or replace inline `execute` logic.

Detection records set `noemata.frame_id` when their group columns identify a frame route. The runtime infers the page from `SessionId` and `McpServerName`. `mcp_server_unused` sets `observed_route` to the MCP server page because its group uses configured server names.

| Rule                     | Default        | Kind           | Variant   | Behavior                                                                                                                   |
| ------------------------ | -------------- | -------------- | --------- | -------------------------------------------------------------------------------------------------------------------------- |
| `model_request_failures` | on · fault     | fault          | threshold | model request failure rate > 20% with ≥ 10 requests; resolves under 10%                                                    |
| `mcp_server_unused`      | on · recommend | recommendation | threshold | Daily, a server in a covered thread's startup inventory has no native or transcript MCP calls over seven days.             |
| `command_failure_rate`   | on · fault     | fault          | threshold | command executions failing > 50% with ≥ 10 runs — agents fail commands legitimately, so the bar means a broken environment |
| `mcp_call_errors`        | on · fault     | fault          | threshold | per-server MCP item-call failure rate > 30% with ≥ 5 calls                                                                 |
| `new_mcp_server`         | on · change    | change         | appears   | an MCP server not seen in 30 days is called; carries no alert level                                                        |
| `new_model`              | on · change    | change         | appears   | a model not seen in 30 days appears in turn contexts; carries no alert level                                               |

| Rule                          | Default        | Kind           | Variant   | Behavior                                                                                                                                                                          |
| ----------------------------- | -------------- | -------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context_utilization_high`    | on · fault     | fault          | threshold | Latest context use exceeds 95% per thread; tracks at most 20 threads.                                                                                                             |
| `rate_limit_utilization_high` | on · fault     | fault          | threshold | Primary rate-limit use exceeds 90% per plan.                                                                                                                                      |
| `startup_failures`            | on · fault     | fault          | threshold | Startup-phase events have the status `failed` or `join_failed`, grouped by app version.                                                                                           |
| `compaction_storm`            | on · fault     | fault          | threshold | At least five explicit compaction records per thread in one hour; 24 hourly replay runs passed, p95 5.07s.                                                                        |
| `sandbox_escalations`         | on · fault     | fault          | threshold | More than five escalated sandbox outcomes per thread in one hour.                                                                                                                 |
| `new_app_version`             | on · change    | change         | appears   | App version not seen in 30 days; records a version change without an alert level.                                                                                                 |
| `relaxed_permissions`         | on · change    | change         | appears   | A user runs with full sandbox access, network access, or the `never` approval policy in a sandbox that allows writes. Warning severity, once per user and combination in 30 days. |
| `thread_cost_outlier`         | on · fault     | fault          | threshold | Estimated thread cost exceeds $1 and ten times the cohort median; tracks at most 20 threads.                                                                                      |
| `unpriced_model`              | on · recommend | recommendation | threshold | A model completed responses in the last day that have no price row; daily, one per model.                                                                                         |
| `codex_outdated`              | on · recommend | recommendation | threshold | Latest app version per host trails the newest observed version for seven days.                                                                                                    |
| `credit_balance_low`          | off · site     | fault          | threshold | Latest credit balance falls below minimum_credits (default 10); disabled until configured.                                                                                        |

Transitions carry the [detection record convention](/docs/reference/alert-events)
and land on `@opentelemetry/views/alerts`.

## Weekly report

`reports.workflows.json` emits one `noemata.report` record for the deployment every Monday at 07:00 UTC. A week without cost emits none. Use `reports.workflows.overrides.json` to change its schedule or disable it. The record lands in `@opentelemetry/views/extractions`; the workflow does not send notifications.

The body states the cost and its change from the week before, the number of turns and their average cost, the three models and three users whose cost changed most, the three most expensive turns with their reasons, and the extra cost of cache misses. Turns and cache misses come from transcripts, so their cost can differ from the total. The report contains user emails and thread IDs, but no thread titles. `report.cost_usd` holds the cost.
