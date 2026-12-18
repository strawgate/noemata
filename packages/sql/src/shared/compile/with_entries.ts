import { NodeRead } from '../node_read.ts';
import type { QueryCSENode, QueryExpressionNode, QueryBuilder } from '../query_node.ts';
import { structuralTextIn } from '../structural_key_in.ts';
import { NodeContext } from '../node_context.ts';
import { ConflictingCommonExpressionError } from './compile_errors.ts';
import { withEntry } from './view_spec.ts';

/**
 * Returns a syntax key that ignores native spellings, authored expression
 * pointers, and template invocations around bound trees. Two nodes have the
 * same key when they have the same kinds, payloads, and children. The key
 * hashes each node's payload and child keys. Keying a tree reads each node
 * once. Every process computes the same key, so resource names may hash it.
 */
export function structuralKey(body: QueryExpressionNode | NodeRead<QueryExpressionNode>): string {
  return body.structuralKey;
}

/**
 * A text that orders expressions by kind, then by payload, then by the keys
 * of their children, ignoring native spellings, authored pointers, and
 * template invocations. Expressions with the same structure have the same
 * text.
 */
export function structuralOrder(node: QueryExpressionNode | NodeRead<QueryExpressionNode>): string {
  return node instanceof NodeRead
    ? node.structuralText()
    : structuralTextIn(node, NodeContext.empty);
}

/**
 * The `WITH` entries of the kept scalars: each scalar's own entry, or an
 * entry naming the first kept scalar with an identical body. Rejects
 * conflicting names.
 */
export function scalarWithEntries(
  build: QueryBuilder,
  entries: readonly QueryCSENode[],
): QueryCSENode[] {
  if (entries.length < 2) {
    return [...entries];
  }
  const firstNameByBody = new Map<string, string>();
  const keyByName = new Map<string, string>();
  const nodes: QueryCSENode[] = [];
  for (const entry of entries) {
    const name = entry.body.name.body;
    const key = structuralKey(entry.body.body);
    const boundKey = keyByName.get(name);
    if (boundKey !== undefined) {
      if (boundKey === key) {
        continue;
      }
      throw new ConflictingCommonExpressionError(name);
    }
    keyByName.set(name, key);
    const firstName = firstNameByBody.get(key);
    if (firstName !== undefined) {
      nodes.push(withEntry(build, name, build.ident(firstName)));
      continue;
    }
    firstNameByBody.set(key, name);
    nodes.push(entry);
  }
  return nodes;
}
