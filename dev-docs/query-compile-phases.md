# Query compile phases

The path from an authored query to SQL text and parameters, up to execution: the phases of a
compile, what each phase reads, and what is kept between compiles.
[`query-pipeline.md`](query-pipeline.md) defines the representations (`QueryNode`, the dialect, the
stages). [`query-node-compilation.md`](query-node-compilation.md) describes the node operations and
the prepared statements. [`db-engine-resources.md`](db-engine-resources.md) describes the
stored-column and rollup rules the phases run.

## 1. The pipeline

```
engine.plan(engine.compileStatement(instance, query, context, options))
└─ ViewCompiler.compileStatement
   ├─ inlineStatement                     a query over inline tables only: its parsed form
   ├─ compileInstance                     an instance statement: the compile and what it read
   └─ compileIn → compileQuery            every other compile, per level, recursive
      ├─ PlanCompilation.level            the shape and values of each level's context
      ├─ levelSpec(view, shape, dialect)  the level's view spec, with stored columns
      ├─ TemplateLevels / mapNestedLevels nested and subquery levels
      ├─ levelTable (RollupRouting)       the rollup read of a level's sole table
      └─ assembly
└─ compiledPlan                           print the compiled tree, bind the parameters
```

The parameterized view (`ParameterizedViewNode`) holds the lowered relations, the table specs and the level
scalars.
A `ViewInstanceNode` holds the `ViewInvocationNode` of one concrete route and what the engine's
compiler keeps for it: the route's values with the deployment and cluster names. The engine's
`ViewCompiler` compiles a statement against an instance with the page's filters, the discovered
resources of the instance's tables, and its clock.

## 2. What depends on what

| Input                                | Changes when                         | Read by                                                          |
| ------------------------------------ | ------------------------------------ | ---------------------------------------------------------------- |
| View (tables, scalars, parameters)   | A file it reads changes              | Everything                                                       |
| Installed resources                  | A publication or a background reread | Table specs, routing, scan narrowing, a prepared statement's key |
| Query                                | The author edits it                  | Everything after the parameterized view                          |
| Context filters, interval, time zone | The user changes a control or zooms  | The level shape and its parameters                               |
| Window start and end                 | Every refresh and pan                | Parameters, the route of a routed level                          |

The window reaches the compile only as parameters. The `timerange` macro binds the bounds as
placeholders, and the window scalars `_time_start`, `_time_end`, `_time_range` and `_time_grain`
are placeholders of the level spec (`LevelWindow`), named under the level's placeholder suffix. A
level without a time range reads its window scalars as literals of the unbounded constants, which
also serve every window.

## 3. Phases

### 3.1 Parse

Text leaves parse in place on first read under a dialect, as in `query-pipeline.md`. The reading
is kept on the leaf's `QuerySyntax`.

### 3.2 Analyze

The analysis functions (`referencedTables`, `levelReferences`, `freeNames`, `expressionFacts`)
walk the nodes on each call and keep nothing on them. Each compile computes the level mapping, the
sole `FROM` table, reachability and the narrowing of each level.

A `ViewExpressionScalarNode` keeps the expression facts, column paths and referenced names for its
dialect. Each table resolves self-references and classifies row and aggregate scalars under the
names it declares. Rollup matching and scan narrowing share the check for references to the table
outside `FROM` on `LevelTableRead`. A rewrite that changes the select requires a fresh check.

### 3.3 Route

`compileLevel` calls `CompileOptions.levelTable` once for each level whose bare `FROM` names one view
table, after the level's nested and subquery levels are compiled and before reachability.
`ViewCompiler` passes `RollupRouting.levelTable`. A level whose table has an installed rollup
computes its demand (`levelDemand`), matches it with each declaration, and chooses a route at the
compiler's clock. A routed level reads the spec of the rollup read, and reachability, narrowing and
assembly read that spec. The compile records the route (`CompileRoute`) and the bounds it binds.

The option returns a `LevelTableReplacement` with the spec and four collections keyed by
structural key. `inline` maps each aggregate call the level writes itself (`LevelDemand.inline`) to
an aggregate scalar of the spec. `rows` maps a row expression of the level to a row scalar of the
spec. `satisfied` holds the `WHERE` conjuncts that every row of the spec satisfies. `expressions`
(`ScalarExpressions`) maps a row expression to a row scalar of the spec wherever the level writes
it, inside the arguments of aggregate calls as well. Before reachability, one pass of
`withReplacedExpressions` over the level's own clauses replaces each mapped aggregate call in the
select items, `HAVING` and `ORDER BY`, each mapped row expression of `rows` outside aggregate calls
and each expression of `expressions` in the select items, `WHERE`, `GROUP BY`, `HAVING` and
`ORDER BY`, by an identifier of its name. The pass drops each satisfied conjunct from the `WHERE`,
and the `WHERE` when none is left. An expression of `expressions` is replaced only where its names
read the table, and in no clause when the level also writes it in an unaliased select item, a
`WITH` entry, a named window or unparsed text (see "Level expressions" in
`db-engine-resources.md` §4.4). The compile reads `LevelTableReplacement.read` for the scalars of
`expressions` that the pass wrote. The names are promoted and rendered like any scalar of the
spec. An aggregate call's arguments keep the expressions of `rows`. Nested levels and subqueries
keep their expressions. Aliases stay, so a select item without an alias that reads an expression of
`rows` changes its output column name. The pass rebuilds
only the nodes on the path to a change, and returns the level unchanged when the four collections
are empty. A demand call missing from a non-empty `inline` throws `UnmappedInlineAggregateError`.
`LevelTableRead.demandWith` reads the demand of the level as the pass rewrites it: a mapped row
expression reads as its row name, a satisfied conjunct is not read, and `LevelDemand.unaliased`
names an unaliased select item that reads a replaced expression. The demand does not read
`expressions`. A binding reads as the names its
body references, so neither the demand nor the pass replaces an expression inside a binding body.
`RollupRouting.levelTable` maps each call of a routed level to the scalar `__nm_inline_<n>` that
the rollup read defines with the call's read over the stored states. For a level whose names fail
a declaration, the match of the routed declaration maps a `WHERE` conjunct or `GROUP BY` element to
the dimension that stores its definition (`rows`) and marks a conjunct that every stored row holds
(`satisfied`), comparing by definition key (§4.5 of `db-engine-resources.md`); a level that
matches by its names passes empty `rows` and `satisfied`. A level that the routing leaves on a
table with joined stored columns gets the table's declared spec with `expressions`
(`StoredColumnJoin.levelExpressions`).

### 3.4 Prepare

The compile of an instance statement (`InstanceStatement`) is prepared on the statement with what
it read (`CompileReads`) and its plan in the kept region of the compile's interning table
(`PreparedStatement`); a later occurrence that reads the same executes that plan without a
compile (`InstanceStatement.plan`). The statement keeps one prepared statement per route, and an
occurrence executes the entry whose routes it chooses again (`CompileRoute.holds`). The compile of
a statement that a run passes as a query node is not prepared. A compile that resolved a relation level's context, read filters, read a nested
level with values of its own, or bound a level value other than the root level's values that its
tree reads is not prepared. A window move that makes the same choices binds other parameters into
the same SQL text.

### 3.5 Render

`compiledPlan` prints the compiled tree through the driver and binds the parameters.

## 4. Invariants

- **Scopes.** A walk stops at a nested compile level. Reachability, referenced names and narrowing
  each read one level.
- **Time.** A prepared statement holds no window value. The bounds of a route's whole buckets are
  parameters (`_rollup_covered_start`, `_rollup_covered_end`) that each occurrence binds.
- **Invalidation.** Each compile reads the latest resources node of each table it reads, and a
  prepared statement records that node in its key, so a reread reaches the next plan.

## 5. Open questions

- **Refusal reporting.** Skipped-rollup reasons are formatted on read (`RollupMatchRefusal`,
  `CompileResources.uses`), and only tests read them. A reader in the inspector or in statement
  telemetry either pays the formatting on every query, or records the code alone.
