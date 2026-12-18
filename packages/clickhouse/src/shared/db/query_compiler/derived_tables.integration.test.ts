import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import type { FrameDocumentResolver } from '@noemata/frames/shared/document/frame_document_resolver.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { compileView as compileAgainstView } from '@noemata/frames/shared/testing/compile_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { clickhouseViewDialect } from './lower_measures.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/** Resolve the authored view so the test exercises inherited filters and row scalars. */
describe('derived view tables (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let logsTable = '';

  const noopResolver: FrameDocumentResolver = async (name) => {
    throw new Error(`unexpected frame lookup: ${name}`);
  };

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'derived-tables' });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    logsTable = `otel_logs_${suffix}`;
    await client.command({
      query: `CREATE TABLE ${logsTable} (ServiceName String, ScopeName String, EventName String, Body String) ENGINE = MergeTree ORDER BY tuple()`,
    });
    await client.insert({
      table: logsTable,
      values: [
        { ServiceName: 'claude-code', ScopeName: 'events', EventName: 'api_request', Body: 'a' },
        { ServiceName: 'claude-code', ScopeName: 'events', EventName: 'compaction', Body: 'b' },
        { ServiceName: 'claude-code', ScopeName: 'transcript', EventName: '', Body: 'c' },
        { ServiceName: 'other', ScopeName: 'events', EventName: 'api_request', Body: 'd' },
      ],
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${logsTable}` });
    await client.close();
  });

  /** `logs` → `events` → `api_requests`, each refining the last. */
  async function derivedView() {
    const definition: ViewDefinition = {
      tables: {
        logs: {
          table: {
            from: logsTable,
            where: "ServiceName = 'claude-code'",
            with: { Upper: 'upper(Body)' },
          },
        },
        events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        api_requests: {
          table: {
            from: 'events',
            where: "EventName = 'api_request'",
            with: { Tagged: "concat('#', Body)" },
          },
        },
      },
    };
    const document = documentFromDefinition(
      frameDocumentKind,
      { view: definition },
      { path: '@frames/root.frame.json' },
    );
    return (await new FrameViews(noopResolver, clickhouseViewDialect).view(document))
      .parameterize(UNSCOPED)
      .lower();
  }

  /** Compile a query node against the derived view and run it, inlining identifiers. */
  async function runCompiledNode(node: QueryNode) {
    const view = await derivedView();
    const compiled = compileAgainstView(node, view);
    let text = compiled.sql;
    const params: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(compiled.parameters ?? {})) {
      const token = `{${name}:Identifier}`;
      if (text.includes(token)) {
        text = text.replaceAll(token, String(value));
      } else {
        params[name] = value;
      }
    }
    const result = await client.query({ query: text, query_params: params, format: 'JSONEachRow' });
    return (await result.json()) as Record<string, unknown>[];
  }

  async function runCompiled(sql: string): Promise<Record<string, unknown>[]> {
    return runCompiledNode(parsed(sql));
  }

  it('applies only its own WHERE at the root of the chain', async () => {
    const rows = await runCompiled('SELECT count() AS c FROM logs');
    expect(Number(rows[0].c)).toBe(3);
  });

  it('accumulates the parent WHERE one level down', async () => {
    const rows = await runCompiled('SELECT count() AS c FROM events');
    expect(Number(rows[0].c)).toBe(2);
  });

  it('accumulates every ancestor WHERE two levels down', async () => {
    const rows = await runCompiled('SELECT count() AS c FROM api_requests');
    expect(Number(rows[0].c)).toBe(1);
  });

  it('projects inherited scalars through a star over a derived alias', async () => {
    const rows = await runCompiled('SELECT * FROM api_requests');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ Body: 'a', Upper: 'A', Tagged: '#a' });
  });

  it('resolves an inherited scalar in a structured query over a derived alias', async () => {
    const rows = await runCompiledNode(
      structuredQueryToNode({
        select: ['Upper'],
        from: 'events',
        order_by: { by: { Upper: 'asc' } },
      }),
    );
    expect(rows.map((row) => row.Upper)).toEqual(['A', 'B']);
  });

  it('keeps sibling derivations independent within one query set', async () => {
    const rows = await runCompiled(
      'SELECT (SELECT count() FROM events) AS e, (SELECT count() FROM api_requests) AS a',
    );
    expect(Number(rows[0].e)).toBe(2);
    expect(Number(rows[0].a)).toBe(1);
  });
});
