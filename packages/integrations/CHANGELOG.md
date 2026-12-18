# @noemata/integrations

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

- cbb7d01: The `@opentelemetry` service, host, and pod pages now include a Profile tab with profiled CPU over time, an on-CPU flame graph, and the ten functions with the most self time. Unsymbolized frames appear in red; frames below 0.1% of total CPU time are omitted. A frame's action button opens a drawer listing the services, pods, and hosts with CPU time in that frame. Each row links to its entity page and shows estimated on-demand CPU cost per year from the pack's cloud pricing table, matched by `host.type`, `cloud.provider`, and `cloud.region`. The drawer shows total cost, self cost, and the share of frame CPU time without a matching price. On host and pod pages, a frame links to a service when all stacks through the frame come from that service. When no profile rows match the page's time range and filters, the tab explains the collector's profiles-pipeline requirement. Browser service pages and Kubernetes namespace, cluster, node, and workload pages do not include the tab.
- b16b1e7: - The `@opentelemetry` process (PID) page has Overview and Profile tabs. Profile shows the process's profiled CPU, flame graph, and top functions, matched by host and PID. The profiles view names the profiler's executable name `ProcessExecutableName`, because hostmetrics reports a different process name for many processes.
  - The frame drawer is one list of values: CPU time, self time, cost, and the service, pod, host, and process that its stacks run in. A row with one entity links to the entity's page, and a process links to its PID page under its hostmetrics name. A row with several entities shows their count, which opens a drawer with a table of them. The drawer no longer shows a description under its title.
  - Selecting a row of **Top functions by self time** opens a drawer with the function's CPU time, self time, share of on-CPU time, and estimated CPU cost per year. Its source, caller, callee, service, pod, host, and process rows follow the frame drawer's rows.
  - The Profile tab's flame graph, frame drawer, and function drawer show each run of consecutive frames that have no function name and the same binary as one `<binary> (unresolved)` frame. The profiles view adds `MergedFrameLabels`, `MergedFrameFiles`, and `MergedFrameBinaries` for these stacks.
  - In `@block/flamegraph`, a plain click on a frame opens its menu. **Click to zoom** is off by default. Dragging outside the frames pans a zoomed view and scrolls the rows. The pointer shows a hand where dragging can move the view.
  - Menu items use the pointer cursor.

## 0.3.1

### Patch Changes

- 07d3c5a: Claude Code and Codex packs: correct costs, token counts, and broken panels.

  - The Codex price table includes `gpt-6.3-astra` and the healthcare variants of `gpt-6-luna` and `gpt-6.1-terra`. Costs previously excluded responses from these models.
  - The Codex table of most expensive threads shows how many responses have no price. The new `unpriced_model` workflow records a recommendation for each model without a price.
  - The Claude Code Agents page ranks sub-agents by cost, and its token counts include cache reads and writes.
  - The Claude Code tool page draws its Calls over time chart, and Commits and PRs draws its commit bars. Top tools shows full tool names.
  - Codex chart legends show readable names.

- 37ee0de: The Trace tab of a Claude Code session page sizes its card to the whole span
  waterfall, so the page scrolls once instead of the card scrolling inside it.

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

## 0.2.1

### Patch Changes

- 169cc41: The failure-cluster drawer on the `@opentelemetry` service and operation pages failed to open for services with failed requests. Its contrast query used `{Outcome}` and `{FailurePattern}`, but the parent tables provide `ResponseStatus` and `StatusMessagePattern`. The query now uses those column names, and the **Failures** tile reads the cluster's `RequestCount`.
- 0a9982b: The Manage page shows the workflow icon on the Workflows panel and the round key icon on the Secrets panel, the same icons the Workflows and Secrets pages use.
- 41010c3: The `@opentelemetry` traces view reads both the earlier RPC attributes and those introduced in SemConv 1.40 and later. `RpcSystem` uses `rpc.system.name` before `rpc.system`. For gRPC, Connect, and Dubbo spans, `RpcService` uses `rpc.service` when present; otherwise, it uses the part of `rpc.method` before its last `/`. `RpcMethod` uses the part after that slash. Other RPC systems, including JSON-RPC, keep `rpc.method` whole because their method names may contain `/`. For gRPC spans, `GrpcStatusCode` converts names in `rpc.status_code` or `rpc.response.status_code` to numbers. `IsError`, `ResponseStatus`, and `ResponseStatusClass` use the decoded status. `PeerService` and the span table columns for method, target, and protocol status use the same RPC keys. Traces acceleration resources add disabled columns for `rpc.system.name`, `rpc.method`, `rpc.response.status_code`, and `rpc.status_code`.
- 169cc41: The workflow page `+/detections/workflows/{WorkflowName}` lists instances of the selected workflow under its owning frame. **Instances** and **Firing at range end** previously included firing instances from every workflow in the deployment. The instance page shows firing state, threshold values, and burn rates for the selected instance.

  `@core/views/workflows` adds `frame_workflow_readings`, which applies route scope to workflow gauge readings. `workflow_readings` reads the same gauges without route scope.

- 2027777: The `@opentelemetry` service Overview reads the `entry_requests` rollup when it is enabled. Its percentiles, outcomes, versions and top-operations panels share one grouping-sets statement. The statement now reads the rollup because `OperationLabel` is a row expression and the rollup stores the aggregate states used by `Transport`.

  In a four-hour demo query for `frontend`, the raw-span query used 1,087 ms of CPU. A hand-written query over the installed 1m rollup used 103 ms of CPU and decompressed 6.5 MB. The new targets are not installed on the demo, so the rollup measurement estimates their performance. A deployment with `entry_requests` enabled installs and backfills the new targets on its next publication.

## 0.2.0

### Minor Changes

- 85021da: **Breaking:** `@clickhouse/tabs/queries.templates.json#/block/breakdown_section` now requires a surrounding `@block/context` that declares the `breakdown` state. The `@clickhouse/tabs/server.templates.json#/block/keeper_sessions` template was removed; use the Keeper tile in `#/block/kpis`.

  The `@clickhouse` page header has a **Host** filter for view tables with a `Host` scalar. The overview's **Disk free** tile shows the lowest per-host free-space ratio and names the host. The Queries and Storage sections show their charts and tables in top-level panels, with the breakdown and table-scope controls in the filter row. The Server section shows Keeper sessions in the top row. Disk free space appears in the overview and Storage sections.

- 70988b0: `@noemata/integrations@0.2.0` contains the integrations shipped inside the `noemata` CLI: `noemata`, `opentelemetry`, `otel_collector`, `clickhouse`, `hostmetrics`, `claude_code`, `codex`, and `vitest`. Install the package in a project to pin the bundled integrations to this version. It is compatible with `noemata` `0.2.x`.
- cdc7cb8: **Breaking:** The `@clickhouse` frame no longer imports `detection_changes`. Queries on `@clickhouse` that use that table must read `detections` with `IsChange`, or import `detection_changes` in an overlay. The `card_users`, `rail`, and `changes` blocks are removed from `@noemata/overview.templates.json`; pages that use those blocks must remove them.

  Every integration landing page shows the **Alerts and changes** rail. `@core/detections.templates.json#/block/frame_rail` renders rows from `#/expr/rail_events`. A badge beside the title counts alerts that fired during the selected range and alerts still firing.

  - Claude Code, Codex, Vitest, and the OTel Collector show the rail on a single row.
  - `@noemata` shows the rail in place of its Incidents rail and its What changed feed. The users card is removed, and the API success budget moves to the dependency card.
  - `@clickhouse` shows the rail and its Recommendations list. The Firing now and What changed lists are removed.
  - `@noemata/instances/{InstanceId}` links the host to its `@opentelemetry/hosts` page when `system.cpu.logical.count` is present in the selected range. The pod links to its Kubernetes page when `k8s.pod.name` is present.
  - On `@noemata/instances`, selecting a build or server row opens a drawer listing its processes. Each process links to its instance page.
