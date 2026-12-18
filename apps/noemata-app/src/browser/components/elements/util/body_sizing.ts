import { fillHeight } from './fill_height.ts';

/**
 * Preferred body height per viz element — the box its chart fills, and the box
 * its empty state has to keep so an empty block doesn't collapse and reflow the
 * blocks beneath it.
 *
 * Preferred sizes, not floors: see {@link fillHeight}. A definite height lets
 * the body shrink inside a sized container (a reserved grid cell) while still
 * giving a standalone block something to occupy.
 *
 * Declared together because they are only meaningful against each other — a
 * graph needs more room than a sparkline — and as six constants scattered one
 * per component nothing showed when they drifted.
 */
export const BODY_SIZING = {
  arc: fillHeight('200px'),
  flamegraph: fillHeight('360px'),
  graph: fillHeight('420px'),
  plot: fillHeight('200px'),
  /** A spark cell in a table row: the compact 24px minimum a row can hold. */
  plotCompact: fillHeight('24px'),
  treemap: fillHeight('360px'),
  waffle: fillHeight('360px'),
} as const;
