import type { ClickHouseSettings } from '@clickhouse/client';
import { lastValueFrom } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { q } from '@noemata/sql/query_node.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../../testing/test_client.ts';
import { isSettingConstraintViolationError } from '../../clickhouse_errors.ts';
import { isChDBEngine } from '../../testing/test_engine.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createClickHouseDriver } from '../create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from '../resources/resource_ledger_store.ts';
import {
  parameterizedRelationOf,
  parameterizedViewOf,
} from '../../testing/clickhouse_view_fixtures.ts';
import {
  renderRollupBackfill,
  renderRollupMaterializedView,
  renderRollupTarget,
} from './rollup_ddl.ts';
import { clickhouseRollupShape, type ClickHouseRollupShape } from './rollup_shape.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const SESSION = 'rollup-mv-evaluation';
const MINUTE = 60_000;

let client: ClickHouseClientLike;
/** Whether the server accepts `enable_analyzer = 0`. */
let analyzerCanBeDisabled: boolean;
const prefix = `mv_eval_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const dropped: string[] = [];

beforeAll(async () => {
  client = createTestClient({ sessionId: SESSION });
  try {
    await client.command({ query: 'SELECT 1 SETTINGS enable_analyzer = 0' });
    analyzerCanBeDisabled = true;
  } catch (error) {
    if (!isSettingConstraintViolationError(error)) {
      throw error;
    }
    analyzerCanBeDisabled = false;
  }
});

/** Removes `enable_analyzer` when the server rejects disabling the analyzer. */
function supported(settings: ClickHouseSettings): ClickHouseSettings {
  if (analyzerCanBeDisabled) {
    return settings;
  }
  const { enable_analyzer: _, ...rest } = settings;
  return rest;
}

afterAll(async () => {
  for (const statement of dropped.reverse()) {
    await client.command({ query: statement });
  }
  await client.close();
});

/** Creates a table or view and drops it after the tests. */
async function create(kind: 'TABLE' | 'VIEW', name: string, statement: string): Promise<void> {
  dropped.push(`DROP ${kind} IF EXISTS ${name}`);
  await client.command({ query: statement });
}

/** Formats a ClickHouse setting value as SQL. */
function literal(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : String(value);
}

function settingsClause(settings: ClickHouseSettings): string {
  return Object.entries(settings)
    .map(([name, value]) => `${name} = ${literal(value)}`)
    .join(', ');
}

/**
 * Runs `query` with `settings` applied to the session rather than the statement.
 */
async function commandUnder(settings: ClickHouseSettings, query: string): Promise<void> {
  if (!isChDBEngine()) {
    await client.command({ query, clickhouse_settings: settings });
    return;
  }
  // chDB keeps command settings on the session until they are reset.
  const names = Object.keys(settings);
  await Promise.all(
    Object.entries(settings).map(([name, value]) =>
      client.command({ query: `SET ${name} = ${literal(value)}` }),
    ),
  );
  try {
    await client.command({ query });
  } finally {
    await Promise.all(names.map((name) => client.command({ query: `SET ${name} = DEFAULT` })));
  }
}

/** Inserts `rows` into `table` with statement-level `settings`. */
async function insertUnder(
  table: string,
  rows: readonly Record<string, unknown>[],
  settings: ClickHouseSettings,
): Promise<void> {
  const all: ClickHouseSettings = { date_time_input_format: 'best_effort', ...settings };
  await client.command({
    query:
      `INSERT INTO ${table} SETTINGS ${settingsClause(all)} FORMAT JSONEachRow\n` +
      rows.map((row) => JSON.stringify(row)).join('\n'),
  });
}

async function values(sql: string): Promise<string[]> {
  const result = await client.query({ query: sql, format: 'JSONEachRow' });
  return (await result.json<{ v: string }>()).map((row) => row.v);
}

/**
 * A setting whose insert value differs from the query value, and an expression
 * whose result depends on that setting.
 */
interface SettingCase {
  setting: string;
  /** The value applied to the insert. */
  inserted: string | number;
  /** The value applied to queries. */
  pinned: string | number;
  row: Record<string, unknown>;
  /** SQL that selects `v` per `tag` from `{source}`. */
  select: string;
}

const SOURCE_COLUMNS =
  'tag String, ts DateTime64(9), ServiceName LowCardinality(String), Region Nullable(String), d Int64';

const ROW = { tag: 'a', ts: '2026-01-01T23:30:00Z', ServiceName: 'Checkout', Region: 'eu', d: 5 };

const CASES: SettingCase[] = [
  {
    setting: 'session_timezone',
    inserted: 'Asia/Tokyo',
    pinned: 'UTC',
    row: ROW,
    select: 'SELECT tag, toString(toHour(toStartOfHour(ts))) AS v FROM {source}',
  },
  {
    setting: 'prefer_column_name_to_alias',
    inserted: 1,
    pinned: 0,
    row: ROW,
    select:
      'SELECT tag, toString(IsCheckout) AS v FROM (SELECT *, lower(ServiceName) AS ServiceName, ' +
      "ServiceName = 'checkout' AS IsCheckout FROM {source})",
  },
  {
    setting: 'enable_analyzer',
    inserted: 0,
    pinned: 1,
    row: ROW,
    select:
      'SELECT tag, ServiceName AS v FROM (SELECT *, lower(ServiceName) AS ServiceName FROM {source})',
  },
  {
    setting: 'cast_keep_nullable',
    inserted: 1,
    pinned: 0,
    row: ROW,
    select: 'SELECT tag, toTypeName(CAST(Region AS String)) AS v FROM {source}',
  },
  {
    setting: 'aggregate_functions_null_for_empty',
    inserted: 1,
    pinned: 0,
    row: ROW,
    select: 'SELECT tag, toString(sumSimpleState(toUInt64(1))) AS v FROM {source} GROUP BY tag',
  },
  {
    setting: 'transform_null_in',
    inserted: 1,
    pinned: 0,
    row: { ...ROW, Region: null },
    select: "SELECT tag, toString(ifNull(Region IN ('eu', NULL), 0)) AS v FROM {source}",
  },
  {
    setting: 'short_circuit_function_evaluation',
    inserted: 'disable',
    pinned: 'enable',
    row: { ...ROW, d: 0 },
    select: 'SELECT tag, toString(if(d = 0, 0, intDiv(10, d))) AS v FROM {source}',
  },
];

/**
 * Compares each query result with values written by a materialized view and a
 * backfill. Each case changes one insert-session setting. The view runs both
 * without and with the pinned value in its query; the backfill uses a pinned
 * `INSERT … SELECT … SETTINGS` clause.
 */
describe('a materialized view under the settings of the insert (ClickHouse behavior)', () => {
  async function evaluate(one: SettingCase, index: number) {
    const name = (part: string) => `${prefix}_case${index}_${part}`;
    const selectFrom = (source: string) => one.select.replaceAll('{source}', source);
    const pinned = `${one.setting} = ${literal(one.pinned)}`;
    await create(
      'TABLE',
      name('rows'),
      `CREATE TABLE ${name('rows')} (${SOURCE_COLUMNS}) ENGINE = MergeTree ORDER BY tag`,
    );
    await insertUnder(name('rows'), [one.row], {});
    const stored = async (kind: 'view' | 'clause'): Promise<string> => {
      await create(
        'TABLE',
        name(`${kind}_src`),
        `CREATE TABLE ${name(`${kind}_src`)} (${SOURCE_COLUMNS}) ENGINE = MergeTree ORDER BY tag`,
      );
      await create(
        'TABLE',
        name(kind),
        `CREATE TABLE ${name(kind)} (tag String, v String) ENGINE = MergeTree ORDER BY tag`,
      );
      await create(
        'VIEW',
        name(`${kind}_mv`),
        `CREATE MATERIALIZED VIEW ${name(`${kind}_mv`)} TO ${name(kind)} AS ` +
          selectFrom(name(`${kind}_src`)) +
          (kind === 'clause' ? ` SETTINGS ${pinned}` : ''),
      );
      try {
        await insertUnder(name(`${kind}_src`), [one.row], { [one.setting]: one.inserted });
      } catch {
        return 'fails';
      }
      return (await values(`SELECT v FROM ${name(kind)}`)).join();
    };
    await create(
      'TABLE',
      name('backfill'),
      `CREATE TABLE ${name('backfill')} (tag String, v String) ENGINE = MergeTree ORDER BY tag`,
    );
    await commandUnder(
      { [one.setting]: one.inserted },
      `INSERT INTO ${name('backfill')} ${selectFrom(name('rows'))} SETTINGS ${pinned}`,
    );
    return {
      query: (await values(`${selectFrom(name('rows'))} SETTINGS ${pinned}`)).join(),
      view: await stored('view'),
      viewWithSettings: await stored('clause'),
      backfill: (await values(`SELECT v FROM ${name('backfill')}`)).join(),
    };
  }

  it('applies view settings during inserts and insert-select settings during backfill', async () => {
    const outcomes: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    for (const [index, one] of CASES.entries()) {
      if (one.setting === 'enable_analyzer' && !analyzerCanBeDisabled) {
        continue;
      }
      outcomes[one.setting] = await evaluate(one, index);
      expected[one.setting] = EXPECTED_OUTCOMES[one.setting];
    }
    expect(outcomes).toEqual(expected);
  });
});

/** Expected query, view, and backfill results for each setting case. */
const EXPECTED_OUTCOMES: Record<string, unknown> = {
  // `ts` has no time zone in its type. `toStartOfHour` returns a value
  // without a zone, so `toHour` uses the session setting.
  session_timezone: { query: '23', view: '8', viewWithSettings: '8', backfill: '23' },
  // This setting resolves ServiceName to the physical column.
  prefer_column_name_to_alias: { query: '1', view: '0', viewWithSettings: '1', backfill: '1' },
  // On the pinned server, materialized-view inserts resolve the alias even
  // with the legacy analyzer selected. The embedded engine reads the source column.
  enable_analyzer: {
    query: 'checkout',
    view: isChDBEngine() ? 'Checkout' : 'checkout',
    viewWithSettings: isChDBEngine() ? 'Checkout' : 'checkout',
    backfill: 'checkout',
  },
  cast_keep_nullable: {
    query: 'String',
    view: 'Nullable(String)',
    viewWithSettings: 'String',
    backfill: 'String',
  },
  // Rewriting to -OrNull breaks `sumSimpleState` and fails the insert.
  aggregate_functions_null_for_empty: {
    query: '1',
    view: 'fails',
    viewWithSettings: '1',
    backfill: '1',
  },
  transform_null_in: { query: '0', view: '1', viewWithSettings: '0', backfill: '0' },
  short_circuit_function_evaluation: {
    query: '0',
    view: 'fails',
    viewWithSettings: 'fails',
    backfill: '0',
  },
};

describe('a dimension alias in the rollup query (ClickHouse behavior)', () => {
  it('replaces the column of the same name that a stored column and the where read', async () => {
    const table = `${prefix}_alias`;
    await create(
      'TABLE',
      table,
      `CREATE TABLE ${table} (tag String, ServiceName LowCardinality(String)) ENGINE = MergeTree ORDER BY tag`,
    );
    await insertUnder(
      table,
      ['Checkout', 'checkout', 'cart'].map((ServiceName, index) => ({
        tag: String(index),
        ServiceName,
      })),
      {},
    );
    // The raw table has one physical `ServiceName` value equal to `checkout`.
    expect(
      await values(
        `SELECT toString(countIf(ServiceName = 'checkout')) AS v FROM ${table} WHERE ServiceName != 'cart'`,
      ),
    ).toEqual(['1']);
    // The rollup query resolves `ServiceName` to the `lower(ServiceName)` alias.
    expect(
      await values(
        `SELECT lower(ServiceName) AS ServiceName, toString(countIf(ServiceName = 'checkout')) AS v ` +
          `FROM ${table} WHERE ServiceName != 'cart' GROUP BY ServiceName`,
      ),
    ).toEqual(['2']);
  });
});

const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
/** The materialized view handles rows at or after this instant; the backfill handles earlier rows. */
const CUTOVER = WINDOW_START + 10 * MINUTE;
const BATCH_MS = 10 * MINUTE;

/** Session settings for insert batches after the cutover. */
const BATCHES: ClickHouseSettings[] = [
  {},
  { prefer_column_name_to_alias: 1 },
  { enable_analyzer: 0 },
  { enable_analyzer: 0, prefer_column_name_to_alias: 1 },
  { compatibility: '23.8' },
  { session_timezone: 'Asia/Tokyo' },
  { cast_keep_nullable: 1 },
  { aggregate_functions_null_for_empty: 1 },
  { transform_null_in: 1 },
];
const WINDOW_END = CUTOVER + BATCHES.length * BATCH_MS;

/** Installer session settings, each different from the query settings. */
const INSTALLER: ClickHouseSettings = {
  enable_analyzer: 0,
  prefer_column_name_to_alias: 1,
  session_timezone: 'Asia/Tokyo',
  cast_keep_nullable: 1,
  aggregate_functions_null_for_empty: 1,
  transform_null_in: 1,
};

/** Mixed-case service names used to test lowering and filtering. */
const SERVICES = ['checkout', 'Checkout', 'CHECKOUT', 'cart', 'Cart', 'frontend', 'Frontend'];

const SCALARS: [string, ScalarFixture][] = [
  ['ServiceName', { title: 'Service', expression: 'lower(ServiceName)' }],
  ['IsCheckout', { title: 'Checkout', expression: "ServiceName = 'checkout'" }],
  ['IsError', { title: 'Error', expression: "StatusCode = 'Error'" }],
  ['CodeClass', { title: 'Code class', expression: 'intDiv(Code, 100)' }],
  ['ZoneType', { title: 'Zone type', expression: 'toTypeName(CAST(Zone AS String))' }],
  ['SeenHour', { title: 'Seen hour', expression: 'toHour(Seen)' }],
  // This scalar reads a MATERIALIZED column omitted by default from `*`.
  ['ServiceZone', { title: 'Service zone', expression: "concat(ServiceName, '/', ZoneKey)" }],
  ['Requests', { title: 'Requests', expression: 'count()' }],
  ['Checkouts', { title: 'Checkouts', expression: 'countIf(IsCheckout)' }],
  ['EuOrUnknown', { title: 'EU or unknown', expression: "countIf(Region IN ('eu', NULL))" }],
];
const DIMENSIONS = [
  'ServiceName',
  'IsCheckout',
  'IsError',
  'CodeClass',
  'ZoneType',
  'SeenHour',
  'ServiceZone',
];
const MEASURES = ['Requests', 'Checkouts', 'EuOrUnknown'];

function timestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

/** Creates one span per service name every 20 seconds in `[fromMs, toMs)`. */
function spans(fromMs: number, toMs: number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const service of SERVICES) {
    let k = 0;
    for (let at = fromMs; at < toMs; at += 20_000) {
      rows.push({
        Timestamp: new Date(at).toISOString(),
        // The inserting session supplies the time zone for this text value.
        Seen: timestamp(at),
        ServiceName: service,
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
        Code: [200, 404, 500][k % 3],
        Region: ['eu', null, 'us', 'eu'][k % 4],
        Zone: 'z1',
        Duration: k,
      });
      k += 1;
    }
  }
  return rows;
}

/**
 * A rollup over a table whose scalar `ServiceName := lower(ServiceName)`
 * shadows a physical column, installed with the ClickHouse renderers under an
 * installer session whose settings differ from the pinned ones, and filled by
 * inserts that each set a setting otherwise.
 */
describe('a rollup under the settings of the insert and the installer (ClickHouse integration)', () => {
  const source = `${prefix}_spans`;
  let shape: ClickHouseRollupShape;
  let view: ParameterizedViewNode;
  let instance: ViewInstanceNode;
  let engine: DBEngine;
  let binding: TableFixture;

  beforeAll(async () => {
    await create(
      'TABLE',
      source,
      `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), Seen DateTime64(9), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Code LowCardinality(UInt16), Region Nullable(String),
        Zone Nullable(String), ZoneKey String MATERIALIZED ifNull(Zone, 'none'), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)
      SETTINGS allow_suspicious_low_cardinality_types = 1`,
    );
    binding = {
      table: source,
      timestamp: q.cached.syntax.expression('Timestamp'),
      where: clickhouseDialect.parseExpressionOrThrow(q.uncached, "ServiceName != 'cart'"),
      scalars: new Map(SCALARS),
    };
    const derived = clickhouseRollupShape({
      namespace: 'noemata_test',
      name: 'by_service_1m',
      rollup: { grain: '1m', dimensions: DIMENSIONS, measures: MEASURES },
      table: parameterizedRelationOf('spans', binding),
    });
    if ('refused' in derived) {
      throw new Error(derived.refused.join('\n'));
    }
    shape = derived.shape;
    dropped.push(`DROP TABLE IF EXISTS ${shape.target}`);
    dropped.push(`DROP VIEW IF EXISTS ${shape.materializedView}`);

    await insertUnder(source, spans(WINDOW_START, CUTOVER), {});
    const installer = supported(INSTALLER);
    await commandUnder(installer, renderRollupTarget(shape).sql);
    await commandUnder(installer, renderRollupMaterializedView(shape).sql(CUTOVER));
    for (const [index, settings] of BATCHES.entries()) {
      const fromMs = CUTOVER + index * BATCH_MS;
      await insertUnder(source, spans(fromMs, fromMs + BATCH_MS), supported(settings));
    }
    await commandUnder(
      installer,
      renderRollupBackfill(shape).sql({ fromMs: WINDOW_START, toMs: CUTOVER }),
    );

    const driver = createClickHouseDriver({
      dispatch: createTestDispatch(client),
      connection: createTestConnection({ sessionId: SESSION }),
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      logger,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      querySettings: null,
    });
    engine = createDBEngine(driver, { logger, cache: { ttl: 1 } });
    view = parameterizedViewOf({ spans: binding });
    instance = await engine.discover(unroutedInstance(view));
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 10, unit: 'minutes' } },
    interval: { value: 10, unit: 'minutes' },
  };

  async function read(query: QueryNode, context = CONTEXT) {
    const plan = engine.plan(engine.compileStatement(instance, query, context), { closed: true });
    const result = await lastValueFrom(engine.execute(plan));
    return {
      rows: result
        .toRecords()
        .map((record) =>
          Object.fromEntries(
            Object.entries(record).map(([key, value]) => [
              key,
              typeof value === 'bigint' ? Number(value) : value,
            ]),
          ),
        ),
    };
  }

  it('stores the measures as the query evaluates them, for the backfill and every batch', async () => {
    const ranges = [
      { fromMs: WINDOW_START, toMs: CUTOVER },
      ...BATCHES.map((_settings, index) => ({
        fromMs: CUTOVER + index * BATCH_MS,
        toMs: CUTOVER + (index + 1) * BATCH_MS,
      })),
    ];
    const stored = await Promise.all(
      ranges.map(async ({ fromMs, toMs }) => {
        const result = await client.query({
          query:
            `SELECT ServiceName, toUInt64(sum(Requests__0)) AS Requests, ` +
            `toUInt64(sum(Checkouts__0)) AS Checkouts, toUInt64(sum(EuOrUnknown__0)) AS EuOrUnknown ` +
            `FROM ${shape.target} ` +
            `WHERE _bucket >= fromUnixTimestamp64Milli(toInt64(${fromMs}), 'UTC') ` +
            `AND _bucket < fromUnixTimestamp64Milli(toInt64(${toMs}), 'UTC') ` +
            `GROUP BY ServiceName ORDER BY ServiceName`,
          format: 'JSONEachRow',
        });
        return (await result.json<Record<string, unknown>>()).map((row) => ({
          ServiceName: row.ServiceName,
          Requests: Number(row.Requests),
          Checkouts: Number(row.Checkouts),
          EuOrUnknown: Number(row.EuOrUnknown),
        }));
      }),
    );
    // Each batch stores lowercase names without `cart`; `IsCheckout` reads the lowercase name.
    const expected = ranges.map(({ fromMs, toMs }) => {
      const kept = spans(fromMs, toMs).filter(
        (row) => String(row.ServiceName).toLowerCase() !== 'cart',
      );
      return ['checkout', 'frontend'].map((service) => {
        const rows = kept.filter((row) => String(row.ServiceName).toLowerCase() === service);
        return {
          ServiceName: service,
          Requests: rows.length,
          Checkouts: service === 'checkout' ? rows.length : 0,
          EuOrUnknown: rows.filter((row) => row.Region === 'eu').length,
        };
      });
    });
    expect(stored).toEqual(expected);
  });

  it('stores every dimension as the query evaluates it', async () => {
    const query = structuredQueryToNode({
      select: [...DIMENSIONS, 'Requests'],
      from: 'spans',
      group_by: DIMENSIONS,
    });
    const raw = await read(query);
    const result = await client.query({
      query:
        `SELECT ${DIMENSIONS.join(', ')}, sum(Requests__0) AS Requests FROM ${shape.target} ` +
        `GROUP BY ${DIMENSIONS.join(', ')}`,
      format: 'JSONEachRow',
    });
    const stored = await result.json<Record<string, unknown>>();
    const tuples = (rows: Record<string, unknown>[]) =>
      rows
        .map((row) => [...DIMENSIONS, 'Requests'].map((name) => String(row[name])).join('|'))
        .sort();
    expect(tuples(stored)).toEqual(tuples(raw.rows));
    expect({
      ZoneType: [...new Set(stored.map((row) => row.ZoneType))],
      ServiceZone: [...new Set(stored.map((row) => row.ServiceZone))].sort(),
    }).toEqual({ ZoneType: ['String'], ServiceZone: ['checkout/z1', 'frontend/z1'] });
  });

  it('stores non-string dimensions over LowCardinality columns without LowCardinality', async () => {
    expect(renderRollupTarget(shape).sql).not.toContain('allow_suspicious_low_cardinality_types');
    const [setting] = await values(
      "SELECT toString(getSetting('allow_suspicious_low_cardinality_types')) AS v",
    );
    const result = await client.query({
      query: `SELECT name, type FROM system.columns WHERE database = currentDatabase() AND table = '${shape.target}' AND name IN (${DIMENSIONS.map((name) => `'${name}'`).join(', ')}) ORDER BY position`,
      format: 'JSONEachRow',
    });
    expect({
      setting,
      columns: Object.fromEntries(
        (await result.json<{ name: string; type: string }>()).map(({ name, type }) => [name, type]),
      ),
    }).toEqual({
      setting: 'false',
      columns: {
        ServiceName: 'LowCardinality(String)',
        IsCheckout: 'UInt8',
        IsError: 'UInt8',
        CodeClass: 'UInt16',
        ZoneType: 'String',
        SeenHour: 'UInt8',
        ServiceZone: 'String',
      },
    });
  });

  it('refuses what the view would evaluate in the time zone of the inserting session', () => {
    const refused = clickhouseRollupShape({
      namespace: 'noemata_test',
      name: 'by_hour_1m',
      rollup: {
        grain: '1m',
        dimensions: ['SeenDay', 'SeenHourStart', 'SeenHour'],
        measures: ['Requests', 'MorningSpans'],
      },
      table: parameterizedRelationOf('spans', {
        ...binding,
        where: clickhouseDialect.parseExpressionOrThrow(
          q.uncached,
          "ServiceName != 'cart' AND timezone() = 'UTC'",
        ),
        scalars: new Map([
          ...SCALARS,
          ['SeenDay', { title: 'Seen day', expression: 'toDate(Seen)' }],
          [
            'SeenHourStart',
            { title: 'Seen hour start', expression: 'toHour(toStartOfHour(Seen))' },
          ],
          [
            'MorningSpans',
            { title: 'Morning spans', expression: 'countIf(toHour(Seen + INTERVAL 9 HOUR) < 12)' },
          ],
        ]),
      }),
    });
    const zone = 'a materialized view evaluates it in the time zone of the inserting session';
    expect(refused).toEqual({
      refused: [
        `scalar SeenDay calls toDate without a time zone argument; ${zone}`,
        `scalar SeenHourStart calls toHour without a time zone argument; ${zone}`,
        `column MorningSpans__0 calls toHour without a time zone argument; ${zone}`,
        "the table's where calls timezone(), which a materialized view evaluates in the inserting session",
      ],
    });
  });
});
