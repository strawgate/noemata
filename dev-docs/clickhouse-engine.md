# Engine & client internals

The mechanisms behind the authoring rules in the shipped `noemata-clickhouse`
skill — what to know when changing the query compiler, the parameter binder,
the Arrow boundary, or the ClickHouse clients. JSDoc at the call sites is the
primary reference; this file holds the cross-cutting invariants and measured
findings that don't belong to one symbol.

Status: current reference. A few names below no longer exist in the code under
the same name: `projectTableScalars`, `parseExpressionTree`, `bindParam`, and
`inlineParametersForDisplay`. The rules they illustrate still apply; search the
named module for the current function.

## View scalar syntax

- The view of a frame document (`definitionNode.view`) contains compiler-facing scalar nodes. `definition` retains
  authored values for validation and editing. Imports and overlays retain unchanged
  scalar nodes from their source documents.
- Document loading wraps each SQL scalar in an authored node,
  `q.uncached.authored(q.cached.syntax.expression(text), pointer)`. The child is
  the interned expression leaf; literal, identifier, and array declarations
  become structured child nodes. Loading does not parse SQL. The authored node
  records the source pointer.
- Resolve expression bodies with `parseExpressionTree` before structural analysis.
  The dialect's `QueryParser` keeps the reading of the text on its interned
  `QuerySyntax`. Template definitions share fixed leaves; execution values remain
  in bindings.
- Text the dialect cannot parse stays a syntax leaf. Rendering preserves its
  text; token analysis may collect names, but structural dependency analysis
  declines. Use `q.uncached.string` or `q.uncached.param` for runtime values and
  `q.uncached.ident` for exact identifier names.
- This boundary covers view `with` scalars, including import overrides. Table
  sources, predicates, series metadata, resource SQL, and block/expression SQL
  inputs still use their existing representations.

## Query compiler containment (shadowing & capture)

- **Required source columns** (`packages/sql/src/shared/compile/source_columns.ts`) replace
  generated projection stars when every dependency and scope is resolved. The
  pass includes reached scalar and aggregate bodies,
  filters, grouping, ordering, and window inputs. It tracks physical inputs
  separately from columns forwarded beside row scalars that replace a name.
  Joins, qualified paths, subqueries, dynamic output, named windows, relation
  arguments such as `IN lookup_table`, and references to renamed outputs retain
  the existing projection. Opaque dependencies require the dialect's parsed
  `expressionReferences`, including the full rendered form of native expressions
  and aggregate wildcards; the reduced tree and token facts are insufficient.
  A referenced WITH binding and every possible subcolumn parent must be excluded
  by the authored source projection. The dialect supplies these possible origins.
  A bare table provides no such evidence. Unproven binding ownership retains
  the original source, wrapper, and WITH scope.
- **Authored source projections** narrow only when they select unchanged columns
  from one physical table or table function (`merge(…)`, `clusterAllReplicas(…)`)
  without additional clauses. Narrowing passes through a scalar `WITH` wrap
  that selects `*` from a subquery, unless a binding could shadow a required
  name. Every required name must have exactly one possible source item. Explicit
  source identifiers remain to preserve missing-column errors. The dialect
  resolves dynamic selectors; unsupported selectors or dependencies preserve
  the original source and wrapper.
  A narrowed selector retains database enumeration; matching a candidate name
  does not prove that a subcolumn or virtual column is exposed.
  Authored stars keep their database semantics, including ClickHouse's omission
  of ALIAS and MATERIALIZED columns. Compilation performs no schema requests.
- **ClickHouse column regexes** use RE2 partial matching. `clickhouse-sql` permits
  JavaScript evaluation only for printable ASCII patterns and tested names in a
  shared syntax subset: literals, classes, anchors, groups, and alternation.
  Repetitions, special groups, unknown escapes, selector transformations, and
  qualified selectors decline. Hex and binary selector literals decline. Pattern
  length and alternative-path limits bound JavaScript backtracking. Unsupported syntax or names preserve the source.

The user-facing rules are in the `noemata-clickhouse` skill's
`correctness.md`; these are the mechanisms that enforce them:

- **Scoped CSE promotion.** A table's aggregate CSEs are promoted only for a
  query whose sole `FROM` is that table (structured or raw, no JOIN, no
  derived-table wrap). The FROM is read off the parsed query, so a table named
  only in a subquery or `WHERE` does not count — it's a separate scope. This is
  what lets `@opentelemetry/views/metrics_sum` (scalar `Sum` = `sum(Value)`)
  stack with `otel_metrics_histogram`, whose _physical_ `Sum` column the
  `Hist*` scalars read.
- **Scope view filters to the source CTE.** A user alias can shadow a
  physical column in the same `SELECT`. Keep row and window scalars inside
  the CTE so that outer aggregates can use their results.
- **`projectTableScalars` partitions on the annotation _flags_, not its `kind`.**
  Aggregate is `transitive.hasAggregate && !self.hasWindow`. The derived `kind`
  ranks `window > aggregate`, and the transitive merge unions a dependency's
  `hasWindow` in — so `sumIf(Value - Prev, …)` would read as `window` and land in
  the row projection, where an aggregate cannot go. Only an expression's _own_
  window-ness makes it row-level; an inherited one makes it depend on one.
- **Measures are lowered at the engine's front door** (`ParameterizedViewNode.lower`
  with the `measures` entry of the view's `ViewDialect`, `lowerMeasures` in
  `lower_measures.ts`, read by each compile of `ViewCompiler` in
  `packages/frames/src/shared/db/view_compiler.ts`), before annotation — the annotator
  classifies by parsing a scalar's `expression`, and a measure has none until
  then. Every later pass takes a `LoweredParameterizedViewNode`, so a measure cannot reach
  annotation, projection, or compilation. `packages/frames` carries the
  declaration and the compiler; the SQL a measure lowers to lives here.
- **SLIs divide counter readings after aggregation.** `lower_sli.ts` supplies
  the same guarded expression for raw lowering and rollup planning. The
  `good` and `total` references must resolve to lowerable counters on the same
  table. A rollup stores their states as dependencies; it stores no percentage.
  Zero totals, invalid count relationships, and nonfinite counts return NULL.
- **Window partitions decide two per-level choices** (`narrowing.ts`,
  `whole_partitions.ts`, `partition_members.ts`). A window's partition
  members are its `PARTITION BY` expressions, with a series hash replaced by
  the expressions its `determines` lists (the identity parts it hashes and the table's `descriptive` expressions), expanded over the table's scalars
  and compared in the dialect's canonical form. `constantOverPartitions`
  accepts an expression built from members, whole member columns, literals,
  parameters, and functions the dialect calls pure. Measure-scope narrowing
  drops a non-constant conjunct; `windowedWhere` copies constant `WHERE`
  conjuncts into the table CTE because ClickHouse keeps a filter above a
  window. It also moves an `expression IN (subquery)` conjunct below the
  window when its left side is constant across the partition and the subquery
  names no view table outside its nested levels. ClickHouse evaluates each
  copy of an `IN` subquery separately, so the compiler removes a moved
  conjunct from the select's `WHERE`. A nested level keeps the conjunct when
  the subquery names an entry of a surrounding `WITH`. That entry's body may
  name the view table, which the nested table CTE does not read.
  `aggregateBodies` swaps a promoted aggregate's body for its
  `wholePartitions` body when the select's `WHERE` and `GROUP BY` are
  constant over that body's partition. The cumulative `rate` lowering
  supplies one over `_series_epoch`. All three replace select aliases with
  their expressions before checking constancy. A pushed conjunct carries the
  replaced expression.
- **Any path that emits a projection with no CTE around it must resolve the
  alias itself.** `compile_table_schema.ts` (the flat `SELECT *, <scalars>`
  schema probe) once selected `FROM <alias>` with no CTE to resolve it — broken
  for every renaming alias, i.e. every shipped pack. A test whose fixture uses
  `alias === physical` passes; cover renaming-alias paths with a real-engine
  test (`alias_decoupling.integration.test.ts`) — unit tests assert text and
  pass on SQL that dies at execution.
- **Nested levels.** A wrapper query over a nested query (the `@block/table`
  pagination `count()`/slice, any stacked `@expr/query`) nests the child as a
  select or set operation carrying its own render context: a compile level. The compiler
  expands each level against its own context inside the level's `WITH`, and
  the outer level's reference analysis counts nothing inside it, so the outer
  compile does not re-emit view CTEs around it — the child's own prelude is
  the only binding. Before this, the token scan re-emitted every name the
  inner _text_ mentioned, which is how the pagination wrapper broke the host
  view (and hid MATERIALIZED columns behind a same-named `SELECT *` CTE).
- **The capture guard.** A query that genuinely reaches both a renaming alias
  and its physical table's sibling alias is refused
  (`AliasCapturesPhysicalTableError`) — the SQL would be guaranteed-wrong and
  ClickHouse can't express it (the compiler can't emit a database-qualified
  `FROM`). User `WITH` entries never hoist over a name a kept CTE reads `FROM`.
  Each view table name comes from one import or one local entry; a second
  entry for the name is a `duplicate_table` error.
- **Residual: cross-level dual-reads stay silent.** The guard sees one compile
  level. An outer query referencing the sibling alias while a nested level
  reads the renaming alias emits the capturing CTE anyway — it pierces the
  nested subquery at runtime (zero-rows corruption, invisible because the
  outer level treats the nested one as closed). Same family: re-embedding
  COLLAPSED compiled output as a plain raw fragment — the collapsed text reads
  the physical table bare, so re-compiling it against a view whose scoped
  sibling bears that name captures with nothing for the guard to see. The rule
  is "one compiled statement", nested levels included.

## Per-table fan-out over a combined view

A combined view (`@opentelemetry/views/combined` + `.../storage`) holds tables
with disjoint columns — `otel_traces` has `ServiceName`, `system.parts` does
not. Anything that runs one query per view table must gate the fan-out on what
each table actually exposes, or ClickHouse throws `UNKNOWN_IDENTIFIER` for the
tables that can't answer.

- **Membership uses `DBViewMetadata.columnNames(table)`.** The result contains
  the source's exposed columns and the alias's per-row scalar names. Aggregate
  scalars are excluded because a table's `WHERE` cannot reference them.
  `ViewCompiler.tableSchemaShape` supplies the source and scalar names, a
  fact of the lowered parameterized view per dialect (`table_schema.ts`); keep it
  consistent with `compileTableSchema`.
- **Fetch filter metadata on interaction.** Plot legend and table cell menus
  subscribe while open. Their filter actions wait for table scope resolution.
  Field-filter and facet selections request scope only for nonempty selections
  without an authored table. Field-filter options load when opened; visible
  facet options still load on render. `createViewTableColumns$(metadata, tables)`
  accepts explicit aliases. Frame-wide actions inspect all candidate aliases
  so a filter continues to reach every table carrying its field.
- **Batch physical schema misses.** `TableColumnProbe` groups requests made in
  one microtask into a `system.columns` query restricted to those database/table
  pairs. Successful schemas are cached per engine. Concurrent callers share
  requests; a batch aborts when its last caller leaves. Failed and abandoned
  probes retry. ALIAS and MATERIALIZED columns are included to match
  `allColumns` value lookups; input-only EPHEMERAL columns are excluded.
  Catalog errors or absent rows fall back to
  `DESCRIBE` for the affected table.
- **Derive pure projection names locally.** Plain identifiers, renames, stars,
  and supported `COLUMNS` selectors use the physical schema. Complex relations,
  missing explicit columns, empty selectors, and duplicate output names require
  `DESCRIBE`. Typed SQL completion and validation retain their projection
  descriptions and timeouts.
- **Discover resources per deployment revision.** Resource discovery
  (`DBDriver.resources.discover`,
  `clickhouse_discover.ts`, memoized per table by the engine in a
  `RevisionTableCache`) is shared per engine. Resources are read
  once per deployment revision, when `DBEngine.bind` binds a view. `bind`
  discovers every physical table of the view in one `discover(tables)` call:
  one `UNION ALL` query over `system.columns` (`MATERIALIZED` columns keyed by the
  structural key of `default_expression`, and map columns),
  `system.data_skipping_indices`, `system.projections` (normal only), and
  `system.tables` for the rollup targets that exist, filtered to those tables
  and their databases. The resource ledger is a
  file of the deployment's file store, `.shared/resources/<database>.<table>.json`
  (a bare name is qualified with the configured default database), read
  for the same tables in parallel with that query through the driver's
  `ResourceLedgerReader`. The browser reads it with one
  `POST /internal/deployment/resource_ledger` per call. The installer
  qualifies every table and rollup object with its database, and discovery
  matches ledger entries to the targets in the database each catalog row
  reports. A rollup's hash reads the source as its view names it, so SQL keeps
  bare names and ClickHouse resolves them in the connection's database. A
  column replaces its expression only when its type is
  the expression's type apart from `LowCardinality` (`InstalledColumn.exact`): a
  `UInt64` column over a `String` subscript converts `'01'` to `1`. A map
  subscript's type is the map's value type; any other stored expression's type
  is read with one `DESCRIBE`, in a second round trip when needed. Keep the
  resource catalog lookup to one database round trip. Each round trip over the
  GKE port-forward adds about 50 ms to a view's first render. A text index's columns become
  `ViewTableSpec.unnarrowable`, the columns a scan-narrowing
  predicate may not touch. `DBEngine.setRevision` (the browser's revision
  pin, the scheduler's tick) reads every known table again. Plans use the new
  results after all reads settle. The prepared form of an instance statement
  records the discovered resources node of each table its compile read
  (`CompileReads`), so an occurrence after a rediscovery of one of those
  tables compiles again. A table with an unready rollup is rediscovered when a
  compile requests it at least 30 seconds after its previous discovery. This
  lets the compiler use a rollup after its backfill completes without a new
  revision. A failed or timed-out discovery leaves the table unknown, so it
  compiles against the raw table. The catalog query times out after 2 seconds.
  A compile that requests the table 5 seconds after a failure starts discovery
  in the background. Each consecutive failure doubles the wait, up to 5
  minutes. A compile is synchronous, so the caller that builds a `FrameRuntime`
  awaits `DBEngine.discover` first, which awaits `prepare`.
- **Read a projection's sort order from its `query`, never
  `system.projections.sorting_key`.** `sorting_key` lists
  `__otel_materialized_k8s.pod.name` unquoted, which parses as a three-part
  path. Its stored columns are what its items reference: an item
  `ResourceAttributes['k'] AS x` stores the whole map (verified on the live
  `proj_catalog_dropdowns` with `system.projection_parts_columns`).
- **The one divergence: a scalar shadowing a physical column.** The projection
  then carries both and ClickHouse qualifies the `*` one (`otel_logs.EventName`
  beside the `EventName` scalar), which the composed set omits. No caller asks
  for a field by a dotted name, so this is deliberate.
- **A broken scalar is `check`'s business, not the probe's.**
  `DBViewMetadata.check` DESCRIBEs the whole projection — uncached, one
  round trip per table — and is what `noemata run` uses to report a scalar that
  doesn't compile. Nothing else calls it: `validate` only renders, which
  is what its `TODO(view-check)` is about. The render path deliberately cannot see
  that failure: making it drop the whole table (as the old shared probe did)
  silently unscoped filters on the columns that were fine.
- **Never probe a schema with `timeout: { onTimeout: 'partial' }`** (ClickHouse
  `timeout_overflow_mode: 'break'`, which the driver maps it to). Break returns
  the rows produced so far — for a DESCRIBE that is an HTTP 200 carrying a
  truncated or empty column list, indistinguishable from a complete one
  (verified: `max_execution_time=0.01` + break over `system.metric_log` → 0 rows,
  200, no exception header; uncapped → 1908). A partial schema is a wrong
  answer, not a degraded one, and a fulfilled promise is cached. Let it throw:
  rejections are evicted, so the next lookup retries. `partial` stays right for a
  _suggestion_ list (`columnsFn`, `selectDistinct`), where fewer rows is a real
  degraded answer.
- **`allColumns` (ClickHouse `asterisk_include_materialized_columns` /
  `asterisk_include_alias_columns`, mapped by the driver's `send`) goes on the
  probe AND the query it gates, never one alone.** `SELECT *` omits
  MATERIALIZED and ALIAS columns, which are perfectly queryable — on
  `system.parts` and on the OTel materialized log columns. Probe-only is worse
  than neither: the probe admits the table as a carrier and the lookup then dies
  on the view CTE's own `SELECT *`. Verified against live CH — selecting a
  materialized column through a `SELECT *` CTE is `UNKNOWN_IDENTIFIER` without
  the settings and returns rows with them. Conversely, a suggestion offered for
  a query the _user_ will run unset must be probed unset, so `columns()`
  deliberately omits them. That is also why the two paths cache separately:
  same table, two different column lists — one cache would hand each path the
  other's answer.
- **A known carrier beats an unreadable table.** Keep unreadable tables only when
  nothing verifiable carries the field; `runPerTable` re-throws anything that
  isn't `UNKNOWN_TABLE`, so one guessed table's `UNKNOWN_IDENTIFIER` discards
  the rows a real carrier already returned.
- **`columns()` is the typed path; `columnNames()` is not.** Only `columns()`
  DESCRIBEs the alias's full projection and returns the raw ClickHouse type,
  which the SQL editor renders as a suggestion's `detail` and which value
  completion reads to skip `Array`/`Tuple`/`Map` columns and quote literals
  (`build_suggestions.ts`). Reach for `columnNames()` when the question is "does
  this table resolve F" and for `columns()` when a type is wanted — they are not
  interchangeable, and the cheap one has no type to give.
- **Column suggestions take a side: `columnMode`.** `columns()` and the
  `complete()` path default to `'union'` (a SQL editor picks its own FROM); a
  predicate bar passes `'intersection'`, because its committed filter folds
  into every target table. An empty intersection is the honest answer and the
  signal that the view combines tables with nothing in common — split the odd
  one out behind its own frame rather than loosening the bar.
- **A field no table carries is `[]`, not an error.** Value lookups over a
  combined view have no "typo" signal worth erroring on; `columns()` is where a
  bad field name surfaces.

## Measure rollups (`db/rollup/`)

A `rollup` resource becomes a `ClickHouseRollupShape` (`clickhouseRollupShape`),
rendered as a target table, a materialized view, backfill chunks, and a stable
view (`rollup_ddl.ts`). `clickhouseRollupOffer` (`rollup_offer_plan.ts`)
plans the same declaration as an offer whose read relation is a view table over
the target with `_bucket` as its timestamp, and `ClickHouseRollupRawRows`
(`rollup_raw_rows.ts`) reads the same columns from raw rows for the edges of a
window. A level reads a rollup when it names the rollup's dimensions and
measures (`db-engine-resources.md` §4.5). `rollup.integration.test.ts` compares
the stored states with the raw table, and the `rollup_*.integration.test.ts`
files compare routed reads with raw reads on chDB.

- **The match compares names, and the offer join compares hashes.** A level's
  name reads a rollup only when it resolves to the same scalar node in the
  level's view table as in the declaration's source table. An installed rollup
  joins a variant of the declaration's offer by owner name and hash prefix, so
  a view whose measures or `where` changed since installation cannot use that
  rollup (`unreadable`).

- **Store plain values, and keep states to `uniqCombined` and `quantileDD`.**
  `count`, `sum`, `min`, `max`, a delta counter, and every per-series sample
  are `SimpleAggregateFunction` values; `avg` is its sum and count. Only
  `uniq*` and approximate `quantile*` leaves are `AggregateFunction` states,
  whose format is tied to the server version. `uniqExact`, `quantileExact*`,
  `-Distinct`, other combinators, and every other aggregate are refused.
- **A filtered `min`, `max`, or sample is a flagged tuple, never `-If` or
  `Nullable`.** `minIf` over no rows stores the type default, which then wins
  every merge, and `minSimpleState(if(p, v, NULL))` has the type
  `Nullable(SimpleAggregateFunction(min, T))`, which `AggregatingMergeTree`
  merges to `NULL` (both measured on 26.7). `min(if(p, (0, v), (1, v)))` ranks
  selected rows first; the read keeps `tupleElement(…, 2)` where the flag
  matches.
- **Per-series kinds store each row's first and last sample,
  `(flag, unix ns, value…)`.** A cumulative counter or histogram needs
  `timeseries.identity` and `accumulation_start` among the dimensions and is
  exact only while the value rises within an epoch. The read partitions by
  `_series_epoch`, orders rows by `(_bucket, first)`, and differences each
  row's last sample against the running maximum of the earlier rows' last
  samples. Differencing against the previous row alone double-counts when a
  bucket holds several unmerged rows. A `level` with distinct `reduce` and
  `combine` needs the identity; a level whose folds distribute needs neither.
- **Readings of a distribution store nothing themselves.** A `quantile` reuses
  `lowerQuantile` over the rollup's `<name>Buckets`, `<name>Bounds`, and
  `<name>Ladders`, so it reads what the raw quantile reads. A delta
  histogram's buckets are a `sumMap` keyed by bucket index; its ladders a
  `groupUniqArrayArray`, which keeps the mixed-ladder guard exact. A `rate` is
  refused.
- **The target's types come from the aggregating `SELECT`.** `CREATE TABLE …
EMPTY AS SELECT` derives them, so the target, the materialized view, and the
  backfill agree. The sort key is the dimensions, then `_bucket`; a `Map`
  dimension is allowed there. `non_replicated_deduplication_window` makes the
  per-chunk `insert_deduplication_token` drop a retried chunk on a single node.
- **A cascaded variant (`finer`) reads the finer target.** Plain values
  re-aggregate with `<fn>SimpleState`, and states with `-MergeState`. The query
  computes the coarse bucket in a subquery to avoid aliasing `_bucket` in its
  own expression. The cascaded variant backfills from the first complete
  bucket the finer variant holds. It reads older rows from the view table.
  Each variant's retention controls its own history.
- **The hash covers what decides the stored rows** (source, grain, dimensions,
  `where`, row scalars, column SQL), not the retention, which a TTL change
  applies in place. Measures are hashed in name order.

## chDB caveats (`NOEMATA_CH_ENGINE=chdb`)

- The shim renders `clickhouse_settings` into a trailing `SETTINGS` clause on
  `query` and the insert paths, but **`command` still drops them**; its `exec`
  supports `FORMAT ArrowStream`, `default_format: JSONEachRow`, and a RowBinary
  `INSERT … FORMAT` when handed `values`. A query that already carries its own `SETTINGS` would get a second
  clause — pass settings through the options, not the SQL.
- **chDB's embedded engine has its own version and defaults.** `chdb` 3.3.0
  embeds ClickHouse 26.7.2.1 with the new analyzer enabled (verified:
  `enable_analyzer = 1`, and a MATERIALIZED column behind a `SELECT *` CTE
  fails with `UNKNOWN_IDENTIFIER`, matching real CH ≥ 24), but it lags the
  deployed server. After a `chdb` pin bump, re-probe both; verify version- and
  settings-sensitive shapes against a real ClickHouse at the deployment's
  version.
- **chDB has no JIT compiler** (`USE_EMBEDDED_COMPILER` is empty in
  `system.build_options`; the Docker image and the release binaries have it
  `ON`). A server with the compiler compiles an expression after
  `min_count_to_compile_expression` (3) runs, and compiled code can differ
  from the interpreter: `toInt64(1 / 0)` throws `Code: 70` for three runs,
  then returns `9223372036854775807`. A test that asserts an expression error
  sets `compile_expressions = 0` on the query, or it passes on chDB and fails
  on `docker` once the expression warms up.
- The chDB transport embeds the Arrow external-table structure string in a
  single-quoted SQL literal (see below) — escaping bugs only surface there.

## Parameter binding implementation

The user-facing binding gotchas are in the `noemata-clickhouse` skill's
`frame-sql.md`;
when implementing or extending a binder/scanner:

- **A placeholder's type can be parameterized, so a scanner must balance
  parens.** `{p:Array(String)}` / `{m:Map(String, Tuple(UInt8, UInt8))}` are
  not a fixed five-token shape; a token-window matcher silently skips exactly
  the parameters that are hardest to debug. One scanner lives in the repo
  (`ClickHouseDialect.scanPlaceholders`, which `extractSQLParams` and
  `@noemata/sql/placeholders.ts` project) — it balances parens; don't hand-roll
  a second that doesn't.
- **Parse a type argument list with quote awareness, not just paren balance.**
  `DateTime64(3, 'UTC')` is fine on parens alone; `Enum8('a,b' = 1)` splits at
  the wrong comma, and a mis-split type silently disables whatever the splitter
  feeds. Same for tuple arity: `Tuple(String, UInt64)` given a one-element
  value renders `('web')` — valid SQL that is not the bound value. Refuse on a
  mismatch rather than emitting a narrower literal.
- **A placeholder name must be identifier-shaped; the binder owns that, not
  its callers.** ClickHouse parses `{name:Type}` up to the colon, so a name
  carrying anything outside `[A-Za-z0-9_]` is a hard parse error —
  `{Events.Timestamp:String}` fails with `Code: 62 … Expected colon between
name and type`. Leading digits are fine (`{1abc:String}` binds). Callers name
  a parameter after what it binds — usually a column, and a nested column
  (`Events.Timestamp`) or a quoted alias is not identifier-shaped — so
  `bindParam` sanitizes; sanitizing per call
  site means the one that forgets emits SQL that won't parse. A name is only a
  _preferred_ hint: the binder coalesces a same-name/same-value binding and
  renames on any other collision (`${name}_0`), so callers need no prefix or
  namespace to stay unique — two names that sanitize alike are just a collision.
- **Never render a bare `NULL` for a type that isn't `Nullable(...)`.**
  `WHERE x = NULL` is never true under three-valued logic, and `FROM NULL`
  doesn't parse — a type-blind null produces a statement that fails or
  silently returns nothing. Dispatch on the declared type and render `NULL`
  only where it admits one.
- **Inlining a value and binding it as a parameter are different contracts.**
  Execution wants placeholders left in place (stable cache key / `query_log`
  fingerprint; CH does the value parsing); display wants everything
  substituted so the statement can be pasted into a client. Noemata keeps
  both: `inlineSafeParameters` (execution — refuses structural types) and
  `inlineParametersForDisplay` (display — renders
  `Array`/`Tuple`/`Map`/`Nullable`). If a value can't be faithfully rendered
  as a literal, leave the placeholder: a visible `{name:Type}` beats silently
  wrong SQL.

- **Batch query parameters to stay within ClickHouse's encoded size limits.**
  `@clickhouse/client` sends `query_params` in the URL. ClickHouse rejects a
  URL-encoded parameter above the default `http_max_field_value_size` of
  131,072 bytes with `HTML Form Exception: Field value too long`. A URL above
  `http_max_uri_size` (1 MiB) fails with
  `HTTP request URI invalid or too long`. `use_multipart_params_auto` moves
  parameters into the request body, but each parameter remains subject to the
  field limit. Use `batchQueryParameters` (`server/client/query_parameter_batches.ts`)
  to split items across statements. chDB does not enforce these limits; tests
  use `largestArrayParameterBytes` to measure encoded array parameters.

## Arrow external tables (sending nested data _into_ ClickHouse)

Arrow `Struct`/`List`/`Map` columns cross into ClickHouse as
`Tuple`/`Array`/`Map` (`dataTableToClickHouseExternal`). They arrive from
`@expr/cel` (a map literal builds a Struct, a list literal a List) and from
ClickHouse itself — a result fed back as another query's `from:`. Verified on
CH 26.5.1, re-verified on 26.8.1:

- **Scalar uploads preserve Arrow field nullability.** Generated detection workflow joins request `join_use_nulls: 1` per statement so missing scalar values are NULL.
- **A decoded result can hold a different dictionary in each batch.** ClickHouse
  sends a new dictionary with every block whose values differ (verified on
  26.8.10), and flechette writes a dictionary column with its first batch's
  dictionary. Flechette also numbers dictionaries by value-type object, which
  two columns rebuilt from one field type share. `encodeArrowIPC` rebuilds a
  table in either state into one batch, each dictionary under its own value
  type. Written as it is, ClickHouse rejects the upload (`dictionary index …
out of range`) and a flechette round trip returns wrong values or fails.
- **Nullability lives on the leaves, never around the nest.** CH rejects
  `Nullable(Tuple(…))` (Code 44, unless `enable_nullable_tuple_type` — the
  setting `allow_experimental_nullable_tuple_type` is a compatibility alias)
  and `Nullable(Array/Map(…))` (Code 43) — the structure string wraps only leaf
  fields (`pair Tuple(fg Nullable(Float64))`). A null _row_ of a nested column
  reads as the type's default (empty array; tuple of per-element defaults —
  `null` only for `Nullable` elements, else `0`/`''`, indistinguishable from
  real data).
- **A `Map` key can't be `Nullable`** (Code 36) — and the Arrow reader
  validates the Arrow schema independently (`Code: 1002 … Map's keys must be
non-nullable`), so declaring a bare `String` key over a nullable Arrow key
  field fails anyway.
- **Fields match Arrow by _name_; a mismatch is silent** — top-level columns
  and tuple elements come back all-nulls with no error (order irrelevant;
  unnamed `Tuple(T1, T2)` falls back to positional). An _unquoted_ name that
  needs quoting fails loudly; a syntactically-valid wrong name is silent data
  loss.
- **Names must survive quoting.** Back-quote anything that isn't
  `[A-Za-z_][A-Za-z0-9_]*` (map keys like `service.name`; bare non-ASCII is a
  syntax error). Inside a quoted identifier CH un-escapes C-style backslash
  sequences and reads a doubled backtick as a literal one — escape `\` as `\\`
  and `` ` `` by doubling. Two names have no valid spelling: the empty string
  and `null` (reserved; collides with the Nullable null-map subcolumn —
  `` `NULL` ``/`` `nUll` `` are fine). Duplicate tuple element names are
  rejected (Code 15) though Arrow permits them.
- **Escaping is per-transport.** The server transport posts the structure
  string as a multipart form field; the chDB transport embeds it in a
  **single-quoted SQL literal** (`file(…, 'ArrowStream', '<structure>')`),
  which CH un-escapes _before_ the identifier parser runs — so a backslash
  must be escaped **twice** there or the identifier decodes to something else
  (`a\b` → `a<0x08>`) and the column silently reads all-nulls. A
  structure-string change is only half-tested until it has run against a real
  ClickHouse.
- **Temporal types must carry their unit.** Arrow `Timestamp` unit → CH
  `DateTime64` precision (`SECOND`→0, `MILLI`→3, `MICRO`→6, `NANO`→9) or
  sub-millisecond digits are silently dropped — OTel timestamps are natively
  nanosecond. Map a day-unit Arrow `Date` to **`Date32`**, not `Date` (`Date`
  is a UInt16 day offset that wraps outside 1970–2149 without error). The
  frames layer only normalizes _top-level_ temporal columns; nested ones
  arrive with their original unit.
- **`UUID` and `FixedString(16)` are the same Arrow type** (FixedSizeBinary
  stride 16, no discriminator). Guessing UUID reinterprets FixedString bytes;
  guessing FixedString hard-fails on a UUID (Code 48). Project to `String` in
  the source query.
- **`Array(Nullable(T))` is not `Array(T)` to the array functions.** Bare
  `arraySum(vals)` errors; use the lambda form
  `arraySum(x -> assumeNotNull(x), vals)`.
- **`JSON`/`Object` and `Dynamic` can't go over Arrow at all yet** on
  ClickHouse 26.5–26.8, failing with
  `Code: 48. Method getDataAt is not supported for Object`. This is a
  regression from CH PR #91170; pre-26.5 servers rejected the same query
  with a clean `UNKNOWN_TYPE`. Project the column to `String` at the query
  boundary (`toJSONString(json_col)` or `CAST(dyn_col AS String)`) and decode
  client-side — `@expr/json_parse` already reattaches the `json` codec so the
  values reach the frame as parsed. CH PR #115250 (open, targets `master`) is
  the upstream fix: it adds `output_format_arrow_unsupported_types`
  (`throw`/`text`/`binary`, default `binary`) that serializes JSON/Dynamic
  through `ISerialization::serializeText`/`serializeBinary`, tags the column
  with the `clickhouse.opaque` Arrow extension name, and carries the
  ClickHouse type in `ARROW:extension:metadata`. Once it lands in a stable
  release and the pin moves, the project-to-`String` workaround can retire.
- **`Variant` comes _out_ as an Arrow dense Union**, but nothing maps a
  Union back in, so a Variant-bearing result fails when reused as a `from:`.

## Channels & connection pooling

- **Three scopes** (`@noemata/client/types.ts`;
  `ClickHouseChannel`/`ClickHouseConnection` in `server/client/`):
  - **address** — socket pool, concurrency budget, keep-alive TTL, phase
    observation. The channel is keyed by origin. These settings govern traffic
    to the server and are shared by configs that use the same origin.
  - **credential** — the account making the request. Credentials belong to the
    connection.
  - **database** — the database for telemetry queries. `channel.as()` binds it to
    the connection. `connection.storage(deployment)` selects the database for the
    deployment's tables. `ClickHouseChannel.open()` takes a `ClickHouseAddress`
    containing `hosts` and the request budget. The channel does not retain the
    query database. The server resolves the database for each request from its tenant config
    (`api_context_plugin` → `getTenantConfig` → `channels.for`). Several deployments
    can share a ClickHouse host. Resolve the configured default with
    `defaultDatabaseOf(db)` (`@noemata/client/default_database.ts`).
- **Bind the connection to a database that exists, not to the one you are about
  to create.** The file store creates its database and tables lazily on first
  write, but the driver client binds a database at construction, so a connection
  opened against a not-yet-created one fails every query with `UNKNOWN_DATABASE`
  (code 81) before the lazy `CREATE` can run — a first publish into a segmented
  file-store database can never succeed. Pass the deployment's own target to
  `channel.as()` and give the store's database to `storage.fileStore({ database })`
  instead; the two are independent (`fs.{sync,remote}.database` vs
  `db.clickhouse.default_database`). Same shape as the read-only-user trap in the
  `clickhouse-dev` skill: a missing file-store table is a permission error, not an
  empty result.
- **Do not expect one socket pool per address.** `@clickhouse/client` binds a
  database and credentials into its own pool, so native clients stay keyed by
  `(database, auth)`. Governing _admission_ per address is what makes that moot:
  bound the requests in flight and the live socket count follows however they are
  spread across clients. (The channel does still share one `http.Agent` — see
  below for what that does and does not take over.)
- **The engine takes a `ClickHouseDispatch`, never a driver client**
  (`shared/db/clickhouse_dispatch.ts`). `query`/`exec` plus a `DBWork` and a
  lifetime is the whole contract, so every environment's engine runs on a
  governed route: `ClickHouseConnection.dispatch` on the server and the CLI, and
  `ClickHouseBrowserChannel.dispatch` in the tab. One implementation serves all
  of them (`ClickHouseClientDispatch`), which is also what retired the
  `client as any` the Node/Web client type split used to force.
  - The dispatch is **unspanned on purpose** — its callers already span
    (the engine's query span in `createDBEngine`, `ClickHouseConnection.exec`'s), and
    a second same-name span per statement only obscures the waterfall. The
    limiter's queue span is the exception: that wait shows up nowhere else.
  - Its `exec` releases the permit on the **response head**, not on drain. The
    caller consumes the stream outside the call, so a permit tied to an iterator
    nobody finishes never comes back.
- **The browser gets its own channel, one per tab** (`browser/browser_channel.ts`),
  addressing the server's `_proxy` rather than ClickHouse and authenticated by the
  session cookie — so it has no credential axis and exactly one connection. Its
  budget is `db.clickhouse.max_client_connections`, which rides to the browser on
  the auth-context deployment payload. It bounds a tab's share; the server's
  `max_server_connections` bounds every client together. Over HTTP/2 the browser
  imposes no per-origin cap of its own, so without this a wide dashboard fans out
  as far as its panels allow.
- **Driver logging is OFF on every channel client.** Noemata cancels queries
  routinely (superseded panels, disconnects, disposed validation runs) and the
  driver logs each abort at ERROR. Real failures reach the caller as thrown
  errors and land on the span.

## Credentials are not proved by `ping`

- **Require credentials and resolve the database in one place.** `createClickHouseDBEngineForConnection`
  takes `auth` as a required field and resolves the database through
  `defaultDatabaseOf`, which applies the default telemetry database. Every `AnyAuth`
  variant requires credentials. The CLI gets them from `resolveCurrentUser`.
  `withProjectDBEngine` checks them before rendering and reports rejected
  credentials as a connection error.
- **`/ping` answers 200 unauthenticated, even on a password-protected server**,
  and `ClickHouseChannel.ping()` builds its client from `clientOptions()`, which
  carries no credentials at all. A ping proves the host is reachable and nothing
  about identity — a reachability gate in front of authenticated work passes with
  a wrong password, or none.
- **`connection.auth.validate()` is the credential check** (`client/auth.ts`): it
  runs `ping({ select: true })` — a real `SELECT` — and classifies the failure as
  `DBAuthValidationError` with `invalid_credentials` / `forbidden` /
  `db_unavailable`. Call it before doing work whose failure would otherwise
  surface as a raw driver error.
- **It proves `SELECT`, never a write.** A user granted `SELECT` and nothing else
  validates clean and fails at the first write, so translate that failure where
  it lands. Pre-flighting is possible but rarely worth it — see below.
- **Codes over message regexes**: `ACCESS_DENIED` = `497` (authenticated, missing
  a `GRANT` — the fix is a `GRANT`), `AUTHENTICATION_FAILED` = `516` (wrong user
  or password). Both in `shared/clickhouse_errors.ts` with `isAccessDeniedError`
  and `isAuthenticationFailedError`. ClickHouse sends HTTP 403 for both, and
  only the `X-ClickHouse-Exception-Code` header tells them apart. The app's
  ClickHouse proxy answers `516` with 401, which signs the browser out, and
  `497` with 403. The API answers `497` with 403 (`toResponseError`). A route
  also runs statements as the server's own identity, so the API checks the
  request's credentials on a `516` (`attributeCredentialRejection`) and answers
  401 only when ClickHouse rejects those.
- **A write denial arrives buried.** Bulk file-store writes batch, so the
  `ClickHouseError` surfaces inside an `AggregateError`, often under a `cause`.
  Match with `someError(error, isAccessDeniedError)` (`@noemata/std/error.ts`);
  testing only the top-level error misses it.

### Asking "may I write here?" before writing (measured on 26.5)

- **`INSERT INTO <t> SELECT … WHERE 0` is the exact probe.** ClickHouse's own
  access control answers it, it writes zero rows, and the error names the precise
  grant (`INSERT(col, …) ON db.table`). Costs one round trip per table. Its limit
  is that the table must already exist — against a not-yet-created file-store
  table it returns `UNKNOWN_TABLE` (60), not `ACCESS_DENIED`, so a first publish
  needs a separate story anyway.
- **`CHECK GRANT <privilege> ON <db.table>` returns 1 when the current user has
  the privilege and 0 otherwise.** One statement can check several privileges.
  The check includes roles, wildcards, partial revokes, and privilege
  hierarchy. It also works before the table exists. The resource installer
  checks each statement's required privileges this way (`resource_grants.ts`).
- **`SHOW GRANTS` lists grants but does not resolve effective table privileges.**
  Use `CHECK GRANT` to test access to a specific object.
- **`system.grants` requires `SELECT ON system.grants`**, so it is not available
  to a least-privilege user.

## Work kinds (`DBWork`)

- **`@noemata/std/db_work.ts` is the whole vocabulary** — kinds, classes, the two
  policy tables, `QUERY_KIND_HEADER`, `DEFAULT_QUERY_KIND`. Add or re-tune a kind
  there and nowhere else. It sits in `std` because every layer that schedules or
  labels a query needs it and `std` is already below all of them: putting it in
  `@noemata/db` would force `@noemata/telemetry` to depend on `@noemata/db` just
  to write `workAttributes`, which lives in `@noemata/telemetry/semconv` beside
  the two keys it writes.
- **The caller declares the kind; the tables decide the schedule.**
  `QueryOptions.kind` is required, so every `engine.query` call site says what it
  is for: `panel` for a rendered query, `autocomplete` for a value lookup behind a
  keystroke, `schema` for a `DESCRIBE` or `system.completions` probe,
  `file_store`, `admin`. Kind → class → admission is two lookup tables, not an
  ordinal — `interactive` differs from `foreground` by admission, a future
  `background` would differ by ordering, and one number cannot mean both.
- **The kind travels on `QUERY_KIND_HEADER`**, set by every dispatch and read by
  `declaredQueryKind` at each server hop that only sees HTTP — **both** browser
  entry points: the `_proxy` relay (`ClickHouseConnection.request`) and the
  `_query` route. Add a third and it must read the header too, or work arrives
  labelled `panel` whatever the client said. Unknown or absent →
  `DEFAULT_QUERY_KIND` (`panel`), the cautious end of the scale. The header is
  unverified; it only buys exemption from the queue, and the exempt kinds cap
  their own
  `max_execution_time` server-side.
- **Validate an inbound kind with `Object.hasOwn`, not `in`.** The policy table
  is an object literal, so `in` also answers to `constructor` — which then
  classes as neither `interactive` nor `foreground` and drops out of the queue
  entirely. `declaredQueryKind` already does this; go through it.
- **Whatever a span schedules on, it must also report.** Stamp
  `workAttributes(work)` on the operation span, not only where the limiter's
  queue span does: the queue span exists only when the request actually waited,
  so a kind recorded there alone is missing from every uncontended query — which
  is most of them.
- **An evicted channel must be closed, not dropped.** Nothing else holds a
  reference, so its native clients and their sockets leak — the LRU needs a
  `dispose` that closes, and shutdown must await the same closes because `dispose`
  does not.
- **The relay is a channel surface, not a special case.** `ClickHouseConnection`
  exposes `request()` for opaque passthrough beside `exec`/`query`, so the browser
  proxy authenticates and is governed exactly like everything else.

## Address governance (`max_server_connections`)

- **The channel owns one `http.Agent` for its address**, handed to every native
  client under it. Left to itself the driver builds one agent per client, so a
  password-authenticated deployment opens a pool per credential and reuses
  nothing between them. Verified live at a budget of 2: 3 of 6 requests rode
  reused sockets **across two credentials**.
  - Set the shared agent's `timeout` to the derived idle TTL and disable each
    client's `keep_alive.idle_socket_ttl` with zero. The driver's `SocketPool`
    tracks idle timers per client even with a custom agent. Those timers can
    destroy a socket another client is using. The agent applies its timeout
    when a socket becomes idle; active requests use their own request timeout.
  - **`client.close()` destroys the agent you gave it.** `NodeBaseConnection.close()`
    runs `this.agent.destroy()` with no check for whether it owns the agent, so any
    short-lived client built with the channel's `http_agent` tears down the whole
    address's pool when it closes. Give a throwaway client (a probe, a one-shot
    command) no `http_agent` — `ClickHouseChannel.clientOptions(db, {pooled:false})`
    — and only let clients the channel itself closes share the pool.
  - The pool is **not** the budget: it is sized above the limit so the measured
    queue stays the binding constraint, and it cannot cover the relay, where
    `fetch` has no agent to size.
- **The budget is admission, not sockets** — measured equivalent (8 concurrent at
  a bound of 2: `maxSockets` 4.19s, permits 4.13s, identical socket counts), but
  admission also spans the relay and can exempt a class. Sockets cannot: an
  exempt query behind a saturated `maxSockets: 1` waited **1.89s**, versus
  **0.02s** through a permit gate, and exempting it would need a second agent,
  which splits the very bound being set.
- **Aborted requests linger in `agent.requests`** until a socket frees (the
  caller is rejected promptly and the dead entry is skipped, so it is bookkeeping
  rather than head-of-line blocking) — another reason queue depth is worth owning.
- **`idle_socket_ttl` is derived, not guessed** (`keep_alive_timeout.ts`). The
  driver's 2500 ms default is sized for ClickHouse Cloud's 3s; against a
  self-hosted server advertising 30s it discards healthy sockets and reconnects
  on any gap over 2.5s. The channel probes `/ping` once on open — no credentials
  needed, and ClickHouse sends `Keep-Alive: timeout=N` even on a 403 — and applies
  undici's arithmetic, `min(hint − 1s, 10s)`, floored at the old default. Live
  deployment: 30s advertised → 10s. A probe failure falls back, since a channel
  must open against a database that is down. undici does this itself on the
  `fetch` path, and uses native timers for keep-alive, which is why the relay
  needs none of the apparatus the agent path does.

## `@clickhouse/client` with a custom `FORMAT`

- **`insert()` cannot send RowBinary — use `exec({ query, values })`.**
  `insert()` runs `values` through the client's values encoder, which passes
  bytes through only for its `SupportedRawFormats` (CSV/TSV/CustomSeparated/
  Parquet). RowBinary fails in _both_ stream modes: a byte stream is rejected
  up front ("expected Readable Stream with enabled object mode"), and an
  object-mode stream is JSON-encoded per chunk. `exec` with `values` POSTs the
  stream as the raw body, untouched; the OTel sink uses it
  (`server/otel/insert_client.ts`).
- **`Readable.from([buf])` is object mode by default** — pass
  `{ objectMode: false }`, or the client treats each chunk as a row to
  serialize. This is what separates the two errors above; easy to misdiagnose.
- **`exec` holds the socket until its response stream is consumed** — an
  INSERT's response body carries nothing useful; `destroy()` it.
- **The web client refuses streams for `insert()`** and its `exec` ignores
  `values`. For RowBinary in a browser, POST the HTTP endpoint directly
  (`shared/otel/fetch_client.ts`).
- **Never `for await` an `exec()` result stream.** `result.stream` follows the
  client: a `Readable` under `@clickhouse/client` (async-iterable), a
  `ReadableStream` under `@clickhouse/client-web`. Async iteration of a
  `ReadableStream` is `Symbol.asyncIterator` on its prototype, which **WebKit
  does not implement** — `for await` throws `undefined is not a function (near
'...e of o.stream...')` and every query fails in Safari while Chrome and
  Firefox are fine. Read through `getReader()`, which every engine supports;
  `collectStreamBytes` (`shared/db/collect_stream_bytes.ts`) handles both
  shapes. TypeScript will not catch this on its own: the DOM types give
  `ReadableStream` no `Symbol.asyncIterator`, so reaching one requires a cast
  that also hides the bug. What does catch it is typing the stream as the union
  — `ClickHouseDispatch` returns `ClickHouseByteStream`, so there is no cast to
  hide behind and `collectStreamBytes` is the only way to read it.
- **Server error messages carry trailing whitespace.** ClickHouse ends many of
  them with a space (`… LIMIT 1. `). Never key or compare on a raw message —
  trim first. Anything that joins the client's verbatim message to a message
  we re-render (which our own error paths trim) silently stops matching:
  the frame-run telemetry's dedupe of the two records for one failed query
  missed on exactly this.

## HTTP compression when relaying to/from ClickHouse

Both directions carry a rule, and both fail silently when broken.

**Request direction.** ClickHouse decompresses a request body per its
`Content-Encoding`, so that header must describe the bytes actually sent. The
server decompresses request bodies before a route sees them
(`@fastify/compress`, registered ahead of every route), so a relayed
`Content-Encoding` is stale and CH rejects the query with
`Code: 271, CANNOT_DECOMPRESS` (`Not a gzip stream`). `connection.proxy` deletes
it alongside `host`/`content-length`/`authorization`/`x-clickhouse-*`; nothing
on that path re-encodes, so bodies go up as identity. A byte-passthrough route
that must preserve client compression instead needs `decompress: false` on the
route **and** a raw-buffer body parser — a `text/plain` parser corrupts gzip
bytes through its UTF-8 decode.

**Response direction.** Since 26.4 ClickHouse compresses HTTP responses **by
default** (`changed = 0` in `system.settings`), honouring the request's
`Accept-Encoding`. Any relay of a CH response must drop `Content-Encoding`
(fetch has already decoded the body) — which is only sound for codings the
runtime's `fetch` actually decodes:

| coding                    | Node 22         | Node 24 |
| ------------------------- | --------------- | ------- |
| `gzip` / `deflate` / `br` | decoded         | decoded |
| `zstd`                    | **not decoded** | decoded |

Browsers advertise `zstd`, so **never forward a client's `Accept-Encoding` to
ClickHouse verbatim** — pin it to a coding that round-trips
(`RESULT_ACCEPT_ENCODING` in `shared/db/result_transport.ts`). The failure mode
is silent: the browser receives zstd bytes labelled uncompressed, every
query-backed panel fails to parse, and it works on one Node version but not
another.

**`db.clickhouse.compression` controls result compression on every ClickHouse hop.**
Results use unframed Arrow (`ARROW_STREAM_SETTINGS`); uncoded results can be
several times larger (21 KB raw versus 3.8 KB compressed in the measured
example). The setting lives on `ClickHouseAddress`, so a channel applies it to
all three request paths: `@clickhouse/client` (`clientResultCompression`), the
connection's `fetch` for external-table queries, and the `_proxy` relay (both
use `applyResultCompression`). When compression is on, all three paths request
`gzip` with `enable_http_compression=1`; gzip is the only coding the driver
decodes. When compression is off, the `fetch` requests send
`Accept-Encoding: identity`, because ClickHouse compresses by default and
undici otherwise offers `gzip, deflate`. The proxy decodes each browser query's
ClickHouse response, then `@fastify/compress` compresses it for the browser
(`api.server.compression`). When ClickHouse runs next to the server, disabling
compression on the ClickHouse hop avoids CPU work on both sides without
saving useful bandwidth. Settings maps reject `enable_http_compression`
(`RESERVED_CLICKHOUSE_SETTINGS`), so a configured or per-statement setting
can't make one path differ from the others.

## The `_proxy` byte pass-through

ClickHouse never interprets a request's `content-type` — a POST body is opaque
bytes — so `/internal/db/clickhouse/_proxy` must forward it undecoded no matter
what a client labels it. Browser external-table queries POST
`multipart/form-data` carrying binary Arrow, which any string parser corrupts.

Fastify resolves content-type parsers by exact match, then prefix, and only then
the `'*'` catch-all, so a catch-all alone still loses to the built-in
`application/json` and `text/plain` parsers. A pass-through scope needs
`removeAllContentTypeParsers()` **and**
`addContentTypeParser('*', { parseAs: 'buffer' })`. Parsers are encapsulated per
plugin scope, which is why the route lives in its own
(`api/db/create_clickhouse_proxy_plugin.ts`) — either call on the root instance
would strip body parsing from the whole API.

**Headers are controlled in two layers, and a new one must pick the right
layer.** The plugin allowlists what the _client_ may contribute — its
`FORWARDED_REQUEST_HEADERS` (`content-type`, `QUERY_KIND_HEADER`, W3C trace
context), applied by the shared `server/forwarded_headers.ts` the OTLP proxy
also uses. Anything else the browser attaches, the session cookie above all,
means nothing to ClickHouse and would only be recorded in its query and access
logs. `ClickHouseConnection.request` then controls what _we_ must own: it deletes
`host`/`content-length`/`authorization`/`content-encoding`/`x-clickhouse-{user,key,access-token}`,
pins `accept-encoding` (`PROXY_ACCEPT_ENCODING`) and `readonly` (`db.clickhouse.readonly`, default 1), and injects the
credential from the request's resolved identity. So a client can never choose its
own ClickHouse user, and a header the relay needs upstream has to be added to the
allowlist or it is silently dropped.

## Query result cache & cost attribution

`QueryCache` (`@noemata/frames/shared/db/query_cache.ts`), owned by the shared
engine in `create_db_engine.ts`, shares executions for identical bound
statements, settings and formats. Concurrent requests join the execution in
flight. A later request within the TTL replays its retained result. Each
execution uses one transfer and one decode. A statement binds only the view
parameters referenced by its SQL. `renderCompiledQuery` reads those placeholder
names from the SQL rendered for the compiled node. Routes over one view that
render the same SQL therefore use one key, even when their other parameters
differ.

- **A retained entry holds only the result.** When the execution settles, the
  cache releases the `fetch` closure, `QueryOptions` and caller signal. An abort
  reason can retain stack frames and their receivers. A retained signal can
  therefore keep the query evaluation reachable. On the workflow runner, 100
  entries holding their closures retained 180 MiB, including 5.3 MiB of result
  data.
- **A kind that never replays retains no completed result.** `workflow` and
  `action` (`DB_QUERY_KIND_RESULT_REUSE`) join an execution in flight. Their
  result is retained only when a replaying caller joined the same execution or
  when the result replaces an older result under the key.
- **Retained results have three limits:** 100 entries, 64 MiB total and
  8 MiB per result (`max`, `maxBytes`, `maxResultBytes`). A `Table` uses its
  Arrow IPC payload (`Table.encodedArrow()`); JSON rows use a sampled estimate.
  A timer removes expired results while the engine is idle.
- **Three metrics describe retention:** `noemata.db.cache.entries` and
  `noemata.db.cache.bytes` report levels. `noemata.db.cache.evictions` counts
  dropped and refused results by `noemata.db.cache.eviction.reason`. A rising
  `capacity` count indicates that a budget may be too small for the workload.
  The metrics count result bytes only. Memory that an entry keeps reachable
  beyond its result appears in the heap floor (`v8js.memory.heap.used`).
- **The TTL starts when the execution starts.** Existing callers can wait for
  an execution beyond the TTL. A later caller starts a new execution.
- **An execution in flight takes precedence over a retained result.** A
  `workflow` or `action` request refreshes a key that has a retained result.
  Requests of every kind made during the refresh join it and receive the new
  result.
- **A cancelled caller leaves its execution at once.** The execution keeps
  running for the other callers and holds no reference to the cancelled
  caller's signal.

- **A page routinely issues the same query several times.** `@expr/map` and
  `@expr/derive` re-embed their whole `from` expression once per mapped column
  (`promoteOverColumn` / `promoteToStandalone`), and `useCompiler` runs each
  compile in its own keyed scope so they cannot share a memo. The cache absorbs
  it completely — verified against `system.query_log`: one `query_id` for a page
  the pre-fix report called two queries. **This is not a performance bug; don't
  refactor the expression model over it.**
- **It masks a caching test that isn't scoped past its TTL.** Two callers
  issuing identical SQL are one execution regardless of any cache above it, so a
  test asserting "layer X deduped this" passes with layer X removed. Give the
  engine a TTL the test outlives (`cache: { ttl }` + a real delay) and mutate the
  wiring to confirm the test fails before trusting it. The same applies to
  reading a measurement: within 30s and 100 entries, a repeated query proves
  nothing about the layer you meant to measure.
- **A relative bound's instant belongs to the scope, not its readers.**
  `@expr/unbound_query`'s `now-7d` resolves to absolute ms that ride in the
  bound parameters, so whoever samples `now` decides whether two reads are one
  execution. Sampling per call re-keys the query on every unrelated emission;
  sampling per _consumer_ additionally gives two panels running the same
  authored query two different windows (measured: `1400000-5000000` vs
  `1460000-5060000`) and moves the window on a remount. `TimerangeEvaluation`
  owns it: the engine root always carries one, and a frame that opens a window
  scope shadows it (`timerangeScopeEntries`). `now` is seeded when the scope
  opens and re-stamped only by `invalidate()`, which `@block/timerange` calls
  when the picker creates a window — the one place a window is replaced.
  `invalidate()` updates `now` without emitting. The picker publishes the new
  window next, and queries resolve against the updated instant on that emission.
  Keep the re-stamp silent; a separate emission would also resolve against the
  old window.
- **External-table queries go through the cache too, keyed by `Table.id`.**
  Their payloads can't be in the key — hashing costs a pass per query, and
  `sha256Hex` is `node:crypto`, so the browser path can't use it. Every `Table`
  carries an id minted at construction instead, which is sound because `Table`
  is immutable: one instance always serializes to the same bytes. The engine
  appends the sorted `name=id` pairs to the statement's key. Keying on identity
  rather than content is what lets the Arrow serialization move _inside_ the
  fetch: a hit skips `dataTableToClickHouseExternal` (a `compact().toArrow()` +
  `tableToIPC` of every table) entirely. Two tables built separately from the
  same rows get different ids and so miss — a redundant query, never a wrong
  result.
- **An identity-keyed cache is only as good as the identity upstream of it.**
  A stage that allocates per emission destroys it silently: `useQuery`'s
  time-context stage (`applyTimeContext`, which mints a table to carry the
  stamp) minted a fresh `Table` on every emission, so a sub-query feeding another
  query's `from:` arrived as a new instance each time and never hit — measured
  as 2 distinct instances for a byte-identical outer query, 1 once the stage
  memoized on `(source instance, context fields)`. When adding an identity key,
  test the _producing_ pipeline, not just the cache.
- `createClickHouseDBEngineForConnection` forwards deployment `query_settings` beneath explicit engine overrides. `request_timeout` sets the native client HTTP timeout and seeds the driver's `max_execution_time`; a passthrough `max_execution_time` overrides only the server cap.
- **In-memory queries** over bound external tables accept scalar projections, CASE,
  WHERE (including constant-list IN/NOT IN), grouped COUNT/SUM/MAX/ANY and temporal MIN with aggregate filters, HAVING, COALESCE, numeric addition, supported joins, sorting, and slicing (`cache: memory`).
  Unsupported expressions or sources send the whole query and its bound tables
  to the database. See [the planner contract](in-memory-queries.md) for operation
  ordering, dialect extensions, and type restrictions. Each execution plans
  the statement again without the inputs' schemas; literal slot values,
  statement parameters, bound parameters and row counts become execution
  parameters, and the executor types the plan against the inputs. The driver passes configured
  query settings into the local dialect. `DBDriver.resolveQueryOptions` translates
  typed `timeout` / `allColumns` options, then applies passthrough overrides. Both
  `DBEngine.execute` local planning and `DBEngine.query` remote dispatch use this
  resolver; the remote cache keys the effective settings. Unmodeled statement options
  force remote execution. For local execution, bare joins require explicit
  `join_default_strictness: ALL`, and outer joins over non-nullable columns require
  explicit `join_use_nulls`. Unknown server defaults cause local refusal.
- Query preparation emits `noemata.query.work.duration` and, on Node,
  `noemata.query.work.cpu.time` histograms in seconds under `@noemata/frames`.
  `noemata.query.phase` separates binding, lowering, planning, compilation,
  rendering, and request binding. Both metrics exclude measured child phases;
  sum their histogram sums to attribute work without counting nested
  preparation twice.
- CPU readings use `process.threadCpuUsage()` around synchronous work only.
  Browser metrics omit CPU time. Elapsed time includes scheduling and GC;
  CPU time excludes descheduling but cannot attribute other V8 thread work.
  These metrics exclude network waits, ClickHouse execution, and response
  decoding. Opt-in preparation diagnostics add a `parse` phase, including parser calls before `DBEngine.plan`.
  Recording requires an enabled metrics exporter and stops at telemetry
  shutdown. Attributes are phase, `ok`/`error`, and the ambient component;
  SQL, frame IDs, and measure names are excluded.
- Set `telemetry.metrics.query_preparation: true` or
  `NOEMATA_TELEMETRY_METRICS_QUERY_PREPARATION=true` to enable cache, parser and
  template diagnostics with a configured metrics exporter. The default is false.
  Use `telemetry.browser.metrics.query_preparation` and
  `telemetry.server.metrics.query_preparation` to override each runtime.
  Disabled diagnostics skip counter attributes and parser clocks; caches retain
  weak registration and incremental key-length accounting for later opt-in.
- Opt-in query preparation caches emit `noemata.query.cache.lookups`, grouped by
  `noemata.query.cache` (`expression`, `statement`, `node`) and
  `noemata.query.outcome` (`hit`, `miss`, `invalidated`, `bypass`). Failed
  parses retained in a cache count as hits on subsequent lookups. Compute the
  lookup hit rate as `hit / (hit + miss + invalidated)`;
  track bypasses separately. A high hit rate can reflect repeated work within
  one execution, so compare parse counts and phase CPU before inferring savings.
- Observable gauges `noemata.query.cache.entries`, `.key.characters`, and
  `.instances` aggregate live caches by category and count a shared cache once.
  Key length counts UTF-16 code units, not heap bytes or cached AST size.
  Caches maintain key length on insertion and removal; export reads one total per cache.
  Instrumentation holds weak references; abandoned caches disappear after GC.
  Compare occupancy and key length per instance to distinguish large keys from
  an increasing number of cache owners. Result caches retain their separate
  `noemata.db.cache.*` metrics.
- `noemata.query.sql.parses` counts actual parser attempts by `noemata.sql.position`
  (`statement`, `expression`, `relation`) and `ok`/`error`. Cache hits do not
  increment it; unsupported SQL followed by raw fallback increments `error`.
  Tokenization and placeholder scanning are not parser calls. Repeated parsing
  of the same SQL counts each time; no SQL text or hash becomes an attribute.
- `noemata.query.template.operations` counts `definition`, `instance`,
  `bind`, and `compose` by `noemata.template.operation`. `compose` counts
  substitutions during preparation; `bind` counts fully supplied query trees.
  Counts begin when preparation diagnostics are enabled, so module-initialized definitions can
  precede recording. These are work counts, not retained-object counts. Compare
  bindings and parser attempts per frame render or workflow run with phase
  duration, CPU time and process memory; none alone estimates allocation bytes.
- **`noemata.db.cache` is the cost-attribution boundary**, not a hit-rate
  statistic: `miss` ran the query, `shared` joined an execution already in
  flight, `hit` replayed a completed one, `memory` was answered by the in-process
  planner, `bypass` skipped the cache. Only `miss` and `bypass` may carry `noemata.db.server_elapsed`,
  `.memory_usage` and the `read_*` counters — a cache-served read replays the
  originating execution's `Table`, transport headers and all, so stamping them
  per span multiplies one execution by its subscriber count. Keep the query id
  on cache-served reads: it names which execution served them.
- **A call that starts an execution reports `miss`.** The cache removes failed
  executions and executions abandoned by every caller. The next call under the
  key starts an execution and reports `miss`.
- **`X-ClickHouse-Summary`'s `memory_usage` is not the query's peak.** Measured
  against `system.query_log.memory_usage` for the same `query_id` (four queries,
  live otel-demo): the header reads 2.6–4.7× low (5.9 vs 15.2 MB, 12.5 vs 33.8,
  1.2 vs 5.5, 5.9 vs 17.5). `elapsed_ns` tracks `query_duration_ms` within ~1%,
  so the header is sound for duration and scan counters — go to `query_log` for
  memory.

## Client-side query cost

Server time dominates, but the client pipeline runs on the browser's main
thread: per traced query the client spends about 2 ms compiling, binding
parameters and capturing the semantic SQL, and an overview-scale page compiles
~20 queries per render.

- **Count work by statement size _and_ by call count — whichever is
  exploding.** Within one compile, size dominates. Across a _page_ the
  multiplier flips: a view's expressions are the same handful of fragments for
  every query compiled against it, so before memoization a single dashboard
  sweep tokenized 29.4k times for 1.2k distinct strings (96% repeats) —
  `ResourceAttributes['host.name']` alone several hundred times.
- **Memoize on the SQL string, at the point the derived result is produced.**
  `ClickHouseDialect.scanPlaceholders` keeps a bounded `LRUCache` keyed on the
  SQL, because ad-hoc SQL from notebooks and the editor is an open set.
- **Scope a compiler cache to the DB runtime, not the module and not the
  compiler.** One engine builds many compilers over overlapping views (a pack's
  tabs share one; frames embed frames), so most reuse is _between_ compilers,
  and unlike a module singleton a runtime-scoped memo dies with the engine and
  stays isolated per workspace.
- **Keep reusable compile values on the parameterized view and its relations.**
  A frame runtime and its metadata adapter share the `ViewInstanceNode` of a
  route; statements compile against it with `DBEngine.compileStatement`, and
  `DBEngine.plan` renders the result. The instance keeps the route's values
  with the deployment and cluster names for the engine's compiler. The
  parameterized view of a route pattern keeps the lowered view, its level
  scalars (`ParameterizedViewNode.levelScalars`), and the table schemas
  (`ParameterizedViewNode.tableSchema`), and each parameterized relation keeps
  its `TableSpecs` (`ParameterizedViewRelationNode.specs`); every route of the
  pattern shares them. The instance's engine facts keep the stored-column specs
  and the rollup join of each view table (`StoredColumnTables`, `RollupTables`)
  for the latest discovery. Each plan compiles every statement level again,
  except when a prepared instance statement is reused. A caller discovers the resources of
  the instance's tables with `DBEngine.discover(instance)`, then compiles and
  plans the query under the root context:
  `DBEngine.plan(engine.compileStatement(instance, query, context))`. Callers
  without a frame (the standalone runtime, the notebook editor) use the instance of the empty
  view of their `PageRenderHost` (`PageRenderHost.emptyView`).
  Callers of an unaddressed view use `view.unscopedInvocation()`.
- **Attribute a cache's owners across construction, not just the hot method.**
  Tagging "which compiler asked for this key" only around `compile()` said 97.6%
  of annotation keys had a single owner — the opposite of the truth, because the
  bulk of that work ran in the compiler _constructor_ and fell into one untagged
  bucket. Confirm a scoping decision with a deterministic counter (parses
  executed) rather than sampled attribution.
- **Give every shared-cache test SQL no other test uses.** A memo shared across
  test files hands a later test a statement an earlier test already compiled —
  every compile of it then agrees and the test passes for the wrong reason.
  Verify a regression test bites by reverting the fix and watching it fail, not
  by watching it pass.
- **Profile the render window, not the process.** Attaching a profiler over a
  whole CLI run buries the signal: `thread-stream`'s shutdown busy-wait spins
  while the inspector holds the process open and took 79% of samples. Drive
  `runFrame` over every route in a project and start/stop
  `node:inspector`'s `Profiler` around just the render loop. Give the harness a
  stub `Logger` rather than the real one, which drags `thread-stream` back in.
- **Install the integrations before profiling a fresh worktree.** `projects/*/@frames`
  is gitignored, so a new worktree enumerates only the hand-authored frames — 2
  routes instead of 45, and a baseline 16x too small. Run
  `node ./apps/dev-cli/checks/integrations_check.mts` (what `pnpm all` invokes) first.
- **Pin the window and replay sampled params to diff compiled SQL.** Compiled
  statements bake in `now`-relative bounds and live-sampled route param values, so
  two runs of the _same_ code differ. Seed an absolute window via
  `buildRenderState({ window })` and persist the sampled params to a file the
  later run reads back; then a byte diff of the captures means something. Validate
  the harness by capturing twice on unchanged code before trusting a comparison.
