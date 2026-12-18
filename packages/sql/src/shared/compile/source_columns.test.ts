import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { orderByAllSort } from '../order_by_all.ts';
import type { QueryExpressionNode, QueryNode } from '../query_node.ts';
import type { Assembly, TableProjection } from './assembly.ts';
import { tableIdentifiers } from './assembly.ts';
import { sourceColumns } from './source_columns.ts';
import { structuralDialect } from './test_dialect.ts';
import { projectedItem, withEntry } from './view_spec.ts';

const source = q.uncached.select({
  items: ['Host', 'Time', 'Value', 'Kind', 'Group', 'Sort'].map((name) =>
    q.uncached.selectItem(q.uncached.ident(name)),
  ),
  from: q.uncached.ident('raw_metrics'),
});

function projected(name: string, body: QueryExpressionNode) {
  return [name, { body, item: projectedItem(q.cached, name, body) }] as const;
}

const projection: TableProjection = {
  name: 'metrics',
  ...tableIdentifiers(q.cached, 'metrics', 'raw_metrics'),
  table: 'raw_metrics',
  relation: source,
  where: q.uncached.binary(
    q.uncached.ident('Time'),
    { greater_than: {} },
    q.uncached.ident('Start'),
  ),
  scalars: new Map([
    projected('Series', q.uncached.call('hash', [q.uncached.ident('Host')])),
    projected(
      'Prev',
      q.uncached.over(
        q.uncached.call('lag', [q.uncached.ident('Value')]),
        q.uncached.windowSpecification({
          partition_by: [q.uncached.ident('Series')],
          order_by: [q.uncached.sort(q.uncached.ident('Time'))],
        }),
      ),
    ),
  ]),
};

function assembly(body: QueryNode): Assembly {
  return {
    body,
    tables: [projection],
    cses: [
      withEntry(
        q.cached,
        'Total',
        q.uncached.aggregate('sum', { expressions: [q.uncached.ident('Value')] }),
      ),
      withEntry(q.cached, 'Start', q.uncached.number(0)),
    ],
    dynamic: false,
    hidden: new Set(),
    build: testInterning.cached,
  };
}

const query = q.uncached.select({
  items: [
    q.uncached.selectItem(q.uncached.ident('Total')),
    q.uncached.selectItem(q.uncached.ident('Prev')),
  ],
  from: q.uncached.ident('metrics'),
  where: q.uncached.binary(q.uncached.ident('Kind'), { equal: {} }, q.uncached.string('cpu')),
  group_by: [q.uncached.ident('Group')],
  having: q.uncached.binary(q.uncached.ident('Total'), { greater_than: {} }, q.uncached.number(0)),
  order_by: [q.uncached.sort(q.uncached.ident('Sort'))],
});

describe('sourceColumns', () => {
  test('requires evidence that a binding name cannot also name a source column', () => {
    const { relation: _relation, ...unknown } = projection;
    const collision = {
      ...projection,
      relation: q.uncached.select({
        ...source.body,
        items: [...source.body.items, q.uncached.selectItem(q.uncached.ident('Total'))],
      }),
    };
    expect({
      unknown: sourceColumns(assembly(query), unknown, structuralDialect),
      collision: sourceColumns(assembly(query), collision, structuralDialect),
    }).toEqual({ unknown: undefined, collision: undefined });
  });

  test('refuses a structured aggregate wildcard other than count(*)', () => {
    const over = (name: string) =>
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.aggregate(name, { star: {} }))],
        from: q.uncached.ident('metrics'),
      });
    expect({
      uniq: sourceColumns(assembly(over('uniq')), projection, structuralDialect),
      count: sourceColumns(assembly(over('count')), projection, structuralDialect)?.required,
    }).toEqual({ uniq: undefined, count: ['Host', 'Time', 'Value'] });
  });

  test('ORDER BY ALL reads the selected outputs without introducing a column named ALL', () => {
    const ordered = q.uncached.select({ ...query.body, order_by: [orderByAllSort()] });
    expect(sourceColumns(assembly(ordered), projection, structuralDialect)?.projected).toEqual([
      'Group',
      'Host',
      'Kind',
      'Time',
      'Value',
    ]);
  });

  test('includes direct, aggregate, filter, grouping, ordering, and window dependencies', () => {
    expect(sourceColumns(assembly(query), projection, structuralDialect)?.projected).toEqual([
      'Group',
      'Host',
      'Kind',
      'Sort',
      'Time',
      'Value',
    ]);
  });

  test('gives the columns of a relation that is not narrowed when the relation outputs declared columns', () => {
    // A level that selects from a nested level is not narrowed.
    const nested: TableProjection = {
      name: 'metrics',
      ...tableIdentifiers(q.cached, 'metrics', 'raw_metrics'),
      table: 'raw_metrics',
      relation: q.uncached.select({ items: [q.uncached.selectStar()], from: source }),
      scalars: new Map(),
    };
    const declared: TableProjection = {
      ...nested,
      declaredColumns: new Map([
        ['Host', 'String'],
        ['Value', 'Float64'],
      ]),
    };
    const input = {
      ...assembly(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Value'))],
          from: q.uncached.ident('metrics'),
        }),
      ),
      cses: [],
    };
    expect({
      undeclared: sourceColumns(input, nested, structuralDialect),
      declared: sourceColumns(input, declared, structuralDialect),
    }).toEqual({ undeclared: undefined, declared: { required: ['Value'], projected: ['Value'] } });
  });

  test('does not project a physical name twice when a row scalar replaces it', () => {
    const table: TableProjection = {
      name: 'metrics',
      ...tableIdentifiers(q.cached, 'metrics', 'raw_metrics'),
      table: 'raw_metrics',
      scalars: new Map([
        projected(
          'Value',
          q.uncached.binary(q.uncached.ident('Value'), { multiply: {} }, q.uncached.number(2)),
        ),
      ]),
    };
    const input = {
      ...assembly(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Value'))],
          from: q.uncached.ident('metrics'),
        }),
      ),
      cses: [],
    };
    expect(sourceColumns(input, table, structuralDialect)).toEqual({
      required: ['Value'],
      projected: [],
    });
  });

  test.each([
    q.uncached.select({ items: [q.uncached.selectStar()], from: q.uncached.ident('metrics') }),
    q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident(['metrics', 'Value']))],
      from: q.uncached.ident('metrics'),
    }),
    q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.syntax.expression('Value + something'))],
      from: q.uncached.ident('metrics'),
    }),
    q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('Value'))],
      from: q.uncached.join({
        cross: { left: q.uncached.ident('metrics'), right: q.uncached.ident('other') },
      }),
    }),
    q.uncached.select({
      items: [
        q.uncached.selectItem(
          q.uncached.scalarSubquery(
            q.uncached.select({
              items: [q.uncached.selectItem(q.uncached.ident('Value'))],
              from: q.uncached.ident('other'),
            }),
          ),
        ),
      ],
      from: q.uncached.ident('metrics'),
    }),
    q.uncached.select({
      with: {
        entries: [q.uncached.cse(q.uncached.unqualifiedIdentifier('X'), q.uncached.number(1))],
      },
      items: [q.uncached.selectItem(q.uncached.ident('Value'))],
      from: q.uncached.ident('metrics'),
    }),
    q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('Value')),
          q.uncached.unqualifiedIdentifier('X'),
        ),
      ],
      from: q.uncached.ident('metrics'),
      order_by: [q.uncached.sort(q.uncached.ident('X'))],
    }),
  ])('keeps the wildcard when scope or the output shape is unresolved: %j', (body) => {
    expect(sourceColumns(assembly(body), projection, structuralDialect)).toBeUndefined();
  });

  test('declines dynamic projections', () => {
    expect(
      sourceColumns({ ...assembly(query), dynamic: true }, projection, structuralDialect),
    ).toBeUndefined();
  });
});

describe('sourceColumns of invocations', () => {
  test('reads list, optional, and nested slots through the arguments', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const template = q.template(
      'statement',
      { columns: { list: 'select_item' }, where: { optional: 'expression' }, value: 'expression' },
      ({ columns, where, value }, tq) =>
        tq.select({
          items: [tq.selectItem(absolute.nest({ value })), columns],
          from: tq.ident('metrics'),
          where,
          order_by: [tq.sort(tq.ident('Sort'))],
        }),
    );
    const relation = q.template('statement', { extra: { list: 'select_item' } }, ({ extra }, tq) =>
      tq.select({ items: [...source.body.items, extra], from: tq.ident('raw_metrics') }),
    );
    const projected = {
      ...projection,
      relation: relation.bind({ extra: [q.uncached.selectItem(q.uncached.ident('Other'))] }),
    };
    const invocations = [
      template.bind({
        columns: [q.uncached.selectItem(q.uncached.ident('Prev'))],
        where: undefined,
        value: q.uncached.ident('Value'),
      }),
      template.bind({
        columns: [],
        where: q.uncached.binary(q.uncached.ident('Kind'), { equal: {} }, q.uncached.string('a')),
        value: q.uncached.ident('Total'),
      }),
    ];
    const columns = (body: QueryNode, table: TableProjection) =>
      sourceColumns(assembly(body), table, structuralDialect);
    const plain = invocations.map((invocation) =>
      columns(expandInvocations(invocation), expandInvocations(projected)),
    );
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) => columns(invocation, projected)),
    );
    expect({ builds, result: expandInvocations(result) }).toEqual({ builds: 0, result: plain });
    expect(plain.map((found) => found?.required)).toEqual([
      ['Host', 'Sort', 'Time', 'Value'],
      ['Host', 'Kind', 'Sort', 'Time', 'Value'],
    ]);
  });
});
