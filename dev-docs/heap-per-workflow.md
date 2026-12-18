# Heap per workflow

Status: **built, 2026-11-29, with one open regression.** Section 8 holds the measured results,
the differences from this plan, and the open items. The plan follows [`node-hosts.md`](node-hosts.md), which
gives every node an owner, and it uses the terms of [`query-vocabulary.md`](query-vocabulary.md).

## 1. Goal

The goal is for one workflow runner to run 10,000 workflows per minute in less than 1 GB of
memory. Runner memory has a fixed component and a component per workflow. This plan reduces the
live heap per workflow on the main thread and in each SQL worker.

Measured at `f33cf3cf54` with the threshold fleet benchmark on Linux, one SQL worker, planning
off, slopes between 200 and 1,000 workflows:

- RSS is about 510 MiB plus 140 KB per workflow, which is about 1.85 GB at 10,000 workflows.
- Live state is 75 KB per workflow. RSS per workflow is 1.85 times live state.
- Each isolate keeps 116 to 124 MiB of new space resident when no limit is set.

With a new-space limit in both isolates, the fixed part is about 300 to 330 MiB. The per-workflow
part may then be about 70 KB of RSS, or about 37 KB of live state at today's ratio.
The plan targets **at most 35 KB of live state per workflow**, main thread and one SQL worker
together.

This plan does not cover the fixed heap per isolate (the new-space limit of #3193 and a limit for
the main thread), the fixed live heap of a production bundle, planning (which adds state per
workflow when it returns), or detector kinds other than threshold. Section 6 schedules the other
detector kinds as the last step.

## 2. Where the state per workflow is today

Values are KB (1,000 bytes) per added workflow. “Removable” contains estimates from the
2026-11-29 audit of heap snapshots at 200 and 1,000 workflows. No value in that column has been
measured after a change.

| Holder                                              |  Now | Removable | Cause                                                                                                                                                                     |
| --------------------------------------------------- | ---: | --------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prepared statements, main thread (6.0 per workflow) | 20.1 |  about 17 | Each prepared statement keeps the compile result of its first occurrence, its own compile reads, and three container objects, although 1,891 kept statements serve 5,999. |
| Fragment programs, SQL worker                       | 20.2 |  about 18 | 6,418 programs hold at least 89 distinct bodies. A statement template composes inline into every kept statement, and the worker files programs by position.               |
| Workflow instance, main thread                      | 13.7 |   about 7 | Values that are equal for every instance are built per instance: aggregate scalar names, default emits, fallback emit statements, statement facts.                        |
| Query and definition nodes, main thread             |   15 |   about 5 | Invocations are never interned. Some definition nodes are built with `new`. Every node carries fields that few nodes write.                                               |
| Kept AST bytes, main thread                         |  4.9 |    2 to 3 | The inline statement bodies are copied into each kept statement.                                                                                                          |

Three observations shape the design:

- **Prepared statements do not walk query nodes per occurrence.** The walks run once per compile.
  Derived node values can reduce compile and page-query CPU, but do not reduce heap per workflow.
- **The shape of a transition statement follows from six configuration features**: the
  configured levels, the gate kinds, `limit`, `no_data: hold`, the placement of the condition
  columns, and the group keys. At 1,000 workflows these give 487 combinations, which equals the
  number of kept transition statements.
- **Two causes account for duplicated worker state.** Statements with different shapes repeat
  equal expression bodies, and the number of shapes grows with the number of workflows. Either
  cause alone would leave worker state growing per workflow.

## 3. Rules

- **R1. The shape of a statement depends on authored SQL structure only.** The measure, the
  filters, the group-by columns and the source are authored structure. Levels, comparator kinds,
  bounds, gates and `no_data` are configuration, and a statement reads them as slot values. Two
  workflows that differ only in configuration share every kept statement.
- **R2. A workflow statement keeps one prepared object per route.** A statement whose levels read
  no rollup holds one, and a statement holds one more for each other route that its compiles
  chose for the levels rollups answer (`InstanceStatement`). The object holds the kept statement,
  the view instance, the workflow's value vector, and the mark and release state. A value that
  follows from the statement belongs to the kept statement.
- **R3. A compile result lives for the call that plans it.** No plan keeps the compiled tree,
  the compile's root context or its parameters after the statement is kept.
- **R4. A template body is written once.** The kept AST holds one fragment per template body,
  and a statement references the fragment with a composition. The worker files one program per
  fragment.
- **R5. A node is created at the widest level at which its content is constant**: process,
  store, view, workflow instance, or run.
- **R6. An object that nothing reads after construction is not kept.**

The rules add no cache, map, or side table. Each value below belongs to its owning object or is a
module constant.

## 4. Design

### 4.1 The prepared statement is the plan

Today a workflow statement keeps a `PreparedStatement`, a `CompiledQueryPlan`, a
`PlannedStatement`, a `KeptComposition`, a `CompileReads` and the `CompiledStatement` of the
first compile. `PreparedStatement` becomes the only object and implements `QueryPlan`:

| Field                  | Content                                                                    |
| ---------------------- | -------------------------------------------------------------------------- |
| `kept`                 | The `KeptStatement`, shared by every statement of its shape.               |
| `instance`             | The view instance that the statement compiled against.                     |
| `values`               | The workflow's constants by position; occurrence positions are empty.      |
| mark and release state | As today.                                                                  |
| ClickHouse text        | For a database statement only; section 4.3 moves it to the kept statement. |

`CompiledStatement` remains the compiler's return value, with `node`, `parameters`, `interning`,
and the reads. `engine.plan` reads and drops the result. A plan with a closed or lifetime target
keeps the compile result for its run; that result adds no state per workflow.

Three behaviours change:

- A plan that outlives the release of its kept statement no longer composes again from the
  compiled tree. The next occurrence prepares the statement again, as it does today when
  `PreparedStatement.live` is false.
- `semantic` reads the query from the `InstanceStatement` that calls it.
- A prepared plan exposes the workflow's constants. It no longer exposes the values of the first
  occurrence at the occurrence positions.

### 4.2 Values of a kept statement

`KeptStatement` belongs to the `sql` package, and compile reads belong to the `frames` package.
The recommendation is to use one object in each package:

- **`KeptStatement` holds what follows from the statement**, computed once: the holes, the read
  tables, the result ordering, the lookup positions, the statement key as one flat string, and
  the text of an in-memory statement when a reader asks for it.
- **`KeptStatement` holds one value of its keeper**, typed by a type parameter. `frames` sets it
  to a `PreparedShape` when it keeps the statement: the plan ID, the level list and the
  discoveries of the compile, the names of the statement's own parameters, and the occurrence
  holes. `sql` never reads the value.

If a compile's reads differ from the `PreparedShape` of the kept statement it uses, its
`PreparedStatement` keeps those reads. The audit found no such compile in the fleet. This rule
keeps the design correct if one occurs.

The alternative is that `frames` owns the kept statements. It moves the statement store out of
the interning table, which the SQL workers read through `sql` structures, and it gains nothing
over the typed value.

Values that vary per workflow move out of `CompileReads`:

- A `LevelShape` of an unfiltered level comes from a finite domain: the window mode, `bounded`
  and the bucket unit. Each combination is one module constant. The 10,998 shapes at 1,000
  workflows have one content.
- `rootValues` is read at the compile and at preparation only, and it follows from the root
  level shape. It becomes a value of the shape.
- `LevelShape.key` is built when a compile compares two shapes.
- The view instance is the `instance` field of the prepared statement. The driver and
  discovered state are values of the compiler.

### 4.3 Statement shapes

The threshold statements change so that R1 holds. Generated SQL changes, and the fleet and soak
recordings are recorded again.

| Difference today                                 | Model                                                                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Configured levels (1 to 3)                       | Every evaluation writes the enter and leave flags of all three levels. A level that is not configured has the constants `0` and `1` and no bounds.                                                                       |
| Comparator kind and form per level               | One flag form whose kind is a slot value. The ClickHouse evaluation is the only statement that holds it.                                                                                                                 |
| Condition attribute columns                      | Five columns in every transition: the predicate text and one per comparator kind. A level without that condition yields NULL, and the emitter skips NULL attributes.                                                     |
| Gate kinds (`for` as a count or a duration)      | The transition computes both progress values today. The gate predicate reads the kind as a slot value.                                                                                                                   |
| `no_data: hold`                                  | A boolean slot value.                                                                                                                                                                                                    |
| `limit`                                          | Two shapes: with and without the window ranks. An unlimited detection computes no ranks.                                                                                                                                 |
| Number and names of group keys                   | One key column carries the identity. The evaluation statement selects it, and the join, the partition and the instance hash read it. The group values stay named columns, and the admission ranking breaks ties by them. |
| Emit source column list, identifier renames      | The emit source is `SELECT *` with the detection items. The child plan reads identifier values by column name.                                                                                                           |
| Emit alias names with attribute names            | An alias is `__e<n>`. The child plan maps aliases to attributes.                                                                                                                                                         |
| Literal positions printed in the ClickHouse text | The text holds placeholders and belongs to the kept statement. The driver substitutes the values when it sends a request.                                                                                                |

Expected kept statements at 1,000 fleet workflows, from the audit's count over the fleet
definitions: transition 487 to about 10 (two `limit` forms for each of the fleet's five
groupings), record emit 381 to between 12 and 47, ClickHouse 961 to about 505. The remaining
ClickHouse shapes differ in the measure, the filters and the grouping, which are authored.

Group values stay named columns because the column names are authored structure (R1). The
number of shapes then grows with the number of distinct groupings in a deployment, and it does
not grow with the number of workflows. One `Map(String, String)` column would give one shape for
every grouping, and it would turn every group value into a string in the alert state and in the
emitted attributes. The plan does not take that step; section 5 lists it as a decision.

What the in-memory engine lacks is added where a model needs it, with ClickHouse semantics. The
models above need a join over the key column and the fixed three-branch `CASE` forms, which the
engine has. Step S3 verifies the join. `packages/sql` holds no dialect code; the worker's
executor follows chDB.

A workflow whose alert state was written before the change starts without state. No migration
script converts the old state. Step S3 states how a run recognizes and discards old state, and it
raises `oldest_served_schema_version`, because an older build misreads the new state.

### 4.4 Template bodies are written once

The composer keeps one fragment with holes for a template body when every slot is in an
expression position, and each use writes a composition with one argument per hole. A statement
template has slots in other positions: a level context, a select item, a list, a relation, an
alias. The composer writes such a body into every statement, and `compose` flattens a
sub-template into its parent first.

The composer gains holes for the other positions, so a statement template keeps one body
fragment:

- **Select item, list and relation holes.** A hole stands for one select item, for the elements
  of a list, or for a relation. The printer and the in-memory statement reader read the
  composition's argument at the hole.
- **Alias holes.** An identifier slot is a hole whose argument is a name.
- **The level context.** A body with a level context composes inline today because the level's
  scope names the placeholders below it for one statement. The level becomes an argument of the
  composition, and the placeholders below it take their names from the composition's position.
- **Nested templates.** `compose` writes a composition over the sub-template's fragment where it
  flattens today.

The worker's `FragmentPrograms` keeps its key, the chunk and the position of the record. The
positions become shared because the records are written once, so the worker holds one program
per body. A kept statement then holds its skeleton, its compositions and its arguments.

Step S4 starts with the level context, because it is the least understood part: the step first
states how a kept body reads a level whose values belong to one statement.

### 4.5 Worker programs

Two changes are independent of sections 4.3 and 4.4:

- `compileInMemoryScalarInstruction` creates closures that capture `compile`, which keeps the
  maps and key strings of `compileFragmentCode` alive for every compiled closure (5.6 KB per
  workflow). The instruction compiler compiles the operands before it creates the closures.
- A typed entry body is read to fill a role. The entry drops it when its roles are filled.

With more than one SQL worker, each worker holds its own programs. After sections 4.3 and 4.4
the programs are a fixed set per worker.

An engine keeps the plannings of a kept statement (`KeptStatementPlans`) in `FragmentPrograms`,
under the statement's root fragment. A later execution reuses a planning when its settings
object and parameter-read outcomes match. Disposing the region drops its plannings. When the
region frees a chunk, the engine drops that chunk's plannings at the free, and a SQL worker at
the `freeChunks` control that names the chunk. A statement whose root lies in a run's region
keeps no planning.

- A planning is keyed by the settings object and the reads of parameter values that affected it
  (`ParameterReads`). When an execution produces the same read outcomes, those reads provide
  its execution parameters.
- Integer text plans as an untyped hole. The typer derives the hole's type from the execution's
  value, so workflows with different integer types can share a planning. Number text with a
  fraction or an exponent, such as `250.0`, `0.5` or `1e3`, plans as a `Float64` hole. The
  driver writes a number of a `Float64` placeholder as such text, so the comparator bounds, gate
  thresholds and limit of an alert transition plan as `Float64` holes for every configuration.
- A cache key holds no workflow parameter values.
- A kept planning caches a specialized plan (`KeptPlanning`) for each input schema combination
  supplied by its executions. A specialized plan contains the typed, pruned and bound plan with
  its program. The cache compares what typing and pruning read from each input schema
  (`InMemorySchemaReads`). A plan that names columns reads their presence, type, orderability,
  and opaque type ID, so inputs that differ in another column or in column order share an entry.
  A join lists the columns of an input that the statement names, so it compares the same
  properties of those columns. A statement with a `*` over an input has one entry for each
  distinct schema of that input. An execution reuses the plan when its input schemas match and
  its parameter values give the value holes the same types; otherwise it types the plan and
  replaces that cache entry.
  The cache belongs to the kept statement. In a fleet of 1,000 threshold workflows, the SQL
  workers hold 303 entries and about 90 KB of heap per entry; a fleet of 200 holds 221 entries.
  A statement that is not kept is typed, pruned and bound for each execution.
- The engine accounting counts kept plannings, cached plans and their uses
  (`EngineCounts.keptPlans`).

### 4.6 Nodes and instance state

| Value                                                            | Built today   | Level after the change                                                                |
| ---------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------- |
| Aggregate scalar names (`viewAggregateScalars`)                  | Per instance  | A value of the view relation node. The retirement context reads it there.             |
| Default emits, flag column names, the gauge `where` text         | Per workflow  | Module constants.                                                                     |
| Fallback emit statements beside a combined projection            | Per instance  | Built by the instance at the first failure of the combined projection, then kept.     |
| Retirement context                                               | Per instance  | Built when a run stages state.                                                        |
| Statement tables, column sources, free placeholders              | Per statement | Values of the statement's query node, which is shared once invocations are interned.  |
| Invocations with equal template and arguments                    | Per workflow  | Interned by the cached builders of the store's table. A run binds uncached, as today. |
| `DetectionGroupByNode`, `AlertGroupsNode`, `DetectionSourceNode` | Per workflow  | Built by the definition's cached builders.                                            |
| Evaluation `StructuredNodeQueryNode`                             | Per instance  | One module constant per evaluation tag.                                               |

An interned invocation needs a key, and a template has none. A template gets an identity that
its invocations write into their key, because two templates with equal bodies and different
slot owners are different templates.

The node classes change last, because the saving is about 2 KB per workflow:

- The base class declares its private methods as static methods or module functions, so an
  instance carries no brand field.
- `kind` is a property of the prototype.
- The exact key, the structural key, the refusal and the kept AST move to one record that a node
  allocates when it first writes one of them.
- `QueryInvocationNode` drops `#prepared`, which equals `body`, and its second structural key.
- An invocation and an object node get base classes without the walk methods that throw today.

### 4.7 Derived values for compiles

This part reduces CPU of the first occurrence (3.3 ms per workflow) and of page queries. It does
not reduce heap per workflow.

- A template's prepared body holds its read tables, its level references, its free placeholders
  and whether it reads a compiled value.
- A closed compiled body holds its free placeholders, its result ordering and its read tables.
  A closed level and a closed select hold the same values, so a parent reads its children's
  values and walks nothing.

These values are computed at the first read and live on shared, closed nodes, so they add
memory per shape.

## 5. Decisions

Decisions (2026-11-29):

- **D1. Template bodies are shared by the composer** (section 4.4), for every statement
  template. The detection templates get no local variant of the fix.
- **D2. Levels are a fixed structure of three** (section 4.3).
- **D3. Workflow state may change without a migration.** A workflow starts without state after
  the change.
- **D4. A gap in the in-memory engine is no constraint on a model.** The engine gains what a
  model needs, with ClickHouse semantics. `packages/sql` holds no dialect code, and the worker's
  executor may follow chDB.
- **D5. The kept statement holds its own values and one typed value of its keeper**
  (section 4.2). The recommendation was accepted in advance.

Recommended, and open until confirmed:

- **D6. Group values stay named columns, and one key column carries the identity.** The
  alternative is one `Map(String, String)` column: one shape for every grouping, string-typed
  group attributes, and `mapKeys`, `mapValues` and map sort keys in the engine.
- **D7. A plan does not compose again after its kept statement is released.**
- **D8. The ClickHouse text holds placeholders for literal positions.** The driver substitutes
  the values into the text of each request. Server query parameters keep constant folding and
  index pruning on the live deployment, and they fail in positions that need an integer, such as
  `arraySlice(a, {n:Float64})`, so the values do not travel as server parameters.
- **D9. `limit` gives two shapes.** A `limit` slot with a large default would give one shape and
  compute window ranks for every workflow.
- **D10. A step value no longer serializes the provenance of an in-memory query.** Today the
  encoding prints and binds the SQL text into persisted step state on every occurrence. This is
  inferred from the code path and needs a check in step S1.
- **D11. A prior level that is no longer configured keeps its rank.** A change of the levels
  changes the workflow version, which retires open alerts, so the case should not occur.

## 6. Steps

Each step is one PR or a short stack, and each reports the figures of section 7.

| Step | Content                                                                                                                                                                                                                                                                                             |                                                       Expected KB per workflow |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------------------------: |
| S0   | Measurements: a fleet recording of 5,000 workflows with a configurable number of groupings; the fleet reports kept statements by family and worker programs and codes.                                                                                                                              |                                                                              0 |
| S1   | State that nothing reads (R6): the first root context, `rootValues`, `LevelShape.key`, empty `positions` and occurrence holes as shared constants, the compiler maps kept by worker closures, typed entry bodies, aggregate scalar names, default emits, flag column names, the retirement context. |                                                                       about 16 |
| S2   | The prepared statement is the plan (4.1) and the values of a kept statement (4.2).                                                                                                                                                                                                                  |                                                                       about 10 |
| S3   | Threshold statement shapes (4.3), with new fleet and soak recordings.                                                                                                                                                                                                                               | about 2 on the main thread; the worker's slope falls with the number of shapes |
| S4   | Template bodies written once (4.4).                                                                                                                                                                                                                                                                 |                                the rest of the worker's 20; 2 to 3 of kept AST |
| S5   | Interned invocations, statement facts on the query node, definition nodes from cached builders, fallback emit statements (4.6).                                                                                                                                                                     |                                                                        about 6 |
| S6   | Node classes (4.6).                                                                                                                                                                                                                                                                                 |                                                                        about 2 |
| S7   | Derived values for compiles (4.7).                                                                                                                                                                                                                                                                  |                                                        0; first-occurrence CPU |
| S8   | Changes, appears and burn-rate detectors: an audit against R1 to R6, then the same steps.                                                                                                                                                                                                           |                                                                  not estimated |

S1 needs no decision. S3 and S4 both reduce the worker's state, and the order above measures
the effect of the shapes first. S4 does not depend on S3.

The estimates overlap: S3 and S4 remove the same worker programs, and S2 and S5 both remove
invocations that a compile builds. The sum of the column is therefore more than the plan
removes.

## 7. Acceptance

- Live state per workflow is at most 35 KB, main thread and one SQL worker together, as the
  slope between 200 and 1,000 workflows and between 1,000 and 5,000 workflows.
- After S3 and S4, a workflow that differs from another only in configuration adds no kept
  statement, no worker program and no worker code.
- Each step reports live heap per workflow for both threads, kept statements by family, worker
  programs and codes, RSS per workflow on Linux, steady CPU per run, and first-occurrence CPU per
  workflow. Steady CPU per run is no higher than before the step. A step that raises
  first-occurrence CPU states the amount.
- Each step states what it did not verify. A figure from a heap snapshot estimate is replaced by
  a measurement when the step that removes the state lands.
- No step adds a cache, a map or a side table. A step that needs one stops and states the key,
  the bound and the owner for a decision.

## 8. Results

Measured on 2026-11-29 with the threshold fleet (five groupings, one SQL worker, planning off).
The baseline is the code before step S1 with the measurements of step S0.

### Memory

Slopes per added workflow on macOS:

| Range         | Revision | Main heap KB | Buffers KB | Worker heap KB | RSS KB | Kept statements | Worker programs |
| ------------- | -------- | -----------: | ---------: | -------------: | -----: | --------------: | --------------: |
| 200 → 1,000   | baseline |         47.8 |        7.0 |           19.1 |  206.2 |            1.37 |            4.81 |
| 200 → 1,000   | built    |         23.1 |        2.9 |           -0.2 |  116.7 |            0.58 |            0.07 |
| 1,000 → 5,000 | baseline |         49.3 |        2.1 |            8.0 |   82.6 |            0.95 |            2.08 |
| 1,000 → 5,000 | built    |         27.1 |        1.0 |            0.2 |   59.0 |            0.49 |            0.00 |

Live state per added workflow is 25.8 to 28.3 KB, against 59.4 to 73.9 KB at the baseline. In a
Linux container the runner holds 5,000 workflows in 828 MiB of RSS (1,104 MiB at the baseline)
and 10,000 workflows in 980 MiB. The SQL worker holds 848 programs and 322 codes at every count
from 1,000 workflows.

The main thread's remaining 29.5 KB of reachable heap per workflow, between 200 and 1,000
workflows:

| Owner                                                               | KB per workflow |
| ------------------------------------------------------------------- | --------------: |
| Interned query nodes, of which about 10 KB are held by one instance |            12.8 |
| Detection steps and instances                                       |             6.4 |
| Definition nodes, documents and workflow nodes                      |             4.2 |
| Prepared statements (20.1 before)                                   |             1.1 |
| Instance statements and alert machines                              |             1.2 |
| Other heap                                                          |             3.5 |

The interned nodes that one instance holds are the evaluation statement tree of the workflow
and the invocations whose arguments hold configuration values.

### CPU

The soak benchmark measures SQL worker CPU serially per detector kind. Steps S3 and S4 raised
CPU use. Kept plannings in section 4.5 reduce it to the baseline or below:

| Detector kind                     | SQL worker CPU per run, baseline | after S3 and S4 | with kept plannings |
| --------------------------------- | -------------------------------: | --------------: | ------------------: |
| Burn rate                         |                          2.76 ms |         3.34 ms |             2.46 ms |
| Threshold (service and operation) |                          2.96 ms |         3.48 ms |             2.86 ms |
| Throughput spike                  |                          4.30 ms |         4.75 ms |             4.24 ms |
| Error-rate change                 |                          5.22 ms |         5.51 ms |             5.22 ms |

The last column was measured in a later session than the first two; the middle column measured
again in that session was within 3% of the values shown.

The statement shapes in step S3 added 10 to 20% for every alert kind. Each transition evaluates
three levels and five condition columns. The join also computed the instance key for every
evaluation row in a subquery. The first part of step S4 added 9% for threshold detections. The
engine planned each statement on every execution, so each execution paid for the larger
statement. With kept plannings, an execution types, binds, and prepares the plan without
planning the statement again.

After section 4.3 moved the instance key into the evaluation statement, SQL worker CPU per run
for the four kinds measured 2.34 ms, 2.80 ms, 4.31 ms, and 5.13 ms. At 1,000 workflows, fleet
process CPU per workflow fell from 5.49 ms to 5.14 ms. At 5,000 workflows, SQL worker heap was
26.7 MiB, 3 MiB above the measurement without kept plannings. Heap grew by 0.2 KB per added
workflow.

### Differences from the plan

- D8: the values of literal positions are substituted per request (section 5).
- A transition writes five condition columns, and the admission ranking breaks ties by the
  group values (section 4.3).
- `kind` stays a field of each node. A value on the prototype was about 20% slower in a read
  over 40 classes. The narrower base classes of section 4.6 save no bytes after the other
  changes to the node classes and were not built.
- The values of section 4.7 on prepared and closed bodies were not built. They need references
  that read slots. The tables and free placeholders of a statement are cached on its
  invocation, and a template caches whether its level positions hold.

### Open items

- Each execution of a kept statement types, binds and prepares its plan (section 4.5). Keeping
  those lowered the SQL worker CPU of a threshold run by a further 24%, at about 260 KB of
  worker heap for each combination of a statement, its input schemas and its value types.
- Emit child plans are built per workflow, about 1.8 KB each, and are equal for equal structure.
- The interned nodes that hold configuration values are built per configuration.
- The worker lowers an `array` call over a list hole on every planning.
- A module template that two stores compose in one process is kept by the first store's table
  and written per statement for the other.
- The fixed part of the runner's RSS is about 535 MiB at 200 workflows.
