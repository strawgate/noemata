import { NodeRead } from '../node_read.ts';
import { NULL } from '../query_literals.ts';
import type { QueryDialect } from '../query_dialect.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryInNode,
  QueryNode,
  QueryQueryExpressionNode,
  QuerySelectNode,
} from '../query_node.ts';
import { levelContextIn, q } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { levelNames, pathNames } from './references.ts';
import { expressionFacts, type ExpressionFacts } from './expression_facts.ts';
import type { PartitionMembers } from './partition_members.ts';
import type { DefinitionExpander } from './expand_definitions.ts';
import { constantOverPartitions, tableExpander, withSelectAliases } from './partition_members.ts';
import type { NameReferences } from './user_query.ts';
import { nameReferences, nameReferencesByLevels, selectAliases } from './user_query.ts';
import type { ViewScalarSpec, ViewSpec, ViewTableSpec } from './view_spec.ts';

/** `left AND right`, built with `build`; either side may be absent. */
export function and(
  build: QueryBuilder,
  left: QueryExpressionNode | undefined,
  right: QueryExpressionNode | undefined,
): QueryExpressionNode | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  return build.binary(left, { and: {} }, right);
}

/**
 * Combines predicates into an OR expression and removes redundant disjuncts.
 * A predicate read in a template environment joins the union inside
 * invocations of the entered templates (see `NodeRead.wrapped`).
 */
export function disjunction(
  predicates: Iterable<QueryExpressionNode | NodeRead<QueryExpressionNode>>,
): QueryExpressionNode | undefined {
  let kept: Disjunct[] = [];
  for (const predicate of predicates) {
    for (const node of flatten(NodeRead.from(predicate), 'or')) {
      const candidate = disjunct(node);
      if (kept.some((other) => covers(other, candidate, kept))) {
        continue;
      }
      kept = kept.filter(
        (other) => !covers(candidate, other, [...kept.filter((rest) => rest !== other), candidate]),
      );
      kept.push(candidate);
    }
  }
  let union: QueryExpressionNode | undefined;
  for (const { node } of kept) {
    const written = node.wrapped();
    union = union === undefined ? written : q.uncached.binary(union, { or: {} }, written);
  }
  return union;
}

interface Disjunct {
  node: NodeRead<QueryExpressionNode>;
  key: string;
  conjuncts: NodeRead<QueryExpressionNode>[];
  conjunctKeys: ReadonlySet<string>;
}

function disjunct(node: NodeRead<QueryExpressionNode>): Disjunct {
  const conjuncts = flatten(node, 'and');
  return {
    node,
    key: node.structuralKey,
    conjuncts,
    conjunctKeys: new Set(conjuncts.map((conjunct) => conjunct.structuralKey)),
  };
}

/**
 * Whether `by`, together with the rest of `union`, makes `target` redundant:
 * `by`'s conjuncts are among `target`'s, or a conjunct of `target` is `by` or
 * an `OR` every branch of which the union already holds.
 */
function covers(by: Disjunct, target: Disjunct, union: readonly Disjunct[]): boolean {
  if (isSubset(by.conjunctKeys, target.conjunctKeys)) {
    return true;
  }
  const held = new Set(union.map((member) => member.key));
  return target.conjuncts.some((conjunct) => implied(conjunct, held));
}

function implied(node: NodeRead<QueryExpressionNode>, held: ReadonlySet<string>): boolean {
  if (held.has(node.structuralKey)) {
    return true;
  }
  const seen = node.view() as NodeRead<QueryExpressionNode>;
  return seen.is('binary') && 'or' in seen.node.body.operator
    ? flatten(seen, 'or').every((branch) => implied(branch, held))
    : false;
}

/**
 * The operands of the `AND` or `OR` chain `wrapped` reads as, through native
 * spellings; `[wrapped]` when it is no such chain.
 */
function flatten(
  wrapped: NodeRead<QueryExpressionNode>,
  operator: 'and' | 'or',
): NodeRead<QueryExpressionNode>[] {
  const node = wrapped.view() as NodeRead<QueryExpressionNode>;
  if (node.is('binary') && operator in node.node.body.operator) {
    return [...flatten(node.field('left'), operator), ...flatten(node.field('right'), operator)];
  }
  return [wrapped];
}

/** The operands of the `AND` chain `predicate` reads as, through native spellings. */
export function conjunctsOf(
  predicate: NodeRead<QueryExpressionNode>,
): NodeRead<QueryExpressionNode>[] {
  return flatten(predicate, 'and');
}

function isSubset(inner: ReadonlySet<string>, outer: ReadonlySet<string>): boolean {
  for (const key of inner) {
    if (!outer.has(key)) {
      return false;
    }
  }
  return true;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

/** A conjunct of a filter and the names it references (see `levelNames`). */
export interface Conjunct {
  read: NodeRead<QueryExpressionNode>;
  names: ReadonlySet<string> | undefined;
}

/** A conjunct of an aggregate scope, with the {@link ColumnPaths} a folding level's narrowing reads. */
export interface ScopeConjunct extends Conjunct {
  paths: ColumnPaths;
}

/** A filter as the disjuncts of its `OR` chain, each as the conjuncts of its `AND` chain. */
export type SplitFilter<C extends Conjunct = Conjunct> = readonly (readonly C[])[];

/** `filter` split into disjuncts of conjuncts, each conjunct with its names. */
export function splitFilter(
  filter: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  parser: QueryParser,
): SplitFilter {
  return flatten(NodeRead.from(filter), 'or').map((disjunct) =>
    flatten(disjunct, 'and').map((read) => ({ read, names: namesOf(read, parser) })),
  );
}

/** {@link splitFilter} of an aggregate scope, each conjunct with its column paths too. */
export function splitScope(
  scope: QueryExpressionNode,
  parser: QueryParser,
): SplitFilter<ScopeConjunct> {
  return splitFilter(scope, parser).map((disjunct) =>
    disjunct.map((conjunct) => ({ ...conjunct, paths: columnPaths(conjunct.read, parser) })),
  );
}

/**
 * Returns the scan predicate for the reached aggregate scopes and `own` filters.
 * Returns `undefined` when those predicates cannot safely narrow the scan.
 * `unnarrowable` holds the physical columns excluded from scan predicates, or
 * is `undefined` when the database has no facts for the table.
 */
export function reachedScopeUnion(
  table: ViewTableSpec,
  unnarrowable: ReadonlySet<string> | undefined,
  spec: ViewSpec,
  keep: ReadonlySet<string>,
  own: readonly SplitFilter[],
  folds: boolean,
  dialect: QueryDialect,
): QueryExpressionNode | undefined {
  for (const name of spec.aggregating) {
    if (keep.has(name)) {
      return undefined;
    }
  }
  return tableScopeUnion(table, unnarrowable, keep, own, folds, dialect, spec.build);
}

/**
 * Returns the combined scan predicate for the named aggregates and `own`
 * filters. `build` builds the expansion of a macro; see `ViewSpec.build`.
 */
export function tableScopeUnion(
  table: ViewTableSpec,
  unnarrowable: ReadonlySet<string> | undefined,
  keep: ReadonlySet<string>,
  own: readonly SplitFilter[],
  folds: boolean,
  dialect: QueryDialect,
  build: QueryBuilder,
): QueryExpressionNode | undefined {
  if (folds && own.length > 0) {
    return undefined;
  }
  const excluded = unnarrowable ?? NO_COLUMNS;
  const scopes: SplitFilter<ScopeConjunct>[] = [];
  for (const [name, aggregate] of table.aggregates) {
    if (!keep.has(name)) {
      continue;
    }
    if (aggregate.scope === undefined || (folds && !aggregate.measured)) {
      return undefined;
    }
    scopes.push(aggregate.scope.disjuncts);
  }
  const windows = reachedPartitions(table, keep);
  const expander = tableExpander(table, dialect, build);
  const pushable: QueryExpressionNode[] = [];
  for (const filter of own) {
    const disjuncts = narrowable(filter, excluded, windows, table, KEEPS, dialect, expander);
    if (disjuncts === undefined) {
      return undefined;
    }
    pushable.push(...disjuncts);
  }
  // A level with own filters does not fold, so only a scope's conjuncts must skip parts.
  const keepsScope = folds ? (conjunct: ScopeConjunct) => skipsParts(conjunct, table) : KEEPS;
  for (const scope of scopes) {
    const disjuncts = narrowable(scope, excluded, windows, table, keepsScope, dialect, expander);
    if (disjuncts === undefined) {
      return undefined;
    }
    pushable.push(...disjuncts);
  }
  return disjunction(pushable);
}

/** Keeps every conjunct. */
const KEEPS = (): boolean => true;

/**
 * Returns filter disjuncts with conjuncts that cannot narrow the scan removed:
 * a conjunct over an unnarrowable column, one `keeps` refuses (a conjunct a
 * folding query cannot skip parts with), and one that is not constant over
 * every partition in `windows`. `expander` expands over `table`'s scalars.
 */
function narrowable<C extends Conjunct>(
  filter: SplitFilter<C>,
  unnarrowable: ReadonlySet<string>,
  windows: readonly PartitionMembers[],
  table: ViewTableSpec,
  keeps: (conjunct: C) => boolean,
  dialect: QueryDialect,
  expander: DefinitionExpander,
): QueryExpressionNode[] | undefined {
  const disjuncts: QueryExpressionNode[] = [];
  for (const disjunct of filter) {
    const kept = disjunct.filter((conjunct) => {
      const { read, names } = conjunct;
      const columns = columnsOf(names, table);
      return (
        columns !== undefined &&
        ![...columns].some((column) => unnarrowable.has(column)) &&
        keeps(conjunct) &&
        constantOverPartitions(read, windows, dialect, expander)
      );
    });
    if (kept.length === 0) {
      return undefined;
    }
    disjuncts.push(
      kept
        .map(({ read }) => read.wrapped())
        .reduce((left, right) => q.uncached.binary(left, { and: {} }, right)),
    );
  }
  return disjuncts;
}

/** Returns whether a predicate references whole columns or matches specific values. */
function skipsParts({ read, paths }: ScopeConjunct, table: ViewTableSpec): boolean {
  return readsWholeColumns(paths, (name) => table.scalars.get(name)) || matchesAValue(read);
}

/** Returns whether a predicate uses equality or positive `IN` with a value list. */
function matchesAValue(wrapped: NodeRead<QueryExpressionNode>): boolean {
  const node = wrapped.view();
  if (node.is('binary')) {
    return 'equal' in node.node.body.operator;
  }
  if (node.is('in')) {
    return node.node.body.negated !== true && 'values' in node.node.body.source;
  }
  return false;
}

/**
 * How the scalar `name` of a table reads physical columns, or `undefined` when
 * `name` reads a physical column itself.
 */
export type ScalarColumnReads = (
  name: string,
) => Pick<ViewScalarSpec, 'readsColumn' | 'wholeColumns'> | undefined;

/**
 * The names an expression reads, split by how it reads them: inside the
 * expression of a subscript, or as an identifier path anywhere else.
 */
export interface ColumnPaths {
  /** The names subscript expressions reference; `undefined` when one holds text the dialect cannot read. */
  subscripted: ReadonlySet<string> | undefined;
  /** The names of identifier paths outside subscript expressions. */
  whole: ReadonlySet<string>;
}

/** The {@link ColumnPaths} of `node`, from one walk. */
export function columnPaths(node: NodeRead, parser: QueryParser): ColumnPaths {
  const whole = new Set<string>();
  let subscripted: Set<string> | undefined = new Set();
  const walk = (read: NodeRead): void => {
    const seen = read.view();
    if (seen.is('subscript')) {
      const names = namesOf(seen.field('expression'), parser);
      if (names === undefined) {
        subscripted = undefined;
      } else if (subscripted !== undefined) {
        for (const name of names) {
          subscripted.add(name);
        }
      }
      walk(seen.field('index'));
      return;
    }
    if (seen.is('identifier')) {
      for (const name of pathNames(seen.node.body)) {
        whole.add(name);
      }
      return;
    }
    seen.everyChild((child) => {
      walk(child);
      return true;
    });
  };
  walk(node);
  return { subscripted, whole };
}

/** Returns whether every physical column an expression with `paths` reads through `scalars` is read whole. */
export function readsWholeColumns(paths: ColumnPaths, scalars: ScalarColumnReads): boolean {
  if (readsAColumn(paths.subscripted, scalars)) {
    return false;
  }
  for (const name of paths.whole) {
    if (scalars(name)?.wholeColumns === false) {
      return false;
    }
  }
  return true;
}

/**
 * Whether an expression that references `references` reads a physical column
 * through `scalars`. Text the dialect cannot read (`undefined` references)
 * counts as reading one.
 */
function readsAColumn(
  references: ReadonlySet<string> | undefined,
  scalars: ScalarColumnReads,
): boolean {
  if (references === undefined) {
    return true;
  }
  for (const name of references) {
    if (scalars(name)?.readsColumn !== false) {
      return true;
    }
  }
  return false;
}

/**
 * The distinct partition members of the window scalars `keep` reaches on
 * `table`. A filter moved below those windows must be constant over each. A
 * scalar that reads a window only through another scalar has no partition
 * of its own; the scalar it reads is reached and checked itself.
 */
function reachedPartitions(
  table: ViewTableSpec,
  keep: ReadonlySet<string>,
): readonly PartitionMembers[] {
  const partitions = new Set<PartitionMembers>();
  for (const [name, scalar] of table.scalars) {
    if (scalar.partition !== undefined && keep.has(name)) {
      partitions.add(scalar.partition);
    }
  }
  return [...partitions];
}

/**
 * The physical columns a filter that references `references` reads, through
 * the table's scalars; `undefined` when one cannot be read. A name that is no
 * scalar of the table is a column: inside the table CTE a physical column
 * shadows a same-named promoted aggregate.
 */
function columnsOf(
  references: ReadonlySet<string> | undefined,
  table: ViewTableSpec,
): ReadonlySet<string> | undefined {
  if (references === undefined) {
    return undefined;
  }
  const columns = new Set<string>();
  for (const name of references) {
    const scalar = table.scalars.get(name);
    const read = scalar === undefined ? [name] : scalar.columns;
    if (read === undefined) {
      return undefined;
    }
    for (const column of read) {
      columns.add(column);
    }
  }
  return columns;
}

/**
 * The filters of the aggregates `select` computes itself, with the select's
 * output aliases replaced by the expressions they name, as predicates its
 * sole table's scan may be narrowed by; `[]` when it computes none.
 * `undefined` when one reads every row, sits under a window, or is inside
 * text the dialect cannot see into, or when a filter cannot be evaluated
 * inside the table CTE (see {@link evaluableInTable}).
 */
export function userAggregateFilters(
  select: QuerySelectNode | NodeRead<QuerySelectNode>,
  table: ViewTableSpec,
  spec: ViewSpec,
  dialect: QueryParser & QueryCatalogs,
): SplitFilter[] | undefined {
  const { filters } = factsOf(select, dialect);
  if (filters === undefined) {
    return undefined;
  }
  const aliases = selectAliases(select);
  const resolved: SplitFilter[] = [];
  for (const filter of filters) {
    const expression = withSelectAliases(filter, aliases, dialect, spec.build);
    if (expression === undefined) {
      return undefined;
    }
    // The names of an `AND` or `OR` chain are the names of its operands.
    const split = splitFilter(expression, dialect);
    if (
      !split.every((disjunct) => disjunct.every(({ names }) => evaluableNames(names, table, spec)))
    ) {
      return undefined;
    }
    resolved.push(split);
  }
  return resolved;
}

/** The `WHERE` conjuncts of a select that its table CTE evaluates below the reached windows. */
export interface WindowedWhere {
  /** The conjuncts the table CTE evaluates, joined by `AND`. */
  pushed: QueryExpressionNode;
  /** The select without the conjuncts that moved into the table CTE. */
  select: QuerySelectNode;
}

/**
 * The conjuncts of the `WHERE` of `select` that the table CTE evaluates below
 * its reached window scalars, or `undefined` when there are none.
 *
 * ClickHouse keeps a filter on a CTE above the CTE's window functions, so
 * without these conjuncts the scan under a window reads every row of the
 * table. A conjunct moves below the window when it is constant over every
 * reached window's partition (see `constantOverPartitions`). The filter then
 * removes whole partitions without changing window results for the remaining
 * rows. A table without a reached window gets no conjuncts, because
 * ClickHouse moves the filter into that table CTE itself.
 *
 * The select keeps each pushed conjunct except `expression IN (subquery)`.
 * ClickHouse evaluates each copy of an `IN` subquery separately, so a moved
 * `IN` conjunct is removed from the select. ClickHouse rejects correlated
 * `IN` subqueries, so the subquery reads the same rows in the table CTE.
 *
 * Inside the table CTE, the table's own name does not refer to that table.
 * The select therefore keeps a subquery that names a view table outside its
 * nested levels or names a CTE in `unchecked`. Those enclosing CTE bodies may
 * refer to view tables. ClickHouse resolves their names where each CTE is read.
 */
export function windowedWhere(
  select: QuerySelectNode | NodeRead<QuerySelectNode>,
  table: ViewTableSpec,
  unnarrowable: ReadonlySet<string> | undefined,
  spec: ViewSpec,
  keep: ReadonlySet<string>,
  unchecked: ReadonlySet<string>,
  dialect: QueryParser & QueryCatalogs,
): WindowedWhere | undefined {
  const read = NodeRead.from(select);
  const where = read.optional('where');
  const windows = reachedPartitions(table, keep);
  if (where === undefined || windows.length === 0) {
    return undefined;
  }
  const aliases = selectAliases(read);
  const excluded = unnarrowable ?? NO_COLUMNS;
  const present = new Set(
    flatten(NodeRead.of(table.where ?? NULL), 'and').map((conjunct) => conjunct.structuralKey),
  );
  const expander = tableExpander(table, dialect, spec.build);
  /** Whether the table CTE can evaluate `expression` below every reached window. */
  const belowWindows = (expression: QueryExpressionNode): boolean => {
    const references = namesOf(expression, dialect);
    const columns = columnsOf(references, table);
    return (
      columns !== undefined &&
      ![...columns].some((column) => excluded.has(column)) &&
      evaluableNames(references, table, spec) &&
      constantOverPartitions(expression, windows, dialect, expander)
    );
  };
  let pushed: QueryExpressionNode | undefined;
  // The conjuncts the select keeps. The select is rebuilt from them only when a conjunct moves.
  const kept: NodeRead<QueryExpressionNode>[] = [];
  let moved = false;
  for (const written of flatten(where, 'and')) {
    const membership = subqueryMembership(written, spec, unchecked, dialect);
    const resolved = withSelectAliases(
      membership?.field('expression') ?? written,
      aliases,
      dialect,
      spec.build,
    );
    // The pushed `IN` conjunct is the membership test as written.
    const conjunct =
      resolved === undefined || membership === undefined ? resolved : membership.wrapped();
    if (
      resolved === undefined ||
      conjunct === undefined ||
      !belowWindows(resolved) ||
      present.has(conjunct.structuralKey)
    ) {
      kept.push(written);
      continue;
    }
    pushed = and(spec.build, pushed, conjunct);
    if (membership === undefined) {
      kept.push(written);
    } else {
      moved = true;
    }
  }
  if (pushed === undefined) {
    return undefined;
  }
  if (!moved) {
    return { pushed, select: select instanceof NodeRead ? select.wrapped() : select };
  }
  const remaining = kept.reduce<QueryExpressionNode | undefined>(
    (conjunction, conjunct) => and(spec.build, conjunction, conjunct.wrapped()),
    undefined,
  );
  const { where: _where, ...clauses } = read.node.body;
  // The other clauses hold the prepared body's nodes, which read their slots in this environment.
  const rest = q.uncached.select({
    ...clauses,
    ...(remaining !== undefined ? { where: remaining } : {}),
  });
  return { pushed, select: read.environment.wrap(rest) as QuerySelectNode };
}

/**
 * Returns `conjunct` as an `IN` with a subquery source, or `undefined` when
 * it is not one or the subquery cannot move into the table CTE. The subquery
 * cannot move when it names a view table, by name or as a qualifier, outside
 * the levels it holds, or names one of `unchecked` anywhere. A level the
 * subquery holds defines the view tables it reads.
 */
function subqueryMembership(
  conjunct: NodeRead<QueryExpressionNode>,
  spec: ViewSpec,
  unchecked: ReadonlySet<string>,
  parser: QueryParser,
): NodeRead<QueryInNode<{ subquery: QueryQueryExpressionNode }>> | undefined {
  const node = conjunct.view();
  if (!node.is('in') || !('subquery' in node.node.body.source)) {
    return undefined;
  }
  const subquery = node.read(node.node.body.source.subquery)!;
  const checksOwn = levelContextIn(subquery.node, subquery.environment) === undefined;
  const checksAll = unchecked.size > 0;
  const both = checksOwn && checksAll ? nameReferencesByLevels(subquery, parser) : undefined;
  if (checksOwn) {
    const own = both !== undefined ? both.skip : nameReferences(subquery, parser, 'skip');
    if (own === undefined || [...spec.tables.keys()].some((alias) => namesOne(own, alias))) {
      return undefined;
    }
  }
  if (checksAll) {
    const all = both !== undefined ? both.enter : nameReferences(subquery, parser, 'enter');
    if (all === undefined || [...unchecked].some((name) => namesOne(all, name))) {
      return undefined;
    }
  }
  // The source holds a subquery, so the read is one of an `IN` over a subquery.
  return node as NodeRead<QueryInNode<{ subquery: QueryQueryExpressionNode }>>;
}

/** Whether `references` names `name` or qualifies a name with it. */
function namesOne(references: NameReferences, name: string): boolean {
  return references.names.has(name) || references.qualifiers.has(name);
}

/**
 * Whether the table CTE can evaluate `filter`, an expression whose select
 * aliases are already replaced, with the meaning it has on the CTE's rows
 * outside it. It cannot when the filter holds text the dialect cannot read,
 * or names a binding above the table, a promoted aggregate, or a row scalar
 * that evaluates a window function.
 */
export function evaluableInTable(
  filter: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  table: ViewTableSpec,
  spec: ViewSpec,
  parser: QueryParser,
): boolean {
  return evaluableNames(namesOf(filter, parser), table, spec);
}

/** {@link evaluableInTable} of a filter that references `references`. */
function evaluableNames(
  references: ReadonlySet<string> | undefined,
  table: ViewTableSpec,
  spec: ViewSpec,
): boolean {
  if (references === undefined) {
    return false;
  }
  for (const name of references) {
    if (
      spec.hidden.has(name) ||
      spec.scalars.has(name) ||
      table.aggregates.has(name) ||
      table.scalars.get(name)?.window === true
    ) {
      return false;
    }
  }
  return true;
}

/** The expression facts of a node, or of a read in its environment. */
function factsOf(node: QueryNode | NodeRead, parser: QueryParser): ExpressionFacts {
  const read = NodeRead.from(node);
  return expressionFacts(read.node, parser.context, read.environment);
}

/** The names `levelNames` returns for a node, or for a read in its environment. */
function namesOf(node: QueryNode | NodeRead, parser: QueryParser): ReadonlySet<string> | undefined {
  const read = NodeRead.from(node);
  return read.is('identifier')
    ? pathNames(read.node.body)
    : levelNames(read.node, parser.context, read.environment);
}
