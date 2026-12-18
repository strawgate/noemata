# Declared tables

Status: **implemented in December 2026** (#3309, #3312, #3313, #3316, #3320);
this document records the design. The design adds a `table` resource kind.
Each entry declares a physical table's columns. A managed entry lets Noemata
create the table and apply supported changes. The proposal draws on
[`db-engine-resources.md`](db-engine-resources.md) and
[`table-bindings.md`](table-bindings.md). Section 10 records ClickHouse facts
verified while investigating PRs #2618, #2619, and #2635.

## 1. Problem

- **Packs depend on columns added by recent exporter releases.**
  `@opentelemetry/views/logs` names the eight `__otel_materialized_*` columns
  of `otel_logs`. The OpenTelemetry Collector's ClickHouse exporter adds those
  columns when a release from April 2026 or later creates the table.
- **The exporter controls the physical layout.** Sort key, partition key, skip
  indexes, and TTL come from the exporter's `CREATE TABLE IF NOT EXISTS`.
  The exporter does not alter existing tables. Their layout stays unchanged
  until another process changes it.
- **The compiler reads column definitions from the live database.** A compile
  runs `DESCRIBE` for each physical table (`tableColumns`,
  `create_view_metadata.ts`). `noemata validate` runs without a database and
  cannot check column names.
- **Tests keep a copy of the exporter's DDL.**
  `packages/clickhouse/src/shared/otel/schema/*.sql` is maintained by hand from
  upstream templates. Integration tests, benchmarks, and `pack_tables.ts` use
  those copies to create tables.

## 2. Rules

**D1. A `table` entry declares a physical table and cannot read a view.** Its
column types, defaults, sort key, partition key, and retention refer to the
table's columns. An entry cannot name a view table, view scalar, measure, or
inline view. View tables can read declared tables.

**D2. An entry is disabled, declared, or managed.**

| State    | Fields                            | Reads                                        | Publication                                                                                 |
| -------- | --------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Disabled | `enabled: false`                  | Bare physical read, columns from `DESCRIBE`. | Nothing.                                                                                    |
| Declared | `enabled: true`, `managed: false` | Columns from the declaration.                | Compares the catalog with the declaration (§4).                                             |
| Managed  | `enabled: true`, `managed: true`  | Columns from the declaration.                | Creates the table when it is missing and alters it. The deployment must own the table (§4). |

**D3. A table has a stable name.** The object is `<database>.<name>`. `name`
defaults to the entry key, and `database` defaults to
`db.clickhouse.default_database`. Writers such as the collector require a
fixed table name, so names are not hashed.

**D4. Derived columns use `column` entries.** A table declaration lists the
columns a writer inserts. A column computed from other columns is a `column`
entry bound to a view table. The view reads the expression until the stored
column is installed. Its expression must match the existing physical
column's definition.

**D5. The declaration defines the schema for each table chain rooted at the
declaration.** A
view table binds to an enabled declaration hosted on the same frame when its
`from` names that declaration. The compiler takes column names and types from
the declaration and skips `DESCRIBE` for the table. A query cannot read a
column absent from the declaration, even when the catalog contains that
column. A
declared chain projects the declared columns by name. In a query level, a
name that a `with` CTE of the level defines reads the CTE and binds no
declaration. Inside a CTE's definition, the CTE's own name reads the table,
as in ClickHouse, and binds the declaration. A query level that names a
declared table reads a subquery of the declared columns under the table's
name as its alias. A column qualified by the table's name then resolves. A
reference that also names the database, such as `default.otel_logs.Body`,
does not resolve there: ClickHouse does not resolve a database-qualified name
against a subquery alias. The same limit applies to a pending read (§7).

**D6. One physical table has at most one managed declaration in a deployment.**
Any number of `managed: false` declarations can describe the same table, each
listing the columns its frame reads. When a managed declaration is present,
`noemata validate` checks each unmanaged declaration against it.

**D7. A physical table has one owning deployment.** The owner is recorded in
the table's comment (§5). Only the owner changes the table's structure and
retention.

**D8. The first version supports additive changes.** Publication creates
tables, adds columns, and changes retention, defaults, and comments. It does
not drop tables or columns, or change column types, sort keys, partition keys,
or engines.

## 3. Declaration

```jsonc
// @opentelemetry/views/logs/tables.resources.json
{
  "resources": {
    "otel_logs": {
      "enabled": true,
      "table": {
        "managed": false,
        "columns": {
          "Timestamp": { "type": "DateTime64(9)" },
          "ServiceName": { "type": "LowCardinality(String)" },
          "Body": { "type": "String" },
          "ResourceAttributes": { "type": "Map(LowCardinality(String), String)" },
        },
        "engine": { "merge_tree": {} },
        "partition_by": "toDate(Timestamp)",
        "order_by": ["toStartOfFiveMinutes(Timestamp)", "ServiceName", "Timestamp"],
        "retention": { "column": "Timestamp", "keep": "7d" },
      },
    },
  },
}
```

| Field            | Meaning                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `name?`          | Table name. Defaults to the entry key.                                                                                     |
| `database?`      | Database name. Defaults to `db.clickhouse.default_database`.                                                               |
| `managed`        | Required. Whether publication creates and alters the table. Accepts a resource expression.                                 |
| `columns`        | Columns by name: `type` in the driver's SQL, optional `default` expression, optional `comment`.                            |
| `columns.codec?` | The column's codec list in the driver's SQL, such as `Delta(8), ZSTD(1)`.                                                  |
| `indexes?`       | Skip indexes by name: `{ expression, type, granularity? }`, with `type` in the driver's SQL.                               |
| `settings?`      | Table settings by name, such as `{ "ttl_only_drop_parts": 1 }`.                                                            |
| `engine?`        | `{ merge_tree: {} }` or `{ replacing_merge_tree: { version?, is_deleted? } }`.                                             |
| `order_by?`      | Sort key expressions over the declared columns.                                                                            |
| `partition_by?`  | Partition key expression over the declared columns.                                                                        |
| `retention?`     | `{ column, keep }`: a row expires `keep` after the value of `column`. Accepts a resource expression; `null` declares none. |

A managed entry requires `engine` and `order_by`. A `managed: false` entry can
omit `engine`, `order_by`, `partition_by`, and `retention`. When a declaration
includes any of those fields, publication reports differences from the catalog
(§4).

`codec`, `indexes`, and `settings` let a declaration match the exporter's
table layout. The exporter's DDL sets a codec on most columns, bloom filter
indexes on the trace ID and attribute maps, and `ttl_only_drop_parts = 1`.
An exporter `Nested` column is declared as its
flattened array columns, such as `Events.Name`.

`noemata validate` checks each entry's fields, including disabled entries.
Checks between entries consider enabled entries only.

- a column `type` that does not parse as a data type;
- an `order_by` item, `partition_by`, or column `default` that does not parse
  as one expression, or that names a column `columns` does not declare;
- two enabled declarations of one name hosted on one frame, or a declaration
  with the name of an enabled inline view hosted on the same frame;
- two managed declarations of one physical table in the checkout (D6);
- a `managed: false` declaration with a column that the managed declaration of
  the same table lacks or types differently (D6). Types are compared as
  written;
- a `column`, `projection`, or `rollup` entry whose expression reads a column
  the root declaration does not list. This check needs the binding of step 3
  and is added there.

`inline_view` entries are unchanged. An inline view can read a declared table
by name; a `table` entry cannot read an inline view (D1).

## 4. Publication

Under the deployment's install lock, publication compares each enabled
declaration with `system.tables` and `system.columns` and adds the result to
the resource plan. `noemata publish --dry-run` and `noemata publish preview`
print the same comparison.

| Catalog state                               | `managed: false`                    | `managed: true`                                            |
| ------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| Table missing                               | Notice. Reads fail until it exists. | `CREATE TABLE` with the owner comment.                     |
| Table exists and another deployment owns it | Compared as below.                  | Refused, naming the owner.                                 |
| Table exists without an owner comment       | Compared as below.                  | Adopted after approval, then compared as below.            |
| Declared column missing                     | Refused.                            | `ADD COLUMN`.                                              |
| Declared column has another type            | Refused.                            | Refused (D8).                                              |
| Catalog column no enabled entry declares    | Notice. No chain reads the column.  | Notice. No chain reads the column.                         |
| Retention, default, or comment differs      | Notice.                             | `MODIFY TTL`, `MODIFY COLUMN … DEFAULT`, `COMMENT COLUMN`. |
| Engine, sort key, or partition key differs  | Notice.                             | Notice. The table is left unchanged (D8).                  |
| Declared index missing                      | Notice.                             | `ADD INDEX`. Existing parts are not indexed.               |
| Index, codec, or setting differs            | Notice.                             | Notice.                                                    |

The undeclared-column notice lists a catalog column only when no enabled
entry of the table declares it: a second `table` entry or a `column` entry
whose stored column it is.

A `managed: false` entry is compared with the columns the table has after the
steps of the same plan: the catalog columns and the columns a managed entry
adds, or the managed entry's columns when the plan creates the table.

Publication sends one `ADD COLUMN` per missing column. A column follows the
added columns its default reads, directly or through other defaults; the
remaining order is the declaration order. A declaration whose defaults read
each other in a cycle is refused.

Publication sends one `MODIFY COLUMN … DEFAULT` for each declared default
that differs. A default is set after the defaults of the columns it reads,
directly or through the defaults the table keeps. When a statement runs,
every column that its new default reaches therefore has its final
expression. Publication refuses a declaration whose defaults form a cycle
with a default the table keeps.

Publication does not compare fields an entry omits. A managed entry applies
declared retention, defaults, and comments when they differ, and leaves
undeclared fields unchanged (D8). For example, a table adopted by an entry
without `retention` keeps its hand-written TTL.

Any refusal stops publication before the plan runs. `noemata publish --dry-run`
and `noemata publish preview` print refusals and notices.

**Ownership.** A deployment owns a table it created. Publication refuses a
`managed: true` entry for a table that another deployment owns. The error names
the owner and offers one remedy: set `managed` to `false`.

Publication adopts a table without an owner comment that a `managed: true`
entry declares. The plan lists the table, and its first statement writes the
owner comment, before the statements that apply the entry. Adoption is the
only path that can change retention for rows the deployment did not write. The
owning deployment must release a table before another deployment can adopt it.

Adoption requires approval because it assigns ownership of an existing table.
`noemata init`, `noemata publish`, and `noemata upgrade` print the plan and ask
in a terminal, in a dry run of `publish` and `upgrade` too. `--adopt-tables`
approves every adoption without a prompt. The Publish page asks in the command
flyout. Runs without a terminal, `init --yes`, `upgrade --yes`, API
publications without `adopt_tables`, `noemata config`, `compose up`,
`--restore-head`, and `resource reinstall` refuse unapproved adoptions and
change nothing.
`noemata upgrade` decides during planning, before it writes deployment storage.

Adoption runs under the deployment's install lock with the rest of the
publication. The lock does not order two deployments adopting the same table
at the same time. The later `MODIFY COMMENT` sets the owner; cross-deployment
race protection is out of scope.

When a managed entry becomes unmanaged, is disabled, or is removed, publication
clears the owner comment and leaves the table unchanged. It finds tables to
release in the catalog: their comments name the deployment, and no enabled
managed entry declares them. Publishing a revision without the managed entry,
including a reinstall of a revision served before adoption, releases an
adopted table.

The served runtime does not compare the catalog with a declaration. If a table
drifts after publication, queries that read a changed column produce ClickHouse
errors. Every later publication compares the catalog again and reports the
drift, even when no files changed (decision 2 of
`db-engine-resources.md`).

## 5. Several deployments on one database

Several deployments can read and accelerate the same tables. Worktree
deployments (`noemata_wt_<name>`) and the demo deployment (`noemata`) share
`default.otel_*`. Each deployment has its own install lock
(`resources/<deployment>`) and ledger in its file store. Stored columns,
indexes, and projections use definition hashes and are additive. Deployments
therefore do not overwrite each other's objects.

A table has one structure and retention policy, so one deployment must own it:

- The owner is recorded in the table comment,
  `Managed by the Noemata deployment <deployment.name>`. Every deployment can
  read the catalog; each deployment's ledger is in its own file store.
- `CREATE TABLE … COMMENT` writes the comment with the table, so an interrupted
  creation leaves either no table or an owned table. Adoption writes the
  comment with one `ALTER TABLE … MODIFY COMMENT`.
- A deployment that is not the owner sets `collect.schema` to `collector`, or
  declares a table of its own packs with `managed: false`. Publishing
  `managed: true` for another deployment's table is an error (§4).
- `column`, `projection`, and `rollup` entries behave as they do today on any
  table, owned or not.

**The `collect.schema` setting.** `noemata.json` names who owns the schema of
the tables the collector writes, and the default retention the owner applies:

```jsonc
"collect": { "schema": { "noemata": { "default_retention": "7d" } } } // default_retention is optional
"collect": { "schema": { "collector": {} } }
```

| Owner       | Collector's exporter   | Pack `table` entries                 | Tables are created by | Retention                                                        |
| ----------- | ---------------------- | ------------------------------------ | --------------------- | ---------------------------------------------------------------- |
| `noemata`   | `create_schema: false` | Enabled, `managed: true`             | Publication.          | `default_retention`; unset leaves a table's retention unchanged. |
| `collector` | `create_schema: true`  | Disabled; reads describe the catalog | The exporter.         | The exporter's own `ttl`.                                        |

The exporter renders `ttl` in `CREATE TABLE` and does not alter existing
tables. Only the schema owner can change retention. The `collector` variant
has no `default_retention` field.

**Default.** Without `collect.schema`, the owner is `noemata` for every
collector kind and for no collector. Noemata sets the exporter's
`create_schema` and the start order only for a collector it runs. A project
that points at an existing collector and database adopts the exporter's
tables after approval, or sets `collector` to read them without declaring
them.

**Under `collector`, the pack declares nothing.** The exporter's version
decides the column types: collector 0.157.0 changed the metric tables' time
columns from `DateTime64(9)` to `DateTime`. A declaration would be refused for
one of the two layouts (§4), so the entries are disabled and the compiler
describes the catalog. Publication sends no statement to the collector's
tables: the pack's indexed `column` entries declare their index only under
`noemata`.

A publication records the resolved owner under `collect.schema.owner` and any
set default retention under `collect.schema.default_retention` in the revision's
`.settings.json`. Pack entries read both with resource expressions. `enabled`
accepts a resource expression for this:

```jsonc
"enabled": {
  "@expr/case": {
    "lookup": {
      "from": {
        "@expr/get": {
          "from": { "@expr/from_settings": { "filter": { "keys": ["collect.schema.owner"] } } },
          "path": "value",
        },
      },
      "cases": { "collector": false },
      "default": true,
    },
  },
}
```

The demo's tables keep `claude-code` rows for 30 days and other rows for 7
days. The `otel_logs` partition key separates those groups, but one `retention`
rule cannot express both periods. The demo deployment sets no retention until
§8 is implemented, so adoption leaves the TTL unchanged.

| Project                                     | `collect.collector` | Owner       | Effect                                                                  |
| ------------------------------------------- | ------------------- | ----------- | ----------------------------------------------------------------------- |
| `projects/dev-ws` (worktree deployments)    | `external`          | `collector` | Sets `collect.schema` to `collector` and reads shared `default.otel_*`. |
| `projects/dev-remote` (the demo deployment) | `binary`            | `noemata`   | Owns the tables it adopted.                                             |
| `projects/dev-local`                        | `binary`            | `noemata`   | Creates the tables in its own ClickHouse.                               |
| A new project with a managed collector      | `binary`            | `noemata`   | The first publication creates and owns the tables.                      |
| A project with its own collector            | `external`          | `noemata`   | Adopts the exporter's tables after approval, or creates them.           |
| An existing `binary` deployment             | `binary`            | `noemata`   | The upgrade adopts the exporter's tables after approval.                |

## 6. Collector

`collect.schema` decides who creates the collector's tables (§5). A
table must exist before the collector inserts into it.

- **`create_schema`.** The generated collector config sets
  `create_schema: false` for the ClickHouse exporter when the owner is
  `noemata`, and `true` when the owner is `collector`. The exporter's README
  recommends `false` for production. ClickStack's collector image sets `false`
  by default and creates its tables with migrations that its entrypoint runs
  before the collector starts (§10).
- **External collectors.** Noemata does not write the config of an `external`
  collector. A project whose owner is `noemata` sets `create_schema: false` in
  that collector's exporter and starts it after the first publication;
  `noemata compose up` prints a warning about the required start order.
- **Start order.** When `noemata` owns the tables, `noemata compose up` starts
  ClickHouse, prepares the deployment, and then starts the collector.
  Preparation publishes the initial revision and creates the tables. The
  collector can currently start before preparation finishes.
- **A collector that starts first.** A collector outside Noemata's startup
  sequence, such as the demo's Kubernetes collector, can run before the first
  publication. It keeps running, retries its inserts, and delivers the queued
  rows once the table exists. Until the collector restarts, the exporter leaves
  startup-detected columns such as `EventName` empty (§10). The collector must be
  restarted after the first publication or wait until the tables exist.
- **An exporter that creates tables under `noemata`.** A collector configured
  elsewhere with `create_schema: true` can create a table before the first
  publication. The table has no owner, and publication adopts it after
  approval. The operator can drop the table instead.
- **Later changes.** The exporter inserts with an explicit column list, so
  added columns do not affect it.
- **The collector's database.** Pack entries declare tables in the default
  database (D3). If `collect.collector.binary.database` names another database,
  the project must set `collect.schema` to `collector`; otherwise, writing the
  collector config fails.
- **A served revision does not prove the tables exist.** `compose up` starts
  the collector once the deployment is ready. If the ClickHouse data was
  removed under a served revision, the tables are missing until the next
  publication, and the collector has to restart after it.

## 7. `noemata validate` and `noemata test`

Both commands read the checkout, which is the revision the next publication
will create. The catalog reflects the currently served revision.

**`validate` is offline.** Under D5, it checks the names and types of columns
read by declared chains without a database. Bare physical reads remain
unchecked. Publication can still refuse a valid checkout for the catalog
states in §4, but no other table-related reason.

**`test` results depend on the checkout and stored rows.** The installed state
of the served revision can affect query speed, but not test results.

- Accelerators satisfy this condition. A draft `column` or `rollup` that is
  uninstalled or has a different installed definition reads raw rows and
  returns the same values.
- `test` runs the comparison of §4 before it renders, with read-only access.
  A refusal fails the run with the message publication would print.
- A declared column that the catalog lacks reads as its `default`, or as the
  type's default when it declares none. Existing rows return that value after
  `ADD COLUMN`.
- With a partial `managed: false` declaration, a declared added column can
  have a default that reads another added column the declaration omits. The
  query computes the omitted column but does not return it.
- A declared table that the catalog lacks reads as an empty relation with the
  declared columns.
- `test` prints one warning for each table read this way. Each warning names
  the table, its added columns, and the value queries read for each column.
  The warnings cover every enabled `table` entry of the checkout; `--files`,
  `--changed`, `--route`, and `--case` do not narrow the comparison.
- Each notice of the comparison is printed as a warning.
- The substitution applies where a `table` entry binds a view table (D5). A
  table named in SQL text reads the database as it is.
- A query over a table with an added column computes the expression of each
  `column` entry and does not read the table's stored columns.
- The server, `noemata run`, and `noemata screenshot` read the database as it
  is.

The driver supplies both substitutions. ClickHouse reads a pending table as
`null('<structure>')` and a pending column as `CAST(<default>, '<type>')`, or
as `defaultValueOfTypeName('<type>')` for a column without `default`.

## 8. Retention for a subset of rows

The first version supports one TTL rule per table. The renderer stores the
rule in a one-item list, which lets later versions add rules without changing
the installer's model.

Two shapes are possible later:

- `retention` on the `table` entry becomes a list of `{ column, keep, where? }`
  rules, with `where` written over the table's columns.
- A `retention` resource kind binds to a view table, as `column` does, and
  writes `where` in the view's vocabulary (§7.28 of `db-engine-resources.md`).

Both forms produce `TTL … DELETE WHERE …` rules on the physical table. The
deployment must own the table (D7), because `MODIFY TTL` replaces all rules.
Rows expire as whole parts only when the partition key separates the groups;
otherwise, expiry rewrites parts.

## 9. Pack changes

- The `@opentelemetry` pack declares all eight tables the exporter writes:
  `otel_logs`, `otel_traces`, `otel_metrics_{sum,gauge,histogram,exponential_histogram,summary}`,
  plus `otel_profiles`, with the columns the exporter inserts. With
  `create_schema: false`, the exporter retries inserts into missing tables
  without limit. The pack declares tables even when no view reads them.
- The metric entries declare the layout the exporter creates since collector
  0.157.0: `MetricName LowCardinality(String)`, `StartTimeUnix` and `TimeUnix`
  `DateTime`, and `Exemplars.TimeUnix Array(DateTime)`. Under `noemata`, a
  metric table that an older exporter created with `DateTime64(9)` time
  columns is refused (§4). The operator recreates the table in the declared
  layout and copies its rows, or sets `collector`.
- Every pack `table` entry of a collector table is enabled under `noemata`
  and disabled under `collector` (§5).
- `@opentelemetry/views/logs` reads `ResourceAttributes['k8s.pod.name']` and
  its siblings in place of the `__otel_materialized_*` names. `column` entries
  declare the eight keys and ship with `enabled: true`. An exporter-created
  column satisfies an entry by definition, and publication adds the column to
  a table that lacks it. Other pack `column`, `projection`, and `rollup`
  entries keep `enabled: false`.
- A filter on `ResourceAttributes['k8s.pod.name']` or
  `ResourceAttributes['k8s.namespace.name']` compiles to the stored column,
  which the exporter's map indexes do not cover. The two `column` entries
  declare a bloom filter index under `noemata`. Under `collector`, the
  shipped entries plan no statement on an exporter-created table.
- Under `collector`, `otel_profiles` exists only when the collector runs a
  profiles pipeline. Unless `collect.signals.profiles` is `true`, the
  `otel_profiles_empty` inline view replaces the table with `null('<columns>')`,
  and the `column` entries on `profiles` are disabled.
- The pack does not declare `otel_traces_trace_id_ts` or its materialized
  view, which the exporter creates with `create_schema: true`. No pack view
  reads the table, and it does not exist under `noemata`.
- `@clickhouse/views/prometheus`, `@noemata/views/clickhouse_cost`, and
  `@otel_collector/views/collector` read `otel_*` tables too. Each declares the
  columns it reads with `managed: false`, or imports the table from the
  `@opentelemetry` view, because one table has one managed declaration (D6).
- The table entries read `collect.schema.owner` and
  `collect.schema.default_retention` (§5). The demo deployment recreates its five
  metric tables in the declared layout and adopts its `otel_*` tables.
- Each pack's `frames/README.md` and the database resources guide in
  `@noemata/docs` describe the declarations.

## 10. Facts

The following facts were verified for #2619 on ClickHouse 26.9.5.3 and are
reused here:

- The exporter's `INSERT` lists its columns, and extra table columns do not
  break ingest.
- `ADD COLUMN`, `MODIFY TTL`, `REMOVE TTL`, and `COMMENT COLUMN` succeed on
  `MergeTree` tables.
- In a `Replicated` database, `engine_full` of a `ReplicatedMergeTree` table
  carries generated path arguments that a comparison has to remove.
- A materialized view over a `Distributed`, `Buffer`, or `Merge` table receives
  only rows inserted into that table.

The following facts were taken from these sources on 2026-12-03:

- The exporter's README recommends `create_schema: false` for production. In
  that mode, the exporter sends only `INSERT` statements and runs `DESC TABLE`
  at startup to detect newer columns on a table.
- ClickStack's collector config sets
  `create_schema: ${env:HYPERDX_OTEL_EXPORTER_CREATE_LEGACY_SCHEMA:-false}`
  (`docker/otel-collector/config.standalone.yaml` and `opampController.ts` in
  `hyperdxio/hyperdx`). Its `entrypoint.sh` runs `migrate /etc/otel/schema/seed`
  before the collector starts unless that variable is `true`, and the script
  sets the variable to `true` when the exporter's JSON mode is enabled.

The following behavior was verified on 2026-12-03 with collector 0.158.0,
`create_schema: false`, and ClickHouse 26.10.3.7 in Docker:

- With `otel_logs` missing, the collector starts and logs
  `schema detection failed … Table default.otel_logs does not exist`.
- An insert into the missing table fails and is retried. The row arrives after
  the table is created.
- Rows inserted by that collector process have an empty `EventName`, including
  rows sent after the table exists. After a collector restart, `EventName` is
  filled. The exporter decides at startup which columns it inserts.

The following behavior was verified the same day on ClickHouse 26.10.3.7 in
Docker:

- `CREATE TABLE … COMMENT` on a `MergeTree` table stores the comment in
  `system.tables.comment`, and `ALTER TABLE … MODIFY COMMENT` replaces or
  clears it. A table created from the exporter's logs DDL has an empty
  comment.
- `null('<structure>')` returns no rows with the given columns under
  `readonly = 1`.
- A table accepts two `TTL … DELETE WHERE` rules, and a rule without `WHERE`
  beside one with `WHERE`. With `ttl_only_drop_parts = 1`, `OPTIMIZE … FINAL`
  removed an expired row from a part that also held an unexpired row of
  another group. Background TTL merges were not observed.

The following behavior was verified on 2026-12-03 for the publication step, on
ClickHouse 26.10.3.7 in Docker:

- `ALTER TABLE … MODIFY COMMENT` succeeds in a `Replicated` database and on an
  explicit `ReplicatedMergeTree(...)` table (V2, without the Cloud engines).
- In a `Replicated` database, `ENGINE = MergeTree` creates an unreplicated
  table. `ENGINE = ReplicatedMergeTree` without arguments reports
  `ReplicatedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')`.
  Publication names the `Replicated` engine variant when
  `system.databases.engine` is `Replicated`.
- `COMMENT COLUMN` shares one `ALTER` with `ADD COLUMN`,
  `MODIFY COLUMN … DEFAULT`, `ADD INDEX`, and `MATERIALIZE` clauses. A clause
  after `MODIFY TTL <expression>,` fails with code 62. Publication sends one
  `ALTER` per change.
- `MODIFY TTL` starts a background `MATERIALIZE TTL` mutation.
- `system.columns` reports the exporter's `Events Nested(...)` column of
  `otel_traces` as `Events.Timestamp Array(DateTime64(9))` and its siblings. A
  table created from the flattened declaration has the same columns, indexes,
  `engine_full`, sort key, and partition key as the exporter's table.
- `engine_full` reports a TTL interval as written. The exporter's
  `toIntervalHour(168)` and a declared `keep: "7d"` compare equal after both
  are converted to seconds.
- `engine_full` lists the settings a table was created or altered with, as
  written, and always lists `index_granularity`.
- An account with only `SELECT` on a database can read `system.tables`,
  `system.columns`, and `system.databases` for that database. `SELECT` from
  `system.data_skipping_indices` and `system.merge_tree_settings` fails with
  code 497 without a grant on those tables.

The following was verified on 2026-12-03 for the pack declarations, on
ClickHouse 26.10.3.7 and collector 0.160.0 in Docker:

- A table created from the pack's entries and a table the exporter creates
  have the same 167 columns and 49 indexes across the seven tables. Only the
  eight `MATERIALIZED` logs columns and the table comment differ.
- With `create_schema: false`, the collector inserts into all seven
  publication-created tables and fills `EventName`. A second publication
  plans nothing.
- Collector 0.160.0 with `create_schema: true` keeps metric tables of the
  older layout and inserts into them. The demo's metric tables have the
  older layout and receive rows from collectors 0.156.0 and 0.158.0.
- Every function the packs apply to the metric time columns accepts
  `DateTime64`, and time bounds compile to `fromUnixTimestamp64Milli(<ms>)`
  for both layouts. `max(TimeUnix)` returns `DateTime64(9)` on the older
  layout. `uniqExact(TimeUnix)` in two detector workflows can count
  differently on the newer layout when several points share a second.
- On a synthetic `otel_logs` of 490 granules, the pod route filter reads 490
  granules through the stored column without an index and 4 with the bloom
  filter index. A filter on the map reads 2 through the exporter's text
  index.
- Rollups over the older layout are created and backfilled. Their time
  columns take the catalog type, such as
  `SimpleAggregateFunction(max, DateTime64(9))`. A rollup target created over
  the older layout keeps that type when its source table is recreated.
- A deployment with `collector` plans no statement on an `otel_logs` table
  whose owner added the two indexes. The deployment reads the owner's stored
  columns, whose names do not depend on `index`.

To verify before the step that depends on each:

- **V1.** Which declared column types the exporter's insert accepts when they
  differ from the upstream type, such as a wider integer or a changed codec.
- **V2.** `ALTER TABLE … MODIFY COMMENT` on ClickHouse Cloud `Shared*` engines.
- **V3.** ClickHouse Cloud's `engine_full` form, which #2619 left unverified.

## 11. Order of changes

1. **This plan.**
2. **Schema and static checks.** Add the `table` entry, §3 checks for `table`
   entries, `resource list`, and user documentation. Reads remain unchanged.
3. **Declared reads.** D5: bind a `from` to a declaration, take columns from
   it, and skip `DESCRIBE`. `validate` checks declared chains offline,
   including the columns that `column`, `projection`, and `rollup` entries
   read.
4. **Catalog comparison.** §4 for `managed: false` entries, in `publish`,
   `publish --dry-run`, and `publish preview`. Steps 4 and 6 are one change,
   because a comparison without the managed column would refuse or ignore
   every managed entry.
5. **The `collect.schema` setting.** The `noemata.json` field, its default by
   collector kind, and its record in `.settings.json`. This step depends on
   no other step.
6. **Managed tables.** Creation, the owner comment, the ownership refusal,
   adoption, and the added columns, indexes, and retention changes of §4.
7. **Pack declarations.** §9. This step follows step 6 because the entries
   are managed under `noemata`.
8. **Collector.** Derive `create_schema` from the owner, set the
   start order, and update the demo's collector config.
9. **Test tables from declarations.** Integration tests, benchmarks, and
   `pack_tables.ts` create tables from the pack declarations, and the `.sql`
   copies are removed.

   Steps 7, 8, and 9 merge together. With step 7 alone, a collector that
   starts before the first publication creates tables without an owner
   comment, and publication is refused. With step 8 alone, no table exists.
   Tests that create tables from the `.sql` copies fail the ownership check
   once the pack entries are managed.

10. **`test`.** The comparison of §4 at the start of `test`, and the two
    substitutions of §7.

Each later change gets its own plan: retention rules for a subset of rows
(§8), a `view` kind, type changes and drops with a retire window, and a
materialized view kind that lets a table's columns differ from the columns the
exporter inserts.

## 12. Decisions

These decisions were recorded on 2026-12-03:

- Pack resources may ship enabled; the eight `column` entries in §9 do.
- Inline views cover reads compiled by a deployment; a `view` kind is later work.
- Existing deployments with a `binary` collector must adopt their tables or
  set `collector` before their first publication after the upgrade (§5).
- `collect.schema` holds the owner and, under `noemata`, the default retention. The
  default follows the collector kind (§5).
- Under `collector`, the pack's `table` entries are disabled and publication
  sends no statement to the collector's tables (§5).
- The pack declares the metric layout of collector 0.157.0 and later. The
  demo's metric tables are recreated in that layout (§9).
- Locks order the work of one deployment. Races between deployments on one
  database get no mechanism (§4).

## 13. Open questions

- **Decisions taken during implementation, not confirmed.** A managed entry
  changes only the fields it declares (§4). `noemata` refuses a `binary`
  collector `database` other than the default database (§6).
- **The default database's name.** Neither `noemata validate` nor the compiler
  reads `db.clickhouse.default_database`. Recording the name in
  `.settings.json` would close two gaps:
  - D6 compares an entry without `database` with an entry that names the
    default database as two tables.
  - A view table named after its declared table emits a `WITH` entry of that
    name. A second view table over the same physical table reads
    `FROM <table>`. ClickHouse resolves that reference to the `WITH` entry, so
    the compiler refuses a statement that reads both tables. A
    database-qualified `FROM` avoids the name capture. No shipped pack names a
    view table after its physical table.
- **Virtual columns.** A declared chain does not know `_part` and the other
  virtual columns. No shipped pack reads one.
- **Reads that validation does not check.** `noemata validate` does not check
  measures, expressions with a qualified name or a subquery, tables with a
  tagged `from`, or tables named in SQL text. A compile reports an undeclared
  column of a query over one view table; other queries fail in ClickHouse.
