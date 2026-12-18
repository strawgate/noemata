---
name: noemata-overview
description: High-level orientation to Noemata — an agent-native Observability platform where dashboards are files: a frame holding a data view, and a page of blocks beside it. Use when working in a directory with a noemata.json or @frames/, when building or editing a frame/dashboard, or when the user mentions Noemata, frames, or the `noemata` CLI. Read @frames/@noemata/docs/index.md before authoring a frame.
---

# Noemata

Noemata is an agent-native Observability platform with a **semantic layer** over
an analytical database (ClickHouse today). Integration views describe entities
such as services, hosts, and endpoints. Almost every artifact is a file;
dashboards are authored, reviewed, and versioned like code.

## Frames, blocks, and expressions

A dashboard is a route authored as two files at the same id:

- a **frame** (`*.frame.json`) — the **view**: which tables it reads and what
  the data means; and
- a **page** (`*.page.json`) — a tree of **blocks** (`@block/*`) that visualize
  it, fed by **expressions** (`@expr/*`). A frame with no page beside it
  renders nothing; it exists to be imported or borrowed.

A page requires a `title` — what search and the navigation list the route under.
A frame carries none: it is a view, named by its path.

A minimal frame builds its view on an installed base and lists the tables it
takes:

```json
{
  "view": {
    "imports": {
      "@opentelemetry/views/combined": { "tables": ["traces"] }
    },
    "tables": {}
  }
}
```

And the page beside it renders a block against that view:

```json
{
  "title": "Services",
  "page": {
    "@block/stat": {
      "title": "Active services",
      "value": {
        "@expr/query": {
          "from": "traces",
          "select": [
            { "as": { "ServiceCount": "uniqExactIfOrNull(ServiceName, ServiceName != '')" } }
          ]
        }
      }
    }
  }
}
```

Block families: layout (`@block/stack`, `@block/grid`), visualization
(`@block/plot`, `@block/table`, `@block/stat`), input (`@block/timerange`,
`@block/field_filter`, `@block/facet`). Expressions range from queries
(`@expr/query`, `@expr/timeseries_query`) to shared state (`@expr/state`).

- **Every visualization block is a self-contained panel** — it renders inside
  a card and carries the panel props directly (`title`, `description`,
  `chrome`, …). Don't wrap it in `@block/panel`; `"chrome": false` drops the
  card surface. Reserve `@block/panel` for carding non-visualization content.
- **A page's optional `icon`** appears beside its title in frame search and
  the navigation tree. It is a Lucide name such as `siren`, `{ "file":
"icon.svg" }`, or `{ "file": { "light": "light.svg", "dark": "dark.svg" } }`.
  A file path starting with `@` is a workspace path; any other path resolves
  against the page file's folder. Draw an icon file in a 24-unit box with a
  2-unit margin, as Lucide does, and give each color mode its own file when
  the icon has one color.
- **A page splits into sections with `routes`.** `routes.children` maps a
  section key to a `{ "title", "block" }` and `routes.default` names the one the
  page's own URL shows. Each section gets its own URL under the page URL (for
  example, `checkout/traces`) and renders against the page's view. A header,
  tab strip, or filter above the outlet remains visible across sections. A
  section is a block inside its page's file and declares no `routes` of its own.
  `{ "@block/tabs": { "children": ["overview", "traces"] } }` is the whole page
  for a tabbed hub: it titles and links each key from `routes.children` and
  renders the `@block/outlet` beneath itself. Put an `@block/outlet` in the page
  directly when the sections need to sit somewhere else.
- Alongside `view`, a frame may declare `scope` and `settings`. `scope.params`
  lists route params by `{Segment}` name, such as `["ServiceName"]`. Use a
  `{ "Name": "column" }` entry when the param name differs from the column.
  A physical table returns no rows on the route when it lacks the param column
  and a scalar with that name. Set `disable_auto_scope` when the table should
  keep its rows on the route.
  `scope.where` filters the route and every route beneath it. The
  `settings.default_timerange` (`{ "from": "now-4h" }`) sets the window the
  route opens at. The nearest setting in the route chain wins. A link with
  `from` and `to` values overrides the default. This setting is not a
  `@block/page` prop. Declare it at the pack root and repeat it only when a
  route needs a different default. Its optional `comparison`
  (`{ "value": -1, "unit": "days" }`) is the offset that
  `{ "shift": "previous_period" }` moves a query's window by; without it the
  comparison is off. `@block/query_bar` `{ "comparison": true }` shows the
  dropdown that changes it.
- **A `+` directory defines inherited routes.** `@frames/+/detections/` serves
  `<host>/+/detections`; a deeper layer can override files for its subtree. The
  route resolves as if its files were at that path: the host's scope and
  settings apply and a page borrows the nearest frame's view. A frame over a
  different view sets `"scope": { "inherit": false }` and adds its own `where`,
  which can read host params and `_host_frame_id` (the host frame ID,
  or `''` at the root). On other routes, `_host_frame_id` is the frame's own
  frame ID. See `reference/frame-schema.md#inherited-routes`.
- `"scope": { "inherit": false }` drops the scope of the frames above for this
  frame and its descendants; their param values stay bound as placeholders.

## Build on the installed frames

Don't assemble a dashboard from raw tables — build on the semantic layer that
integrations install under `@frames/@<integration>/`. Three packs are
required and present in every workspace:

- **`@frames/@noemata/`** — the authoring docs (below), Noemata's
  self-monitoring dashboards (`@noemata/index`), and its views: the base views
  `@noemata/views/spans`, `logs`, `metrics_gauge`, `metrics_sum`,
  `metrics_histogram`; `detections` and `storage`; and the component views
  `db_statements`, `file_store`, `scheduler`, `workers` and `clickhouse_cost`
  (every ClickHouse statement, file-store call, scheduler pass, worker task and
  `system.query_log` row by the component it ran for).
  The pack's `README.md` is the data reference for all of them.
- **`@frames/@opentelemetry/`** — page-less base views under `views/`
  (`@opentelemetry/views/traces`, `logs`, `metrics_*`, `profiles`, `storage`,
  `combined`, and the domain views `runtime_*` and `hosts`) that views can
  reference through `imports`. The pack also includes complete entity
  dashboards that demonstrate how to use these views. Measures live on the
  domain views:
  `@opentelemetry/views/hosts` carries the host and per-process readings
  (`CpuBusyShare`, `MemUsedShare`, `NetRxRate`, `ProcCpuCores`, …) that
  `@opentelemetry/hosts` renders.
  `@opentelemetry/views/profiles` carries `CpuTimeSeconds`, `CpuCores`, and
  the `FrameLabels` of each `StackId`; the Profile tab of service, host, pod,
  and process (PID) pages folds them into a flame graph
  (`@frames/@opentelemetry/tabs/profile.templates.json`).
- **`@frames/@clickhouse/`** — views over the project ClickHouse's `system.*`
  tables (`@clickhouse/views/queries`, `metrics`, `parts`, `catalog`,
  `errors`) and the server dashboards built on them (`@clickhouse/index`). The
  pack's `README.md` is the data reference.

The CLI installs Noemata's core pack in every workspace. The pack provides
views and templates under `@frames/@core/` and inherited routes under
`@frames/+/`: `+/detections` shows a route's detections. `+/manage` lists
workflows, resources, and connectors hosted by the route and its descendants,
and lets users enable or disable those entries. It also lists secret
declarations. `+/explore` links to the route's metrics page.
`+/explore/metrics` charts every readable measure of the route's view, with
breakdown and comparison modes; see
`@frames/+/explore/metrics/README.md`.
`@core/views/workflows` contains workflow runs and spans, ClickHouse query
costs, detection records, and detection gauges. See
`@frames/+/detections/workflows/README.md` for its data reference. The
integration install manages pack files and tracks user-added routes.

## Read the docs before authoring

The authoring guides ship into the workspace at **`@frames/@noemata/docs/`**
(paths below are relative to that directory). Read `index.md` first, then the
page you need. Don't author from memory — the schema is specific, and the
installed frames plus the reference are the source of truth.

<!-- BEGIN GENERATED: docs-hierarchy -->

- `index.md` — **Agent-native Observability** — Get started with Observability using Noemata.
  - `getting-started/index.md` — **Getting started** — Install the CLI, run `noemata compose up`, and open your first live page.
    - `getting-started/demo.md` — **Run the demo** — Run the OpenTelemetry demo shop in a local Kubernetes cluster and explore its telemetry in Noemata.
    - `getting-started/quickstart.md` — **Quickstart** — From an empty directory to a rendered frame, entirely from the CLI.
  - `frames/index.md` — **Frames** — A frame holds a view (the data model, entities, and measures); pages and workflows build on it.
    - `frames/measures.md` — **Measures** — Declare what a metric reading is — a counter, a level, a rate — and let the compiler derive SQL that is exact at every time grain.
    - `frames/views.md` — **Views** — A view defines named tables, columns, and metrics that blocks can query.
  - `pages/index.md` — **Pages** — A page is a tree of blocks and reactive expressions that turns a frame view into an interactive UI.
    - `pages/blocks/index.md` — **Blocks** — Blocks are the `@block/*` components a page is built from — they arrange other blocks, draw charts, take input, or branch on a condition.
      - `pages/blocks/composition-and-reuse.md` — **Composition & reuse** — Blocks for embedding frames, reusing templates, and providing context to child blocks.
      - `pages/blocks/content-and-media.md` — **Content & media** — Blocks for text and static content — Markdown, code, icons, badges, banners, tooltips, links.
      - `pages/blocks/control-flow.md` — **Control flow** — Blocks that shape the tree itself — repeat per row, branch on a value, defer until scrolled to, or redirect.
      - `pages/blocks/inputs-and-controls.md` — **Inputs & controls** — Blocks that let the reader steer — time ranges, search, filters, switches, buttons.
      - `pages/blocks/layout-and-containers.md` — **Layout & containers** — Blocks that arrange and group other blocks — stacks, grids, panels, tabs, drawers.
      - `pages/blocks/visualization.md` — **Visualization** — Blocks that draw your data — plots, stats, tables, arcs, treemaps, graphs, flame graphs.
    - `pages/designing-pages.md` — **Designing pages** — How to decide what goes on a page and how to draw it: serve the use case, show change over levels, let marks follow the reading task, and keep every panel honest.
    - `pages/expressions/index.md` — **Expressions** — Expressions are the `@expr/*` values that feed blocks — query results, shared state, per-row computations — that re-render their consumers as the underlying data changes.
      - `pages/expressions/combinators-and-templates.md` — **Combinators & templates** — Expressions that assemble values from other values.
      - `pages/expressions/composition.md` — **Composition** — Expressions that instantiate reusable named expressions.
      - `pages/expressions/queries.md` — **Queries** — Expressions that pull from your data, scoped to the surrounding context.
      - `pages/expressions/state-and-context.md` — **State & context** — Expressions for values shared across the page that blocks read and write.
      - `pages/expressions/transforms.md` — **Transforms** — Expressions that reshape a table or a column.
    - `pages/notebooks.md` — **Notebooks** — Embed live blocks inside a Markdown document so prose and visualizations sit side by side, rendered against the nearest frame.
    - `pages/templates.md` — **Templates & context** — Templates package reusable blocks, expressions, and workflow executions. Context blocks seed time windows, state bindings, and borrowed views.
  - `workflows/index.md` — **Alerts & workflows** — Workflows run detections, SLO burn-rate evaluations, and step pipelines on a schedule, emitting alerts, change events, recommendations, and reports.
    - `workflows/authoring.md` — **Authoring workflows** — Reuse parameterized workflow templates, configure connectors and secrets, attach follow-up branches, and author HTTP and SQL assertion steps.
    - `workflows/manage-credentials.md` — **Manage workflow credentials** — Import, rotate, inspect, and delete credentials without putting values in workspace files.
    - `workflows/operations.md` — **Operating workflows** — Scheduler reads, current workflow state, best-effort run history, and deployment requirements.
    - `workflows/schedules-and-windows.md` — **Schedules & windows** — Cadences and calendar schedules, how each run gets its evaluation window, the delay for late telemetry, the per-workflow phase, and catch-up after downtime.
    - `workflows/test-connectors.md` — **Set up and test connectors** — Declare Slack and GitHub connectors in a connectors file, test them, and call them from workflows.
  - `integrations/index.md` — **Integrations** — Integrations connect the software you run to Noemata — configuring collection and installing semantic layers, pages, and workflows.
    - `integrations/claude_code.md` — **Claude Code** — What Claude Code sends Noemata, what redact_content actually strips, and what you still have to do yourself.
    - `integrations/codex.md` — **Codex** — What Codex sends Noemata, how collection changes Codex configuration, and which data the dashboards use.
    - `integrations/noemata.md` — **Noemata** — The always-installed pack carrying these docs and a self-monitoring dashboard over Noemata itself.
    - `integrations/opentelemetry.md` — **OpenTelemetry** — The semantic layer every OTel-based dashboard builds on, plus the dashboards built on it — one pack, always installed.
    - `integrations/otel_collector.md` — **OTel Collector** — A health dashboard and detections for OpenTelemetry collectors that send their own metrics and logs to Noemata — throughput, refused and failed items, queue saturation, restarts, and versions.
    - `integrations/vitest.md` — **Vitest** — Export Vitest test runs to Noemata with the @noemata/vitest-instrumentation reporter, and what the @vitest pages show.
  - `accelerators/index.md` — **Accelerators** — Understand query cost and speed up pages and workflows with stored columns, projections, and rollups.
    - `accelerators/database-resources.md` — **Database resources** — Declare extracted columns, skip indexes, projections, rollups and inline views for the tables your frames read, and the physical tables themselves, in *.resources.json files.
  - `agents/index.md` — **Using agents** — Install editor skills into your coding agents and use offline and online verification loops to build frames, pages, workflows, and notebooks.
    - `agents/verification-and-debugging.md` — **Verification & debugging** — The debug panel, noemata validate, noemata test, noemata run, and noemata screenshot — checking that a frame or workflow does what you meant.
  - `workspace/index.md` — **Workspace** — How Noemata represents, versions, and stores project content as files, and how changes move between a checkout and the deployment.
    - `workspace/ownership-and-git.md` — **Ownership, overlays & version control** — What Noemata writes to your project directory, what git tracks, who owns installed packs, and how to customize them with overlays and local files.
    - `workspace/projects.md` — **Projects** — One project per directory, or several tracked together in noemata.projects.json.
    - `workspace/publishing-and-fetching.md` — **Publishing & fetching** — Publish the working directory as a revision of the deployment, and bring the published revision back to disk.
    - `workspace/resolving-conflicts.md` — **Resolving conflicts** — When disk and the published revision conflict, the kinds of conflict, and how to resolve each path.
    - `workspace/storage-modes.md` — **Storage modes** — fs.local and fs.remote: where a deployment and its drafts are stored.
    - `workspace/upgrading.md` — **Upgrading workspaces** — Recover from upgrade failures and check the conversions supported by each migration.
  - `connect-data/index.md` — **Connect your data** — Point Noemata at ClickHouse and ingest OpenTelemetry traces, logs, metrics, and profiles.
    - `connect-data/collect-profiles.md` — **Collect profiles** — Set up OpenTelemetry eBPF profiling and configure collectors to write CPU profiles to ClickHouse.
    - `connect-data/connect-a-database.md` — **Connect a database** — Point Noemata at a ClickHouse instance — a managed local binary, an external server, or ClickHouse Cloud.
    - `connect-data/send-telemetry.md` — **Send telemetry** — Ingest OpenTelemetry traces, logs, and metrics through the bundled collector.
  - `reference/index.md` — **Reference** — CLI commands, config fields, and the authored frame schemas.
    - `reference/block-reference.md` — **Block reference** — Where to find every `@block/*` and its props.
    - `reference/cli-commands.md` — **CLI commands** — Every user-facing `noemata` command and its flags, grouped by what it does.
    - `reference/expression-reference.md` — **Expression reference** — Where to find every `@expr/*`, its inputs and its output.
    - `reference/frame-schema.md` — **Frame, view & page schema** — The authored JSON shape of frames, views, and pages — the snake_case fields you write.
    - `reference/project-config.md` — **Project config (noemata.json)** — Fields for the database, UI, telemetry, file store, integrations, and services.
    - `reference/record-conventions.md` — **Record conventions** — Detection event names, attributes, alert transitions, recommendations, and default metrics.

<!-- END GENERATED: docs-hierarchy -->

For ClickHouse specifics — SQL correctness traps, metric readings, slow
queries, profiling — use the **`noemata-clickhouse`** skill.

## The rules that keep a frame rendering

A page is validated against a fixed vocabulary, and a view against the names
you define. When in doubt, check `@frames/@noemata/docs/reference/`.

### Use only registered block and expression types

Every block is an `@block/<name>` and every expression an `@expr/<name>` from
this set or a workflow effect. Other types throw
`RegistryTypeNotRegisteredError` and fail the render:

<!-- BEGIN GENERATED: block-expression-types -->

**Blocks** (61) — @block/accordion, @block/arc, @block/badge, @block/banner, @block/box, @block/button, @block/case, @block/checkbox, @block/code, @block/column, @block/context, @block/crosshair, @block/cycle, @block/drawer, @block/facet, @block/field_filter, @block/filter_bar, @block/filter_context, @block/flamegraph, @block/foreach, @block/form, @block/fragment, @block/frame, @block/from_block_json, @block/graph, @block/grid, @block/icon, @block/kv, @block/layers, @block/lazy, @block/link, @block/md, @block/option, @block/outlet, @block/page, @block/pagination, @block/panel, @block/plot, @block/progress, @block/query_bar, @block/redirect, @block/row, @block/search, @block/session, @block/sidebar, @block/stack, @block/stat, @block/steps, @block/switch, @block/table, @block/tabs, @block/text, @block/timeline, @block/timerange, @block/tooltip, @block/treemap, @block/use, @block/use_lazy, @block/waffle, @block/waterfall, @block/workflows.

**Expressions** (66) — @expr/_derive, @expr/_fn, @expr/autocomplete, @expr/baseline, @expr/case, @expr/cel, @expr/changes, @expr/color, @expr/combine_latest, @expr/command, @expr/concat, @expr/context, @expr/context_state, @expr/data_table, @expr/densify, @expr/derive, @expr/empty_table, @expr/filter, @expr/from_arrays, @expr/from_arrow, @expr/from_columns, @expr/from_connectors, @expr/from_csv, @expr/from_expression_json, @expr/from_json, @expr/from_resources, @expr/from_rows, @expr/from_secrets, @expr/from_settings, @expr/from_templates, @expr/from_view_measures, @expr/from_view_tables, @expr/from_workflows, @expr/get, @expr/get_context, @expr/grouping_set, @expr/handlebars, @expr/json_parse, @expr/literal, @expr/local_state, @expr/map, @expr/merge_map, @expr/nest, @expr/object, @expr/omit, @expr/paired_query, @expr/pick, @expr/pipeline, @expr/query, @expr/range_query, @expr/raw, @expr/resolve, @expr/scalar, @expr/set_context, @expr/set_workflow_state, @expr/spread, @expr/state, @expr/struct/query, @expr/timerange, @expr/timeseries_query, @expr/unbound_query, @expr/unnest, @expr/url_state, @expr/use, @expr/use_lazy, @expr/workflow_state.

<!-- END GENERATED: block-expression-types -->

- `@expr/context` can scope a pipeline operator; an explicit `from` resolves in the caller scope. Detector emission preparation reports failures and permits state advancement; delivery remains best-effort.

### Declare a metric reading as a measure

Declare readings in `with` as `counter`, `level`, `rate`, `distribution`, or
`sli` measures. A `table` accepts delta counters and SLIs; other kinds require
a `timeseries` with `identity` and `timestamp`. Counters require `temporality`;
levels require `combine`. An SLI divides named `good`/`total` counters after
aggregation and declares no objective. See `frames/measures.md`.

### Reference names the view or query already defines

Use a value only once it exists in the view's scalars or the query's `select`
— add it there first, and match its name exactly. An undefined
name throws `Unknown expression identifier`. In `select`/`group_by` a string
is SQL (`m.MetricName` qualifies, yielding a column named `MetricName`);
`{ "identifier": "a.b" }` names one column.

### Match each block's real properties; give aliases fresh names

Copy the shape of the blocks already in the file — a `@block/stat` takes
`title` / `value` / `format`. Authored fields are `snake_case` (`row_height`,
`icon_type`). An output alias that repeats a view scalar's name at the same
level shadows it and throws — give aliases fresh names.

### Expressible props are typed — the type reaches inside the expression

An `@expr/case` branch, a state's `defaults`, an `@expr/literal` payload must
satisfy the prop's type; an expression whose result cannot fit is rejected —
`{ "title": { "@expr/query": … } }` fails because a query yields a table.
Read the value out with `@expr/scalar` first, except where the block already
does (`@block/stat`'s `value` takes the sole cell of a one-row result).

### Compare a number against something

Give a `@block/stat` a `from` and let `value` name a **column** there. When
that column is a pair — what `@expr/paired_query` returns once it declares a
`background` — the stat renders foreground as the number, background as the
delta beneath (no background → plain stat, no error). Caption with `label`,
set `polarity: "negative"` where down is good. A sparkline is `series`
reading its own table — a second paired query differing only in `resolution`;
its `mark` is `line`, `area`, or `bar`.

Several stats in one card: put a `@block/column` with `gap: "lg"` inside a `@block/panel` titled with the card's question. Give
each stat `compact: true` and `height: "auto"`. To align rows across
cards, give each stat one fixed `height`, such as `"16r"`, and put
progress bars after the stats. Don't set `chrome: false`; a
stat inside a card draws no surface. Don't add a `@block/text` caption; use `label`. Elsewhere a caption
that carries numbers gives `@block/text` an array `text` — spans of
`{ "text": …, "weight": "bold", "color": "warning", "format": "percent" }` and
plain strings — instead of building it in SQL or `@expr/handlebars`. Detail:
`pages/blocks/visualization.md`.

Query object forms accept literal dialect-keyed `settings` (e.g. `"settings": { "clickhouse": { "join_use_nulls": 1 } }`) to override connection defaults for one statement. Declare settings at the statement root; composed tagged subqueries cannot carry them. See `pages/expressions/queries.md`.

### Drive a repeated query from state instead of copying it

A `select` clause or item, a `where`, a `group_by` clause or dimension, a
`resolution`, and an `@expr/unbound_query`'s `timerange` bounds can each be an
`@expr/*` value, resolved before the query compiles. A chart whose metric,
filter, or grouping follows a `@block/switch` is **one** query
(`select: [{ "@expr/get": "metric" }, …]`), not a `@block/case` of
near-duplicates. A `where` or `group_by` resolving to `''` removes that clause
from the SQL. A join's `on` stays literal. Detail:
`pages/expressions/queries.md`.

### Keep the change small and the frame rendering

Make the smallest edit that satisfies the request and keeps the JSON valid.
Run `noemata validate` (or let the edit hook run it) and fix what it reports
before moving on.

## Template parameters and operators

- `@expr/map` and `@expr/derive` declare column transformations under `as`.
  Standalone calls use `{ from, as }` or `[from, { as }]`; operators can omit `from`.
- Operator positions inherit their input unless `from` or a standalone tuple selects
  a source. Nested pipelines use `{ steps, from? }`; empty `steps` returns the source.
- `@expr/set_context.entries` accepts operators only. Bind an independent expression
  with `{ "@expr/pipeline": { "from": EXPRESSION, "steps": [] } }`.

- Block and expression template parameters evaluate in the caller's scope before
  binding. Partials apply literal property defaults and validate resolved values;
  later emissions update the template reactively. Writable bindings stay connected.
- Put expressions and operators in `templates.expressions`. Pipeline `@expr/use` forwards
  its source as `from`; standalone operator calls use `[from, { ref, params }]`
  or `{ from, ref, params }`. There is no implicit `input` binding. References use
  `#/expr/name` or `#name` in every position. A call without a source requires a
  complete expression; a call with a source requires an operator body.

## Workflows

- A workflow `guide` is Markdown, `{ text, extend }`, or `{ use }`. In a
  `{ text, extend }` guide, `extend` supplies context bindings for Markdown
  cells and `frame:` links. A link placeholder such as `{Table}` reads the
  context value `Table`. Bind values from `detection_group` to link an alert
  guide to an entity route. Validation reports a `{ text, extend }` guide
  placeholder that is not an `extend` key, `workflow_ref`, or `instance_key`. See
  `pages/blocks/content-and-media.md`.
- `@expr/workflow_state` reads the run-start snapshot (`key`, optional `defaults`).
  Top-level `@expr/set_workflow_state` steps checkpoint writes for the next run:
  use a key string for the incoming value or `{ key, from }` for an explicit source.
  Writes do not change reads within the current run.

- A `*.connectors.json` file declares enabled connectors with an inline `execute`
  expression or a `use` of a `templates.connectors` template. The `use.params`
  values configure the connector; workflow calls pass invocation input through
  `then.params` or `@expr/connect`. Connectors support `.overrides.json` overlays
  and `*.local/` directories. Other `then` references invoke expression
  templates, and direct expressions or operators run as authored. Use
  `@expr/pipeline` for sequential steps. Map names exclude `ref` and `@expr/…`.
  Query steps select rows. Branches receive public output without implicit alert
  filtering and run alongside emit. Runs wait for branches; emit delivery remains
  non-blocking. Branch failures are isolated and detector state advances. Preview
  captures redacted HTTP metadata without sending requests or reading credentials;
  response-dependent steps stop. `then`-only managed overrides preserve scheduling
  and detector state. See `workflows/authoring.md#follow-up-branches`.
- Executing HTTP requires `workflows.http.allowed_hosts` for public HTTPS destinations
  on port 443. `allow_localhost: true` additionally permits HTTP/HTTPS loopback on any
  port. Redirects and other private addresses are denied. Environment credentials
  require the personal-host `secrets: { env: {} }` grant.

- HTTP, assert, log, and emit use standalone `{ from, ...props }` or `[from, props]`
  forms; pipeline operators omit `from`. Effects are restricted to invocation hosts.
- `@expr/secret` returns an unresolved path handle in triggered runs. It does
  not read credentials; string conversion, JSON serialization, and checkpointing
  fail. HTTP authentication resolves pinned declarations at execution. Under `fs.remote`, managed shared
  credentials require KeeperMap coordination and `NOEMATA_ENCRYPTION_CREDENTIAL_KEY`.
  Stage an immutable revision before publishing its declaration; missing/deleted
  revisions fail without fallback. Managed declarations in `.local` directories
  use project-local SQLite storage and a generated 0600 key at
  `.data/credentials/<deployment>.key`. Back up the key with
  `.data/coordination/<deployment>`. Under `fs.local`, both secret scopes use this
  storage and key. Local workflows can access both scopes; shared workflows cannot
  access local secret declarations. Use `noemata secret set/status/list/delete` for credential revisions; `set` accepts
  a masked prompt, `--stdin`, or `--file`, never a literal argument. Publish shared
  declaration updates separately. See `workflows/manage-credentials.md`.
  Export shared helpers from `*.templates.json` only. Page, workflow, resource,
  and connector templates are private to their declaring file. Frames do not
  declare templates. Workflow files can declare block, expression, and workflow
  helpers, including helpers for their guides.
  Configure Slack/GitHub connectors from the templates in
  `@frames/@noemata/providers.templates.json`.
  Use `noemata connector test <@frames/x.connectors.json#name> --input file.json --dry-run`
  before sending a real request; omit `--dry-run` to execute. Tests read the
  checkout and do not save workflow state. Workflow validation checks connectors
  and secret declarations in execution and `then` branches. `validate` also
  checks managed revision status and permitted, nonempty environment variables
  on the validating host. It does not decrypt managed values or test provider
  acceptance. See `workflows/test-connectors.md`.
- `@expr/agent_session` starts one coding agent session per input row from a
  workflow step, a `then` branch, or a connector:
  `{ "@expr/agent_session": { "claude_code": { "prompt": { "@expr/handlebars": "Investigate {{service}}." }, "effort": "low" } } }`.
  The agent key is `claude_code`, `codex`, or `pi`, and its body holds `prompt`,
  `title`, `model`, and `effort`. Collapse the rows in SQL to start one session.
  The step returns when the prompts are queued and adds a `session_id` column.
  It runs only on a server that serves the API and scheduler in one process,
  has an on-disk draft, listens on a loopback address, and has the agent under
  `agents`; `connector test` refuses it. See "Agent sessions" in
  `workflows/authoring.md`.

- Author a named workflow in `*.workflows.json` with `title`, `schedule`, and
  exactly one of `execute` or `use`. Frames do not accept a top-level `workflows`
  field. The scheduler doesn't run a workflow with `schedule: false`.
- Reuse logic through `templates.workflows`: a `partial` declares `parameters`
  and `template: { execute: ... }`; a configured workflow's `use` supplies `ref`
  and `params`. Direct property defaults apply before validation. The
  configured workflow's file supplies the frame view. `foo.workflows.json` uses
  a frame at `foo`, then its folder's host. `foo/index.workflows.json` uses the
  frame at `foo`, then the matching `{Param}` frame, then its parent's host.
  `{Param}` segments and concrete overrides use folders such as
  `services/redis/index.frame.json`. Each configured workflow owns its state.
  Both execution forms pin transitive template
  dependencies for resume. Read `workflows/authoring.md` for complete examples.
- Bind SQL values with `{name:Type}` and expression inputs, including detector
  runtime settings, with `@expr/get_context`. Do not interpolate parameters into
  SQL or column identifiers.
- Use `schedule.every` for cadence and optional `schedule.window` for lookback.
  Omit `window` for consecutive extraction/rollup windows. Calendar cadences
  (`day`, `week`, `month`) resolve in `schedule.timezone`, which defaults to
  `"UTC"`; set it to run at a local wall-clock time.
- A `burn_rate` detector requires `from` and a named `sli` measure on that
  view table. Keep good/total counters in the measure and objective/window on
  the detector. A window that a rollup answers reads the rollup, and any other
  window reads the source table; incomplete retained history does not hold
  evaluation. Read the
  `burn_rate` section of `reference/frame-schema.md` before authoring it.
- A `changes` detector queries its bucket series through rollup routing, and
  reads the source table when no rollup answers. A `value` that names a measure
  can read a rollup, and so can a `value` that writes an aggregate whose states
  the rollup stores, such as `count()` beside a listed `count()` measure. It
  retains deduplication cursors. Missing
  history does not hold evaluation; `fill: 0` converts absent buckets to zero.
  Use a lookback supported by source or rollup retention and schedule `delay`
  for ingestion lag. Read the `changes` section of `reference/frame-schema.md`.
- Scheduled runs use their cadence interval as the execution deadline; set a
  shorter workflow `timeout` when that duration already indicates pathological
  execution.
- Enable background scheduling with `workflows.enabled: true` in `noemata.json`
  (default `false`). Setup offers to turn scheduling on, except for an
  `fs.remote.disk` checkout, and keeps a prior decline. `noemata compose up --edit`
  turns scheduling off for that run. Restart after changing the deployment
  flag. Enabling it runs the installed packs' enabled rules. For a scheduler-only
  server process, set `NOEMATA_API_SERVER_ENABLED=false` and
  `NOEMATA_WORKFLOWS_ENABLED=true`; API-only processes set scheduling to `false`.
  Read `workflows/operations.md` for component selection and requirements.
- `workflows.selection` picks what runs: `non_local` (the published revision),
  `local` (workflows in local folders of the draft, under refs scoped to the
  instance), or `all`. Defaults: `all` under `fs: local`, `local` under
  `fs: remote` with `disk: true`, `non_local` under `fs: remote` otherwise.
  `fs: remote` rejects `all` and requires `disk: true` for `local`. With a disk
  draft, local workflow state stays on the instance's disk. A shared workflow
  edit takes effect after `noemata publish`.
- Keep `enabled` in configuration. Each configured workflow keeps its
  scheduling cursor as a coordinator value keyed by
  `.shared/workflows/<filename>/<workflow-name>/schedule.json` (ClickHouse
  Keeper for `fs.remote`, SQLite under `.data/coordination/` for `fs.local`)
  and its carried state as immutable payload files beside the logical
  `schedule.json` path. Local processes on one machine must share the
  coordination directory and state payload storage. Run history is server telemetry (`noemata.workflow.run`
  records and `workflow.run` spans). The state directory is excluded from
  version control, publication, and full-text indexing. Read
  `workflows/operations.md` for the layout and retention settings.
- Integration packs configure enabled workflows and disabled opt-ins. The
  deployment scheduling switch gates all scheduled execution. Inspect each
  pack README's defaults and source requirements; customize individual rules
  in `.overrides.json` files. The integration install preserves these overlays.
- All detectors emit `noemata.detection.<kind>` events with common detection
  identity and detector-specific `noemata.<kind>.*` measurements. Attach
  `recommend: { title, body, name?, where?, attributes? }` with or without alerting.
  False/NULL recommendation predicates preserve the detection without advice.
- Identify detector instances by workflow reference, step, and `noemata.detection.instance`;
  the instance hash alone is not globally unique. Burn-rate windows share the instance.
  Query `noemata.burn_rate` by `noemata.burn_rate.window_seconds`; read the maximum
  long-window burn from `noemata.burn_rate.max` and budget fraction from
  `noemata.burn_rate.budget_remaining`.
- Threshold and burn-rate defaults emit measurement gauges plus events. With
  alerting, default events are transitions only, including recovery. Persistent
  alerts emit `noemata.alert.level` ranks 1–3 while firing and one final zero.
  `appears`, `changes`, and `value_change` classify findings one-shot; unmatched
  findings still emit without alert attributes, using detected severity for `changes`
  and info for `appears` and `value_change`.
- Detector `emit` and `alert.emit` independently own their outputs: omitted or
  `true` selects defaults, `false` disables delivery, and authored emits replace
  defaults. Output controls run after state updates. Read
  `reference/record-conventions.md` for attributes and selection rules. Custom
  event names are excluded from the default detection views; query `logs` with
  an explicit `EventName` filter.
  Author identity-change properties under `change: { name, of, from, to }`.

## Notebooks

A **notebook** is a Markdown file mixing prose with live blocks. Fence a
single `@block/*` definition with the `block` language and it renders inline,
against the nearest frame in the file's route chain; a `sql` fence is
shorthand for a `@block/table`. Both take `frame`, `from`/`to`, and `title`
as attributes. Read `pages/notebooks.md` before authoring cells.
`@block/md` renders cells in literal `text` and `file` inputs. Text from an
expression renders cell fences as code blocks.

- **Versioned** — a `.md` under `@frames/`; author, validate, commit like any
  frame file.
- **Scratch** — under `.local/notebooks/<slug>/index.md` (a real workspace
  path, never version-controlled), with frontmatter `title:` and an ISO-8601
  `updated:`; the app's panel lists newest-first. A scratch notebook has no
  surrounding frame — cells run raw SQL against real tables unless pinned
  with `frame=`.

## Working in the workspace

The workspace root holds `noemata.json` (project config), a gitignored
`noemata.local.json` (the coding agents of this machine), and a gitignored
`.data/`; frames live under `@frames/`. Command detail:
`reference/cli-commands.md`.

- **Set up storage and agents.** `noemata init` defaults to managed ClickHouse
  and `fs.local`. For external ClickHouse with a shared deployment and local
  agents, choose `fs.remote.disk: true`; the database must support KeeperMap.
  The CLI configures Keeper coordination for `fs.remote`. Setup writes detected
  Codex and Claude Code selections to `noemata.local.json`; sign in through each
  agent's CLI before using the panel. Setup publishes installed packs and creates
  their managed tables for a new, empty deployment, during `init` for an available
  external ClickHouse or the first `compose up` for managed ClickHouse. Attaching
  to an existing deployment preserves its served revision.

- **Validate and test.** Run `noemata validate` for static schema and reference
  checks without a backend. Run `noemata test` for static checks, live schema
  resolution, frame renders, and workflow previews. Whole-workspace
  tests print failures as checks finish, group skips by reason, and recap up to five failing
  targets. Runtime errors include authored file positions when available. Both support
  `--changed`: select draft additions, edits, and deletions relative to recorded
  base hashes, then check their transitive dependents. Untracked files count as
  additions; an unchanged draft runs no checks. `--files <path|glob>` adds explicit
  inputs and combines with `--changed`. `--concurrency <n>` controls parallel frame,
  workflow, and guide tests (default 4), including scoped runs. Escaped errors fail concurrent
  renders at suite level; use `--concurrency 1` for frame attribution.
  For `test`, use `--route <route>` or `--case`
  to narrow renders. After a page settles, `test` opens the drawer embedded by
  each trigger for the block's first datum and reports errors raised in the
  drawer with the trigger that opened it. Pass `--no-triggers` to render pages
  as loaded. `test` compares enabled `table` resource entries with the database
  as `noemata publish` does: a refused entry stops the run, and a table or
  column that the next publication adds is read as an empty table or as the
  column's default, with one warning per table
  (`accelerators/database-resources.md`). The Claude Code edit hook uses its
  configured mode (`offline` by default). Fix errors and rerun until clean.
- **List entries.** `noemata workflow list`, `noemata resource list`, and
  `noemata connector list` print each entry's ref and enabled state, including
  disabled entries, without connecting to the database. `noemata workflow
enable <path>#<name>` and `noemata workflow disable`, with the same commands
  for `resource` and `connector`, set an entry's `enabled` field in the
  checkout. The commands write to `.overrides.json` when an installed pack
  manages the file, an override defines the entry, or the base file lacks the
  entry. They edit other files in place. `noemata workflow create <path>`,
  `noemata resource create <path>`, and `noemata connector create <path>` add a
  template-based entry to a file you own, creating it when absent. On a
  terminal, each command prompts for omitted values. Results identify the file
  and whether the change applies on publish or immediately.
  The commands do not publish. `noemata secret list`
  prints each `*.secret.json` declaration's credential status from the project's
  credential stores. Each command reports
  listing errors and exits `1` when any occur. `--path <glob>` (repeatable)
  and `--owner <route> [--subtree]` select files. In a frame,
  `@expr/from_workflows`, `@expr/from_resources`, and `@expr/from_connectors`
  return catalog rows. `@expr/from_secrets` lists `*.secret.json` declarations
  with their credential status. `@expr/from_templates` lists templates of every
  kind with `Kind`, `Description`, and `Parameters` columns. Catalog expressions
  take `filter: { paths, owner: "self" | "subtree" | "imports" }` plus `where`, `order_by`, and
  `limit`; see
  `@frames/@noemata/docs/pages/expressions/queries.md`.
- **Run one frame.** `noemata run <frame-id>` renders it against the live
  backend and reports runtime errors _and_ per-query cost (rows/bytes
  scanned, server time, memory, cache outcome), grouped by block. The id is a
  pattern (`services/{ServiceName}`) or a concrete instance
  (`services/checkout`), which binds its own params. `--sql`
  runs semantic SQL against the frame's view; `--expr` a table-valued
  expression; `--page` an ad-hoc page; `--window 15m` overrides the window.
  Set `id` on each block you need to identify in the report.
- **Screenshot one frame.** `noemata screenshot <frame-id>` renders it in a
  real browser and writes a PNG to `<project>/.data/screenshots/` (or
  `--out`); the path is printed. Same target spelling as `run`, plus
  `--param` / `--url` / `--window` and `--page` for an ad-hoc page against
  the frame's view (a bare block or `{page}`, as `run --page` takes; no
  `templates`). Supply every dynamic route segment. `screenshot` does not
  sample a segment when one is missing; the command exits without rendering.
  The command starts a server if none answers and requires an installed Chrome.
  Each PNG includes a Noemata banner below the frame with the mark, wordmark,
  and `noemata.sh`. `--page` sends page data over CDP, keeping large definitions
  out of the render URL. Use `--keep-browser` between captures to reuse Chrome
  and replace the block without refreshing. Omit it on the final capture to
  close Chrome.
- **Set up an instance.** `noemata init` creates generation 0 for a new
  deployment or attaches to an existing served revision. Attachment publishes
  no changes and does not retry resources. With `fs.remote.disk: true`, it
  materializes the revision while preserving local edits. Use `noemata publish`
  for installation retries after a revision is served. Recover a lost head with
  `noemata publish --restore-head <id>`; recovery repairs that revision's resources.
- **Upgrade.** Run `noemata upgrade --dry-run`, inspect the file and resource counts. Identical
  publication and workspace comparisons share one summary. Add `--verbose` to review complete file diffs and resource steps,
  or `--debug` for diagnostic logs. Then run `noemata upgrade` with the intended user's database
  credentials and approve the full workspace publication. Existing unpublished
  edits and repairs are included; local files and config stay local. Use `--yes`
  outside a terminal. When required, drain and stop every workflow runner, then pass
  `--confirm-workflows-stopped`; the upgrade discards saved baseline progress for detectors that are still initializing.
  Review custom SQL, template logic, and external scripts against the documented
  vocabulary changes; upgrade does not analyze these dependencies. Detector version bumps clear saved
  detector state on the next run. This upgrades workspace files and shared deployment state,
  including Noemata storage DDL. It can require a newer build on every instance.
  Run it separately in each workspace; local completion is independent of the
  deployment revision. Preserve conflicting edits separately before fetching and
  retrying. Keep installed pack manifests until completion. Point linked integration packages at the intended target version
  before upgrading. Repair unsupported custom files named by validation. Use the CLI
  for upgrades and reload the browser after deploying the matching build. Consult
  `@frames/@noemata/docs/workspace/upgrading.md` for recovery steps and migration notes.
- **Run the stack.** `noemata compose up` writes the service configs and starts
  the services. `noemata integration reinstall` installs the integrations' frame
  packs and skills, for example after upgrading Noemata.
  `noemata server` runs just the server in the CLI process — no supervisor,
  no respawn — for containers and systemd.
- **Publish.** `noemata publish` shows progress and change counts. Use
  `--verbose` for file paths, resource steps, and diagnostic logs. The command
  validates every frame for any `fs` configuration, then publishes files
  changed on disk since the last fetch or publish as the deployment's next
  revision. A path changed both on disk and in the deployment is a conflict.
  Publish refuses while a conflict is unresolved.
  `noemata resolve <path> --ours|--theirs` resolves the named paths.
  `noemata fetch` (`fs: remote`)
  writes the deployment's latest revision to disk, which is how frames
  authored in the app get into version control. A local server that drafts on
  disk writes each new revision to the files you haven't changed. `.env` files
  are never published. To preview
  edits on disk against an `fs: remote` deployment, run `noemata compose up --edit`,
  which drafts on disk and turns off scheduling. Detail:
  `workspace/publishing-and-fetching.md` and `reference/cli-commands.md`.
- **Declare database resources.** A `*.resources.json` file in a frame folder
  declares stored columns, indexes, projections, and rollups for the frame's
  view tables. Each entry requires `enabled` and defines one resource or uses
  a resource template. Publication installs only enabled entries.
  `column` and `projection` entries name a table alias in `table`; a `rollup`
  names its source alias in `from` and declares variants with a grain and
  optional retention. A coarser variant can read from a finer variant.
  An entry can use a template from a `*.templates.json` or the file's
  `templates.resources`. Pass template values in `params`. Each pack ships
  its stored columns, projections and rollups as disabled entries in
  `acceleration.resources.json` and lists them in its `README.md`. The stored
  columns for resource attributes whose `__otel_materialized_*` columns the
  exporter creates ship enabled in `@opentelemetry/views/logs` and
  `@opentelemetry/views/profiles`. Enable an entry with
  `{ "enabled": true }`
  under its key in `acceleration.resources.overrides.json`. A committed
  `x.resources.overrides.json` beside a resources file can add entries or
  replace their fields. `noemata validate` checks each entry. It rejects
  resources files in a local folder.
  A `table` entry declares a physical table: `managed`, `columns` with their
  types, and optionally `engine`, `order_by`, `partition_by`, `retention`,
  `indexes`, and `settings`. `noemata validate` checks each entry.
  `noemata publish` compares enabled entries with the database. It creates or
  alters tables for `managed: true` entries. It refuses a `managed: true` entry
  for an existing table that another deployment owns. `noemata init`,
  `noemata publish`, and `noemata upgrade` adopt an existing table without an
  owner comment after terminal confirmation or with `--adopt-tables`. A
  `managed: false` entry makes no table changes.
  `@opentelemetry` ships `table` entries for the eight `otel_*` tables the
  collector writes, in `tables.resources.json` files. They are enabled and
  managed when `collect.schema` names `noemata`, with the retention of
  `collect.schema.noemata.default_retention`, and disabled when it names
  `collector`. A view table
  of the same frame whose `from` names an enabled `table` entry uses the
  entry's columns and types. `*` selects those columns by name. Queries and
  resource entries that read undeclared columns fail validation or compilation
  when the column reads can be identified. Derived and imported tables use
  the same declaration. Do not name an alias after its physical table when
  another alias reads that table.
  View tables read an installed stored column wherever their scalars and
  `where` contain its expression. A query that writes the expression itself
  reads the stored column when it reads raw rows and gives a select item that
  writes it an alias. A query level reads a rollup only when it names the
  view's scalars and measures that the rollup lists, or writes aggregates whose
  states the rollup stores: write each aggregate a query reads as a view
  measure or aggregate scalar, list it, and give a written aggregate an alias;
  write each value the query groups or filters by as a dimension. A written
  aggregate whose states the rollup does not store, such as
  `countIf(Duration > 100)` without a `Duration` dimension, an expression over a
  column no dimension stores, a window function, `*`, a subquery filter, or a
  join reads the raw table.
  `noemata publish` installs resources as part of publishing a revision. The
  publishing user needs DDL grants. Run `noemata publish` again to resume a
  failed installation. Use `noemata resource reinstall` to repair the served
  revision without publishing draft files. Use `noemata resource plan`,
  `prune`, and `status` to inspect resources. `noemata resource analyze`
  reports which recorded statements each declaration answers or would answer,
  with their whole-statement costs, disabled declarations included. See
  `accelerators/database-resources.md`.
- Installed packs under `@frames/@<integration>/` are restored from source by
  `noemata integration reinstall`. Add a sibling frame or an `.overrides` file to
  customize one. The integration install preserves `.overrides` files. Overlays add or replace fields; they
  cannot delete fields. A frame overlay can replace `scope.where` and
  `scope.inherit`. The base frame's `scope.params` remain unchanged.
- A file is local when it is inside a directory named `.local` or ending in
  `.local`. Git ignores local directories, and publication excludes their
  files. Local files have their own routes. File names do not determine
  locality. Shared files cannot reference local files.
- Put an overlay beside the narrowest file that owns the change. Use a
  `*.templates.overrides.json` file to change one panel without changing the
  rest of its page. See `workspace/ownership-and-git.md` for details. Any file
  you add inside a pack dir (an overlay, a concrete route like
  `services/redis/index.frame.json`, a sibling dashboard) is version-controlled
  without `.gitignore` edits.
- `@frames/<pack dir>/.pack.json` records the
  integration's title and icon and lists each file the pack installed with its
  SHA-256 hash. A file it lists belongs to the pack:
  change it with an overlay. Validation and publication report an error when a
  listed file is missing or has different contents. The integration install
  rewrites `.pack.json`; do not edit the manifest.
