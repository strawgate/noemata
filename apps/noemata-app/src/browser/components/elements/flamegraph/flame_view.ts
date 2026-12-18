import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import type { FlameGraphOrientation } from '@noemata/frames-schema/blocks/nodes/blocks/flamegraph/flamegraph_schema.ts';

/** Height of one stack level in CSS pixels, five 4px steps. */
export const ROW_HEIGHT = 20;

/** Frames narrower than this many CSS pixels are not drawn, and neither are their callees. */
export const MIN_FRAME_WIDTH = 0.5;

/** Narrowest frame that shows the action button, so a label still fits beside it. */
export const ACTION_MIN_WIDTH = 40;

/** Width of the hovered frame's outline, which the action button shares. */
export const HOVER_OUTLINE_WIDTH = 1.5;

/** The value range mapped across the canvas width. */
export interface FlameDomain {
  x0: number;
  x1: number;
}

/** The domain that shows `node`'s subtree across the full width. */
export function domainOf(tree: FlameTree, node: number): FlameDomain {
  const x0 = tree.start[node]!;
  return { x0, x1: x0 + Math.max(tree.total[node]!, Number.MIN_VALUE) };
}

/** Height of every stack level stacked, in CSS pixels. */
export function contentHeight(tree: FlameTree): number {
  return (tree.maxDepth + 1) * ROW_HEIGHT;
}

/**
 * Top of `depth`'s row in content coordinates. A flame graph puts the root on
 * the bottom row of a content box at least `minHeight` tall, so a shallow
 * profile sits on the floor of its panel rather than floating at the top.
 */
export function rowTop(
  depth: number,
  orientation: FlameGraphOrientation,
  boxHeight: number,
): number {
  return orientation === 'icicle' ? depth * ROW_HEIGHT : boxHeight - (depth + 1) * ROW_HEIGHT;
}

/** The depth whose row covers content `y`, or `-1` when no row does. */
export function depthAt(
  y: number,
  tree: FlameTree,
  orientation: FlameGraphOrientation,
  boxHeight: number,
): number {
  const fromTop = orientation === 'icicle' ? y : boxHeight - y;
  const depth = Math.floor(fromTop / ROW_HEIGHT);
  return depth >= 0 && depth <= tree.maxDepth ? depth : -1;
}

/**
 * The node drawn at value `v` on `depth`'s row, or `-1`. Binary search over the
 * row's nodes, which are ordered by their left edge.
 */
export function nodeAt(tree: FlameTree, depth: number, v: number): number {
  const from = tree.levelOffsets[depth]!;
  const to = tree.levelOffsets[depth + 1]!;
  let lo = from;
  let hi = to - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const node = tree.levelNodes[mid]!;
    if (tree.start[node]! <= v) {
      found = node;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found === -1 || v >= tree.start[found]! + tree.total[found]!) {
    return -1;
  }
  return found;
}

/**
 * Narrowest domain a wheel zoom reaches, as a share of the root's extent. A
 * frame of one part in a million is still several pixels wide at this zoom.
 */
const MIN_DOMAIN_SHARE = 1e-6;

/** Whether two domains match to within a millionth of the wider one. */
export function sameDomain(a: FlameDomain, b: FlameDomain): boolean {
  const tolerance = Math.max(a.x1 - a.x0, b.x1 - b.x0) * 1e-6;
  return Math.abs(a.x0 - b.x0) <= tolerance && Math.abs(a.x1 - b.x1) <= tolerance;
}

/**
 * The domain after scaling `domain`'s width by `factor` around value `at`,
 * which keeps its place on screen. The result stays inside the root's extent
 * and no narrower than {@link MIN_DOMAIN_SHARE} of it.
 */
export function zoomDomain(
  tree: FlameTree,
  domain: FlameDomain,
  at: number,
  factor: number,
): FlameDomain {
  const root = domainOf(tree, tree.root);
  const rootWidth = root.x1 - root.x0;
  const width = domain.x1 - domain.x0;
  const next = Math.min(rootWidth, Math.max(rootWidth * MIN_DOMAIN_SHARE, width * factor));
  return clampDomain(root, at - (at - domain.x0) * (next / width), next);
}

/** The domain moved by `delta` value units, kept inside the root's extent. */
export function panDomain(tree: FlameTree, domain: FlameDomain, delta: number): FlameDomain {
  return clampDomain(domainOf(tree, tree.root), domain.x0 + delta, domain.x1 - domain.x0);
}

function clampDomain(root: FlameDomain, x0: number, width: number): FlameDomain {
  const start = Math.min(Math.max(x0, root.x0), root.x1 - width);
  return { x0: start, x1: start + width };
}

/**
 * The deepest node whose extent covers `domain`: the frame a free zoom is
 * inside of, whose callers draw faded as for a clicked zoom.
 */
export function deepestContaining(tree: FlameTree, domain: FlameDomain): number {
  const tolerance = (domain.x1 - domain.x0) * 1e-9;
  let node = tree.root;
  for (let depth = tree.depth[node]! + 1; depth <= tree.maxDepth; depth++) {
    const next = nodeAt(tree, depth, domain.x0 + tolerance);
    if (next === -1 || tree.start[next]! + tree.total[next]! < domain.x1 - tolerance) {
      break;
    }
    node = next;
  }
  return node;
}

/** Whether `node` is `ancestor` or one of its callees. */
export function contains(tree: FlameTree, ancestor: number, node: number): boolean {
  const position = tree.position[node]!;
  return tree.position[ancestor]! <= position && position < tree.end[ancestor]!;
}

/** Nodes from the root down to `node`, root first. */
export function pathTo(tree: FlameTree, node: number): number[] {
  const path: number[] = [];
  for (let current = node; current !== -1; current = tree.parent[current]!) {
    path.push(current);
  }
  return path.reverse();
}

/**
 * Compiles a search query into a label test: a case-insensitive regular
 * expression, or a case-insensitive substring when the query is not a valid
 * expression (an unbalanced `(` in `operator()(`). `null` for a blank query.
 */
export function compileSearch(query: string): ((label: string) => boolean) | null {
  const trimmed = query.trim();
  if (trimmed === '') {
    return null;
  }
  try {
    const pattern = new RegExp(trimmed, 'i');
    return (label) => pattern.test(label);
  } catch {
    const needle = trimmed.toLowerCase();
    return (label) => label.toLowerCase().includes(needle);
  }
}

/** The frames a search matched, and the value they account for. */
export interface FlameSearchResult {
  /** `1` for each matching node. */
  matches: Uint8Array;
  /** Number of matching nodes. */
  count: number;
  /**
   * Total value of the matching nodes, counting a match nested under another
   * match once, so recursion can't push the share above 100%.
   */
  value: number;
}

/** Runs a compiled search over every node's label, in pre-order. */
export function searchTree(
  tree: FlameTree,
  labelOf: (node: number) => string,
  test: (label: string) => boolean,
): FlameSearchResult {
  const matches = new Uint8Array(tree.size);
  let count = 0;
  let value = 0;
  // Position past the end of the outermost match being walked.
  let coveredUntil = -1;
  for (let p = 0; p < tree.size; p++) {
    const node = tree.order[p]!;
    if (!test(labelOf(node))) {
      continue;
    }
    matches[node] = 1;
    count++;
    if (p >= coveredUntil) {
      value += tree.total[node]!;
      coveredUntil = tree.end[node]!;
    }
  }
  return { matches, count, value };
}

/**
 * CSS `cubic-bezier(0.4, 0, 0.2, 1)`, the easing the treemap zoom uses, solved
 * for `y` at time `t`.
 */
export function easeStandard(t: number): number {
  if (t <= 0) {
    return 0;
  }
  if (t >= 1) {
    return 1;
  }
  const x1 = 0.4;
  const x2 = 0.2;
  const bezier = (s: number, a: number, b: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3;
  // Bisection on x(s) = t; x is monotonic for these control points.
  let lo = 0;
  let hi = 1;
  let s = t;
  for (let i = 0; i < 24; i++) {
    s = (lo + hi) / 2;
    if (bezier(s, x1, x2) < t) {
      lo = s;
    } else {
      hi = s;
    }
  }
  return bezier(s, 0, 1);
}

/** Linear interpolation between two domains. */
export function lerpDomain(from: FlameDomain, to: FlameDomain, t: number): FlameDomain {
  return { x0: from.x0 + (to.x0 - from.x0) * t, x1: from.x1 + (to.x1 - from.x1) * t };
}

/** `value` as a percentage of `of`, or a dash when `of` is zero. */
export function shareOf(value: number, of: number): string {
  return of > 0 ? formatPercent(value / of) : '–';
}

/** A share as a percentage, with more precision for the small ones. */
export function formatPercent(fraction: number): string {
  const percent = fraction * 100;
  if (percent === 0) {
    return '0%';
  }
  if (percent < 0.01) {
    return '<0.01%';
  }
  return `${percent.toFixed(percent < 10 ? 2 : 1)}%`;
}
