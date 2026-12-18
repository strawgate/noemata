---
title: 'Claude Code'
description: 'What Claude Code sends Noemata, what redact_content actually strips, and what you still have to do yourself.'
---

Claude Code has two collection surfaces: **native OTLP** (metrics, log events, and — on Claude Code ≥ 2.1.x — traces, emitted directly when the right environment variables are set) and **session transcripts** (the append-only JSONL Claude Code writes per session to `~/.claude/projects/`, scraped by the collector's `file_log` receiver). Native OTLP is the preferred, better-documented path; transcripts carry richer conversational detail at the cost of an undocumented, drifting schema.

**Privacy.** Installing the integration edits the global `~/.claude/settings.json`, so the change applies to every Claude Code session that your user account starts on this machine. With the default `redact_content: false`, the edit turns on logging of prompts, assistant responses, and tool inputs and results. The collector also tails every session transcript under `~/.claude/projects/`. Set [`redact_content`](#what-redact_content-does) to `true` to stop sending this content.

## What it collects

- **Metrics** — session count, lines of code added/removed, PRs, commits, cost and token usage by model, tool-edit decisions, active time.
- **Log events** — `user_prompt`, `tool_result`, `api_request`, `api_error`, `tool_decision`, `hook_execution_complete`, `mcp_server_connection`, `subagent_completed`, `skill_activated`, `plugin_loaded`, and more.
- **Traces** (Claude Code ≥ 2.1.x) — an `interaction` span per prompt-to-response cycle, an `llm_request` span per model call underneath it, and a `tool` span per dispatch with its execution and permission-wait children.
- **Transcripts** — every user/assistant/tool message for every session.

The pack calculates costs per turn, cache miss, and compaction from native log events. See `@frames/@claude_code/README.md` for the relation columns and a query example.

## What you get

The pack installs a semantic layer over all four sources plus a set of routed dashboards, at `@frames/@claude_code/`:

| Route                               | What it answers                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@claude_code`                      | A hub whose sections are routes: **Overview** (alerts and changes, cost, why cost changed), **Cost** (cost by model / effort / skill / request class / repository / user, the most expensive turns and why, cache misses), **Work** (people, sessions, skills, MCP servers, tools, commits, PRs, lines), **Reliability** (latency, TTFT, failures, API errors) |
| `sessions` / `sessions/{SessionId}` | Every session, and one session sectioned into cost, conversation, tools, reliability and a span timeline — each at its own URL                                                                                                                                                                                                                                 |
| `users` / `users/{UserEmail}`       | Everyone with telemetry, and one person's spend, surfaces, sessions and tools                                                                                                                                                                                                                                                                                  |
| `tools` / `tools/{ToolName}`        | Tool calls, failure rates and durations                                                                                                                                                                                                                                                                                                                        |
| `skills` / `skills/{SkillName}`     | What a skill dispatches, and the spend attributed to it                                                                                                                                                                                                                                                                                                        |
| `hooks` / `hooks/{HookName}`        | Hook runs, duration and how each is registered                                                                                                                                                                                                                                                                                                                 |
| `agents` / `agents/{AgentName}`     | Sub-agent runs, spend by model, tool uses                                                                                                                                                                                                                                                                                                                      |
| `mcp/servers/…`                     | MCP servers, their connection health, and the tools each exposes                                                                                                                                                                                                                                                                                               |

`@frames/@claude_code/README.md` is the data reference — every stream, scalar and measure, with the coverage figures and caveats behind them. Panels live in `*.templates.json` files beside each page, so a `*.templates.overrides.json` retunes one panel without forking the page (see [pages and templates](../workspace/ownership-and-git.md#overrides-overlays)). The hub and the session page declare their parts as [sections](../reference/frame-schema.md#sections), so each is its own URL and `noemata test` renders all of them.

## What Noemata does automatically

Enabling this integration writes an `env` block into `~/.claude/settings.json` (turning on telemetry, pointing it at Noemata's collector, and — on Claude Code ≥ 2.1.x — enabling the trace SDK), and configures the collector to receive it. Because `~/.claude/settings.json` is outside the repository, this write only happens with `integrations.external_edits` on; setup asks once and records a decline.

Enabling Claude Code also enables [`hostmetrics`](index.md#choosing-what-a-metrics-integration-collects). The collector then scrapes this machine's CPU, memory, disk, network, and per-process metrics. Set `integrations.installed.hostmetrics.receiver.enabled` to `false` to disable host collection.

## What you still have to do

- **Open a new terminal** after enabling — Claude Code reads `settings.json`'s `env` block at startup, so a session already running won't pick up the change.
- **Check for a managed-settings file.** If your machine has `/Library/Application Support/ClaudeCode/managed-settings.json` (macOS) or `/etc/claude-code/managed-settings.json` (Linux) with its own `env` block, that overrides Noemata's edit silently — telemetry won't flow and nothing will tell you why.
- **Transcript history follows Claude Code's own retention** (`cleanupPeriodDays`, 30 by default). Archive externally if you want a longer window than that.
- **The repository** of each request comes from the Git remote. The install sets `OTEL_METRICS_INCLUDE_REPOSITORY=1`, which needs Claude Code 2.1.269 or later. Run `noemata integration reinstall` and restart Claude Code to start collecting it. Data recorded before that shows `unknown`.
- **`user.email`** appears on OAuth-authenticated sessions: Claude Code stamps it on native telemetry, and the generated collector configuration stamps it on transcripts from `~/.claude.json` (with `user.id`, `user.account_uuid`, `organization.id`), which also puts it in the generated, gitignored `config/collector/collector.yml`. A re-login takes effect the next time `noemata compose up` writes the collector configuration. It's identity rather than conversation content, so `redact_content` doesn't remove it — scrub it downstream if that's a concern.
- **Claude apps gateway.** Managed settings can force gateway sign-in with `forceLoginMethod: "gateway"`. Claude Code sends native telemetry to the gateway instead of the local collector. Noemata receives it when the gateway lists your collector in `telemetry.forward_to` or a gateway policy names the collector as an endpoint. The generated collector configuration omits transcript identity attributes on these machines. The gateway identity is stored in Claude Code's credential store; `~/.claude.json` may still contain an earlier claude.ai account.

## What `redact_content` does

By default (`redact_content: false`), the content gates are **open**: prompts, assistant responses, and tool inputs/results are sent. Setting `redact_content: true` closes them, in two places:

- **At the source** — the env vars that gate prompt, response, and tool-content text (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_RAW_API_BODIES`, and — on Claude Code ≥ 2.1.x, where tool input/output is emitted as span events — `OTEL_LOG_TOOL_CONTENT`) are turned off, so that content is never emitted in the first place.
- **In the collector** — everything else (tool inputs and results on versions with no trace SDK, transcript message content) is stripped by an explicit allowlist of attribute keys, applied to every native-OTLP and transcript record. What survives: identity, session structure, timings, token/cost accounting, tool/skill/MCP-server **names**, and a hash of each tool input that only matches equal inputs of the same session. Inputs, outputs, session titles, and the conversation itself are always stripped.

**This only holds for a collector Noemata owns.** The allowlist is enforced in the collector, so with `collect.collector: external` — a collector this project doesn't generate config for — Noemata warns that the allowlist can't apply whenever it writes the service configs, and content reaches whatever that collector exports to. The source-level gates above still apply regardless.

## Sessions without a transcript

Claude Code writes transcripts on the machine where it runs. If that machine does not run a Noemata collector, a central collector receives native telemetry without the transcript. Session lists still include those sessions with their cost and token totals. Transcript-dependent title, workspace, branch, and message fields are blank; the title uses part of the session ID. The Conversation tab says whether the transcript was not collected or its text was redacted.

## Settings

```json
{
  "integrations": {
    "installed": {
      "claude_code": {
        "redact_content": false,
        "hooks": { "validate_frames_on_edit": "offline" }
      }
    }
  }
}
```

- `redact_content` — see above. Defaults to `false`.
- `hooks.validate_frames_on_edit` — `offline` (default), `online`, or `none`. Installs a `PostToolUse` hook that re-validates the frames an edit invalidates. See [Validating a frame](../agents/verification-and-debugging.md#validating-a-frame).

## Further reading

- [Claude Code monitoring docs](https://docs.claude.com/en/docs/claude-code/monitoring-usage) — the canonical source for metric and event names.
