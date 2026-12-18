import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { SeriesChecks } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import { uniqueTestPrefix } from '../testing/unique_test_prefix.ts';
import { parameterizedViewOf } from '../testing/clickhouse_view_fixtures.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';

const base = Date.UTC(2026, 0, 1);

describe('cumulative series diagnostics', () => {
  const table = uniqueTestPrefix('series_checks');
  const lifetime = new AbortController();
  let client: ClickHouseClientLike;
  let engine: DBEngine;
  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${table} (
      CaseName String, Host String, Time DateTime64(3, 'UTC'), Epoch UInt64, Value UInt64,
      Buckets Array(UInt64), Bounds Array(Float64)
    ) ENGINE = MergeTree ORDER BY (CaseName, Time)`,
      abort_signal: lifetime.signal,
    });
    const sample = (
      CaseName: string,
      second: number,
      Value: number | string,
      Host = 'a',
      Epoch = 1,
      Buckets = [1, 2],
      Bounds = [1],
    ) => ({
      CaseName,
      Host,
      Time: new Date(base + second * 1000).toISOString().replace('T', ' ').slice(0, -1),
      Value,
      Epoch,
      Buckets,
      Bounds,
    });
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: [
        sample('interleaved', 0, 100),
        sample('interleaved', 30, 5000, 'b'),
        sample('interleaved', 60, 160),
        sample('interleaved', 90, 5040, 'b'),
        sample('epoch', 0, 100),
        sample('epoch', 30, 5, 'a', 2),
        sample('duplicates', 0, 10),
        sample('duplicates', 0, 10),
        sample('duplicates', 30, 20),
        sample('conflicts', 0, 100),
        sample('conflicts', 0, 10),
        sample('conflicts', 30, 20),
        sample('precision', 0, '9007199254740993'),
        sample('precision', 30, '9007199254740992'),
        sample('histogram', 0, 1, 'a', 1, [10, 20]),
        sample('histogram', 30, 1, 'a', 1, [9, 30]),
        sample('ladder', 0, 1, 'a', 1, [10, 20]),
        sample('ladder', 30, 1, 'a', 1, [1, 2, 3], [1, 2]),
        sample('single', 0, 100),
        sample('hist_sum', 0, 100, 'a', 1, [10, 20]),
        sample('hist_sum', 30, 5, 'a', 1, [11, 21]),
      ],
    });
    engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      querySettings: null,
      requestTimeoutSeconds: null,
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger: new ServerLoggerProvider({ level: 'error' }).get(),
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
  });
  afterAll(async () => {
    try {
      await client.command({
        query: `DROP TABLE IF EXISTS ${table}`,
        abort_signal: lifetime.signal,
      });
    } finally {
      lifetime.abort();
      await client.close();
    }
  });

  async function check(
    caseName: string,
    options: {
      identity?: string[];
      timestamp?: string;
      epoch?: boolean | string;
      histogram?: boolean;
      nullable?: boolean;
      monotonic?: boolean;
      value?: string;
      delta?: boolean;
      where?: string;
      start?: number;
      checks?: SeriesChecks;
      name?: string;
      signal?: AbortSignal;
    } = {},
  ) {
    const name = options.name ?? 'Increase';
    const measure: ScalarFixture = {
      title: name,
      measure: testMeasure(
        options.histogram
          ? {
              distribution: {
                buckets: 'Buckets',
                bounds: 'Bounds',
                sum: 'Reading',
                temporality: 'cumulative',
              },
            }
          : {
              counter: {
                value: options.value ?? 'Reading',
                ...(options.nullable === undefined ? {} : { nullable: options.nullable }),
                ...(options.monotonic === undefined ? {} : { monotonic: options.monotonic }),
                temporality: options.delta ? 'delta' : 'cumulative',
                ...(options.where === undefined ? {} : { where: options.where }),
              },
            },
      ),
    };
    const binding: TableFixture = {
      table,
      timestamp: q.uncached.syntax.expression(options.timestamp ?? 'Time'),
      timeseries: {
        identity: (options.identity ?? ['Host']).map((text) => q.uncached.syntax.expression(text)),
        ...(options.epoch === false
          ? {}
          : {
              accumulationStart: q.uncached.syntax.expression(
                typeof options.epoch === 'string' ? options.epoch : 'Epoch',
              ),
            }),
      },
      where: q.uncached.binary(
        q.uncached.ident('CaseName'),
        { equal: {} },
        q.uncached.param('case', caseName, 'string'),
      ),
      scalars: new Map<string, ScalarFixture>([
        ['Reading', { title: 'Reading', expression: 'Value' }],
        [name, measure],
      ]),
    };
    const instance = parameterizedViewOf({ metrics: binding });
    return engine
      .metadata(await engine.discover(unroutedInstance(instance)))
      .checkSeries('metrics', {
        timerange: { start: options.start ?? base, end: base + 120_000 },
        signal: options.signal ?? lifetime.signal,
        checks: options.checks ?? new Map(),
      });
  }

  it('detects merged hosts and accepts the complete identity', async () => {
    expect(await check('interleaved')).toEqual([]);
    expect(await check('interleaved', { identity: ['CaseName'] })).toEqual([
      { measure: 'Increase', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
  });
  it('partitions by epoch and diagnoses epoch-free resets', async () => {
    expect(await check('epoch')).toEqual([]);
    expect(await check('epoch', { epoch: false })).toEqual([
      { measure: 'Increase', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
  });
  it.each([
    { timestamp: 'toDateTime64(Time, 3)' },
    { identity: ["concat(Host, '.series')"] },
    { epoch: 'toDateTime64(Epoch, 3)' },
    { identity: ['metrics.Host'], epoch: 'metrics.Epoch' },
  ])('evaluates series metadata expressions: %j', async (options) => {
    expect(await check('interleaved', options)).toEqual([]);
    expect(await check('epoch', options)).toEqual([]);
    expect(await check('precision', options)).toEqual([
      { measure: 'Increase', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
  });
  it('collapses duplicates and reports ambiguous timestamps without ordering them', async () => {
    expect(await check('duplicates')).toEqual([]);
    expect(await check('conflicts')).toEqual([
      {
        measure: 'Increase',
        message: expect.stringContaining('1 series timestamps contain conflicting'),
      },
    ]);
  });
  it('preserves integer precision above 2^53', async () => {
    expect(await check('precision')).toEqual([
      { measure: 'Increase', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
  });
  it('checks individual histogram buckets and avoids comparing different ladders', async () => {
    expect(await check('histogram', { histogram: true })).toEqual([
      { measure: 'Increase', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
    expect(await check('ladder', { histogram: true })).toEqual([]);
    expect(await check('hist_sum', { histogram: true })).toEqual([]);
  });
  it('honors the window and measure predicate before comparing samples', async () => {
    expect(await check('interleaved', { identity: ['CaseName'], where: "Host = 'a'" })).toEqual([]);
    expect(await check('interleaved', { identity: ['CaseName'], start: base + 60_000 })).toEqual(
      [],
    );
  });
  it('reports empty windows and excludes delta measures', async () => {
    expect(await check('missing')).toEqual([
      { measure: 'Increase', message: expect.stringContaining('No measure samples') },
    ]);
    expect(await check('epoch', { delta: true })).toEqual([]);
    expect(await check('single')).toEqual([]);
  });
  it('checks non-null contracts on the value expression for both temporalities', async () => {
    for (const delta of [false, true]) {
      const options = { delta, nullable: false, value: 'nullIf(Value, 10)' };
      expect(await check('duplicates', options)).toEqual([
        {
          measure: 'Increase',
          message: '1 series timestamps contain NULL values, contradicting nullable: false.',
        },
      ]);
      expect(await check('duplicates', { ...options, where: 'Value != 10' })).toEqual([]);
    }
  });
  it('applies each declaration to shared sample counts', async () => {
    const checks: SeriesChecks = new Map();
    await check('duplicates', { checks, value: 'nullIf(Value, 10)' });
    expect(
      await check('duplicates', { checks, value: 'nullIf(Value, 10)', nullable: false }),
    ).toEqual([
      { measure: 'Increase', message: expect.stringContaining('contradicting nullable: false') },
    ]);
    expect(checks.size).toBe(1);
    expect(await check('precision', { monotonic: true })).toEqual([
      { measure: 'Increase', message: expect.stringContaining('contradicts monotonic: true') },
    ]);
  });
  it('shares reads without carrying another measure name into diagnostics', async () => {
    const checks: SeriesChecks = new Map();
    await check('precision', { checks });
    expect(await check('precision', { checks, name: 'Renamed' })).toEqual([
      { measure: 'Renamed', message: expect.stringContaining('1 cumulative samples decrease') },
    ]);
    expect(checks.size).toBe(1);
  });
  it('reports rejected reads as inconclusive and propagates cancellation', async () => {
    const query = vi.spyOn(engine, 'query').mockRejectedValue(new Error('query timed out'));
    try {
      expect(await check('precision')).toEqual([
        { measure: 'Increase', message: 'Series check inconclusive: query timed out' },
      ]);
      await expect(
        check('precision', { signal: AbortSignal.abort(new Error('cancelled')) }),
      ).rejects.toThrow('cancelled');
    } finally {
      query.mockRestore();
    }
  });
  it('does not reuse diagnostics across bound filters or time windows', async () => {
    const checks: SeriesChecks = new Map();
    await check('precision', { checks });
    expect(await check('duplicates', { checks })).toEqual([]);
    expect(await check('precision', { checks, start: base + 30_000 })).toEqual([]);
    expect(checks.size).toBe(3);
  });
});
