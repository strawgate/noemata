import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import type { FlameGraphOrientation } from '@noemata/frames-schema/blocks/nodes/blocks/flamegraph/flamegraph_schema.ts';
import type { FlamePalette } from './flame_paint.ts';
import { contains, MIN_FRAME_WIDTH, ROW_HEIGHT, rowTop, type FlameDomain } from './flame_view.ts';

/** Gap left between neighbouring frames and rows, in CSS pixels. */
const FRAME_GAP = 1;
const LABEL_PADDING = 4;
/** Narrowest frame that gets a label: room for padding and two glyphs. */
const MIN_LABEL_WIDTH = 20;
/** Opacity of the callers above the zoomed frame, which only give context. */
const ANCESTOR_ALPHA = 0.55;
export const LABEL_FONT_SIZE = 11;
export const LABEL_FONT_WEIGHT = 500;

export interface FlameDrawInput {
  ctx: CanvasRenderingContext2D;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
  tree: FlameTree;
  domain: FlameDomain;
  /** The zoomed node; its callers draw faded. */
  focus: number;
  orientation: FlameGraphOrientation;
  /** Height of the content box rows are laid out in. */
  boxHeight: number;
  /** Content offset of the canvas's top edge. */
  scrollTop: number;
  labelOf: (node: number) => string;
  palette: FlamePalette;
  /** Search matches, or `null` when no search is active. */
  matches: Uint8Array | null;
  /** Canvas font shorthand for labels. */
  font: string;
  /** Advance of one glyph in {@link font}; labels are monospaced. */
  glyphWidth: number;
}

/**
 * Paints the visible frames. Walks the tree in pre-order and skips a whole
 * subtree when its root is narrower than {@link MIN_FRAME_WIDTH}, outside the
 * domain, or below the visible rows, so the cost follows what is on screen
 * rather than the profile's size.
 */
export function drawFlameGraph(input: FlameDrawInput): void {
  const { ctx, width, height, tree, domain, focus, orientation, boxHeight, scrollTop } = input;
  const { labelOf, palette, matches, font, glyphWidth } = input;
  ctx.clearRect(0, 0, width, height);
  ctx.font = font;
  ctx.textBaseline = 'middle';
  const scale = width / (domain.x1 - domain.x0);

  for (let p = 0; p < tree.size;) {
    const node = tree.order[p]!;
    const left = (tree.start[node]! - domain.x0) * scale;
    const frameWidth = tree.total[node]! * scale;
    if (frameWidth < MIN_FRAME_WIDTH || left + frameWidth <= 0 || left >= width) {
      p = tree.end[node]!;
      continue;
    }
    const top = rowTop(tree.depth[node]!, orientation, boxHeight) - scrollTop;
    // Callees sit on the rows beyond this one, so past the visible edge in the
    // direction the stacks grow nothing more of this subtree can show.
    if (orientation === 'icicle' ? top >= height : top + ROW_HEIGHT <= 0) {
      p = tree.end[node]!;
      continue;
    }
    p++;
    if (top + ROW_HEIGHT <= 0 || top >= height) {
      continue;
    }

    const x = Math.max(0, left);
    const w = Math.min(width, left + frameWidth) - x - FRAME_GAP;
    if (w <= 0) {
      continue;
    }
    const paint =
      matches !== null && matches[node] === 0 ? palette.unmatched : palette.paintOf(node);
    ctx.globalAlpha = node !== focus && contains(tree, node, focus) ? ANCESTOR_ALPHA : 1;
    ctx.fillStyle = paint.fill;
    ctx.fillRect(x, top, w, ROW_HEIGHT - FRAME_GAP);
    if (w >= MIN_LABEL_WIDTH) {
      const text = fitLabel(labelOf(node), w - LABEL_PADDING * 2, glyphWidth);
      if (text !== '') {
        ctx.fillStyle = paint.ink;
        ctx.fillText(text, x + LABEL_PADDING, top + (ROW_HEIGHT - FRAME_GAP) / 2);
      }
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * The longest prefix of `label` that fits `available` pixels, with an
 * ellipsis when cut. Counting glyphs is exact for the monospaced theme font and
 * needs no `measureText` per frame.
 */
export function fitLabel(label: string, available: number, glyphWidth: number): string {
  const capacity = Math.floor(available / glyphWidth);
  if (label.length <= capacity) {
    return label;
  }
  return capacity >= 2 ? `${label.slice(0, capacity - 1)}…` : '';
}
