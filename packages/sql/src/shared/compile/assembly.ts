import { NodeRead } from '../node_read.ts';
import type {
  QueryBuilder,
  QueryCSENode,
  QueryExpressionNode,
  QueryIdentifierNode,
  QueryNode,
  QueryRelationNode,
  QueryRenderContext,
  QuerySelectItemNode,
  QueryTableNode,
  QueryUnqualifiedIdentifierNode,
  QueryWithEntryNode,
} from '../query_node.ts';
import { q } from '../query_node.ts';
import { SELECT_STAR } from '../query_literals.ts';
import { AliasCapturesPhysicalTableError } from './compile_errors.ts';
import type { ViewScalarSpec, ViewTableSpec } from './view_spec.ts';
import { scalarWithEntries } from './with_entries.ts';

/** A view table's source columns and row scalars, with its scan predicate. */
export interface TableProjection {
  /** The CTE alias — the name queries reference and the emitted CTE is named by. */
  name: string;
  /** See `ViewTableSpec.alias`. */
  alias: QueryUnqualifiedIdentifierNode;
  /** The physical table the CTE selects `FROM`; equal to {@link name} unless the alias renames it. */
  table: string;
  /** See `ViewTableSpec.physical`. */
  physical: QueryIdentifierNode;
  /** The relation the CTE selects `FROM` in place of {@link table}; see `ViewTableSpec.relation`. */
  relation?: QueryRelationNode;
  /** The view's WHERE, with the scan narrowing ANDed in where it applies. */
  where?: QueryExpressionNode;
  /** The row scalars reached at this level, in declaration order. */
  scalars: ReadonlyMap<string, Pick<ViewScalarSpec, 'body' | 'item'>>;
  /**
   * Explicit source columns when their dependencies are understood. Without
   * them the projection selects the {@link declaredColumns}, or `*` for a
   * table without a declaration.
   */
  columns?: readonly string[];
  /** See `ViewTableSpec.declaredColumns`. */
  declaredColumns?: ReadonlyMap<string, string>;
}

/**
 * Projects the required inputs and the reached row scalars. A declared
 * column replaced by a scalar appears only once.
 */
export function projectionItems(
  build: QueryBuilder,
  columns: readonly string[] | undefined,
  declaredColumns: ReadonlyMap<string, string> | undefined,
  scalars: TableProjection['scalars'],
): QuerySelectItemNode[] {
  const items: QuerySelectItemNode[] = [];
  if (columns !== undefined) {
    for (const name of columns) {
      items.push(build.selectItem(build.ident(name)));
    }
  } else if (declaredColumns !== undefined) {
    for (const name of declaredColumns.keys()) {
      if (!scalars.has(name)) {
        items.push(build.selectItem(build.ident(name)));
      }
    }
  } else {
    items.push(SELECT_STAR);
  }
  for (const scalar of scalars.values()) {
    items.push(scalar.item);
  }
  return items;
}

/** The table projections and bindings of one compile level after planning. */
export interface Assembly {
  /** See `ViewSpec.build`. */
  build: QueryBuilder;
  /** The user query, normalised. */
  body: QueryNode;
  /** The reached bindings and promoted aggregates, in declaration order. */
  cses: readonly QueryCSENode[];
  tables: readonly TableProjection[];
  /** A dynamic projection needs all source columns. */
  dynamic: boolean;
  /** See `ViewSpec.hidden`. */
  hidden: ReadonlySet<string>;
}

/**
 * The identifier node for a physical table name as a view spells it, built
 * with `build`: a dotted name is a qualified path, and a name holding a
 * backtick or double quote is one quoted identifier.
 */
export function tableRelation(build: QueryBuilder, table: string): QueryIdentifierNode {
  return build.ident(table.includes('`') || table.includes('"') ? table : table.split('.'));
}

/**
 * The physical table `table` of the view table `alias` with the identifiers
 * its spec holds (see `ViewTableSpec.alias`), built with `build`.
 */
export function tableIdentifiers(
  build: QueryBuilder,
  alias: string,
  table: string,
): Pick<ViewTableSpec, 'alias' | 'table' | 'physical'> {
  return {
    alias: build.unqualifiedIdentifier(alias),
    table,
    physical: tableRelation(build, table),
  };
}

/** A bare read needs no CTE unless it renames a table or restricts its visible columns. */
function needsCTE(projection: TableProjection): boolean {
  return (
    projection.scalars.size > 0 ||
    projection.where !== undefined ||
    projection.relation !== undefined ||
    projection.name !== projection.table ||
    (projection.declaredColumns !== undefined && projection.columns === undefined)
  );
}

/** Wraps the query to keep view bindings separate from the query's own names. */
export function emitAssembly(
  assembly: Assembly,
  context: QueryRenderContext | undefined,
): QueryNode {
  const { build, body, cses, tables } = assembly;
  const entries: QueryWithEntryNode[] = scalarWithEntries(build, cses);
  const emitted = tables.filter(needsCTE);
  // A sibling CTE can capture a physical table name. A CTE cannot capture its own name.
  if (emitted.length > 1) {
    const names = new Set(emitted.map((table) => table.name));
    for (const { name, table } of emitted) {
      if (table !== name && names.has(table)) {
        throw new AliasCapturesPhysicalTableError(name, table);
      }
    }
  }
  for (const projection of emitted) {
    entries.push(
      q.uncached.cte(
        projection.alias,
        q.uncached.select({
          items: projectionItems(
            build,
            projection.columns,
            projection.declaredColumns,
            projection.scalars,
          ),
          from: projection.relation ?? projection.physical,
          ...(projection.where !== undefined ? { where: projection.where } : {}),
        }),
      ),
    );
  }

  if (entries.length === 0) {
    return body;
  }
  return q.uncached.select({
    with: { entries },
    items: [SELECT_STAR],
    from: derivedTable(body),
    ...(context !== undefined ? { context } : {}),
  });
}

/** The body as the relation of a `SELECT * FROM (<body>)` wrap. */
function derivedTable(input: QueryNode): QueryTableNode {
  const { kind } = NodeRead.of(input);
  if (
    kind === 'select' ||
    kind === 'set_operation' ||
    kind === 'values' ||
    kind === 'syntax' ||
    kind === 'identifier'
  ) {
    // An invocation of such a node stands for it in a table position.
    return input as QueryTableNode;
  }
  throw new Error(`A ${kind} node is not a query and cannot be wrapped.`);
}
