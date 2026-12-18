import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import type { ElementFlameGraphInput } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flamegraph_element.ts';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import { buildChannelColorScale } from '../util/channel_color_scale.ts';
import { pickInk } from '../util/contrast_text.ts';
import type { LegendEntry } from '../util/legend_strip.tsx';
import { tokenToCSSVar } from '../util/resolve_color_token.ts';

/** A frame's fill and the ink of its label, as concrete colours a canvas accepts. */
export interface Paint {
  fill: string;
  ink: string;
}

/** Every colour the flame graph draws with, resolved once per data or theme change. */
export interface FlamePalette {
  paintOf: (node: number) => Paint;
  /** A frame the search did not match. */
  unmatched: Paint;
  /** The outline of the hovered frame. */
  outline: string;
  /** Swatches for the `color` channel; empty without one. */
  legend: LegendEntry[];
  /**
   * The frame's colour as the legend and tooltip swatch spell it: a theme
   * reference where the scale returned one.
   */
  swatchOf: (node: number) => string;
}

/** Hue steps of the default palette, from red (0°) to yellow (44°). */
const WARM_HUES = 12;
const WARM_HUE_RANGE = 44;
/** Lightness steps, so neighbouring frames of one hue still separate. */
const WARM_SHADES = 4;

/**
 * The default fills when no `color` column is authored: warm hues keyed by a
 * hash of the label, as in Brendan Gregg's flame graphs, so a function keeps
 * its colour across zooms, refreshes and panels. Light mode uses pale tones
 * under the page's dark ink; dark mode uses deep tones under its light ink.
 */
function warmFill(hue: number, shade: number, colorMode: ColorMode): string {
  const h = (hue / (WARM_HUES - 1)) * WARM_HUE_RANGE;
  return colorMode === 'dark'
    ? `hsl(${h.toFixed(1)} 52% ${36 + shade * 3}%)`
    : `hsl(${h.toFixed(1)} 80% ${70 + shade * 3}%)`;
}

/** FNV-1a over the label's UTF-16 code units. */
function hashLabel(label: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    hash ^= label.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface BuildFlamePaletteOptions {
  tree: FlameTree;
  labelOf: (node: number) => string;
  color: ElementFlameGraphInput['color'];
  colorMode: ColorMode;
  /** Resolves theme references to concrete colours in the chart's cascade. */
  resolve: (color: string) => string | null;
}

export function buildFlamePalette({
  tree,
  labelOf,
  color,
  colorMode,
  resolve: resolveTheme,
}: BuildFlamePaletteOptions): FlamePalette {
  // A scale's output is usually already concrete; only theme references need
  // the DOM probe behind `resolveTheme`.
  const resolve = (css: string) =>
    css.startsWith('#') || css.startsWith('rgb') ? css : resolveTheme(css);
  const fg = resolve(tokenToCSSVar('fg')) ?? '#000000';
  const bg = resolve(tokenToCSSVar('bg')) ?? '#ffffff';
  const mutedFill = tokenToCSSVar('bg.muted');
  const unmatched: Paint = {
    fill: resolve(mutedFill) ?? bg,
    ink: resolve(tokenToCSSVar('fg.subtle')) ?? fg,
  };
  const neutral: Paint = { fill: resolve(tokenToCSSVar('bg.emphasized')) ?? bg, ink: fg };
  // Every frame's paint is picked once here: `paints[paintIndex[node]]`.
  const paints: Paint[] = [];
  const swatches: string[] = [];
  const paintIndex = new Uint32Array(tree.size);
  const palette = (legend: LegendEntry[]): FlamePalette => ({
    paintOf: (node) => paints[paintIndex[node]!]!,
    unmatched,
    outline: fg,
    legend,
    swatchOf: (node) => swatches[paintIndex[node]!]!,
  });

  if (color === undefined) {
    for (let hue = 0; hue < WARM_HUES; hue++) {
      for (let shade = 0; shade < WARM_SHADES; shade++) {
        const fill = warmFill(hue, shade, colorMode);
        paints.push({ fill, ink: fg });
        swatches.push(fill);
      }
    }
    for (let node = 0; node < tree.size; node++) {
      const hash = hashLabel(labelOf(node));
      paintIndex[node] = (hash % WARM_HUES) * WARM_SHADES + ((hash >>> 8) % WARM_SHADES);
    }
    if (tree.syntheticRoot) {
      paintIndex[tree.root] = paints.push(neutral) - 1;
      swatches.push(neutral.fill);
    }
    return palette([]);
  }

  const { values, readings, channel } = color;
  const scale = buildChannelColorScale({
    readings,
    kind: channel.kind,
    scale: channel.scale,
    format: channel.format,
    fallback: mutedFill,
    colorMode,
  });
  const inks = { fg, bg };
  const byCss = new Map<string, number>();
  const byReading = new Map<unknown, number>();
  let neutralIndex = -1;
  const paintOfCss = (css: string | null): number => {
    if (css === null) {
      if (neutralIndex === -1) {
        neutralIndex = paints.push(neutral) - 1;
        swatches.push(neutral.fill);
      }
      return neutralIndex;
    }
    let index = byCss.get(css);
    if (index === undefined) {
      const fill = resolve(css) ?? unmatched.fill;
      index = paints.push({ fill, ink: pickInk(fill, inks, resolve) }) - 1;
      swatches.push(css);
      byCss.set(css, index);
    }
    return index;
  };
  for (let node = 0; node < tree.size; node++) {
    const reading = node < tree.rowCount ? values.raw(node) : null;
    let index = byReading.get(reading);
    if (index === undefined) {
      index =
        reading === null || reading === undefined
          ? paintOfCss(null)
          : paintOfCss(scale.apply(reading));
      byReading.set(reading, index);
    }
    paintIndex[node] = index;
  }
  // A palette lists every entry it knows; the key shows the ones this profile has.
  const present = new Set(readings.map(String));
  return palette(
    channel.kind === 'categorical'
      ? scale.legend.filter((entry) => present.has(entry.label))
      : scale.legend,
  );
}
