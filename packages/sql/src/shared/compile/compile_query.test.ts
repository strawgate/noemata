import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { NodeContext } from '../node_context.ts';
import {
  q,
  QueryBinaryNode,
  QueryUnqualifiedIdentifierNode,
  type QueryNode,
} from '../query_node.ts';
import { referencedTables } from '../table_references.ts';
import { compileQuery } from './compile_query.ts';
import { entryReferences, NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import type { ViewAggregateSpec, ViewSpec, ViewTableSpec } from './view_spec.ts';
import { projectedItem, viewBinding, withEntry } from './view_spec.ts';
import { tableIdentifiers } from './assembly.ts';

describe('compileQuery', () => {
  test("promotes a table's aggregates once", () => {
    let reads = 0;
    const wholePartitions = {
      body: q.uncached.call('whole'),
      references: NO_REFERENCES,
      entry: withEntry(q.cached, 'Errors', q.uncached.call('whole')),
      partition: 'Host',
      members: { keys: new Set<string>(), columns: new Set(['Host']) },
    };
    const aggregate: ViewAggregateSpec = {
      body: q.uncached.call('declared'),
      references: NO_REFERENCES,
      entry: withEntry(q.cached, 'Errors', q.uncached.call('declared')),
      derived: false,
      measured: false,
      get wholePartitions() {
        reads += 1;
        return wholePartitions;
      },
    };
    const table: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map(),
      aggregates: new Map([['Errors', aggregate]]),
    };
    const spec: ViewSpec = {
      tables: {
        size: 1,
        keys: () => ['t'],
        get: (alias) => (alias === 't' ? table : undefined),
        declaring: (name) => (name === 'Errors' ? ['t'] : []),
      },
      scalars: new Map(),
      aggregating: new Set(),
      hidden: new Set(),
      parameters: {},
      build: testInterning.cached,
    };
    const query = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('Errors'))],
      from: q.uncached.ident('t'),
      // Groups that split `Host` partitions keep the declared body, so promotion copies no aggregate.
      group_by: [q.uncached.ident('Other')],
    });
    compileQuery(query, spec, structuralDialect);
    expect(reads).toBe(1);
  });

  test("walks a table's WHERE once when the compile's reach reads the table", () => {
    const where = q.uncached.binary(q.uncached.ident('Kind'), { equal: {} }, q.uncached.number(1));
    const visits = vi.spyOn(NodeContext.prototype, 'visit');
    const table = (name: string, filtered: boolean): ViewTableSpec => ({
      ...tableIdentifiers(q.cached, name, name),
      table: name,
      ...(filtered ? { where } : {}),
      scalars: new Map(),
      aggregates: new Map(),
    });
    const tables = new Map([
      ['t', table('t', true)],
      ['u', table('u', false)],
    ]);
    const spec: ViewSpec = {
      tables: {
        size: tables.size,
        keys: () => tables.keys(),
        get: (alias) => tables.get(alias),
        declaring: () => [],
      },
      scalars: new Map(),
      aggregating: new Set(),
      hidden: new Set(),
      parameters: {},
      build: testInterning.cached,
    };
    // With two tables in `FROM` the level has no sole table, so the compile's reach reads each table when it reaches its name.
    const query = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('x'))],
      from: q.uncached.join({
        cross: { left: q.uncached.ident('t'), right: q.uncached.ident('u') },
      }),
    });
    compileQuery(query, spec, structuralDialect);
    expect(visits.mock.calls.filter(([node]) => node === where).length).toBe(1);
    visits.mockRestore();
  });

  test('stops source analysis at a binding that could name a physical column', () => {
    // The counted nodes are built with their classes: `q.uncached` returns the node the cached
    // constructors built for an equal body, which another test file in the worker may have
    // built, and the query's `Start` item would then be the binding's body.
    const column = new QueryUnqualifiedIdentifierNode('Value');
    const scalar = new QueryBinaryNode({
      left: q.uncached.ident('Raw'),
      operator: { multiply: {} },
      right: q.uncached.number(2),
    });
    const binding = new QueryUnqualifiedIdentifierNode('Start');
    const where = new QueryBinaryNode({
      left: q.uncached.ident('Kind'),
      operator: { equal: {} },
      right: q.uncached.number(1),
    });
    const table: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      where,
      scalars: new Map([
        [
          'Value',
          {
            body: scalar,
            item: projectedItem(q.cached, 'Value', scalar),
            references: entryReferences(scalar, structuralDialect),
            internal: false,
            window: false,
            columns: new Set(['Raw']),
            readsColumn: true,
            wholeColumns: true,
          },
        ],
      ]),
      aggregates: new Map(),
    };
    const spec: ViewSpec = {
      tables: {
        size: 1,
        keys: () => ['t'],
        get: (alias) => (alias === 't' ? table : undefined),
        declaring: (name) => (name === 'Value' ? ['t'] : []),
      },
      scalars: new Map([['Start', viewBinding(q.cached, 'Start', binding, structuralDialect)]]),
      aggregating: new Set(),
      hidden: new Set(['Start']),
      parameters: {},
      build: testInterning.cached,
    };
    const query = q.uncached.select({
      items: [q.uncached.selectItem(column), q.uncached.selectItem(q.uncached.ident('Start'))],
      from: q.uncached.ident('t'),
    });
    const visits = vi.spyOn(NodeContext.prototype, 'visit');
    compileQuery(query, spec, structuralDialect);
    const walks = (node: unknown) =>
      visits.mock.calls.filter(([visited]) => visited === node).length;
    expect({ where: walks(where), scalar: walks(scalar), binding: walks(binding) }).toEqual({
      where: 1,
      scalar: 1,
      binding: 0,
    });
    visits.mockRestore();
  });

  test('compiles a query whose WITH entries a list slot supplies', () => {
    const spec: ViewSpec = {
      tables: { size: 0, keys: () => [].values(), get: () => undefined, declaring: () => [] },
      scalars: new Map(),
      aggregating: new Set(),
      hidden: new Set(),
      parameters: {},
      build: testInterning.cached,
    };
    const cte = q.uncached.cte(
      q.uncached.unqualifiedIdentifier('c'),
      q.uncached.select({ items: [q.uncached.selectStar()], from: q.uncached.ident('ext') }),
    );
    const slotted = q.template('statement', { ctes: { list: ['cte', 'cse'] } }, ({ ctes }, tq) =>
      tq.select({ with: { entries: ctes }, items: [tq.selectStar()], from: tq.ident('c') }),
    );
    const listed = q.template('statement', { ctes: { list: ['cte', 'cse'] } }, ({ ctes }, tq) =>
      tq.select({ with: { entries: [ctes] }, items: [tq.selectStar()], from: tq.ident('c') }),
    );
    const tables = (root: QueryNode) => [
      ...referencedTables(compileQuery(root, spec, structuralDialect), structuralDialect.context),
    ];
    expect(tables(slotted.bind({ ctes: [cte] }))).toEqual(tables(listed.bind({ ctes: [cte] })));
    expect(tables(slotted.bind({ ctes: [cte] }))).toEqual(['ext']);
  });
});
