import { describe, expect, it, vi } from 'vitest';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import { q } from '@noemata/sql/query_node.ts';
import { withEntry } from '@noemata/sql/compile/view_spec.ts';
import {
  buildView,
  scalarBinding,
  scalarNodeOf,
  scalarNodesOf,
  tableBinding,
} from '../testing/view_fixtures.ts';
import { prepareScalars } from '../view/model/view_scalar_node.ts';
import { buildViewSpec } from './build_view_spec.ts';

/** Facts for tables with no text index: every column may narrow the scan. */

const equals = (column: string, value: string | number) =>
  q.uncached.binary(
    q.uncached.ident(column),
    { equal: {} },
    typeof value === 'string' ? q.uncached.string(value) : q.uncached.number(value),
  );

describe('buildViewSpec', () => {
  it('parses the table WHERE, every scalar, and a composed aggregate scope into trees', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          where: "Status = 'ERROR' OR Status = 'FATAL'",
          scalars: { Model: "Attributes['model']", Both: 'Errors + Slow' },
          derivedScalars: {
            Errors: "countIf(Status = 'ERROR')",
            Slow: 'countIf(Duration > 1000)',
          },
        }),
      },
      bindings: { Limit: scalarBinding('100') },
    });
    const spec = buildViewSpec(view, testDialect);
    const spans = spec.tables.get('spans')!;

    expect(spans.where).toEqual(
      q.uncached.binary(equals('Status', 'ERROR'), { or: {} }, equals('Status', 'FATAL')),
    );
    expect([...spans.scalars.keys()]).toEqual(['Model']);
    expect(spans.scalars.get('Model')?.body).toEqual(
      q.uncached.subscript(q.uncached.ident('Attributes'), q.uncached.string('model')),
    );
    expect([...spans.aggregates.keys()]).toEqual(['Both', 'Errors', 'Slow']);
    expect(spans.aggregates.get('Errors')?.scope?.predicate).toEqual(equals('Status', 'ERROR'));
    expect(spans.aggregates.get('Both')?.scope?.predicate).toEqual(
      q.uncached.binary(
        equals('Status', 'ERROR'),
        { or: {} },
        q.uncached.binary(
          q.uncached.ident('Duration'),
          { greater_than: {} },
          q.uncached.number(1000),
        ),
      ),
    );
    expect(spans.scalars.get('Model')?.columns).toEqual(new Set(['Attributes']));
    expect(spec.scalars.get('Limit')).toEqual({
      body: q.uncached.number(100),
      references: new Set(),
      entry: withEntry(q.cached, 'Limit', q.uncached.number(100)),
    });
    expect([...spec.hidden]).toEqual(['Limit']);
  });

  it('names the top-level scalars that aggregate', () => {
    const view = buildView({
      tables: { spans: tableBinding({}) },
      bindings: { Limit: scalarBinding('100'), Overall: scalarBinding('count()') },
    });
    expect([...buildViewSpec(view, testDialect).aggregating]).toEqual(['Overall']);
  });

  it('classifies authored text by its tree: aggregates promote, windows stay row-level', () => {
    const view = buildView({
      tables: {
        t: tableBinding({
          scalars: {
            Total: 'sum(Duration)',
            Ranked: 'row_number() OVER (ORDER BY ts)',
            Plain: 'Duration',
          },
        }),
      },
    });
    const table = buildViewSpec(view, testDialect).tables.get('t')!;
    expect(
      Object.fromEntries([...table.scalars].map(([name, spec]) => [name, spec.window])),
    ).toEqual({ Ranked: true, Plain: false });
    expect(table.scalars.get('Ranked')?.partition).toEqual({ keys: new Set(), columns: new Set() });
    expect([...table.aggregates.keys()]).toEqual(['Total']);
  });

  it("reads a cumulative counter's scope from its filters, absorbing the epoch-start term", () => {
    const view = buildView({
      tables: {
        metrics: tableBinding({
          derivedScalars: {
            Bytes:
              "sumIf(step, MetricName = 'bytes') + sumIf(Value, (MetricName = 'bytes') AND isNull(BytesPrev))",
            Ratio: 'Bytes / Total',
            Total: 'count()',
          },
        }),
      },
    });
    const table = buildViewSpec(view, testDialect).tables.get('metrics')!;
    expect(table.aggregates.get('Bytes')?.scope?.predicate).toEqual(equals('MetricName', 'bytes'));
    expect(table.aggregates.get('Ratio')?.scope).toBeUndefined();
  });

  it('classifies a table once for every spec built over the same scalars', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          scalars: { Model: "Attributes['model']" },
          derivedScalars: { Errors: "countIf(Status = 'ERROR')" },
        }),
      },
    });
    const first = buildViewSpec(view, testDialect).tables.get('spans')!;
    const second = buildViewSpec(view, testDialect).tables.get('spans')!;
    expect(second.scalars).toBe(first.scalars);
    expect(second.aggregates).toBe(first.aggregates);
  });
});

it('shares expression reads across tables and resolves self-references under each name', () => {
  const shared = scalarNodeOf({ title: 'Adjusted', expression: 'Value + 1' });
  const total = scalarNodeOf({ title: 'Total', expression: 'sum(x)' });
  const row = scalarNodeOf({ title: 'Row', expression: 'x' });
  const body = shared.input.body;
  const visits = vi.spyOn(NodeContext.prototype, 'each');
  const first = prepareScalars(
    testInterning.cached,
    'first',
    new Map([['Value', shared]]),
    testDialect,
    undefined,
  );
  const walks = () => visits.mock.calls.filter(([node]) => node === body).length;
  const initial = walks();
  const second = prepareScalars(
    testInterning.cached,
    'second',
    new Map([
      ['Value', total],
      ['Adjusted', shared],
    ]),
    testDialect,
    undefined,
  );
  expect(initial).toBeGreaterThan(0);
  expect(walks()).toBe(initial);
  visits.mockRestore();

  expect({
    self: [...first.result.scalars.keys()],
    aggregate: [...second.result.aggregates.keys()],
    overridden: [...second.withScalars(new Map([['Value', row.input]])).scalars.keys()],
  }).toEqual({
    self: ['Value'],
    aggregate: ['Value', 'Adjusted'],
    overridden: ['Value', 'Adjusted'],
  });
});

it('keeps the original scalar analysis when another dialect prepares the same node', () => {
  const scalar = scalarNodeOf({ title: 'Total', expression: 'sum(x)' });
  const original = scalar.prepare(testDialect);
  expect(scalar.prepare(new ClickHouseDialect())).not.toBe(original);
  expect(scalar.prepare(testDialect)).toBe(original);
});

it('reclassifies an edited scalar and its readers over the classification it extends', () => {
  const first = scalarNodesOf(
    tableBinding({ scalars: { Value: 'sum(x)', Ratio: 'Value / 2' } }).scalars,
  );
  const prepared = prepareScalars(testInterning.cached, 't', first, testDialect, undefined);
  const changed = new Map([...first, ['Value', scalarNodeOf({ title: 'Value', expression: 'x' })]]);
  expect({
    originalAggregate: prepared.result.aggregates.has('Ratio'),
    changedRow: prepareScalars(
      testInterning.cached,
      't',
      changed,
      testDialect,
      prepared,
    ).result.scalars.has('Ratio'),
  }).toEqual({ originalAggregate: true, changedRow: true });
});

it('extends a base classification, keeping it for every scalar it does not add', () => {
  const base = scalarNodesOf(
    tableBinding({ scalars: { Total: 'sum(x)', Plain: 'x + 1', Ranked: 'row_number() OVER ()' } })
      .scalars,
  );
  const basePrepared = prepareScalars(testInterning.cached, 'base', base, testDialect, undefined);
  const baseResult = basePrepared.result;
  const derived = new Map([
    ...base,
    ...scalarNodesOf({
      Share: { title: 'Share', expression: 'Plain / Total' },
      Twice: { title: 'Twice', expression: 'Plain * 2' },
    }),
  ]);
  const result = prepareScalars(
    testInterning.cached,
    'derived',
    derived,
    testDialect,
    basePrepared,
  ).result;
  expect({
    sharedAggregate: result.aggregates.get('Total') === baseResult.aggregates.get('Total'),
    sharedRow: result.scalars.get('Plain') === baseResult.scalars.get('Plain'),
    sharedWindow: result.scalars.get('Ranked') === baseResult.scalars.get('Ranked'),
    added: [[...result.aggregates.keys()], [...result.scalars.keys()]],
  }).toEqual({
    sharedAggregate: true,
    sharedRow: true,
    sharedWindow: true,
    added: [
      ['Total', 'Share'],
      ['Plain', 'Ranked', 'Twice'],
    ],
  });
});
