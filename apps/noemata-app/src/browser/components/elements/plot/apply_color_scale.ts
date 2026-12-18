import * as Plot from '@observablehq/plot';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import { applySchemeOverride } from './chart_scheme_overrides.ts';

/**
 * Build a resolver for Observable Plot's color scale from the given
 * scale options. The returned function maps a domain value to the
 * CSS color string Plot would assign — so legends, treemap cells, and
 * anywhere else colours are computed outside Plot's render path stay
 * consistent with what Plot draws.
 *
 * Pass scale options exactly as you would to `Plot.scale({ color })`:
 * `type`, `domain`, `scheme`, `range`, etc.
 */
export function applyColorScale(
  options: Record<string, unknown>,
): (value: unknown) => string | undefined {
  const scale = Plot.scale({ color: options as Plot.ScaleOptions });
  // Quantitative scales coerce with unary `+`, which throws on the `bigint`
  // Arrow returns for 64-bit integers. An ordinal scale matches the raw value.
  const { type } = scale;
  const quantitative = typeof type === 'string' && !ORDINAL_SCALE_TYPES.has(type);
  return (value) =>
    scale.apply(quantitative && typeof value === 'bigint' ? Number(value) : value) as
      string | undefined;
}

const ORDINAL_SCALE_TYPES = new Set<string>([
  'ordinal',
  'categorical',
  'point',
  'band',
  'identity',
]);

/** Default sequential scheme for an inferred continuous colour channel. */
export const CONTINUOUS_DEFAULT_SCHEME = 'blues';

/**
 * Resolve inferred defaults plus an authored scale to a value → colour lookup.
 *
 * An explicit `range` pins the colours outright — an author may set one, and a
 * shared colour scale resolves to one — so it also drops `scheme`: Plot rejects
 * the two together (`unknown quantitative scheme`) rather than letting the range
 * win. Defaults carry no categorical scheme because Plot's own default already
 * is `observable10`, the ramp the `chart.categorical.*` tokens mirror.
 *
 * When a `colorMode` is given and the resolved scheme has a mode-aware override,
 * the `scheme` key is replaced with an `interpolate` function that ramps from
 * the panel background to a saturated hue, so low values blend into the panel
 * in both light and dark mode.
 *
 * Callers own their miss policy — a hierarchy chart falls back to its muted
 * fill, the waffle maps misses to `null`.
 */
export function makeColorScaleApply(
  defaults: Record<string, unknown>,
  override: object | undefined,
  colorMode: ColorMode,
): (value: unknown) => string | undefined {
  const options: Record<string, unknown> = { ...defaults, ...override };
  if (options.range !== undefined) {
    delete options.scheme;
  }
  applySchemeOverride(options, colorMode);
  return applyColorScale(options);
}
