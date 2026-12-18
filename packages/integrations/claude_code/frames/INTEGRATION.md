# Claude Code — integration

## What this integrates

[Claude Code](https://www.anthropic.com/claude-code) is Anthropic's coding
agent CLI. Telemetry reaches Noemata through two parallel channels:

1. **Native OTLP** — Claude Code's built-in exporter pushes metrics,
   native-OTLP event logs, and (on v2.1.x+ behind a beta flag) traces over
   OTLP/HTTP. Records carry `service.name = "claude-code"`.
2. **Filelog** — every conversational event is persisted to
   `~/.claude/projects/<workspace>/<session>.jsonl`. The collector's
   `filelog` receiver tails those files and turns each line into a log
   record stamped `service.name = "claude-code"` and scope
   `com.anthropic.claude_code.transcript`. A transform on the dedicated
   filelog pipeline normalizes the shared keys into the events' vocabulary
   (`sessionId → session.id`, `requestId → request_id`,
   `promptId → prompt.id`, `version → app.version`,
   `entrypoint → app.entrypoint`, `toolUseID → tool_use_id`,
   `retryAttempt → attempt`, `apiErrorStatus → status_code`), lifts `model`
   out of the nested `message` blob, and sets `EventName` to
   `transcript.<type>`.

The frame pack layers on the `@opentelemetry/views/*` base views: three Claude
Code base views (`views/metrics`, `views/spans`, `views/logs`) carry every
derived field, and the dashboards build on them. The `@claude_code` hub declares
four sections in `routes.children` — Overview, Usage, Work and Reliability —
each addressable at `@claude_code/<key>` and rendered into the hub's outlet by
an `@block/tabs` `children` strip. Each section body lives in its own
`tabs/<key>.templates.json` file (a `body` template built from per-panel
templates) and is pulled in with `@block/use`; shared badges and the sessions
table sit in `claude_code.templates.json`. The pack's [`README.md`](README.md) (installed at
`@frames/@claude_code/README.md`) is the verified reference for what each
signal carries and how to query it.

## Upstream references

- [Claude Code monitoring & usage docs](https://code.claude.com/docs/en/monitoring-usage) — canonical telemetry schema.
- [Model Context Protocol spec](https://modelcontextprotocol.io/specification) — MCP tool-call shape.

## Enabling telemetry

By default the native OTLP stream is **metadata only** — token counts, costs,
durations, tool names, status codes, span timings. None of the prompt,
tool-argument, or conversation _content_ rides on it until you open one of the
[content gates](#content--privacy-gates) below. Transcript message content
comes from a different channel entirely: the `filelog` receiver tailing the
on-disk session JSONL, which is always on regardless of these variables.

Set these in the environment or in `~/.claude/settings.json` `env` (managed
settings take precedence and can't be overridden by users).
`CLAUDE_CODE_ENABLE_TELEMETRY=1` is the master switch — nothing below takes
effect without it.

### Noemata's defaults

`noemata init`, `config`, and `integration reinstall` patch the `env` block of
`~/.claude/settings.json` to point Claude Code at the local collector — with
`integrations.external_edits` on, which setup asks about once. Beyond
the enable/exporter/endpoint basics, this integration also sets:

| Variable                              | Default set | Why                                                                                 |
| ------------------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| `OTEL_METRICS_INCLUDE_VERSION=1`      | always      | Segment metrics by CLI `app.version` (off upstream).                                |
| `OTEL_METRICS_INCLUDE_ENTRYPOINT=1`   | always      | Segment metrics by launch surface `app.entrypoint` (off upstream).                  |
| `OTEL_METRICS_INCLUDE_REPOSITORY=1`   | always      | Add the Git repository to metrics and events (off upstream; Claude Code ≥ 2.1.269). |
| `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1` | always      | Propagate `traceparent` through a custom `ANTHROPIC_BASE_URL` proxy.                |
| `OTEL_LOG_USER_PROMPTS`               | `1`         | Prompt text onto the stream (else `<REDACTED>`). `0` under redaction.               |
| `OTEL_LOG_TOOL_DETAILS=1`             | always      | Tool params/input onto tool events + span attributes.                               |
| `OTEL_LOG_TOOL_CONTENT`               | `1` †       | Tool input/output content in span events. `0` under redaction.                      |
| `ENABLE_BETA_TRACING_DETAILED=1`      | always †    | The `claude_code.hook` span + prompt/response detail — see below.                   |
| `BETA_TRACING_ENDPOINT=<collector>`   | always †    | Required companion; the flag alone is inert.                                        |
| `OTEL_LOG_ASSISTANT_RESPONSES=0`      | redaction   | Tri-state upstream; unset it follows `OTEL_LOG_USER_PROMPTS`.                       |
| `OTEL_LOG_RAW_API_BODIES=0`           | redaction   | Raw API bodies, which can be written straight to disk.                              |

## Redaction

`claude_code.redact_content` in `noemata.json` (under
`integrations.installed.claude_code`, default `false`) guarantees that **no
conversation content is stored**:

```jsonc
{
  "collect": {
    "integrations": {
      "installed": {
        "claude_code": { "redact_content": true }, // store no content at all
      },
    },
  },
}
```

| Not stored                                                                             | Still stored                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| User prompts, assistant responses, system prompts                                      | Their hashes, lengths and counts                                   |
| Tool inputs and results (Bash commands, file paths, diffs, stdout)                     | Tool, skill, subagent, MCP server and plugin **names**             |
| Session titles (`aiTitle`, `customTitle`, `title`), prompt suggestions, queued prompts | Session ids and slugs, the message graph incl. `logicalParentUuid` |
| Tool definitions (`tools`), hook definitions, attachments, file-history snapshots      | Hook names/events, counts, decisions, permission modes             |
| API request/response bodies                                                            | Identity, `cwd`, `gitBranch`, timings, tokens, cost                |
| Span **status messages** — Claude Code sets them from the raw tool error               | Span status **codes**, `status_code`, retry/compaction state       |

**Where it is enforced.** Content that costs no metadata to suppress is stopped
at the source, in `settings.json`: `OTEL_LOG_USER_PROMPTS=0` (which also covers
assistant responses, the `system_prompt` event and the model output on spans),
`OTEL_LOG_TOOL_CONTENT=0`, `OTEL_LOG_ASSISTANT_RESPONSES=0` and
`OTEL_LOG_RAW_API_BODIES=0` — the last because raw bodies can be routed to a
directory no collector transform can reach.

**Everything else is dropped at the collector, not at the source**, because
Claude Code's own `OTEL_LOG_TOOL_DETAILS` gate cannot separate tool _names_ from
tool _inputs_: closing it would erase the custom skill, subagent, MCP server and
plugin names redaction keeps. So it stays on and the transforms strip the
content instead. **Tool inputs, tool results and whole transcript files
therefore do leave Claude Code and reach the collector process before being
dropped** — over the network when the collector is not on this host. Redaction
bounds what is _stored_, not what is _sent to your own collector_.

**Both streams' attributes are allowlisted by exact key** — `keep_keys` over a
list, never a denylist and never a pattern. A pattern decides for keys nobody
has looked at: a `*_tokens` shape would store `auth_tokens` on the suffix alone.
Exact keys also let a namespace be split on the evidence — from `gen_ai.*` the
list takes what semconv defines as metadata (`request.model`, `usage.*`,
`tool.name`, …) and leaves its message-bearing attributes off. Every stored
attribute is one somebody put on the list in `redact_content.ts`.

The record's non-attribute content is cleared explicitly alongside it: the
transcript's raw JSONL `Body`, the event body, and the span status message. The
`message` blob's `role`, `stop_reason`, `id` and `usage.*` are lifted to flat
attributes before it goes. The MCP server and tool names are lifted out of
`tool_parameters`, and `tool_input` is replaced by `tool_input_hash`, a SHA-256
of the session ID and the input. Anyone who can read the stored rows can check a
guessed input against the hash. A new Claude Code release can therefore only ever
cost a dashboard column — never leak content. That is the trade the exact list
makes: new metadata is invisible until the list learns it. How the lists are
kept current — the classification rule, the sweep that enumerates new keys, and
the drift test that fails when the pack reads an unclassified one — is in the
integration's [`README.md`](../README.md) under _Maintaining the redaction
allowlist_.

Three things sit outside the allowlist by design: **resource attributes** (the
identity/host block — plus whatever you put in `OTEL_RESOURCE_ATTRIBUTES`, which
is stored verbatim), **metrics** (they carry no content), and span/event
**names**. The statements are scope- and service-guarded so co-tenant telemetry
on the shared pipelines is untouched.

**It fails closed.** Both transforms switch to `error_mode: propagate` under
redaction: if a statement errors, the batch is dropped rather than exported with
its content intact. Without redaction they stay on `ignore`, where a statement
error must not cost co-tenant telemetry.

**It needs a collector you own.** With `collect.collector.external` the
statements are never written — Noemata warns when it writes the service configs, and only the source-side gates
apply.

Values are written as `"0"`/`"1"` rather than removed: a deleted key falls back
to the ambient environment, where a shell export would quietly re-open a gate,
while `"0"` reads as off (Claude Code accepts only `1`/`true`/`yes`/`on` as on)
and states the decision on disk. The integration install never _removes_ a variable. Anything
it isn't setting — the trace pair on a CLI older than 2.1.x — is left exactly as
you have it, since it keeps no record of which values it wrote and can't tell its
own leftovers from your setting.

† `OTEL_LOG_TOOL_CONTENT` and the two detailed-tracing variables ride on the
trace stream, so the integration sets them only when traces are also enabled
(Claude Code ≥ 2.1.x, or the desktop app); they are omitted otherwise. Detailed
tracing stays armed under redaction — it is what produces the hook spans and the
prompt/tool hashes, and the content riding along with it (`tools`,
`hook_definitions`) is dropped by the allowlist.

### Enable & exporters

| Variable                                | Values / default                           | Effect                                                                          |
| --------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| `CLAUDE_CODE_ENABLE_TELEMETRY=1`        | —                                          | Master switch. Native OTLP metrics + event logs.                                |
| `OTEL_METRICS_EXPORTER`                 | `otlp` / `prometheus` / `console` / `none` | Where metrics go (comma-separated; `none` disables).                            |
| `OTEL_LOGS_EXPORTER`                    | `otlp` / `console` / `none`                | Where event logs go.                                                            |
| `OTEL_TRACES_EXPORTER`                  | `otlp` / `console` / `none`                | Where spans go (needs the beta flag below).                                     |
| `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` | —                                          | Unlock native OTLP traces (requires v2.1.x+); pair with `OTEL_TRACES_EXPORTER`. |

### Detailed tracing (beta)

A second, deeper tier on top of the traces beta. **Both** variables are
required — `ENABLE_BETA_TRACING_DETAILED=1` alone is inert:

| Variable                         | Value                  | Effect                                                                                                              |
| -------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ENABLE_BETA_TRACING_DETAILED=1` | —                      | Arm detailed tracing.                                                                                               |
| `BETA_TRACING_ENDPOINT`          | OTLP-HTTP **base** URL | Where the detailed stream goes; the exporters append `/v1/traces` and `/v1/logs`, so no trailing slash and no path. |

Four things to know before enabling it:

- **It reroutes logs and traces.** With detailed tracing active Claude Code
  wires its own trace and log providers and returns early from the normal
  telemetry setup: both signals go **only** to `BETA_TRACING_ENDPOINT`, as
  OTLP **http/json**, ignoring `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`,
  `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, and the
  `OTEL_{LOGS,TRACES}_EXPORT_INTERVAL` pacing. Metrics are unaffected and keep
  following the `OTEL_*` variables. Point it at the same collector (what this
  integration does) and the stream stays whole; point it elsewhere and you
  silently lose every log and span.
- **Interactive sessions need an org allowlist.** Non-interactive runs (`-p`,
  the Agent SDK, and the harnesses that drive Claude Code that way — the
  desktop app, the VS Code extension) are ungated. A TTY session additionally
  needs the org enrolled in the feature.
- **Content still obeys the `OTEL_LOG_*` gates**, with two exceptions:
  the tool-definition events and the `tools` / `tools_count` /
  `system_prompt_hash` / `system_prompt_length` span attributes are emitted
  whenever detailed tracing is on.
- **It is not free.** Each session adds the full system prompt (tens of KB, one
  event per distinct prompt hash) and one event per tool definition, plus
  per-call context and model output on the spans. Content attributes truncate
  at `CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH` (default 60 KB).

What it adds is listed in [`README.md`](README.md) under _Detailed tracing_.

### OTLP transport

| Variable                                                       | Values / default                       | Effect                                                        |
| -------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_PROTOCOL`                                  | `grpc` / `http/json` / `http/protobuf` | Transport for all signals.                                    |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                  | e.g. `http://localhost:4317`           | Collector endpoint for all signals.                           |
| `OTEL_EXPORTER_OTLP_{METRICS,LOGS,TRACES}_{PROTOCOL,ENDPOINT}` | —                                      | Per-signal overrides of the two above.                        |
| `OTEL_EXPORTER_OTLP_HEADERS`                                   | e.g. `Authorization=Bearer …`          | Static auth headers (grpc uses only this — see _Auth_).       |
| `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`            | `delta` (default) / `cumulative`       | Metric temporality; set `cumulative` if the backend needs it. |
| `OTEL_METRIC_EXPORT_INTERVAL`                                  | ms, default `60000`                    | Metric flush interval.                                        |
| `OTEL_LOGS_EXPORT_INTERVAL`                                    | ms, default `5000`                     | Event-log flush interval.                                     |
| `OTEL_TRACES_EXPORT_INTERVAL`                                  | ms, default `5000`                     | Span batch flush interval.                                    |

### Content & privacy gates

All default **off**. Each moves a class of _content_ onto the OTLP stream that
is otherwise metadata-only — this is what governs how much the Claude Code
frames can show. These are Claude Code's own gates; transcript content does not
depend on them at all (it arrives via the `filelog` receiver), which is why
Noemata's `redact_content` enforces in the collector rather than here.

| Variable                       | Effect (default off)                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OTEL_LOG_USER_PROMPTS=1`      | Log user prompt text; otherwise `<REDACTED>` (only `user_prompt_length` is kept). Also gates the `system_prompt` event, `system_prompt_preview`, `user_system_prompt`, `new_context`, `system_reminders` and `response.model_output`.                                                                                             |
| `OTEL_LOG_ASSISTANT_RESPONSES` | Assistant response text on `assistant_response`. **Tri-state**: unset it follows `OTEL_LOG_USER_PROMPTS`, so an explicit `1` keeps responses flowing even with prompts off.                                                                                                                                                       |
| `OTEL_LOG_TOOL_DETAILS=1`      | Tool params/input on tool events and span attributes — Bash commands, file paths, `tool_input`, and custom names. When off, custom subagents become `custom`, MCP tools become `mcp_tool`, and plugins from other marketplaces become `third-party`. Built-in agents keep their names, and metrics keep the names of user skills. |
| `OTEL_LOG_TOOL_CONTENT=1`      | Tool input **and** output content in span events. Requires traces (beta); truncated at 60 KB.                                                                                                                                                                                                                                     |
| `OTEL_LOG_RAW_API_BODIES=1`    | Full Messages API request/response JSON as `api_request_body` / `api_response_body` log events — the entire conversation history. Implies consent to the three gates above. `file:<dir>` writes untruncated bodies to disk with a `body_ref` pointer.                                                                             |

### Metrics cardinality

These toggle which attributes ride on **metric** datapoints (events and spans
are unaffected). Drop the high-cardinality ones if your metrics backend
struggles with the series count.

| Variable                                   | Default | Controls                                                      |
| ------------------------------------------ | ------- | ------------------------------------------------------------- |
| `OTEL_METRICS_INCLUDE_SESSION_ID`          | `true`  | `session.id` on metrics                                       |
| `OTEL_METRICS_INCLUDE_ACCOUNT_UUID`        | `true`  | `user.account_uuid` / `user.account_id`                       |
| `OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES` | `true`  | keys from `OTEL_RESOURCE_ATTRIBUTES` as datapoint labels      |
| `OTEL_METRICS_INCLUDE_VERSION`             | `false` | `app.version`                                                 |
| `OTEL_METRICS_INCLUDE_ENTRYPOINT`          | `false` | `app.entrypoint`                                              |
| `OTEL_METRICS_INCLUDE_REPOSITORY`          | `false` | `vcs.*` repository attributes (Claude Code ≥ 2.1.269)         |
| `OTEL_RESOURCE_ATTRIBUTES`                 | —       | custom `key=value` resource attributes (team, cost center, …) |

### Auth & mTLS

Client-certificate variables depend on the OTLP protocol in use for the signal.

| Transport                    | Client cert                                                                                                                       | Trust the collector CA with      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `http/json`, `http/protobuf` | `CLAUDE_CODE_CLIENT_CERT`, `CLAUDE_CODE_CLIENT_KEY`, optional `CLAUDE_CODE_CLIENT_KEY_PASSPHRASE`                                 | `NODE_EXTRA_CA_CERTS`            |
| `grpc`                       | `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE`, `OTEL_EXPORTER_OTLP_CLIENT_KEY` (per-signal: `OTEL_EXPORTER_OTLP_METRICS_CLIENT_KEY`, …) | `OTEL_EXPORTER_OTLP_CERTIFICATE` |

For rotating credentials, point `otelHeadersHelper` (in `~/.claude/settings.json`)
at a script that prints header JSON; it re-runs on the
`CLAUDE_CODE_OTEL_HEADERS_HELPER_DEBOUNCE_MS` interval (default `1740000` / 29
min). Dynamic headers apply to the http protocols only — grpc uses the static
`OTEL_EXPORTER_OTLP_HEADERS`.

### Tracing & misc

| Variable                                      | Effect                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1`         | Propagate `traceparent` through a custom `ANTHROPIC_BASE_URL` proxy (off by default so proxies rejecting it don't break). |
| `CLAUDE_CODE_MAX_RETRIES`                     | Max API retries (default `10`); the threshold the span/event `attempt` attribute is read against for retry exhaustion.    |
| `CLAUDE_CODE_ENABLE_FEEDBACK_SURVEY_FOR_OTEL` | Emit `feedback_survey` session-quality events (sets `enabled_via_override`).                                              |

### Workspace config (non-env)

| Gate                | Set in                    | Unlocks                                                                      |
| ------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| `mcpServers` entry  | `~/.claude.json`          | MCP tool invocations surface as spans and `tool_use` blocks                  |
| `permissions.allow` | `~/.claude/settings.json` | paired `tool_result` records follow `tool_use` without a user-approval stall |

Filelog is unconditional — Claude Code always persists session transcripts,
so filelog ingestion works even with native OTLP disabled.

## Signals

### Resource attributes

`service.name=claude-code`, `service.version`, `os.type`, `os.version`,
`host.arch`. `terminal.type` (TTY / non-TTY) and `user.id` (opaque hashed
subject id) are attributes of each datapoint, span, and event.

### Metrics

All sums. Scope: `com.anthropic.claude_code`. Cost and token datapoints also
carry `speed`, `agent.name`, `skill.name`, `plugin.name`, `marketplace.name`,
`mcp_server.name`, and `mcp_tool.name` when they apply. All signals carry
`anthropic.plan` and `anthropic.provider`.

| Name                                  | Unit     | Key dimensions                                                                                                                                   | Meaning                                                      |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `claude_code.session.count`           | 1        | `session.id`, `start_type` (`fresh` / `resume`), `terminal.type`, `user.id`                                                                      | CLI sessions started                                         |
| `claude_code.token.usage`             | `tokens` | `model`, `type` (`input` / `output` / `cacheRead` / `cacheCreation`), `query_source` (`main` / `subagent` / `auxiliary`), `effort`, `session.id` | Tokens consumed — split by role and cache class              |
| `claude_code.cost.usage`              | `USD`    | `model`, `query_source` (`main` / `subagent` / `auxiliary`), `effort`, `session.id`                                                              | Cost, already priced                                         |
| `claude_code.lines_of_code.count`     | `1`      | `type` (`added` / `removed`)                                                                                                                     | Lines the agent added / removed                              |
| `claude_code.commit.count`            | `1`      | `session.id`                                                                                                                                     | Git commits created through the agent                        |
| `claude_code.pull_request.count`      | `1`      | `session.id`                                                                                                                                     | Pull requests created through the agent                      |
| `claude_code.code_edit_tool.decision` | `1`      | `decision` (`accept` / `reject`), `language`, `tool_name`                                                                                        | Edit-tool accept / reject — a native outcome signal          |
| `claude_code.active_time.total`       | `s`      | `type` (`cli` / `user`)                                                                                                                          | Active time split between the agent (`cli`) and you (`user`) |

### Spans

Native OTLP traces, scope `com.anthropic.claude_code.tracing`. Requires the
beta flag (see _Enabling telemetry_). All spans carry `session.id`,
`span.type`, `terminal.type`, `user.id`.

| Name                               | Represents                                                                 | Key attributes                                                                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude_code.interaction`          | One user-prompt → final-response cycle                                     | `interaction.duration_ms`, `interaction.sequence`, `user_prompt` (the text), `user_prompt_length`                                                                                                                                              |
| `claude_code.llm_request`          | One model call nested inside an interaction (or standalone auxiliary call) | `model`, `gen_ai.system`, `gen_ai.request.model`, `llm_request.context` (`interaction` / `standalone`), `duration_ms`, `ttft_ms`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `attempt`, `success`, `speed` |
| `claude_code.tool`                 | A tool invocation dispatched by the agent                                  | `tool_name` (MCP tools are prefixed `mcp__<server>__<tool>`), `duration_ms`                                                                                                                                                                    |
| `claude_code.tool.execution`       | Inner execution phase of a tool call                                       | `duration_ms`, `success`                                                                                                                                                                                                                       |
| `claude_code.tool.blocked_on_user` | Time spent waiting for user permission on a tool                           | `decision`, `source`, `duration_ms`                                                                                                                                                                                                            |

### Logs

Two distinct shapes arrive:

**Native OTLP event logs** (scope: `com.anthropic.claude_code.events`) carry an `event.name`
attribute. Observed values include `api_request`, `user_prompt`,
`tool_decision`, `tool_result`, `tool_use_permission_decision`,
`mcp_server_connection`, `internal_error`. Common attributes: `model`,
`duration_ms`, `input_tokens`, `output_tokens`, `cache_read_tokens`,
`cache_creation_tokens`, `cost_usd`, `status_code`, `error_code`,
`attempt` / `total_attempts` / `total_retry_duration_ms`, `session.id`,
`prompt.id`.

**Filelog transcripts** tail `~/.claude/projects/*/*.jsonl`. Each line is a
conversational event; the `type` attribute partitions the stream:

| `type`            | Carries                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `queue-operation` | Internal prompt-queue events (`operation`: `enqueue`/`dequeue`)                              |
| `user`            | User-side message block (role, content)                                                      |
| `attachment`      | Initial context (including `skill_listing` and MCP `tools/list` output)                      |
| `assistant`       | Model response; `message.content[]` may contain `tool_use` blocks verbatim (name, input, id) |
| `tool_result`     | Tool response paired to `tool_use_id` (only if permission granted)                           |
| `last-prompt`     | Session-end summary                                                                          |
| `ai-title`        | Session title inferred by the agent                                                          |

Identifying/contextual attributes carried on every line: `session.id`,
`prompt.id`, `uuid` / `parentUuid`, `cwd`, `gitBranch`, `model`,
`permissionMode`, `app.entrypoint` (`sdk-cli` / interactive), `app.version`,
`userType`, `log.file.name` (added by the filelog receiver). The dotted keys
are ingest-time renames of the transcript's raw camelCase fields (see channel
2 above).

## Analyses this data powers

Each analysis names the signal(s) to query, the filter predicates that
isolate the right records, and the grouping / aggregation to apply.
Filters listed are the narrowing ones (event name, span name, metric
attribute values, filelog `type`) — the ambient
`service.name = "claude-code"` is implied.

**Cost by model, workspace, or effort level**

- Signal: metric `claude_code.cost.usage` (sum, `USD`).
- Group by: `model`, `effort`, or — joined to filelog on `session.id` —
  `cwd` / `gitBranch`.
- Aggregate: sum.

**Token composition (input vs. output vs. cache)**

- Signal: metric `claude_code.token.usage` (sum, `tokens`).
- Group by: `type` (optionally also `model`).
- Aggregate: sum.

**Prompt-cache effectiveness**

- Signal A: metric `claude_code.token.usage`. Ratio of rows with
  `type = "cacheRead"` to rows with `type = "input"`, summed per `model`
  / `session.id`.
- Signal B (if traces are enabled): span with name
  `claude_code.llm_request`; ratio of `cache_read_tokens` to
  `input_tokens` on the same span.

**Per-prompt wall time**

- Signal: spans where span name = `claude_code.interaction`.
- Aggregate: percentiles of `interaction.duration_ms` (or the span's
  duration). Group by `session.id` or `user.id` as needed.

**Per-model-call time-to-first-token**

- Signal: spans where span name = `claude_code.llm_request`.
- Group by: `model`, optionally `llm_request.context`.
- Aggregate: percentiles of `ttft_ms`.

**Retry / attempt pressure**

- Signal A: spans where span name = `claude_code.llm_request`. Filter
  `attempt > 1`. Aggregate: count versus unfiltered total for retry
  rate.
- Signal B: event logs where `event.name = "api_request"`. Aggregate:
  sum or percentiles of `total_attempts` /
  `total_retry_duration_ms`.

**Error rate**

- Signal A: spans where span name = `claude_code.llm_request`. Filter
  `success = false`.
- Signal B: event logs where `event.name = "internal_error"`, or
  `event.name = "api_request"` and `status_code >= 400`.
- Group by: `model`, `error_code`, `status_code`.

**Tool-call mix (MCP vs. built-in)**

- Signal: spans where span name = `claude_code.tool`.
- Group by: `tool_name`; split MCP vs. built-in by whether `tool_name`
  starts with `mcp__`.
- Alternative (no traces): filelog records where `type = "assistant"`
  and the record contains a `tool_use` block; group by the block's
  `name`.

**MCP server inventory per session**

- Signal A: event logs where
  `event.name = "mcp_server_connection"`.
- Signal B: filelog records where `type = "attachment"` and the body
  contains a `skill_listing` / `tool_listing` block.
- Group by: `session.id`.

**Time spent waiting for tool approval**

- Signal: spans where span name = `claude_code.tool.blocked_on_user`.
- Aggregate: sum or percentiles of the span duration.
- Group by: `decision` (granted vs. denied).

**Session shape**

- Signal: metric `claude_code.session.count`.
- Group by: `start_type` (fresh vs. resumed). For active-session counts,
  distinct `session.id` over a time window.

**Query composition (main vs. sub-agent vs. auxiliary traffic)**

- Signal: metric `claude_code.token.usage` or `claude_code.cost.usage`.
- Group by: `query_source` — `main` (your direct prompts), `subagent`
  (delegated sub-agent calls), `auxiliary` (small helper calls like titles
  and summaries) — optionally also `model`.

**Per-prompt API cost** (cross-signal, no traces required)

- Signal A: event logs where `event.name = "api_request"`; read
  `cost_usd`, `duration_ms`, `status_code`, `model`.
- Signal B: filelog records where `type = "user"`, keyed by `prompt.id`
  / `session.id` — gives the prompt context for a given cost row.

## Coverage diagnostics

If the DB has Claude Code resource attributes but you don't see the signal
you expect:

- **Only metrics + logs, no traces** — traces gate is missing. Confirm
  `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` **and** `OTEL_TRACES_EXPORTER=otlp`
  are set, and that the CLI is ≥ 2.1.x.
- **No data at all** — `CLAUDE_CODE_ENABLE_TELEMETRY=1` is probably not
  set in `~/.claude/settings.json` (or is being overridden by env).
- **Filelog records but no native OTLP** — the collector isn't reaching the
  OTLP endpoint, or the exporter env vars are missing; filelog still works
  because it tails the filesystem.
- **`claude_code.tool` spans with no MCP entries** — either no MCP servers
  are registered (`~/.claude.json` has no `mcpServers`) or the user hasn't
  granted the tool permission, which stalls the call at
  `claude_code.tool.blocked_on_user`.
- **Empty / null `tool_result` blocks in filelog** — the user declined or
  hasn't yet approved the call; the `decision` attribute on
  `claude_code.tool.blocked_on_user` (or the native `tool_decision` event
  log) will say why.
- **Event logs without full request/response bodies** — expected; set
  `OTEL_LOG_RAW_API_BODIES=1` if you need them.
- **No `cacheRead` tokens** — prompt-cache isn't engaging; check that the
  session is long-lived enough for cache entries to exist, or that the
  deployment has cache enabled upstream.
