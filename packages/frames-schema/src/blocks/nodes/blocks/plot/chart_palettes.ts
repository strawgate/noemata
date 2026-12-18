import { DB_CACHE_STATES } from '@noemata/telemetry/semconv';
import { ts, type Schema } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { BlockPlotPaletteError } from './chart_palette_errors.ts';

/**
 * The named semantic chart palettes. Each palette is a **keyed, ordered** set of
 * entries: colours are matched to a colour scale's `domain` values by entry
 * name (not position), and when the scale authors no `domain` the palette's
 * entry order becomes it. Palettes exist only on a colour *scale* — a mark's
 * `color` picks the value that determines the colour, nothing more.
 *
 * Entry names mirror the **source enum** where the field has one, so the
 * palette matches the raw column: `outcome` is OTel's `StatusCode` verbatim,
 * capitalisation included. Where the field is free-form — `SeverityText` is,
 * by spec — the entries are its normalized form and the domain has to be
 * normalized to match. The colour values live in the design system
 * (`packages/ui/src/chart_colors.ts`, `colors.chart.*` semantic tokens);
 * frames only carries the vocabulary and resolves entries to the tokens'
 * CSS variables, so light/dark values stay a theme concern.
 */
export const CHART_PALETTES = {
  /** OTel log severities, most severe first. */
  severity: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'unspecified'],
  /** OTel span status — the `StatusCode` enum verbatim. */
  outcome: ['Unset', 'Ok', 'Error'],
  /** OTel signal types. */
  signal: ['logs', 'metrics', 'traces'],
  /** HTTP status classes. */
  http_status: ['1xx', '2xx', '3xx', '4xx', '5xx'],
  /**
   * How a read was served (`noemata.db.cache`), costliest first. `miss` and
   * `bypass` ran a query; `shared` joined one already in flight, `hit` replayed
   * a completed one, `memory` never left the process.
   */
  cache: DB_CACHE_STATES,
  /**
   * Chart annotation severity — the vocabulary a `@block/plot` `annotations`
   * entry picks from. Alert-level severities plus `ok` (recovery) and
   * `neutral` (deploys, config changes with no severity of their own). Kept
   * distinct from `severity` (OTel log levels) because the two vocabularies
   * carry different values and different meanings.
   */
  annotation_severity: ['critical', 'warning', 'ok', 'info', 'neutral'],
  /**
   * OTel `profile.frame.type` values, plus `unsymbolized` for a frame the query
   * could not resolve to a function. Kernel and native code first, then the
   * language runtimes.
   */
  profile_frame_type: [
    'kernel',
    'native',
    'go',
    'rust',
    'cuda',
    'jvm',
    'dotnet',
    'cpython',
    'v8js',
    'php',
    'ruby',
    'perl',
    'beam',
    'luajit',
    'unsymbolized',
  ],
} as const satisfies Record<string, readonly string[]>;

export type ChartPaletteName = keyof typeof CHART_PALETTES;

const chartPaletteNames = Object.keys(CHART_PALETTES) as ChartPaletteName[];

/**
 * Maps data values to palette entries: `{ "resolved": "ok" }` colours
 * `resolved` with the `ok` entry. Alias keys must not be palette entry names,
 * and alias values must name palette entries.
 */
export type ChartPaletteAliases = Record<string, string>;

/**
 * A colour scale range naming a semantic palette instead of listing colours.
 * `aliases` lets the data keep its own vocabulary for some entries.
 */
export type ChartPaletteRef = { palette: ChartPaletteName; aliases?: ChartPaletteAliases };

/**
 * Builds schema conditions that restrict alias targets to the entries of the
 * selected palette, allowing editors to complete the target values.
 */
export function paletteAliasTargetRequirements(
  nameKey: string,
  palettes: readonly ChartPaletteName[],
): Schema<unknown>[] {
  return palettes.map(
    (palette) =>
      ts.ifThenElse(
        ts.object({ [nameKey]: ts.string(palette) }, { required: [nameKey] }),
        ts.object({
          aliases: ts.object({}, { additionalProperties: ts.string([...CHART_PALETTES[palette]]) }),
        }),
        ts.object({}),
      ) as Schema<unknown>,
  );
}

export const chartPaletteAliasesSchema: Schema<ChartPaletteAliases> = ts.object(
  {},
  { additionalProperties: ts.string() },
);

export const chartPaletteRefSchema = ts.exact<ChartPaletteRef>()(
  blocksDocument.def(
    'ChartPaletteRef',
    ts.allOf([
      ts.object(
        { palette: ts.string(chartPaletteNames), aliases: chartPaletteAliasesSchema },
        { required: ['palette'], additionalProperties: false },
      ),
      ...paletteAliasTargetRequirements('palette', chartPaletteNames),
    ]),
  ),
);

export function isChartPaletteRef(value: unknown): value is ChartPaletteRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    'palette' in value &&
    (value as ChartPaletteRef).palette in CHART_PALETTES
  );
}

/**
 * The CSS variable a palette entry resolves to at render time. The variable
 * names follow Chakra's token flattening (`colors.chart.severity.fatal` →
 * `--chakra-colors-chart-severity-fatal`); the app-side contract test pins
 * this derivation against the real design system.
 */
export function chartPaletteEntryValue(palette: ChartPaletteName, entry: string): string {
  // Entry names mirror their source enum, which may be capitalised (`Ok`);
  // Chakra's token flattening is lower-case, so the variable name folds.
  return `var(--chakra-colors-chart-${palette}-${entry.toLowerCase()})`;
}

function quotedList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/**
 * Returns an alias validation error, or `undefined` when all aliases are valid
 * for the palette.
 */
export function describePaletteAliasError(
  palette: ChartPaletteName,
  aliases: ChartPaletteAliases,
): string | undefined {
  const entries: readonly string[] = CHART_PALETTES[palette];
  const shadowing = Object.keys(aliases).filter((alias) => entries.includes(alias));
  if (shadowing.length > 0) {
    return `Palette '${palette}' already defines ${quotedList(shadowing)}, so ${shadowing.length === 1 ? 'it' : 'they'} cannot be an alias.`;
  }
  const badTargets = Object.entries(aliases).filter(([, target]) => !entries.includes(target));
  if (badTargets.length > 0) {
    return (
      `Palette '${palette}' has no entry ${quotedList(badTargets.map(([, target]) => target))} ` +
      `for alias ${quotedList(badTargets.map(([alias]) => alias))} (it defines ${quotedList(entries)}).`
    );
  }
  return undefined;
}

/**
 * Returns the palette entry that supplies `value`'s colour, or `undefined` if
 * `value` is neither an entry nor an alias.
 */
function paletteEntryFor(
  entries: readonly string[],
  aliases: ChartPaletteAliases,
  value: string,
): string | undefined {
  if (Object.hasOwn(aliases, value)) {
    return aliases[value];
  }
  return entries.includes(value) ? value : undefined;
}

/**
 * Returns the palette's entry order, replacing each aliased entry with its
 * aliases in authored order.
 */
function aliasedPaletteDomain(entries: readonly string[], aliases: ChartPaletteAliases): string[] {
  const aliasesByEntry = Map.groupBy(Object.entries(aliases), ([, target]) => target);
  return entries.flatMap((entry) => aliasesByEntry.get(entry)?.map(([alias]) => alias) ?? [entry]);
}

/**
 * Resolves a `range: { palette }` to a concrete domain and colour range. Each
 * domain value uses its alias target's colour or the colour of the matching
 * entry. An omitted domain uses palette order, replacing aliased entries with
 * their aliases.
 *
 * **Author a `domain` only to deliberately restrict or reorder the series.** It
 * is a second copy of the vocabulary, and unlike an unknown value (which throws
 * below) an entry the palette gains later is simply missing from it — Plot drops
 * that series with no error. Omitting it keeps the scale in step with the palette.
 *
 * **The domain must already be normalized.** A palette is a semantic mapping,
 * so a value it doesn't define is an authoring error, not a colour to invent —
 * and the raw OTel fields are not normalized: `SeverityText` is free-form by
 * spec (the normative field is `SeverityNumber`), arriving mixed-case and
 * aliased (`WARNING`, `crit`). Normalize in SQL, the way the view scalars
 * already do, and this resolves. Plot would instead treat an unmatched value as
 * `unknown` and drop that datum from the render entirely — a series that
 * silently vanishes hides the mistake, so this throws.
 */
export function resolveChartPaletteRange(
  ref: ChartPaletteRef,
  domain: (string | number)[] | undefined,
): { domain: string[]; range: string[] } {
  const entries: readonly string[] = CHART_PALETTES[ref.palette];
  const aliases = ref.aliases ?? {};
  const aliasError = describePaletteAliasError(ref.palette, aliases);
  if (aliasError !== undefined) {
    throw new BlockPlotPaletteError(aliasError);
  }
  const resolvedDomain =
    domain === undefined ? aliasedPaletteDomain(entries, aliases) : domain.map(String);
  const range: string[] = [];
  const unknown: string[] = [];
  for (const value of resolvedDomain) {
    const entry = paletteEntryFor(entries, aliases, value);
    if (entry === undefined) {
      unknown.push(value);
    } else {
      range.push(chartPaletteEntryValue(ref.palette, entry));
    }
  }
  if (unknown.length > 0) {
    const aliasNames = Object.keys(aliases);
    throw new BlockPlotPaletteError(
      `Colour palette '${ref.palette}' has no entry for ${quotedList(unknown)} ` +
        `(it defines ${quotedList(entries)}` +
        (aliasNames.length > 0 ? ` and aliases ${quotedList(aliasNames)}` : '') +
        '). A palette matches its domain exactly, so normalize the domain in SQL, ' +
        'e.g. lower(SeverityText), or map other names onto entries with `aliases`.',
    );
  }
  return { domain: resolvedDomain, range };
}
