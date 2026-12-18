import { NodeRead } from '../node_read.ts';
import type { NodeContext } from '../node_context.ts';
import { selectChildren } from '../query_node_children.ts';
import type { QueryExpressionNode, QueryNode, QueryRelationNode } from '../query_node.ts';
import { isOrderByAllExpression } from '../order_by_all.ts';
import type { QueryNodeVisitor } from '../query_node_visitor.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { freeNames, levelReferences } from './references.ts';
import type { Assembly, TableProjection } from './assembly.ts';
import { selectAliases, soleFromTable, userSelectRead } from './user_query.ts';
import { narrowSourceProjection } from './narrow_source_projection.ts';

interface SourceColumns {
  /** Inputs needed to evaluate the generated projection, including overwritten row-scalar names. */
  required: readonly string[];
  /** Inputs forwarded beside row scalars, excluding names those scalars replace. */
  projected: readonly string[];
  /** Narrowed authored source, proven with dependency and binding ownership analysis. */
  relation?: QueryRelationNode;
}

/**
 * Required source columns for a generated projection over one view table.
 * Unknown scopes retain `*`: joins, subqueries, qualified
 * paths, dynamic columns, relation arguments, and non-identity output aliases.
 * The query, scalar bodies, and relation are read in their template
 * environments, so slots read their values.
 *
 * A projection with a relation gets columns when the relation can be
 * narrowed to them. A relation that cannot be narrowed still gets columns
 * when the projection has declared columns: the relation then outputs the
 * declared columns (`ViewTableSpec.declaredColumns`), so each name the
 * projection reads has one source, as it has for a physical table.
 */
export function sourceColumns(
  assembly: Assembly,
  projection: TableProjection,
  dialect: QueryParser & QueryCatalogs,
): SourceColumns | undefined {
  const select = userSelectRead(NodeRead.from(assembly.body));
  if (
    select === undefined ||
    assembly.dynamic ||
    soleFromTable(select, new Set([projection.name])) !== projection.name
  ) {
    return undefined;
  }
  const rows = projection.scalars;
  const bindings = new Map<string, QueryExpressionNode>();
  for (const entry of assembly.cses) {
    const name = entry.body.name.body;
    if (rows.has(name)) {
      return undefined;
    }
    bindings.set(name, entry.body.body);
  }
  const aliases = selectAliases(select);
  const columns = new Set<string>();
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const bindingReferences = new Set<string>();

  function binding(name: string, body: QueryNode | NodeRead, row: boolean): boolean {
    if (visiting.has(name)) {
      return false;
    }
    if (visited.has(name)) {
      return true;
    }
    visiting.add(name);
    const understood = visit(body, row ? name : undefined, !row);
    visiting.delete(name);
    visited.add(name);
    return understood;
  }

  function reference(name: string, self: string | undefined, outer: boolean): boolean {
    const alias = outer ? aliases.get(name) : undefined;
    if (alias !== undefined && !(alias.is('identifier') && alias.node.body === name)) {
      return false;
    }
    if (name !== self) {
      const row = rows.get(name);
      if (row !== undefined) {
        return binding(name, row.body, true);
      }
      const body = bindings.get(name);
      if (body !== undefined) {
        // Only an explicit source projection can exclude a column with the binding's name.
        if (projection.relation === undefined) {
          return false;
        }
        bindingReferences.add(name);
        return binding(name, body, false);
      }
      if (assembly.hidden.has(name)) {
        return false;
      }
    }
    columns.add(name);
    return true;
  }

  /** Reads `node` with `self` as the row scalar being read and `outer` set where select aliases apply. */
  function visit(node: QueryNode | NodeRead, self: string | undefined, outer: boolean): boolean {
    const read = NodeRead.from(node);
    return read.node.visit(
      SOURCE_COLUMNS,
      { dialect, reference: (name) => reference(name, self, outer) },
      read.environment.withParser(dialect),
    );
  }

  if (
    !select
      .readList(selectChildren(select.node.body, { from: false }))
      .every((node) => visit(node, undefined, true))
  ) {
    return undefined;
  }
  if (projection.where !== undefined && !visit(projection.where, undefined, false)) {
    return undefined;
  }
  for (const [name, row] of rows) {
    if (!binding(name, row.body, true)) {
      return undefined;
    }
  }
  for (const [name, body] of bindings) {
    if (!binding(name, body, false)) {
      return undefined;
    }
  }
  const required = [...columns].sort();
  const projected = required.filter((name) => !rows.has(name));
  if (projected.length === 0 && rows.size === 0) {
    return undefined;
  }
  if (projection.relation === undefined) {
    return { required, projected };
  }
  const relation = narrowSourceProjection(projection.relation, required, dialect, [
    ...bindingReferences,
  ]);
  if (relation !== undefined) {
    return { required, projected, relation };
  }
  return projection.declaredColumns !== undefined && bindingReferences.size === 0
    ? { required, projected }
    : undefined;
}

/** The dialect that reads text and the check of each name a node reads. */
interface ColumnScope {
  dialect: QueryParser & QueryCatalogs;
  reference(name: string): boolean;
}

/** Whether a child reads a name that fails the scope's check. */
function failsColumns(child: QueryNode, context: NodeContext, scope: ColumnScope): boolean {
  return !child.visit(SOURCE_COLUMNS, scope, context);
}

const childColumns = (node: QueryNode, scope: ColumnScope, context: NodeContext): boolean =>
  !context.someChild(node, failsColumns, scope);

const freeNameColumns = (node: QueryNode, scope: ColumnScope, context: NodeContext): boolean => {
  const { context: dialect } = scope.dialect;
  const read = NodeRead.of(node.parse(dialect), context);
  const names = freeNames(levelReferences(read.node, dialect, read.environment));
  if (names === undefined) {
    return false;
  }
  for (const name of names) {
    if (!scope.reference(name)) {
      return false;
    }
  }
  return true;
};

/** Subqueries, wildcards, and named windows read columns that cannot be listed. */
const unlistedColumns = (): boolean => false;

/** Whether every name a node reads is a source column, a row scalar, or a binding that can be listed. */
const SOURCE_COLUMNS: QueryNodeVisitor<boolean, ColumnScope> = {
  sort: (node, scope, context) =>
    isOrderByAllExpression(context.read(node.body.expression).node) ||
    childColumns(node, scope, context),
  identifier: (node, scope) => {
    const name =
      typeof node.body === 'string' ? node.body : node.body.length === 1 ? node.body[0] : undefined;
    return name !== undefined && scope.reference(name);
  },
  syntax: freeNameColumns,
  native: freeNameColumns,
  aggregate_call: (node, scope, context) =>
    'star' in node.body.arguments
      ? freeNameColumns(node, scope, context)
      : childColumns(node, scope, context),
  function_call: (node, scope, context) => {
    const name = [node.body.name].flat().at(-1)!;
    return scope.dialect.isColumnMatcher(name) || scope.dialect.hasRelationArguments(name)
      ? false
      : childColumns(node, scope, context);
  },
  select: unlistedColumns,
  set_operation: unlistedColumns,
  values: unlistedColumns,
  table_function: unlistedColumns,
  scalar_subquery: unlistedColumns,
  select_star: unlistedColumns,
  window_reference: unlistedColumns,
  named_window: unlistedColumns,
  param: childColumns,
  placeholder: childColumns,
  literal: childColumns,
  macro: childColumns,
  cte: childColumns,
  cse: childColumns,
  window: childColumns,
  window_specification: childColumns,
  over: childColumns,
  binary: childColumns,
  unary: childColumns,
  coalesce: childColumns,
  case: childColumns,
  cast: childColumns,
  interval_literal: childColumns,
  subscript: childColumns,
  row: childColumns,
  like: childColumns,
  in: childColumns,
  between: childColumns,
  is_null: childColumns,
  select_item: childColumns,
  aliased_select_item: childColumns,
  expressions: childColumns,
  grouping_sets: childColumns,
  group_by_clause: childColumns,
  node_list: childColumns,
  rollup: childColumns,
  cube: childColumns,
  aliased_relation: childColumns,
  join: childColumns,
  // A slot that no entered invocation declares reads no name.
  unbound: () => true,
};
