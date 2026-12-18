import { ENTERED_NODE_KINDS, NodeKinds } from '../node_kinds.ts';
import { NodeRead } from '../node_read.ts';
import type { QueryNode } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import type { NodeContext } from '../node_context.ts';
import { isNestedLevelIn, someLevelChild } from './levels.ts';

/**
 * Returns whether a query contains a dynamic column projection outside
 * nested levels, by a walk of its children in the read's environment.
 */
export function selectsDynamicColumns(
  query: QueryNode | NodeRead,
  dialect: QueryParser & QueryCatalogs,
): boolean {
  const { node, environment } = NodeRead.from(query);
  if (selectsDynamicColumnsItself(node, dialect, dialect)) {
    return true;
  }
  if (QuerySlotNode.is(node)) {
    return false;
  }
  return someLevelChild(node, environment, readSelectsDynamicColumnsWithin, {
    parser: dialect,
    catalogs: dialect,
  });
}

/** Whether `node` itself is a dynamic column projection: a `*`, a column matcher, or text that selects columns. */
export function selectsDynamicColumnsItself(
  node: QueryNode,
  parser: QueryParser,
  catalogs: QueryCatalogs,
): boolean {
  if (node.kind === 'syntax') {
    return parser.textFacts(node)?.selectsDynamicColumns ?? true;
  }
  if (node.kind === 'select_star') {
    return true;
  }
  if (node.kind === 'function_call') {
    const { name } = node.body;
    return catalogs.isColumnMatcher(Array.isArray(name) ? name[name.length - 1]! : name);
  }
  return false;
}

/**
 * Whether `node`, a child read in `environment`, is or holds a dynamic
 * column projection outside nested levels.
 */
export function selectsDynamicColumnsAt(
  node: QueryNode,
  environment: NodeContext,
  parser: QueryParser,
  catalogs: QueryCatalogs,
): boolean {
  return environment.some(node, readSelectsDynamicColumns, { parser, catalogs });
}

function readSelectsDynamicColumns(
  read: QueryNode,
  environment: NodeContext,
  dialect: { readonly parser: QueryParser; readonly catalogs: QueryCatalogs },
): boolean {
  return (
    !isNestedLevelIn(read, environment) &&
    readSelectsDynamicColumnsWithin(read, environment, dialect)
  );
}

/** {@link readSelectsDynamicColumns} of a child that {@link someLevelChild} has read outside nested levels. */
function readSelectsDynamicColumnsWithin(
  read: QueryNode,
  environment: NodeContext,
  dialect: { readonly parser: QueryParser; readonly catalogs: QueryCatalogs },
): boolean {
  if ((read.kinds & (NodeKinds.selectStar | NodeKinds.functionCall | ENTERED_NODE_KINDS)) === 0) {
    return false;
  }
  return (
    selectsDynamicColumnsItself(read, dialect.parser, dialect.catalogs) ||
    someLevelChild(read, environment, readSelectsDynamicColumnsWithin, dialect)
  );
}
