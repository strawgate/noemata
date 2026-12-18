import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileView } from '@noemata/frames/shared/testing/compile_view.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { orderByAllSort } from '@noemata/sql/order_by_all.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

describe('required source columns (ClickHouse integration)', () => {
  const table = `source_columns_${randomUUID().replaceAll('-', '')}`;
  const lookup = `${table}_lookup`;
  let client: ClickHouseClientLike;

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'source-columns' });
    await Promise.all([
      client.command({
        query: `CREATE TABLE ${table} (
      Host String, Time UInt64, Source UInt64, Bias UInt64,
      metrics Map(String, UInt64),
      Value UInt64 ALIAS metrics['Value'],
      Hidden UInt64 MATERIALIZED Source * 10
    ) ENGINE = Memory`,
      }),
      client.command({ query: `CREATE TABLE ${lookup} (Source UInt64) ENGINE = Memory` }),
    ]);
    await Promise.all([
      client.insert({
        table,
        values: [
          { Host: 'a', Time: 1, Source: 2, Bias: 1, metrics: { Value: 5 } },
          { Host: 'a', Time: 2, Source: 3, Bias: 2, metrics: { Value: 7 } },
        ],
        format: 'JSONEachRow',
      }),
      client.insert({ table: lookup, values: [{ Source: 2 }], format: 'JSONEachRow' }),
    ]);
  });

  afterAll(async () => {
    await Promise.all(
      [table, lookup].map((name) => client.command({ query: `DROP TABLE IF EXISTS ${name}` })),
    );
    await client.close();
  });

  function compile(sql: string | QueryNode, scalars: Record<string, string> = {}) {
    return compileView(
      typeof sql === 'string' ? clickhouseDialect.parseOrThrow(q.uncached, sql) : sql,
      buildView({
        tables: { samples: tableBinding({ table, where: 'Time > 0', scalars }) },
      }),
    );
  }

  async function run(sql: string | QueryNode, scalars: Record<string, string> = {}) {
    const query = compile(sql, scalars);
    const result = await client.query({
      query: `${query.sql} SETTINGS output_format_json_quote_64bit_integers = 0`,
      query_params: query.parameters,
      format: 'JSONEachRow',
    });
    return result.json<Record<string, unknown>>();
  }

  it('exposes named ALIAS and MATERIALIZED columns through a generated wrapper', async () => {
    expect(await run('SELECT sum(Value) AS total, sum(Hidden) AS hidden FROM samples')).toEqual([
      { total: 12, hidden: 50 },
    ]);
  });

  it('preserves structured ORDER BY ALL', async () => {
    expect(
      await run(
        q.uncached.select({
          items: [
            q.uncached.selectItem(q.uncached.ident('Value')),
            q.uncached.selectItem(q.uncached.ident('Hidden')),
          ],
          from: q.uncached.ident('samples'),
          order_by: [orderByAllSort()],
        }),
      ),
    ).toEqual([
      { Value: 5, Hidden: 20 },
      { Value: 7, Hidden: 30 },
    ]);
  });

  it('retains window inputs and promoted aggregate dependencies', async () => {
    const query = compileView(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT Total, PreviousTotal FROM samples'),
      buildView({
        tables: {
          samples: tableBinding({
            table,
            relation: { query: `SELECT Host, Time, Value FROM ${table}` },
            where: 'Time > 0',
            scalars: {
              Total: 'sum(Value)',
              Prev: 'lagInFrame(toNullable(Value)) OVER (PARTITION BY Host ORDER BY Time)',
              PreviousTotal: 'sum(ifNull(Prev, 0))',
            },
          }),
        },
      }),
    );
    const response = await client.query({
      query: `${query.sql} SETTINGS output_format_json_quote_64bit_integers = 0`,
      query_params: query.parameters,
      format: 'JSONEachRow',
    });
    expect(await response.json()).toEqual([{ Total: 12, PreviousTotal: 5 }]);
  });

  it('includes free lambda references without projecting lambda parameters', async () => {
    expect(
      await run('SELECT sum(Reading) AS total FROM samples', {
        Reading: 'arraySum(arrayMap(x -> x + Bias, [Value, Hidden]))',
      }),
    ).toEqual([{ total: 68 }]);
  });

  it('keeps a scalar that replaces a physical column without duplicate output names', async () => {
    expect(await run('SELECT Source FROM samples ORDER BY Time', { Source: 'Source * 2' })).toEqual(
      [{ Source: 4 }, { Source: 6 }],
    );
  });

  it('preserves authored wildcard output and row counts', async () => {
    const rows = await run('SELECT * FROM samples ORDER BY Time');
    expect(rows.map((row) => Object.keys(row).sort())).toEqual([
      ['Bias', 'Host', 'Source', 'Time', 'metrics'],
      ['Bias', 'Host', 'Source', 'Time', 'metrics'],
    ]);
    expect(await run('SELECT count() AS n FROM samples')).toEqual([{ n: 2 }]);
  });

  it('keeps the existing projection for references to an authored output alias', async () => {
    const sql = 'SELECT Source AS renamed FROM samples ORDER BY renamed';
    expect(compile(sql).sql).toContain('SELECT * FROM');
    expect(await run(sql)).toEqual([{ renamed: 2 }, { renamed: 3 }]);
  });

  it.each([
    ['IN', 2],
    ['NOT IN', 3],
    ['GLOBAL IN', 2],
    ['GLOBAL NOT IN', 3],
  ])('preserves a table operand for %s', async (operator, expected) => {
    const sql = `SELECT Source FROM samples WHERE Source ${operator} ${lookup}`;
    expect(compile(sql).sql).not.toContain(`SELECT Source, ${lookup}`);
    expect(await run(sql)).toEqual([{ Source: expected }]);
  });

  it.each([
    ['in', 2],
    ['notIn', 3],
    ['globalIn', 2],
    ['globalNotIn', 3],
    ['nullIn', 2],
    ['notNullIn', 3],
    ['globalNullIn', 2],
    ['globalNotNullIn', 3],
  ])('preserves parsed and structured table operands for %s()', async (name, expected) => {
    const parsed = clickhouseDialect.parseOrThrow(
      q.uncached,
      `SELECT Source FROM samples WHERE ${name}(Source, ${lookup})`,
    );
    const structured = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('Source'))],
      from: q.uncached.ident('samples'),
      where: q.uncached.call(name, [q.uncached.ident('Source'), q.uncached.ident(lookup)]),
    });
    expect(await Promise.all([run(parsed), run(structured)])).toEqual([
      [{ Source: expected }],
      [{ Source: expected }],
    ]);
  });

  it('preserves a bound table operand inside an opaque lambda', async () => {
    const query = clickhouseDialect.parseOrThrow(
      q.uncached,
      'SELECT arrayMap(x -> x IN {lookup:Identifier}, [Source]) AS matches FROM samples ORDER BY Time',
      { lookup },
    );
    expect(await run(query)).toEqual([{ matches: [1] }, { matches: [0] }]);
  });

  it('still projects named aliases for an IN list', async () => {
    expect(await run('SELECT Value FROM samples WHERE Source IN (2, 4)')).toEqual([{ Value: 5 }]);
  });
});
