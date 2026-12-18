---
title: 'Project config (noemata.json)'
description: 'Fields for the database, UI, telemetry, file store, integrations, and services.'
---

`noemata.json` at the workspace root configures the project's database, UI, telemetry, and file store. The setup wizard ([`noemata init`](cli-commands.md#init) or [`noemata config`](cli-commands.md#config)) writes it. You can also edit it by hand. [`noemata compose up`](cli-commands.md#compose-up) applies the settings to the services it starts.

Every authored field is `snake_case`. All top-level fields are optional; the wizard fills in an empty `{}`. Ports default to `"auto"`, which adds a worktree-specific offset to each standard port. If another process already uses a port, the wizard and [`noemata compose up`](cli-commands.md#compose-up) can shift the managed service ports together and write the resulting port numbers here.

The CLI validates `noemata.json` when it reads a project. Invalid JSON, invalid setting values, and unknown top-level fields fail with the file path. Validation preserves omitted settings and does not rewrite the file.

This page is a map of the top-level shape. The exhaustive, always-current field list lives in the generated JSON Schema, which editors use for autocomplete and validation — see `$schema` below.

## Top-level shape

```json
{
  "$schema": "./.data/schemas/project.json",
  "deployment": { "name": "noemata" },
  "db": { "clickhouse": { "binary": {} } },
  "app": { "local": { "port": "auto", "tls": "self-signed" } },
  "collect": { "collector": { "binary": {} } },
  "integrations": { "installed": {} },
  "fs": { "local": {} },
  "agents": { "claude_code": {} }
}
```

| Field           | Purpose                                                               |
| --------------- | --------------------------------------------------------------------- |
| `$schema`       | Relative path to the generated JSON Schema (see below). Auto-managed. |
| `deployment`    | The deployment the project reads and writes.                          |
| `db`            | The database Noemata reads and writes.                                |
| `api`           | Server authentication and sessions.                                   |
| `coordination`  | The coordination backend.                                             |
| `app`           | How the Noemata UI is served.                                         |
| `collect`       | The bundled OpenTelemetry collector.                                  |
| `integrations`  | The integrations the project installs and enables.                    |
| `fs`            | The file-store topology.                                              |
| `agents`        | Per-agent settings.                                                   |
| `register`      | Whether setup adds the project to the user registry.                  |
| `workflows`     | Workflow scheduling, delivery, and storage policy.                    |
| `workers`       | Server and per-tab browser worker pools.                              |
| `shared_memory` | Shared memory for server SQL worker tables.                           |
| `shutdown`      | How long the server drains requests and workflow runs when it stops.  |
| `telemetry`     | Where and how the server exports its own logs, metrics, and traces.   |

## `$schema`

Relative path to the generated JSON Schema at `.data/schemas/project.json`. Editors use the schema for autocomplete and validation. The wizard writes and removes this field when it reads the config; do not author it by hand.

## `deployment`

`name?` (default `"noemata"`) selects the ClickHouse database for the
deployment's file store, coordination table, sessions table, and rollup
objects. Noemata prefixes its tables with `noemata_`. The name must be a valid
database name: letters, digits, and underscores, and it cannot start with a
digit.

Projects with the same name on one ClickHouse use the same deployment. Assign
each deployment a distinct name to keep its data separate. Each published
revision records the name. A server or CLI command rejects a revision whose
recorded name differs from its configured name.

## `db`

The database. Today the only backend is ClickHouse, under `db.clickhouse`, and you pick exactly one of two shapes:

- `binary` — a managed local ClickHouse that Noemata downloads and runs (`version?`, `http_port?`, `native_port?`, `prometheus_port?`, `keeper_port?`, `keeper_raft_port?`, `max_memory_gb?`, `data_dir?`). An `fs.remote` project uses embedded single-node ClickHouse Keeper on client port `9181` and Raft port `9250`. Both ports use the worktree offset. The generated server config enables ClickHouse Keeper coordination. An `fs.local` project stores coordination on disk and does not run Keeper.
- `external` — a ClickHouse you already run, including ClickHouse Cloud (`hosts?`, `http_port?`, `native_port?`); `up` connects but never manages it.

Both shapes accept these shared fields:

- `default_database?` — ClickHouse database the app reads telemetry from (default `"default"`). A managed collector exports into this database unless `collect.collector.binary.database` is set.
- `request_timeout?` — query timeout in seconds (default `60`). It bounds the client request and sets the default server-side `max_execution_time`.
- `readonly?` — ClickHouse `readonly` level of data queries: `1` (default) or `2`. Level `2` requires `cluster: false`. See [Connect a database](../connect-data/connect-a-database.md).
- `cluster?` — the cluster `clusterAllReplicas(_cluster_name, …)` reads (default `"default"`), or `false` for a server without a cluster.
- `query_settings?` — ClickHouse settings applied to dashboard queries. Must not contain `readonly` or `enable_http_compression`.
- `compression?` — whether ClickHouse gzip-compresses query results sent to Noemata, including queries the server relays for a browser (default `true`). See [Connect a database](../connect-data/connect-a-database.md).
- `max_server_connections?` — maximum concurrent queries across all clients. Unset means no cap.
- `max_client_connections?` — maximum concurrent queries for one browser tab or CLI command. Unset means no cap.

Credentials are stored in `.env`, not in this file. See [The `.env` file](#the-env-file) and [Connect a database](../connect-data/connect-a-database.md).

## `api`

- `authentication` defaults to `"none"` on a server that listens on a loopback address without `api.server.tls: external`, and to `{ "sign_in": { "run_as": "instance" } }` on any other server. Set `{ "sign_in": { "run_as": … } }` for browser login, `{ "basic": { "run_as": … } }` for HTTP Basic authentication, or a list of both. `run_as` is required: `"user"` runs a request's statements with the request's credentials, and `"instance"` runs them as the instance identity. `sign_in` also takes `verify`: `"every_request"` (default) or `"sign_in"`. Stored credentials do not change the default.
- `session` accepts `storage` (`{ "client": {} }`, `{ "memory": {} }`, or `{ "db": {} }`) and `lifetime` (for example `"30m"`). Omitted fields use the application defaults: client storage and a `"24h"` lifetime.
- The instance identity is required with every `authentication`, because background work runs as it. See [Who the server connects as](../connect-data/connect-a-database.md#who-the-server-connects-as).
- Set listener ports and TLS under `app.local`.
- A single-tenant server that listens on `localhost`, `127.0.0.1` or `::1` returns 403 when a request's `Host` is not a loopback name, or when a present `Origin` is invalid or names a non-loopback host. This blocks browser requests that use DNS rebinding or come from another site. The check is disabled when `api.server.tls` is `external` or multi-tenancy is enabled. When the check is enabled, a reverse proxy must forward a loopback `Host`; forwarding the public hostname returns 403.
- Every server returns 403 for requests whose `Sec-Fetch-Site` is `cross-site` or `same-site`, except requests to routes that serve app pages. A page on another site or another port of the same host cannot call the API, but links from other sites still open pages. Browsers send `Sec-Fetch-Site` to HTTPS origins and `localhost`. A plain HTTP server under another hostname receives no header, so the check does not apply; clients such as the CLI and `curl` also omit the header.

## `coordination`

Override the coordination backend with `{ "local": { "path": "/absolute/path" } }` or `{ "clickhouse_keeper": {} }`. When omitted, `fs.remote` uses ClickHouse Keeper and `fs.local` uses the project's `.data/coordination` directory. Managed ClickHouse runs embedded Keeper for `fs.remote`; an external ClickHouse must already support KeeperMap.

## `app`

How the UI server is served, as one of:

- `local` — served on this host. `port` is optional and accepts a literal number, `"default"`, `"worktree"`, or `"auto"` (resolved per worktree off `3210`); optional `tls` is `"mkcert"` (browser-trusted), `"self-signed"` (encrypted with a browser warning), or `"none"` (plain HTTP).
- `external` — a UI hosted elsewhere (`hosts`).

`local` writes `api.server` to `config/server/server.yml`. The server applies `config/server/server.overrides.yml` and `NOEMATA_*` environment variables over that value. For example, `NOEMATA_API_SERVER_PORT=4000` sets the bound port; `app.local.port` no longer applies. `up` checks that port for conflicts and reports its configured source when another process uses it. Port shifting only changes ports managed by this file.

## `collect`

The bundled OTel collector is configured under `collector` as either `binary` (a managed local collector, with optional `version`, `http_port`, `grpc_port`, `database`) or `external` (`hosts`). Set `version` to 0.153.0 or later because earlier versions reject component names in the generated collector config.

`database` names the ClickHouse database where the managed collector exports telemetry. It defaults to `db.clickhouse.<shape>.default_database`. Set it when `default_database` contains views over tables on multiple ClickHouse servers. ClickHouse rejects inserts into views, so the collector must write to the underlying tables.

`schema` selects who creates and manages the `otel_*` tables used by the collector. It holds exactly one of two variants:

- `noemata` — Noemata creates the tables. The optional `default_retention` sets how long rows remain by default, as a duration of whole seconds or longer such as `30s`, `90m`, `36h`, or `7d`.
- `collector` — the collector's ClickHouse exporter creates the tables. It takes no fields; the exporter's own configuration sets the tables' retention.

```json
{
  "collect": {
    "collector": { "binary": {} },
    "schema": { "noemata": { "default_retention": "7d" } }
  }
}
```

When `schema` is unset, the owner is `noemata`. `noemata publish` records the resolved owner in the revision's `.settings.json` as `collect.schema.owner`, and a set default retention as `collect.schema.default_retention`. Resources can read both with [`@expr/from_settings`](../pages/expressions/queries.md).

| Owner       | ClickHouse exporter of a `binary` collector | The tables are created by                                                                                                           |
| ----------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `noemata`   | `create_schema: false`                      | The deployment's first publication, from the [`table` entries](../accelerators/database-resources.md#table) of the installed packs. |
| `collector` | `create_schema: true`                       | The collector's ClickHouse exporter.                                                                                                |

- **Start order.** With `noemata`, [`noemata compose up`](cli-commands.md#compose-up) starts ClickHouse, prepares the deployment, and then starts the collector. While the deployment is not ready, the command exits `1` without starting the collector. With `collector`, the collector starts before the deployment is prepared, because the first publication reads the tables the exporter creates.
- **An `external` collector.** Noemata does not write that collector's config. With `noemata`, set `create_schema: false` in its ClickHouse exporter yourself, and start or restart the collector after the first publication. With `collector`, start the collector before `noemata init`, because the first publication reads the tables the exporter creates. The exporter reads the columns of its tables when the collector starts. A collector that started before a table existed retries its inserts and delivers them once the table exists, but leaves columns that it detects at startup, such as `EventName`, empty until it restarts.
- **The collector's database.** With `noemata`, a publication creates the tables in `db.clickhouse.<shape>.default_database`. `compose up` fails when `collect.collector.binary.database` names another database. Remove `database`, or set `schema` to `{ "collector": {} }`.
- **Changing the owner.** `compose up` writes the exporter config on every start. A running collector keeps the value it started with until it restarts.

`signals` selects signals that the project collects in addition to logs, traces, and metrics. `profiles` (default `false`) selects CPU profiles, stored in `otel_profiles` (see [Collect profiles](../connect-data/collect-profiles.md)):

```json
{
  "collect": {
    "collector": { "binary": {} },
    "signals": { "profiles": true }
  }
}
```

- **A `binary` collector.** `true` adds a `profiles` pipeline to the generated config and starts the collector with `--feature-gates=+service.profilesSupport`. `compose up` refuses a collector older than 0.156.0, including one that `latest` takes from `noemata.lock.json`; set `version` to 0.156.0 or later to replace it. The collector receives profiles over OTLP; run a profiler, such as the OpenTelemetry eBPF profiler, of the same release to send them.
- **An `external` collector.** `true` states that the collector runs a `profiles` pipeline that writes to ClickHouse. Noemata does not configure it.
- **The `otel_profiles` table.** With `schema` set to `{ "noemata": {} }`, a publication creates the table whatever `profiles` is. With `{ "collector": {} }`, the exporter creates the table only when it runs a `profiles` pipeline: when `profiles` is not `true`, the `@opentelemetry` pack reads no rows for profiles and does not query the table.
- **Applying a change.** Restart a managed collector with `noemata compose stop` and `noemata compose up`; `compose up` does not restart a running collector. Then run `noemata publish`, which records `true` in the revision's `.settings.json` as `collect.signals.profiles`. With `schema` set to `{ "collector": {} }`, publishing before the collector has created `otel_profiles` is refused.

## `integrations`

Which [integrations](../integrations/index.md) install into the project, and where they come from:

- `packages` lists the npm packages that contribute integrations, by package name, each with its options. `trusted` (default `false`) allows the package to write outside the repository; see [Trusting a package](../integrations/index.md#trusting-a-package). The integrations Noemata ships need no entry; listing their package, `@noemata/integrations`, replaces the copy built into the CLI with the installed one, which stays trusted. A file that still nests `integrations` under `collect` is refused with a message naming the move.
- `installed` lists the enabled integrations by id: a short id such as `claude_code` for an integration Noemata ships, or the package name for one installed from npm (see [Installing integrations from npm](../integrations/index.md#installing-integrations-from-npm)). `noemata`, `opentelemetry`, and `clickhouse` are required and install whether or not they appear here.
- `skills` selects which detected editors receive the integrations' skill packs: `true` (the default) installs to all, `false` to none, or selected hosts (one selector or an array). Skills install at the repository root. This setting controls them; `external_edits` controls writes outside the repository. Setup asks before installing skills above the project directory and records a decline as `false`.
- `external_edits` (default `true`) controls whether the integration install writes files outside the repository, such as an app's telemetry config at `~/.claude/settings.json`. If the project is not in a git repository, or the repository is your home directory or above it, the project directory is the boundary. Setup asks before the first such write and records a decline as `false`.
- `remove_orphans` (default `false`) lets the integration install also delete pack files left behind by integrations that are no longer enabled.
- Per-integration settings key in by integration id under `installed` — for example `claude_code`'s `redact_content` and `hooks.validate_frames_on_edit`, see [Claude Code](../integrations/claude_code.md), and `codex`'s `redact_content`, see [Codex](../integrations/codex.md). An npm package declares its settings as a JSON Schema, and Noemata validates the entry against it.

## `register`

`register` (default `true`) controls whether [`noemata init`](./cli-commands.md#init) and [`noemata config`](./cli-commands.md#config) add the project to [`~/.noemata/registry.json`](../workspace/projects.md#the-user-registry). The menu bar app lists projects in that registry. `--register` and `--no-register` override the setting for one run. `integrations.external_edits` does not affect registry writes.

## `fs`

Where the deployment and the drafts are stored. Pick one:

- `local` — the server reads and writes the project directory directly and **never writes to ClickHouse**. The server must run on the same host. `noemata init` writes this mode for a new project, and it is the default when `fs` is not set.
- `remote` — the deployment is in the file store in ClickHouse. Requires Keeper coordination; see [Storage modes](../workspace/storage-modes.md#fsremote). The file store's tables are in the deployment's database ([`deployment.name`](#deployment)). The optional `disk` (default `false`) makes the project directory the draft, in place of the user's draft in the store. [`noemata compose up --edit`](cli-commands.md#compose-up) sets `disk` for one run.

The project directory is the directory that contains `noemata.json`. `noemata compose up` passes it to the server as `NOEMATA_PROJECT_DIR`. A server started without the CLI serves its current directory.

In a checkout of an `fs.remote` deployment, preview edits on disk with `disk: true` or `noemata compose up --edit`, publish them with [`noemata publish`](cli-commands.md#publish), and write content authored in the app to disk with [`noemata fetch`](cli-commands.md#fetch).

## `noemata.local.json`

`noemata.local.json` beside `noemata.json` holds settings for one machine. The managed `.gitignore` block lists it, and publications exclude it. `agents` is its only field; any other field fails validation with the file path. Its `$schema` points at `./.data/schemas/project.local.json`.

```json
{
  "$schema": "./.data/schemas/project.local.json",
  "agents": { "claude_code": { "executable_path": "/opt/homebrew/bin/claude" } }
}
```

- When `noemata.local.json` omits `agents`, the machine uses `agents` from `noemata.json`.
- An `agents` object enables the providers it lists and no others. Each setting of a listed provider replaces the same setting of that provider in `noemata.json`; a setting it omits keeps the value from `noemata.json`.
- `agents: false` disables the panel on this machine.
- The combined settings must be valid. For example, a local `agents.codex.permission_profile` over a shared `agents.codex.sandbox_mode` fails with the path of `noemata.local.json`.

[`noemata init`](cli-commands.md#init) and [`noemata config`](cli-commands.md#config) write your agent choices to `noemata.local.json` and leave `agents` in `noemata.json` unchanged. After cloning a project, run `noemata init`. When neither file sets `agents`, the command offers supported agents detected on the machine; `--yes` enables them. A new Git worktree has no `noemata.local.json`, so it uses `agents` from `noemata.json` until setup runs there.

## `agents`

The `agents` field holds settings for the `claude_code` and `codex` coding-agent CLIs and the embedded `pi` SDK. The CLI copies it into the generated server config. `agents: false` disables the panel and omits the field from server config.

Setup writes `agents` to [`noemata.local.json`](#noematalocaljson), because installed agents differ by machine. Use `noemata.json` for settings shared by every checkout, such as `models` or `cwd`.

The panel runs agents on the server host, so the server offers it only when it listens on a loopback address (`localhost`, `127.0.0.1`, or `::1`) and `api.server.tls` is not `external`. A server that other machines can reach has no agent panel.

Enable the providers you want to offer:

```json
{ "agents": { "claude_code": {}, "codex": {}, "pi": {} } }
```

For Claude Code and Codex, install and authenticate each enabled CLI on the server host. Add `claude` or `codex` to the server's `PATH`, or set the provider's `executable_path`. For Codex, run `codex login` before starting a conversation.

When a login is missing or expired, the agent panel shows the sign-in commands for the server host. The panel checks Codex and Pi when it opens and refreshes their stored logins when needed. Claude Code checks its login during a model request, so the panel shows a login banner after a request fails. Run `claude auth login` to sign in again.

Choose the provider in the composer before sending the first prompt. Each conversation retains its provider; start a new conversation to use another provider.

All providers accept `models`, `default_model`, `default_effort`, `cwd`, and `max_concurrent_turns`. CLI providers also accept `executable_path`; Pi does not. Set `models` to choose the selector options. Each option has a `name`, a `label`, and optional `effort_levels` (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`). Claude Code accepts `low`, `medium`, `high`, `xhigh`, and `max`; Codex options depend on the installed CLI’s model catalog. Include only levels supported by the selected provider and model. Invalid provider levels and configured model subsets are rejected. Omit `models` to use the provider's reported catalog. Set `default_model` and `default_effort` for the initial selection. Saved browser selections take precedence. Prompts that omit effort use `default_effort` unless the selected configured model excludes that level; explicit effort overrides it. Choosing Default switches back to the provider’s default model. The panel remembers its latest provider, model, and effort selection. Switching providers resets the model and effort to that provider's configured defaults.

Set `agents.claude_code.permission_mode` to `default`, `acceptEdits`, `bypassPermissions`, `plan`, `dontAsk`, or `auto` (the default). Interactive approval dialogs are unavailable in the panel; choose a mode suitable for unattended execution.

Set `agents.claude_code.open_in_desktop` to `true` to add a **Desktop** control beside the model and effort selectors that opens the conversation in Claude Desktop. The browser opens the conversation's `claude://` link, so Claude Desktop must run on the browser's machine and have the transcript there. Omit the setting, or set it to `false`, for no control. The hand-off continues the same transcript in Claude Desktop; Claude Desktop chooses the working directory, which may be a new worktree of the repository. While a conversation is open in Claude Desktop or in a terminal, the session picker shows **Open elsewhere** and the panel does not accept prompts for it.

Codex uses `codex app-server`. Set `agents.codex.sandbox_mode` to `read-only`, `workspace-write` (default), or `danger-full-access`. Full access removes the command sandbox restrictions. Approval policy remains `never`; interactive questions and approval requests are declined.

With `workspace-write`, `agents.codex.sandbox_workspace_write` accepts `network_access` (default `true`) and `writable_roots` (default `[]`). Omit `sandbox_mode` to use `workspace-write`. Supplying these options with another mode is invalid. Additional writable roots do not remove Codex's default protections on `.git`, `.agents`, `.codex`, and `.aws` within workspace roots. The server passes these settings on every turn, including resumed conversations.

```json
{
  "agents": {
    "codex": {
      "sandbox_mode": "workspace-write",
      "sandbox_workspace_write": {
        "network_access": false,
        "writable_roots": ["/tmp/reports"]
      }
    }
  }
}
```

Set `agents.codex.permission_profile` to select a named profile from the server host's Codex configuration without setting a global `default_permissions`. The profile is selected on every turn, including resumed conversations. Do not combine `permission_profile` with `sandbox_mode` or `sandbox_workspace_write`.

```json
{
  "agents": {
    "codex": {
      "permission_profile": "git-write"
    }
  }
}
```

Define the profile in `~/.codex/config.toml` on the server host:

```toml
[permissions.git-write]
extends = ":workspace"

[permissions.git-write.filesystem.":workspace_roots"]
".git" = "write"

[permissions.git-write.network]
enabled = true
```

The profile must exist and be allowed by the host's managed Codex policy. Codex reports selection errors to the conversation; Noemata does not fall back to a sandbox mode.

Set `agents.codex.approval_policy` to `never` (the default), `on-request`, `untrusted`, or Codex's `{ "granular": { ... } }` policy. Granular policies require `sandbox_approval`, `rules`, and `mcp_elicitations`; `request_permissions` and `skill_approval` are optional booleans. Set `approvals_reviewer: "auto_review"` with `approval_policy: "on-request"` to use Codex's native automatic review. `approvals_reviewer` defaults to `user`; the panel declines user-routed approval requests because it has no approval dialog. Sandbox restrictions still apply. Both settings apply when starting and resuming conversations.

The installed Codex CLI must support app-server; this integration was verified with 0.160.0.

Pi runs its bundled SDK in a worker and calls model providers directly; no `pi` executable is required. Enable it explicitly with `agents.pi`. Configure credentials through provider environment variables such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or Pi's `auth.json`. The `pi` CLI's `/login` command writes subscription logins to `auth.json`. `PI_CODING_AGENT_DIR` selects Pi's configuration directory (default `~/.pi/agent`). Keep credentials outside project files. Model names use `provider/model_id`, including for `default_model`. The selector lists authenticated models from Pi's catalog and `models.json`; extension-defined providers are not discovered by the selector. Effort choices follow each model's Pi capabilities, with `off` represented as `none`. Set `default_effort` to choose the initial thinking effort.

Pi loads configured resources, skills, and extensions from its configuration and working directories. It supports text, model-supported images, tool calls, session resume, and grouped queued prompts. The panel reports Pi's estimated context usage and model context window. Interactive extension dialogs are unavailable. Native transcripts stay under `.data/agent/sessions/<session>/pi-session.jsonl`; session deletion removes them, and titles are stored by Noemata. Existing terminal Pi sessions are not imported. Pi's file and shell tools run with the worker's host permissions; a shared hosted deployment needs isolation before exposing these tools to visitors. Enabling this driver does not enable the `@pi` telemetry integration; configure that separately.

The panel adds the current page title and route, open frame IDs and parameters, time range, and available page and notebook paths to each prompt. Replies can include a frame link. Selecting it opens the frame in the main view. The transcript shows the page title under the prompt as `Viewing <title>`.

In inspect mode (`⌘I`), **Add to chat** attaches each selected block's standalone JSON and screenshot to the next agent prompt. The composer shows the block and screenshot as one removable attachment. The JSON includes the page's frame, time range, filters, and context values. The agent can run an attachment with [`noemata run <frame_instance_id> --page <file>`](cli-commands.md#run) or [`noemata screenshot <frame_instance_id> --page <file>`](cli-commands.md#screenshot). The transcript lists attached block titles under the prompt as `Attached <titles>`.

Paste or drop PNG, JPEG, GIF, or WebP images into the composer to attach them to the next prompt. You can also paste an image copied with inspect mode's **Copy › Screenshot**. The server stores each image under `.data/agent/sessions/<session>/images/` and includes its path in the prompt. A prompt can contain up to 6,000,000 base64 characters of image data, about 4.5 MB. The composer and transcript show thumbnails; select one to view the full image.

Every turn runs in a detached process on the server host. Closing the panel or restarting the server does not stop a turn. Reopening a session streams its output from the beginning. The server stores turn output under `.data/agent/` in the project directory.

Agent turns inherit non-`NOEMATA_*` variables except `NODE_OPTIONS` and `NODE_ENV`. `NOEMATA_PROJECT_DIR` remains available to `noemata` commands, and `NOEMATA_AGENT_SESSION_ID` is set to the Noemata conversation ID. Other server `NOEMATA_*` variables, including credentials and the encryption key, are removed.

When `NOEMATA_AGENT_SESSION_ID` is set, the CLI records each `noemata` command's arguments, exit code, and run time in `.data/agent/sessions/<session>/activity.jsonl`. The agent panel shows each command under its tool call. For `noemata screenshot`, the CLI copies the PNG into `.data/agent/sessions/<session>/images/` and records the copy in the activity entry. The panel shows the screenshot as a thumbnail under the command; select it to view the full image.

After a turn ends, the agent panel lists draft files that changed between the start and end of the turn. The list includes edits made by the app and other sessions during that interval. Select a file to view its difference. The server stores snapshots in `.data/agent/snapshots.git`, so the server host needs `git`.

Set `max_concurrent_turns` on each provider to limit its concurrent turns. The default is 4 per provider. Prompts wait in queue order when all slots are occupied. Prompts in the same session also run one at a time in send order. While a turn runs, the send button queues the next prompt when the composer has text. The panel lists the queued prompts above the composer. When the running turn ends, every queued prompt of the session starts as one turn, in send order. **Send now** stops the running turn so that the queued prompts start at once. With an empty composer, the send button stops the running turn and removes queued prompts. The session picker shows `Running`, `Queued`, and `Interrupted` badges. `Interrupted` means the process ended without a result.

The ring beside the send button shows the context size of the conversation as a share of the model's context window. Hover it for the token counts. Claude Code reports the window with the first completed turn, and Codex reports it with each turn; until then the panel shows the token count as text.

`noemata compose stop` stops the project's running turns and clears its queued prompts. `noemata compose kill` stops turns and clears queued prompts for each affected project and for the directory passed to `--project`.

Agent file and shell tools run on the server host. Enable the panel only when you trust agent actions on that host. Hiding the panel in the browser does not disable its API routes; the routes use the same agent configuration. The panel is available for disk-backed drafts (`fs.local` or `fs.remote` with `disk: true`). It is not available when the draft is stored in the deployment.

Claude Code sessions started by the panel are regular Claude Code sessions. The Claude Code integration can include them in its dashboards.

The session picker lists Claude Code sessions from `cwd`, including terminal sessions, and Codex conversations created by this Noemata project. Claude Code sessions from other Git worktrees are excluded. Codex terminal conversations are not imported. Choose **Delete** under **More actions** to remove the conversation and its provider transcript. The server waits up to 10 seconds for a running turn to stop. If the turn is still running after 10 seconds, the server returns an error after removing the queued prompts.

## `workflows`

`enabled` defaults to `false`. Set `workflows.enabled: true` to start the
deployment's scheduler and run the enabled rules in installed packs. Workflow
configuration and overlays control individual rules. The interactive setup prompt
defaults to `true`, unless a previous choice is recorded. For a project that
drafts on disk against a deployment in the store (`fs.remote.disk`), the prompt
defaults to `false`. Setup writes `selection: "local"` unless the project
selected `non_local`. `--yes` accepts the setup default. `noemata compose up --edit`
turns scheduling off for that run.
Restart the server after changing this deployment setting.

Workflow state uses `schedule_state_retention_days`. Immutable state payloads live beside each definition under `.shared/workflows/<filename>/<workflow-name>/` and expire through the file store's TTL or local disk sweep. Keeper-backed current records expire logically on read. Run history uses telemetry retention, independently of file retention. The CLI copies this block into generated server config; see [Schema upgrades](../workflows/operations.md#schema-upgrades) before deployment.

| Field                           | Default                                                                                                         | Purpose                                                                                                                                                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selection`                     | `all` under `fs: local`, `local` under `fs: remote` with `disk: true`, `non_local` under `fs: remote` otherwise | Selects published workflows (`non_local`), local draft workflows (`local`), or both (`all`). `fs: remote` rejects `all` and requires `disk: true` for `local`; see [What the scheduler reads](../workflows/operations.md#what-the-scheduler-reads).                       |
| `run_retention_days`            | `30`                                                                                                            | Retention for legacy run files. New execution does not create run journals; this setting does not control telemetry history.                                                                                                                                              |
| `max_concurrent_runs`           | `32`                                                                                                            | Runs admitted per server instance. Further due occurrences wait for capacity; another instance with capacity may take them.                                                                                                                                               |
| `commit_window`                 | `25ms`                                                                                                          | Maximum time a completed run waits for other runs before the scheduler commits their state and releases their leases together. Waiting runs keep their `max_concurrent_runs` slots. With `none`, the scheduler batches only runs that finish in the same event-loop turn. |
| `schedule_state_retention_days` | `90`                                                                                                            | Retention for immutable state payloads and idle occurrence cursors. Expired state starts empty; an expired cursor discards catch-up debt. Successful publication refreshes state.                                                                                         |

```json no-validate
{
  "workflows": { "run_retention_days": 14, "schedule_state_retention_days": 180 }
}
```

### Workflow telemetry delivery

`workflows.delivery` bounds the in-memory telemetry queue per server scheduler. Emission never waits for queue space or collector delivery. Accepted batches can be lost on a process crash; this queue is not durable.

| Field                 | Default             | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `max_pending_batches` | `64`                | Maximum active and queued emit batches combined. One emit invocation is one batch, including both logs and metrics.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `max_pending_bytes`   | `67108864` (64 MiB) | Maximum estimated Arrow backing-buffer bytes, encoded emission instruction bytes, and V8-serialized occurrence identity, timestamp defaults, and column codecs across active and queued batches. Shared allocations and cached instructions count once per batch; slices count their backing allocation. Inline tables with retained IPC use its byte length. Materialized-record submissions count V8-serialized snapshot bytes. This does not bound total process memory, encoding output, or temporary allocations. |
| `overflow`            | `drop_newest`       | Discard the incoming batch, or use `drop_oldest` to evict waiting batches until it fits. Active deliveries are never evicted.                                                                                                                                                                                                                                                                                                                                                                                          |

A batch larger than the byte limit is dropped without evicting anything. If active delivery prevents a batch fitting, the incoming batch is dropped under either policy. Drops produce warnings and `noemata.workflow.delivery.dropped.batches` / `noemata.workflow.delivery.dropped.records` counters, labelled by `noemata.delivery.drop.reason`. Before projection, record counts are candidate counts (input rows times child projections); child filters or invalid rows may reduce the actual output.

Delivery processes one batch at a time, with log and metric requests within that batch sent concurrently. Shutdown stops admission and drains for up to 10 seconds before cancelling remaining deliveries. Disabling worker threads does not disable these queue limits.

Projection and delivery failures produce warnings with workflow/run identity and increment `noemata.workflow.delivery.failures`, labelled by `noemata.delivery.failure.kind` (`projection`, `delivery`, or `task`). Log records retain the trace/span IDs of the submitting workflow even when queued.

### Workflow HTTP

`workflows.http` is absent by default, which denies HTTP effects. Grant exact DNS
hostnames on the executing server:

```json no-validate
{
  "workflows": {
    "http": { "allowed_hosts": ["slack.com", "api.github.com"] }
  }
}
```

Hostnames are case-insensitive; wildcards, subdomains, and ports are not implied.
An empty list denies public destinations. Public requests require HTTPS on port 443 and
public unicast DNS answers checked for each connection. Public requests reject IP
literals and private/special-use addresses. All requests reject redirects,
routing/framing header overrides, and compressed responses. Request and response sizes are bounded at 1 MiB; the
expression's `timeout_ms` includes credential resolution and response reading.

Set `workflows.http.allow_localhost: true` to also allow HTTP and HTTPS to
`localhost`, `127.0.0.0/8`, and `::1` on any port. `localhost` must resolve only
to loopback addresses; other private addresses remain blocked. Use
`{ "allowed_hosts": [], "allow_localhost": true }` for local destinations only.
This grants access to local services on the executing server, including from
shared workflows. HTTPS still requires a trusted certificate.

This grant applies to every workflow executed by this scheduler. Only allow
hosts trusted to receive workflow data and credentials. Dry runs never use the
grant. Secret resolution requires its separate host capability.

## `workers`

The server runs workflow in-memory SQL on its main thread by default. Its `telemetry` pool uses one worker for workflow telemetry projection, OTLP/JSON encoding, and delivery. Set `workers.server.kinds.sql.enabled: true` to move supported in-memory SQL to server workers. Enable this pool for large in-memory queries that would otherwise block the server’s main thread. Each browser tab runs in-memory SQL in its own pool. Set `workers.enabled: false` to run tasks on their respective main threads, or set `workers.server.enabled: false` or `workers.browser.enabled: false` to disable one platform. Configure pool kinds under `workers.server.kinds` and `workers.browser.kinds`. Unsupported SQL still runs in the database. Restart the server and reload browser tabs after changing pool settings.

```json no-validate
{
  "workers": {
    "server": {
      "enabled": true,
      "kinds": {
        "sql": { "enabled": true, "max_threads": 2, "max_queue": 32 },
        "telemetry": { "min_threads": 1, "max_threads": 1 }
      }
    },
    "browser": {
      "enabled": true,
      "inline_below_cells": 10000,
      "kinds": { "sql": { "max_threads": 2, "max_queue": 32 } }
    }
  }
}
```

Global `enabled: false` overrides both server and browser pools and runs tasks on their respective main threads. A kind can independently set `enabled: false`. Browser kinds do not inherit server kind settings. Defaults by kind:

| Kind               | `enabled` | `min_threads` | `max_threads` | `idle_timeout_ms` |
| ------------------ | --------- | ------------: | ------------: | ----------------: |
| Server `sql`       | `false`   |             0 |             4 |            300000 |
| Server `telemetry` | `true`    |             1 |             1 |             30000 |
| Browser `sql`      | `true`    |             4 |             8 |           1800000 |
| Any other kind     | `true`    |             0 |             2 |             30000 |

Thread limits apply when a kind is enabled. Setting SQL thread limits alone does not enable the server SQL pool. Every kind defaults to `max_queue: 64`. An authored `max_threads` below a kind's default `min_threads` lowers the minimum to match. An authored `min_threads` is kept as written. A pool starts its `min_threads` when it is created. The server starts its `telemetry` thread at startup, and a browser tab starts its four `sql` workers as soon as the application script runs, before the app renders. Other threads start when a task needs one.

`max_old_generation_size_mb` is Node-only and limits each worker's V8 old-generation heap. It does not cap Arrow buffers or total process memory. `max_young_generation_size_mb` is also Node-only and sets each worker's V8 young-generation heap limit in MiB. The server's `sql` and `telemetry` kinds default to `32`; other kinds leave the limit unset and use V8's default. A smaller limit can reduce committed new-space memory and increase garbage collection. Browser pools reject both heap-limit options.

An exhausted queue rejects new tasks, except in-memory SQL submissions, which wait for capacity before encoding their inputs. A worker fault during a task rejects that task without retrying it. A worker that fails outside a task, such as during startup, stops its kind's pool. Accepted and later SQL tasks reject; other kinds use their inline handler until the server restarts or the page reloads.

In-memory SQL that works on fewer than `inline_below_cells` cells runs on the main thread. Cells count the input rows a plan touches times the columns it reads. Both server and browser default to `0`, which sends plans with row operations to a worker when that SQL pool is enabled, even when their inputs are empty. Column-only selection and renaming run inline without constructing expression evaluators; they reuse existing columns. A disabled pool executes SQL on its main thread. SQL submissions wait for capacity before encoding their inputs; cancellation removes waiting submissions. A positive threshold explicitly enables inline execution for smaller plans. Set `workers.inline_below_cells` for both platforms, or `workers.browser.inline_below_cells` / `workers.server.inline_below_cells` for one.

SQL workers reuse prepared programs for structurally identical executable plans within a cache limited to 256 plans and 8 MiB of encoded plan bytes per worker; decoded instructions and prepared expressions use additional heap. Executable plan buffers are shared where shared memory is available and copied otherwise.

Browser pools use dedicated module Web Workers shared by evaluations within one tab. The browser builds in-memory SQL plans and encodes their input tables as Arrow on the main thread. A queued task goes to the first available worker. Starting a worker for a burst of tasks adds capacity. Cancelling a running task lets its worker finish and drops the result. A worker still running a cancelled task after one second is terminated and replaced. Cancelling a queued task removes it without transferring its buffers. Idle workers retire down to `min_threads`. Closing the document aborts the pool; back/forward-cache suspension preserves it. Worker initialization has a 30-second deadline. A bundle-load, CSP, or initialization failure counts as a worker failing outside a task.

The application bundles SQL workers under hashed `/assets/` URLs. The PWA service worker caches these immutable bundles on first use; it does not execute SQL or own the pool. Deployments with CSP must permit `worker-src 'self'`. Keep old hashed assets available while older tabs remain open: a tab may need to create another worker after a deployment, before that bundle has entered its cache. No Blob URLs or cross-origin isolation are required.

Pool telemetry reports task duration/outcome, accepted and queued tasks, and thread counts under the `@noemata/workers` scope on both platforms. The `noemata.in_memory_query` span records the cells a query works on (`noemata.db.in_memory.cells`) and whether it ran on the main thread or in a worker (`noemata.worker.mode`: `inline` or `worker`). The workflow delivery queue retains immutable Arrow buffer descriptors and a snapshot of projection metadata. Shared input buffers remain shared across workers; ordinary input buffers are copied when posted, preserving cached tables. SQL workers pack ordinary result spans into shared storage when shared memory is available; other results use owned buffers transferred with their packet. Per-row projection and delivery failures are reported asynchronously without failing the workflow. The telemetry worker uses OTLP/HTTP JSON; compression and alternative wire formats are not enabled by this configuration.

## `shared_memory`

When the server SQL pool is enabled, SQL input and result tables use one fixed shared-memory arena. This bounds their shared memory to `budget_mb` instead of allocating buffers for each task that remain until garbage collection.

```json no-validate
{
  "shared_memory": { "enabled": true, "budget_mb": 64 }
}
```

- `enabled` (default `true`) — set `false` to send every table in its own buffers. The browser always uses this transport.
- `budget_mb` (default `64`) — the total size in MiB: a power of two from 1 to 1024. The server reserves it when the scheduler starts. Pages that no table has used yet are not resident. The server allocates all of it; SQL workers hold no shared memory of their own. The budget covers SQL input and result tables, SQL statement AST buffers, and encoded plans for change detection and gap filling. Tables use the remaining budget.

The server publishes each table to shared memory on its first worker task and reuses the copy for later tasks. A workflow run releases its input copies when the run ends. Without a run lifetime, copies remain until eviction. Each worker task also takes one block for its result, rounded up to a power of two. A statement that a workflow runs in every run sizes the block from its own largest recent result; every other task sizes it from the largest recent result among those tasks. Before any result was measured, the block is as large as the task's input copies. When a block does not fit, the server evicts unpinned copies in least-recently-pinned order. If the block still does not fit while other tasks hold shared memory, the task waits in a first-in, first-out queue until memory is released. A waiting task holds no shared memory or worker slot. A smaller `budget_mb` makes tasks wait more often; a larger value reserves more memory and lets more tasks run at once.

A table uses its own buffers when it is larger than the budget (`oversized`), cannot fit beside the task's other inputs (`exhausted`), has no suitable free block while no other task holds shared memory (`fragmented`), or has column batches with different boundaries (`unaligned`). A result uses its own buffers when its block is skipped for the same first three reasons, when the result needs more than its block holds (`overflow`), or when its batches are unaligned (`unaligned`). After a result travelled in its own buffers for any reason except `unaligned`, the next task with the same size takes a block of the size that the result needed. The server copies each result out of its block before reading it, and a workflow run keeps the block, shrunk to the bytes the result uses, for later tasks that read the result.

Metrics in the `@noemata/table` scope report arena usage. `noemata.shared_memory.bytes` is measured by `noemata.shared_memory.state` (`budget`, `allocated`, `touched`, `published`). Other metrics count blocks and evictions. `noemata.shared_memory.waits` counts tasks that waited, and `noemata.shared_memory.wait.duration` records the duration in seconds of waits that acquired shared memory. `noemata.shared_memory.spilled` counts spilled bytes by `noemata.shared_memory.side` (`input`, `result`) and `noemata.shared_memory.reason`. `noemata.shared_memory.copied` counts copied result bytes. Rising waits without spills indicate that the budget limits throughput. Rising `exhausted` or `fragmented` spills indicate that tables do not fit the budget.

`noemata.shared_memory.bytes` also reports bytes covered by the budget outside the table arena: `ast_regions` for statement AST buffers and `bound_plans` for encoded plans. For threshold detections, `ast_regions` grows by about 12 KB per workflow. If these states leave too little room for table blocks, tables spill as `exhausted`; increase `budget_mb` to allow larger blocks.

## `shutdown`

On SIGTERM or SIGINT, the server stops accepting HTTP requests and admitting
workflow runs. It waits for open requests and in-flight runs to finish,
including their state commits.

```json no-validate
{
  "shutdown": { "grace_period": "20s" }
}
```

- `grace_period` (default `"20s"`) — how long the server waits, as a duration
  such as `20s` or `2m`. The server aborts runs still executing at the end of
  the grace period. Those occurrences are not retried, and their state remains
  at the previous commit. The process exits within 5 seconds after the grace
  period, after closing shared resources and flushing telemetry.

`noemata compose up` and `noemata compose stop` wait for the server's configured stop
budget before sending SIGKILL. They stop the server before a locally managed
ClickHouse and collector. The server can query ClickHouse and deliver telemetry
while draining. Under an orchestrator, set its termination grace period to at
least `grace_period` plus 10 seconds. Kubernetes' default
`terminationGracePeriodSeconds` of 30 fits the default. A second SIGTERM or
SIGINT stops the server immediately.

## `telemetry`

Where and how the server exports its own logs, metrics, and traces (the OTel signals it produces about itself, not the data it ingests). Keys authored here flow into the generated `server.yml` and reach the server SDK. Every field is optional; a project that omits the block relies on `collect.collector` and env overrides.

- `collector.hosts` — OTLP endpoint URL (string or array of strings). Points the server's exporters at your collector, deployed separately from the CLI-managed one. When `collect.collector` is also set, `telemetry.collector.hosts` wins — the derivation is only used when the project has not set one.
- `collector.protocol` — `"http/protobuf"` (default), `"http/json"`, or `"grpc"`.
- `environment` — emitted as the semconv `deployment.environment.name` resource attribute (e.g. `"production"`, `"demo"`). Defaults to `production` for the published CLI and server, and to `development` when running from the monorepo source. `NOEMATA_TELEMETRY_ENVIRONMENT` overrides it. A `server` or `browser` override that sets other fields keeps the shared value.
- `role` — the deployment's role, emitted on the server resource as `noemata.role`: `"server"` (default) serves the app, `"runner"` runs the workflow scheduler, `"viewer"` serves a read-only viewer. The value is a label and changes no behaviour, so a runner still needs `workflows.enabled: true`. Deployments that run several instances from one config set it per instance with `NOEMATA_TELEMETRY_ROLE`. The self-monitoring views expose it as `Role`.
- The server emits `deployment.name` as the `noemata.deployment.name` resource attribute on server and browser signals. Server ClickHouse statements and relayed browser statements include the deployment name as `deployment` in `log_comment`. Frame-node statements also include the plan digest, root route and frame, view host, rendered document, and engine node path. Workflow statements include the workflow ref. Views can filter telemetry by deployment.
- `attributes` — extra resource attributes merged into every signal. Processes running from a linked source worktree default `noemata.worktree.name` to Git's assigned worktree name. Main checkouts and published bundles omit this attribute. An explicit attribute overrides the detected value.
- `server`, `browser` — per-target overrides layered onto the shared block; each accepts the same fields recursively.
- `tracing`, `logging`, `metrics`, `profiling` — per-signal switches and processor tuning.

`service_version` is stamped by the CLI (the CLI is the authority on the version it ships), so a hand-authored value here is dropped. `server.overrides.yml` and `NOEMATA_TELEMETRY_*` env variables still win over the generated file.

On Kubernetes, the server adds the pod's identity to its resource from three environment variables: `K8S_POD_NAME` sets `k8s.pod.name`, `K8S_NAMESPACE_NAME` sets `k8s.namespace.name`, and `K8S_NODE_NAME` sets `k8s.node.name`. Unset variables add nothing, and a key in `attributes` wins over the variable. Set them from the downward API in the pod spec so the server's telemetry joins to the pod's CPU and memory metrics even when the collector does not enrich it:

```yaml
env:
  - name: K8S_POD_NAME
    valueFrom: { fieldRef: { fieldPath: metadata.name } }
  - name: K8S_NAMESPACE_NAME
    valueFrom: { fieldRef: { fieldPath: metadata.namespace } }
  - name: K8S_NODE_NAME
    valueFrom: { fieldRef: { fieldPath: spec.nodeName } }
```

```json no-validate
{
  "telemetry": {
    "collector": { "hosts": "http://collector.example:4318" },
    "environment": "demo",
    "role": "viewer"
  }
}
```

Use the default `service.name`, `noemata-server`, for every server process. The self-monitoring pack selects server processes by this name. Set `role` to distinguish a server, runner or viewer.

`noemata` commands report `service.name = noemata-cli` and run in a `noemata` span parented to the W3C context in `TRACEPARENT` and `TRACESTATE`. Child processes inherit the command span's context. When telemetry doesn't export spans, commands run without the span and child processes inherit the caller's context. Servers and the `compose` service supervisor clear both variables before running, so their child processes start new traces. `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` override the configured resource values.

Query preparation exports `noemata.query.work.duration` (elapsed seconds) and,
on Node, `noemata.query.work.cpu.time` (thread CPU seconds). Group by
`noemata.query.phase` (`parse`, `compile`, `plan`, `render`, `bind_request`)
to distinguish parsing, compilation, planning, rendering, and request binding. Nested phases exclude their children's time, so
histogram sums can be added across phases. Metrics carry the ambient
`noemata.component` when present and an `ok`/`error` outcome; they contain no
SQL or measure names. Browsers report elapsed time only. These measurements
exclude database execution and network waits and require metrics export to be
enabled with a configured collector.

Set `telemetry.metrics.query_preparation: true` to opt into query cache occupancy
and lookup counts, SQL parse counts and timings, and template operation counts.
These diagnostics default to `false`. The environment equivalent is
`NOEMATA_TELEMETRY_METRICS_QUERY_PREPARATION=true`. Override the shared setting
with `telemetry.browser.metrics.query_preparation` or
`telemetry.server.metrics.query_preparation` for one runtime. A configured
collector and enabled metrics export are required. Counts start when diagnostics
are enabled; cached entries created earlier are included in occupancy gauges.

## The `.env` file

Secrets stay out of `noemata.json` and live in the project's `.env` instead:

- `NOEMATA_ENCRYPTION_SERVER_KEY` — 64 hexadecimal characters for server sessions and authentication. `noemata init` and `noemata config` generate a key when none is configured. When the project's `fs.remote` deployment already serves a revision, they ask for the deployment's key in a terminal instead, and generate one when the answer is empty. `noemata compose up` and `noemata server` exit with an error when no key is set, such as in a fresh clone. These commands preserve valid keys, reject malformed or all-zero keys, and honor process-supplied keys without copying them to disk. They rename an existing `.env` entry for `NOEMATA_ENCRYPTION_KEY` without changing its bytes. For externally supplied configuration, rename the environment variable or move `encryption.key` to `encryption.server_key`, preserving the value. A production server rejects the placeholder key.
- `NOEMATA_ENCRYPTION_CREDENTIAL_KEY` — an independently generated 256-bit key encoded as 64 hexadecimal characters, used for managed shared credentials. The `encryption.credential_key` config field defaults to `null`; `init` and `config` validate configured environment keys but do not generate this key. When they attach to an existing `fs.remote` deployment, they ask for it in a terminal. Provision the same credential key separately on trusted instances that need shared credentials. Keep keys outside published files. Remote shared resolution requires `coordination: { clickhouse_keeper: {} }` and an initialized deployment. Under `fs.local`, this key is unused; both secret scopes use the generated project key. Use `noemata secret set/status/list/delete` to manage credential revisions.

Local managed secrets use an independent generated key at `.data/credentials/<deployment>.key` (mode 0600). Scheduler initialization provisions it for `fs.local`, or for personal `fs.remote` when workflow selection includes local workflows. Under `fs.local`, non-local secret paths use the same project key and SQLite storage. Back up this key together with `.data/coordination/<deployment>`; neither location is published or served. See [Local managed secrets](../workflows/authoring.md#local-managed-secrets).

- `NOEMATA_USERNAME` / `NOEMATA_PASSWORD` — the current user: the ClickHouse account of the person or job that runs the CLI.
- `NOEMATA_INSTANCE_IDENTITY_USERNAME` / `NOEMATA_INSTANCE_IDENTITY_PASSWORD` — the instance identity: the ClickHouse account of the project's server and collector, and the password of a `binary` ClickHouse's `default` user. For external ClickHouse, the setup wizard seeds an absent instance identity from the current user and preserves any existing instance-identity fields. `init` and `config` do not copy process-supplied user credentials into the instance identity; supply both instance-identity variables explicitly for unattended operation. See [The ClickHouse accounts](../connect-data/connect-a-database.md#the-clickhouse-accounts).

The file is gitignored and written owner-only (`0600`). `init` and `config` tighten the permissions of a `.env` that was created some other way.

**The environment wins.** A variable set in the environment takes precedence over the same key in `.env`. CI and secret managers can supply credentials without changing the file. For a one-command override, run `NOEMATA_PASSWORD=… noemata publish`.

**Editing it by hand.** Quote any value that isn't plain — anything with a space, a `#`, or a leading or trailing space — as `KEY='value'`. Single quotes are taken literally, so they carry `#`, backslashes and `"` unchanged. `init` and `config` preserve your comments and spelling; it rewrites only the keys it manages, and refuses to write a value containing both a `'` and a `"` rather than store something that would read back different (set that one in the environment instead).

## See also

- [CLI commands](cli-commands.md) — the `init` / `config` / `compose up` commands that write and apply this file.
- [Connect a database](../connect-data/connect-a-database.md) — the full `db.clickhouse` reference.
- [Connect data](../connect-data/index.md) — collector, integrations, and telemetry setup.

## Installation identity

The CLI persists a human-readable identifier in `.data/instance.json` during
initialization and passes `instance_id` in generated server configuration. Preserve
that file across restarts and cache cleanup. Keep it outside Git and do not copy it
between installations. `noemata.lock.json` remains a Git-tracked dependency lock.
Direct server startup requires an explicit valid `instance_id` and never creates
an identity file. Read-only CLI commands require prior initialization.

## Environment-secret capability

In the machine-local `config/server/server.overrides.yml`, `secrets: { env: {} }`
opts a personal execution host into resolving `NOEMATA_SECRET_*` credentials.
The default `secrets: {}` denies environment resolution; managed shared credentials use the separate credential key. Leave the capability disabled on shared
instances. `NOEMATA_SECRETS_ENV={}` is the equivalent environment override.

Only names with a non-empty suffix of uppercase ASCII letters, digits, and underscores
are supported. Supply values through the process environment or protected `.env`.
The server reads `.env` again after it changes. A variable set in the process
environment takes precedence over `.env` and requires a restart to change.
Environment credentials are not encrypted by Noemata.
See [environment-backed secrets](../workflows/authoring.md#environment-backed-secrets-on-personal-instances)
for declaration syntax and current execution limits.
