---
title: 'Queries'
description: 'Expressions that pull from your data, scoped to the surrounding context.'
---

Query expressions return data for a block. Use one of these common forms:

- **`@expr/query`** — returns a table scoped to the page's time range, filters, and parameters. Use it for stats, tables, and most charts.
- **`@expr/timeseries_query`** — returns one row per time bucket and adds the `_time_bucket` column. Without an `order_by` or a `limit`, the rows come back sorted by `_time_bucket`. Use it for plots over time.

The rest — `@expr/range_query`, `@expr/unbound_query`, `@expr/autocomplete` — cover the cases the defaults don't fit. The exact fields live in the [expression reference](../../reference/expression-reference.md); this page is about how to drive them.

## Workspace catalogs

`@expr/from_workflows`, `@expr/from_resources`, and `@expr/from_connectors`
return rows for entries in the current workspace's workflow, resources, and
connectors files. Templates and overlays are applied before entries are
listed. The result includes disabled entries and rows for listing errors,
sorted by `Ref`.
`@expr/from_secrets` returns one row for each `*.secret.json` declaration. The
catalog includes each declaration's source and credential status; it never
reads credential values.
`@expr/from_templates` returns one row for each template in the `templates`
section of a `*.templates.json` library, with overrides applied. Private helpers
in other file kinds are excluded. It does not accept `plan`.

```json
{
  "@expr/from_workflows": {
    "filter": { "paths": ["./*.workflows.json"], "owner": "subtree" },
    "where": "Enabled AND Detection",
    "order_by": "Title",
    "limit": 20
  }
}
```

- `filter.paths` lists workspace path globs. `*` matches within one path
  segment, `**` matches across segments, and a pattern that starts with `!`
  excludes the files it matches. A path that does not start with `@` resolves
  against the directory of the file that contains the expression.
- `filter.owner` selects files by their owning route. `self` selects files
  owned by the route the expression runs on; `subtree` also selects files
  owned by routes below it; `imports` also selects files hosted by the frames
  whose views those routes' frames import, directly or through other imports,
  so a resources file beside a base view is selected on every route whose
  view imports it. With `plan: true`, the publication preview compares the
  files that the owner scope selects. Files outside
  a `+` layer are owned by their file host, so on `services/checkout`, `self` selects
  `services/checkout/x.workflows.json` but not
  `services/payments/x.workflows.json`, even when one `services/{ServiceName}`
  frame hosts both. A file in the `services/{ServiceName}/` directory itself
  has an unbound owner segment, which matches any value, so `self` selects it
  on every service. A file with no frame at or above it, such as
  `@frames/team.connectors.json` in a workspace without a root frame, is owned
  by the workspace root and matches `self` and `subtree` there. Other routes
  exclude the file. A file in a `+` layer is owned by the route above the
  layer, which the `OwnerFrameId` column reports: `@clickhouse/+/detections/x.resources.json`
  is owned by `@clickhouse`, so `self` selects it on
  `@clickhouse/+/manage/resources`. A file in an inherited `+/` route is owned
  by the route above the layer. A workflow run uses the owner of its workflows
  file. Without an owner route, such as in a notebook, the result is empty.
- `where`, `order_by`, and `limit` apply to the listed rows, as in a structured
  query. `where` can use route parameters as placeholders and `_host_frame_id`
  when the view is addressed by a concrete route.

Only the files that `filter` selects are loaded. A file or entry that fails to
load, resolve, or validate is a row with `Error` set, and the other files and
entries are listed:

- A file that cannot be read or parsed is one row. Its `Ref` is the file path,
  its `Name` is the file name without its kind suffix, and its other columns
  are NULL.
- An entry that fails to resolve or validate has a row with its own `Ref` and
  `Name`. Values already available for the entry remain in the row; unavailable
  kind-specific values are NULL.
- Any other listing error concerns the whole file and sets `Error` on each row
  of that file.
- With `plan: true`, a file that the publication preview cannot compare sets
  `Error` on each of its rows that has no other error.

Select `Error IS NULL` to keep only rows without listing errors. The expression
fails when the host has no workspace catalog. When a workspace file changes,
the expression lists the files again and emits a new table if the rows changed.
The page time range, ambient filters, and route scope are not applied.

Every catalog has these columns:

| Column         | Type           | Description                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Ref`          | string         | `<file path>#<name>`, the file path for `@expr/from_secrets`, or `<file path>#/<kind>/<name>` for `@expr/from_templates`.                                                                                                                                                                                                                                    |
| `Name`         | string         | The entry's key in its file, or the file name without its kind suffix for a file-level row.                                                                                                                                                                                                                                                                  |
| `Path`         | string         | Path to the defining file.                                                                                                                                                                                                                                                                                                                                   |
| `FrameId`      | string \| null | Frame ID associated with the defining file: the deepest frame at or above it, as in `noemata.workflow.frame_id`. NULL when no frame is at or above the file.                                                                                                                                                                                                 |
| `Route`        | string \| null | Route of that frame with its `{Name}` segments, as in `noemata.workflow.route`. NULL when no frame is at or above the file.                                                                                                                                                                                                                                  |
| `OwnerFrameId` | string \| null | Frame ID of the owner of the defining file, which `filter.owner` compares with the current frame's host. For a file in a `+` layer, the frame above the `+` segment: `''` for `+/manage/resources/`, `@clickhouse` for `@clickhouse/+/detections/`. `''` when no frame is at or above the file. NULL when the owner's route has an unbound `{Name}` segment. |
| `Local`        | boolean        | Whether the defining file is in a local directory.                                                                                                                                                                                                                                                                                                           |
| `Change`       | string \| null | `added` or `modified` when the expression has `plan: true` and a publication preview adds the entry or changes its definition key. `null` otherwise.                                                                                                                                                                                                         |
| `Error`        | string \| null | Error messages reported for the row, one per line. NULL when listing reported no errors.                                                                                                                                                                                                                                                                     |

`@expr/from_workflows`, `@expr/from_resources`, and `@expr/from_connectors`
return `Enabled`. The value is `false` only when the entry's `enabled` field
is `false`, and NULL on a row whose entry failed to resolve.

With `plan: true`, a catalog expression compares selected draft entries with the served revision, as `noemata publish preview --no-validate` does. `Change` is `added` or `modified` when an entry's definition key differs. It is `null` when the key matches, the entry is local, or the host reads no draft over a deployment.

Workflow keys include the resolved definition and the view of the file's frame. Resource keys include the resolved entry and the view table the resource installs. Connector and secret keys include their definitions, including resolved templates. A changed template or overrides file affects entries that use it; unchanged entries in the file remain `null`.

If the preview cannot resolve entries in a draft or served revision file, the rows of that file have `Change` NULL. Rows without another error have the preview's error in `Error`. The expression fails when the draft has a conflict. Within a frame store, catalog expressions with the same kind and filter reuse one comparison while its file tree is unchanged. When a publication moves a selected frame file between layers, catalog tables on the page refresh. Pages and `noemata run` compare against the user's draft. The scheduler, `noemata test`, and workflow runs return `null`.

`FrameId`, `Route`, and `OwnerFrameId` match the `WorkflowFrameId`, `WorkflowRoute`, and `OwnerFrameId` columns of workflow run records, so catalog rows and run records group by the same frame. `FrameId` is NULL for a file in a frame whose route has an unbound `{Name}` segment, such as `services/{ServiceName}`; `Route` still names that route.

`@expr/from_workflows` also returns:

| Column          | Type           | Description                                                                                                                                                                                          |
| --------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Title`         | string         | Authored `title`.                                                                                                                                                                                    |
| `Description`   | string \| null | Authored `description`.                                                                                                                                                                              |
| `GuideBlock`    | JSON \| null   | The guide block with its file’s template scope and loaded libraries.                                                                                                                                 |
| `Kind`          | string         | `pipeline` for authored steps, otherwise the detector kind.                                                                                                                                          |
| `Detection`     | boolean        | True when `execute` uses `detect` or a top-level detector variant.                                                                                                                                   |
| `ObservedRoute` | string \| null | Route pattern of the page the detection describes: the authored `observed_route`, or the descendant route of the file's frame whose parameters all appear in `group_by`. NULL when it names no page. |
| `Stateful`      | boolean        | Whether the workflow carries state between runs.                                                                                                                                                     |
| `Scheduled`     | boolean        | False only when `schedule` is `false`.                                                                                                                                                               |
| `Schedule`      | string         | The schedule as a phrase, such as `every 5m`, `daily at 07:00`, or `off`.                                                                                                                            |
| `IntervalMs`    | number \| null | Duration schedule in milliseconds, or NULL for calendar or unscheduled ones.                                                                                                                         |
| `Definition`    | JSON           | The resolved definition.                                                                                                                                                                             |

`@block/from_block_json` renders `GuideBlock`; see [`@block/from_block_json`](../blocks/composition-and-reuse.md#blockfrom_block_json).

`@expr/from_resources` also returns `Kind` (`column`, `projection`, `rollup`,
`inline_view`, or `table`), `Table` (the alias of a table in the hosting frame's
view, the name an inline view defines, or a declared table's name, prefixed by
its `database` when set), `Binding` (`<frame>#<Table>` for the hosting frame;
for a `column`, `projection`, or `rollup` entry, `Table` is the bound view
table), `Async`
(whether publication can finish before installation completes), and
`Importers` (the frame IDs of the frames whose views import the file's host
frame, directly or through other imports, including the host frame, sorted),
and `Definition` (JSON, the resolved entry: `enabled` and the fields of its
kind after its template and `.overrides.json` apply, such as
`{ "enabled": true, "column": { "table": "logs", "expression": "…" } }`; an
inline view has `inline_view` with its `name` and resolved `query`; a declared
table has `table` with its `name` and fields, with `managed` evaluated). An entry
that fails to resolve has `Definition` NULL.
A rollup produces one row; its variants are not listed as rows and appear
under `variants` in `Definition`. See
[Database resources](../../accelerators/database-resources.md).

`@expr/from_connectors` also returns `Template` (the template the entry uses,
or NULL for an inline definition) and `Description`.

`@expr/from_secrets` also returns:

| Column        | Type           | Description                                                                                             |
| ------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `Description` | string \| null | Authored `description`.                                                                                 |
| `Source`      | string         | `managed` for a credential in a credential store, `env` for an environment variable.                    |
| `Revision`    | string \| null | The managed revision that the declaration selects, or NULL for an environment source.                   |
| `Env`         | string \| null | The environment variable that the declaration reads, or NULL for a managed source.                      |
| `Status`      | string \| null | `available`, `missing`, `deleted`, or `unavailable`, described below; NULL when the status check fails. |

`Status` says whether the host can resolve the declaration's value:

- `available`: the selected revision is stored, or the environment variable is
  set and not empty.
- `missing`: the revision has no record, or the variable is unset or empty.
- `deleted`: the selected revision was deleted.
- `unavailable`: the host has no credential store for the declaration's scope,
  or does not allow environment secrets (`secrets.env` in the server config).

When the status check fails, each declaration keeps its other columns, and
`Status` is NULL with the failure in `Error`.

Pages and `noemata screenshot` check through the server, using the viewer's
database account and the server's environment. `noemata run` and
`noemata test` check with the project's database account and the CLI's
environment.
A credential row hidden by a row policy has status `missing`. Storing or
deleting a credential does not change a workspace file, so the expression
refreshes its status after the next workspace change.

`@expr/from_templates` also returns:

| Column        | Type           | Description                                                                                                                                                                                                  |
| ------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Kind`        | string         | The template's section: `block`, `expression`, `workflow`, `resource`, or `connector`.                                                                                                                       |
| `Description` | string \| null | The `description` of a connector template's body, otherwise `parameters.description` of a partial template, otherwise NULL.                                                                                  |
| `Parameters`  | JSON \| null   | The JSON Schema of a partial template's parameters, or NULL for a reference template.                                                                                                                        |
| `Configure`   | JSON \| null   | The template's `configure`, or a form derived from `Parameters`. NULL for a reference template.                                                                                                              |
| `Steps`       | JSON \| null   | Wizard templates return their configured steps. A form returns one `Configure` step with the description "Set the template's parameters." Reference templates return an empty array; error rows return NULL. |

`Ref` uses the `expr` segment for expression templates, as in
`@frames/shared.templates.json#/expr/error_rate`. A `use` accepts that ref
for its kind. Select one kind with `where`:

```json
{ "@expr/from_templates": { "where": "Kind = 'connector'", "order_by": "Name" } }
```

Pages, frames, the scheduler, manual runs, `noemata test`, and
replays supply the catalogs. The replay catalog contains the definitions
published for that replay. A workflow step checkpoints the table it reads;
resuming that checkpoint does not reread the catalog. Catalog reads are
subject to the run's deadline.

The `noemata workflow list`, `noemata resource list`,
`noemata connector list`, and `noemata secret list` commands return the same
rows and columns. They print each row with an `Error` as an error line and exit
`1` when any row has one. Their `--path`,
`--owner`, and `--subtree` options select files as `filter.paths` and
`filter.owner` do.

## Deployment settings

`@expr/from_settings` returns the deployment settings that `noemata publish` recorded in the revision's `.settings.json`. The table has one row per setting: `key` is the dotted key, such as `db.clickhouse.cluster`, and `value` is the string value or JSON text for a non-string value. A null setting is a NULL table value. `filter.keys` lists only the named keys, in the requested order; keys the revision does not record are omitted.

```json
{ "@expr/from_settings": { "filter": { "keys": ["db.clickhouse.cluster"] } } }
```

Read one value with `@expr/get` and `from`, and select a result with `@expr/case`:

```json
{
  "@expr/case": {
    "lookup": {
      "from": {
        "@expr/get": {
          "from": { "@expr/from_settings": { "filter": { "keys": ["db.clickhouse.cluster"] } } },
          "path": "value"
        }
      },
      "null": "single node",
      "default": "cluster"
    }
  }
}
```

- `db.clickhouse.cluster` is the cluster name. It is null when the project config sets `db.clickhouse.cluster` to `false`.
- `collect.schema.owner` is `noemata` or `collector`, the resolved variant of the project config's `collect.schema`.
- `collect.schema.default_retention` is the project's `collect.schema.noemata.default_retention`, such as `7d`. It has no row when the owner is `collector` or the project does not set it.
- `collect.signals.profiles` is `true` when the project config sets `collect.signals.profiles` to `true`. Otherwise it has no row.
- `integrations.<id>.<key>` is a setting listed in the integration's `revision_settings` manifest field and set under `integrations.installed.<id>` in the project config, such as `integrations.clickhouse.compatibility`. Unset settings have no row.
- Pages, workflow runs, and resource evaluation read the settings recorded for the revision that contains their files. The CLI's `validate`, `test`, `run`, and `screenshot` read `.settings.json` from the disk draft. Servers using `fs.local` also read the file from the disk draft. The CLI writes the file from the project config.
- The expression fails when its context has no deployment settings or the revision has no `.settings.json`.

## View measures

`@expr/from_view_measures` returns one row for each measure in the frame's view. The rows include measures from imported tables and measures added by an import's `with`. Use `where`, `order_by`, and `limit` to select, sort, and limit rows, as with workspace catalog expressions.

| Column       | Value                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Table`      | The view table that has the measure                                                                                                                                                                                                              |
| `DeclaredIn` | The farthest ancestor table of `Table` that defines the measure, or `Table` if no ancestor defines it                                                                                                                                            |
| `Name`       | The measure's name in `with`                                                                                                                                                                                                                     |
| `Title`      | The measure's `title`, or its name                                                                                                                                                                                                               |
| `Kind`       | The measure kind, such as `counter`, `rate`, or `sli`                                                                                                                                                                                            |
| `Format`     | The measure's `format`, or `NULL`                                                                                                                                                                                                                |
| `Identity`   | The table's `timeseries.identity` expressions as text; empty for a table without `timeseries`                                                                                                                                                    |
| `Readable`   | Whether a query can select the measure by name. A `distribution` has no readable scalar; select one of its `quantile`, `observations`, `mean`, `minimum`, or `maximum` readings instead. A measure the table cannot evaluate is also unreadable. |

This query lists the readable measures of each table:

```json
{
  "@expr/from_view_measures": {
    "where": "Readable",
    "order_by": { "by": { "Table": "ASC", "Title": "ASC" } }
  }
}
```

Tables derived from another view table inherit its measures. Add `Table = DeclaredIn` to `where` to list each measure once, on the table that defines it.

Select a readable measure by name in a query over its table. In `@expr/timeseries_query`, each measure returns one value per time bucket. A counter returns the increase for each bucket, so its value depends on the bucket width.

The core pack's `<route>/+/explore/metrics` page charts the readable measures of the route's view.

## View tables

`@expr/from_view_tables` returns one row for each table in the frame's view, including imported tables. Use `where`, `order_by`, and `limit` to filter, sort, and limit rows, as with `@expr/from_view_measures`.

| Column    | Value                                                           |
| --------- | --------------------------------------------------------------- |
| `Table`   | The table's name in the view                                    |
| `Kind`    | `timeseries` for a table with a series shape, otherwise `table` |
| `Scalars` | The names of the table's scalars, including inherited scalars   |

Pages under a `+` directory use the view of the route they render under. The available tables can therefore vary by route. This query returns a row for each listed table that the route's view contains:

```json
{
  "@expr/from_view_tables": {
    "where": "Table IN ('traces', 'entry_requests')"
  }
}
```

## Command results

`@expr/command` runs a command once with its first resolved options. Its input
is an object with one key, the command, whose value maps option names to
literals or expressions:

```json
{ "@expr/command": { "resource/list": { "paths": ["@frames/**"] } } }
```

`resource/list` resolves to a table with the rows and columns of
`@expr/from_resources` when the command finishes. `resource/analyze` resolves
to a table with one row for each reported declaration, answered plan, and
consumer of the plan's executions. Executions without a page or workflow have
a null consumer. A declaration that answers no plan has one row with null plan,
consumer, and answered-cost columns; the total-cost columns still hold costs
for all input executions. See the table description below.
A `@block/context` can bind either table for later queries to read in memory:

```json
{
  "@block/context": {
    "extend": { "resources": { "@expr/command": { "resource/list": {} } } },
    "block": {
      "@block/table": {
        "from": {
          "@expr/query": {
            "from": { "@expr/get_context": "resources" },
            "select": { "as": { "ResourceKind": "Kind", "Resources": "count()" } },
            "group_by": "Kind"
          }
        }
      }
    }
  }
}
```

`resource/prune` runs only in a [workflow step](../../workflows/authoring.md#commands)
on the scheduler for the deployment's shared workflows. A page that runs it
fails. Other commands resolve to a table of run events with `Time`, `Kind`, `Message`,
and `Progress` columns. `Kind` is `log`, `progress`, or `outcome`. `Progress`
is the latest progress fraction, from `0` to `1` at the outcome. The `Message`
of the `outcome` row holds the command's JSON result. A command failure or
runner error fails the expression, and so does a host that runs no commands.

An option whose expression resolves to a table receives the table's rows, one
object per row with the column names as keys and 64-bit integer cells as
numbers. The `demands` and `executions` options of `resource/analyze` take
query results this way (see
[`resource analyze`](../../reference/cli-commands.md#resource) for their
fields). The command runs on the API server over the signed-in user's draft at
the workspace's pinned revision, or at the revision of its `revision` option.
This example passes queries bound by `@block/context` as `demands` and
`executions`. The `+/manage` pages read demand records and executions from the
selected range with `analysis_demands` and `*analysis_executions` templates in
`@frames/@core/manage.templates.json`:

```json
{
  "@expr/command": {
    "resource/analyze": {
      "demands": { "@expr/get_context": "demands" },
      "executions": { "@expr/get_context": "executions" }
    }
  }
}
```

The `resource/analyze` table has these columns. A declaration's answered-cost
columns sum executions its plan answers, or would answer if enabled. An
execution answered by several declarations appears in each declaration's rows.

| Column                                                        | Type           | Description                                                                                                                                                            |
| ------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ResourceRef`                                                 | string         | Declaration reference, `<resources file>#<key>`.                                                                                                                       |
| `Name`                                                        | string         | Entry key in the resources file.                                                                                                                                       |
| `Path`                                                        | string         | Workspace path of the resources file.                                                                                                                                  |
| `Kind`                                                        | string         | `rollup` or `column`.                                                                                                                                                  |
| `Enabled`                                                     | boolean        | Whether the declaration is enabled in the analyzed draft. Disabled declarations are analyzed as if enabled.                                                            |
| `Source`                                                      | string         | `file` for an entry of a resources file, `input` for a declaration of the `resources` option.                                                                          |
| `Plan`                                                        | string \| null | A plan with at least one level answered by the declaration.                                                                                                            |
| `ConsumerKind`                                                | string \| null | `page` or `workflow`; null when no page or workflow ran the execution.                                                                                                 |
| `FrameId`                                                     | string \| null | Frame ID of the page that ran the executions; null unless `ConsumerKind` is `page`.                                                                                    |
| `WorkflowRef`                                                 | string \| null | Ref of the workflow that ran the executions; null unless `ConsumerKind` is `workflow`.                                                                                 |
| `Executions`, `ReadRows`, `ReadBytes`, `ServerMs`             | number \| null | This consumer's executions of the plan and their whole-statement costs. `ServerMs` is server time in milliseconds. These costs are an upper bound on possible savings. |
| `ConsumerExecutions`, `ConsumerReadBytes`, `ConsumerServerMs` | number \| null | The consumer's executions of every plan in the input and their costs.                                                                                                  |
| `TotalExecutions`, `TotalReadBytes`, `TotalServerMs`          | number         | The executions of the input and their costs.                                                                                                                           |

The `progress` option takes a writable binding, such as `@expr/context_state`,
and is not passed to the command. `@expr/command` writes a table of the run's
progress indicators to the binding: an empty table when the run starts, then
the updated table each time an indicator starts, updates, or stops. The table
has one row per indicator and these columns:

| Column     | Value                                                                           |
| ---------- | ------------------------------------------------------------------------------- |
| `Time`     | When the indicator last started, updated, or stopped.                           |
| `ID`       | The indicator's number within the run, starting at `1`.                         |
| `Message`  | The latest progress message, or the closing message once the indicator stops.   |
| `Current`  | The latest count, `0` before the first update.                                  |
| `Total`    | The total count, or `null` when the indicator has none.                         |
| `Progress` | `Current / Total`, or `null` when the indicator has no total or a total of `0`. |
| `Done`     | Whether the indicator has stopped.                                              |

Declare the state slot in a surrounding `@block/context`, with an
`@expr/empty_table` default so that a query of the slot has typed columns
before the run starts. `@expr/command` runs when a block reads its context
entry, so the page below shows the resources beside the most recently
changed progress indicator:

```json
{
  "@block/context": {
    "extend": {
      "progress": {
        "@expr/state": {
          "defaults": {
            "@expr/empty_table": {
              "Time": "timestamp",
              "ID": "integer",
              "Message": "string",
              "Current": "number",
              "Total": "number",
              "Progress": "number",
              "Done": "boolean"
            }
          }
        }
      }
    },
    "block": {
      "@block/context": {
        "extend": {
          "resources": {
            "@expr/command": {
              "resource/list": { "progress": { "@expr/context_state": "progress" } }
            }
          }
        },
        "block": {
          "@block/column": [
            {
              "@block/table": {
                "from": {
                  "@expr/query": {
                    "from": { "@expr/get_context": "progress" },
                    "select": ["Message", "Current", "Total", "Done"],
                    "order_by": { "by": { "Time": "DESC" } },
                    "limit": 1
                  }
                }
              }
            },
            { "@block/table": { "from": { "@expr/get_context": "resources" } } }
          ]
        }
      }
    }
  }
}
```

A `progress` value that does not resolve to a writable binding fails the expression.

## Query execution options

The object forms of `@expr/query`, `@expr/range_query`, `@expr/timeseries_query`, and `@expr/unbound_query` accept `settings`, keyed by database dialect:

```json
{
  "@expr/query": {
    "sql": "SELECT l.id AS id, r.value AS value FROM l LEFT JOIN r ON l.id = r.id",
    "settings": { "clickhouse": { "join_use_nulls": 1 } }
  }
}
```

`settings` overrides connection defaults and typed options for the statement. Values are literal strings, numbers, or booleans. Noemata applies settings for the active database dialect. A setting the local executor cannot model sends the query to the database.

The same object forms accept typed execution options:

- `timeout: { "ms": 100, "on_timeout": "partial" }` sets the server execution budget. `"partial"` allows rows produced before the budget expires; `"reject"` requires completion. ClickHouse maps these to `max_execution_time` (seconds) and `timeout_overflow_mode` (`break` or `throw`). `ms: 0` disables ClickHouse's server time limit. This does not change the configured client request timeout.
- `all_columns: true` includes queryable columns normally omitted by `SELECT *`. ClickHouse enables `asterisk_include_alias_columns` and `asterisk_include_materialized_columns`. Omitted or false values leave configured settings unchanged.

The driver resolves options in this order: defaults, deployment `query_settings`, typed statement options, then statement `settings`. The remote cache uses the resolved settings. Explicit timeouts and expanded columns require remote execution.

ClickHouse data queries use the deployment's `db.clickhouse.readonly` level (default `1`) and `cancel_http_readonly_queries_on_client_close: 1`. At level `1`, ClickHouse rejects writes, DDL, temporary tables, table functions such as `url()` and `remote()`, and `SET` or `SETTINGS` clauses in authored SQL. Put per-query settings in the statement's `settings`; `settings.clickhouse` can't contain `readonly`. ClickHouse cancels a query on the server when its last Noemata subscriber disconnects or its owning workflow reaches its deadline. Administrative, file-store, and ingestion statements use separate clients and remain writable.

Declare execution options at the statement root. Composed tagged subqueries cannot declare `settings`, `timeout`, or `all_columns`. Separately evaluated `@expr/query` inputs have their own statement settings. Generated workflow joins carry internal requirements; an explicit root setting that conflicts with a requirement is rejected.

ClickHouse defaults to `join_use_nulls: 0` in Noemata. Set it to `1` when an outer join must fill missing scalar values with SQL `NULL`. Generated detection workflow joins request `1` explicitly.

Scalar `WITH` bindings can execute locally when their expressions are supported. ClickHouse bindings are visible in nested SELECTs by default; set `enable_global_with_statement: 0` for local scope only. In a nested SELECT, a source column or a SELECT alias with the same name as an inherited binding is read instead of the binding, as ClickHouse does, including in a join's ON condition. A query over a context table can therefore select columns named like view scalars and still run locally. Cycles, a binding named like a column of a table, aliased subquery, or join in the same SELECT, SELECT aliases that conflict with a binding declared by the same SELECT, ORDER BY a binding, and expressions whose errors cannot be preserved remain database queries.

UTC timestamp arithmetic with integral SECOND, MINUTE, HOUR, DAY, MONTH, and YEAR intervals can execute locally. Month and year intervals preserve the UTC time of day and clamp month ends. Interval arithmetic over non-UTC timestamps remains remote unless the expression explicitly normalizes the timestamp to UTC. ClickHouse uses `session_timezone: UTC` unless overridden, and external timestamp columns retain their declared time zones.

ClickHouse defaults to `cast_keep_nullable: 0` in Noemata. `CAST(nullable_numeric_column AS Float64)` rejects NULL rows; set `cast_keep_nullable: 1` to preserve source nullability. `toFloat64(column)` preserves NULL regardless of that setting.

## Two ways to write a query

**As a SQL string.** The quickest form — write SQL against your [view](../../frames/views.md). Reference context with `{name:Type}` placeholders; they bind from the surrounding parameters and filters without any manual substitution:

```json
{ "@expr/query": "SELECT count() FROM requests WHERE ServiceName = {service_name:String}" }
```

If you'd rather pass values explicitly than inherit them from context, use the `{ sql, parameters }` form:

```json
{
  "@expr/query": {
    "sql": "SELECT count() FROM requests WHERE ServiceName = {name:String}",
    "parameters": { "name": "checkout" }
  }
}
```

**As a structured query.** The object form — `from`, `select`, `where`, `group_by`, … — is easier to build up programmatically and to compose.

```json
{
  "@expr/query": {
    "from": "traces",
    "select": { "as": { "p95": "quantile(0.95)(Duration)" } },
    "group_by": "ServiceName"
  }
}
```

A structured `from` can call a table function, as text or as a `table_function` object. Each argument is a value expression or a nested call, and a table name such as `system.query_log` is an identifier argument. This query counts the queries in the current and versioned `query_log` tables of every replica:

```json
{
  "@expr/query": {
    "from": {
      "table_function": {
        "name": "clusterAllReplicas",
        "arguments": [
          "'default'",
          {
            "table_function": {
              "name": "merge",
              "arguments": ["'system'", "'^query_log(_[0-9]+)?$'"]
            }
          }
        ]
      }
    },
    "select": { "as": { "queries": "count()" } }
  }
}
```

The text form of that `from` is `"clusterAllReplicas('default', merge('system', '^query_log(_[0-9]+)?$'))"`. Text in `from` must be a table name or a table function call. A `{name:Identifier}` placeholder can stand for a name part, as in `default.{source:Identifier}`. Other text, such as a statement or a name with an alias or `FINAL`, is an error; write a subquery as a tagged level. Stored columns and rollups do not apply to a table function source. The database account's [`readonly` level and grants](../../connect-data/connect-a-database.md) decide which table functions a query can call.

In the structured form, `from` can itself be another query — nest one to layer a transformation over a base query (or over a shared `@expr/use` template) without writing a subquery by hand. Write the nested query in its **tagged** form — the bare tag name (`query`, `range_query`, `timeseries_query`, `unbound_query`), no `@expr/` prefix — and it composes as a **sub-query** in a single statement:

```json
{
  "@expr/query": {
    "from": { "query": "SELECT ServiceName, Duration FROM traces" },
    "select": { "as": { "p95": "quantile(0.95)(Duration)" } },
    "group_by": "ServiceName"
  }
}
```

Each tag sets the window behavior for its level: `range_query` requires a range, `timeseries_query` buckets, and `unbound_query` carries its own bounds. Macros at each level use that level's context. Tag every nested query that should compose into the same SQL statement. A prefixed `@expr/query` runs separately and sends its full result back as data. Large results can exceed the request body limit.

An expression in a `from` slot, `union_all` arm, or join source can return table data or a relation:

- Table data, such as the result of `@expr/query` or `@expr/data_table`, is sent with the query as an external table.
- A table name or table function call returned as text is read as if written directly in the slot. `{ "table_function": … }` and tagged queries such as `{ "query": … }` are also read as relations.
- `{ "identifier": … }` is read as one quoted name. `@expr/struct/query` builds these parts from expressions.
- Text is parsed as SQL, so `http-metrics` reads as a subtraction and `a.b` as table `b` in database `a`. Wrap a table name that comes from data, such as the `Table` column of `@expr/from_view_measures`, in `{ "@expr/struct/query": { "identifier": … } }`. View table names can contain `-` and `.`.
- A returned tagged query must match the query schema. Its own relation positions accept the same parts, and table data in those positions or a `with` CTE body is sent as an external table.
- Any other value fails the query. Text that is not a table name or a table function call fails too.

The editor checks the branches of `@expr/case` and the defaults of `@expr/state` in these positions against the same relation schema.

A returned relation cannot contain an `@expr/*` expression. Use `@expr/struct/query` to evaluate expressions while building the relation. A `with` CTE body expression must resolve to table data, which Noemata sends as an external table. CTE names remain local to their query level. [Building a query part with `@expr/struct/query`](#building-a-query-part-with-exprstructquery) shows how to read every replica of a cluster when `cluster` is set, in a query and in a resource.

A join source can also be an expression. If it returns table data, Noemata sends the data as an external table. This query prices each instance family's CPU using the `@opentelemetry` pricing table:

```json
{
  "@expr/query": {
    "from": {
      "query": {
        "from": "thread_cpu",
        "select": ["HostFamily", "CloudRegion", "ProcessCpuSeconds"],
        "group_by": ["HostFamily", "CloudRegion"]
      }
    },
    "as": "cpu",
    "left_join": {
      "from": { "@expr/from_arrow": { "file": "@frames/@opentelemetry/cloud_pricing.arrow" } },
      "as": "price",
      "on": "price.family = cpu.HostFamily AND price.region = cpu.CloudRegion AND price.category = 'compute' AND price.valid_until IS NULL"
    },
    "select": { "as": { "Dollars": "sum(cpu.ProcessCpuSeconds / 3600 * price.price_usd)" } }
  }
}
```

The pricing table keeps every past price with `valid_from` and `valid_until` dates; `price.valid_until IS NULL` selects current prices. GCP rows name a machine series and class (`e2-standard`), so this join on `HostFamily` matches only AWS and Azure families; `@frames/@opentelemetry/cloud_pricing.templates.json#/expr/compute_prices` derives the family from `host.type` for all three providers. An Arrow file's columns arrive nullable, so an unmatched row reads `NULL` in `price.price_usd` whatever `join_use_nulls` says. `@expr/paired_query` takes a table name as `from` and has no join, so a joined reading has no comparison pair.

`select`, `where`, `group_by`, `order_by`, and `limit` can each take an `@expr/*` expression. Noemata resolves the expression before compiling the query. In a `select` map, the expression can provide a column name while the `as` key remains the output name: `{ "as": { "Metric": { "@expr/get": "metric" } } }` selects the column named by `metric` and aliases it to `Metric`.

```json
{
  "@expr/query": {
    "from": "metrics_sum",
    "select": [{ "as": { "dow": "toDayOfWeek(TimeUnix)", "Metric": { "@expr/get": "metric" } } }],
    "group_by": "dow"
  }
}
```

Each `group_by` dimension can also be an expression. Use this form to make one dimension depend on a control while leaving the other dimensions fixed:

```json
{
  "@expr/query": {
    "from": "traces",
    "select": { "as": { "RequestCount": "count()" } },
    "group_by": ["ServiceName", { "@expr/get": "breakdown" }]
  }
}
```

A `where` that resolves to an **empty string drops the clause** — that is how a control spells "no filter" — and a `group_by` that resolves to nothing drops the grouping the same way:

```json
{
  "@expr/query": {
    "from": "logs",
    "select": { "as": { "EventCount": "count()" } },
    "where": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "scope" },
          "cases": { "Errors only": "SeverityText = 'ERROR'" },
          "default": ""
        }
      }
    }
  }
}
```

Anything that isn't SQL text is an error in `where` rather than being ignored: a predicate that silently disappeared would _widen_ the result set, showing rows you meant to exclude. A join's `on` stays literal — a join condition is structure rather than a filter.

Bind URL, control, and query-result values with `{name:Type}` placeholders. Add each value to the block context and reference its name in the SQL. Use `@expr/get` to read one cell from a single-row result. Noemata escapes each value according to its declared type or sends it to the database as a typed parameter. A quote in a bound value cannot change the SQL statement.

```json
{
  "@block/context": {
    "extend": {
      "endpoint": {
        "@expr/url_state": {
          "key": "endpoint",
          "schema": { "type": "string" },
          "defaults": "All endpoints"
        }
      },
      "busiest_host": { "@expr/get": "hosts.HostName" },
      "requests": {
        "@expr/query": {
          "from": "traces",
          "select": { "as": { "RequestCount": "count()" } },
          "where": {
            "@expr/case": {
              "lookup": {
                "from": { "@expr/get": "endpoint" },
                "cases": { "All endpoints": "HostName = {busiest_host:String}" },
                "default": "HostName = {busiest_host:String} AND ApiRoute = {endpoint:String}"
              }
            }
          }
        }
      }
    },
    "@block/stat": { "title": "Requests", "from": "requests", "value": "RequestCount" }
  }
}
```

The schemas preserve SQL positions inside `@expr/case` branches and state defaults.
For example, a branch in `where` must resolve to a predicate fragment, while a
branch in `select` can supply a select item or column list. Context keys, labels,
and fragment parameter values remain ordinary values. SQL editor completion uses
the declared position, including complete statements in `sql` fields.

Queries reject `@expr/handlebars` and `@expr/cel` in `select`, `where`, `group_by`, `order_by`, and a paired query's `background`, including inside an `@expr/case` branch. Both expressions insert values into SQL text without escaping. `noemata validate` reports each occurrence as `sql_text_interpolation`. Either expression can compute a parameter value in a `{ sql, parameters }` fragment because fragment parameters are bound values.

To reference the same subquery more than once — say either side of a self-join — name it as a CTE under `with` instead of inlining it twice. A `cte` body takes the same shapes as `from`: raw SQL or a tagged nested query.

```json
{
  "@expr/query": {
    "with": { "procs": { "cte": { "query": "SELECT pid, ppid, name FROM processes" } } },
    "from": "procs",
    "as": "parent",
    "left_join": { "from": "procs", "as": "child", "on": "parent.pid = child.ppid" },
    "select": { "as": { "parent_name": "parent.name", "ChildCount": "count(child.pid)" } },
    "group_by": "parent.name"
  }
}
```

A query level can use one join key: `inner_join`, `left_join`, `right_join`, `full_join`, or `cross_join`. Each key accepts one target or a list. The targets join in list order onto the relation built so far, so each `on` clause can reference aliases from earlier targets. Put joins of different kinds in nested query levels.

```json
{
  "@expr/query": {
    "from": "part_events",
    "as": "e",
    "left_join": [
      {
        "from": "partition_parts",
        "as": "p",
        "on": "e.Host = p.Host AND e.PartitionId = p.PartitionId"
      },
      { "from": "table_limits", "as": "t", "on": "e.Host = t.Host AND e.Table = t.Table" }
    ],
    "select": ["e.Table", "p.ActivePartCount", "t.PartsToDelayInsert"]
  }
}
```

ClickHouse evaluates a plain CTE body at each reference, including at each step of a recursive query that reads it. To evaluate the body once per statement, set `"materialized": true` on the `with` entry or use `AS MATERIALIZED` in SQL text. For example, `{ "cte": { "query": … }, "materialized": true }` compiles to `procs AS MATERIALIZED (…)`. A materialized CTE requires a raw SQL or tagged query body. Setting `materialized` on an evaluated `@expr/*` body is an error because Noemata sends the expression's rows as a table. Noemata sends `enable_materialized_cte = 1` with data queries. Materialized CTE bodies can read rollups under the same conditions as plain CTE bodies.

ClickHouse 26.8 rejects `MATERIALIZED` inside `WITH RECURSIVE`; Noemata reports a parse error for that form. Declare the materialized CTE in an outer `WITH` and put the recursive query in a subquery. Bound the recursion depth to stop cycles in the parent chain, such as a reused PID, before they reach ClickHouse's recursion limit:

```sql
WITH identities AS MATERIALIZED (
  SELECT HostName AS h, ProcessPid AS pid, ProcessParentPid AS ppid, ProcessName AS exe
  FROM procs GROUP BY h, pid, ppid, exe
)
SELECT root, uniqExact(pid) AS Processes
FROM (
  WITH RECURSIVE tree AS (
    SELECT h, pid, exe AS root, 0 AS depth FROM identities WHERE exe = 'claude'
    UNION ALL
    SELECT i.h, i.pid, t.root, t.depth + 1 FROM identities AS i
    INNER JOIN tree AS t ON i.h = t.h AND i.ppid = t.pid
    WHERE t.depth < 12
  )
  SELECT * FROM tree
)
GROUP BY root
```

### Combining queries with `UNION ALL`

A query level can use `union_all` to combine the rows from two or more arms. Each arm accepts the same values as a `from` slot: a table name, a table function call, a tagged nested query, or an evaluated `@expr/*` expression. Each arm contributes the rows of `SELECT * FROM <arm>`.

A union level has no `from`, `select`, `where`, or `group_by` of its own. It accepts `with`, `order_by`, `limit`, and the level options `resolution` and `timerange`. The `order_by` and `limit` clauses apply to the combined rows. Columns match by position, as in SQL, and the result uses the first arm's column names. Give every arm the same `select` columns in the same order.

Tag each arm separately to query different windows. This query combines the current window and the comparison window:

```json
{
  "@expr/query": {
    "union_all": [
      {
        "query": {
          "from": "traces",
          "select": { "as": { "Period": "'current'", "Requests": "count()" } }
        }
      },
      {
        "query": {
          "from": "traces",
          "select": { "as": { "Period": "'previous'", "Requests": "count()" } },
          "timerange": { "transform": { "shift": "previous_period" } }
        }
      }
    ],
    "order_by": { "by": { "Requests": "DESC" } }
  }
}
```

Under `@expr/timeseries_query`, tag each arm `timeseries_query` to bucket each arm's rows. To apply `where` or `group_by` to the combined rows, nest the union level in a `from` slot, as in `{ "from": { "query": { "union_all": [...] } }, "group_by": "Period" }`. In an operator position, a `union_all` body selects its own sources and does not use the incoming table.

### Column naming and aliases

- Select existing fields and measures by their declared names: `"select": ["ServiceName", "RequestCount"]`. Set display labels with block titles or view-scalar titles.
- Give computed values explicit output names. Keep aliases that disambiguate joined readings or provide a shared output contract across switchable expressions or reusable blocks.
- Name event and entity counts with a singular noun followed by `Count`: `FailedRunCount`, `ErrorCount`, `SessionCount`. Include the counted entity when narrowing the meaning, such as `ErrorSessionCount`. Reserve collection names for collections and use `Rate` or `Share` for rates and ratios.
- When changing an output name, update chart channels, table and KPI columns, imported blocks, context consumers, deferred join keys, workflow expressions, and drawer parameters together. Give deferred readings distinct names when their meaning differs from a host column.
- Review timestamp conversions independently of aliases. Preserve functions that convert timestamp types, precision, or units when simplifying a projection.

### A string is SQL; `{ identifier }` is one name

In a value position — a `select` item or `as` map value, `group_by`, `order_by`, a window's `partition_by` — a string is spliced as SQL. So `parent.name` above is a qualification (the `name` column of the relation aliased `parent`), and `count(child.pid)` is a call.

To name a single column instead of writing SQL, use `{ "identifier": … }`. The dialect quotes it, which reaches names SQL text cannot: a flattened attribute key like `http.status_code` (as text that reads as the `status_code` column of a relation `http`), a name holding a space, or one spelling a reserved word.

```json
{
  "@expr/query": {
    "from": "logs",
    "select": [{ "identifier": "http.status_code" }, { "as": { "RequestCount": "count()" } }],
    "group_by": { "identifier": "http.status_code" }
  }
}
```

### Sorting: by name, or by an expression

`order_by` takes three forms. `{ "by": { "RequestCount": "DESC" } }` sorts by columns the query produced — each name is quoted, so it reaches a column SQL text could not spell. A bare string is SQL, sorted ascending. To sort by an **expression** in a stated direction, pair them:

```json
{
  "@expr/query": {
    "from": "traces",
    "select": ["ServiceName", { "as": { "RequestCount": "count()" } }],
    "group_by": "ServiceName",
    "order_by": ["count()", { "desc": {} }]
  }
}
```

The `by` form cannot express that: its keys are _names_, and an unaliased aggregate has none — `ORDER BY "count()"` names a column the query never produced. Either alias the aggregate in the `select` and sort by that alias, or pair the expression with a direction as above.

Names live under `by` (and `{ "all": {} }` sorts by every projected column) so that a bare object is always an expression: `{ "identifier": "desc" }` sorts by the column named `desc`, never by a column named `identifier`.

A `group_by` dimension the `select` doesn't project is added to it for you, so charts and tables can read the dimension back by name. It goes in exactly as you wrote it, so the database names the column — grouping by `m.MetricName` gives one called `MetricName`. When you want to fix the name, project the dimension through `as` yourself; that also suppresses the automatic prepend:

```json
{ "select": { "as": { "MetricName": "m.MetricName" } }, "group_by": "m.MetricName" }
```

Output names live under `as`, so a bare object in a select item is always a value expression and no name is reserved: `{ "as": { "identifier": "ServiceName" } }` selects `ServiceName AS "identifier"`, while `{ "identifier": "ServiceName" }` selects the column of that name.

### Building a query part with `@expr/struct/query`

`@expr/struct/query` builds one part of a structured query with expressions in its value positions. It returns the part in the form expected at that query position, with each expression replaced by its value. Use it when the query part varies, such as in an `@expr/case` branch. Expressions inside plain objects in a branch remain unevaluated.

| Kind                     | Body                                                                           | Result                       |
| ------------------------ | ------------------------------------------------------------------------------ | ---------------------------- |
| `expression`             | a value expression: SQL text, `{ "sql", "parameters" }`, or `{ "identifier" }` | the value expression         |
| `identifier`             | a column or table name                                                         | `{ "identifier": … }`        |
| `table_function`         | `{ "name", "arguments" }`; the name and each argument may be expressions       | `{ "table_function": … }`    |
| `query`, `unbound_query` | a query level                                                                  | the level under the same tag |
| `select`                 | a `select` clause                                                              | the clause                   |
| `sort`                   | an `order_by` clause                                                           | the clause                   |

This `@expr/query` `from` reads the query log of every replica when the `cluster` value is set, and of one server when it is `null`. Both branches return a `table_function` part:

```json
{
  "from": {
    "@expr/case": {
      "lookup": {
        "from": { "@expr/get": "cluster" },
        "null": {
          "@expr/struct/query": {
            "table_function": { "name": "merge", "arguments": ["'system'", "'^query_log$'"] }
          }
        },
        "default": {
          "@expr/struct/query": {
            "table_function": {
              "name": "clusterAllReplicas",
              "arguments": [
                "_cluster_name",
                {
                  "table_function": { "name": "merge", "arguments": ["'system'", "'^query_log$'"] }
                }
              ]
            }
          }
        }
      }
    }
  }
}
```

In `@expr/query`, `select`, `where`, and `group_by` read the result of `@expr/struct/query`. An expression in `order_by` must resolve to `{ "by" }` or `{ "all" }`; a `sort` part must use one of those forms. An expression in `from` can return an `identifier`, `table_function`, or tagged query part (`query`, `range_query`, `timeseries_query`, or `unbound_query`). A text result fails, so use an `identifier` part to name a table; the part quotes the name as one identifier.

A resource `from`, such as the `query.from` of an inline view, has different rules. Noemata evaluates resource expressions before planning the resource. A resource `from` accepts table name text, a `table_function` part, or a tagged query; it rejects an `identifier` part. This resource template reads `source`, a table name such as `system.query_log`, from every replica when a cluster is set:

```json
{
  "@expr/case": {
    "lookup": {
      "from": { "@expr/get": "cluster" },
      "null": { "@expr/get_context": "source" },
      "default": {
        "@expr/struct/query": {
          "table_function": {
            "name": "clusterAllReplicas",
            "arguments": ["_cluster_name", { "@expr/get_context": "source" }]
          }
        }
      }
    }
  }
}
```

### `grouping_sets`

For several groupings of the same source in a single scan, `group_by` takes a `{ "grouping_sets": … }` object with two shapes. The **map** form names each set:

```json
{
  "@expr/query": {
    "from": "spans",
    "select": [{ "as": { "grouping": { "grouping": {} }, "total": "sum(Duration)" } }],
    "group_by": {
      "grouping_sets": {
        "by_service": ["ServiceName"],
        "total": []
      }
    }
  }
}
```

The **positional** form is an array of sets and yields the set index as the label:

```json
{ "group_by": { "grouping_sets": [["ServiceName"], []] } }
```

The `{ grouping: {} }` placeholder in a select value lowers to a `CASE` over the bitmask of the union of dimensions and projects the map key (or the zero-based index, as a string, on the positional form). ClickHouse's own `GROUPING(<col>)` written as SQL text passes through unchanged, so both surfaces are reachable — the placeholder is a distinct authored shape rather than a magic string. Two sets with the same dimensions are rejected: their rows share a bitmask, so no label distinguishes them at result time.

The union of dimensions is prepended to the `select` so every dimension appears as a column; a row from a set that omits the dimension carries the column type's default (an empty string for `String`, zero for numerics). Use `Nullable(<T>)` on the source column when the omitted-set row should carry real NULLs, or filter by the projected `{ grouping: {} }` column rather than by dimension value.

A grouping-sets query reads a rollup when one rollup declaration stores the keys of every set and every aggregate the query writes ([rollups](../../accelerators/database-resources.md#rollups)).

To read one set inside the same statement, wrap the grouping-sets query as a CTE and filter on the label. The outer select then returns the shape a plain `group_by` returns:

```json
{
  "with": {
    "all_metrics": {
      "cte": {
        "@expr/query": {
          "from": "spans",
          "select": [{ "as": { "grouping": { "grouping": {} }, "total": "sum(Duration)" } }],
          "group_by": { "grouping_sets": { "by_service": ["ServiceName"], "total": [] } }
        }
      }
    }
  },
  "from": "all_metrics",
  "where": "grouping = 'by_service'",
  "select": ["ServiceName", "total"]
}
```

### Reading sets in separate blocks

A CTE belongs to one statement, so blocks that each read a different set through a CTE each run the grouping-sets query. To run it once, put it in a `@block/context` `extend` and read each set from the shared table with `@expr/grouping_set`:

```json
{
  "@block/context": {
    "extend": {
      "runs": {
        "@expr/query": {
          "from": "workflow_runs",
          "select": [
            {
              "as": {
                "grouping": { "grouping": {} },
                "runs": "count()",
                "failed": "countIf(Status = 'failed')"
              }
            }
          ],
          "group_by": {
            "grouping_sets": {
              "totals": [],
              "by_workflow": ["WorkflowRef"],
              "by_cause": ["Cause"]
            }
          }
        }
      }
    },
    "block": {
      "@block/table": {
        "from": {
          "@expr/grouping_set": {
            "from": { "@expr/get": "runs" },
            "set": "by_workflow",
            "select": ["WorkflowRef", "runs"],
            "order_by": { "by": { "runs": "DESC" } },
            "limit": 5
          }
        }
      }
    }
  }
}
```

`set` is a map key, or a zero-based index on the positional form: `"set": 1` reads the second set. `grouping` is the column that holds the label and defaults to `grouping`. When the source table has no label column, the expression fails with an error that names the column it looked for.

The other options are a query body (`select`, `where`, `order_by`, `limit`, `with`, a join) and mean what they mean in `@expr/query`. `@expr/grouping_set` runs one query over the shared table: an inner `WHERE grouping = '<set>'` selects the set's rows, the body runs over those rows, and the label column is dropped from the result. That query does not apply the page's time range or filters, because the shared table was computed under them, and the result keeps the shared table's time window. The in-memory planner runs that query when it supports every clause, in the SQL worker where one is configured. Otherwise the database runs it, with the shared table uploaded as an external table. Without a body, the result is the set's rows with the column types, formats, and labels of the shared table.

The rows still contain the columns of dimensions that only other sets group by, filled with type defaults. List the columns you want in `select`.

In a pipeline, `@expr/grouping_set` reads the incoming table:

```json
{ "@expr/pipeline": [{ "@expr/get": "runs" }, { "@expr/grouping_set": { "set": "totals" } }] }
```

### Filtering one set

A grouping set cannot have its own `where`. `GROUP BY GROUPING SETS` adds each input row to the aggregates of every set in one pass, so a row-level `-If` condition applies to all sets alike. To aggregate only some rows for one set, add an aggregate with that condition (`"failed": "countIf(Status = 'failed')"` above) and read it from that set. Every set computes every aggregate in the `select`.

### Whole-window and bucketed sets together

`@expr/timeseries_query` adds `_time_bucket` to every grouping set, so every row has a bucket. To combine a set over the whole window with bucketed sets in one statement, use `@expr/query` with an explicit `resolution`, and list `_time_bucket` only in the bucketed sets:

```json
{
  "@expr/query": {
    "from": "spans",
    "resolution": "high",
    "select": [{ "as": { "grouping": { "grouping": {} }, "total": "sum(Duration)" } }],
    "group_by": {
      "grouping_sets": { "window_total": [], "per_bucket": ["_time_bucket"] }
    }
  }
}
```

Rows of the whole-window set hold the default value in `_time_bucket`. `@expr/grouping_set` keeps that column like any other dimension column, so leave it out of the reader's `select`.

## `resolution` and `transform`

Alongside the body, the four query expressions take two options that shape the window a query runs over: `resolution` decides how finely it's bucketed, and `transform` decides _which_ window is queried. `resolution` is a query-level knob and sits next to `from`/`select` (or next to `sql`); `transform` is an adjustment to the window, so it lives under a `timerange` key:

```json
{
  "@expr/timeseries_query": {
    "from": "spans",
    "select": { "as": { "RequestCount": "count()" } },
    "resolution": "low",
    "timerange": { "transform": { "shift": "previous_period" } }
  }
}
```

`@expr/query`, `@expr/range_query`, and `@expr/timeseries_query` take exactly these two. `@expr/unbound_query` takes them too — and since it ignores the surrounding range, its `timerange` also carries the explicit `start`/`end` bounds.

### `resolution`

How finely the window is bucketed: `"low"` aims for ~12 buckets, `"high"` for ~64. The bucket _size_ is derived from the active range and snapped to a round interval, so the same resolution gives coarser buckets on a wider window — a chart keeps its shape as you zoom out instead of growing more points.

`@expr/timeseries_query` defaults to `"high"`; drop to `"low"` for a sparkline or a small multiple, where 64 points is just noise. The other three set no resolution unless you ask for one — and without one there's no `_time_bucket` to group by.

A third value, `"none"`, states "no bucketing" outright — the same effect as omitting `resolution`, but explicit, so an expression can resolve to it. `@expr/query`, `@expr/range_query`, and `@expr/unbound_query` all accept it; `@expr/timeseries_query` rejects it, since a timeseries is defined by its buckets (reach for `@expr/query` when you want a single whole-window reading). Like the query body's other options, `resolution` can itself be an `@expr/*` expression, so a chart's granularity can follow a control.

#### Bounding the bucket width

Because a level targets a bucket _count_, the width it produces shrinks as the window narrows — and a bucket narrower than the source's emission cadence holds at most one sample. Anything that needs two samples to mean something (a counter delta, an observed span) is then undefined, and the chart goes blank on short windows. Write the level as an object to put bounds on the width it may resolve to:

```json
{
  "@expr/timeseries_query": {
    "from": "metrics_sum",
    "select": { "as": { "Rate": "CounterRate" } },
    "resolution": { "high": { "min_interval": { "value": 1, "unit": "minutes" } } }
  }
}
```

`min_interval` floors the width and `max_interval` caps it; both take a `{ value, unit }` interval whose `value` is a positive whole number, and either may be given alone. Nothing else may sit beside the level — a bound written one level too high (`{ "high": {}, "min_interval": … }`) is rejected rather than silently ignored. A bound only binds when the derived width would cross it — at a wide window the level still picks its own width, so this costs no fidelity where none is needed. Floor a metric at a small multiple of its scrape interval (a 30s scrape needs at least `1m`) and its rates stay defined at any window. A bound is satisfied by the nearest round width that respects it rather than taken verbatim, so `45s` yields `1m`.

#### Fixing the bucket width

To name the width outright, write `{ "interval": … }` instead of a level:

```json
{
  "@expr/timeseries_query": {
    "from": "spans",
    "select": { "as": { "RequestCount": "count()" } },
    "resolution": { "interval": { "value": 5, "unit": "minutes" } }
  }
}
```

The interval is used verbatim at every window, so the bucket count grows with the window: a 5-minute width over a week is 2,016 buckets. Use it where the buckets must match a known grid, such as a series compared against a scheduled evaluation or against another fixed-width series, and a level everywhere the chart is the consumer. The same value can come from an expression, like the level forms.

### `timerange.transform`

Under the `timerange` key, `transform` moves, grows, or replaces the window the query runs over. Three variants:

- **`{ "shift": … }`** moves the window. `"previous_period"` moves it by the comparison selected in the time picker's comparison dropdown (see [Comparison windows](#comparison-windows)). An explicit interval (`{ "value": -7, "unit": "days" }`) moves it by a fixed amount, negative for backwards.
- **`{ "expand": … }`** grows the window symmetrically, by an interval on each side — `{ "value": 1, "unit": "hours" }` buys an hour of lead-in and lead-out. `_time_start` and `_time_end` follow the grown window. In a workflow, `expand` reads rows after the occurrence ends and moves `_time_end` past it.
- **`{ "window": … }`** replaces the window with one of the given width that ends where the current window ends — `{ "value": 1, "unit": "hours" }` reads the trailing hour whatever the current width is. A workflow's occurrence window is a few minutes wide, so a workflow that needs the last hour ending at the occurrence uses this. The interval must be a positive whole number of units.

A chart draws an `expand`ed or `window` series against the frame's own window, the way it draws the unshifted data: rows before the window's start fall outside the axis unless the mark's `x.domain` widens it. Only a `shift` moves rows onto the current axis.

An interval is `{ value, unit }`, where `unit` is one of `milliseconds`, `seconds`, `minutes`, `hours`, `days`, `weeks`, `months`, or `years`.

The transform applies to the whole query — the time filter and the bucket grid both follow the transformed window. So a shifted timeseries carries the grid of its own earlier window, and a chart gap-fills against that grid before aligning the series onto the current window, where it overlays the unshifted data.

`transform` takes an expression, so which window is compared can follow a control — `{ "transform": { "@expr/case": {"lookup": {"from": {"@expr/get": "compare_to"}, "cases": {"week": {"shift": {"value": -7, "unit": "days"}}}, "default": {"shift": "previous_period"}}} } }`. The same holds inside an [`@expr/paired_query`](#exprpaired_query)'s `background`, whose shifted query is an ordinary query and resolves its own window.

### Comparison windows

`"previous_period"` means the comparison selected in the time picker. The timerange carries an optional comparison offset, such as one day or one week earlier:

- `settings.default_timerange` sets the initial offset with `comparison` (`{ "from": "now-4h", "comparison": { "value": -1, "unit": "days" } }`). Without `comparison`, the comparison is off.
- The comparison dropdown of [`@block/timerange`](../blocks/inputs-and-controls.md#blocktimerange-and-blockquery_bar) changes the offset or turns the comparison off. The URL stores the offset in the `compare` parameter (`compare=-1d`). A URL with a window but no `compare` uses the comparison of the route's `default_timerange`, matched to the window's width; `compare=off` turns it off.
- `{ "shift": "previous_period" }` moves the query's own window by the offset, including a window that `@expr/unbound_query` sets.
- With the comparison off, a query with `{ "shift": "previous_period" }` reads an empty window and returns no rows, and an [`@expr/paired_query`](#exprpaired_query) drops a `previous_period` background.

Declare `{ "timerange": { "transform": { "shift": "previous_period" } } }` as the `background` of an [`@expr/paired_query`](#exprpaired_query), and each metric comes back holding both readings. A [`@block/stat`](../blocks/visualization.md#blockstat) renders them as its number and the comparison beneath it. With the comparison off, the stat shows only the number.

The whole `background` is expressible too, and it accepts `false` — so one control can switch which window is compared _and_ turn the comparison off, with the stat degrading to a plain number rather than erroring:

```json
{
  "background": {
    "@expr/case": {
      "lookup": {
        "from": { "@expr/get": "compare_to" },
        "cases": {
          "none": false,
          "week": { "timerange": { "transform": { "shift": { "value": -7, "unit": "days" } } } }
        },
        "default": { "timerange": { "transform": { "shift": "previous_period" } } }
      }
    }
  }
}
```

```json
{
  "@block/context": {
    "extend": {
      "totals": {
        "@expr/paired_query": {
          "from": "metrics_sum",
          "select": ["Cost"],
          "resolution": "low",
          "background": { "timerange": { "transform": { "shift": "previous_period" } } }
        }
      }
    },
    "@block/stat": {
      "title": "Cost",
      "format": { "currency": "USD" },
      "from": "totals",
      "value": "Cost"
    }
  }
}
```

One entry, four queries: `resolution` buckets the rows for the sparkline, the whole-window reading for the headline comes back folded into the same column, and the background runs both grains again over the shifted window. This is what the shipped packs use for their KPI rows — declare it once in a `@block/context`, then let each stat pick its column with just a `value`.

### Comparing two windows by hand

A `background` covers the comparisons a paired query can run itself. Anything else — a background that differs by a `where`, or one you want to join other columns against — is an ordinary join whose target carries its own `timerange.transform`. Every nested query is compiled as a sealed subquery with its own window, so the shifted side's macros resolve against _its_ window and a rate denominator stays per-window:

```json
{
  "@expr/query": {
    "from": { "query": { "from": "spans", "select": { "as": { "RequestCount": "count()" } } } },
    "as": "cur",
    "cross_join": {
      "from": {
        "query": {
          "from": "spans",
          "select": { "as": { "RequestCount": "count()" } },
          "timerange": { "transform": { "shift": "previous_period" } }
        }
      },
      "as": "prev"
    },
    "select": { "as": { "RequestCount": "cur.RequestCount", "Background": "prev.RequestCount" } }
  }
}
```

## Querying the table in hand

`@expr/query`, `@expr/range_query`, `@expr/timeseries_query`, and `@expr/unbound_query` are also [pipeline](combinators-and-templates.md) operators. Drop the `from` and the incoming table becomes the driving relation, so `select`, `where`, and `group_by` read its columns and a join key joins another relation against it. `as` names the incoming table for a join's `on`:

```json
{
  "@expr/pipeline": [
    { "@expr/query": "SELECT ServiceName, Duration FROM spans" },
    {
      "@expr/query": {
        "select": { "as": { "ServiceName": "ServiceName", "p95": "quantile(0.95)(Duration)" } },
        "group_by": "ServiceName"
      }
    }
  ]
}
```

A step over an incoming table runs in memory when every source and expression is supported. The local planner accepts column projections, `count()`, `order_by`, `limit`/`offset`, and `where` comparisons (`=`, `!=`, `<`, `<=`, `>`, `>=`), `AND`/`OR`/`NOT`, and `IS NULL`/`IS NOT NULL`. The planner also accepts `IN`/`NOT IN` with nonempty constant string or integer lists of matching types; integers must fit the input type. Tuple, floating-point, and subquery membership fall back to the database. ClickHouse membership follows `transform_null_in` (default `0`): `0` propagates NULL inputs and ignores NULL list entries; `1` matches NULL to NULL. ClickHouse also accepts `isNull` and `isNotNull`. Predicates can reference supported primitive columns, literals, and bound parameters; null predicates discard the row. Unsupported types or expressions send the whole query and its input table to the database. An [`@expr/filter`](transforms.md#exprfilter) step always runs in the client. SQL queries over in-memory tables also support searched and simple `CASE`, including nested cases and an implicit NULL when ELSE is omitted. Give computed SELECT expressions an explicit alias; an unaliased computation falls back to the database when its generated output name is not implemented. A SELECT alias named like a source column is read instead of the column in GROUP BY, HAVING and ORDER BY, as ClickHouse does. In WHERE and the SELECT list, a name that is also an alias of another value falls back to the database. ClickHouse additionally supports `if`, `multiIf`, and `caseWithExpression`; unsupported branch types or expressions send the whole query to the database. The in-memory planner supports `startsWith` and string `concat` expressions.

Local SQL also supports ordinary `GROUP BY`, `COUNT(*)`, `COUNT(expression)`, `SUM(expression)`, `MAX(expression)`, `ANY(expression)`, temporal `MIN(expression)`, and `HAVING`. These aggregates ignore NULL arguments. ANY selects one non-null value; do not rely on which value it selects when a group contains different values. SUM accepts numeric and boolean inputs and preserves ClickHouse's widened result types and 64-bit overflow behavior. ClickHouse SUM, MAX, and ANY over non-nullable arguments require an explicit `aggregate_functions_null_for_empty` setting to determine empty-input behavior. HAVING filters completed groups and can use aggregates omitted from SELECT; ClickHouse also permits unambiguous SELECT aliases. Supported grouped aggregates accept `FILTER (WHERE predicate)` and ClickHouse's corresponding `-If` forms. Each predicate selects rows for that aggregate while preserving groups and the inputs to sibling aggregates. ClickHouse predicates must be boolean or UInt8 expressions; NULL predicates do not contribute. Filtered window aggregates, other aggregate functions, DISTINCT aggregates, and grouping sets use the database.

SQL joins can run locally when both inputs are available in memory. INNER, LEFT, RIGHT, and FULL joins support matching primitive equality keys (including NULL-safe `IS NOT DISTINCT FROM`) and additional supported ON conditions; CROSS joins are also supported. Select columns explicitly and alias equal-named columns. ClickHouse requires explicit `ALL` join syntax or configured `join_default_strictness: ALL`. Outer joins extending non-nullable columns also require configured `join_use_nulls`, so the local executor can reproduce NULLs or type defaults. Unsupported join modifiers, key types, or unknown settings send the query to the database. String ordering uses ClickHouse's UTF-8 ordering. Local queries also support COALESCE and ClickHouse numeric addition, preserving nullable results and integer overflow behavior. Function names follow ClickHouse's case rules: COUNT, MAX, COALESCE and IF are case-insensitive, while multiIf and plus are case-sensitive.

Local ClickHouse queries also support two array functions:

- `has(array, value)` returns `1` when an element equals `value` and `0` otherwise. A NULL `value` matches a NULL element; a NULL array has no elements. The elements and `value` must both be strings, both booleans, or both numbers. An `Int64` or `UInt64` compared with a float falls back to the database.
- `arrayJoin(array)` returns one row per array element and drops rows whose array is empty or NULL. Every `arrayJoin` call in a SELECT must read the same array. Calls can appear in SELECT items, WHERE, GROUP BY, window functions, and aggregate arguments. In grouped queries, SELECT items, HAVING, and ORDER BY can read the element only when it is a grouping key. Calls over different arrays run in the database.

A step must be the structured form. SQL text and `{ sql }` bodies carry their source inside the SQL, which has no slot for the incoming table, so they stay standalone.

Each tag keeps its own behaviour as an operator: `@expr/range_query` still requires a time range, `@expr/unbound_query` still takes its window explicitly, and `@expr/timeseries_query` still buckets by `_time_bucket`. `@expr/paired_query` has no operator form — it is always the outermost query.

## `@expr/query`

The everyday query. Returns a table, bound to the surrounding time range when there is one (and runs unbound when there isn't). Feed it to a `@block/table`, a `@block/stat`'s value, or a non-temporal chart.

```json
{ "@expr/query": { "from": "spans", "select": { "as": { "avg_duration": "avg(Duration)" } } } }
```

## `@expr/timeseries_query`

A query that returns one row per time bucket — the right source for a line or area chart over time. It injects `_time_bucket` into `select` and `group_by` and picks a bucket size from the active range, so you don't have to. That's [`resolution`](#resolution) defaulting to `"high"`.

```json
{ "@expr/timeseries_query": { "from": "spans", "select": { "as": { "RequestCount": "count()" } } } }
```

**Bucketing is per level.** A [tagged sub-query](#two-ways-to-write-a-query) in `from:` compiles as its own level with its own window macros, so the outer query's `resolution` does not reach into it — and a `_time_bucket` written there resolves against nothing. Tag the inner query `timeseries_query` as well (or give a `query` tag its own `resolution`) and it buckets in its own right, `_time_bucket` prepended for you at both levels. That is what a reading needing an inner aggregate first looks like — a per-series delta bucketed before it is summed:

```json
{
  "@expr/timeseries_query": {
    "from": {
      "timeseries_query": {
        "from": "io",
        "select": ["Host", "Device", { "as": { "Delta": "max(Bytes) - min(Bytes)" } }],
        "group_by": ["Host", "Device"],
        "resolution": "low"
      }
    },
    "select": ["Host", { "as": { "Bytes": "sum(Delta)" } }],
    "group_by": "Host",
    "resolution": "low"
  }
}
```

## `@expr/paired_query`

Runs one query body twice — as a **foreground** and a **background** — and returns both in one table, so a comparison is one entry instead of two queries wired together by hand. Structured-only: every selected metric needs a declared output name, since that name is what the background pairs against.

`select` is an ordinary select clause, so a bare entry names itself and an aliased one names its key — `["Cost", "ErrorRate", { "AvgDuration": "avg(Duration)" }]` declares `Cost`, `ErrorRate` and `AvgDuration`. Selecting a view scalar is just its name. A bare _expression_ names itself too (`"avg(Duration)"` comes back under that literal text), so alias it unless you mean to reference it that way.

```json
{
  "@expr/paired_query": {
    "from": "metrics_sum",
    "select": { "Cost": "sum(Value)" },
    "resolution": "none",
    "background": { "timerange": { "transform": { "shift": "previous_period" } } }
  }
}
```

`background` says only how the background differs:

- **`timerange`** — the same metric over the window moved by a `shift`, such as `previous_period` for the selected comparison. Only a shift is accepted: each metric's two readings are paired by row position, so the background window has to keep the foreground's length and resolution, and an `expand` or `window` transform is rejected.
- **`select`** — a different metric over the _same_ window, keyed by the foreground alias it stands against: `{ "select": { "ErrorCount": "count()" } }` makes `count()` the background of `ErrorCount`. It is also how you compare two slices of a dimension — write the pair as conditional aggregates, `countIf(Version = 'canary')` against `countIf(Version = 'stable')`.

**Each metric keeps its own name.** `Cost` stays `Cost`; when a background is declared it holds a pair of `foreground` and `background` values instead of a single number. The column's own shape is what tells a block to unpack it — nothing is renamed, there is no suffix to memorise, and a `Tuple(foreground …, background …)` you select yourself is a pair on the same terms. With no background declared, the result is exactly what a plain query would have returned.

`resolution` decides the shape and is required. `"none"` returns the metrics as one scalar row. `"low"` or `"high"` bucket them **and** fold each metric's **whole-window** reading into the same column, so `Cost` becomes a `{ window, series }` struct — `window` the headline (constant across rows), `series` the per-bucket value, each of those a `foreground`/`background` pair when a background is declared. That one column feeds a stat's headline number _and_ its sparkline, which is why a stat over a paired query authors only `value`.

The whole-window reading is always its own unbucketed query rather than a rollup of the buckets: a bucketed query measures each row over one bucket, so a whole-window number taken from it would divide a rate by the wrong amount of time, and a percentile of percentiles is not a percentile.

Likewise, a background over a _different window_ is a second query, while a background over the same window is only an extra column — so comparing two metrics costs nothing extra.

Because a paired column holds two values rather than one, a block has to know to unpack it — [`@block/stat`](../blocks/visualization.md#blockstat) does. Handed to a block that doesn't, a paired column won't render meaningfully, and a result containing one can't be used as the `from:` of another query. A paired query is also always the outermost query: there's no bare `paired_query` tag to nest inside a `from`. Declare no background and none of this applies: the result is an ordinary table.

## `@expr/range_query` (special case)

Like `@expr/query` but it _requires_ a time range in scope and throws if there isn't one. Reach for it only when running a query without a window would be a bug you'd rather catch loudly.

```json
{
  "@expr/range_query": { "from": "spans", "select": { "as": { "avg_duration": "avg(Duration)" } } }
}
```

## `@expr/unbound_query` (special case)

Ignores the surrounding time range entirely; you pass an explicit `timerange` with `start`/`end` bounds (or none). Use it for a fixed comparison window — "last 30 days regardless of what the page shows".

Each bound is a `TimeBound`, the same grammar the time picker uses: date math (`"now-30d"`, `"now-1d/d"`), an ISO timestamp (`"2026-05-30T00:00:00Z"`), or a `{ value, unit }` interval — plus a raw unix-ms number for a truly fixed instant. `end` is optional and defaults to now, so `{ "start": "now-30d" }` is a rolling 30-day window. Prefer date math to a frozen number: `"now-30d"` means the same thing whenever the query runs, keeping the query portable. Both bounds can also be `@expr/*` expressions. [`resolution` and `timerange.transform`](#resolution-and-transform) work here too, against that explicit window (`transform` sits in the same `timerange` object as the bounds).

```json
{
  "@expr/unbound_query": {
    "from": "metrics_sum",
    "select": ["Cost"],
    "timerange": { "start": "now-30d" }
  }
}
```

## `@expr/autocomplete` (special case)

Not a data query — it resolves to a list of suggestions for a field (column names, or matching values for a search prefix). It's what backs a `@block/field_filter`; you rarely author it directly. Suggestions are drawn from the view tables that define the field; pass `table` to pin one explicitly (the filter blocks forward their own `table` prop for you).

```json
{ "@expr/autocomplete": { "field": "StatusCode", "value": { "@expr/get_context": "input" } } }
```
