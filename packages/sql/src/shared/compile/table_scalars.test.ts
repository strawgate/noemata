import { describe, expect, test } from 'vitest';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { absoluteTemplate } from '../testing/slot_templates.ts';
import type { QueryExpressionNode } from '../query_node.ts';
import { CyclicScalarDependencyError } from './compile_errors.ts';
import { classifyTableScalars, PreparedScalar, PreparedTableScalars } from './table_scalars.ts';
import type { TableScalar } from './table_scalars.ts';
import { splitScope } from './narrowing.ts';
import { structuralDialect } from './test_dialect.ts';
import { projectedItem, withEntry } from './view_spec.ts';
import { structuralKey } from './with_entries.ts';

const equals = (column: string) =>
  q.uncached.binary(q.uncached.ident(column), { equal: {} }, q.uncached.number(1));
const sum = (of: QueryExpressionNode, filter?: QueryExpressionNode) =>
  q.uncached.aggregate('sum', { expressions: [of] }, filter === undefined ? undefined : { filter });
const plus = (left: QueryExpressionNode, right: QueryExpressionNode) =>
  q.uncached.binary(left, { add: {} }, right);
const or = (left: QueryExpressionNode, right: QueryExpressionNode) =>
  q.uncached.binary(left, { or: {} }, right);

const scalar = (body: QueryExpressionNode, flags: Partial<TableScalar> = {}): TableScalar => ({
  body,
  derived: false,
  internal: false,
  ...flags,
});

function prepare(definitions: ReadonlyMap<string, TableScalar>): PreparedTableScalars {
  const prepared = new Map<string, PreparedScalar>();
  for (const [name, input] of definitions) {
    prepared.set(name, new PreparedScalar(input, structuralDialect));
  }
  return new PreparedTableScalars(q.cached, 't', prepared, structuralDialect);
}

const classify = (scalars: Record<string, TableScalar>) => {
  const { scalars: rows, aggregates } = classifyTableScalars(
    q.cached,
    't',
    new Map(Object.entries(scalars)),
    structuralDialect,
  );
  return {
    rows: Object.fromEntries([...rows].map(([name, spec]) => [name, spec.window])),
    aggregates: Object.fromEntries(
      [...aggregates].map(([name, spec]) => [name, spec.scope?.predicate]),
    ),
  };
};

describe('classifyTableScalars', () => {
  test('promotes an aggregate and the scalars that read it, carrying the filter as the scope', () => {
    expect(
      classify({
        SumX: scalar(sum(q.uncached.ident('X'), equals('a'))),
        Total: scalar(plus(q.uncached.ident('SumX'), q.uncached.number(1))),
        Model: scalar(q.uncached.ident('m')),
      }),
    ).toEqual({
      rows: { Model: false },
      aggregates: { SumX: equals('a'), Total: equals('a') },
    });
  });

  test('a window keeps a scalar row-level and marks what reads it; an aggregate over it is promoted', () => {
    const ranked = q.uncached.over(
      q.uncached.call('row_number'),
      q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    );
    expect(
      classify({
        Ranked: scalar(ranked),
        Wrapped: scalar(plus(q.uncached.ident('Ranked'), q.uncached.number(1))),
        SumWrapped: scalar(plus(sum(q.uncached.ident('X')), q.uncached.ident('Ranked'))),
      }),
    ).toEqual({
      rows: { Ranked: true, Wrapped: true },
      aggregates: { SumWrapped: undefined },
    });
  });

  test('unions the scopes it composes, absorbing a filter that only narrows another', () => {
    const where = equals('m');
    const born = q.uncached.call('isNull', [q.uncached.ident('Prev')]);
    expect(
      classify({
        Counter: scalar(
          plus(
            sum(q.uncached.ident('step'), where),
            sum(q.uncached.ident('Value'), q.uncached.binary(where, { and: {} }, born)),
          ),
        ),
        Ticks: scalar(sum(q.uncached.ident('T'), equals('k'))),
        Both: scalar(plus(q.uncached.ident('Counter'), q.uncached.ident('Ticks'))),
        Ratio: scalar(
          q.uncached.binary(q.uncached.ident('Counter'), { divide: {} }, q.uncached.ident('All')),
        ),
        All: scalar(sum(q.uncached.ident('X'))),
      }).aggregates,
    ).toEqual({
      Counter: where,
      Ticks: equals('k'),
      Both: or(where, equals('k')),
      Ratio: undefined,
      All: undefined,
    });
  });

  test('leaves a scope unset when only a window scalar would remain in it', () => {
    const prev = q.uncached.over(
      q.uncached.call('lagInFrame', [q.uncached.ident('v')]),
      q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    );
    expect(
      classify({
        Prev: scalar(prev),
        Born: scalar(
          sum(q.uncached.ident('v'), q.uncached.call('isNull', [q.uncached.ident('Prev')])),
        ),
      }).aggregates,
    ).toEqual({ Born: undefined });
  });

  test('reads a scalar naming itself as the physical column, and ignores names that bind nothing', () => {
    expect(
      classify({
        Duration: scalar(q.uncached.ident('Duration')),
        S: scalar(plus(q.uncached.ident('BaseColumn'), q.uncached.number(1))),
      }),
    ).toEqual({ rows: { Duration: false, S: false }, aggregates: {} });
  });

  test('refuses a cycle, naming the path', () => {
    expect(() =>
      classify({
        A: scalar(plus(q.uncached.ident('B'), q.uncached.number(1))),
        B: scalar(plus(q.uncached.ident('C'), q.uncached.number(1))),
        C: scalar(q.uncached.ident('A')),
      }),
    ).toThrow(CyclicScalarDependencyError);
    expect(() =>
      classify({
        A: scalar(plus(q.uncached.ident('B'), q.uncached.number(1))),
        B: scalar(q.uncached.ident('A')),
      }),
    ).toThrow(/Cyclic scalar dependency in table "t": A -> B -> A/);
  });

  test('promotes text it cannot read, with no scope', () => {
    expect(classify({ Opaque: scalar(q.uncached.syntax.expression('count()')) })).toEqual({
      rows: {},
      aggregates: { Opaque: undefined },
    });
  });

  test('carries the placement facts through', () => {
    const { scalars, aggregates } = classifyTableScalars(
      q.cached,
      't',
      new Map([
        ['Helper', scalar(q.uncached.ident('x'), { internal: true, derived: true })],
        ['Rate', scalar(sum(q.uncached.ident('x'), equals('a')), { derived: true })],
      ]),
      structuralDialect,
    );
    expect(scalars.get('Helper')).toEqual({
      body: q.uncached.ident('x'),
      item: projectedItem(q.cached, 'Helper', q.uncached.ident('x')),
      references: new Set(['x']),
      internal: true,
      window: false,
      columns: new Set(['x']),
      readsColumn: true,
      wholeColumns: true,
    });
    expect(aggregates.get('Rate')).toEqual({
      body: sum(q.uncached.ident('x'), equals('a')),
      references: new Set(['x', 'a']),
      entry: withEntry(q.cached, 'Rate', sum(q.uncached.ident('x'), equals('a'))),
      derived: true,
      measured: true,
      scope: { predicate: equals('a'), disjuncts: splitScope(equals('a'), structuralDialect) },
    });
  });

  test('records whether a scalar reads a column, and whether it reads columns whole', () => {
    const key = (map: QueryExpressionNode) => q.uncached.subscript(map, q.uncached.string('k'));
    const { scalars } = classifyTableScalars(
      q.cached,
      't',
      new Map([
        ['Whole', scalar(q.uncached.ident('x'))],
        ['Keyed', scalar(key(q.uncached.ident('m')))],
        ['ThroughKeyed', scalar(plus(q.uncached.ident('Keyed'), q.uncached.number(1)))],
        ['Constant', scalar(q.uncached.number(1))],
        ['KeyOfConstant', scalar(key(q.uncached.ident('Constant')))],
        ['Self', scalar(key(q.uncached.ident('Self')))],
      ]),
      structuralDialect,
    );
    expect(
      Object.fromEntries(
        [...scalars].map(([name, { readsColumn, wholeColumns }]) => [
          name,
          { readsColumn, wholeColumns },
        ]),
      ),
    ).toEqual({
      Whole: { readsColumn: true, wholeColumns: true },
      Keyed: { readsColumn: true, wholeColumns: false },
      ThroughKeyed: { readsColumn: true, wholeColumns: false },
      Constant: { readsColumn: false, wholeColumns: true },
      KeyOfConstant: { readsColumn: false, wholeColumns: true },
      // A scalar's own name inside its body reads the column it shadows.
      Self: { readsColumn: true, wholeColumns: false },
    });
  });

  test('resolves the columns a scalar reads and the members of a window partition', () => {
    const key = q.uncached.call('cityHash64', [
      q.uncached.ident('Service'),
      q.uncached.ident('Metric'),
    ]);
    const spec = q.uncached.windowSpecification({ partition_by: [q.uncached.ident('Key')] });
    const { scalars } = classifyTableScalars(
      q.cached,
      't',
      new Map([
        ['Key', scalar(key, { internal: true })],
        [
          'Series',
          scalar(key, {
            internal: true,
            determines: [q.uncached.ident('Service'), q.uncached.ident('Metric')],
          }),
        ],
        [
          'Prev',
          scalar(q.uncached.over(q.uncached.call('lagInFrame', [q.uncached.ident('Value')]), spec)),
        ],
        [
          'SeriesPrev',
          scalar(
            q.uncached.over(
              q.uncached.call('lagInFrame', [q.uncached.ident('Value')]),
              q.uncached.windowSpecification({ partition_by: [q.uncached.ident('Series')] }),
            ),
          ),
        ],
        [
          'Rank',
          scalar(
            q.uncached.over(q.uncached.call('row_number'), q.uncached.windowSpecification({})),
          ),
        ],
        [
          'Named',
          scalar(
            q.uncached.over(
              q.uncached.call('row_number'),
              q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
            ),
          ),
        ],
        ['Opaque', scalar(q.uncached.syntax.expression('x'))],
      ]),
      structuralDialect,
    );
    const shape = (name: string) => {
      const { columns, partition } = scalars.get(name)!;
      return {
        columns: columns === undefined ? undefined : [...columns].sort(),
        partition:
          partition === undefined
            ? undefined
            : { keys: [...partition.keys].sort(), columns: [...partition.columns].sort() },
      };
    };
    const keyOf = (node: QueryExpressionNode) => structuralKey(node);
    expect(shape('Key')).toEqual({ columns: ['Metric', 'Service'], partition: undefined });
    // A hash that declares nothing is its own member; one that declares
    // `determines` stands for the expressions it determines.
    expect(shape('Prev')).toEqual({
      columns: ['Metric', 'Service', 'Value'],
      partition: { keys: [keyOf(key)], columns: [] },
    });
    expect(shape('SeriesPrev').partition).toEqual({
      keys: [keyOf(q.uncached.ident('Metric')), keyOf(q.uncached.ident('Service'))].sort(),
      columns: ['Metric', 'Service'],
    });
    expect(shape('Rank')).toEqual({ columns: [], partition: { keys: [], columns: [] } });
    expect(shape('Named')).toEqual({ columns: [], partition: { keys: [], columns: [] } });
    expect(scalars.has('Opaque')).toBe(false);
  });

  test('marks an aggregate measured when it is derived or combines only measured aggregates', () => {
    const { aggregates } = classifyTableScalars(
      q.cached,
      't',
      new Map([
        ['Busy', scalar(sum(q.uncached.ident('x'), equals('a')), { derived: true })],
        ['Cores', scalar(sum(q.uncached.ident('y'), equals('b')), { derived: true })],
        ['Rows', scalar(sum(q.uncached.ident('z')))],
        [
          'Share',
          scalar(
            q.uncached.binary(q.uncached.ident('Busy'), { divide: {} }, q.uncached.ident('Cores')),
          ),
        ],
        [
          'RowShare',
          scalar(
            q.uncached.binary(q.uncached.ident('Busy'), { divide: {} }, q.uncached.ident('Rows')),
          ),
        ],
        [
          'PlusOwn',
          scalar(plus(q.uncached.ident('Busy'), sum(q.uncached.ident('z'), equals('c')))),
        ],
        ['Nested', scalar(plus(q.uncached.ident('Share'), q.uncached.number(1)))],
      ]),
      structuralDialect,
    );
    expect(
      Object.fromEntries([...aggregates].map(([name, spec]) => [name, spec.measured])),
    ).toEqual({
      Busy: true,
      Cores: true,
      Rows: false,
      Share: true,
      RowShare: false,
      PlusOwn: false,
      Nested: true,
    });
  });

  test('resolves the partition of a window-free body to the members its scalar determines', () => {
    const epoch = q.uncached.call('cityHash64', [
      q.uncached.ident('Host'),
      q.uncached.ident('Start'),
    ]);
    const prev = q.uncached.over(
      q.uncached.call('lagInFrame', [q.uncached.ident('Value')]),
      q.uncached.windowSpecification({ partition_by: [q.uncached.ident('Epoch')] }),
    );
    const host = q.uncached.subscript(q.uncached.ident('Resource'), q.uncached.string('host'));
    const wholePartitions = (body: QueryExpressionNode, partition = 'Epoch') => {
      const { aggregates } = classifyTableScalars(
        q.cached,
        't',
        new Map([
          ['Host', scalar(host)],
          [
            'Epoch',
            scalar(epoch, {
              internal: true,
              determines: [q.uncached.ident('Host'), q.uncached.ident('Start')],
            }),
          ],
          ['Prev', scalar(prev, { internal: true })],
          [
            'Rate',
            scalar(sum(plus(q.uncached.ident('Value'), q.uncached.ident('Prev'))), {
              derived: true,
              wholePartitions: { body, partition },
            }),
          ],
        ]),
        structuralDialect,
      );
      const read = aggregates.get('Rate')!.wholePartitions;
      return read === undefined
        ? undefined
        : {
            ...read,
            members: { keys: [...read.members.keys].sort(), columns: [...read.members.columns] },
          };
    };
    const body = sum(q.uncached.ident('Value'));
    expect(wholePartitions(body)).toEqual({
      body,
      references: new Set(['Value']),
      entry: withEntry(q.cached, 'Rate', body),
      partition: 'Epoch',
      members: {
        keys: [structuralKey(host), structuralKey(q.uncached.ident('Start'))].sort(),
        columns: ['Start'],
      },
    });
    // A body that still reads a window, or reads no aggregate, keeps none.
    expect(wholePartitions(sum(q.uncached.ident('Prev')))).toBeUndefined();
    expect(wholePartitions(q.uncached.ident('Value'))).toBeUndefined();
  });
});

describe('PreparedTableScalars', () => {
  test('shares fixed classifications and recomputes transitive dependencies of a supplied scalar', () => {
    const definitions = new Map([
      ['Reading', scalar(q.uncached.ident('Value'))],
      ['Ratio', scalar(plus(q.uncached.ident('Reading'), q.uncached.number(1)))],
      ['Fixed', scalar(sum(q.uncached.ident('Other')))],
    ]);
    const prepared = prepare(definitions);
    const overrides = new Map([['Reading', scalar(sum(q.uncached.ident('Value')))]]);
    const result = prepared.withScalars(overrides);
    expect(result).toEqual(
      classifyTableScalars(
        q.cached,
        't',
        new Map([...definitions, ...overrides]),
        structuralDialect,
      ),
    );
    expect({
      fixed: result.aggregates.get('Fixed') === prepared.result.aggregates.get('Fixed'),
      promoted: result.aggregates.has('Ratio'),
      original: prepared.result.scalars.has('Ratio'),
      unchanged: prepared.withScalars(new Map()) === prepared.result,
    }).toEqual({ fixed: true, promoted: true, original: true, unchanged: true });
  });

  test('invalidates physical-name references when a new scalar shadows that name', () => {
    const definitions = new Map([
      ['Ratio', scalar(plus(q.uncached.ident('Reading'), q.uncached.number(1)))],
    ]);
    const prepared = prepare(definitions);
    const overrides = new Map([['Reading', scalar(sum(q.uncached.ident('Value')))]]);
    expect(prepared.withScalars(overrides)).toEqual(
      classifyTableScalars(
        q.cached,
        't',
        new Map([...definitions, ...overrides]),
        structuralDialect,
      ),
    );
    expect(() =>
      prepared.withScalars(new Map([['Reading', scalar(q.uncached.ident('Ratio'))]])),
    ).toThrow(CyclicScalarDependencyError);
  });

  test('recomputes window partitions when an overridden scalar changes determinants', () => {
    const definitions = new Map([
      ['Series', scalar(q.uncached.ident('Hash'), { determines: [q.uncached.ident('Service')] })],
      [
        'Previous',
        scalar(
          q.uncached.over(
            q.uncached.call('lagInFrame', [q.uncached.ident('Value')]),
            q.uncached.windowSpecification({ partition_by: [q.uncached.ident('Series')] }),
          ),
        ),
      ],
    ]);
    const prepared = prepare(definitions);
    const overrides = new Map([
      ['Series', scalar(q.uncached.ident('Hash'), { determines: [q.uncached.ident('Host')] })],
    ]);
    const result = prepared.withScalars(overrides);
    expect(result).toEqual(
      classifyTableScalars(
        q.cached,
        't',
        new Map([...definitions, ...overrides]),
        structuralDialect,
      ),
    );
    expect(result.scalars.get('Previous')).not.toBe(prepared.result.scalars.get('Previous'));
  });
});

test('classifies the supplied graph when an override breaks a cycle in the definition', () => {
  const definitions = new Map([
    ['_ts', scalar(q.uncached.ident('TimestampAlias'))],
    ['TimestampAlias', scalar(q.uncached.ident('_ts'))],
    ['Fixed', scalar(q.uncached.ident('Value'))],
  ]);
  const prepared = prepare(definitions);
  const overrides = new Map([['_ts', scalar(q.uncached.ident('PhysicalTimestamp'))]]);
  expect(prepared.withScalars(overrides)).toEqual(
    classifyTableScalars(q.cached, 't', new Map([...definitions, ...overrides]), structuralDialect),
  );
  expect(() => prepared.result).toThrow(CyclicScalarDependencyError);
});

test('preserves a closed window when a separate context scalar changes', () => {
  const definitions = new Map([
    [
      'Previous',
      scalar(
        q.uncached.over(
          q.uncached.call('lagInFrame', [q.uncached.ident('Value')]),
          q.uncached.windowSpecification({ partition_by: [q.uncached.ident('Service')] }),
        ),
      ),
    ],
  ]);
  const prepared = prepare(definitions);
  const base = prepared.result;
  expect(
    prepared
      .withScalars(new Map([['_ts', scalar(q.uncached.ident('Timestamp'))]]))
      .scalars.get('Previous'),
  ).toBe(base.scalars.get('Previous'));
});

test('recomputes whole-partition metadata after an indirect determinant changes', () => {
  const definitions = new Map([
    ['Identity', scalar(q.uncached.ident('Service'))],
    ['Series', scalar(q.uncached.ident('Hash'), { determines: [q.uncached.ident('Identity')] })],
    [
      'Rate',
      scalar(sum(q.uncached.ident('Value')), {
        derived: true,
        wholePartitions: { body: sum(q.uncached.ident('Value')), partition: 'Series' },
      }),
    ],
  ]);
  const prepared = prepare(definitions);
  const base = prepared.result;
  const overrides = new Map([['Identity', scalar(q.uncached.ident('Host'))]]);
  const result = prepared.withScalars(overrides);
  expect(result).toEqual(
    classifyTableScalars(q.cached, 't', new Map([...definitions, ...overrides]), structuralDialect),
  );
  expect(result.aggregates.get('Rate')).not.toBe(base.aggregates.get('Rate'));
  expect(prepared.withScalars(new Map())).toBe(base);
});

test('classifies invocation bodies read through their arguments', () => {
  /** `sum(abs(value), extra…) FILTER (WHERE filter)`. */
  const filtered = q.template(
    { value: 'expression', filter: { optional: 'expression' }, extra: { list: 'expression' } },
    ({ value, filter, extra }, tq) =>
      tq.aggregate('sum', { expressions: [absoluteTemplate.nest({ value }), extra] }, { filter }),
  );
  const scalars: Record<string, TableScalar> = {
    Total: scalar(filtered.bind({ value: q.uncached.ident('v'), filter: equals('a'), extra: [] }), {
      derived: true,
    }),
    Wide: scalar(
      filtered.bind({
        value: q.uncached.ident('v'),
        filter: undefined,
        extra: [q.uncached.ident('w')],
      }),
    ),
    Both: scalar(plus(q.uncached.ident('Total'), q.uncached.ident('Wide'))),
    Row: scalar(absoluteTemplate.bind({ value: q.uncached.ident('Wide2') })),
  };
  const serialize = (classified: ReturnType<typeof classifyTableScalars>) => ({
    rows: Object.fromEntries(
      [...classified.scalars].map(([name, spec]) => [
        name,
        [spec.window, [...(spec.columns ?? [])]],
      ]),
    ),
    aggregates: Object.fromEntries(
      [...classified.aggregates].map(([name, spec]) => [
        name,
        [spec.measured, spec.scope === undefined ? undefined : structuralKey(spec.scope.predicate)],
      ]),
    ),
  });
  const plain = serialize(
    classifyTableScalars(
      q.cached,
      't',
      new Map(Object.entries(expandInvocations(scalars))),
      structuralDialect,
    ),
  );
  const { result, builds } = countingBuilds(() =>
    serialize(
      classifyTableScalars(q.cached, 't', new Map(Object.entries(scalars)), structuralDialect),
    ),
  );
  expect({ result, builds }).toEqual({ result: plain, builds: 0 });
  expect(plain.aggregates).toEqual({
    Total: [true, structuralKey(equals('a'))],
    Wide: [false, undefined],
    Both: [false, undefined],
  });
});
