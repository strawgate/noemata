# `@block/flamegraph`

Draws a folded call tree. The user-facing contract and an example fold query are in `packages/docs/content/docs/pages/blocks/visualization.md`.

## Pipeline

```
from → Table (one row per folded node)
  ↓ buildFlameTree (node_id, parent_id, value, self?)
FlameTree: typed arrays indexed by row (parent, depth, start, total, self, pre-order, subtree end, rows per depth)
  ↓ @element/flamegraph { tree, labels, details?, color?, … }
FlameGraphComponent (apps/noemata-app/.../elements/flamegraph): Canvas 2D
```

- The element carries the table's columns (`labels`, `details`, `color.values`) and the tree; node `i < tree.rowCount` is row `i`. Every consumer reads a cell with `raw(node)` when it draws, hovers, or colours a frame, so no column is copied into a JS array and no per-node objects are built. A search reads every label, so the first search decodes `labels` once with `toArray`, which the column keeps. `buildFlameTree` reads its channels the same way.
- The colour kind comes from the column's Arrow type. A categorical column's distinct readings come from a `GROUP BY` query over the loaded table (`@expr/raw`), which the in-memory engine runs, on a SQL worker for a large table. A numeric column's extent is one pass over its cells, because the engine does not plan `min` and `max`.
- `node_trigger` resolves a link for one frame at a time. The element requests the hovered frame's link with `onLinkNode`, and the reducer returns it as `children.link`. The reducer resolves row 0 on the first render, so headless rendering can report a broken link target before a frame is hovered.
- `buildFlameTree` throws `FlameGraphDataError` for a repeated `node_id`, an unknown `parent_id`, a parent cycle, and a negative or non-numeric value. An unknown parent usually means the query trimmed with `LIMIT` instead of by node value. `FlameRowIndex` matches a `parent_id` to a `node_id` of equal integer value whatever the two columns' integer widths, including above 2^53. It matches binary IDs (UUID, IPv6, FixedString, Int128, UInt128, Int256, UInt256, which Arrow reads as a new `Uint8Array` per cell) by their bytes. A string never matches a number or a binary ID, and errors print binary IDs as hex.
- The block draws at most `limit` nodes, `DEFAULT_FLAMEGRAPH_LIMIT` (500,000) unless authored. `nodeRowsQuery` asks for one row more, and the reducer throws `FlameGraphDataError` before reading a column when that row arrives. The `LIMIT` lands where `from` runs: on the `@expr/query` the block builds over a view table; around an authored tagged query, `@expr/query`, or `@expr/unbound_query`, which composes as a subquery of one statement and hands its `settings`, `timeout`, and `all_columns` to it; and in memory over a context entry, `@expr/get`, or inline data, whose table other blocks may share. Over a fold, ClickHouse still finishes the aggregation; in chDB, a fold of 3.2 million nodes read the same 1.5 million rows with and without the limit, and took 350 ms instead of 1,152 ms with `LIMIT 500001`.
- Children are ordered by total, largest first. `start` is in value units from the root's left edge, so a zoom is a change of the visible value range and nothing is laid out again.

## Renderer

- `drawFlameGraph` walks nodes in pre-order and skips a subtree when its root is under 0.5 px wide, outside the visible range, or beyond the visible rows in the direction the stacks grow. The PR's Storybook measurement reports about 1 ms per redraw for a 40,000-node profile at 1280×800 and DPR 2.
- Labels are cut by glyph count, which is exact for the monospaced theme font and needs no `measureText` per frame.
- Canvas needs concrete colours: `buildFlamePalette` resolves theme references through `createCssColorResolver` once per data or theme change.
- A clicked zoom eases the visible range over 450 ms and saves the previous view. Clicking the zoomed frame again restores that view. A wheel zoom changes the range immediately and fades the callers of the deepest frame that contains it (`use_flame_zoom.ts`).
- Hover is a positioned outline over the canvas, so moving the pointer does not redraw. The pointer handlers sit on the canvas wrapper, so the frame stays hovered while the pointer is on its action button. The hovered frame lives in a `FlameHoverStore` outside React state, and only `FlameHoverLayer` (outline, action button, tooltip) subscribes, so a pointer move does not re-render the toolbar, legend, or menu.
- A refresh follows the zoom's label path from the root into the new tree. It drops the wheel range and click history because row indices can change.
