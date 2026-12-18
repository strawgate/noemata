import type {
  QueryCSENode,
  QueryExpressionNode,
  QueryIdentifierNode,
  QueryIntervalLiteralNode,
  QueryRelationNode,
  QueryRenderContext,
  QueryBuilder,
  QuerySelectItemNode,
  QueryUnqualifiedIdentifierNode,
} from '../query_node.ts';
import type { InternedMark } from '../interned_mark.ts';
import type { QueryObjectNode } from '../query_object_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { ScopeConjunct, SplitFilter } from './narrowing.ts';
import type { PartitionMembers } from './partition_members.ts';
import type { EntryReferences } from './reachability.ts';
import { entryReferences } from './reachability.ts';

/** A row-level scalar a view table projects beside `*`. */
export interface ViewScalarSpec {
  body: QueryExpressionNode;
  /**
   * `<body> AS <name>`, the item a table CTE projects the scalar with (see
   * {@link projectedItem}). A spec with another body carries its own item.
   */
  item: QuerySelectItemNode;
  /** The names `body` references, read when the scalar is classified. */
  references: EntryReferences;
  /** Marks an engine helper excluded from the table schema. */
  internal: boolean;
  /** Whether this scalar evaluates a window function. */
  window: boolean;
  /** Physical columns referenced by this scalar, or `undefined` when unresolved. */
  columns: ReadonlySet<string> | undefined;
  /**
   * Whether the body reads a physical column through the table's row scalars.
   * A name that is no row scalar of the table counts as a column, and so do
   * the scalar's own name and text the dialect cannot read.
   */
  readsColumn: boolean;
  /**
   * Whether every column the body reads, through the table's row scalars, is
   * read whole: outside the expression of a subscript.
   */
  wholeColumns: boolean;
  /**
   * The expressions this scalar's windows keep equal across a partition.
   * Absent for a scalar without a window; empty members for a window whose
   * partition cannot be read.
   */
  partition?: PartitionMembers;
  /**
   * The expressions that have one value for each value of this scalar, such
   * as the parts a series hash reads. A partition over the scalar keeps each of
   * them equal across its rows (see `partitionMembers`).
   */
  determines?: readonly QueryExpressionNode[];
}

/**
 * Whether `scalar` is an internal scalar that reads the physical column of
 * its own name `name`. A level that selects columns dynamically projects such
 * a scalar only when it reads the name: projecting it for every dynamic level
 * would add one output column per scalar.
 */
export function readsOwnColumn(
  name: string,
  scalar: Pick<ViewScalarSpec, 'body' | 'internal'>,
): boolean {
  const { body } = scalar;
  if (!scalar.internal || body.kind !== 'identifier') {
    return false;
  }
  const path = body.body;
  return typeof path === 'string' ? path === name : path.length === 1 && path[0] === name;
}

/** An aggregate scalar a view table binds; emitted as a top-level `WITH` scalar when reached. */
export interface ViewAggregateSpec {
  body: QueryExpressionNode;
  /** `<name> AS <body>`, the `WITH` entry of the promoted aggregate (see {@link withEntry}). */
  entry: QueryCSENode;
  /** The names `body` references, read when the aggregate is classified. */
  references: EntryReferences;
  /** Whether the engine generated this aggregate from a lowered measure. */
  derived: boolean;
  /**
   * Whether the aggregate was lowered from a measure, or combines aggregates
   * lowered from measures without calling an aggregate function itself. A
   * grouping query may narrow by the scope of a measured aggregate because an
   * empty scope has no reading.
   */
  measured: boolean;
  /** The rows read by this aggregate, when it reads a subset. */
  scope?: AggregateScope;
  /** See {@link WholePartitionsBody}. */
  wholePartitions?: WholePartitionsBody;
}

/** The predicate selecting the rows an aggregate reads. */
export interface AggregateScope {
  predicate: QueryExpressionNode;
  /** `predicate` split as scan narrowing reads it (see `splitScope`), split when the aggregate is classified. */
  disjuncts: SplitFilter<ScopeConjunct>;
}

/**
 * Passes the body, the select item and the determined expressions of `spec`
 * to `mark`. Its references, columns and partition members are names.
 */
export function markScalarSpec(spec: ViewScalarSpec, mark: InternedMark): void {
  mark.node(spec.body);
  mark.node(spec.item);
  if (spec.determines !== undefined) {
    for (const expression of spec.determines) {
      mark.node(expression);
    }
  }
}

/**
 * Passes the body, the `WITH` entry, the scope and the whole-partitions body
 * of `spec` to `mark`. Its references and partition members are names.
 */
export function markAggregateSpec(spec: ViewAggregateSpec, mark: InternedMark): void {
  mark.node(spec.body);
  mark.node(spec.entry);
  const { scope, wholePartitions } = spec;
  if (scope !== undefined) {
    mark.node(scope.predicate);
    for (const disjunct of scope.disjuncts) {
      for (const conjunct of disjunct) {
        conjunct.read.markInterned(mark);
      }
    }
  }
  if (wholePartitions !== undefined) {
    mark.node(wholePartitions.body);
    mark.node(wholePartitions.entry);
  }
}

/** Passes the nodes of each scalar and aggregate of a classification to `mark`. */
export function markClassifiedScalars(
  classified: Pick<ViewTableSpec, 'scalars' | 'aggregates'>,
  mark: InternedMark,
): void {
  for (const spec of classified.scalars.values()) {
    markScalarSpec(spec, mark);
  }
  for (const spec of classified.aggregates.values()) {
    markAggregateSpec(spec, mark);
  }
}

/**
 * An aggregate body without window functions. It returns the same result as
 * the aggregate's declared body when each query group contains whole
 * partitions of the row scalar `partition`.
 */
export interface WholePartitionsBody {
  body: QueryExpressionNode;
  /** The aggregate's `WITH` entry over `body`. */
  entry: QueryCSENode;
  /** The names `body` references, read when the aggregate is classified. */
  references: EntryReferences;
  /** The row scalar whose value identifies a partition. */
  partition: string;
  /**
   * The members of a partition over `partition`. A query level keeps
   * partitions whole when its `WHERE` and every `GROUP BY` expression are
   * constant over them (see `constantOverPartition`).
   */
  members: PartitionMembers;
}

export interface ViewTableSpec {
  /** The identifier of the alias, which names the table's CTE (see `tableIdentifiers`). */
  alias: QueryUnqualifiedIdentifierNode;
  /**
   * The physical table the alias reads; equal to the alias unless the alias
   * renames it. With {@link relation} set, the root table of that relation.
   */
  table: string;
  /**
   * The identifier of {@link table}, which the CTE selects `FROM` without a
   * {@link relation}. A spec over another table carries its own identifier.
   */
  physical: QueryIdentifierNode;
  /**
   * The relation the alias's CTE selects `FROM` in place of {@link table}:
   * the tagged `from` that the view authored, which joins {@link table}
   * with or nests it in other relations, or the level that reads a declared
   * table as the next publication leaves it (`ViewRelationNode.pendingLevel`
   * in frames). Absent for a table whose CTE selects from {@link table}.
   */
  relation?: QueryRelationNode;
  /**
   * The column types that the view's declaration of {@link table} lists, by
   * column name in declaration order. A level projects these columns by name
   * where it would project `*`, and a level that reads another column of the
   * table fails with `UndeclaredColumnError`. Absent for a table without a
   * declaration, whose columns only the database knows, and for a table with
   * an authored {@link relation}, which projects the declared columns
   * itself. A table with declared columns and a {@link relation} is a
   * pending declared table, whose relation outputs the declared columns.
   */
  declaredColumns?: ReadonlyMap<string, string>;
  where?: QueryExpressionNode;
  scalars: ReadonlyMap<string, ViewScalarSpec>;
  aggregates: ReadonlyMap<string, ViewAggregateSpec>;
  /**
   * The interval `_time_bucket` buckets by, whose count is a placeholder;
   * absent for a table that a level without a time range or a bucket
   * interval reads.
   */
  bucket?: QueryIntervalLiteralNode;
}

/**
 * The facts one read of a database's catalog gives about a physical table:
 * the physical columns excluded from scan predicates. A later read of the
 * table returns another node.
 */
export type TableFactsNode = QueryObjectNode<
  string,
  { readonly unnarrowable: ReadonlySet<string> }
>;

/** Returns the facts of a physical table, or `undefined` when the database has none. */
export type NarrowingFacts = (table: string) => TableFactsNode | undefined;

/**
 * A view's table specs by alias, with the lookups the compiler makes. An
 * implementation may build a table's spec when `get` first reads it.
 */
export interface ViewTables {
  readonly size: number;
  /** The table aliases, in table order. */
  keys(): Iterable<string>;
  get(alias: string): ViewTableSpec | undefined;
  /**
   * The aliases of the tables that declare a scalar named `name`, row-level
   * or aggregate. A table's aggregates are among its declared scalars, so
   * these are the tables that may promote an aggregate of that name.
   */
  declaring(name: string): readonly string[];
}

/** A top-level scalar binding of a view. */
export interface ViewBindingSpec {
  body: QueryExpressionNode;
  /** The names `body` references, read when the spec is built. */
  references: EntryReferences;
  /** `<name> AS <body>`, the binding's `WITH` entry (see {@link withEntry}). */
  entry: QueryCSENode;
}

/** The binding `name` of `body` with the names it references in `parser`, its entry built with `build`. */
export function viewBinding(
  build: QueryBuilder,
  name: string,
  body: QueryExpressionNode,
  parser: QueryParser,
): ViewBindingSpec {
  return { body, references: entryReferences(body, parser), entry: withEntry(build, name, body) };
}

/** `<body> AS <name>`, the select item of the row scalar `name`, built with `build`. */
export function projectedItem(
  build: QueryBuilder,
  name: string,
  body: QueryExpressionNode,
): QuerySelectItemNode {
  return build.aliasedSelectItem(build.selectItem(body), build.unqualifiedIdentifier(name));
}

/** `<name> AS <body>`, the `WITH` entry of the scalar `name`, built with `build`. */
export function withEntry(
  build: QueryBuilder,
  name: string,
  body: QueryExpressionNode,
): QueryCSENode {
  return build.cse(build.unqualifiedIdentifier(name), body);
}

/** The tables, scalar bindings, and parameters available to the query compiler. */
export interface ViewSpec {
  tables: ViewTables;
  /** Top-level scalar bindings, each a `WITH` scalar when reached. */
  scalars: ReadonlyMap<string, ViewBindingSpec>;
  /** The names of `scalars` whose body evaluates an aggregate function, read when the spec is built. */
  aggregating: ReadonlySet<string>;
  /**
   * Names bound above the tables: the top-level scalars and every column of an
   * external table. A table aggregate with one of these names is never
   * promoted (the binding above answers the name).
   */
  hidden: ReadonlySet<string>;
  /**
   * Values for the `{name:Type}` placeholders a query or binding may
   * reference, under the names the spec's nodes are written with.
   */
  parameters: Readonly<Record<string, unknown>>;
  /**
   * The builders of the nodes that a compile combines from the nodes of the
   * spec: conjunctions of its predicates, `WITH` entries, table names and
   * macro expansions. The view's owner chooses them. With the cached builders
   * of the view's interning table, a compile of the same level reads the
   * nodes that an earlier compile built; a node that holds a value of the
   * query stays uncached. With uncached builders, a compile stores nothing.
   */
  build: QueryBuilder;
  /**
   * The context a nested level compiled against the spec carries: a
   * parameter scope (`QueryRenderContext.parameters`) that names the level's
   * placeholders as the compile's parameters hold their values. Absent for a
   * root level, and for a spec whose placeholders keep their names in every
   * level, whose compiled nested level carries the empty marker.
   */
  levelContext?: QueryRenderContext;
}
