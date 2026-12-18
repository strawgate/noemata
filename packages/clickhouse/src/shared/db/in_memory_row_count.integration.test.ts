import { afterAll, describe, expect, it } from 'vitest';
import { int32, utf8 } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { isClickHouseServerError } from '../clickhouse_errors.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';
import { bindStatement } from './format.ts';

const data = Table.fromArrays(
  { id: [1, 2, 3, 4], a: ['x', 'y', 'x', 'z'] },
  { types: { id: int32(), a: utf8() } },
);
const tables = new Map([['ext', data]]);

describe('row counts and constant grouping keys match ClickHouse', () => {
  const controller = new AbortController();
  afterAll(() => {
    controller.abort();
  });

  /** The rows that the database returns for the statement as the driver sends it, or its ClickHouse error code. */
  async function remote(sql: string, parameters: Record<string, unknown>): Promise<unknown> {
    const { executable } = bindStatement({ sql, parameters });
    try {
      const table = await executeWithExternalTables(
        {
          query: executable.sql,
          ...(executable.parameters === undefined ? {} : { query_params: executable.parameters }),
          signal: controller.signal,
        },
        [dataTableToClickHouseExternal('ext', data)],
        createTestConnection(),
        { text: sql, executed: executable.sql },
        { work: { kind: 'panel' } },
      );
      return table.toRecords();
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (isClickHouseServerError(error)) {
        return error.code;
      }
      if (isClickHouseServerError(cause)) {
        return cause.code;
      }
      throw error;
    }
  }

  /** The rows in memory, or the keyword of the refusal that sends the statement to the database. */
  function local(sql: string, parameters: Record<string, unknown>): unknown {
    const { plan, parameters: values } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      parameters,
      clickhouseDialect,
    );
    return isInMemoryPlan(plan)
      ? executeInMemoryPlan(plan.in_memory, tables, {
          parameters: values,
          program: null,
        }).toRecords()
      : plan.remote.keyword;
  }

  it('reads a row count with a fraction of zeros as its integer, and leaves any other fraction to the database', async () => {
    const counts = ['0.0', '1.0', '2.0', '2.', '0.5', '1.5', '2e0'];
    const unequal: string[] = [];
    /** For each count, the number of rows from the database and from memory, or the error and the refusal. */
    const read = async (form: (count: string) => [string, Record<string, unknown>]) =>
      Object.fromEntries(
        await Promise.all(
          counts.map(async (count) => {
            const [sql, parameters] = form(count);
            const database = await remote(sql, parameters);
            const memory = local(sql, parameters);
            if (Array.isArray(memory) && JSON.stringify(memory) !== JSON.stringify(database)) {
              unequal.push(sql);
            }
            return [
              count,
              [
                Array.isArray(database) ? database.length : database,
                Array.isArray(memory) ? memory.length : memory,
              ],
            ] as const;
          }),
        ),
      );
    // The table has four rows. The database reads a fraction below one as a share of the rows.
    expect({
      literal: await read((count) => [`SELECT id FROM ext ORDER BY id LIMIT ${count}`, {}]),
      // A literal in a `number` slot of a statement template binds its text as a `Float64` parameter.
      parameter: await read((count) => [
        'SELECT id FROM ext ORDER BY id LIMIT {n:Float64}',
        { n: count },
      ]),
      offset: await read((count) => [`SELECT id FROM ext ORDER BY id LIMIT 4 OFFSET ${count}`, {}]),
      unequal,
    }).toEqual({
      literal: {
        '0.0': [0, 0],
        '1.0': [1, 1],
        '2.0': [2, 2],
        '2.': [2, 2],
        '0.5': [2, 'row_count_literal'],
        '1.5': ['440', 'row_count_literal'],
        '2e0': [2, 'row_count_literal'],
      },
      parameter: {
        '0.0': [0, 0],
        '1.0': [1, 1],
        '2.0': [2, 2],
        '2.': [2, 2],
        '0.5': [2, 'row_count_parameter'],
        '1.5': ['440', 'row_count_parameter'],
        '2e0': [2, 'row_count_parameter'],
      },
      offset: {
        '0.0': [4, 4],
        '1.0': [3, 3],
        '2.0': [2, 2],
        '2.': [2, 2],
        '0.5': [2, 'row_count_literal'],
        '1.5': ['440', 'row_count_literal'],
        '2e0': [2, 'row_count_literal'],
      },
      unequal: [],
    });
  });

  it('gives one row for LIMIT 1.0, as for LIMIT 1', async () => {
    expect(await remote('SELECT id FROM ext ORDER BY id LIMIT 1.0', {})).toEqual(
      await remote('SELECT id FROM ext ORDER BY id LIMIT 1', {}),
    );
    expect(local('SELECT id FROM ext ORDER BY id LIMIT 1.0', {})).toEqual(
      local('SELECT id FROM ext ORDER BY id LIMIT 1', {}),
    );
  });

  it.each([
    {
      sql: 'SELECT a, count() AS n FROM ext GROUP BY a, {s:String} ORDER BY a',
      parameters: { s: 'k' },
    },
    {
      sql: 'SELECT {s:String} AS k, count() AS n FROM ext GROUP BY {s:String}',
      parameters: { s: 'k' },
    },
    {
      sql: 'SELECT a, {s:String} AS k, count() AS n FROM ext GROUP BY a, {s:String} ORDER BY a',
      parameters: { s: '1' },
    },
  ])('groups by a string parameter as a constant key: $sql', async ({ sql, parameters }) => {
    const memory = local(sql, parameters);
    expect({ planned: Array.isArray(memory), memory }).toEqual({
      planned: true,
      memory: await remote(sql, parameters),
    });
  });

  it('leaves a number parameter in GROUP BY, which the database reads as a position, to the database', () => {
    expect(local('SELECT a, count() AS n FROM ext GROUP BY {p:Int64} ORDER BY a', { p: 1 })).toBe(
      'group_by_position',
    );
  });
});
