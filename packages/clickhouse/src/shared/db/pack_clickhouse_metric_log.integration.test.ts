import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q, type QueryRenderContext } from '@noemata/sql/query_node.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const source = new URL(
  '../../../../../packages/integrations/clickhouse/frames/views/metrics.frame.json',
  import.meta.url,
);
const lifetime = new AbortController();
const prefix = `metric_log_${crypto.randomUUID().replaceAll('-', '')}`;
let client: ClickHouseClientLike;

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  lifetime.abort();
  await Promise.all(
    ['wide', 'bucketed'].flatMap((layout) =>
      ['table', 'merge'].map((reads) =>
        client.command({ query: `DROP TABLE IF EXISTS ${prefix}_${layout}_${reads}` }),
      ),
    ),
  );
  await client.close();
});

// The pack reads `system.metric_log` or `merge('system', …)`, optionally inside
// `clusterAllReplicas(…)`. Projection narrowing applies to table functions too.
it.for([
  ['wide', 'table'],
  ['bucketed', 'table'],
  ['wide', 'merge'],
  ['bucketed', 'merge'],
] as const)(
  'reads totals, rates, chart buckets, and compiler fallbacks from the %s metric-log layout through a %s',
  async ([layout, reads]) => {
    const table = `${prefix}_${layout}_${reads}`;
    const column =
      layout === 'wide'
        ? 'ProfileEvent_OSCPUVirtualTimeMicroseconds UInt64'
        : "metrics Map(String, UInt64), ProfileEvent_OSCPUVirtualTimeMicroseconds UInt64 ALIAS metrics['ProfileEvent_OSCPUVirtualTimeMicroseconds']";
    await client.command({
      query: `CREATE TABLE ${table} (hostname String, event_time DateTime('UTC'), ${column}) ENGINE = Memory`,
      abort_signal: lifetime.signal,
    });
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: [2, 3].map((seconds, index) => ({
        hostname: 'server',
        event_time: 1767225600 + index * 30,
        ...(layout === 'wide'
          ? { ProfileEvent_OSCPUVirtualTimeMicroseconds: seconds * 1e6 }
          : { metrics: { ProfileEvent_OSCPUVirtualTimeMicroseconds: seconds * 1e6 } }),
      })),
    });
    const document = MergedDocument.fromText(frameDocumentKind, readFileSync(source, 'utf8'), {
      path: '@frames/@clickhouse/views/metrics.frame.json',
      cached: testInterning.cached,
    });
    // Map the `metric_log` inline view to the test table.
    const view = await new FrameViews(
      async (ref) => {
        throw new Error(`Unexpected import: ${ref}`);
      },
      clickhouseViewDialect,
      () =>
        new Map([
          [
            'metric_log',
            {
              from: reads === 'table' ? table : `merge(currentDatabase(), '^${table}(_[0-9]+)?$')`,
            },
          ],
        ]),
    ).view(document);
    const instance = unroutedInstance(view.parameterize(UNSCOPED));
    async function run(sql: string, context: QueryRenderContext = {}) {
      const query = renderCompiledQuery(
        CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, sql), {
          timerange: { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 1, 0, 1) },
          ...context,
        }),
        clickhouseDialect,
      );
      const result = await client.query({
        query: query.sql,
        query_params: query.parameters,
        format: 'JSONEachRow',
        abort_signal: lifetime.signal,
      });
      return {
        retainedBroadSelector: query.sql.includes("COLUMNS('^(ProfileEvent_|CurrentMetric_)')"),
        rows: await result.json(),
      };
    }
    const [total, buckets, joined, sortedTotal, sortedRate, directJoin, qualified, withClause] =
      await Promise.all([
        run('SELECT ProcessCpuSeconds, ProcessCpuCores FROM server_metrics'),
        run(
          'SELECT toUnixTimestamp(_time_bucket) AS bucket, ProcessCpuSeconds, ProcessCpuCores FROM server_metrics GROUP BY _time_bucket ORDER BY _time_bucket',
          { resolution: 'high', interval: { value: 30, unit: 'seconds' }, timezone: 'UTC' },
        ),
        run(
          "SELECT peak.Host, peak.Peak FROM (SELECT Host, ProcessCpuSeconds AS Peak FROM server_metrics GROUP BY Host) AS peak LEFT JOIN (SELECT 'server' AS Host) AS limits ON peak.Host = limits.Host",
        ),
        run(
          'SELECT Host, ProcessCpuSeconds AS cpu FROM server_metrics GROUP BY Host ORDER BY cpu DESC',
        ),
        run(
          'SELECT Host, ProcessCpuCores AS cpu FROM server_metrics GROUP BY Host ORDER BY cpu DESC',
        ),
        run(
          'SELECT Host, sum(ProfileEvent_OSCPUVirtualTimeMicroseconds) / 1e6 AS cpu FROM server_metrics CROSS JOIN (SELECT 1 AS marker) AS other GROUP BY Host',
        ),
        run(
          'SELECT s.ProfileEvent_OSCPUVirtualTimeMicroseconds / 1e6 AS cpu FROM server_metrics AS s ORDER BY s.event_time',
        ),
        run(
          'WITH 1 AS flag SELECT Host, sum(ProfileEvent_OSCPUVirtualTimeMicroseconds) / 1e6 AS cpu FROM server_metrics WHERE flag = 1 GROUP BY Host ORDER BY cpu',
        ),
      ]);
    const results = {
      total,
      buckets,
      joined,
      sortedTotal,
      sortedRate,
      directJoin,
      qualified,
      withClause,
    };
    expect(
      Object.fromEntries(
        Object.entries(results).map(([name, result]) => [name, result.retainedBroadSelector]),
      ),
    ).toEqual({
      total: false,
      buckets: false,
      joined: false,
      sortedTotal: true,
      sortedRate: true,
      directJoin: true,
      qualified: true,
      withClause: true,
    });
    expect(
      Object.fromEntries(Object.entries(results).map(([name, result]) => [name, result.rows])),
    ).toEqual({
      total: [{ ProcessCpuSeconds: 5, ProcessCpuCores: 0.1 }],
      buckets: [
        { bucket: 1767225600, ProcessCpuSeconds: 2, ProcessCpuCores: 0 },
        { bucket: 1767225630, ProcessCpuSeconds: 3, ProcessCpuCores: 0.1 },
      ],
      joined: [{ Host: 'server', Peak: 5 }],
      sortedTotal: [{ Host: 'server', cpu: 5 }],
      sortedRate: [{ Host: 'server', cpu: 0.1 }],
      directJoin: [{ Host: 'server', cpu: 5 }],
      qualified: [{ cpu: 2 }, { cpu: 3 }],
      withClause: [{ Host: 'server', cpu: 5 }],
    });
  },
);
