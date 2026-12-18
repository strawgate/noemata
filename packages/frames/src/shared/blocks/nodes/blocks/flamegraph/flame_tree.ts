import type { Column } from '@noemata/table/column.ts';
import { FlameGraphDataError } from './flamegraph_errors.ts';
import { FlameRowIndex, formatFlameID } from './flame_row_index.ts';

/**
 * A column read one cell at a time, so a channel is never copied into an
 * array: a `Column` of the block's table.
 */
export type FlameColumn = Pick<Column, 'length' | 'raw'>;

/**
 * A folded call tree laid out along the value axis, as flat typed arrays so a
 * renderer can walk tens of thousands of nodes per frame without allocating.
 *
 * Node `i < rowCount` is source row `i`. When the result has more than one
 * root, node `rowCount` is a synthetic root above them, and {@link root} is
 * that node.
 */
export interface FlameTree {
  /** Number of source rows. */
  rowCount: number;
  /** Number of nodes: {@link rowCount}, plus one when the root is synthetic. */
  size: number;
  /** The root node. */
  root: number;
  /** Whether {@link root} is the synthetic node above several result roots. */
  syntheticRoot: boolean;
  /** Caller of each node; `-1` for the root. */
  parent: Int32Array;
  /** Distance from the root; the root is at depth `0`. */
  depth: Int32Array;
  /** Largest depth of any node. */
  maxDepth: number;
  /** Left edge in value units, with the root's left edge at `0`. */
  start: Float64Array;
  /** Total (inclusive) value. */
  total: Float64Array;
  /** Self (exclusive) value. */
  self: Float64Array;
  /** Nodes in depth-first pre-order, each node's children by total, largest first. */
  order: Int32Array;
  /** Position of each node in {@link order}. */
  position: Int32Array;
  /**
   * Position in {@link order} just past each node's last descendant, so a
   * node's subtree is `order[position[n]..end[n])` and a walk can skip it.
   */
  end: Int32Array;
  /**
   * Nodes of each depth from left to right: depth `d` is
   * `levelNodes[levelOffsets[d]..levelOffsets[d + 1])`.
   */
  levelOffsets: Int32Array;
  levelNodes: Int32Array;
}

/** The channel columns {@link buildFlameTree} folds, one cell per source row. */
export interface FlameTreeColumns {
  ids: FlameColumn;
  parentIds: FlameColumn;
  values: FlameColumn;
  /** Omitted when self is derived from the children. */
  selves?: FlameColumn;
}

/** The column each channel reads, for error messages. */
export interface FlameTreeColumnNames {
  node_id: string;
  parent_id: string;
  value: string;
  self?: string;
}

const NO_PARENT = -1;

/**
 * Lay out a folded call tree from one row per node. Children are ordered by
 * total, largest first, so the heaviest path runs along the left edge.
 *
 * Throws {@link FlameGraphDataError} for a duplicate `node_id`, a `parent_id` that
 * names no row, a parent cycle, and a negative or non-numeric value.
 */
export function buildFlameTree(columns: FlameTreeColumns, names: FlameTreeColumnNames): FlameTree {
  const rowCount = columns.ids.length;
  const rowByID = new FlameRowIndex();
  for (let row = 0; row < rowCount; row++) {
    const id = columns.ids.raw(row);
    const repeated = rowByID.add(id, row);
    if (repeated !== undefined) {
      throw new FlameGraphDataError(
        `node_id (${names.node_id}) at row ${row} repeats row ${repeated}: ${formatFlameID(id)}`,
      );
    }
  }

  const roots: number[] = [];
  const rowParent = new Int32Array(rowCount);
  for (let row = 0; row < rowCount; row++) {
    const parentID = columns.parentIds.raw(row);
    if (parentID === null || parentID === undefined) {
      rowParent[row] = NO_PARENT;
      roots.push(row);
      continue;
    }
    const parentRow = rowByID.get(parentID);
    if (parentRow === undefined) {
      throw new FlameGraphDataError(
        `parent_id (${names.parent_id}) at row ${row} names no row: ${formatFlameID(parentID)}. ` +
          'Trim nodes by their own value so that every kept node keeps its caller.',
      );
    }
    rowParent[row] = parentRow;
  }

  const syntheticRoot = roots.length !== 1;
  const size = syntheticRoot ? rowCount + 1 : rowCount;
  const root = syntheticRoot ? rowCount : roots[0]!;
  const parent = new Int32Array(size);
  parent.set(rowParent);
  if (syntheticRoot) {
    parent[root] = NO_PARENT;
    for (const row of roots) {
      parent[row] = root;
    }
  }

  const total = new Float64Array(size);
  for (let row = 0; row < rowCount; row++) {
    total[row] = readValue(columns.values.raw(row), 'value', names.value, row);
  }
  if (syntheticRoot) {
    total[root] = roots.reduce((sum, row) => sum + total[row]!, 0);
  }

  const { childOffsets, children } = groupChildren(parent, total, root);
  const layout = layOut(size, root, childOffsets, children, total);
  if (layout.visited < size) {
    const row = firstUnvisited(layout.position, layout.visited);
    throw new FlameGraphDataError(
      `parent_id (${names.parent_id}) at row ${row} is part of a parent cycle`,
    );
  }

  const self = new Float64Array(size);
  for (let node = 0; node < size; node++) {
    if (columns.selves !== undefined && node < rowCount) {
      self[node] = readValue(columns.selves.raw(node), 'self', names.self ?? '', node);
      continue;
    }
    let childTotal = 0;
    for (let i = childOffsets[node]!; i < childOffsets[node + 1]!; i++) {
      childTotal += total[children[i]!]!;
    }
    self[node] = Math.max(0, total[node]! - childTotal);
  }

  const levels = groupLevels(layout.order, layout.depth, layout.maxDepth);
  return {
    rowCount,
    size,
    root,
    syntheticRoot,
    parent,
    depth: layout.depth,
    maxDepth: layout.maxDepth,
    start: layout.start,
    total,
    self,
    order: layout.order,
    position: layout.position,
    end: layout.end,
    levelOffsets: levels.offsets,
    levelNodes: levels.nodes,
  };
}

function readValue(raw: unknown, channel: string, column: string, row: number): number {
  if (raw === null || raw === undefined) {
    return 0;
  }
  const value = typeof raw === 'bigint' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new FlameGraphDataError(
      `${channel} (${column}) at row ${row} is not a non-negative number: ${String(raw)}`,
    );
  }
  return value;
}

/** Children of every node in one array, each node's run sorted by total, largest first. */
function groupChildren(
  parent: Int32Array,
  total: Float64Array,
  root: number,
): { childOffsets: Int32Array; children: Int32Array } {
  const size = parent.length;
  const childOffsets = new Int32Array(size + 1);
  for (let node = 0; node < size; node++) {
    if (node !== root) {
      childOffsets[parent[node]! + 1]!++;
    }
  }
  for (let node = 0; node < size; node++) {
    childOffsets[node + 1]! += childOffsets[node]!;
  }
  const fill = childOffsets.slice(0, size);
  const children = new Int32Array(Math.max(0, size - 1));
  for (let node = 0; node < size; node++) {
    if (node !== root) {
      children[fill[parent[node]!]!++] = node;
    }
  }
  for (let node = 0; node < size; node++) {
    const from = childOffsets[node]!;
    const to = childOffsets[node + 1]!;
    if (to - from > 1) {
      children.subarray(from, to).sort((a, b) => total[b]! - total[a]! || a - b);
    }
  }
  return { childOffsets, children };
}

interface Layout {
  order: Int32Array;
  position: Int32Array;
  end: Int32Array;
  depth: Int32Array;
  start: Float64Array;
  maxDepth: number;
  /** Number of nodes the walk reached; fewer than `size` means a cycle. */
  visited: number;
}

/** Depth-first walk from the root, with an explicit stack so deep stacks can't overflow. */
function layOut(
  size: number,
  root: number,
  childOffsets: Int32Array,
  children: Int32Array,
  total: Float64Array,
): Layout {
  const order = new Int32Array(size);
  const position = new Int32Array(size).fill(-1);
  const end = new Int32Array(size);
  const depth = new Int32Array(size);
  const start = new Float64Array(size);
  const stack = new Int32Array(size);
  let maxDepth = 0;
  let visited = 0;
  let top = 0;
  stack[top++] = root;
  while (top > 0) {
    const node = stack[--top]!;
    position[node] = visited;
    order[visited++] = node;
    const from = childOffsets[node]!;
    const to = childOffsets[node + 1]!;
    let offset = start[node]!;
    for (let i = from; i < to; i++) {
      const child = children[i]!;
      depth[child] = depth[node]! + 1;
      start[child] = offset;
      offset += total[child]!;
      if (depth[child]! > maxDepth) {
        maxDepth = depth[child]!;
      }
    }
    // Pushed in reverse so the largest child is visited first.
    for (let i = to - 1; i >= from; i--) {
      stack[top++] = children[i]!;
    }
  }
  // A subtree ends where the next node at the same or a shallower depth starts.
  const pending = new Int32Array(size);
  let open = 0;
  for (let p = 0; p < visited; p++) {
    const node = order[p]!;
    while (open > 0 && depth[pending[open - 1]!]! >= depth[node]!) {
      end[pending[--open]!] = p;
    }
    pending[open++] = node;
  }
  while (open > 0) {
    end[pending[--open]!] = visited;
  }
  return { order, position, end, depth, start, maxDepth, visited };
}

function firstUnvisited(position: Int32Array, visited: number): number {
  const index = position.findIndex((value) => value === -1);
  return index === -1 ? visited : index;
}

function groupLevels(
  order: Int32Array,
  depth: Int32Array,
  maxDepth: number,
): { offsets: Int32Array; nodes: Int32Array } {
  const offsets = new Int32Array(maxDepth + 2);
  for (const node of order) {
    offsets[depth[node]! + 1]!++;
  }
  for (let d = 0; d <= maxDepth; d++) {
    offsets[d + 1]! += offsets[d]!;
  }
  const fill = offsets.slice(0, maxDepth + 1);
  const nodes = new Int32Array(order.length);
  // Pre-order visits each depth from left to right.
  for (const node of order) {
    nodes[fill[depth[node]!]!++] = node;
  }
  return { offsets, nodes };
}
