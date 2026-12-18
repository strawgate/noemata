# The query pipeline

Status: historical design as of 2026-09-02. Many type, function, and file
names in it have since changed or been removed; read
[`query-node-compilation.md`](query-node-compilation.md) and
[`query-compile-phases.md`](query-compile-phases.md) for the current
compiler.

The stages a query passes through from authored form to SQL or an in-memory
plan. The measurements in §8 were taken against the live GKE ClickHouse
(26.7.5.10) or the repository on 2026-09-02.

## 1. What we are building

Every query Noemata runs passes through one pipeline with five stages. Each
stage has one input type and one output type, and a query is text at exactly
two points: where an author wrote it, and where it leaves for the database.

```
                 structured query ──lower──┐
   authored                                ├──▶ QueryNode
                 SQL text ──parse──▶ AST ──reduce──┘
                                                 │
   compiled      view expansion · macro expansion · reachability
   per context   scan narrowing · pruning · assembly        (QueryNode ▶ QueryNode)
                                                 │
   executed             ┌────────────────────────┴───────────────────┐
                 in-memory plan over Arrow tables       AST ──print──▶ SQL ──▶ ClickHouse
```

Today the same work is spread over nine hops, and a query becomes text and is
read back four times along the way: `structuredQueryToNode` emits string
glue; `compileCommonExpressions` renders that glue to classify it, tokenizes
it for references, and parses it for aliases and dynamic columns; `fuse_raw`
parses a raw query, deep-copies the tree, rewrites it, and regenerates; the
in-memory planner parses the rendered statement again to build its plan. Two
representations of the same query are analysed by five pairs of functions,
one for the structured shape and one for the raw shape, and the two are kept
in agreement by hand.

The pipeline replaces that with one representation. The rules:

- **`QueryNode` is the only thing the compiler reads.** A structured query
  lowers into it; SQL text parses into it. Nothing downstream of the boundary
  reads text.
- **The dialect owns syntax and function facts.** It parses, it says which
  functions aggregate, it expands macros, and it prints. It does not know what
  a view is.
- **The compiler owns views.** Expansion, reachability, narrowing, pruning and
  assembly are walks and rewrites over `QuerySelectNode`, dialect-free.
- **No text scan stands in front of a walk.** Every regex over SQL in the
  compiler today is a prefilter added ahead of a parse that was expensive,
  each documented as over-approximating in the safe direction. With the tree
  in hand and a parse at 3 µs, a prefilter saves nothing and its
  over-approximation is a real cost — a `'count('` inside a string literal
  forfeits the scan pushdown (§8.4). After this plan the only regexes that
  touch SQL-adjacent text validate a name or escape a literal
  (`SAFE_IDENTIFIER`, the placeholder name shape, quote escaping); none reads
  a statement.
- **Fallbacks are opaque, not approximate.** What the IR cannot carry travels
  as the printed text of the smallest enclosing position — an expression, a
  relation, or the whole statement — and the compiler treats that position as
  a sealed box. A query the compiler cannot see into is wrapped in a derived
  table, which §4.3 shows is the correct assembly rather than a degraded one.

## 2. The five stages

### 2.1 Lower — structured query to `QuerySelectNode`

**Input.** A `StructuredQuery` (`packages/std/src/shared/sql/structured_query.ts`)
whose value positions hold SQL text or `{ identifier }`, with nested
`QueryInstruction`s in `from` and `with.<name>.cte`.

**Output.** A `QuerySelectNode` (#1006). Nested instructions lower to nested
`QuerySelectNode`s. Each carries its own `QueryRenderContext` — the timerange,
resolution, timezone and interval of its level — so a macro inside a nested
level resolves against that level's window.

**Done (#1054, #1064).** `structuredQueryToNode` builds a `QuerySelectNode`.
Value positions that are text are parsed in position by the dialect; text
that does not parse stays a `raw` node in that position.
`buildQueryInstructionNode` nests a child instruction as a select or set
operation carrying its own `QueryRenderContext`: a compile level. `compileQuery` compiles each
nested level first, against the spec its context reads
(`CompileOptions.levels`), and substitutes the assembled select with the
level's `WITH` inside the subquery; the level above treats a nested level as
closed (`compile/levels.ts`), which is what sealing achieved textually.
A subquery without a context whose `FROM` reads only one view table
compiles as its own level, using the spec and context of its enclosing level
(`compile/subquery_levels.ts`). The compiler marks the subquery with an empty
context. A subquery stays in the enclosing level when it names a scalar from
an enclosing `WITH`, correlates with an enclosing `FROM`, or reads a table
whose alias matches its physical table's name. A subquery that reads an
enclosing CTE compiles without the enclosing `WITH` names when the CTE bodies
do not name a view table, scalar, or table aggregate defined by the nested
level.
`QueryRenderContext` carries each level's `filters` as predicate nodes. The
store keeps one parameterized view per scope of a route pattern. Its route predicates compare
each param's column with a placeholder named for that param. Each plan binds
the route's values from its `ViewInvocationNode`.
`structured` / `query` / `sealed` / `concat` variants are deleted: a
statement the dialect cannot read is `raw` in statement position, and the
predicates the runtime builds are `binary` / `in` trees.

`q.cached` and `q.uncached` construct instances of kind-specific classes, such
as `QueryBinaryNode` and `QuerySelectNode`. `q.cached` interns nodes; `q.uncached`
builds a new node on every call. Each class extends `QueryNodeBase<Kind, Body>`.
Use `node.mapChildren(map, arg)` to copy a node with mapped children, and
`queryNodeClass(kind, body)` to build a node of a kind known only at runtime.
An identifier is a `QueryUnqualifiedIdentifierNode` (one name) or a
`QueryQualifiedIdentifierNode` (a path of two or more names); both have the
kind `identifier`. Aliases and binding names (select item and relation aliases,
CTE and CSE names, window names) and the `select_star` qualifier are identifier
nodes in the body. The node keys include these names. `children()` and
`mapChildren` visit only operands, so an identifier rewrite leaves bindings
unchanged.
SQL text is a `QuerySyntaxNode` leaf for one grammar position, which the
dialect reads when the tree parses.

Templates are preparation objects outside the query-node union. `compose`
substitutes child slots during preparation; `bind` supplies every slot and
returns a query tree that shares fixed branches. Bucket interval and timezone
are explicit inputs.
See [Query templates](../packages/dev-docs/content/query-templates.md) for the
API, ownership, and reuse contract.

### 2.2 Parse — SQL text to AST to `QueryNode`

**Input.** A statement an author wrote (`@expr/query` with a string body, a
`queryView` call, a notebook cell), or a fragment in a structured position.

**Output.** A `QueryNode`, plus the list of gaps: constructs the IR could not
carry and the text each was carried as.

**Today.** Text is wrapped as `q.query(text)` and read by five separate passes
on every compile (§8.3). The parser is polyglot-wasm, 8 MB, 280–575 MB
resident, accepting SQL ClickHouse rejects.

**Changes.** `dialect.parse(text)` runs #1048's `parse` then `toQueryNode`,
once per distinct text, behind the existing LRU. #1048's reduce already
implements the fallback rule: `PREWHERE`, `ARRAY JOIN`, `LIMIT BY`,
`SETTINGS`, `FINAL`, lambdas, `COLUMNS(…)`, a parametric call to a non-aggregate function and a
scalar `WITH` each become a `raw` node at the smallest position that accepts
one, and a gap at statement level makes the whole statement a `query` node,
which the compiler wraps.

Three dialect-specific normalisations run inside the reduce, because they turn
ClickHouse spellings into IR shapes the compiler reads:

- `nameIf(args…, cond)` reduces to `aggregate_call(name, args, filter: cond)`.
  The IR already has `filter` on an aggregate call; `-If` is ClickHouse's
  spelling of it. §4.6 explains why this matters.
- `count()` and `count(*)` reduce to the same aggregate call.
- `if(c, a, b)` and `multiIf(…)` reduce to a `case` node, `ifNull(a, b)` to
  `coalesce`, and a one-argument conversion function (`toFloat64`,
  `toString`, `toDateTime`, …, or `toDateTime64(x, 3)`) to a `cast` to the
  logical type. The reducer marks the node as written in another spelling (a native node).
  Structural passes, the in-memory planner, and the printer read the shape.
  For example, `count(*)` prints as `count()`.

After this stage there is no raw-versus-structured distinction. A raw query
that fits the IR is the same `QuerySelectNode` its structured equivalent would
have produced (§8.5 shows the two already compile to the same SQL today, at
the cost of the five paired implementations).

### 2.3 Reduce — `QueryNode` to `QueryNode`

The compiler passes, each a walk or a `transform` over the tree. In order:

1. **Macro expansion.** `QueryMacroNode.lower(context)` returns the node a
   macro stands for, read from the dialect's `macros` catalog entry. Aggregate macros (`count`, `count_distinct`, `ratio`,
   `quantile`, `last`) expand structurally in the base dialect; the time
   macros (`time_bucket`, `timerange`, `timestamp`, `time_interval`) have no
   structural form and expand through the dialect's module-level macro
   templates, whose slots are the macro's operands.
2. **View expansion.** For each view table the root select reads: replace the
   table reference with a CTE projecting `*` plus the table's row-level
   scalars, AND the table's `where` into the CTE, and promote the table's
   aggregate scalars to top-level scalar CTEs (`WITH expr AS name`), scoped to
   the tables the root select's `from` names. Row-level versus aggregate is
   read off the scalar's node: an `aggregate_call` anywhere outside a subquery
   makes it aggregate; a window node makes it row-level and unliftable. This
   replaces `view_annotator`, `classify_expression`, and
   `projectTableScalars`' use of annotations.
3. **Reachability.** The names the root reaches, transitively through the
   entries it references: a walk over `identifier` nodes. Exact, since every
   position is structural or an opaque `raw` whose text is tokenized once.
   A table's WHERE and row scalars join the walk when the walk reaches the
   table's name, and a dynamic column selection reaches every row scalar of
   each table it reaches. A table the walk never reaches is not rewritten
   (`CompileOptions.table`) and contributes nothing. Replaces
   `nodeReferences` / `namesInSQL`.
4. **Scan narrowing.** For the single table the root reads, AND into its CTE
   the union of the `filter`s of every reached aggregate, unless the root
   selects columns dynamically (`*`, `COLUMNS`) or reaches an aggregate with
   no filter. Reads `aggregate_call.filter`, which is where a measure's
   `scope`, a macro's `where`, and a user's `countIf` condition all end up
   after §2.2. Replaces `reachedScopeUnion` and `queryWritesAggregate`.
5. **Pruning.** Use the reached names to select scalar bindings and row
   scalars once, in declaration order. Dynamic projections reach all row
   scalars except internal aliases of their own physical columns. Include
   those aliases only when the query or another reached scalar reads them.
6. **Assembly.** Put generated scalar bindings and table CTEs outside the
   user's select. With no generated entries, emit the user query directly.

All six passes live in `@noemata/sql` (§4.10), because none of them reads
ClickHouse syntax once the dialect has parsed. The dialect contributes
`isAggregateFunction(name)` and its `macros` lowerings; frames contributes the
`ViewSpec` and drives the passes from `ViewCompiler`
(`packages/frames/src/shared/db/view_compiler.ts`). The engine plans the
`CompiledStatement` that `DBEngine.compileStatement` returns: the compiled
tree with the view instance, the query, the root level's context, and
the routing, filters and candidate resources of the compile. Each level of a compile reads its
context's `LevelShape` (`level_shape.ts`): the window mode, whether the
context has a time range, the bucket interval, each filter's predicate, and
the injected bindings. The shape leaves out the window bounds, `selectedEnd`,
`transform`, and the filter and `{ param }` values, which the plan binds as
parameters. A level with a time range reads each context filter as its
`FilterSkeleton` (`filter_skeleton.ts`): the predicate with a placeholder
`_filter_<i>_<j>` in place of each scalar `param` value and each string
literal that a comparison, `IN`, or `LIKE` reads. The skeleton is the parse
of its own SQL text, so filters that differ only by their values have one
shape. `levelSpec` (`level_spec.ts`) builds the view spec of a level of one
shape. A table's parts in one dialect are the `TableSpecs` the table
instance keeps (`ParameterizedViewRelationNode.specs`, `table_specs.ts`): the parsed timestamp, the table's predicate with
the route predicates, its relation, its classified scalars, the window
predicate under each placeholder suffix a level read, and the classification
with `_ts` and `_time_bucket` under each bucket interval a level read. The
window and interval scalars are kept by the lowered view
(`ParameterizedViewNode.levelScalars`, `level_scalars.ts`). A level of a view table's relation that reads the window
takes the context of the level that reads the table. Each scalar set
keeps its prepared classification per dialect name. `q.cached.syntax.<position>(text)` returns one leaf per position and fixed
SQL text. Each dialect keeps its reading on the leaf's interned syntax.
Documents, pages, and runs that author the same text share its reading; see
[shared expression syntax](shared-expression-syntax.md). Replace changed nodes and scalar maps;
mutating a published definition would leave these kept values stale. Measure lowering
shares lowered scalar maps across consumers of the same definition and measure
context. It preserves each consumer's table filters.

For `_time_bucket` and `_ts`, the builder supplies structured expressions and
reclassifies their transitive dependents. Opaque expressions with unknown
references are conservatively reclassified. These contextual results stay in
the builder; shared definitions retain no execution values. A level spec
builds a table's part the first time a compile reads the table
(`LazyTableSpecs`), so a compile classifies only the tables its levels read.
A database contributes its view dialect, `DBDriver.viewDialect`: the SQL
dialect and the measure lowering
(`packages/clickhouse/src/shared/db/query_compiler/lower_measures.ts`).

`ViewCompiler.compile` compiles every level of the query. It reads the shape
of each level, builds the level's spec for that shape, reads the discovered
resources node of each table, and chooses the source of each level that a
rollup answers at the compiler's clock (`RollupRouting`). A `PlanCompilation`
holds the level shapes, parameters, routes, and resource uses of one compile.
A window one minute later compiles to the same SQL text with other parameters
when it chooses the same routes. An instance statement keeps one prepared form
of its compile per route (`PreparedStatement`), so a later occurrence whose
compile reads the same executes the kept plan with that occurrence's window
values, route bounds and own parameters; see
[node-owned compilation](query-node-compilation.md).

### 2.4 Plan — in-memory or remote

**Input.** The compiled root node, the resolved parameter values, and the
dialect with the statement's query settings.

**Output.** An untyped statement plan (`InMemoryStatement`) with its
execution parameters, or the decision to render, with a reason.

`tryInMemoryQuery` (`frames/shared/db/in_memory_query.ts`) carries the
`noemata.in_memory_query` span and the provenance stamp; the engine sees only
queries bound for the database. A statement whose inputs are all inline
tables plans on every execution with `planInMemory`, which reads the nodes,
the dialect and its settings and no input schema. Literal slot values,
statement parameters and row counts are value holes whose values travel as
execution parameters. The executor types the plan against the inputs'
schemas, prunes and binds it, on the calling thread or in a SQL worker, and
a refused typing runs the statement in the database. Table references for
context binding come from the tree (`tableReferences`), with
`OpaqueTextFacts.tables` giving the exact tables of opaque statement text.
[The planner contract](in-memory-queries.md) lists what the planner supports.

**Literal slots.** A literal value bound to a `number`, `string` or `bool`
slot in an expression position takes a statement position. This applies to
composition arguments, inline compositions and root invocations
(`ASTComposer.literalSlotArgument`). The parameter record prints the value
as a literal. Statements with different values share a statement key and
plan ID; the plan key includes the values. ClickHouse queries, in-memory
query provenance and captured statements contain the literal values. `NULL`,
negative numbers and other unsupported literal forms compose in place.
Parentheses preserve the meaning of negative literals under operators with
tighter precedence. `render()` renders invocations in place.

**Holes.** `QueryRenderer.ast` binds each free placeholder in an executed
statement to a root position and records its name in `ComposedStatement.holes`
and `QueryPlan.holes`. A `lookup` hole contains the compiled value for its
name, or `undefined` until `resolveQueryBindings` resolves that name from the
lowered node's `freePlaceholders` and the current context. The renderer does
not print SQL to resolve context values. Execution passes the value vector in
`QueryExecuteOptions.values`; `executePlan` throws `UnboundPlaceholderError`
when a lookup has no value. Database requests name positional holes `qpN`.
Text the lexer cannot read retains its names in `text` holes, which database
requests bind by name.

**Workers.** The planning decision stays on the main thread. A SQL worker
task carries the statement's operation list and expression records, and the
tables cross as shared Arrow buffers; see the [SQL worker
contract](../packages/frames/src/server/db/README.md). Provenance
(`withSource`, the debug-panel statement) is stamped on the main thread after
the result returns.

### 2.5 Render — `QueryNode` to SQL

**Input.** The compiled root node.

**Output.** A `QueryObject`: SQL text and the bound parameter values.

`dialect.render(node)` renders the node with `renderQueryNode`
(`@noemata/clickhouse-sql/render_query_node.ts`). The renderer composes the
statement AST of the node as a flat fragment
([node ASTs](node-asts.md)) and prints the fragment with the one ClickHouse
printer (`print_ast.ts`). The composer visits query nodes and builds no
ClickHouse object tree. An invocation in an expression position and a macro
contribute a composition over the kept fragment of the template's prepared
body, with the slot values as arguments; a literal value of a `number`,
`string` or `bool` slot takes a position of the parameter list. A template
whose body has no fragment with holes, and an invocation in another position,
contributes the node it reads in the context of the enclosing invocations. A
text leaf contributes the ClickHouse tree its syntax keeps. The printer derives
parentheses from the operator priorities. The composer assigns bound values parameter positions in node traversal order
and names their placeholders `qpN`. A placeholder without a value keeps its
name.

## 3. The dialect

`QueryDialect` and `BaseQueryDialect` are in `@noemata/sql`
(`query_dialect.ts`) beside `QueryNode` (§4.10). `QueryDialect` extends
`QueryParser`, `QueryRenderer`, `QueryCatalogs` and `InMemorySemantics`; see
[node-owned compilation](query-node-compilation.md) for their members. The ClickHouse dialect lives in
`@noemata/clickhouse-sql` (`dialect.ts`) rather than in `@noemata/clickhouse`:
frames' test double needs a real dialect, and frames cannot depend on the
ClickHouse package, so the dialect sits with the parser it wraps and
`@noemata/clickhouse` re-exports nothing — it calls it.

`BaseQueryDialect` implements what is SQL-standard: `typeName` for the
logical types, the shared in-memory planning, and the reduction plumbing. It
leaves the parsers, `render`, `format`, the function catalogue and the macro
lowerings to each dialect, since each is a fact about one grammar or one
function catalogue.

`ClickHouseDialect extends BaseQueryDialect`: its parsers apply the two
normalisations in §2.2; `render` composes a statement AST and prints it;
`isAggregateFunction` reads the generated catalogue with combinator
stripping; each macro expansion is a module-level template that the composer
and the in-memory planner read, and `QueryMacroNode.lower` builds the
expansion from it for the view.

Two things are deliberately not on the interface:

- **Nothing about views.** `ViewCompiler` compiles against a view instance for
  every dialect, parameterised by a `QueryDialect`.
- **Nothing about execution.** `execute` stays on `DBEngine`. The planning
  decision in §2.4 lives with the frames execute stage.

## 4. Decisions

Each of these is a place the plan could have gone another way. The choice and
the evidence are given together so a reviewer can disagree with the evidence
rather than the conclusion.

### 4.1 Render by visiting query nodes

The ClickHouse composer (`ast_compose*.ts`) visits query nodes and writes the
records of a statement AST into a flat fragment, so a render builds no
ClickHouse object tree. A template body in an expression position is composed
once into a fragment with holes, which each invocation composes over
(`packages/dev-docs/content/clickhouse-sql.md`, "Prepared expressions"). The printer over fragments (`print_ast.ts`) derives parentheses
from the operator table and the tags of the records, so text ANDed with a
view predicate is parenthesised. A text `and` or `or` operand stays one
argument of the call around it and prints in parentheses. Output is not
byte-identical to an earlier renderer's. §4.2.

### 4.2 The output gate is semantic, not textual

Around sixty test files snapshot rendered SQL. A real printer re-spaces and
re-parenthesises, so every one of them moves once. The gate that replaces
"byte-identical" is the one #1048 already runs: for each statement in
`corpus/fixtures/noemata.json` (the 1,607 statements the packs generate),
`parseQueryToJSON(formatQuery(new))` must equal the same of `old` on a
ClickHouse of the pinned version. That is stronger than a text comparison —
it proves the two statements mean the same thing to the server — and it is
what lets the sequence in §6 change the renderer in one PR.

`validate` (120 frame states on live data) and the integration
suites run after every PR in the sequence as the behavioural check.

### 4.3 Scope generated tables separately

Keep view filters in a separate `SELECT` from user aliases. For example,
`SELECT 2 AS Time FROM samples` must still apply the view's `Time > 1`
predicate to the source column. A query with generated bindings uses
`WITH samples AS (...) SELECT * FROM (<query>)`. This keeps the user's
aliases and `WITH` entries local to the query.

### 4.4 A fallback is text, re-parsed in position

A gap in the reduce could be carried as an opaque dialect AST subtree
instead of its printed text, which would save the re-parse in §2.5. That puts
a ClickHouse type inside `@noemata/std`'s IR, or an `unknown` payload the
dialect has to trust. The re-parse costs about 3 µs on a p99 statement and a
gap is rare — the constructs that produce one are ClickHouse-only clauses.
Text stays the carrier; revisit if a measurement says otherwise.

### 4.5 Parse once per text

`lowerQueryExpression` converts an authored expression into the node the
compiler reads and attaches each level's resolved context. A structured
query's lowering is a dialect-specific member of its `QueryDefinitionNode`, or
of the query node itself when no document defines the query. A document builds
one query definition node per query fragment when it parses.
Composers such as `@expr/grouping_set`, the catalog expressions, and
`@expr/paired_query` keep their composed queries as members of their own query
definition node. Renders of the same fragment can then bind the same template.
Queries without a retained owner get a new template per hook scope. Template levels use
`authoredStructuredQueryToNode`. For SQL text, the interned statement holds
the template. A SQL text level lowers to the statement's parsed tree, cached
by dialect name, with the level context on its select. Text with parameters,
or text that does not parse to a level, stays in a `raw` node with its
context; the compiler parses that node on each compile. An expression with an
`@expr/*` value in `select`, `where`, `group_by`, `order_by`, or `limit` is
lowered from each input reconstruction without a template.

### 4.6 Aggregates carry their scope as `filter`

Scan narrowing pushes the union of reached measures' predicates into the
table scan. It is the largest measured win in the compiler
(2,024,979 rows / 6,172 ms against 227,417 rows / 249 ms on three measures)
and today it is forfeited for the whole query whenever the user writes any
aggregate call of their own — filtered or not — because `queryWritesAggregate`
is a regex over the rendered SQL and cannot see an aggregate's scope. It is
forfeited for a string literal containing `count(` too (§8.4).

After §2.2, every aggregate in the tree is an `aggregate_call`, and every one
that reads only some rows says so in `filter`: a lowered measure's `scope`, a
`count` macro's `where`, a user's `countIf(x, cond)`. Narrowing reads
`filter`, and the rule becomes one sentence: **an aggregate with no filter
anywhere in the reached set forfeits narrowing; an aggregate with one
contributes its filter to the union — whoever wrote it.** A user's bare
`count()` forfeits, because it counts what it scans. A user's
`countIf(Duration > 1000)` joins the union, exactly as a view measure with a
`scope` does today. `ViewScalarExpressionBinding.scope` is deleted;
the measure lowerer emits nodes whose `filter` carries it.

**Amended (#1068).** A conjunct is left out of the scan when it reads a column
the engine marks unnarrowable (`ViewTableSpec.unnarrowable`, read once per
physical table when `DBEngine.bind` binds a view): for ClickHouse, a column a `text` index
covers, since ClickHouse 26 reads a `WHERE` over one from the index before it
chooses a projection, and the narrowed scan then uses none (measured 18 → 578
granules on `otel_logs`). Dropping a conjunct widens the arm, so the union
still keeps every row; an arm with no conjunct left keeps the scan wide. A
table with no facts (its index metadata could not be read) narrows as if no
index covered it.

### 4.7 Measures lower to nodes, and the annotator goes

`lower_measures.ts` writes ClickHouse text from templates and stamps
`derived` / `internal` / `scope` on the result; `view_annotator` then parses
that text back to learn whether it aggregates and what it depends on. Every
window function in the system comes from this lowerer (five `OVER` sites,
none among the 623 SQL scalars the packs ship). Emitting nodes records what
the lowerer already knows when it emits. Authored SQL scalars
are parsed by §2.2 like any other text, and view expansion reads the tree.
`view_annotator.ts`, `classify_expression.ts` and `clickhouse_aggregates.ts`
are deleted; `isAggregateFunction` is the dialect's.

### 4.8 The IR gains a literal node

The IR had no literal, so #1048's reduce carried every constant as `raw`
text, and the in-memory planner could not read a `LIMIT 100` without parsing
it. `QueryLiteralNode` joins `QueryNode` (#1050): a number as its source
text, so `1.10` and a 64-bit integer survive; a string as its decoded value,
which the dialect quotes and escapes when it renders, because escape spelling
is dialect syntax and the IR is not; a boolean; and `NULL`. The one visible
consequence is that `'don''t'` comes back as `'don\'t'` after a reduce and a
lower — the same value — so the fixture round-trip test normalises string
spelling on both sides.

### 4.9 Polyglot is removed last, in one PR

Every consumer is ported by the PRs before it; the last PR deletes the
package, its three build plugins, the wasm sidecar and the `initPolyglot()`
gate. The memory measurement in #1048 (35.8 MB retained against 568.1 MB) is
the number that PR claims.

**Done (#1065).** The package, its three bundler plugins, `vite-plugin-wasm`,
the `initPolyglot()` gates in the app and Storybook, the wasm-specific build
checks and service-worker bucket, and the tests of the vendored patches are
deleted; the docs and comments that described the wasm are rewritten. The
client build emits no `.wasm` asset.

### 4.10 The IR and the compiler move to `@noemata/sql`

`packages/std/src/shared/sql/` — `query_node.ts`, `structured_query.ts`,
`query_fragment.ts`, `to_fragment_object.ts`, `sql_dialect.ts`,
`sql_document.ts` — becomes a package, `@noemata/sql`, and `QueryDialect`,
`BaseQueryDialect`, the literal node, and the compiler passes of §2.3 go with
it. The move is clean: those six files import only `@noemata/tinyschema` and
two type files from `@noemata/std` (`timerange_types.ts`, `resolution.ts`),
and nothing else in `@noemata/std` imports them back. The graph becomes
`std ← sql ← clickhouse-sql ← clickhouse` and `sql ← frames ← clickhouse`,
with no cycle. 143 files move their imports (96 in frames, 39 in clickhouse,
four in the parser package, one each in workflows, client, the CLI and the
app); #1048's one dependency changes from `@noemata/std` to `@noemata/sql`.
Done in #1050.

The compiler cannot import frames' view types because scalar bindings carry
`Format` and other presentation fields. Frames builds a plain `ViewSpec` from
the `ParameterizedViewNode`, with each table's `where` node and row-level and aggregate
scalars as nodes. The ClickHouse compiler consumes the `ViewSpec` instead of
reading the `ParameterizedViewNode` directly.

### 4.11 An expression written in another spelling is a native node

The dialect's reduce discards a spelling wherever two source forms map to
one IR node: a function-form operator (`equals(a, b)` for `a = b`), an
operator the IR has no shape for (`a % b` as `modulo(a, b)`), `count(*)`,
the standard `DISTINCT` and `FILTER (WHERE …)` spellings the printer renders
as `-Distinct` and `-If`, and a string literal escaped differently from the
printer's. `QueryNativeNode` (#1063) wraps exactly those expressions:
`{ native: { node, dialect } }`. The node does not hold the spelling. A
function-form operator reduces to the operator node, so the compiler sees one
shape for both spellings.

The printer reads the inner node. Each spelling
of an expression therefore prints in the same form in every process. An
unaliased select item is named by its printed expression. A native node's
exact key combines its dialect with its inner node's key, so the cached
reducer returns one node for each expression and dialect. `view` reads
through the wrapper when a pass dispatches on an expression kind, and
`children()` makes the wrapper transparent to tree walks. `structuralKey`
does not include native wrappers. Reduce followed by lower prints text that
parses to the same tree and prints identically again for every statement in
the corpus. Comma joins are the exception because a relation cannot carry a
comma join.

## 5. What is deleted

| file                                                                                                                                                               | replaced by                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `frames/shared/db/render_query_node.ts`, `clickhouse/…/render_query_node.ts`                                                                                       | `dialect.render`                   |
| `clickhouse/…/query_compiler/view_annotator.ts`, `classify_expression.ts`, `clickhouse_aggregates.ts`                                                              | view expansion reading nodes       |
| `clickhouse/…/query_compiler/fuse_raw.ts`                                                                                                                          | a `transform` in assembly          |
| `prune_common_expressions.ts`: `classifyOpaque`, `rawTopLevelAliases`, `namesInSQL`, `statementSelectsDynamicColumns`, `fusableRawSelect`, the sealed-subtree mask | walks over nodes                   |
| `compile_common_expressions.ts`: `queryWritesAggregate`, `reachedScopeUnion`'s scope table                                                                         | `aggregate_call.filter`            |
| `frames/shared/db/extract_sql_references.ts`, `parsed_query.ts`'s AST                                                                                              | `dialect.parse` and #1048 `facts`  |
| `frames/shared/db/planner/plan_*.ts`, `ast_helpers.ts`                                                                                                             | a narrowing over `QuerySelectNode` |
| `QuerySealedNode`, `QueryStructuredNode`, `QueryQueryNode`, `QueryConcatNode`                                                                                      | `QuerySelectNode.context`, `raw`   |
| `@noemata/polyglot-wasm` and its plugins                                                                                                                           | `@noemata/clickhouse-sql`          |

## 6. The PR sequence

Each PR lands on `main` green on its own. The gate for every one is
`pnpm all`, the affected unit tests, the integration suites, and
`validate` against `projects/dev-ws`. PRs that change rendered SQL
add the semantic gate in §4.2.

1. **Land #1048, then create `@noemata/sql`.** #1048 lands as it is. #1050,
   stacked on it, moves `packages/std/src/shared/sql/` into the new package,
   updates the import sites and #1048's dependency, and adds the `literal`
   node (§4.8) and the scope argument to the macro hook (§3). No behaviour
   change.
2. **Tokenizer swap.** #1051, stacked on #1050: `scanPlaceholders`,
   `namesInSQL`, the planner's `WITH TIES` guard, and the completion tokens
   read ClickHouse's lexer through `@noemata/clickhouse-sql`. The placeholder
   API loses its `dialect` parameter, and frames and clickhouse depend on the
   parser package directly until PR 3 hides the scanner behind
   `QueryDialect`. The completion tokenizer maps lexer kinds into the
   classifier's own vocabulary in one place — a keyword set, `VAR`, the
   punctuation names — so the classifier is unchanged. No SQL output changes.
   The debug panel's formatter is the printer rather than the tokenizer, so
   it moves in PR 3.
3. **Render through the printer.** #1053, stacked on #1051: `dialect.render`
   replaces `renderQueryNode`; `QueryDialect`, `BaseQueryDialect` and
   `ClickHouseDialect` land with it, and the structured lowering, the GROUP BY
   prepend and the render-scope helpers move into `@noemata/sql`. Everything
   upstream is unchanged, so the string glue `structuredQueryToNode` emits is
   parsed as text in position and printed. Every SQL snapshot moved once: bare
   identifiers unless quoting is needed (then backticks), parentheses from the
   operator table, `LIMIT offset, count`, `INNER JOIN`. The debug panel and
   `format()` pretty-print through the same printer.
4. **Lower structured queries to `QuerySelectNode`.** #1054, stacked on
   #1053: §2.1 without the nesting change — `sealed` children stay for now.
   Rendered SQL is unchanged, since the printer normalises both forms to the
   same tree. `children()` on each `@noemata/sql` node class enumerates its
   children (references, never bindings) and reachability walks the lowered
   form through it, so pruning stays exact for structured queries.
5. **Parse raw text at the boundary.** #1056, stacked on #1054: §2.2 with the
   two normalisations. `buildQueryInstructionNode` hands a raw statement to
   `engine.queryDialect.parseOrRaw` and lowers a structured one to its select
   node. The dialect inlines bound identifier
   placeholders itself and carries bound values on the nodes that name
   them; a value no placeholder names is not forwarded. Still on polyglot:
   `resolveQueryBindings`' reference extraction and the in-memory planner
   (PR 8).
6. **Rewrite the compiler passes over nodes.** #1057, stacked on #1056: §2.3
   steps 3–6 in `@noemata/sql/compile/`, over a `ViewSpec` the ClickHouse
   package builds from its lowered view and annotations (§4.10; it moves to
   frames once PR 7 makes the classification a node walk). Wrap is the
   assembly for every query with a prelude; a query with nothing to prepend
   stands alone. Aggregate promotion
   stays scoped to the sole `FROM` table under every assembly, since that is
   what keeps an engine-derived aggregate's bare column from binding leftmost
   across a JOIN, which the wrap does not answer; narrowing also requires that
   no subquery reads the table. The IR gained the `cse` `WITH` entry the
   prelude needs, and the dialect gained `parseExpressionOrThrow`, `parseExpressionOrRaw`, `textFacts` and
   `isColumnMatcher` (§3). A review pass added `parse_query_tree.ts`: every text
   leaf the dialect can read is parsed in its position before the passes run
   (a view WHERE, a context filter, the slots of a structured query), which
   is §2.1's rule applied in the compiler while the lowering is still
   dialect-free; the token facts remain for text the dialect could not read.
   A composed measure scope is the OR of its distinct disjuncts as nodes.
   `prune_common_expressions.ts`, `compile_common_expressions.ts`,
   `project_table_scalars.ts` and the CTE glue are gone. Gate: the full
   suite, both integration projects, `validate` (121 states).
7. **Classify from the tree; delete the annotator.** #1059, stacked on
   #1057: §2.3 step 2, §4.6, §4.7. `classifyTableScalars`
   (`@noemata/sql/compile/table_scalars.ts`) reads aggregate-ness, windows
   and scope off each scalar's tree through `expressionFacts`; the spec
   builder moved to `frames/shared/db/build_view_spec.ts`. A promoted
   scalar's scope is the OR of its aggregate calls' filters and the scopes it
   composes, with absorption (`a OR (a AND b)` is `a`), and narrowing reads
   the filters of the aggregates the query computes itself when the table
   CTE can evaluate them (`userAggregateFilters`): a user's `countIf` joins
   the union. `view_annotator.ts`, `classify_expression.ts`,
   `clickhouse_aggregates.ts`, `clickhouse_function_classes.ts`,
   `ViewScalarExpressionBinding.scope` and `writesAggregate` are gone. Two
   rulings the plan did not have: a scan a reached window reads narrows
   only by filters over the columns the window partitions by
   (`ViewScalarSpec.partitionedBy`, resolved through the table's scalars),
   since any other filter changes what `lagInFrame` sees; and the lowerer
   keeps its SQL templates, parsed once at
   the spec boundary, because they are ClickHouse text either way and the
   quantile reading is a lambda the IR carries as a gap. Gate: the measures
   and distribution integration suites, `validate` (121 states,
   with #1055).
8. **Plan in memory from nodes.** #1062, stacked on #1061: §2.4. The
   planner is a narrowing over `QuerySelectNode` in `@noemata/sql/plan/`,
   over a plain column schema; the decision runs in the frames execute stage
   ahead of the engine, which loses `parse` and its in-memory branch;
   `resolveQueryBindings` reads table references from the tree; frames drops
   its polyglot dependency. Deviation: one render stays, for the cache key
   and provenance. Gate: the planner, executor and in-memory suites,
   `validate` (120 states clean, 1 skipped).
9. **Native forms.** #1063, stacked on #1062: §4.11. `QueryNativeNode`
   keeps an expression's spelling where the reduce would discard it;
   function-form operators reduce to operator nodes; the corpus round trip
   asserts identity. Gate: the reducer, lowering and corpus suites,
   `validate` (118 states clean, 3 skipped).
10. **Single pass: delete `sealed`.** #1064, stacked on #1063: §2.1's
    nesting change. A nested instruction is a statement carrying its context, a
    compile level the compiler expands against its own spec inside its own
    `WITH`; filters ride on the context; route params scope the view once;
    the `structured` / `query` / `sealed` / `concat` variants are deleted.
    The `TODO(single-pass)` closes. Gate: the compiler, instruction and
    CTE-scoping suites, `validate` (120 states clean, 1 skipped).
11. **Remove polyglot.** #1065, stacked on #1064: §4.9. Deletion of the
    package, the plugins, the gates, the wasm build checks and the patch
    tests; five pending polyglot changesets replaced by one that claims the
    #1048 measurement (36 MB retained against 568 MB). Gate: `pnpm knip`
    identical to the base, `pnpm cli:dist` with no `.wasm` asset,
    `validate` (121 states clean, 1 skipped).
12. **Macro vocabulary.** The authored aggregate macros — `count`,
    `count_distinct`, `ratio`, `quantile`, `last` — join `QueryMacro`, one
    catalogue with the time macros, bare external variants (verified against
    511 pack select aliases with zero collisions). `expandMacro` is the only
    new code; the compiler already reads the nodes it produces.
    `query-vocabulary.md` §3.1 and §4.3 detail the vocabulary, and its §6
    sequences it with inline measures and query-shaped view tables.
13. **One pack migrated.** `opentelemetry` first: its README, frames and
    measures rewritten onto macros and nodes, gated by `validate`
    on the live data it describes. Then the `toUInt32(…)` cleanup (158
    occurrences, unblocked by #1045) across all packs. This is the last PR
    of the `query-vocabulary.md` sequence.

PRs 3, 5, 6 and 7 are the large ones. PRs 4, 8 and 10 are mostly deletion.

Follow-ups from the #1065 verification (`validate` on main and on the
stack, compared in `system.query_log`): #1067, stacked on #1065, checks each
view table's schema statement once per online run (`DESCRIBE` sends 1,437 →
216); #1068, stacked on #1067, keeps text-indexed predicates out of the
narrowed scan (§4.6; `otel_logs` data rows 21.1 M → 12.1 M on the claude_code
pack).

## 7. Rulings and what is still open

Ruled on 2026-09-02:

- **Snapshot churn in PR 3** — accepted. Every rendered-SQL snapshot moves
  once under the semantic gate.
- **Where the IR and compiler live** — a new `@noemata/sql` package that
  also takes over `@noemata/std`'s `sql/` directory (§4.10).
- **In-memory execution in a worker** — not now, but the plan and executor
  are shaped for it (§2.4).

Still open:

- **A trailing `FORMAT` clause.** Ruled (2026-09-02): rejected. `parse`
  throws `FormatClauseError`; nothing in the packs writes one.

## 8. Measurements this plan rests on

All taken on 2026-09-01/02 unless noted. Round trip through the port-forward
is 0.06 s and is included in every timing.

### 8.1 Assembly levels, `DESCRIBE`, min of seven

| assembly | `otel_logs` (24 cols) | `system.metric_log` (1,911 cols) |
| -------- | --------------------- | -------------------------------- |
| fused    | 0.06 s                | 0.18 s                           |
| inline   | 0.06 s                | 0.25 s                           |
| wrap     | 0.06 s                | 0.33 s                           |

`DESCRIBE (SELECT * FROM (SELECT * FROM system.metric_log))`: 0.26 s, against
0.18 s flat. The ~9 s recorded for the same query in early tests does not reproduce on 26.7.5.10. No shipped pack view reads a table
wider than about 32 columns.

### 8.2 Unreferenced `WITH` entries

Sixty unused scalar CTEs on a real query: 68 ms against 65 ms pruned to one.
A table CTE projecting forty unused computed scalars measures the same as one
projecting none. Pruning is not a performance pass.

### 8.3 What reads a raw query today, per compile

`classifyOpaque` parses (memoized); `rawTopLevelAliases` reads the same parse;
`namesInSQL` tokenizes (memoized); `fuseRawStatement` deep-copies the parse,
parses the scalar projection and the view `WHERE`, runs a probe parse of
`SELECT 1 WHERE 1 AND 1` once per process to learn the `AND` node's shape,
and regenerates. `generate` is never cached and is where `!=` becomes `<>`.

### 8.4 A user aggregate forfeits narrowing

Same view, `Errors` a measure scoped to `StatusCode = 'Error'`:

| `select`                                      | emitted                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| `['ServiceName', 'Errors']`                   | `… WHERE (StatusCode = 'Error') GROUP BY …`                                      |
| plus `{ Total: 'count()' }`                   | no `WHERE`                                                                       |
| plus `{ Label: "'count(' \|\| ServiceName" }` | no `WHERE`                                                                       |
| plus `{ Slow: 'countIf(Duration > 1000)' }`   | no `WHERE` today; `WHERE (StatusCode = 'Error') OR (Duration > 1000)` under §4.6 |

Today the trigger is "the user wrote an aggregate call", regardless of whether
it is filtered. Under §4.6 the trigger is "a reached aggregate has no filter".

### 8.5 Structured and raw already compile to the same SQL

The same query authored both ways against a view with
`with: { IsError: 'StatusCode = 2', Errors: 'countIf(IsError)' }` compiles to
the same `WITH` prelude, the same folded `WHERE`, and the same `GROUP BY`. The
two differences are `{table:Identifier}` bound versus substituted, and `!=`
against `<>` from polyglot's `generate`. That parity is maintained by five
paired functions: `classifyStructured` / `classifyOpaque`,
`structuredOutputAliases` / `rawTopLevelAliases`, `nodeReferences` /
`namesInSQL`, `dynamicColumnsPrefilterText` / `statementSelectsDynamicColumns`,
and the field merge / `fuseRawBody`.

### 8.6 Classification is placement

`SELECT *, sum(number) AS Total` inside a table CTE fails every query on the
table with `NOT_AN_AGGREGATE`, including one that never reads `Total`. A
row-level scalar can live as a scalar CTE (`WITH number*2 AS Doubled SELECT
Doubled …` works) but is then absent from `SELECT *`. Neither wrong answer is
safe, which is why a scalar's aggregate-ness must be known exactly, and why a
parser at the boundary is the right source for authored SQL scalars. Across
the 623 SQL scalars the packs ship: 46 aggregate, zero contain a subquery,
zero contain `OVER`, zero have an aggregate name inside a string literal.

### 8.7 `EXPLAIN QUERY TREE` as an oracle

The server tags every call with `function_type: aggregate | ordinary |
window`, its `result_type`, and resolved column sources. A flat probe
projection mixing an aggregate and a bare column is rejected with
`NOT_AN_AGGREGATE`; one scalar subquery per expression classifies a whole
view in one round trip but executes the subqueries. Kept as a future oracle
for a type system, not used by this plan.
