import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import type { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { ViewMeasureScalarNode } from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { clickhouseViewDialect } from '../db/query_compiler/lower_measures.ts';
import { createCollectorTables, type CollectorTable } from './collector_tables.ts';
import { GuidedRows } from './guided_rows.ts';

const REPO = new URL('../../../../../', import.meta.url).pathname;
const INTEGRATIONS = join(REPO, 'packages/integrations');

/** The collector tables the packs read. */
export const PACK_TABLES: readonly CollectorTable[] = [
  'otel_traces',
  'otel_logs',
  'otel_metrics_gauge',
  'otel_metrics_sum',
  'otel_metrics_histogram',
  'otel_profiles',
];

const PACK_TABLE_NAMES: ReadonlySet<string> = new Set(PACK_TABLES);

/** Unique ID assigned to each generated test row. */
export const PACK_ROW = '__row';

/** A distinct pack view table, unscoped, and the alias its frame view exposes it under. */
export interface PackBinding {
  binding: ParameterizedViewRelationNode;
  alias: string;
}

/** The distinct view tables the packs declare over the OTel tables. */
export interface PackBindings {
  /** Number of frames that declare a view. */
  frames: number;
  compileFailures: string[];
  bindings: PackBinding[];
}

function existsDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Returns every `*.frame.json` file under an integration pack's `frames` directory. */
function frameFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (entry.endsWith('.frame.json')) {
        files.push(path);
      }
    }
  };
  for (const pack of readdirSync(INTEGRATIONS)) {
    const frames = join(INTEGRATIONS, pack, 'frames');
    if (statSync(join(INTEGRATIONS, pack)).isDirectory() && existsDir(frames)) {
      walk(frames);
    }
  }
  return files.sort();
}

/** Loads the frame document named by a pack import. */
function packDocument(name: string): MergedDocument<'frame_definition'> {
  const match = /^@([^/]+)\/(.+)$/.exec(name);
  if (match === null) {
    throw new Error(`not a pack frame: ${name}`);
  }
  const [, pack, rest] = match;
  // The core pack keeps its `@core` frames beside its `+` layer, not under `frames`.
  const base =
    pack === 'core'
      ? join(INTEGRATIONS, 'core', '@core', rest!)
      : join(INTEGRATIONS, pack!, 'frames', rest!);
  // A `<name>.frame.json` beside a `<name>/` folder of its own files is the frame.
  const path = existsSync(`${base}.frame.json`)
    ? `${base}.frame.json`
    : join(base, 'index.frame.json');
  return MergedDocument.fromText(frameDocumentKind, readFileSync(path, 'utf8'), {
    path: `@frames/@${pack}/${rest}.frame.json`,
    cached: testInterning.cached,
  });
}

/** Compiles each pack frame with a view and returns the distinct view tables over OTel tables. */
export async function packBindings(): Promise<PackBindings> {
  const result: PackBindings = { frames: 0, compileFailures: [], bindings: [] };
  const seen = new Set<string>();
  // One parse and one view per imported frame, so shared imports build once.
  const views = new FrameViews(async (name: string) => packDocument(name), clickhouseViewDialect);
  for (const file of frameFiles()) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('"view"')) {
      continue;
    }
    result.frames += 1;
    const rel = file.slice(INTEGRATIONS.length + 1).replace('/frames/', '/');
    let view: ViewNode;
    try {
      const document = MergedDocument.fromText(frameDocumentKind, text, {
        path: `@frames/@${rel}`,
        cached: testInterning.cached,
      });
      view = await views.view(document);
    } catch (error) {
      result.compileFailures.push(`${rel}: ${String(error).slice(0, 160)}`);
      continue;
    }
    for (const [alias, table] of view.relations) {
      if (!PACK_TABLE_NAMES.has(table.table)) {
        continue;
      }
      const binding = ParameterizedViewRelationNode.over(alias, table, UNSCOPED);
      const key = JSON.stringify({
        table: binding.table,
        where: binding.where === undefined ? null : clickhouseDialect.render(binding.where).sql,
        scalars: [...binding.scalars].map(([name, scalar]) => [
          name,
          scalar instanceof ViewMeasureScalarNode ? 'measure' : scalar.expression,
        ]),
      });
      if (!seen.has(key)) {
        seen.add(key);
        result.bindings.push({ binding, alias });
      }
    }
  }
  return result;
}

/** The columns of the pack tables of one database. */
export interface PackTableColumns {
  /** Each table's columns and their types, including {@link PACK_ROW}. */
  columns: Map<string, Map<string, string>>;
  /** Each table's `MATERIALIZED` columns and their expressions. */
  materialized: Map<string, Map<string, string>>;
}

/**
 * Creates the {@link PACK_TABLES} in `database` from the `@opentelemetry`
 * pack's declarations, without an owner comment and each with a
 * {@link PACK_ROW} column.
 */
export async function createPackTables(
  client: ClickHouseClientLike,
  database: string,
  signal: AbortSignal,
): Promise<PackTableColumns> {
  const columns = new Map<string, Map<string, string>>();
  const materialized = new Map<string, Map<string, string>>();
  await createCollectorTables(client, {
    database,
    owner: null,
    engine: 'MergeTree',
    tables: PACK_TABLES,
    signal,
  });
  for (const table of PACK_TABLES) {
    await client.command({
      query: `ALTER TABLE ${database}.${table} ADD COLUMN ${PACK_ROW} UInt64`,
    });
    const described = await (
      await client.query({ query: `DESCRIBE TABLE ${database}.${table}`, format: 'JSONEachRow' })
    ).json<{ name: string; type: string; default_type: string; default_expression: string }>();
    columns.set(table, new Map(described.map(({ name, type }) => [name, type])));
    materialized.set(
      table,
      new Map(
        described
          .filter((column) => column.default_type === 'MATERIALIZED')
          .map((column) => [column.name, column.default_expression]),
      ),
    );
  }
  return { columns, materialized };
}

/** What {@link insertPackRows} generates rows from. */
export interface PackRowGuides {
  /** Expressions over the table's physical columns whose values the rows vary. */
  expressions: readonly string[];
  /** Predicates over the table's physical columns that some rows satisfy. */
  wheres: readonly string[];
  random: () => number;
  /** Number of baseline rows generated from random values. */
  randomRows: number;
  /** Rows generated for each predicate. */
  rowsPerWhere: number;
  /** Rows generated for each expression. */
  rowsPerExpression: number;
}

/** Inserts generated rows into `table` of `database` and returns their number. */
export async function insertPackRows(
  client: ClickHouseClientLike,
  database: string,
  table: string,
  { columns, materialized }: PackTableColumns,
  guides: PackRowGuides,
): Promise<number> {
  const generated = new GuidedRows(
    new Map(
      [...columns.get(table)!].filter(
        ([name]) => name !== PACK_ROW && !materialized.get(table)!.has(name),
      ),
    ),
    materialized.get(table)!,
    guides.random,
  );
  for (const sql of new Set(guides.expressions)) {
    generated.add(sql, false);
  }
  for (const sql of new Set(guides.wheres)) {
    generated.add(sql, true);
  }
  const rows = [
    ...Array.from({ length: guides.randomRows }, () => generated.row()),
    ...generated.guided(guides.rowsPerWhere, guides.rowsPerExpression),
  ].map((row, i) => ({ ...row, [PACK_ROW]: i }));
  for (let i = 0; i < rows.length; i += 2_000) {
    await client.insert({
      table: `${database}.${table}`,
      values: rows.slice(i, i + 2_000),
      format: 'JSONEachRow',
      clickhouse_settings: { input_format_skip_unknown_fields: 1 },
    });
  }
  return rows.length;
}

/** A deterministic generator of numbers in `[0, 1)`. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}
