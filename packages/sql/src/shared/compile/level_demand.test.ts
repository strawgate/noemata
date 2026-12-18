import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryExpressionNode, type QuerySelectNode } from '../query_node.ts';
import { NodeContext } from '../node_context.ts';
import { NodeRead } from '../node_read.ts';
import { referencedTables } from '../table_references.ts';
import { tableIdentifiers } from './assembly.ts';
import { compileQuery } from './compile_query.ts';
import type { LevelDemandResult } from './level_demand.ts';
import { levelDemand } from './level_demand.ts';
import { LevelTableReplacement } from './level_table_replacement.ts';
import { splitScope } from './narrowing.ts';
import { ScalarExpressions } from './scalar_expressions.ts';
import { NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import type { ViewAggregateSpec, ViewSpec, ViewTableSpec } from './view_spec.ts';
import { viewBinding, withEntry } from './view_spec.ts';

/** An aggregate scalar `name` whose body reads no name. */
function aggregate(name: string): ViewAggregateSpec {
  const body = q.uncached.call(`${name}Body`);
  return {
    body,
    references: NO_REFERENCES,
    entry: withEntry(q.cached, name, body),
    derived: false,
    measured: false,
  };
}

const table: ViewTableSpec = {
  ...tableIdentifiers(q.cached, 't', 't'),
  scalars: new Map(),
  aggregates: new Map([['Total', aggregate('Total')]]),
};

const ident = (name: string) => q.uncached.ident(name);

const spec: ViewSpec = {
  tables: {
    size: 2,
    keys: () => ['t', 'u'],
    get: (alias) =>
      alias === 't'
        ? table
        : alias === 'u'
          ? { ...table, ...tableIdentifiers(q.cached, 'u', 'u') }
          : undefined,
    declaring: (name) => (name === 'Total' ? ['t', 'u'] : []),
  },
  scalars: new Map([
    // `Loop` and `Back` read each other; the walk reads each binding once.
    [
      'Loop',
      viewBinding(
        q.cached,
        'Loop',
        q.uncached.binary(ident('Back'), { add: {} }, ident('Host')),
        structuralDialect,
      ),
    ],
    [
      'Back',
      viewBinding(
        q.cached,
        'Back',
        q.uncached.binary(ident('Loop'), { add: {} }, ident('Total')),
        structuralDialect,
      ),
    ],
  ]),
  aggregating: new Set(),
  hidden: new Set(['Loop', 'Back', 'External']),
  parameters: {},
  build: testInterning.cached,
};

function select(items: QueryExpressionNode[], extra: { where?: QueryExpressionNode } = {}) {
  return q.uncached.select({
    items: items.map((item) => q.uncached.selectItem(item)),
    from: ident('t'),
    ...extra,
  });
}

function serialize(result: LevelDemandResult) {
  if ('refusal' in result) {
    return { refusal: result.refusal.code };
  }
  const { demand } = result;
  return {
    rows: [...demand.rows].sort(),
    aggregates: [...demand.aggregates].sort(),
    bindings: [...demand.bindings].sort(),
  };
}

describe('levelDemand', () => {
  test('follows bindings that read each other once, and keeps outer names apart', () => {
    expect(
      serialize(
        levelDemand(
          select([ident('Loop'), ident('External')]),
          't',
          table,
          spec,
          structuralDialect,
          null,
        ),
      ),
    ).toEqual({ rows: ['Host'], aggregates: ['Total'], bindings: ['Back', 'External', 'Loop'] });
  });

  test('reports an aggregate call in a select item and refuses one in the WHERE', () => {
    const call = () => q.uncached.aggregate('sum', { expressions: [ident('Value')] });
    const reported = levelDemand(
      select([call(), call()]),
      't',
      table,
      spec,
      structuralDialect,
      null,
    );
    expect({
      ...serialize(reported),
      inline:
        'demand' in reported
          ? [...reported.demand.inline.values()].map((inline) => [...inline.rows])
          : [],
    }).toEqual({ rows: [], aggregates: [], bindings: [], inline: [['Value']] });
    expect(
      serialize(
        levelDemand(
          select([ident('Total')], {
            where: q.uncached.binary(call(), { greater_than: {} }, ident('Total')),
          }),
          't',
          table,
          spec,
          structuralDialect,
          null,
        ),
      ),
    ).toEqual({ refusal: 'inline_aggregate' });
  });

  test('reads an output alias in a GROUPING argument as its item', () => {
    const level = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.call('outcome', [ident('IsError')])),
          q.uncached.unqualifiedIdentifier('Outcome'),
        ),
        q.uncached.selectItem(q.uncached.call('GROUPING', [ident('Outcome')])),
        q.uncached.selectItem(ident('Total')),
      ],
      from: ident('t'),
      group_by: [q.uncached.groupingSets([[ident('Outcome')], []])],
    });
    expect(serialize(levelDemand(level, 't', table, spec, structuralDialect, null))).toEqual({
      rows: ['IsError'],
      aggregates: ['Total'],
      bindings: [],
    });
  });

  test('reads a level through a template invocation', () => {
    const template = q.template('statement', { value: 'expression' }, ({ value }, tq) =>
      tq.select({ items: [tq.selectItem(value)], from: tq.ident('t') }),
    );
    expect(
      serialize(
        levelDemand(
          template.bind({ value: ident('Total') }),
          't',
          table,
          spec,
          structuralDialect,
          null,
        ),
      ),
    ).toEqual({ rows: [], aggregates: ['Total'], bindings: [] });
  });
});

describe('CompileOptions.levelTable', () => {
  test('is called once for a level with a sole table and computes the demand only on request', () => {
    const reads: string[] = [];
    compileQuery(select([ident('Total')]), spec, structuralDialect, {
      levelTable: (read) => {
        reads.push(read.alias);
        expect(read.demand()).toBe(read.demand());
        return undefined;
      },
    });
    const joined = q.uncached.select({
      items: [q.uncached.selectItem(ident('x'))],
      from: q.uncached.join({ cross: { left: ident('t'), right: ident('u') } }),
    });
    compileQuery(joined, spec, structuralDialect, {
      levelTable: (read) => {
        reads.push(read.alias);
        return undefined;
      },
    });
    expect(reads).toEqual(['t']);
  });

  test('shares the check for references outside FROM with scan narrowing', () => {
    const query = select([ident('Total')]);
    const visits = vi.spyOn(NodeContext.prototype, 'each');
    const walks = () => visits.mock.calls.filter(([node]) => node === query).length;
    compileQuery(query, spec, structuralDialect);
    const baseline = walks();
    visits.mockClear();
    compileQuery(query, spec, structuralDialect, {
      levelTable: (read) => {
        expect(read.referencesOutsideFrom).toBe(false);
        return LevelTableReplacement.of(table);
      },
    });
    expect(baseline).toBeGreaterThan(0);
    expect(walks()).toBe(baseline);
    visits.mockRestore();
  });

  test('checks the rewritten select when a rollup satisfies a filter that names the table', () => {
    const where = q.uncached.binary(ident('t'), { equal: {} }, q.uncached.number(1));
    const predicate = q.uncached.binary(ident('Kind'), { equal: {} }, q.uncached.number(1));
    const total = {
      ...aggregate('Total'),
      scope: { predicate, disjuncts: splitScope(predicate, structuralDialect) },
    };
    const replaced = { ...table, aggregates: new Map([['Total', total]]) };
    const compiled = compileQuery(select([ident('Total')], { where }), spec, structuralDialect, {
      levelTable: (read) => {
        expect(read.referencesOutsideFrom).toBe(true);
        return new LevelTableReplacement(
          replaced,
          new Map(),
          new Map(),
          new Set([where.structuralKey]),
          ScalarExpressions.NONE,
        );
      },
    });
    const entries = NodeRead.of(compiled as QuerySelectNode).node.body.with?.entries;
    const source = entries?.find((entry) => entry.kind === 'cte')?.body.body;
    expect(source?.kind === 'select' && source.body.where).toEqual(predicate);
  });

  test('promotes the aggregates of the replaced spec', () => {
    const replaced: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 'stored'),
      scalars: new Map(),
      aggregates: new Map([['Total', aggregate('Stored')]]),
    };
    const compiled = compileQuery(select([ident('Total')]), spec, structuralDialect, {
      levelTable: () => LevelTableReplacement.of(replaced),
    });
    const entries = NodeRead.of(compiled as QuerySelectNode).node.body.with?.entries ?? [];
    expect({
      tables: [...referencedTables(compiled, structuralDialect.context)],
      stored: entries.includes(replaced.aggregates.get('Total')!.entry),
      declared: entries.includes(table.aggregates.get('Total')!.entry),
    }).toEqual({ tables: ['stored'], stored: true, declared: false });
  });
});
