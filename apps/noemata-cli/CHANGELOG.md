# noemata

## 0.4.0

### Minor Changes

- 990adb9: **Breaking:** The Claude Code and Codex packs add cost analysis to their Overview, Cost, and session or thread pages. The Usage tab is now Cost in both packs. Rename `@claude_code/usage` to `@claude_code/cost`, `@codex/usage` to `@codex/cost`, and `tabs/usage.templates.json` to `tabs/cost.templates.json`. Update links, frames, and overrides that use the old names. Session links change from `@claude_code/sessions/{SessionId}/usage` to `/cost`; thread links change from `view=usage` to `view=cost`.

  - The Overview shows cost, cost per turn, cache-miss cost, and active users. It splits cost changes into turns, requests per turn, and cost per request, and ranks models or users by cost change. The Claude Code token heatmaps are removed because they did not follow the time picker or show cost.
  - The Cost tab lists the most expensive turns and their cost drivers, cache misses by cause, and context at each first request. Claude Code shows cache hit rate in place of cache-write share.
  - Session and thread pages show cost by turn, context per request with compactions marked, and whether later requests recovered each compaction's cost.

- 4f42479: Claude Code and Codex packs: list activity without transcripts and redact content.

  - Session and thread lists include activity recorded without a transcript. Transcript-dependent fields are null, and the conversation state identifies a missing transcript or redacted text.
  - `integrations.installed.codex.redact_content` removes prompts, responses, reasoning, tool arguments and results, commands, file changes, and thread titles from stored records. Restart Codex after changing this setting.
  - With `claude_code.redact_content`, the collector retains MCP server and tool names. The `runaway_loop` workflow compares a per-session hash of each tool input.
  - Untitled sessions and threads show part of their IDs.
  - The `transcript_sessions` and `transcript_volume` rollups read the new `sessions` table, and `thread_activity` and `thread_counts` read the new `threads` table. Run `noemata publish` to rebuild the ones you enabled.

- c8e9fa7: Add turn, cache-miss, and compaction cost relations to the Claude Code and Codex packs.

  - Both packs add `turns`, `conversation_requests`, `cache_misses`, and `compaction_costs` query relations. The relations report turn costs including subagents, cache-miss causes and rebuild costs, and compaction costs and savings.
  - The Claude Code `llm_requests` table splits request costs into uncached input, cache writes, cache reads, and output.
  - Claude Code terminal-session requests count as main-conversation requests in log and span breakdowns.
  - The Claude Code `llm_requests` and `session_llm_requests` rollup definitions change. Run `noemata publish` to rebuild enabled rollups.
  - With `redact_content`, the Claude Code collector retains each request's agent ID, cache-write lifetime, cache outcome, and cache-miss cause.

- f1edc1b: Show Claude Code and Codex cost by user and by repository.

  - Codex has a Users page and a page for each user with their estimated cost, repositories, most expensive turns, and threads. The Codex Cost tab lists cost by user and by repository.
  - Claude Code can break cost down by user and repository on the Cost tab, and by repository on a user's page.
  - "What changed most" on both Overview pages can list repositories.
  - The Claude Code integration sets `OTEL_METRICS_INCLUDE_REPOSITORY=1` in `~/.claude/settings.json`. Run `noemata integration reinstall` and restart Claude Code to collect the repository. Earlier data shows `unknown`.
  - The Claude Code `usage` rollup has a `Repository` dimension. Run `noemata publish` to rebuild it if you enabled it.
  - The collector removes credentials from the Git remote URL in Codex transcripts before it stores them. Restart `noemata compose up` to apply the change. Rows that are already stored keep the original URL.

- ea086c2: **Breaking:** The Claude Code and Codex packs ship fewer alert rules and one weekly report per deployment. Remove entries for removed rules from your `detectors.workflows.overrides.json` files, and entries for removed rollups from your `acceleration.resources.overrides.json` files.

  **Claude Code rules**

  - Removed: `mcp_server_gone`, `internal_errors`, `retention_sweep_errors`, `output_rate_change`, `retry_rate_change`, `edit_accept_rate_change`, `fleet_activity_change`, `new_tool`, `ttft_change`, `ttft_regression`, `daily_agent_cost_report`, `version_include_flags_off`, and `approval_friction`. The weekly report states the approval waits.
  - `cache_miss_cost` replaces `cache_write_share_change` and alerts on the extra cost of a user's cache misses.
  - `context_overhead` replaces `tool_schema_bloat`, `tool_roster_bloat`, and `system_prompt_bloat`, and states the tokens and the cost.
  - `spend_over_budget` replaces `spend_30d_over_budget`. Set `monthly_budget` in place of `warning_threshold` and `critical_threshold`. The rule compares a forecast for the calendar month with the budget.
  - `hook_failures` includes the errors of `hook_blocking_errors`, and `llm_failure_rate` includes those of `api_error_burst`.
  - `new_extension` replaces `new_plugin`, `new_hook`, `new_skill`, and `new_agent`.
  - The `threshold` of `context_exhaustion` is a share of the context window, 0.9 by default, in place of a token count.
  - `rate_limited` counts requests per user over 24 hours, and `tool_failure_rate` excludes Bash.

  **Codex rules**

  - Removed: `ttft_change` and `turn_abort_rate`.
  - `relaxed_permissions` replaces `sandbox_relaxed` and `approval_policy_never`, and records once per user and combination of permissions in place of once per thread.
  - `context_utilization_high` alerts above 95% of the context window.

  **Both packs**

  - Rules for new versions, models, users, and MCP servers record change events without an alert level.
  - The weekly report is one record for the deployment with the cost, what changed, the most expensive turns, and the cost of cache misses.
  - Removed the Claude Code rollups `event_entrypoints`, `lifecycle_events`, `retention_sweeps`, `tool_definitions`, and `llm_request_installations`, which only removed rules read.

- b5878f8: The GKE overlay runs the OpenTelemetry eBPF profiler as the `otel-profiler` DaemonSet on every node. It associates process profiles with Kubernetes pods through `container.id` and sets `service.name` from the process context or, when absent, from the workload or executable name.

  The central collector writes profiles to `otel_profiles`. The collector's init container and `noemata demo start` wait for that table, so the demo requires a Noemata release whose `@opentelemetry` pack declares it. The demo's contrib and Kubernetes collectors, including the shop collector, move from 0.160.0 to 0.166.0. In 0.166.0, `kubelet_stats` computes CPU usage from the change in CPU time between scrapes and omits CPU usage on the first scrape after startup.

- 25e6497: Add `@block/flamegraph`, which draws a call tree from one row per folded node: `node_id`, `parent_id`, `label` and `value`, with optional `self`, `color` and `detail` columns. Fold stacks and trim small subtrees in the query before passing the rows to the block.

  - Click a frame to zoom into it, and click it again or a caller above it to zoom back out. `Cmd` or `Ctrl` with the mouse wheel zooms around the pointer. Search highlights the matching frames and shows their share of the total. The tooltip shows the total and self values and their shares.
  - Right-click a frame for its menu. Turning off **Click to zoom** opens the menu with a plain click.
  - `orientation` draws the root at the top (`icicle`, the default) or at the bottom (`flame`).
  - The new `profile_frame_type` palette colours the OTel `profile.frame.type` values and `unsymbolized`.
  - `limit` sets the most nodes the block draws, 500,000 by default. The block fails with an error above it, and the query returns at most one row more.
  - `node_trigger` takes the `click`, `link`, and `peek` arms of a table row trigger. Its action appears as a button on the hovered frame and in the frame's menu, and `as` publishes the frame whose triggerable opened.

  `@block/flamegraph` raises `schema_version` to 19.

- a954928: The `@opentelemetry` pack declares `otel_profiles` and adds the `@opentelemetry/views/profiles` view. When `collect.schema` names `noemata`, publication creates the table with the exporter's columns and sort key. Its `text` indexes require ClickHouse 26.2 or later.

  For eBPF on-CPU rows, `SampleValue` counts timestamps because `Values` is empty. The exporter hashes function and file names into `StackHash`, so unsymbolized stacks of equal depth can share a hash. `StackId` also includes addresses, line numbers, and mapping files.

### Patch Changes

- 5a5d4dc: `collect.signals.profiles` in `noemata.json` states whether the project collects CPU profiles. The default is `false`. With `true`, the managed collector receives OTLP profiles and writes them to `otel_profiles`; it must be version 0.156.0 or later. For an external collector, set it to `true` when that collector runs a profiles pipeline.

  When `collect.schema` is `{ "collector": {} }` and the setting is not `true`, the `@opentelemetry` profiles view returns no rows and publication declares no stored columns on `otel_profiles`, so a database without the table causes no errors. The Profile tab then explains how to enable profiles.

- 25e6497: A chart coloured by a 64-bit integer column, such as a ClickHouse `UInt64` sum, maps the values through a linear or binned colour scale instead of failing, and its tooltip formats them with the colour format.
- 1d5efa1: `noemata demo start` runs the eBPF profiler on the local k3d cluster, so CPU profiles of the cluster's processes reach `otel_profiles` as they do in the hosted demo. The local overlay mounts tracefs on the k3d node and enables PID namespace translation; clusters created by earlier releases need no change.
- cbb7d01: The demo service pages for ad, checkout, currency, fraud-detection, payment, product-catalog, recommendation, and shipping now include the Profile tab.
- 524b4e3: Add a profiling setup guide (`connect-data/collect-profiles.md`) covering OpenTelemetry eBPF profiling, collector configuration, Kubernetes DaemonSet and standalone Linux host setups, verification, and troubleshooting.
- 6faa665: The navigation sidebar has its own button to expand and collapse it: at the
  end of the logo row while expanded, and below the logo while collapsed. The
  logo and the "Noemata" wordmark link to the home page, and the logo shows a
  home icon on hover. The sidebar no longer has a separate Home row.
- cbb7d01: The `@opentelemetry` service, host, and pod pages now include a Profile tab with profiled CPU over time, an on-CPU flame graph, and the ten functions with the most self time. Unsymbolized frames appear in red; frames below 0.1% of total CPU time are omitted. A frame's action button opens a drawer listing the services, pods, and hosts with CPU time in that frame. Each row links to its entity page and shows estimated on-demand CPU cost per year from the pack's cloud pricing table, matched by `host.type`, `cloud.provider`, and `cloud.region`. The drawer shows total cost, self cost, and the share of frame CPU time without a matching price. On host and pod pages, a frame links to a service when all stacks through the frame come from that service. When no profile rows match the page's time range and filters, the tab explains the collector's profiles-pipeline requirement. Browser service pages and Kubernetes namespace, cluster, node, and workload pages do not include the tab.
- b16b1e7: - The `@opentelemetry` process (PID) page has Overview and Profile tabs. Profile shows the process's profiled CPU, flame graph, and top functions, matched by host and PID. The profiles view names the profiler's executable name `ProcessExecutableName`, because hostmetrics reports a different process name for many processes.
  - The frame drawer is one list of values: CPU time, self time, cost, and the service, pod, host, and process that its stacks run in. A row with one entity links to the entity's page, and a process links to its PID page under its hostmetrics name. A row with several entities shows their count, which opens a drawer with a table of them. The drawer no longer shows a description under its title.
  - Selecting a row of **Top functions by self time** opens a drawer with the function's CPU time, self time, share of on-CPU time, and estimated CPU cost per year. Its source, caller, callee, service, pod, host, and process rows follow the frame drawer's rows.
  - The Profile tab's flame graph, frame drawer, and function drawer show each run of consecutive frames that have no function name and the same binary as one `<binary> (unresolved)` frame. The profiles view adds `MergedFrameLabels`, `MergedFrameFiles`, and `MergedFrameBinaries` for these stacks.
  - In `@block/flamegraph`, a plain click on a frame opens its menu. **Click to zoom** is off by default. Dragging outside the frames pans a zoomed view and scrolls the rows. The pointer shows a hand where dragging can move the view.
  - Menu items use the pointer cursor.
- 23ff376: The theme switcher in the navigation sidebar and on the login page cycles
  through Automatic, Light, and Dark. Automatic follows the operating system's
  setting and shows a half sun, half moon icon. The tooltip names the current theme.
- Updated dependencies [990adb9]
- Updated dependencies [4f42479]
- Updated dependencies [c8e9fa7]
- Updated dependencies [f1edc1b]
- Updated dependencies [ea086c2]
- Updated dependencies [5a5d4dc]
- Updated dependencies [b5878f8]
- Updated dependencies [1d5efa1]
- Updated dependencies [cbb7d01]
- Updated dependencies [25e6497]
- Updated dependencies [cbb7d01]
- Updated dependencies [a954928]
- Updated dependencies [b16b1e7]
  - @noemata/integrations@0.4.0
  - @noemata/demo@0.4.0
  - @noemata/noemata-app@0.0.6
  - @noemata/integration-sdk@0.4.0
  - @noemata/clickhouse@1.0.6
  - @noemata/deployment@1.0.6
  - @noemata/noemata-api@1.0.6

## 0.3.2

### Patch Changes

- 07d3c5a: Claude Code and Codex packs: correct costs, token counts, and broken panels.

  - The Codex price table includes `gpt-6.3-astra` and the healthcare variants of `gpt-6-luna` and `gpt-6.1-terra`. Costs previously excluded responses from these models.
  - The Codex table of most expensive threads shows how many responses have no price. The new `unpriced_model` workflow records a recommendation for each model without a price.
  - The Claude Code Agents page ranks sub-agents by cost, and its token counts include cache reads and writes.
  - The Claude Code tool page draws its Calls over time chart, and Commits and PRs draws its commit bars. Top tools shows full tool names.
  - Codex chart legends show readable names.

- 37ee0de: Links on a panel with a background and border show their underline on hover or active; links elsewhere and in Markdown text keep the resting underline. `@block/kv` labels and values stay on one line. When text does not fit, it ends in an ellipsis and its full content appears in a tooltip on hover. Block values in a `row`-direction `@block/kv` are centered on their labels.
- 37ee0de: Dropdowns such as `@block/field_filter`, `@block/option`, the time range picker,
  and the time range compare menu share one look: a pointer cursor over the whole
  field, a border that darkens on hover and while open, an outlined list, and the
  same chevron.
- 37ee0de: The Trace tab of a Claude Code session page sizes its card to the whole span
  waterfall, so the page scrolls once instead of the card scrolling inside it.
- 37ee0de: A `@block/waterfall` in an auto-height panel renders only rows near the visible
  part of the page, rather than rendering every row.
- Updated dependencies [07d3c5a]
- Updated dependencies [37ee0de]
- Updated dependencies [37ee0de]
  - @noemata/integrations@0.3.1
  - @noemata/demo@0.3.2
  - @noemata/noemata-app@0.0.5
  - @noemata/integration-sdk@0.3.2
  - @noemata/clickhouse@1.0.5
  - @noemata/deployment@1.0.5
  - @noemata/noemata-api@1.0.5

## 0.3.1

### Patch Changes

- e1fbca8: The documentation home page describes Noemata and links to user guides without comparing products.
- e1fbca8: Markdown, agent messages, and the agent message box use Inter. Headings, code, blocks rendered inside Markdown, and the rest of the interface stay in Google Sans Code.
- e1fbca8: Fix the web app loading screen in Safari by compiling `using` declarations for supported browsers and defining `Symbol.dispose` and `Symbol.asyncDispose` when the browser lacks them.
  - @noemata/integration-sdk@0.3.1
  - @noemata/demo@0.3.1
  - @noemata/integrations@0.3.0
  - @noemata/noemata-app@0.0.4
  - @noemata/clickhouse@1.0.4
  - @noemata/deployment@1.0.4
  - @noemata/noemata-api@1.0.4

## 0.3.0

### Minor Changes

- c546800: Create forms under **Manage** validate fields and show command results as they arrive.

  - Secret fields select a created secret after its command succeeds. A failed command shows its error in the field, which users can submit again.
  - Text fields accept a `pattern`, including patterns derived from template parameters. A value that does not match shows an error beside the field and blocks form advancement. The GitHub connector template documents the accepted characters for `owner` and `repo`.
  - A form submit step can validate its values with `check`. The button stays disabled while the check is pending or failed. If a failed check or submit identifies a field, the form returns to that field's step and shows the error there. Other failures appear in the submit step, with an **Edit** button for each field step. Returning to the submit step runs `check` again. Create forms dry-run the command during **Review**, so invalid parameters and existing entry names block **Create**.
  - A submit step can run an expression. The button stays busy until the run settles, and the fields and step navigation stay disabled until then. After success, the form renders the optional `success` block with the output available as `run`, and keeps the button disabled. Without a `success` block, the form becomes available again. Create forms open the entry kind's list page after **Create** and show a notification naming the created entry and file.
  - `@block/redirect` navigates to a link target when it renders and can show a `success` or `error` notification. The redirect replaces the current history entry.

  The `pattern`, `check`, and `success` fields and `@block/redirect` raise `schema_version` to 18.

- 207de2e: The `@clickhouse` pack enables the `metric_log_current` inline view, which reads `system.metric_log`, and disables `metric_log`, which reads `merge('system', '^metric_log(_[0-9]+)?$')`. ClickHouse retains renamed `metric_log` tables, and `merge` reads the full `metrics` map from each table. On the demo, an observed 4-hour `server_metrics` panel used 48 ms of CPU through `metric_log_current` and 520 ms through `metric_log` across eight versions.

  The default excludes rows written before the last ClickHouse schema upgrade from server metrics views. To include those rows, enable `metric_log` and disable `metric_log_current`. The upgrade migration preserves overrides that set `enabled` on any of the three `metric_log` entries. See "Metric log default migration" in the upgrade guide.

### Patch Changes

- Updated dependencies [c546800]
- Updated dependencies [207de2e]
  - @noemata/integrations@0.3.0
  - @noemata/noemata-app@0.0.3
  - @noemata/integration-sdk@0.3.0
  - @noemata/demo@0.3.0
  - @noemata/clickhouse@1.0.3
  - @noemata/deployment@1.0.3
  - @noemata/noemata-api@1.0.3

## 0.2.1

### Patch Changes

- 41010c3: Managed collectors default to `otelcol-contrib` 0.166.0 when `collect.collector.binary.version` is unset. The minimum supported version remains 0.153.0. Collectors 0.165.0 and later create table columns with `ZSTD(3)`. When publication adopts a table created by one of these collectors, it reports a notice for each column whose codec differs from the declared `ZSTD(1)`.
- e130a25: An integration install no longer writes `.pack.json` back into a pack directory under `@frames/` that you deleted. It removes the pack's recorded manifest under `.data/packs/` instead. Before this change, a deleted pack, such as `@frames/@my_machine` after its integration was removed, came back as a lone `.pack.json`, and `noemata upgrade` and `noemata publish` then reported every file of the pack as missing.
- 96d6271: A grouping-sets query with the `{ "grouping": {} }` set label can read a matching rollup when a set key names an output alias. For example, `GROUPING(Outcome)` reads the expression `if(IsError, 'Error', 'Ok')` when the select list defines `Outcome` with that expression.
- 1f58346: Links between frames carry the source page's current time range, including a range seeded by `settings.default_timerange`. The agent view's `timerange` context includes the page's default range.
- 169cc41: With TLS and `hostname: localhost`, the server accepts connections on every resolved loopback address. On Linux hosts without a global IPv6 address, `curl` and Node may omit `::1` when resolving `localhost`. The server previously listened only on `::1`, which caused connections to `https://localhost:3210` to be refused.

  When a managed ClickHouse install fails on Linux and the system CA store is missing, the CLI reports that the `ca-certificates` package is required. The quickstart lists the package as a prerequisite.

- fe94d6e: Queries over `@clickhouse` `server_metrics` now select only the metric columns they use when `metric_log` is read through `merge(…)` or `clusterAllReplicas(…)`. Previously, the compiler left the wide selector unpruned, and ClickHouse analyzed about 2,000 metric columns. On the demo, a 4-hour `server_metrics` panel used 520 ms of CPU after the change, down from 710 ms.
- 169cc41: `noemata upgrade` can proceed while detectors are building their baseline. The plan lists their workflow refs. Applying the upgrade discards their saved initialization progress, so each detector builds its baseline again on the new build. Previously, upgrades could remain blocked for about an hour after startup, or indefinitely if the stack stopped during that period.

  `noemata init` records the current build's migrations in the deployment's first revision. The first upgrade then skips those migrations.

- a585b51: Configure Keeper coordination by default for external ClickHouse deployments with `fs.remote`. Initialize empty remote deployments with the installed packs and their managed telemetry tables so the collector can start without a separate `noemata publish`.

  Preserve stored remote revisions, including generation 0, when the deployment head is missing. Initialization reports the revision to recover instead of replacing its files from the current checkout.

  Offer only supported coding agents in the demo's telemetry prompt. Defer the demo's ClickHouse version check until the database is reachable, and include individual connection failures in warnings about version detection.

- Updated dependencies [169cc41]
- Updated dependencies [0a9982b]
- Updated dependencies [41010c3]
- Updated dependencies [169cc41]
- Updated dependencies [2027777]
  - @noemata/integrations@0.2.1
  - @noemata/noemata-app@0.0.2
  - @noemata/integration-sdk@0.2.1
  - @noemata/demo@0.2.1
  - @noemata/clickhouse@1.0.2
  - @noemata/deployment@1.0.2
  - @noemata/noemata-api@1.0.2

## 0.2.0

### Minor Changes

- 70988b0: `noemata@0.2.0` is the first release on the `latest` dist-tag: `npm install -g noemata` installs it. Earlier builds were published under `canary` only.

  - **Frames.** Dashboards and semantic-layer definitions are JSON files in a versioned workspace. A frame holds views over ClickHouse tables and a page of blocks. `noemata validate` checks them against live data, and `noemata publish` creates a deployment revision.
  - **Stack.** `noemata init` and `noemata compose up` set up and run ClickHouse, an OpenTelemetry collector, and the server, or connect to an existing ClickHouse or ClickHouse Cloud service.
  - **Packs.** The CLI ships frame packs for OpenTelemetry services, traces, logs, databases, hosts, and Kubernetes, and for the OpenTelemetry collector, ClickHouse, host metrics, Claude Code, Codex, and Vitest.
  - **Workflows.** Scheduled workflows run detectors and alerts, with state coordinated through ClickHouse.
  - **Accelerators.** Rollups, projections, and stored columns are declared in resource files and installed by publication. Queries need no change to use them. The `noemata` pack's hourly `resource_prune` workflow retires undeclared rollups and accelerators and drops them after seven days. Its instance identity needs the drop grants on those objects and `SELECT` on `system.processes`; disable the workflow with `noemata workflow disable @frames/@noemata/resources/prune.workflows.json#resource_prune` when they are unavailable.
  - **Agents.** The agent panel in the application runs your local Claude Code or Codex, and the `noemata` integration installs skills for both.
  - **Demo.** `noemata demo start` deploys the OpenTelemetry demo shop and Noemata's collectors to a local k3d cluster.
  - **Upgrades.** `noemata upgrade` migrates workspace files and deployment state from one release to the next. Patch releases need no upgrade. Below `1.0.0`, a minor release can contain breaking changes. `noemata@canary` builds have no migrations between each other.

### Patch Changes

- 1deb9a4: For `fs.remote` projects, `init` records the served version as the base of each file already held at that version. This prevents the first `noemata publish` from reporting `.settings.json` as "Differ on first run" after a setting such as `collect.schema` changes. Base recording writes no files. With `fs.remote.disk: true`, `init` materializes generation 0 for a new deployment and the served revision for an attachment.
- 5dc055b: Lost lease and claim races on the ClickHouse Keeper coordination table leave the statement span status unset and emit no ERROR log in the `@noemata/clickhouse` scope. The span and `db.client.*` metrics retain `error.type`. Other Keeper failures, such as expired sessions, remain errors.
- 861c564: Document workflow continuation behavior when a runner stops. Another instance can admit a committed continuation under the same occurrence and run ID. A slice that fails or is killed after admission is not retried; the next scheduled occurrence resumes saved progress under a new run ID.
- 21ac53a: Height-filling blocks inside `@block/lazy` now fill their grid cells. Plots on
  `+/explore/metrics` stay within their tiles, with both axes visible.
- 4e83626: On `+/explore/metrics`, the y axis of a `counter`, `rate`, or `observations`
  measure includes zero. Other measure kinds fit the axis to the data.
- 1f3f6c0: When a `@block/plot` has no authored y domain and its continuous numeric y
  domain spans only floating-point noise, the plot draws one tick, as it does
  for a constant series. This avoids long tick labels such as
  `17.442999999999998` and `17.443000000000001`.
- 21d2dcf: The `zero` option on a `@block/plot` `x` or `y` scale accepts an expression,
  such as an `@expr/case` lookup on a measure's kind.
- c7ca291: Fix a browser tab freeze that occurred when an expression suspended on its first input while its module loaded. The expression retries the input when the suspension's promise settles or its `retry$` emits. If the retry throws the same signal, the expression fails with `SuspensionStalledError` instead of retrying indefinitely. The freeze affected pages such as the Thread cost outlier instance page in `@codex`.
- Updated dependencies [85021da]
- Updated dependencies [70988b0]
- Updated dependencies [70988b0]
- Updated dependencies [70988b0]
- Updated dependencies [cdc7cb8]
  - @noemata/integrations@0.2.0
  - @noemata/demo@0.2.0
  - @noemata/integration-sdk@0.2.0
  - @noemata/noemata-app@0.0.1
  - @noemata/clickhouse@1.0.1
  - @noemata/deployment@1.0.1
  - @noemata/noemata-api@1.0.1
