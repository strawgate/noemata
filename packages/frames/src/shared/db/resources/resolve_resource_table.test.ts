import { describe, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import { predicateText } from '../../testing/predicate_text.ts';
import { buildView, tableBinding, parameterizedViewOf } from '../../testing/view_fixtures.ts';
import { ViewInvocationNode } from '../../view/model/view_invocation_node.ts';
import { viewScope } from '../../view/model/view_scope.ts';
import { resolveResourceTable } from './resolve_resource_table.ts';

describe('resolveResourceTable', () => {
  const view = buildView({
    tables: {
      parts: tableBinding({ table: 'system.parts' }),
      part_events: tableBinding({
        table: 'system.part_log',
        relation: {
          query: {
            from: 'system.part_log',
            left_join: { from: 'system.parts', as: 'ap', using: ['database', 'table'] },
          },
        },
      }),
    },
  });
  const viewOf = async () => ViewInvocationNode.unrouted(view);

  it('resolves a table that reads one physical table', async () => {
    const resolution = await resolveResourceTable('@clickhouse', 'parts', viewOf);
    expect('table' in resolution && resolution.table.physical).toBe('system.parts');
  });

  it('binds the route values on the first read of the table, once per host table and values', async () => {
    const route = ViewInvocationNode.unrouted(view);
    const host = route.parameterized.relations.get('parts')!;
    const bound = vi.spyOn(host, 'bound');
    const [first, second] = await Promise.all([
      resolveResourceTable('@clickhouse', 'parts', async () => route),
      resolveResourceTable('@clickhouse', 'parts', async () => route),
    ]);
    if (!('table' in first) || !('table' in second)) {
      throw new Error('expected both aliases to resolve');
    }
    const unread = {
      calls: bound.mock.calls.length,
      viewRelation: first.table.viewRelation === host.viewRelation,
    };
    const shared = first.table.table === second.table.table;
    expect({ unread, shared, calls: bound.mock.calls.length }).toEqual({
      unread: { calls: 0, viewRelation: true },
      shared: true,
      calls: 2,
    });
  });

  it('refuses a source join with unresolved column ownership', async () => {
    const resolution = await resolveResourceTable('@clickhouse', 'part_events', viewOf);
    expect('unsupported' in resolution && resolution.unsupported.reason).toBe(
      'the view table fixture#part_events cannot use resources: the source is not a physical scan or an understood projection.',
    );
  });

  it('binds the route values of the hosting frame as literals', async () => {
    const scope = viewScope(testInterning.cached, {
      params: { ServiceName: { column: 'service_name' } },
      bindings: ['Tier'],
      where: [],
    });
    const route = parameterizedViewOf(
      {
        logs: {
          table: 'otel_logs',
          where: q.cached.syntax.expression('Tier = {Tier:String}'),
          scalars: new Map([
            ['IsHost', { title: 'Is host', expression: 'FrameId = _host_frame_id' }],
            ['OnTier', { title: 'On tier', expression: 'Tier = {Tier:String}' }],
          ]),
        },
      },
      { scope },
    );
    const resolution = await resolveResourceTable(
      'services/checkout',
      'logs',
      async () =>
        new ViewInvocationNode(route, {
          params: { ServiceName: 'checkout', Tier: 'backend' },
          frameId: 'services/checkout',
          hostFrameId: 'services/checkout',
        }),
    );
    if (!('table' in resolution)) {
      throw new Error('expected the alias to resolve');
    }
    const { table } = resolution.table;
    const text = (name: string) => {
      const scalar = table.scalars.get(name)!;
      return 'measure' in scalar || typeof scalar.expression === 'string'
        ? scalar
        : predicateText(scalar.expression);
    };
    expect({
      where: predicateText(table.where!),
      route: table.route,
      scalars: { OnTier: text('OnTier'), _host_frame_id: text('_host_frame_id') },
      parameterizedView: route.relations.get('logs')!.route.map(predicateText),
    }).toEqual({
      where: "Tier = 'backend' AND service_name = 'checkout'",
      route: [],
      scalars: { OnTier: "Tier = 'backend'", _host_frame_id: "'services/checkout'" },
      parameterizedView: ['service_name = {ServiceName:String}'],
    });
  });
});
