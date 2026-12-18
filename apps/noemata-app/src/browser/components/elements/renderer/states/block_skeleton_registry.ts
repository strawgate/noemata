import type { BlockSkeletonVariant } from './block_skeleton.tsx';

/**
 * Maps a block's base name (the part after `@block/` or `@element/`) to its
 * first-load {@link BlockSkeletonVariant}.
 *
 * Keyed by base name so it resolves whichever form the snapshot carries: a
 * first-load suspended node is typed by its block (`@block/plot`, since the
 * component hasn't produced its element yet), while a settled node is typed by
 * its element (`@element/plot`). Anything unlisted falls back to the neutral
 * `block` shape.
 *
 * This is intentionally eager/static data, not a side-effecting registry: the
 * skeleton must render on the very first paint, before the block's (lazy)
 * component chunk has loaded, so it cannot depend on that module's import.
 */
const VARIANT_BY_BASE: Record<string, BlockSkeletonVariant> = {
  plot: 'chart',
  flamegraph: 'chart',
  treemap: 'chart',
  waffle: 'chart',
  waterfall: 'chart',
  graph: 'chart',
  timeline: 'chart',
  table: 'table',
  stat: 'stat',
  md: 'text',
  text: 'text',
  code: 'text',
};

export function resolveBlockSkeletonVariant(type: string): BlockSkeletonVariant {
  const base = type.replace(/^@(?:block|element)\//, '');
  return VARIANT_BY_BASE[base] ?? 'block';
}
