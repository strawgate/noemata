import { expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';
import { createTestEngine, renderAndSettle } from '../blocks/nodes/testing/create_test_engine.ts';
import {
  compileMockNode,
  createMockFrameRuntime,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { TIMERANGE_CONTEXT_KEY } from '../blocks/runtime/timerange_context.ts';
import type { DBQueryContext } from '../db/frame_runtime.ts';
import type { QueryOptions } from '../db/query_options.ts';

const cases = [
  {
    ref: '@frames/@noemata/spans.templates.json#/expr/subtree_spans',
    callers: [
      '@frames/@noemata/server/server.templates.json',
      '@frames/@noemata/scheduler/scheduler.templates.json',
    ],
    source: 'traces',
    timerange: { start: 3_600_000, end: 7_200_000 },
  },
  {
    ref: '@frames/@codex/codex.templates.json#/expr/visible_thread_titles',
    callers: ['@frames/@codex/codex.templates.json', '@frames/@codex/tabs/cost.templates.json'],
    source: 'session_titles',
    timerange: undefined,
  },
  {
    ref: '@frames/@claude_code/sessions/session.templates.json#/expr/token_breakdown',
    callers: ['@frames/@claude_code/sessions/session.templates.json'],
    source: 'token_usage',
    timerange: undefined,
  },
  {
    ref: '@frames/@claude_code/sessions/session.templates.json#/expr/model_cost_breakdown',
    callers: ['@frames/@claude_code/sessions/session.templates.json'],
    source: 'cost_usage',
    timerange: undefined,
  },
  {
    ref: '@frames/@claude_code/mcp/servers/tools.templates.json#/expr/mcp_tool_usage',
    callers: [
      '@frames/@claude_code/mcp/servers/server.templates.json',
      '@frames/@claude_code/mcp/servers/tools.templates.json',
    ],
    source: 'tool_spans',
    timerange: { start: 3_600_000, end: 7_200_000 },
  },
];

it.each(cases)(
  'resolves and executes $ref from its callers',
  async ({ ref, callers, source, timerange }) => {
    const fixture = await createFrameFixture(packFiles());
    const store = fixture.store();
    try {
      const documents = await Promise.all(
        callers.map((caller) => store.resolveTemplateFile(caller)),
      );
      for (const contextDocuments of documents) {
        const compile = vi.fn((node: QueryNode, _context?: DBQueryContext) =>
          compileMockNode(node),
        );
        const query = vi.fn(async (_query: QueryFragment, _options?: QueryOptions) =>
          Table.fromArrays({ value: [1] }),
        );
        const runtime = createMockFrameRuntime({
          contextDocuments,
          compileViewQuery: compile,
          engine: { query },
        });
        const engine = await createTestEngine(undefined, undefined, undefined, runtime);
        const visible = new BehaviorSubject(Table.fromArrays({ SessionId: ['session-one'] }));
        engine.getRootContext().set('visible', visible);
        try {
          const snapshot = await renderAndSettle(engine, {
            '@block/context': {
              id: 'caller',
              extend: {
                [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 3_600_000, end: 7_200_000 } },
                RunTrace: 'trace-one',
                RunSpan: 'span-one',
              },
              block: {
                '@block/context': {
                  extend: { result: { '@expr/use': ref } },
                  block: { '@block/text': { text: { '@expr/handlebars': '{{result}}' } } },
                },
              },
            },
          });
          expect(snapshot.errorCount).toBe(0);
          expect(compile).toHaveBeenCalled();
          expect(compile.mock.calls.at(-1)?.[1]?.timerange).toEqual(timerange);
          expect(query).toHaveBeenCalled();
          const first = toFragmentObject(query.mock.calls.at(-1)![0]);
          expect(first.sql).toContain(source);
          if (source === 'session_titles') {
            expect(query.mock.calls.at(-1)?.[1]?.data?.get('visible')?.toColumns()).toEqual({
              SessionId: ['session-one'],
            });
            visible.next(Table.fromArrays({ SessionId: ['session-two'] }));
            await engine.waitUntilSettled();
            expect(query.mock.calls.at(-1)?.[1]?.data?.get('visible')?.toColumns()).toEqual({
              SessionId: ['session-two'],
            });
          }
          if (source === 'traces') {
            expect(compile.mock.calls.at(-1)?.[1]?.transform).toEqual({
              expand: { unit: 'hours', value: 1 },
            });
            // The holes of `RunTrace` and `RunSpan`, in the order the statement reads them.
            expect(first.parameters).toMatchObject({ qp0: 'trace-one', qp1: 'span-one' });
            engine.getContextById('caller').setBindingValue('RunTrace', 'trace-two');
            engine.getContextById('caller').setBindingValue('RunSpan', 'span-two');
            await engine.waitUntilSettled();
            expect(toFragmentObject(query.mock.calls.at(-1)![0]).parameters).toMatchObject({
              qp0: 'trace-two',
              qp1: 'span-two',
            });
          }
        } finally {
          visible.complete();
          engine.dispose();
        }
      }
    } finally {
      store.dispose();
    }
  },
);
