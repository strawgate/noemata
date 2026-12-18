import { afterAll, beforeAll, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { javascriptColumnRegex } from '@noemata/clickhouse-sql/javascript_column_regex.ts';
import { quoteIdentifier, quoteString } from '@noemata/clickhouse-sql/text.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileView } from '@noemata/frames/shared/testing/compile_view.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

const table = `source_projection_${crypto.randomUUID().replaceAll('-', '')}`;
const namesTable = `${table}_names`;
const names = [
  'a',
  'b',
  'a1',
  'aa',
  'a b',
  'a.b',
  'a_b',
  'ab',
  'abc',
  'aZ',
  'A',
  'Z',
  '0',
  '!',
  '-',
  'a-',
  'Time',
  'counter_cpu',
  'gauge_memory',
  'counter_é',
  'é',
  'a\n',
  'a\r',
  'a\t',
  '😀',
];
let client: ClickHouseClientLike;

beforeAll(async () => {
  client = createTestClient();
  await Promise.all([
    client.command({
      query: `CREATE TABLE ${table} (Time UInt64, Host String, Source UInt64, metrics Map(String, UInt64), Value UInt64 ALIAS metrics['Value'], Hidden UInt64 MATERIALIZED Source * 10) ENGINE = Memory`,
    }),
    client.command({
      query: `CREATE TABLE ${namesTable} (${names.map((name) => `${quoteIdentifier(name)} UInt8 DEFAULT 1`).join(', ')}) ENGINE = Memory`,
    }),
  ]);
  await Promise.all([
    client.insert({
      table,
      format: 'JSONEachRow',
      values: [
        { Time: 1, Host: 'a', Source: 2, metrics: { Value: 5 } },
        { Time: 2, Host: 'a', Source: 3, metrics: { Value: 7 } },
      ],
    }),
    client.insert({ table: namesTable, format: 'JSONEachRow', values: [{ a: 1 }] }),
  ]);
});

afterAll(async () => {
  await Promise.all(
    [table, namesTable].map((name) => client.command({ query: `DROP TABLE IF EXISTS ${name}` })),
  );
  await client.close();
});

async function run(sql: string, source: string, scalars: Record<string, string> = {}) {
  const query = compileView(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    buildView({
      tables: {
        samples: tableBinding({
          table,
          relation: { query: `SELECT ${source} FROM ${table}` },
          where: 'Time > 0',
          scalars,
        }),
      },
    }),
  );
  const response = await client.query({
    query: `${query.sql} SETTINGS output_format_json_quote_64bit_integers = 0`,
    query_params: query.parameters,
    format: 'JSONEachRow',
  });
  return { sql: query.sql, rows: await response.json() };
}

const source = "Host, Time, COLUMNS('^(Value|Hidden|Source)$')";

it('narrows the inner source and preserves scalar inputs', async () => {
  const [totals, replaced, windows] = await Promise.all([
    run('SELECT sum(Value) AS total, sum(Hidden) AS hidden FROM samples', source),
    run('SELECT Source FROM samples ORDER BY Time', source, { Source: 'Source * 2' }),
    run('SELECT PreviousTotal FROM samples', source, {
      Previous: 'lagInFrame(toNullable(Value)) OVER (PARTITION BY Host ORDER BY Time)',
      PreviousTotal: 'sum(ifNull(Previous, 0))',
    }),
  ]);
  expect(
    [totals, replaced, windows].map((result) => ({
      narrowed: !result.sql.includes("COLUMNS('^(Value|Hidden|Source)$')"),
      rows: result.rows,
    })),
  ).toEqual([
    { narrowed: true, rows: [{ total: 12, hidden: 50 }] },
    { narrowed: true, rows: [{ Source: 4 }, { Source: 6 }] },
    { narrowed: true, rows: [{ PreviousTotal: 5 }] },
  ]);
});

it.each([
  [
    'SELECT Value AS renamed FROM samples ORDER BY renamed',
    source,
    [{ renamed: 5 }, { renamed: 7 }],
  ],
  [
    'SELECT sum(Value) AS total FROM samples',
    "Host, Time, COLUMNS('(?i)^value$')",
    [{ total: 12 }],
  ],
  ['SELECT sum(Value) AS total FROM samples', "Host, Time, COLUMNS('^Val.*')", [{ total: 12 }]],
  [
    'SELECT sum(`toFloat64(Value)`) AS total FROM samples',
    "Host, Time, COLUMNS('^Value$') APPLY(toFloat64)",
    [{ total: 12 }],
  ],
  [
    'SELECT sum(Value) AS total FROM samples',
    "Host, Time, COLUMNS('^Value$') REPLACE(Value * 2 AS Value)",
    [{ total: 24 }],
  ],
])('preserves an unresolved source: %s / %s', async (sql, selection, rows) => {
  const result = await run(sql, selection);
  expect({ preserved: result.sql.includes('COLUMNS('), rows: result.rows }).toEqual({
    preserved: true,
    rows,
  });
});

it('narrows a count query through its source predicate', async () => {
  const result = await run('SELECT count() AS count FROM samples', source);
  expect({ narrowed: !result.sql.includes('COLUMNS('), rows: result.rows }).toEqual({
    narrowed: true,
    rows: [{ count: 2 }],
  });
});

it('preserves authored wildcard columns and rejects references outside the source', async () => {
  const result = await run('SELECT * FROM samples ORDER BY Time', source);
  expect(result.rows).toEqual([
    { Host: 'a', Time: 1, Source: 2, Value: 5, Hidden: 20 },
    { Host: 'a', Time: 2, Source: 3, Value: 7, Hidden: 30 },
  ]);
  await expect(run('SELECT Value FROM samples', "Time, COLUMNS('^Source$')")).rejects.toThrow();
  await expect(
    run('SELECT Source FROM samples', "Time, Missing, COLUMNS('^Source$')"),
  ).rejects.toThrow();
});

it.each([
  '',
  '^',
  '$',
  '^a',
  'a$',
  '^a$',
  'a|b',
  '^(counter_|gauge_)',
  '(?:a|b)(a|b)',
  '.',
  '^.$',
  '^a.b$',
  '^a\\.b$',
  '[A-Z]',
  '[^a-z]',
  '[a-zA-Z_]',
  '[0-9]',
  '[^-]',
  '[-a]',
  '[a-]',
  '[.]',
  '\\d',
  '\\D',
  '\\w',
  '\\W',
  '\\s',
  '\\S',
  '\\n',
  '[\\d]',
  '[\\D]',
  '[\\w]',
  '[\\W]',
  '[\\s]',
  '[\\S]',
])('agrees with ClickHouse COLUMNS for every accepted name: %s', async (pattern) => {
  const response = await client.query({
    query: `SELECT COLUMNS(${quoteString(pattern)}), 1 AS marker FROM ${namesTable}`,
    format: 'JSONEachRow',
  });
  const [row] = await response.json<Record<string, unknown>>();
  const selected = new Set(Object.keys(row!));
  const actual = Object.fromEntries(
    names
      .map((name) => [name, javascriptColumnRegex(pattern, name)])
      .filter(([, matched]) => matched !== undefined),
  );
  expect(actual).toEqual(
    Object.fromEntries(Object.keys(actual).map((name) => [name, selected.has(name)])),
  );
});
