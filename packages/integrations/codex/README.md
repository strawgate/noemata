# Codex

Collects native OpenTelemetry logs and metrics and local session transcripts from OpenAI Codex.

## Prerequisites

- Install Codex so the `codex` binary is on `PATH`.
- Allow external edits when configuration should update `CODEX_HOME/config.toml`; `CODEX_HOME` defaults to `~/.codex`.

## Configuration

`noemata init`, `config`, and `integration reinstall` replace the Codex `[otel]` table and its subtables while preserving unrelated TOML. The managed section:

- sends native log events to the project collector;
- sends native metrics to the project collector;
- sets `log_user_prompt` to `true`, or to `false` with `redact_content`;
- leaves the trace exporter unset.

Restart Codex after the integration install so new processes load the managed configuration.

The collector also tails new records from:

```text
CODEX_HOME/sessions/**/rollout-*.jsonl
CODEX_HOME/session_index.jsonl
```

The file reader starts at the end, accepts complete records up to 4 MiB, and waits for a newline before parsing. Existing transcript contents are not backfilled when the collector first starts.

## Data handling

Rollout transcripts and prompt events can contain prompts, responses, reasoning summaries, source code, file changes, commands, tool arguments, and tool results. Native tool-result events carry full tool arguments even when `log_user_prompt` is `false`. Set `integrations.installed.codex.redact_content` to `true` to store none of this content; see _Redaction_ in [INTEGRATION.md](frames/INTEGRATION.md). Otherwise, use a trusted collector and storage destination.

When Noemata writes the collector configuration, it reads available identity claims from `CODEX_HOME/auth.json` and adds `user.id`, `user.account_id`, `user.email`, and default `organization.id` to transcript records. It never copies tokens or API keys into collector configuration. The identity values remain in the generated, gitignored collector configuration until Noemata writes that configuration again.

## Installed frame pack

The `@codex` pack includes aggregate usage, work, extensibility, and reliability dashboards; thread inventory and conversation drilldowns; and tool, MCP-server, and skill inventories with detail routes. See `@frames/@codex/README.md` for the full queryable data contract.

## Verification

After starting a new Codex thread, query the normalized service and transcript scope:

```sql
SELECT Timestamp, ScopeName, EventName, LogAttributes['session.id'] AS SessionId
FROM otel_logs
WHERE ServiceName = 'codex'
  AND Timestamp > now() - INTERVAL 15 MINUTE
ORDER BY Timestamp DESC
LIMIT 20
```
