# Codex integration maintenance

This pack models Codex as two related data surfaces:

- Native OpenTelemetry logs and metrics describe Codex operations across CLI, desktop, IDE, exec, SDK, and MCP surfaces.
- Rollout transcripts describe an individual thread, its turns, context, work items, tool exchanges, token snapshots, configuration, and parent-child relationship.

Keep those surfaces separate until a stable session identifier exists on both. Current Codex metric rows generally have no thread identifier, so a metric must not be attributed to a transcript thread by time proximity.

## Source ownership

- `../src/index.ts` defines detection, filelog collection, identity enrichment, service normalization, and the installed frame pack.
- `../src/codex_otel_config.ts` owns the `[otel]` table in `config.toml`. It enables native logs and metrics and leaves the trace exporter unset.
- `../src/redact_content.ts` owns the attribute and payload allowlists of `codex.redact_content`.
- `views/logs.frame.json` owns native-event and transcript vocabulary.
- `views/metrics_sum.frame.json` owns counters and their dimensions.
- `views/metrics_histogram.frame.json` owns distributions and their dimensions.
- `README.md` is the queryable data reference shipped with the pack. Update it with every source, table, measure, or route change.

## Collection rules

- Tail `sessions/**/rollout-*.jsonl` and `session_index.jsonl` from the active `CODEX_HOME`, defaulting to `~/.codex`.
- Start at the end of existing files. Collection begins with records appended after the collector starts.
- Buffer an incomplete final line. Parse a record only after its newline arrives.
- Accept individual JSONL records up to 4 MiB. Keep the bound because tool outputs can be large.
- Parse the thread ID from the first UUID in a rollout filename. A fork or rollback can append more UUIDs while retaining the original thread ID.
- Read identity claims from `auth.json` only when writing the collector configuration. Never copy an API key or token into collector configuration.
- Normalize Codex service names to `service.name = "codex"` and retain the launch surface in `codex.surface`.
- Normalize `conversation.id` to `session.id` on native records. Normalize the filename or session-index `id` to `session.id` on transcript records.
- Set transcript scope to `com.openai.codex.transcript`. Native Codex events use `codex_otel.log_only`. Rows with other `codex_otel::*` scopes are internal diagnostics without an `event.name`.

## Redaction

`integrations.installed.codex.redact_content` defaults to `false`. When enabled, the setting removes conversation content from stored records.

- The managed `config.toml` section sets `log_user_prompt = false`. Codex has no setting that suppresses tool arguments, so they reach the collector, which drops them before storage.
- The collector keeps only listed attributes of native events and transcripts, listed fields of `payload`, and listed fields of its nested objects. Record bodies are cleared.
- `KEPT_NESTED_PAYLOAD_KEYS` lists the fields of each nested object. Add a nested object there when adding it to `KEPT_PAYLOAD_KEYS`, unless every field in it is a number, such as `usage`.
- Fields added by later Codex releases are dropped until listed. `redact_content.test.ts` fails when the pack reads a field that appears in neither an allowlist nor `KNOWN_CONTENT_KEYS`. Classify each field using its live values.
- Both transforms use `error_mode: propagate` under redaction, so a batch whose statement fails is dropped.
- With `collect.collector.external`, only `log_user_prompt = false` applies, and Noemata warns when it writes the service configuration.

## Metric rules

- Treat Codex sums and histograms as delta-temporality instruments. A missing `temporality: "delta"` causes repeated exports to be overcounted.
- Use the `token_type = "total"` distribution for total tokens and tokens per turn.
- Use the non-total token types only for composition. Cached input is included in input, and reasoning output is included in output.
- Estimate cost only from completed responses through `response_costs` in `codex.templates.json`, never from the token histograms: they carry no service tier and no per-response input size, which the long-context rates need. Show the count of unpriced responses beside every cost total.
- `codex.turn_cost` and `codex.turn.cost_microusd` carry OpenAI's own cost per turn. No live deployment has received them, so no view reads them.
- Do not add a trace view until the managed configuration exports traces and a live schema has been verified.

## Transcript rules

- Use cumulative token snapshots with `argMax(..., Timestamp)` for thread totals. Summing cumulative snapshots overcounts usage.
- Use `last_token_usage` for per-turn token detail and `total_token_usage` for thread totals.
- Preserve `session_meta`, `turn_context`, `event_msg`, `response_item`, `world_state`, and `compacted` records in the base transcript table. Derive narrow tables for specific payload variants.
- Reconstruct the user-visible conversation from user and assistant messages, reasoning summaries, function calls, custom tool calls, and their outputs. Developer and system instructions remain queryable in the source transcript but are omitted from the conversation renderer.
- Use `session_meta.parent_thread_id` and `thread_source` for child-thread structure.
- Treat session-index titles as optional. Child and short-lived threads may have no index entry.

## Validation

- Run `pnpm all` after changing pack files. `pnpm all` reinstalls the pack and validates every shipped frame and page.
- Run the Codex integration tests with `pnpm test:run packages/integrations/codex --reporter=dot` after changing collection or normalization.
- Validate the root sections, thread detail tabs, and tool, MCP-server, and skill detail routes against live data. Detail routes need an explicit parameter when sampling finds no suitable value.
- Keep every live query bounded by the page timerange where the analysis permits it. Thread detail must retain access to an older selected thread, so its transcript queries intentionally use the thread ID as the primary predicate.

## Upstream references

- [Codex configuration reference](https://developers.openai.com/codex/config-reference)
- [Codex OpenTelemetry metrics](https://github.com/openai/codex/blob/main/codex-rs/otel/src/metrics/names.rs)
- [Codex session telemetry events](https://github.com/openai/codex/blob/main/codex-rs/otel/src/events/session_telemetry.rs)
- [Codex rollout persistence policy](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/policy.rs)
