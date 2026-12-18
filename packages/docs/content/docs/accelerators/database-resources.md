---
title: 'Database resources'
description: 'Declare extracted columns, skip indexes, projections, rollups and inline views for the tables your frames read, and the physical tables themselves, in *.resources.json files.'
---

A `*.resources.json` file inside a frame's folder declares stored columns, skip indexes, projections, and rollups used by that frame's view. It can also declare [inline views](#inline_view), named queries that the frame's tables read without a database object, and [physical tables](#table) with their columns.

`noemata validate` and the publish gate check every resources file. `noemata publish` installs the resources before the new revision is served; see [Installing](#installing).

This file, `@frames/logs/acceleration.resources.json`, sits next to `@frames/logs/index.frame.json`, whose view has a `logs` table:

```json
{
  "resources": {
    "pod_name": {
      "enabled": true,
      "column": {
        "table": "logs",
        "expression": "ResourceAttributes['k8s.pod.name']",
        "index": "bloom_filter"
      }
    },
    "by_pod": {
      "enabled": true,
      "projection": {
        "table": "logs",
        "order_by": ["ResourceAttributes['k8s.pod.name']", "Timestamp"]
      }
    }
  }
}
```

## Entries

Each key under `resources` declares one resource. Keys start with a letter or `_` and contain letters, digits, `_` or `-`. Each entry requires `enabled` and contains either a kind (`column`, `projection`, `rollup`, `inline_view` or `table`) or a `use` of a resource template ([Templates](#templates)). A template cannot define an `inline_view` or a `table`.

Publication installs entries with `enabled: true`. It checks the names and structure of entries with `enabled: false`, but does not install them or check whether the database can install them. Publication retires a resource that an earlier revision installed for a now-disabled entry.

`enabled` accepts `true`, `false`, or a [resource expression](#resource-expressions) that evaluates to a boolean. A deployment setting can control whether the deployment installs the entry. Validation, `noemata resource list`, `@expr/from_resources`, and publication use the evaluated value. If evaluation fails or returns a non-boolean value, validation reports an issue at the entry's `enabled`, and the entry is omitted from the resolved resources.

`noemata resource enable <path>#<name>` and `noemata resource disable` set the resource's `enabled` field to `true` or `false`. The boolean replaces any resource expression. For a file managed by an installed pack, the commands write the field to its `.overrides.json` ([CLI reference](../reference/cli-commands.md#resource)). The change takes effect on publish.

A resource's identity is `<file path>#<key>`, such as `@frames/logs/acceleration.resources.json#pod_name`. An entry that an override file adds or changes keeps the path of the file it overrides. Renaming the key, or moving or renaming the file, declares a new resource: the old objects are retired and the new ones installed and backfilled.

The `column`, `projection` and `rollup` kinds accept these fields:

- `table` (`column`, `projection`) or `from` (`rollup`) — a table alias of the view of the frame that holds the file: the deepest frame at or above the file's folder. The resource uses that route's scoped view, including its `scope.where` filters and bound route params. A file in `@frames/services/checkout/` binds `ServiceName` to `checkout` through `services/{ServiceName}` or a concrete override. A file whose frame leaves a `{Name}` segment without a value, or that no frame holds, is rejected. Validation resolves the alias to its physical table.
- `async` — optional, defaults to `false`. When `true`, publication serves the revision before the resource mutations and backfill finish.

Column expressions, projection items, and rollup dimensions resolve against the view table that `table` or `from` names. A row scalar name expands to the scalar's expression, and any other name is a physical column. An entry's key is not a name that another entry can read.

Each projection `order_by` and `columns` item is a row expression, such as `ServiceName`, `ServiceVersion`, or `ResourceAttributes['k8s.pod.name']`. An item that expands to a physical column stores that column. Any other item reads the stored column of an enabled `column` entry with the same expression. The entry must be bound to the projection's view table or a table it imports or derives from, in any resources file. An entry bound to a table that imports the projection's table does not count. For example, if `@opentelemetry/services` declares the stored column for `ServiceVersion`, a projection in `@opentelemetry/views/traces` cannot use that column. A projection in `services` can use a column declared in `views/traces`. Publication refuses an enabled projection with an item that no such entry stores.

A `column` expression can name a row scalar of the view table. The stored column contains the scalar's expression.

## Templates

A resources file’s `templates.resources` map is private to that file. Put resource templates shared across files in `*.templates.json`.

A `*.templates.json` or `*.resources.json` file declares resource templates under `templates.resources`. A resources file has two top-level keys, `resources` and `templates`. Its `templates` section accepts only `resources`. A template's body is one entry of a kind, so a template defines one resource. A `partial` template takes parameters; a `reference` template takes none. For example, in `@frames/shared/resources.templates.json`:

```json
{
  "templates": {
    "resources": {
      "service_red": {
        "partial": {
          "parameters": {
            "type": "object",
            "properties": {
              "variants": {
                "type": "object",
                "default": { "1m": { "grain": "1m", "retention": "30d" } }
              }
            },
            "additionalProperties": false
          },
          "template": {
            "rollup": {
              "from": "spans",
              "dimensions": ["ServiceName"],
              "measures": ["RequestCount", "ErrorCount"],
              "variants": { "@expr/get_context": "variants" }
            }
          }
        }
      }
    }
  }
}
```

An entry installs a template with `use`: the template ref, or `{ "ref", "params", "async" }`. A ref is `<file>#<name>` or `<file>#/resource/<name>`. The file is a workspace path such as `@frames/shared/resources.templates.json`, or a path relative to the resources file. A ref without a file, such as `#/resource/red`, names a template in the `templates` of the file it is written in; expression templates must be referenced from a `*.templates.json` file. A parameterized template needs the object form. This entry, in `@frames/services/acceleration.resources.json`, installs the template on the `services` view:

```json
{
  "resources": {
    "red": {
      "enabled": true,
      "use": {
        "ref": "@frames/shared/resources.templates.json#/resource/service_red",
        "params": {
          "variants": {
            "1m": { "grain": "1m", "retention": "30d" },
            "1h": { "grain": "1h", "retention": "400d" }
          }
        }
      }
    }
  }
}
```

- The resource is declared under the key of the entry that uses the template, such as `@frames/services/acceleration.resources.json#red`.
- `table` and `from` in a template body name an alias of the frame that holds the resources file, not the template file.
- `async` on the `use` overrides the template's `async`.
- Use a template when the deployment supplies a value the template cannot know, or when several entries install the template with different parameters. Write an entry of a kind in every other case; an override can change any field of the entry.

### Resource expressions

The `column`, `projection`, and `rollup` fields, inline view `query`, `table` fields `managed` and `retention`, and every entry's `enabled` field accept resource expressions. Supported expressions are `@expr/case`, `@expr/concat`, `@expr/from_settings`, `@expr/get`, `@expr/get_context`, `@expr/handlebars`, `@expr/json_parse`, `@expr/literal`, `@expr/merge_map`, `@expr/object`, `@expr/struct/query`, `@expr/spread`, and `@expr/use` of an expression template. Template parameters are context values; `{ "@expr/get_context": "variants" }` reads the `variants` parameter. Resource planning evaluates expressions and uses their results. `@expr/from_settings` reads the revision's [deployment settings](../pages/expressions/queries.md#deployment-settings), so changing a setting reevaluates the expressions. Expressions that read data, time, or UI state, such as `@expr/query`, `@expr/timerange`, and `@expr/state`, are rejected, including inside a used expression template.

## `column`

- `expression` — row expression in database SQL over the view table's physical columns and row scalars, such as `ResourceAttributes['k8s.pod.name']` or `IsBrowser`. A row scalar name expands to its expression, including when the scalar replaces a physical column of the same name. Expressions cannot use qualified names, aggregate or window functions, measures, aggregate scalars, scalars that evaluate window functions, or other resource entries. Expressions that depend on the inserting session's time zone are refused. For example, `toStartOfHour(Timestamp)` depends on that time zone because it has no zone argument. Expressions that call functions such as `now()` are also refused because the stored value can differ from the value a query computes for the same row.
- `type` — optional, the stored column's type. Without it, the installer asks the database for the expression's type when it plans the column.
- `index` — optional, a skip index over the expression: `bloom_filter` for equality and `IN` on high-cardinality values, `text` for token search (`hasToken`, `LIKE`), `minmax` for ranges over values that follow the table's row order, or `set` for equality on values that cluster in row order. `index` accepts a [resource expression](#resource-expressions) that evaluates to an index kind or to `null`, so a deployment setting can choose whether the entry declares an index. An expression that evaluates to `null` declares no index, as an entry without `index` does. The file accepts no literal `null`.

What an entry installs depends on the expression:

| Expression                                                                 | Installs                                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A physical column, such as `Body`                                          | The index on the column. Without `index`, the entry is an error. A row scalar whose expression is a physical column is that column.                                                                              |
| A Map subscript, such as `SpanAttributes['session.id']`                    | A stored column, and the index on the stored column. View tables read the stored column in place of the subscript.                                                                                               |
| Another expression, such as `lower(Body)` or a row scalar name `IsBrowser` | With `index` and no projection on the table reading the expression, the index on the expression. Otherwise a stored column, with the index on it. View tables read the stored column in place of the expression. |

On ClickHouse a stored column is a `MATERIALIZED` column named `__nm_<hash>`, compressed with `ZSTD(1)`, of the type ClickHouse gives the expression (`DESCRIBE`):

- A Map subscript of string values is stored as `LowCardinality(String)`.
- `LowCardinality` stays only around string types: `StatusCode = 'Error'` over a `LowCardinality` column is stored as `UInt8`.
- An existing column for the same expression satisfies the entry. The OTel exporter's `__otel_materialized_k8s.*` columns satisfy `ResourceAttributes['k8s.*']` entries. Expressions are compared the way rollup definitions are: `m['k']` and `arrayElement(m, 'k')` are the same expression, and so are `a = 'x' OR b` and `b OR a = 'x'`.

The index kinds install as `bloom_filter(0.01)`, `minmax`, `set(1000)` (each `GRANULARITY 1`) and `text(tokenizer = 'splitByNonAlpha')`. ClickHouse allows one `text` index per column.

## `projection`

- `order_by` — the row expressions the projection sorts by, at least one.
- `columns` — optional, the row expressions it stores. The `order_by` expressions are always stored.

Each item is a physical column or the expression of a stored column ([Entries](#entries)). Without `columns`, the projection stores ordinary table columns and the stored columns it sorts by. ClickHouse `SELECT *` projections omit materialized columns. Smaller projections use less storage and serve only queries that read their stored columns.

## `rollup`

- `from` — the table alias the rollup reads.
- `dimensions` — the columns a row is keyed by: physical columns, row scalars of the view table such as `IsError: StatusCode = 'Error'`, or row expressions defined under `as`. A dimension named like a row scalar stores the scalar's value, also when the scalar replaces a physical column of the same name. A dimension cannot name a measure, an aggregate scalar, or a scalar that evaluates a window function.
- `measures` — measures and aggregate scalars of the view table. Measures that need the same aggregate state share one stored column; `DurationP50` and `DurationP99` over one duration store one sketch.
- `{ "as": { … } }` in `dimensions` or `measures` — scalars the rollup defines by name, written like an `as` item of a query's select: `{ "as": { "Failed": "StatusCode = 'Error'" } }` as a dimension, `{ "as": { "Host": "anyIf(HostName, HostName != '')" } }` as a measure. A defined scalar is checked and stored like a view scalar with that name and expression. A dimension's expression reads rows; a measure's expression aggregates. A name the view table already defines is an error. A query does not read a name defined under `as` from the rollup, because the view table does not define it ([How queries read resources](#how-queries-read-resources)); define the scalar on the view table and list its name to have queries read it. A `WHERE` condition or `GROUP BY` expression that a query writes with the dimension's definition reads the dimension: `WHERE Duration >= 2000` reads `{ "as": { "LongWait": "Duration >= 2000" } }`.
- `where` — optional, a row condition over the view table, such as `IsEntrySpan` or `Duration > 500`. The rollup keeps only the rows it matches, beside the view table's own `where`, and serves only queries that filter by a condition of the same definition: `WHERE StatusCode = 'Error'` and `WHERE IsError` both hold a `where` of `IsError` when the view table defines `IsError` as `StatusCode = 'Error'`. It can read physical columns and row scalars, not measures.
- `variants` — the rollup's variants by key, at least one. A key contains letters, digits and `_`. Each variant has a `grain`, the bucket width such as `1m` or `1h`, and an optional `retention`, such as `400d`. Without `retention` the variant has no TTL. A publication updates the TTL when the retention changes. Queries read only buckets within the retained range. Variants have distinct grains.

For measures with filters, a rollup stores the filter conditions it needs to answer grouped queries:

- **Filter dimensions.** The rollup stores each filter condition as a hidden `__nm_filter_<hash>` dimension when the declared dimensions do not compute it and the rollup's `where` does not fix it. A declared `MetricName` dimension computes conditions on `MetricName`.
- **Rows.** The rollup stores rows read by at least one measure. If every measure has a filter, rows that match none of those filters are omitted. A measure such as `count()` reads every row, so a rollup that stores it keeps every row of the view table.
- **Queries without a measure.** A grouped query that reads no measure, such as a list of dimension values, can use a rollup only when the rollup keeps every row, or when the query filters by the conditions of the rows the rollup keeps.
- **First and last times.** Define `min` and `max` of the timestamp as aggregate scalars of the view table, such as `FirstAt: min(Timestamp)` and `LastAt: max(Timestamp)`, list them under `measures`, and name them in queries. A query that writes `min(_ts)` or `max(Timestamp)` reads raw rows. A rollup does not store them unless declared, and these two measures read every row, so the rollup keeps all rows.

```json
{
  "resources": {
    "entry_red": {
      "enabled": true,
      "rollup": {
        "from": "entry_requests",
        "dimensions": ["ServiceName", "Operation"],
        "measures": ["EntryRequestCount", "ErrorRate", "DurationP95"],
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "10m": { "grain": "10m", "retention": "90d" }
        }
      }
    }
  }
}
```

Each variant installs its own objects: a target table, a materialized view, and a stable view. A query prefers a ready variant that answers without raw edges, then the coarsest grain. Short windows can use a finer variant; long windows can use a coarser variant.

A variant reads from the coarsest finer variant whose grain divides its own. It reads from the view table when no finer variant qualifies. The `10m` variant above reads the `1m` buckets. Each variant's retention controls its own rows; expiration of a finer variant does not remove rows from a coarser variant.

Rollups can store `count`, `sum`, `min`, `max`, `avg`, `argMax`, `argMin`, `maxMap`, `minMap`, `sumMap`, `any`, `groupUniqArray`, `uniq`, approximate `quantile`, and `quantiles` aggregates. The `If` and `OrNull` combinators are supported where ClickHouse permits them. `maxMap`, `minMap`, and `sumMap` do not support `OrNull`.

When `sumMap` uses sample time as its key, each bucket stores an entry for every distinct sample time. Coarser grains therefore do not reduce the number of stored keys. The expression `arrayReduce('maxOrNull', (sumMapIf([TimeUnix], [Value], …)).2)` returns the largest total across series at one sample time. Rollup readings match raw readings for integer values below 2^53. Other values can differ in the last bits because the rollup adds Float64 values in a different order.

`argMax` and `argMin` choose an arbitrary row when ordering values tie. `OrNull` aggregates return `NULL` when no value was aggregated; `quantiles` returns an empty array. `countIfOrNull`, `uniqIfOrNull`, and `quantilesIfOrNull` are refused because they return `NULL` only for groups with no rows. Use `countOrNullIf`, `uniqOrNullIf`, or `quantilesOrNullIf` instead.

On ClickHouse a rollup installs as four objects in the deployment's database (`deployment.name`, `noemata` by default), which the installer creates when it is missing. A source table name without a database refers to `db.clickhouse.default_database`. The installer creates and records the objects under names qualified with the deployment's database:

- `noemata_rollup_<key>_<variant>_<path hash>__<hash8>` — an `AggregatingMergeTree` target partitioned by day and sorted by dimensions and bucket. The path hash is the first 6 hexadecimal characters of the SHA-256 of the resources file's path, so the same key in two files names different objects. The content hash covers the source table and timestamp, grain, dimensions, `where` conditions, row scalars, and stored states. Cascaded variants also include the finer variant's hash. A change to the stored definition creates a new target; a spelling change that preserves the stored rows keeps the existing target.
- `noemata_rollup_<key>_<variant>_<path hash>__<hash8>_mv` — a materialized view that writes rows timestamped at or after its cutover. The installer sets the cutover 30 seconds after the server time read when view creation starts. It aligns the cutover to the second, or to the finer variant's grain for a variant that reads one. Before creation, the installer runs the view query over up to a million of the last hour's source rows and stops if the query fails. A variant that reads a finer variant skips this check.
- The backfill starts 30 seconds after cutover. It lists UTC days with source rows inside `retention` and processes them newest first. The filled range begins at the oldest chunk start, subject to the retention boundary. A variant that reads a finer variant uses it from the first complete bucket in the finer variant's filled range. It reads the source view before that bucket. If the finer variant is not ready, the backfill reads the source view for the full range. The backfill can miss rows below cutover that arrive after their day's chunk completes. It also misses rows that arrive on a day that was empty when the backfill listed days. The materialized view writes rows at or after cutover, regardless of arrival time.
- `noemata_rollup_<key>_<variant>_<path hash>` — a stable view for queries and other tools. Publication points it at the target before serving the revision.

The rollup query, materialized view, and backfill use matching settings for row scalars and dimensions:

- Row scalars are evaluated in dependency order. A scalar that replaces a source column, such as `ServiceName := lower(ServiceName)`, supplies the value of that name to later scalars, dimensions, and filters. Source `MATERIALIZED` and `ALIAS` columns remain available.
- The materialized view pins the ClickHouse settings used by table queries, including `cast_keep_nullable = 0`, `aggregate_functions_null_for_empty = 0`, `prefer_column_name_to_alias = 0`, and `transform_null_in = 0`. The backfill, view check, and target creation also set `session_timezone = 'UTC'` and `enable_analyzer = 1`. A materialized view cannot set `session_timezone`, `enable_analyzer`, or `short_circuit_function_evaluation`; those values come from the inserting session.
- Rollup SQL inlines the values a view binds for `{Name:Type}` placeholders because DDL cannot bind parameters. A query does not read a dimension or measure whose definition reads such a value from the rollup.
- Dimension columns use the type of their expression. ClickHouse does not accept non-string `LowCardinality` columns by default. A boolean expression such as `StatusCode = 'Error'` over `LowCardinality(String)` has type `LowCardinality(UInt8)`; the target stores it as `UInt8`. Nullable dimension types are preserved. The target's sorting key accepts nullable columns.

Validation warns and omits entries when:

- a measure cannot be stored (such as `uniqExact` or an exact quantile);
- the grain does not divide the bucket ladder;
- a per-series measure needs dimensions the rollup lacks;
- a dimension, stored measure, referenced row scalar, or table filter depends on the inserting session's time zone. Examples include date/time functions without a time zone argument, date arithmetic, casts to date/time types without a zone, and session-reading functions such as `timezone()`, `getSetting()`, or `currentUser()`. Add an explicit zone, such as `toStartOfHour(Timestamp, 'UTC')`. Calendar fields read from a typed column, such as `toHour(Timestamp)`, are accepted.
- a dimension, stored measure, referenced row scalar, or table filter contains a `{Name:Type}` placeholder with no value in the view, such as `HostName = {HostName:String}` in the table's `where`;
- a dimension, stored measure, referenced row scalar, or table filter calls a function that can return different values between evaluations. The list includes functions ClickHouse reports as non-deterministic, plus `runningConcurrency` and `hasThreadFuzzer`. The check also recognizes standalone function names such as `today` and `CURRENT_TIMESTAMP`.
- a dimension, stored-measure aggregate, referenced row scalar, or filter reads a query-bound name: `_time_bucket`, `_time_interval`, `_time_grain`, `_time_range`, `_time_start`, or `_time_end`. Materialized views have no value for these names. A measure may use them outside its aggregate. For example, a rollup stores `count()` in `count() / (_time_grain / 1000)`, and the query evaluates the division using its own row extent.

## `inline_view`

An `inline_view` entry names a query level that tables in the hosting frame can read by name. Publication installs no database object for an inline view. A table whose `from` names an enabled inline view uses `{ "query": <query> }` in place of that name ([query levels](../frames/views.md#combine-tables-a-query-level-in-from)). The root `from` of a table's query level can also name an inline view; a query level that has only a `from` compiles to that `from` directly, so a `select` such as `COLUMNS('^ProfileEvent_')` over it reads ClickHouse `ALIAS` columns.

- `name` — optional, defaults to the entry key. The name a table's `from` reads.
- `query` — a structured query or SQL text for the inline view. A [resource expression](#resource-expressions) can produce either form. In a structured query, expressions are accepted in every `from` slot (including union arms and join targets), `with` CTE body, and clause value. The evaluated value must be a valid query level. Query tables must be physical tables; aliases from the hosting view are unavailable inside the query. A table name that an enabled `table` entry of the hosting frame declares reads the declared columns of that table ([Reading a declared table](#reading-a-declared-table)).

A query can use a deployment setting to choose its source. When `db.clickhouse.cluster` is `false` (the recorded setting is then `null`), this entry reads local `query_log` tables. For any other value, it reads every replica. The `from` expression uses `@expr/case`; its `default` branch builds the `clusterAllReplicas` call with [`@expr/struct/query`](../pages/expressions/queries.md#building-a-query-part-with-exprstructquery):

```json
{
  "enabled": true,
  "inline_view": {
    "query": {
      "from": {
        "@expr/case": {
          "lookup": {
            "from": {
              "@expr/get": {
                "from": {
                  "@expr/from_settings": { "filter": { "keys": ["db.clickhouse.cluster"] } }
                },
                "path": "value"
              }
            },
            "null": "merge('system', '^query_log(_[0-9]+)?$')",
            "default": {
              "@expr/struct/query": {
                "table_function": {
                  "name": "clusterAllReplicas",
                  "arguments": ["_cluster_name", "merge('system', '^query_log(_[0-9]+)?$')"]
                }
              }
            }
          }
        }
      }
    }
  }
}
```

This file, `@frames/system/logs.resources.json`, gives `@frames/system/index.frame.json` two definitions of `query_log` for different ClickHouse versions, with the `merge` one enabled:

```json
{
  "resources": {
    "query_log": {
      "enabled": true,
      "inline_view": {
        "query": {
          "from": "clusterAllReplicas(_cluster_name, merge('system', '^query_log(_[0-9]+)?$'))"
        }
      }
    },
    "query_log_all": {
      "enabled": false,
      "inline_view": {
        "name": "query_log",
        "query": { "from": "clusterAllReplicas(_cluster_name, system.all_query_log)" }
      }
    }
  }
}
```

A table such as `"queries": { "table": { "from": "query_log" } }` in that frame's view reads the enabled definition. Use `noemata resource disable` and `noemata resource enable` to switch definitions.

- A table alias or an imported table of the same name takes precedence over an inline view. Any other name that no enabled inline view defines is a physical table, which an enabled [`table`](#table) entry of the frame can declare.
- Only the tables of the frame that holds the file read its inline views. A frame that imports such a table reads the inline view through the import.
- Two enabled inline views with one name in the files of one frame are an error.
- A table that reads an inline view over a table function or with clauses beyond `from` hosts no stored columns, projections, or rollups. Validation reports an enabled entry on such a table and accepts a disabled one.

## `table`

A `table` entry declares a physical table: its columns and, optionally, its engine, sort key, partition key, retention, skip indexes, and settings. The [OpenTelemetry integration](../integrations/opentelemetry.md#tables) ships entries for the tables the collector writes. A view table of the hosting frame whose `from` names an enabled entry reads the table with the declared columns ([Reading a declared table](#reading-a-declared-table)). `noemata publish` compares each enabled entry with the database and creates or alters tables declared with `managed: true` ([Publishing tables](#publishing-tables)). `noemata test` makes the same comparison before it renders and reads a table or column that the next publication adds as that publication leaves it ([Testing before publication](#testing-before-publication)). `noemata validate` checks the entries. `noemata resource list` and `@expr/from_resources` list them with the kind `table`.

This file, `@frames/logs/tables.resources.json`, declares the `otel_logs` table:

```json
{
  "resources": {
    "otel_logs": {
      "enabled": true,
      "table": {
        "managed": false,
        "columns": {
          "Timestamp": { "type": "DateTime64(9)", "codec": "Delta(8), ZSTD(1)" },
          "ServiceName": { "type": "LowCardinality(String)" },
          "Body": { "type": "String", "codec": "ZSTD(1)" },
          "ResourceAttributes": { "type": "Map(LowCardinality(String), String)" }
        },
        "engine": { "merge_tree": {} },
        "partition_by": "toDate(Timestamp)",
        "order_by": ["toStartOfFiveMinutes(Timestamp)", "ServiceName", "Timestamp"],
        "retention": { "column": "Timestamp", "keep": "7d" },
        "indexes": {
          "idx_lower_body": {
            "expression": "lower(Body)",
            "type": "tokenbf_v1(32768, 3, 0)",
            "granularity": 8
          }
        },
        "settings": { "index_granularity": 8192, "ttl_only_drop_parts": 1 }
      }
    }
  }
}
```

- `name` — optional, defaults to the entry key. The table's name: letters, digits and `_`, starting with a letter or `_`. An entry whose key contains `-` must set `name`.
- `database` — optional, the table's database, written like `name`. Without it, the table is in `db.clickhouse.default_database`.
- `managed` — required. `true` declares that this deployment defines the table's structure: publication creates and alters the table. `false` describes a table that something else creates, such as a collector's exporter: publication compares the table and does not change it. `managed` accepts a [resource expression](#resource-expressions) that evaluates to `true` or `false`, so a deployment setting can choose the value. Every field of a `table` entry other than `managed` and `retention` is a literal.
- `columns` — the table's columns by name, at least one. Each column has a `type` in the database's SQL, such as `Map(LowCardinality(String), String)`, an optional `default` expression, an optional `comment`, and an optional `codec`. `type` holds a data type only; a modifier such as `CODEC(ZSTD(1))` is refused. `codec` holds the codec list without the `CODEC(...)` wrapper, such as `Delta(8), ZSTD(1)`. Declare the columns of a `Nested` column by their stored names and array types, such as `"Events.Name": { "type": "Array(LowCardinality(String))" }`.
- `engine` — optional, `{ "merge_tree": {} }` or `{ "replacing_merge_tree": { "version": "<column>", "is_deleted": "<column>" } }`. `version` and `is_deleted` are optional and name declared columns. `is_deleted` requires `version`.
- `order_by` — optional, the sort key expressions, at least one.
- `partition_by` — optional, the partition key expression.
- `retention` — optional, `{ "column", "keep" }`: a row expires `keep`, such as `7d`, after the value of the declared column `column`. `retention` accepts a [resource expression](#resource-expressions) that evaluates to `{ "column", "keep" }` or to `null`, so a deployment setting can choose the retention. An expression that evaluates to `null` declares no retention, as an entry without `retention` does. The file accepts no literal `null`.
- `indexes` — optional, skip indexes by name. A name is written like `name`. Each index has an `expression`, a `type` in the database's SQL, such as `bloom_filter(0.01)` or `minmax`, and an optional `granularity`, a whole number of at least 1.
- `settings` — optional, table settings by name, such as `index_granularity`. Each value is a number or a string.

Each `order_by` item, `partition_by`, column `default`, and index `expression` is one expression in database SQL over the names in `columns`. Qualified names, subqueries, `*`, and named windows are refused. Write a column whose name contains a `.` in backticks, such as `` `Events.Name` ``. A `table` entry has no `async` field and cannot name a view table, a view scalar, a measure, or an inline view.

An entry is in one of three states:

| State    | Fields                            | Meaning                                                                                                                                        |
| -------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Disabled | `enabled: false`                  | Validation checks the entry's own fields and compares it with no other entry.                                                                  |
| Declared | `enabled: true`, `managed: false` | The entry describes a table the deployment does not define. It can list only the columns its frame reads and omit `engine` and the other keys. |
| Managed  | `enabled: true`, `managed: true`  | The entry defines the table. It requires `engine` and `order_by`. A physical table has at most one managed entry in the checkout.              |

`noemata validate` reports these errors on an entry, enabled or not:

- `managed` does not evaluate, or evaluates to a value other than `true` or `false`;
- `retention` does not evaluate, or evaluates to a value other than `{ "column", "keep" }` or `null`;
- `managed` is `true` and the entry has no `engine` or no `order_by`;
- the entry has no `name` and its key is not a table name;
- a column `type` does not parse as a data type, a column `codec` does not parse as a codec list, or an index `type` does not parse as one index type. Validation reads the syntax and does not check that the type, codec, or index type exists;
- an `order_by` item, `partition_by`, column `default`, or index `expression` does not parse as one expression, or reads a name that `columns` does not declare;
- `retention.column`, `version`, or `is_deleted` names a column that `columns` does not declare;
- `is_deleted` is set without `version`.

It reports these errors between enabled entries:

- two `table` entries in the resources files of one frame declare the same `name`, with or without a `database`;
- a `table` entry has the name of an enabled inline view in the resources files of the same frame;
- two `managed: true` entries, in any resources files of the checkout, declare one physical table;
- a `managed: false` entry declares a column that the `managed: true` entry of the same physical table lacks or declares with another type. Types are compared as written, so `String` and `LowCardinality(String)` differ.

A physical table is a database and a name. Validation does not know the name of the default database, so it compares an entry without `database` and an entry that names the default database as two tables. Set `database` on every entry of a table or on none.

An override of a `table` entry replaces the fields it names ([Ownership and local files](#ownership-and-local-files)); `columns` in an override replaces every column of the base entry.

### Reading a declared table

A view table binds to an enabled `table` entry in its hosting frame when its `from` names the entry's `name`. A table without `from` uses its alias as the name. The entry's `database` does not form part of the name that `from` reads. In the example above, `"logs": { "table": { "from": "otel_logs", "timestamp": "Timestamp" } }` in `@frames/logs/index.frame.json` binds to the `otel_logs` entry.

- **Physical table.** A bound table reads `<database>.<name>` when the entry sets `database`, and `<name>` otherwise.
- **Columns.** A bound table has the columns and types listed in `columns`. Query compilation and column-name listing do not request the table's columns from the database. Column completion takes names and types from `columns` and requests database types only for the table's row scalars.
- **Undeclared columns.** A column absent from `columns` is unavailable through the bound table, even when the database table has it. This includes ClickHouse virtual columns such as `_part`. The compiler raises `UndeclaredColumnError` when it can list the column reads: for example, an unqualified read in a `SELECT` over one view table. The check includes the view table's `where` and the scalars the query reads. In other query shapes, the query selects from the declared columns and ClickHouse reports an undeclared read. The view table's own `where` and scalars in those queries are evaluated against the physical table; `noemata validate` reports undeclared columns in those expressions.
- **`*`.** `*` over a bound table selects the declared columns by name. It includes a declared `ALIAS` or `MATERIALIZED` column and no undeclared column.
- **Derived and imported tables.** A table that derives from or imports a bound table reads the same declaration. The importing frame needs no `table` entry.
- **Other positions.** An enabled inline view of the same frame binds the table names of its structured query the same way. So do a join target, a union arm, a nested level, and a `with` CTE in a table's [query level](../frames/views.md#combine-tables-a-query-level-in-from). Each of these positions reads `(SELECT <declared columns> FROM <table>)`. A level's `from` or join target takes the table's name as its alias unless the level states an `as`, so `otel_logs.Body` still resolves. A reference that also names the database, such as `default.otel_logs.Body`, does not resolve in these positions, because ClickHouse does not resolve a database-qualified name against a subquery alias. Write `otel_logs.Body`. A name that matches a `with` CTE reads the CTE and binds no entry. In the definition of a CTE named after a declared table, the CTE's name binds the entry, unless an enclosing level defines a CTE of that name. A table named in SQL text reads the physical table and its catalog columns.
- **Precedence.** A table alias or an imported table of the same name takes precedence over a `table` entry. The view of a frame with two enabled `table` entries of one name, or an enabled `table` entry and an enabled inline view of one name, does not resolve.
- **No declaration.** A disabled entry binds no table. A table whose `from` names no enabled entry reads the physical table with the columns of the database's catalog.
- **Stored columns.** A `column`, `projection`, or `rollup` entry on a bound table binds to the physical table. A query reads an installed stored column although `columns` does not list it.
- **Alias named after the table.** An alias with the name of its declared table selects the declared columns in a `WITH` entry of that name. One query cannot read that alias and a second alias over the same table, because ClickHouse resolves the second alias's `FROM` to the `WITH` entry. The compiler refuses the query with `AliasCapturesPhysicalTableError`, and `noemata validate` warns about the pair. Give the alias a name other than the table's ([Derived tables](../frames/views.md#derived-tables-split-one-stream-into-sub-views)).

`noemata validate` reports these errors for a bound table, without a database:

- a `where`, `timestamp`, `timeseries` field, `with` expression, or parameter binding of the table, or of a table that derives from or imports it, reads an undeclared column. An import's `where` and `with` are checked in the importing frame;
- a `column` expression, a projection item, or a rollup dimension, `where`, or `as` expression on the table, or on a table that derives from or imports it, reads an undeclared column.

Validation does not check:

- an expression that reads a qualified name, a subquery, or `*`, or that does not parse;
- a measure;
- the expressions of a table with a query level in `from`, which read that level's output;
- the queries of pages and blocks. These fail when they compile, as described under **Undeclared columns**.

### Publishing tables

`noemata publish` compares each enabled `table` entry with the table in the database while it holds the deployment's installation lock. It reads `system.tables` and `system.columns`, and `system.data_skipping_indices` for a table with a declared index.

| The database has                                                                                    | `managed: false`   | `managed: true`                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------- |
| No table of that name                                                                               | Notice.            | `CREATE TABLE`, with the deployment as the table's owner.              |
| The table, owned by another deployment                                                              | Compared as below. | Refused. The message names the owner.                                  |
| The table, without an owner comment                                                                 | Compared as below. | Adopted after approval, then compared as below. See **Adoption**.      |
| No column of a declared name                                                                        | Refused.           | `ADD COLUMN`. Existing rows read the column's default.                 |
| A declared column with another type                                                                 | Refused.           | Refused.                                                               |
| A column that no enabled entry of the table declares                                                | Notice.            | Notice.                                                                |
| A declared retention, column default, or column comment that differs                                | Notice.            | `MODIFY TTL`, `MODIFY COLUMN … DEFAULT`, `COMMENT COLUMN`.             |
| No index of a declared name                                                                         | Notice.            | `ADD INDEX`. ClickHouse builds the index for parts written afterwards. |
| A declared engine, sort key, partition key, column codec, index definition, or setting that differs | Notice.            | Notice.                                                                |

- A refusal stops the publication before any statement runs. A notice does not stop it.
- Publication never drops a table or a column, and never changes a column type, a sort key, a partition key, or an engine.
- `noemata publish --dry-run`, `noemata resource plan`, and `noemata publish preview` print the refusals, the notices, the adoptions, and the statements. `publish preview` reads the database when the served or the proposed revision has an enabled `table` entry.
- A field that an entry omits is not compared, whatever `managed` is. A column default, a column comment, a `TTL` clause, or a partition key that the entry does not declare stays as the table has it. Publication never removes a default, a column comment, or a `TTL` clause.
- A `managed: false` entry sends no statement that changes a table.
- Publication adds a column after the added columns that its `default` reads, and in declaration order otherwise. An entry whose column defaults read each other in a cycle, such as `a` with the default `b + 1` and `b` with the default `a - 1`, is refused for a table that publication creates and for a table that it alters. Publication changes a default after the defaults of the columns that it reads. An entry whose defaults form a cycle with a default that the table keeps, such as the default of a column the entry does not declare, is refused.
- A `managed: true` entry with a `retention` replaces a `TTL` clause that differs from it, including a clause that `retention` cannot express, such as one with a condition. Omit `retention` to keep such a clause.
- ClickHouse rewrites the declared types, defaults, codecs, and expressions before the comparison: `INT` equals `Int32`, `Delta` on a `DateTime64` column equals `Delta(8)`, and `a+1` equals `a + 1`. `merge_tree` matches `MergeTree`, `ReplicatedMergeTree`, and `SharedMergeTree`. A retention of `7d` on `Timestamp` matches `toDateTime(Timestamp) + toIntervalDay(7)`, the same clause with `toIntervalHour(168)` or `toIntervalWeek(1)`, and `Timestamp + toIntervalDay(7)`.
- `settings` apply when publication creates the table. Afterwards, publication compares a declared setting with the text of the table's `SETTINGS` clause, so `'10M'` and `10485760` differ, and a setting the clause does not list is a notice.
- ClickHouse applies a changed retention to existing parts in the background. Publication does not wait for that work.
- In a database with the `Replicated` engine, publication creates the `Replicated` variant of the declared engine.
- A `MATERIALIZED`, `ALIAS`, or `EPHEMERAL` column that no entry declares produces no notice. [`column`](#column) entries add such columns.
- The statements of a `table` entry run before the statements of the `column`, `projection`, and `rollup` entries on the table, so those entries can read a column that the same publication adds.
- A `managed: false` entry is compared with the columns the table has after the statements of the `managed: true` entry of the same table: the table's columns and the columns the statements add, or the managed entry's columns when publication creates the table. Publication resolves the default database first, so an entry without `database` and an entry that names the default database are entries of one table.
- Two enabled `managed: true` entries of one table are refused. A managed entry in a database that does not exist is refused, unless the database is the deployment's own.

**Ownership.** The table's comment records its owner: `Managed by the Noemata deployment <deployment.name>`. `CREATE TABLE` writes the comment. Only the owner creates or alters the table. Any number of deployments can declare the table with `managed: false`.

**Release.** A deployment releases a table it owns when it publishes a revision without an enabled `managed: true` entry for the table: the entry was removed, disabled, or set to `managed: false`. After the revision is served, publication clears the table's comment. The table, its rows, and its columns stay, and another deployment can adopt the table.

**Adoption.** A publication adopts an existing table without an owner comment that an enabled `managed: true` entry declares. The first statement on the table writes the owner comment with `ALTER TABLE … MODIFY COMMENT`, and the entry's other statements follow. Publication adopts a table only after approval:

- `noemata init`, `noemata publish`, and `noemata upgrade` print the plan with one line per adopted table, including the comment that the owner comment replaces. In a terminal, they ask before they adopt, in a dry run too. `--adopt-tables` approves every adoption without a prompt.
- A run without a terminal, `noemata init --yes`, `noemata upgrade --yes`, a publication from the browser, and `noemata compose up` refuse an adoption that was not approved, and change nothing.
- Publication does not adopt a table whose entry it refuses, such as an entry that declares another column type.

A later publication without the managed entry releases the table.

**Grants.** For a managed entry, the publishing account needs the privilege of each planned statement on the table: `CREATE TABLE`, `ALTER ADD COLUMN`, `ALTER MODIFY COLUMN`, `ALTER COMMENT COLUMN`, `ALTER ADD INDEX`, `ALTER MODIFY TTL`, and `ALTER MODIFY COMMENT` to release or adopt. An entry with `indexes` needs `SELECT ON system.data_skipping_indices`. `system.tables` and `system.columns` list only the tables the account holds a grant on, so a table without a grant compares as a table that does not exist.

### Testing before publication

`noemata test` compares each enabled `table` entry of the checkout with the database before it renders, as [`noemata publish`](#publishing-tables) does. The comparison reads the catalog as the current user, takes no lock, and sends no statement that changes a table. A checkout without an enabled `table` entry is not compared.

| The comparison finds                         | `noemata test`                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A refusal                                    | Prints the message that publication prints, renders nothing, and exits with code 1.                                                   |
| A notice                                     | Prints the notice as a warning and renders.                                                                                           |
| A table that a `managed: true` entry creates | Reads the table as a table without rows that has the declared columns and types.                                                      |
| A column that a `managed: true` entry adds   | Reads the column as its `default` converted to the column's type, or as the default value of the type for a column without `default`. |

- A query returns the same rows before and after the publication. A created table has no rows, and ClickHouse evaluates the default of an added column for each row written before the `ADD COLUMN`. A `default` can read other columns of the entry, including columns that the same publication adds.
- `test` prints one warning for each table read this way. The warning names the table and, for added columns, each column and the value that queries read for it.
- A `managed: false` entry of a table that the managed entry creates or adds columns to reads the same values. Its added columns have the type and `default` of the managed entry.
- A `managed: false` entry of a table that does not exist and that no entry creates is a notice. Queries that read the table fail.
- The replacement applies where a `table` entry binds a table ([Reading a declared table](#reading-a-declared-table)). A table named in SQL text reads the database as it is.
- A view expression that qualifies a column of such a table with its database, such as `default.otel_logs.Body`, fails under `noemata test`, because the table is read as a subquery under its name. Write `otel_logs.Body`.
- A query over a table with an added column computes the expression of a [`column`](#column) entry and does not read the stored columns of the table.
- `--files`, `--changed`, `--route`, and `--case` do not narrow the comparison: every enabled `table` entry of the checkout is compared and reported.
- Only `noemata test` reads tables this way. The server, `noemata run`, and `noemata screenshot` read the database as it is, and `noemata validate` reads no database.

## Installing

`noemata publish` installs what the revision declares, in this order:

1. **Plan.** The installer compares declarations with each physical table, including each enabled [`table` entry](#publishing-tables) with the table's columns, keys, and owner. Unsupported entries, entries that refer to them, and refused `table` entries block publication. The installation check runs even with `--force`.
2. **Grants.** The installer checks each statement's required privileges on its target table or view with `CHECK GRANT`. Checks include role grants and partial revokes. Required privileges include `SELECT`, `INSERT`, object creation and deletion, column/index/projection changes, TTL changes on rollup targets and managed tables, `SELECT` on `system.processes` when the plan creates or replaces a rollup, `ALTER MODIFY COMMENT` on rollup targets and on released tables, and `ALTER COMMENT COLUMN` on stored columns and on the columns of managed tables. Publication stops before installation when a privilege is missing. The error lists each missing privilege and its table.
3. **Install and backfill.** The installer creates and alters the tables of managed `table` entries, then adds columns, indexes, projections, rollup targets, and views. It waits for mutations that write columns and indexes into existing parts, plus rollup backfills. For `async` entries, publication waits only for the initial steps.
4. **Serve.** Publication points the stable views at their targets, then serves the revision.
5. **Retire and converge.** The installer clears the owner comment of each released table and retires undeclared resources for seven days. The ledger limits retirement to recorded rollups and `__nm_*` objects. Objects installed by another deployment on a shared table remain intact. Rollup materialized views continue writing during retention. Queries stop reading retired rollups and stored columns in the revision that retires them, so pruning those objects later does not break them. A query that names a retired rollup's stable view or a retired `__nm_*` column itself fails once prune drops the object. A later revision can declare an accelerator to cancel its retirement. Publication then finishes asynchronous entries.

`noemata publish --dry-run` prints the file changes, the planned resource steps, and the refusals, notices, and released tables of `table` entries. It runs no installation steps.

The CLI uses the operator's `NOEMATA_CH_*` credentials, as `noemata init` does. The app uses the signed-in user's credentials. Missing grants are listed in the publication error.

A failed resource installation or synchronous backfill stops publication before the revision is served. The draft keeps its unpublished changes. The ledger records installation progress. Run `noemata publish` again to resume. A failure during asynchronous work leaves the revision served; publish again or run `noemata resource reinstall` to finish that work. A retry replaces the target and materialized view left by an interrupted installation when the ledger records the rollup as creating. It drops the view, waits up to 60 seconds for the inserts running at that moment to finish, and then drops the target. Rollup creation waits the same way when it has to recreate a materialized view whose creation took too long.

Planning fails if a declared rollup's target or materialized view already exists without a ledger entry. Planning also fails if a stable view reads a target the ledger does not record. The conflict error names each object. This can happen when two deployments on one ClickHouse share `deployment.name`: give each deployment its own name. It also happens after `db.clickhouse.default_database` changes while a rollup of a table named without a database is installed: drop the named objects, then publish again.

`noemata resource reinstall` resumes or repairs the served revision’s resources without publishing draft changes or creating a revision. It keeps installed resources and runs missing steps. `--dry-run` prints the plan. A publish with no file changes performs the same installation.

An installation holds a lock on the deployment until it finishes. A second publication, reinstall, or prune fails and names the lock holder. If a process crashes, the lock expires within a minute. The next installation resumes from the ledger.

`noemata init` and `noemata compose up` also install resources declared by the files they adopt into the initial revision. If installation fails before generation 0 is served, run `noemata init` again. Once a revision is served, use `noemata publish` or `noemata resource reinstall` to resume resource work. The retry retires installed resources whose declarations were removed, including when all resources files were removed. Recover a lost deployment head with `noemata publish --restore-head <id>`. Recovery installs the stored revision’s resources before serving it and resumes unfinished resource work when that revision is already served. It publishes no draft changes. Every publication installs the revision’s resources. Declare only resources the deployment can install.

Before installation starts, `noemata publish`, `noemata resource plan`, and `noemata resource reinstall` read each table's columns. They refuse an entry that reads a physical column the table lacks. They also refuse a projection with an item whose only `column` entries are refused.

### When a rollup's view fails

A rollup's materialized view runs on every block inserted into its source table. By default, an error in the view also fails the source insert.

- **Collectors that Noemata configures skip the failing view.** `noemata compose up` sets `materialized_views_ignore_errors = 1` for ClickHouse exporter inserts. The source insert succeeds, but the failing view receives none of that block. The setting applies to every materialized view on the collector's tables, including views that are not rollups.
- **A view error skips the whole block.** With async inserts, a block is one flush and can contain rows from multiple clients. Queries against the rollup do not report the skipped rows.
- **The installer probes the view query first.** Before creating the view, it runs the query over up to a million of the last hour's source rows. A probe failure prevents view creation. The probe does not detect errors on rows that arrive later.
- **Other writers still fail on a view error.** A collector or client that Noemata does not configure needs the setting to keep writing. For the OpenTelemetry ClickHouse exporter, add it to `connection_params`:

  ```yaml
  exporters:
    clickhouse:
      connection_params:
        materialized_views_ignore_errors: '1'
  ```

ClickHouse records failed blocks in `system.query_views_log`, including the view, error, and skipped-row count in `read_rows`. The source insert appears as successful in `system.query_log`. To list failures from the last day:

```sql
SELECT view_name, exception_code, any(exception) AS example,
       count() AS failed_blocks, sum(read_rows) AS skipped_rows
FROM system.query_views_log
WHERE event_date >= yesterday() AND status = 'ExceptionWhileProcessing'
GROUP BY view_name, exception_code
ORDER BY skipped_rows DESC
```

### What a rollup costs at insert time

Every insert into a rollup's source table runs the rollup's materialized view, and ClickHouse runs the views of one insert one after another unless `parallel_view_processing` is set. Each rollup variant therefore adds its time to every insert. A retired rollup keeps adding it until `noemata resource prune` drops it, and a rollup that another deployment installed on the same table adds it too.

- `@noemata/resources` shows each rollup's insert time, time per insert, and reads by Noemata queries, the time this deployment's rollups add to each insert, and the rollup views of other databases on the server.
- The Ingestion tab of `@clickhouse` shows, for each inserted table, the views per insert and the share of insert time spent in views, and lists every materialized view by insert time. The `insert_timeouts` rule reports client inserts that failed with `TIMEOUT_EXCEEDED`.

### The ledger

The deployment's file store holds one ledger file per physical table at `.shared/resources/<database>.<table>.json`. A bare table name uses `db.clickhouse.default_database`, so `otel_logs` and `default.otel_logs` share one ledger and accelerator set.

If `default_database` changes, bare table names use the new database's ledger. The next publication installs rollups in the new database and retires rollups in the old one.

Each ledger file stores rollup declarations, hashes, states, cutovers, and backfilled ranges. A rollup has no cutover until its materialized view exists. Each accelerator record identifies the object, its source table, its declaration, and its install time. A retired accelerator also has a retirement time and a time when prune may drop it. The installer records ownership before adding the object.

Run `noemata resource status` to inspect the ledgers.

### Commands

- `noemata resource plan [--revision <id>]` — print the objects that the head revision or another revision changes, one line per object with its declaring entry. `--verbose` prints every step. `noemata publish --dry-run` includes the draft's resource plan.
- `noemata resource prune [--dry-run]` — retire undeclared rollups and recorded `__nm_*` objects. Drop retired objects after seven days. Leave unrecorded objects, including another deployment's accelerators, in place. The command plans while holding the installation lock, so a publication that lands first and declares a retired rollup again keeps it. It drops a rollup's materialized view, waits up to 60 seconds for the inserts running at that moment to finish, and then drops the rollup table; this wait needs `SELECT` on `system.processes`. When an insert outlasts the wait, prune fails with the rollup table still in place. The next run drops the table unless a publication declares the rollup again first, in which case publication rebuilds the table and materialized view. A workflow step runs the same prune with `{ "@expr/command": { "resource/prune": {} } }` as the instance identity ([Commands](../workflows/authoring.md#commands)).
- `noemata resource status` — print the ledger.
- `noemata resource analyze` — report which recorded statements each declaration answers; see [Analyzing recorded statements](#analyzing-recorded-statements).

## How queries read resources

A resource is bound to the view table its `table` or `from` alias names in the view of the frame that holds the file. A query level that reads a view table considers the resources bound to that view table and to each table in its chain: the table its import or derivation adds to, that table's base, and so on up to the declaration. A frame's import of a table is a view table of that frame. A rollup that `@opentelemetry/services` binds to its import of `traces` is read by `services` and by the frames that import `traces` from `services`. It is not read by `@opentelemetry/views/traces` or by the frame's other importers. Declare a resource that every importer of a view needs in the frame of that view.

The compiler reads an installed rollup or stored column only when an enabled entry of the chain declares it. A rollup is read through the entry that installed it. A stored column is read through an entry whose expression it stores, so a column the exporter created serves an entry of the same expression. A text index constrains narrowing on its columns whether or not an entry reaches it. ClickHouse chooses a projection for each query on its own. Publishing records each rollup's and stored column's owner in the ledger and in the ClickHouse comment on its target table or column.

A statement span's `noemata.db.resources` attribute lists the rollups and stored columns that the statement's compile read, with the declaration that owns each one when the ledger records it. `ResourceRefs` on `statement_costs` in `@noemata/views/db_statements` holds those declaration refs. `+/manage/resources` counts each statement once per declaration in `ResourceRefs` and shows each resource's reads and the server time of those statements in the selected range. Spans recorded under the statement capture mode `none` don't carry the attribute, and their reads are not counted. ClickHouse's `system.query_log` records the tables, columns, and projections each statement read. `noemata_queries` in `@noemata/views/clickhouse_cost` exposes them as the `RollupTargetsRead`, `StoredColumnsRead`, and `ProjectionsRead` scalars. ClickHouse does not attach owner comments to projections, so their reads appear under their physical `__nm_*` names.

### Stored columns

A view table reads a stored column wherever its scalars, aggregate scalars and `where`, including route filters, contain the column's expression with the same structure. A query reads the stored column through the view table's names: a filter on a `SessionId` scalar defined as `SpanAttributes['session.id']` reads the stored column of that subscript. A query that writes `SpanAttributes['session.id']` itself, in its select, `where`, `group_by`, `having`, `order_by` or inside an aggregate such as `countIf(SpanAttributes['session.id'] != '')`, also reads the stored column when it reads the view table's rows. A query that a rollup answers reads the rollup. The query reads the map for that expression in these cases:

- the query writes it in a select item without an alias, such as `SELECT SpanAttributes['session.id'], count() AS n`, because ClickHouse names that column after its text. Add an alias, such as `SpanAttributes['session.id'] AS session`;
- the query writes it inside a lambda, a subquery, or a `with` entry of the query;
- the query qualifies it by the table name, such as `spans.SpanAttributes['session.id']`;
- a name it reads is an output alias of the query or a name the query's `with` binds, such as `SELECT mapFilter(...) AS SpanAttributes`.

The view table keeps the expression when:

- the column's type converts the expression's values, such as `UInt64` for a string subscript;
- the column is retired, or its name is also a scalar of the view table;
- the expression is a bare name, or a name it reads means another scalar in the reading view table than in the view table the entry is bound to;
- the expression sits inside a subquery or a lambda, or inside the body of a scalar that the expression itself reads;
- the view table's `from` is a query.

A conditional Map column, such as `if(ServiceName = 'claude-code', Attributes['user.id'], '')`, also supplies `Attributes['user.id']` in a view table whose `where` holds `ServiceName = 'claude-code'`, when the branch and the column have the same type.

### Rollups

A query level reads a rollup when it names what the rollup stores, or writes aggregates whose states the rollup stores. Define each aggregate a query reads as a view measure or aggregate scalar, and each value it groups or filters by as a view scalar or physical column. List those names in the rollup, and name them in the query. A query level reads a rollup when:

- it reads one view table, with no join, second table, `WITH` or `UNION`. A subquery whose `FROM` reads only one view table is a query level of its own and reads a rollup by the same rules;
- it groups, selects `DISTINCT`, or reads an aggregate;
- each aggregate it writes itself in its select, `HAVING` or `ORDER BY`, such as `count()`, `countIf(IsError)`, `avg(Duration)`, `uniq(SessionId)` or `quantile(0.95)(Duration)`, reads only states the rollup stores for a listed measure or aggregate scalar. The states compare by definition: `countIf(IsError)` reads the state of a listed `countIf(StatusCode = 'Error')` when the view table defines `IsError` as `StatusCode = 'Error'`, and `quantile(0.95)(Duration)` reads the sketch of any listed quantile of `Duration`. A conditional aggregate whose own states the rollup does not store, such as `countIf(McpConnectionStatus = 'failed')` or `quantileIf(0.95)(Duration, IsError)`, reads the states of the same aggregate without its condition, such as a listed `count()`, when the condition reads only dimensions and scalars whose definitions read only dimensions listed by name; the rollup read counts only the stored rows that hold the condition. Other names inside the aggregate need no dimension. A select item that writes an aggregate needs an alias, such as `count() AS requests`, because ClickHouse names an unaliased column after its text;
- each name it reads outside an aggregate, in its select, `WHERE`, `GROUP BY`, `HAVING` and `ORDER BY`, is a dimension of the rollup, a row scalar of the view table whose definition reads only dimensions listed by name, or `_time_bucket`. A rollup that lists `ResourceAttributes` serves `HostName: ResourceAttributes['host.name']`, and one that lists `Model` serves a scalar over `Model`. A scalar that reads a dimension defined under `as`, a column no dimension stores, or a non-deterministic function such as `rand()` reads raw rows. A query that reads `_ts` reads raw rows. A name that the query reads only in a `WHERE` condition that repeats the rollup's `where` needs no dimension. A whole `WHERE` condition or `GROUP BY` expression whose names are no dimensions reads the dimension that has its definition, such as `WHERE Duration >= 2000` beside `{ "as": { "LongWait": "Duration >= 2000" } }` or `GROUP BY ResourceAttributes['service.name']` beside a dimension `ServiceName` of that definition, and a `WHERE` condition with the definition of a condition of the rollup's `where`, such as `ErrorMessage != ''`, is dropped. The rollup read then reads the dimension in place of the expression;
- each aggregate name it reads is a measure or aggregate scalar the rollup lists, an aggregate scalar that a listed measure reads, a measure of the view table whose states the rollup stores for the listed ones, an aggregate scalar of the view table whose aggregates read stored states as a written aggregate does, such as `Failures: countIf(IsError)`, or an aggregate scalar of the view table over such names. `ErrorRate: Errors / Requests` is served when the rollup lists `Errors` and `Requests`, and a cumulative `rate` is served when the rollup lists its `counter` and the rate's guarantees hold;
- each name means the same scalar in the query's view table as in the view table the rollup is bound to. A derived table that defines a dimension's name with the expression the rollup stores, such as `EditLanguage: Attributes['language']` beside a dimension `{ "as": { "EditLanguage": "Attributes['language']" } }`, reads the dimension. A derived table that redefines a scalar with another expression, and a scalar that reads the value of the route that holds the resources file, read raw rows;
- its view table buckets the timestamp the rollup buckets;
- it holds the rollup's `where` and the `where` of the view table the rollup is bound to: each condition is a condition of its view table's `where` or of its own `WHERE`, or every measure it reads counts only rows that hold the condition. For an aggregate that the query writes, such as `sumIf(Duration, StatusCode = 'Error')`, the aggregate's condition counts only for a query without `GROUP BY`, because a grouped query returns a group for every row it reads. A rollup with `where: "IsEntrySpan"` serves a query with `WHERE IsEntrySpan` and a derived table whose `where` is `IsEntrySpan`. A page filter never holds a rollup's `where`, because its value is a query parameter;
- each other condition that its view table adds over the rollup's view table, each other condition of its `WHERE`, and each page filter reads only dimensions and scalars the dimensions define. A route filter such as `ServiceName = {ServiceName}` or a page filter on `Host` reads a rollup only when the rollup stores `ServiceName` or `Host`, or the columns their definitions read. A condition that the view table adds and that equals a condition of a stored measure's filter, such as `MetricName = 'claude_code.code_edit_tool.decision'`, reads the rollup's filter dimension or the dimensions that compute it. A filter on a column that only a dimension's definition reads, such as `StatusCode` beside an `IsError` dimension, reads raw rows;
- a grouped query that reads measures returns no groups for rows outside those measures' filters. The rollup stores each such filter condition as a filter dimension, or computes it from the dimensions that compute it, and any other condition reads only dimensions. A grouped query that reads no measure reads a rollup that keeps every row, or filters by the conditions of the rows the rollup keeps;
- a `counter`, `rate`, `level` or `distribution` measure is read only when the rollup's dimensions hold the series identity, and the query groups and filters by dimensions that stay constant within each series, apart from the time bucket, and does not group by position. A cumulative counter or rate is not read from a variant whose stored samples can hold `NULL`;
- its grouping-set keys read no common column;
- no output name of the query is a column that the rollup read reads, such as `_bucket`, a name that starts with `__nm_`, or a dimension that the query reads in place of an expression it writes, unless the item of that name is the expression;
- a variant is ready and not retired, its grain divides the query's bucket, the window holds at least one whole bucket, and the variant holds the whole buckets of the window after its retention.

A query level prefers a variant that answers without raw edges, then the coarsest grain. A window that does not start and end on bucket boundaries reads the rollup for its whole buckets and raw rows for its edges, in one statement through `UNION ALL`. The raw rows are aggregated into the same states by the rollup's dimensions and bucket, and the query's filters apply to both parts. Final aggregation, ordering, and limits apply to the combined rows. A window without a whole bucket, or with whole buckets the rollup does not hold, reads the raw table. While a rollup on a table is not ready, a compile reads the table's installed resources again 30 seconds after the last read, so a rollup whose backfill completes is read without a new publication.

These query levels read raw rows:

- a level that writes an aggregate whose states the rollup does not store. `countIf(Duration > 100)` reads raw rows beside a stored `count()` when no dimension stores `Duration`, and `min(_ts)` reads raw rows beside a stored `min(Timestamp)`. `uniqExact`, `quantileExact` and `count(DISTINCT …)` always read raw rows. List the aggregate as a measure of the rollup instead;
- a level with a select item without an alias that writes an aggregate, or an expression that the rollup read replaces with a dimension;
- a level that writes an expression over a column no dimension stores inside a larger condition or expression, such as `StatusCode = 'Error' OR Duration > 500` when the rollup stores the `IsError` scalar, or in a select item that no `GROUP BY` expression reads. Name the scalar instead;
- a level that reads a name the rollup defines under `as` and the view table does not define with the same expression;
- a level with a window function, `*`, `COLUMNS(…)`, SQL text the compiler cannot parse, or a column qualified by another name than its table's;
- a level with a subquery in an expression, such as `ServiceName IN (SELECT …)`;
- a level with grouping sets whose keys read a common name, such as `GROUPING SETS ((Model), (ModelLabel))` when `ModelLabel` is defined over `Model`. A grouping-sets level reads a rollup only when one declaration stores the keys of every set and every aggregate the level writes;
- a level that reads rows without grouping or aggregating them, or that has no time window.

### Choosing resources

- **Install stored columns as a table-wide set.** A Map subscript reads the Map unless every key in the query has a stored column. A partial set can make a query slower than having no stored columns.
- **Use rollups for metric pages.** Metric measures read `ResourceAttributes` and `Attributes` to identify each series. Stored columns have less effect on these queries.
- **Add `index` to a stored-column entry when a filter needs granule pruning.** Skip indexes on stored columns pruned granules without reducing CPU in the measured pack queries. A stored column has no Map bloom index. Add `index: bloom_filter` when a filter previously used a Map bloom index.
- **Include stored columns in projections.** A `SELECT *` projection does not contain stored columns. A query that reads a stored column cannot use that projection. A projection ordered by `ServiceName` and timestamp can serve sparse-service queries at a fraction of the `SELECT *` projection's size.
- **Name measures in queries, or store the aggregates a query writes.** A query that writes `count()` reads a rollup that lists a measure defined as `count()`. A conditional aggregate such as `countIf(Status = 'failed')` reads a listed `count()` when `Status` is a dimension, and its own listed state otherwise.
- **Repeat a rollup's `where` in the query, or read the derived table that carries it.** A query of a rollup with `where: "IsEntrySpan"` writes `WHERE IsEntrySpan`, or reads a derived table whose `where` is `IsEntrySpan`. Store a column that a page filter or route filters by as a dimension.
- **Define scalars on the view, not under `as`.** A query reads a field under a rollup's `as` only through a view scalar of the same name and expression.
- **Store a Map whole to serve the scalars it defines.** A rollup that lists `Attributes` serves every row scalar defined from `Attributes`, such as `Device: Attributes['device']`, without listing each one. Each distinct map is one stored group, so a map with high-cardinality keys stores more rows than the scalars a query reads.
- **Use rollups for grouped queries with a time range.** Define counts, sums, quantiles, attribute picks, first and last times, and metric readings as view scalars, list them under `measures`, and name them in queries. `uniqExact`, per-row queries, window functions, and queries without a time range read raw rows. A `rate` requires the series identity in the dimensions and `nullable: false` on its source counter. Cumulative rates also require `monotonic: true` and, when declared, the accumulation start among the dimensions. Declare a delta rate itself to store its sample boundaries and sum state.

### Analyzing recorded statements

`noemata resource analyze` compares recorded plan demand with the checkout's `rollup` and `column` declarations. It reads current demand records from `plan_demands` and executions from `statement_costs`, both in `@noemata/views/db_statements`. The two tables read Noemata's own logs and traces from the deployment's ClickHouse. Each record names the view table that each level read. The analysis compiles each level in the view of the frame that recorded it, against declarations that routing reaches from that table, including declarations on its base and imported tables. It compiles once per distinct level, bucket width, and window length, with one candidate declaration installed at a time. `statement_costs` reads the bucket width and window length from the `noemata.db.bucket_seconds` and `noemata.db.window_seconds` attributes of the statement span, which describe the query context the statement compiled under. Spans recorded by an earlier Noemata version lack both attributes and `noemata.workflow.ref`. Their executions have no window, and their workflow statements count as page executions. Under a ratio trace sampler, execution counts and costs are lower by the sampling ratio. The analysis treats rollups as ready for the level's window and stored columns as materialized. The compile window ends at the command's reference time. Executions without a window, whose query context has no time range, are analyzed for stored columns, which answer a level whatever its time range. Rollups skip them as `no_window`.

Demand records store each declared scalar and measure as its definition over physical columns. Before compiling a level, the analysis replaces matching definitions from the level's view table with their names, including definitions nested inside larger expressions. Definitions that changed after recording keep their recorded form. If names share a definition, the analysis uses a name that the candidate declaration reads as a dimension or measure. Otherwise, it uses the first name in declaration order.

Each report row names a declaration, its kind, and whether the deployment installs it. The table includes declarations that at least one analyzed plan answers or skips. A following line counts declarations whose table no analyzed plan reads. Disabled declarations and declarations passed with `--resources` are analyzed as if enabled and reported as advice.

- **Answered plans** have at least one level whose compile reads the declaration's resource. Executions, rows read, bytes read and server time describe the whole statement. Server time is the wall time ClickHouse reports for the statement, including time spent waiting for CPU. The result splits each answered plan's costs by page (`frame_id`) or workflow and reports each page's and workflow's total costs and answering declarations. Use `--by consumer` to print one row per page or workflow. A statement span does not attribute cost to individual levels, so these costs are an upper bound on what a declaration saves.
- **Skipped plans** are counted by the code the compile reports for the declaration. Rollups can be skipped for `grain`, `dimension` or `measure` (see [How queries read resources](#rollups)). A stored column can be skipped as `not_read` when the level does not read its expression. A rollup is skipped as `no_window` for executions without a window. `not_reachable` means routing from the level's view table does not reach the declaration, such as a rollup on a table derived from that table. `not_candidate` means the level does not hold the predicate of the view table used for compilation.
- **Not analyzed** executions are those of a plan without a demand record (`no_demand`) or a plan with a level whose demand the record refuses (`refused`). A plan with other levels is analyzed for those levels too.
- **Levels without their view table** have no recorded view table, or name a frame or table absent from the checkout. The analysis then compiles each declaration over its own view table. Such a declaration may be unreachable from the level. The report counts these levels.
- **Placeholders without a value**, such as page filter values, do not stop analysis. The compile decides whether a resource answers a level from its expressions, so the result does not depend on the placeholder value. The report counts analyzed plans with such a level.

Pages run the analysis with `@expr/command`. Its result has one row per reported declaration, answered plan, and consumer. Executions without a page or workflow have a null consumer (see [Command results](../pages/expressions/queries.md#command-results)). The `+/manage` pages analyze demand records and executions from the selected range. `+/manage/resources` shows the runs and server time each declaration answers or would answer if enabled. A resource detail page lists its answered plans and the pages and workflows that ran them. Query and page reports count disabled declarations that would answer each plan or page; their detail pages list declarations that answer their executions. The workflow report lists declarations that answer each workflow's plans.

## Pack resources

A pack ships an `acceleration.resources.json` file beside each frame whose view tables use the declared resources. Stored columns, projections, and rollups start with `enabled: false`. The eight `logs_*` columns and ten `profiles_*` columns whose keys the exporter stores ship enabled in `@opentelemetry/views/logs` and `@opentelemetry/views/profiles`. Pack `table` entries for `otel_*` tables are enabled when `collect.schema` assigns ownership to Noemata. Pages import base views through their view chains. A resource file for `views/<name>.frame.json` belongs in `views/<name>/`.

- For example, `@opentelemetry` declares the stored columns and rollups of `traces` in `views/traces/acceleration.resources.json`, beside `views/traces.frame.json`. `@clickhouse` ships inline views over `system` tables and `table` entries, and no stored columns or rollups.
- A stored column of a table is declared once, by the pack that defines its attribute. `@opentelemetry` declares the `host.name`, `k8s.node.name` and `service.instance.id` columns of the OTel tables. `@otel_collector` and `@noemata` read those columns without declaring them. Enable the `@opentelemetry` entries together with another pack's entries for the same table.
- Each pack's `README.md` lists its resources files, their entries, rollup dimensions and supported panels.
- Enable entries in `acceleration.resources.overrides.json` beside the pack file. This example enables one stored column and one rollup with its own variants:

  `@frames/@opentelemetry/views/traces/acceleration.resources.overrides.json`:

```json
{
  "resources": {
    "traces_http_route": { "enabled": true },
    "entry_requests": {
      "enabled": true,
      "rollup": { "variants": { "1m": { "grain": "1m", "retention": "30d" } } }
    }
  }
}
```

- Enable all stored columns for a table as a set. Enable `logs_by_service_time` with every `logs_*` column entry whose expression its projection lists.

## Ownership and local files

- The deployment's operator decides which resources are installed: through `enabled` in overrides of pack files, and in the deployment's own resources files. Views and measures stay in the pack's frames.
- Resources files in local folders (`.local/`, `ben.local/`) cannot declare database objects. Publication excludes local files.
- Put `x.resources.overrides.json` beside `x.resources.json` to override it. Commit the overlay; the integration install preserves it, including inside managed pack folders.

An override entry can set `enabled` without naming a kind or `use`. When the
override and base use the same kind, the override replaces the fields it names;
for example, a rollup override can replace `variants`. A `use` or a different
kind replaces the resource entry. A new key must define a complete resource and
set `enabled`. A new key that sets only `enabled` has no effect; validation
reports a `stale_override_entry` warning. If an override omits `enabled`, the
base value remains. An override's `enabled` is `true` or `false`; it replaces
a resource expression in the base entry. Template overrides replace or add templates by name. The
merged file must be valid. An override without a base file is an error.

```json
{
  "resources": {
    "red": { "rollup": { "variants": { "1m": { "grain": "1m", "retention": "90d" } } } },
    "by_pod": { "enabled": false },
    "pod_name": {
      "enabled": true,
      "use": "@frames/shared/resources.templates.json#/resource/pod_name"
    }
  }
}
```

## Validation

Errors, reported under the file's path:

- an entry has no `enabled`;
- no frame holds the file, the frame holding it leaves a route parameter without a value, the alias of `table` does not exist, or the frame's view does not compile;
- a `use` names no template, passes parameters the template rejects, or uses the string form for a parameterized template;
- a resource expression is not one resources accept, or does not evaluate;
- an `enabled` expression evaluates to a value other than `true` or `false`;
- a `column` expression or projection item does not parse, calls an aggregate or window function, or reads a measure, an aggregate scalar, or a scalar that evaluates a window function;
- an enabled projection item that is not a physical column has no enabled `column` entry on the projection's view table or a table it imports or derives from;
- a rollup dimension names a measure;
- a rollup measure is missing or is a row scalar;
- two variants of a rollup have the same grain;
- a key appears twice in the file, or two column entries store the same expression on one table;
- a `column` expression, a projection item, or a rollup dimension, `where`, or `as` expression reads a column that the `table` entry of its physical table does not list ([Reading a declared table](#reading-a-declared-table));
- a `table` entry fails one of the checks under [`table`](#table).

Warnings: the database cannot install the entry.
