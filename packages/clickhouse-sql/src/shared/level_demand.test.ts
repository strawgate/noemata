import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import {
  q,
  withLevelContext,
  type QueryNode,
  type QueryRelationNode,
} from '@noemata/sql/query_node.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { LevelDemandResult, ReplacedExpressions } from '@noemata/sql/compile/level_demand.ts';
import { levelDemand } from '@noemata/sql/compile/level_demand.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import { LevelTableReplacement } from '@noemata/sql/compile/level_table_replacement.ts';
import { ScalarExpressions } from '@noemata/sql/compile/scalar_expressions.ts';
import { UnmappedInlineAggregateError } from '@noemata/sql/compile/level_table_replacement_errors.ts';
import { classifyTableScalars, type TableScalar } from '@noemata/sql/compile/table_scalars.ts';
import type { ViewSpec, ViewTableSpec, ViewTables } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding } from '@noemata/sql/compile/view_spec.ts';
import { clickhouseDialect as dialect } from './dialect.ts';

/** The expression `sql`, parsed. */
function expression(sql: string) {
  return dialect.parseExpressionOrThrow(q.uncached, sql);
}

/** The table `table` under `alias` with the row scalars and aggregates `scalars` declares in SQL. */
function tableSpec(
  alias: string,
  table: string,
  scalars: Record<string, string>,
  extra: Partial<ViewTableSpec> = {},
): ViewTableSpec {
  const declared = new Map<string, TableScalar>(
    Object.entries(scalars).map(([name, sql]) => [
      name,
      { body: expression(sql), derived: false, internal: false },
    ]),
  );
  return {
    ...tableIdentifiers(q.cached, alias, table),
    ...classifyTableScalars(q.cached, table, declared, dialect),
    ...extra,
  };
}

const TRACE_SCALARS = {
  Operation: 'SpanName',
  IsError: "StatusCode = 'Error'",
  _time_bucket: 'toStartOfInterval(Timestamp, INTERVAL 1 MINUTE)',
  RequestCount: 'count()',
  ErrorCount: 'countIf(IsError)',
  ErrorRate: 'ErrorCount / RequestCount',
};

const traces = tableSpec('otel_traces', 'otel_traces', TRACE_SCALARS);

function tables(...specs: ViewTableSpec[]): ViewTables {
  const byAlias = new Map(specs.map((spec) => [spec.alias.body, spec]));
  return {
    size: byAlias.size,
    keys: () => byAlias.keys(),
    get: (alias) => byAlias.get(alias),
    declaring: (name) =>
      [...byAlias]
        .filter(([, spec]) => spec.scalars.has(name) || spec.aggregates.has(name))
        .map(([alias]) => alias),
  };
}

const bindings = new Map([
  [
    '_time_start',
    viewBinding(q.cached, '_time_start', q.uncached.placeholder('_time_start', 'int64'), dialect),
  ],
  ['DoubleRate', viewBinding(q.cached, 'DoubleRate', expression('ErrorRate * 2'), dialect)],
  ['SlowSpan', viewBinding(q.cached, 'SlowSpan', expression('Duration > 1000'), dialect)],
  ['Shifted', viewBinding(q.cached, 'Shifted', expression('SlowSpan AND IsError'), dialect)],
  ['Durations', viewBinding(q.cached, 'Durations', expression('sum(Duration)'), dialect)],
]);

const spec: ViewSpec = {
  tables: tables(traces),
  scalars: bindings,
  aggregating: new Set(['Durations']),
  hidden: new Set(bindings.keys()),
  parameters: {},
  build: testInterning.cached,
};

/** The level `sql`, parsed. */
function level(sql: string): QueryNode {
  return dialect.parseOrThrow(q.uncached, sql);
}

/** `result` with sorted names and each expression rendered. */
function serialize(result: LevelDemandResult) {
  if ('refusal' in result) {
    return { refusal: { code: result.refusal.code, reason: result.refusal.reason } };
  }
  const { demand } = result;
  const sorted = (names: ReadonlySet<string>) => [...names].sort();
  const expressions = (list: typeof demand.grouping) =>
    list.map((element) => ({
      sql: dialect.render(element.read.wrapped()).sql,
      rows: sorted(element.rows),
      aggregates: sorted(element.aggregates),
    }));
  return {
    rows: sorted(demand.rows),
    aggregates: sorted(demand.aggregates),
    inline: [...demand.inline.values()].map((inline) => ({
      sql: dialect.render(inline.call.wrapped()).sql,
      rows: sorted(inline.rows),
      ...(inline.bindings.size > 0 ? { bindings: sorted(inline.bindings) } : {}),
    })),
    bindings: sorted(demand.bindings),
    grouping: expressions(demand.grouping),
    filters: expressions(demand.filters),
    other: sorted(demand.other),
    ...(demand.unaliased !== null
      ? { unaliased: dialect.render(demand.unaliased.wrapped()).sql }
      : {}),
    foldsRows: demand.foldsRows,
  };
}

function demandOf(sql: string) {
  return serialize(levelDemand(level(sql), 'otel_traces', traces, spec, dialect, null));
}

describe('levelDemand', () => {
  test('reads the names of a threshold level by clause', () => {
    expect(
      demandOf(
        `SELECT ServiceName, Operation, ErrorRate FROM otel_traces
         WHERE ServiceName != '' AND otel_traces.Operation LIKE 'GET%'
         GROUP BY ServiceName, Operation HAVING RequestCount >= 20`,
      ),
    ).toEqual({
      rows: ['Operation', 'ServiceName'],
      aggregates: ['ErrorRate', 'RequestCount'],
      inline: [],
      bindings: [],
      grouping: [
        { sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] },
        { sql: 'Operation', rows: ['Operation'], aggregates: [] },
      ],
      filters: [
        { sql: "ServiceName != ''", rows: ['ServiceName'], aggregates: [] },
        { sql: "otel_traces.Operation LIKE 'GET%'", rows: ['Operation'], aggregates: [] },
      ],
      other: ['Operation', 'ServiceName'],
      foldsRows: true,
    });
  });

  test('reads functions over aggregate scalars as the aggregates they read', () => {
    expect(
      demandOf(
        'SELECT ServiceName, toFloat64(ErrorRate) AS Value FROM otel_traces GROUP BY ServiceName ORDER BY Value DESC LIMIT 5',
      ),
    ).toMatchObject({ rows: ['ServiceName'], aggregates: ['ErrorRate'], other: ['ServiceName'] });
  });

  test('reads a time-bucketed level with its window bindings', () => {
    const result = levelDemand(
      level(
        `SELECT _time_bucket AS t, ServiceName, RequestCount FROM otel_traces
         WHERE Timestamp >= fromUnixTimestamp64Milli(_time_start) GROUP BY t, ServiceName ORDER BY t`,
      ),
      'otel_traces',
      traces,
      spec,
      dialect,
      null,
    );
    expect(serialize(result)).toEqual({
      rows: ['ServiceName', 'Timestamp', '_time_bucket'],
      aggregates: ['RequestCount'],
      inline: [],
      bindings: ['_time_start'],
      grouping: [
        { sql: 't', rows: ['_time_bucket'], aggregates: [] },
        { sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] },
      ],
      filters: [
        {
          sql: 'Timestamp >= fromUnixTimestamp64Milli(_time_start)',
          rows: ['Timestamp'],
          aggregates: [],
        },
      ],
      other: ['ServiceName', '_time_bucket'],
      foldsRows: true,
    });
    expect('demand' in result && result.demand.groupsBy('_time_bucket')).toBe(true);
    expect('demand' in result && result.demand.reads('_time_start')).toBe(true);
  });

  test('reads an output alias in GROUP BY, HAVING and ORDER BY as its item', () => {
    expect(
      demandOf(
        `SELECT lower(ServiceName) AS Service, ErrorRate AS Rate FROM otel_traces
         GROUP BY Service HAVING Rate > 0.1 ORDER BY Rate`,
      ),
    ).toMatchObject({
      rows: ['ServiceName'],
      aggregates: ['ErrorRate'],
      grouping: [{ sql: 'Service', rows: ['ServiceName'], aggregates: [] }],
    });
  });

  test('follows bindings to the table names their bodies read', () => {
    expect(
      demandOf(
        'SELECT ServiceName, DoubleRate FROM otel_traces WHERE Shifted GROUP BY ServiceName',
      ),
    ).toMatchObject({
      rows: ['Duration', 'IsError', 'ServiceName'],
      aggregates: ['ErrorRate'],
      bindings: ['DoubleRate', 'Shifted', 'SlowSpan'],
      filters: [{ sql: 'Shifted', rows: ['Duration', 'IsError'], aggregates: [] }],
    });
  });

  test('does not refuse DISTINCT, LIMIT and OFFSET, and reports a level that folds no rows', () => {
    expect(
      demandOf('SELECT DISTINCT ServiceName FROM otel_traces LIMIT 10 OFFSET 5'),
    ).toMatchObject({
      rows: ['ServiceName'],
      foldsRows: true,
    });
    expect(demandOf('SELECT ServiceName, Duration FROM otel_traces')).toMatchObject({
      rows: ['Duration', 'ServiceName'],
      aggregates: [],
      foldsRows: false,
    });
  });

  test.each([
    [
      'SELECT ServiceName FROM otel_traces WHERE countIf(Duration > 1) > 0 GROUP BY ServiceName',
      'inline_aggregate',
      '`countIf(Duration > 1)` calls an aggregate function.',
    ],
    [
      'SELECT count() AS c FROM otel_traces GROUP BY c',
      'inline_aggregate',
      '`count()` calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, sum(count()) FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`sum(count())` calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, max(RequestCount) FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`max(RequestCount)` calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, max(Durations) FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`max(Durations)` calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, sum(lagInFrame(Duration) OVER (ORDER BY Timestamp)) FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`sum(lagInFrame(Duration) OVER (ORDER BY Timestamp))` calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, countIf(ServiceName IN (SELECT 1)) FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`countIf(ServiceName IN (SELECT 1))` calls an aggregate function.',
    ],
    [
      'SELECT sum(t.Duration) FROM otel_traces',
      'inline_aggregate',
      '`sum(t.Duration)` calls an aggregate function.',
    ],
    [
      'SELECT count() OVER () FROM otel_traces',
      'window',
      '`count() OVER ()` evaluates a window function.',
    ],
    [
      'SELECT ServiceName, Durations FROM otel_traces GROUP BY ServiceName',
      'inline_aggregate',
      '`Durations` is a binding that calls an aggregate function.',
    ],
    [
      'SELECT ServiceName, row_number() OVER (ORDER BY Duration) FROM otel_traces',
      'window',
      '`row_number() OVER (ORDER BY Duration)` evaluates a window function.',
    ],
    ['SELECT * FROM otel_traces', 'dynamic_columns', '`*` selects every column.'],
    [
      "SELECT COLUMNS('^Span') FROM otel_traces",
      'dynamic_columns',
      "`COLUMNS('^Span')` selects columns dynamically.",
    ],
    [
      'SELECT ServiceName FROM otel_traces WHERE ServiceName IN (SELECT ServiceName FROM otel_logs)',
      'subquery',
      '`ServiceName IN (SELECT ServiceName FROM otel_logs)` holds a subquery.',
    ],
    [
      'SELECT (SELECT 1) AS One, ServiceName FROM otel_traces',
      'subquery',
      '`(SELECT 1)` holds a subquery.',
    ],
    [
      'SELECT t.ServiceName FROM otel_traces',
      'qualified_name',
      '`t.ServiceName` is qualified by a name other than the table.',
    ],
    [
      'SELECT ServiceName FROM otel_traces, otel_logs',
      'relation',
      '`otel_traces CROSS JOIN otel_logs` is not the table alone.',
    ],
    [
      'SELECT ServiceName FROM otel_traces AS t',
      'relation',
      '`otel_traces AS t` is not the table alone.',
    ],
    [
      'SELECT ServiceName FROM otel_traces UNION ALL SELECT ServiceName FROM otel_traces',
      'set_operation',
      '`SELECT ServiceName FROM otel_traces UNION ALL SELECT ServiceName FROM otel_traces` is no select.',
    ],
  ])('refuses %s', (sql, code, reason) => {
    expect(demandOf(sql)).toEqual({ refusal: { code, reason } });
  });

  test('refuses text the dialect cannot read', () => {
    const select = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.syntax.expression('ServiceName +'))],
      from: q.uncached.ident('otel_traces'),
    });
    expect(serialize(levelDemand(select, 'otel_traces', traces, spec, dialect, null))).toEqual({
      refusal: { code: 'unreadable', reason: '`ServiceName +` is text the dialect cannot read.' },
    });
  });

  test('refuses an aggregate call over text the dialect cannot read', () => {
    const select = q.uncached.select({
      items: [
        q.uncached.selectItem(
          q.uncached.aggregate('sum', {
            expressions: [q.uncached.syntax.expression('Duration +')],
          }),
        ),
      ],
      from: q.uncached.ident('otel_traces'),
    });
    expect(serialize(levelDemand(select, 'otel_traces', traces, spec, dialect, null))).toEqual({
      refusal: {
        code: 'inline_aggregate',
        reason: '`sum(Duration +)` calls an aggregate function.',
      },
    });
  });

  test('takes microseconds for one walk of a threshold level', () => {
    const names = level(
      `SELECT ServiceName, Operation, ErrorRate FROM otel_traces
       WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20`,
    );
    const tenItems = (value: string) =>
      level(
        `SELECT ServiceName, ${Array.from({ length: 10 }, (_, index) => `${value} > ${index} AS v${index}`).join(', ')}
         FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName`,
      );
    const repeated = tenItems('count()');
    const named = tenItems('RequestCount');
    const twoMapped = replacedExpressions({ "ServiceName != ''": 'HasService', Operation: 'Op' });
    const bench = process.env.NOEMATA_ROLLUP_BENCH === '1';
    const runs = bench ? 20_000 : 5;
    const time = (node: QueryNode, replaced: ReplacedExpressions | null = null) => {
      for (let index = 0; index < runs; index++) {
        levelDemand(node, 'otel_traces', traces, spec, dialect, replaced);
      }
      const start = performance.now();
      for (let index = 0; index < runs; index++) {
        levelDemand(node, 'otel_traces', traces, spec, dialect, replaced);
      }
      return ((performance.now() - start) / runs) * 1000;
    };
    const namesUs = time(names);
    const repeatedUs = time(repeated);
    const namedUs = time(named);
    const replacedUs = time(names, twoMapped);
    expect(namesUs).toBeGreaterThan(0);
    if (bench) {
      process.stdout.write(
        `levelDemand threshold walk: names ${namesUs.toFixed(2)} us, ` +
          `one inline aggregate written ten times ${repeatedUs.toFixed(2)} us, ` +
          `one aggregate scalar written ten times ${namedUs.toFixed(2)} us, ` +
          `names under two replaced row expressions ${replacedUs.toFixed(2)} us\n`,
      );
    }
  });
});

describe('levelDemand inline aggregates', () => {
  test('reports the aggregate calls of a threshold level, read through output aliases', () => {
    expect(
      demandOf(
        `SELECT ServiceName, count() AS value FROM otel_traces
         WHERE ServiceName != '' GROUP BY ServiceName HAVING value > 4 ORDER BY value DESC`,
      ),
    ).toEqual({
      rows: ['ServiceName'],
      aggregates: [],
      inline: [{ sql: 'count()', rows: [] }],
      bindings: [],
      grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
      filters: [{ sql: "ServiceName != ''", rows: ['ServiceName'], aggregates: [] }],
      other: ['ServiceName'],
      foldsRows: true,
    });
  });

  test('reports a combinator call, a parametric call and a call that repeats once', () => {
    expect(
      demandOf(
        `SELECT ServiceName, countIf(IsError) / count() AS value,
           countIf(IsError) / count() > 0.1 AS firing, quantile(0.95)(Duration) AS p95, ErrorRate
         FROM otel_traces GROUP BY ServiceName HAVING countIf(IsError) >= 1 ORDER BY p95`,
      ),
    ).toEqual({
      rows: ['ServiceName'],
      aggregates: ['ErrorRate'],
      inline: [
        { sql: 'countIf(IsError)', rows: ['IsError'] },
        { sql: 'count()', rows: [] },
        { sql: 'quantile(0.95)(Duration)', rows: ['Duration'] },
      ],
      bindings: [],
      grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
      filters: [],
      other: ['ServiceName'],
      foldsRows: true,
    });
  });

  test('refuses with the expression that refuses after an inline aggregate, and with the call whose argument refuses', () => {
    const refusal = (sql: string) => demandOf(sql).refusal;
    expect({
      after: refusal('SELECT count() AS n, sum(Duration) AS d, t.Name FROM otel_traces'),
      inside: refusal('SELECT count() AS n, sum(t.Duration) AS d FROM otel_traces'),
    }).toEqual({
      after: {
        code: 'qualified_name',
        reason: '`t.Name` is qualified by a name other than the table.',
      },
      inside: {
        code: 'inline_aggregate',
        reason: '`sum(t.Duration)` calls an aggregate function.',
      },
    });
  });

  test('names the first inline aggregate that a select item without an alias reads', () => {
    const unaliased = (sql: string) => {
      const demand = demandOf(sql);
      return 'unaliased' in demand ? demand.unaliased : undefined;
    };
    expect({
      bare: unaliased('SELECT ServiceName, count() FROM otel_traces GROUP BY ServiceName'),
      nested: unaliased(
        'SELECT ServiceName, count() AS n, countIf(IsError) / count() FROM otel_traces GROUP BY ServiceName',
      ),
      aliased: unaliased(
        'SELECT ServiceName, count() AS n FROM otel_traces GROUP BY ServiceName ORDER BY count()',
      ),
    }).toEqual({ bare: 'count()', nested: 'countIf(IsError)', aliased: undefined });
  });

  test('reports a bucketed level whose call reads a binding and a qualified column', () => {
    expect(
      demandOf(
        `SELECT _time_bucket AS t, countIf(Shifted), sum(otel_traces.Duration) FROM otel_traces
         WHERE Timestamp >= fromUnixTimestamp64Milli(_time_start) GROUP BY t ORDER BY t`,
      ),
    ).toEqual({
      rows: ['Timestamp', '_time_bucket'],
      aggregates: [],
      inline: [
        {
          sql: 'countIf(Shifted)',
          rows: ['Duration', 'IsError'],
          bindings: ['Shifted', 'SlowSpan'],
        },
        { sql: 'sum(otel_traces.Duration)', rows: ['Duration'] },
      ],
      bindings: ['Shifted', 'SlowSpan', '_time_start'],
      grouping: [{ sql: 't', rows: ['_time_bucket'], aggregates: [] }],
      filters: [
        {
          sql: 'Timestamp >= fromUnixTimestamp64Milli(_time_start)',
          rows: ['Timestamp'],
          aggregates: [],
        },
      ],
      other: ['_time_bucket'],
      unaliased: 'countIf(Shifted)',
      foldsRows: true,
    });
  });
});

/**
 * The expressions of a level replaced by row names: each row expression of
 * `rows` by the name it maps to, and each conjunct of `satisfied`, by SQL.
 */
function replacedExpressions(
  rows: Record<string, string>,
  satisfied: readonly string[] = [],
): ReplacedExpressions {
  return {
    rows: new Map(Object.entries(rows).map(([sql, name]) => [expression(sql).structuralKey, name])),
    satisfied: new Set(satisfied.map((sql) => expression(sql).structuralKey)),
  };
}

function replacedDemandOf(sql: string, replaced: ReplacedExpressions) {
  return serialize(levelDemand(level(sql), 'otel_traces', traces, spec, dialect, replaced));
}

describe('levelDemand under replaced expressions', () => {
  test('reads a WHERE conjunct the replacement maps as its row', () => {
    expect(
      replacedDemandOf(
        `SELECT ServiceName, count() AS n FROM otel_traces
         WHERE Duration >= 2000 AND ServiceName != '' GROUP BY ServiceName`,
        replacedExpressions({ 'Duration >= 2000': 'LongWait' }),
      ),
    ).toEqual({
      rows: ['LongWait', 'ServiceName'],
      aggregates: [],
      inline: [{ sql: 'count()', rows: [] }],
      bindings: [],
      grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
      filters: [
        { sql: 'Duration >= 2000', rows: ['LongWait'], aggregates: [] },
        { sql: "ServiceName != ''", rows: ['ServiceName'], aggregates: [] },
      ],
      other: ['ServiceName'],
      foldsRows: true,
    });
  });

  test('reads a GROUP BY element the replacement maps as its row in the select list and ORDER BY', () => {
    const replaced = replacedExpressions({ "ResourceAttributes['service.name']": 'Service' });
    const grouped = (items: string) =>
      replacedDemandOf(
        `SELECT ${items}, count() AS n FROM otel_traces
         GROUP BY ResourceAttributes['service.name'] ORDER BY ResourceAttributes['service.name']`,
        replaced,
      );
    expect({
      aliased: grouped("ResourceAttributes['service.name'] AS svc"),
      unaliased: grouped("ResourceAttributes['service.name']"),
      inside: grouped("lower(ResourceAttributes['service.name'])"),
    }).toEqual({
      aliased: {
        rows: ['Service'],
        aggregates: [],
        inline: [{ sql: 'count()', rows: [] }],
        bindings: [],
        grouping: [
          { sql: "ResourceAttributes['service.name']", rows: ['Service'], aggregates: [] },
        ],
        filters: [],
        other: ['Service'],
        foldsRows: true,
      },
      unaliased: {
        rows: ['Service'],
        aggregates: [],
        inline: [{ sql: 'count()', rows: [] }],
        bindings: [],
        grouping: [
          { sql: "ResourceAttributes['service.name']", rows: ['Service'], aggregates: [] },
        ],
        filters: [],
        other: ['Service'],
        unaliased: "ResourceAttributes['service.name']",
        foldsRows: true,
      },
      inside: {
        rows: ['Service'],
        aggregates: [],
        inline: [{ sql: 'count()', rows: [] }],
        bindings: [],
        grouping: [
          { sql: "ResourceAttributes['service.name']", rows: ['Service'], aggregates: [] },
        ],
        filters: [],
        other: ['Service'],
        unaliased: "ResourceAttributes['service.name']",
        foldsRows: true,
      },
    });
  });

  test('reads an output alias in GROUP BY and ORDER BY as its replaced item', () => {
    expect(
      replacedDemandOf(
        `SELECT ResourceAttributes['service.name'] AS svc, count() AS n FROM otel_traces
         GROUP BY svc ORDER BY svc`,
        replacedExpressions({ "ResourceAttributes['service.name']": 'Service' }),
      ),
    ).toMatchObject({
      rows: ['Service'],
      grouping: [{ sql: 'svc', rows: ['Service'], aggregates: [] }],
      other: ['Service'],
    });
  });

  test('skips satisfied conjuncts, among others and alone', () => {
    const replaced = replacedExpressions({}, ["SpanName != ''"]);
    expect({
      among: replacedDemandOf(
        `SELECT ServiceName, count() AS n FROM otel_traces
         WHERE SpanName != '' AND Duration > 5 GROUP BY ServiceName`,
        replaced,
      ),
      alone: replacedDemandOf(
        `SELECT ServiceName, count() AS n FROM otel_traces WHERE SpanName != '' GROUP BY ServiceName`,
        replaced,
      ),
    }).toEqual({
      among: {
        rows: ['Duration', 'ServiceName'],
        aggregates: [],
        inline: [{ sql: 'count()', rows: [] }],
        bindings: [],
        grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
        filters: [{ sql: 'Duration > 5', rows: ['Duration'], aggregates: [] }],
        other: ['ServiceName'],
        foldsRows: true,
      },
      alone: {
        rows: ['ServiceName'],
        aggregates: [],
        inline: [{ sql: 'count()', rows: [] }],
        bindings: [],
        grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
        filters: [],
        other: ['ServiceName'],
        foldsRows: true,
      },
    });
  });

  test('keeps a mapped expression inside an aggregate call argument', () => {
    expect(
      replacedDemandOf(
        `SELECT ServiceName, countIf(Duration >= 2000) AS slow FROM otel_traces
         WHERE Duration >= 2000 GROUP BY ServiceName`,
        replacedExpressions({ 'Duration >= 2000': 'LongWait' }),
      ),
    ).toEqual({
      rows: ['LongWait', 'ServiceName'],
      aggregates: [],
      inline: [{ sql: 'countIf(Duration >= 2000)', rows: ['Duration'] }],
      bindings: [],
      grouping: [{ sql: 'ServiceName', rows: ['ServiceName'], aggregates: [] }],
      filters: [{ sql: 'Duration >= 2000', rows: ['LongWait'], aggregates: [] }],
      other: ['ServiceName'],
      foldsRows: true,
    });
  });

  test('reads a binding as the names its body references, without replacing its body', () => {
    // `SlowSpan` binds `Duration > 1000`, which the compile does not rewrite either.
    expect(
      replacedDemandOf(
        'SELECT ServiceName, count() AS n FROM otel_traces WHERE SlowSpan GROUP BY ServiceName',
        replacedExpressions({ 'Duration > 1000': 'Slow' }),
      ),
    ).toMatchObject({
      rows: ['Duration', 'ServiceName'],
      bindings: ['SlowSpan'],
      filters: [{ sql: 'SlowSpan', rows: ['Duration'], aggregates: [] }],
    });
  });

  test('reads a level under empty collections as the plain walk does', () => {
    expect(replacedDemandOf(INLINE, replacedExpressions({}))).toEqual(demandOf(INLINE));
  });
});

/** The rollup spec the hook reads `otel_traces` as in these tests. */
const ROLLUP_SCALARS = {
  _time_bucket: 'Bucket',
  RequestCount: 'countMerge(RequestCount_state)',
  ErrorCount: 'countMerge(ErrorCount_state)',
  ErrorRate: 'ErrorCount / RequestCount',
};

const rollup = tableSpec('otel_traces', 'rollup_traces_5m', ROLLUP_SCALARS);

function compiled(
  node: QueryNode,
  levelTable?: (read: LevelTableRead) => LevelTableReplacement | undefined,
  levels?: ViewSpec,
  view: ViewSpec = spec,
) {
  return dialect.render(
    compileQuery(node, view, dialect, {
      ...(levelTable !== undefined ? { levelTable } : {}),
      ...(levels !== undefined ? { levels: () => levels } : {}),
    }),
  ).sql;
}

const THRESHOLD = `SELECT ServiceName, Operation, ErrorRate FROM otel_traces
  WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20`;

const INLINE = `SELECT ServiceName, countIf(IsError) / count() AS value FROM otel_traces
  WHERE ServiceName != '' GROUP BY ServiceName HAVING count() >= 20 ORDER BY count() DESC`;

/** The aggregate scalar of {@link rollup} each inline aggregate of {@link INLINE} reads as, by its SQL. */
const INLINE_NAMES = { 'countIf(IsError)': 'ErrorCount', 'count()': 'RequestCount' };

/**
 * The replacement of the table of `read` by `table`, which maps each inline
 * aggregate of the level's demand to the name `names` holds for its SQL.
 */
function inlineReplacement(
  read: LevelTableRead,
  table: ViewTableSpec,
  names: Record<string, string>,
): LevelTableReplacement {
  const demanded = read.demand();
  if (!('demand' in demanded)) {
    throw new Error(demanded.refusal.reason);
  }
  const inline = new Map<string, string>();
  for (const aggregate of demanded.demand.inline.values()) {
    const name = names[dialect.render(aggregate.call.wrapped()).sql];
    if (name !== undefined) {
      inline.set(aggregate.key, name);
    }
  }
  return new LevelTableReplacement(
    table,
    inline,
    LevelTableReplacement.NO_NAMES,
    LevelTableReplacement.NO_KEYS,
    ScalarExpressions.NONE,
  );
}

describe('CompileOptions.levelTable', () => {
  test('compiles the root against the replaced spec', () => {
    const reads: string[] = [];
    const sql = compiled(level(THRESHOLD), (read) => {
      reads.push(`${read.alias}:${read.context === null ? 'root' : 'nested'}`);
      return LevelTableReplacement.of(rollup);
    });
    expect(reads).toEqual(['otel_traces:root']);
    expect(sql).toMatchInlineSnapshot(
      `"WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, ErrorCount / RequestCount AS ErrorRate, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName, Operation, ErrorRate FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20)"`,
    );
  });

  test('compiles unchanged when the hook returns undefined', () => {
    expect(compiled(level(THRESHOLD), () => undefined)).toBe(compiled(level(THRESHOLD)));
  });

  test('projects only the read columns of a UNION ALL relation', () => {
    const relation = level(
      `SELECT ServiceName, Operation, Bucket, RequestCount_state, ErrorCount_state FROM rollup_traces_5m
       UNION ALL SELECT ServiceName, Operation, Bucket, RequestCount_state, ErrorCount_state FROM raw_edges`,
    ) as QueryRelationNode;
    const sql = compiled(level(THRESHOLD), () => LevelTableReplacement.of({ ...rollup, relation }));
    expect(sql).toMatchInlineSnapshot(
      `"WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, ErrorCount / RequestCount AS ErrorRate, otel_traces AS (SELECT ErrorCount_state, Operation, RequestCount_state, ServiceName FROM (SELECT ServiceName, Operation, Bucket, RequestCount_state, ErrorCount_state FROM rollup_traces_5m UNION ALL SELECT ServiceName, Operation, Bucket, RequestCount_state, ErrorCount_state FROM raw_edges)) SELECT * FROM (SELECT ServiceName, Operation, ErrorRate FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20)"`,
    );
  });

  test('narrows the scan of the replaced spec by its own WHERE', () => {
    const where = expression("Bucket >= toDateTime('2026-11-30 00:00:00')");
    const sql = compiled(level(THRESHOLD), () => LevelTableReplacement.of({ ...rollup, where }));
    expect(sql).toMatchInlineSnapshot(
      `"WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, ErrorCount / RequestCount AS ErrorRate, otel_traces AS (SELECT * FROM rollup_traces_5m WHERE Bucket >= toDateTime('2026-11-30 00:00:00')) SELECT * FROM (SELECT ServiceName, Operation, ErrorRate FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20)"`,
    );
  });

  test('calls the hook for a nested level with its own context', () => {
    const inner = withLevelContext(level(THRESHOLD), { timezone: 'UTC' });
    const outer = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('ServiceName'))],
      from: inner as QueryRelationNode,
    });
    const reads: unknown[] = [];
    const sql = compiled(
      outer,
      (read) => {
        reads.push(read.context);
        return LevelTableReplacement.of(rollup);
      },
      spec,
    );
    expect(reads).toEqual([{ timezone: 'UTC' }]);
    expect(sql).toMatchInlineSnapshot(
      `"SELECT ServiceName FROM (WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, ErrorCount / RequestCount AS ErrorRate, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName, Operation, ErrorRate FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20))"`,
    );
  });

  test('calls the hook for a subquery level with the context of the level that holds it', () => {
    // A subquery level defines its table only when the physical table is no alias of the view.
    const view: ViewSpec = {
      ...spec,
      tables: tables(
        tableSpec('spans', 'otel_traces', TRACE_SCALARS),
        tableSpec('logs', 'otel_logs', { Severity: 'SeverityText' }),
      ),
    };
    const spansRollup = tableSpec('spans', 'rollup_traces_5m', ROLLUP_SCALARS);
    const query = level(
      `SELECT Severity FROM logs WHERE ServiceName IN (SELECT ServiceName FROM spans
        WHERE ServiceName != '' GROUP BY ServiceName HAVING RequestCount >= 20)`,
    );
    const reads: string[] = [];
    const sql = compiled(
      query,
      (read) => {
        const demand = read.demand();
        const read_ =
          'demand' in demand ? [...demand.demand.aggregates].join() : demand.refusal.code;
        reads.push(`${read.alias}:${read.context === null ? 'root' : 'nested'}:${read_}`);
        return read.alias === 'spans' ? LevelTableReplacement.of(spansRollup) : undefined;
      },
      undefined,
      view,
    );
    expect(reads).toEqual(['spans:root:RequestCount', 'logs:root:subquery']);
    expect(sql).toMatchInlineSnapshot(
      `"WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH countMerge(RequestCount_state) AS RequestCount, spans AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName FROM spans WHERE ServiceName != '' GROUP BY ServiceName HAVING RequestCount >= 20)))"`,
    );
  });

  test('reads the facts of the replaced physical table', () => {
    const asked: string[] = [];
    const sql = dialect.render(
      compileQuery(level(THRESHOLD), spec, dialect, {
        levelTable: () =>
          LevelTableReplacement.of({
            ...rollup,
            relation: level(
              'SELECT ServiceName, Operation, RequestCount_state, ErrorCount_state FROM rollup_traces_5m',
            ) as QueryRelationNode,
          }),
        tableFacts: (table) => {
          asked.push(table);
          return undefined;
        },
      }),
    ).sql;
    expect(asked).toEqual(['rollup_traces_5m']);
    expect(sql).toMatchInlineSnapshot(
      `"WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, ErrorCount / RequestCount AS ErrorRate, otel_traces AS (SELECT ErrorCount_state, Operation, RequestCount_state, ServiceName FROM (SELECT ServiceName, Operation, RequestCount_state, ErrorCount_state FROM rollup_traces_5m)) SELECT * FROM (SELECT ServiceName, Operation, ErrorRate FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName, Operation HAVING RequestCount >= 20)"`,
    );
  });

  test('reads the inline aggregates of the root by the names the replacement maps', () => {
    expect(
      compiled(level(INLINE), (read) => inlineReplacement(read, rollup, INLINE_NAMES)),
    ).toMatchInlineSnapshot(
      `"WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName, ErrorCount / RequestCount AS value FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName HAVING RequestCount >= 20 ORDER BY RequestCount DESC)"`,
    );
  });

  test('reads the inline aggregates of a nested level by the names the replacement maps', () => {
    const outer = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('value'))],
      from: withLevelContext(level(INLINE), { timezone: 'UTC' }) as QueryRelationNode,
    });
    expect(
      compiled(outer, (read) => inlineReplacement(read, rollup, INLINE_NAMES), spec),
    ).toMatchInlineSnapshot(
      `"SELECT value FROM (WITH countMerge(RequestCount_state) AS RequestCount, countMerge(ErrorCount_state) AS ErrorCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName, ErrorCount / RequestCount AS value FROM otel_traces WHERE ServiceName != '' GROUP BY ServiceName HAVING RequestCount >= 20 ORDER BY RequestCount DESC))"`,
    );
  });

  test('reads the inline aggregates of a subquery level by the names the replacement maps', () => {
    const view: ViewSpec = {
      ...spec,
      tables: tables(
        tableSpec('spans', 'otel_traces', TRACE_SCALARS),
        tableSpec('logs', 'otel_logs', { Severity: 'SeverityText' }),
      ),
    };
    const spansRollup = tableSpec('spans', 'rollup_traces_5m', ROLLUP_SCALARS);
    const query = level(
      `SELECT Severity, count() FROM logs WHERE ServiceName IN (SELECT ServiceName FROM spans
        GROUP BY ServiceName HAVING count() >= 20) GROUP BY Severity`,
    );
    expect(
      compiled(
        query,
        (read) =>
          read.alias === 'spans' ? inlineReplacement(read, spansRollup, INLINE_NAMES) : undefined,
        undefined,
        view,
      ),
    ).toMatchInlineSnapshot(
      `"WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity, count() FROM logs WHERE ServiceName IN (WITH countMerge(RequestCount_state) AS RequestCount, spans AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName FROM spans GROUP BY ServiceName HAVING RequestCount >= 20)) GROUP BY Severity)"`,
    );
  });

  test('keeps the level when the replacement maps no inline aggregate', () => {
    expect(
      compiled(
        level(THRESHOLD),
        () =>
          new LevelTableReplacement(
            rollup,
            new Map<string, string>(),
            new Map<string, string>(),
            new Set<string>(),
            ScalarExpressions.NONE,
          ),
      ),
    ).toBe(compiled(level(THRESHOLD), () => LevelTableReplacement.of(rollup)));
  });

  test('throws when the replacement maps only some inline aggregates of the level', () => {
    expect(() =>
      compiled(level(INLINE), (read) =>
        inlineReplacement(read, rollup, { 'count()': 'RequestCount' }),
      ),
    ).toThrow(UnmappedInlineAggregateError);
  });

  test('keeps the time of a compile without the option', () => {
    const query = level(THRESHOLD);
    const time = (options: Parameters<typeof compileQuery>[3]) => {
      for (let index = 0; index < 500; index++) {
        compileQuery(query, spec, dialect, options);
      }
      const start = performance.now();
      for (let index = 0; index < 2000; index++) {
        compileQuery(query, spec, dialect, options);
      }
      return ((performance.now() - start) / 2000) * 1000;
    };
    const without = time({});
    const declined = time({ levelTable: () => undefined });
    expect(without).toBeGreaterThan(0);
    // Reported for the record: run with `BENCH=1` to print the times of one compile.
    if (process.env.BENCH === '1') {
      process.stdout.write(
        `compile without levelTable: ${without.toFixed(1)} us, declining levelTable: ${declined.toFixed(1)} us\n`,
      );
    }
  });
});

/** The rollup spec with the row scalars and the aggregate the replaced expressions read. */
const rowRollup = (alias: string) =>
  tableSpec(alias, 'rollup_traces_5m', {
    ...ROLLUP_SCALARS,
    Service: 'ServiceName',
    LongWait: 'IsLongWait',
    SlowCount: 'countMerge(SlowCount_state)',
  });

/** Levels over the table `t` that read the expressions each collection of a replacement names. */
const REPLACED_LEVELS = {
  rows: (t: string) =>
    `SELECT ResourceAttributes['service.name'] AS svc FROM ${t} WHERE Duration >= 2000
     GROUP BY ResourceAttributes['service.name'] HAVING countIf(Duration >= 2000) > 0
     ORDER BY ResourceAttributes['service.name']`,
  satisfied: (t: string) =>
    `SELECT ServiceName AS svc FROM ${t} WHERE SpanName != '' AND Duration > 5
     GROUP BY ServiceName HAVING RequestCount >= 20`,
  satisfiedAlone: (t: string) =>
    `SELECT ServiceName AS svc FROM ${t} WHERE SpanName != '' GROUP BY ServiceName`,
  inline: (t: string) =>
    `SELECT ServiceName AS svc FROM ${t} GROUP BY ServiceName HAVING count() >= 20`,
  all: (t: string) =>
    `SELECT ResourceAttributes['service.name'] AS svc FROM ${t} WHERE Duration >= 2000 AND SpanName != ''
     GROUP BY svc HAVING countIf(Duration >= 2000) / count() > 0.1 ORDER BY count() DESC`,
};

const REPLACED_INLINE = { 'count()': 'RequestCount', 'countIf(Duration >= 2000)': 'SlowCount' };
const REPLACED_ROWS = {
  "ResourceAttributes['service.name']": 'Service',
  'Duration >= 2000': 'LongWait',
};
const REPLACED_SATISFIED = ["SpanName != ''"];

/** Which collections of the replacement each level of {@link REPLACED_LEVELS} is compiled with. */
const REPLACED_COLLECTIONS: Record<
  keyof typeof REPLACED_LEVELS,
  { inline: boolean; rows: boolean; satisfied: boolean }
> = {
  rows: { inline: false, rows: true, satisfied: false },
  satisfied: { inline: false, rows: false, satisfied: true },
  satisfiedAlone: { inline: false, rows: false, satisfied: true },
  inline: { inline: true, rows: false, satisfied: false },
  all: { inline: true, rows: true, satisfied: true },
};

/** The replacement of the table of `read` by `table` with the collections `collections` selects. */
function expressionReplacement(
  read: LevelTableRead,
  table: ViewTableSpec,
  collections: { inline: boolean; rows: boolean; satisfied: boolean },
): LevelTableReplacement {
  const { inline } = inlineReplacement(read, table, collections.inline ? REPLACED_INLINE : {});
  const replaced = replacedExpressions(
    collections.rows ? REPLACED_ROWS : {},
    collections.satisfied ? REPLACED_SATISFIED : [],
  );
  return new LevelTableReplacement(
    table,
    inline,
    replaced.rows,
    replaced.satisfied,
    ScalarExpressions.NONE,
  );
}

/** The SQL of each level of {@link REPLACED_LEVELS}, compiled by `compile` under its replacement. */
function compiledReplaced(
  compile: (
    sql: (t: string) => string,
    collections: { inline: boolean; rows: boolean; satisfied: boolean },
  ) => string,
) {
  return Object.fromEntries(
    Object.entries(REPLACED_LEVELS).map(([name, sql]) => [
      name,
      compile(sql, REPLACED_COLLECTIONS[name as keyof typeof REPLACED_LEVELS]),
    ]),
  );
}

describe('CompileOptions.levelTable with replaced expressions', () => {
  test('replaces the expressions of the root', () => {
    const table = rowRollup('otel_traces');
    expect(
      compiledReplaced((sql, collections) =>
        compiled(level(sql('otel_traces')), (read) =>
          expressionReplacement(read, table, collections),
        ),
      ),
    ).toMatchInlineSnapshot(`
      {
        "all": "WITH countMerge(RequestCount_state) AS RequestCount, countMerge(SlowCount_state) AS SlowCount, otel_traces AS (SELECT *, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM otel_traces WHERE LongWait GROUP BY svc HAVING SlowCount / RequestCount > 0.1 ORDER BY RequestCount DESC)",
        "inline": "WITH countMerge(RequestCount_state) AS RequestCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces GROUP BY ServiceName HAVING RequestCount >= 20)",
        "rows": "WITH otel_traces AS (SELECT Duration, IsLongWait, ServiceName, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM otel_traces WHERE LongWait GROUP BY Service HAVING countIf(Duration >= 2000) > 0 ORDER BY Service)",
        "satisfied": "WITH countMerge(RequestCount_state) AS RequestCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces WHERE Duration > 5 GROUP BY ServiceName HAVING RequestCount >= 20)",
        "satisfiedAlone": "WITH otel_traces AS (SELECT ServiceName FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces GROUP BY ServiceName)",
      }
    `);
  });

  test('replaces the expressions of a nested level', () => {
    const table = rowRollup('otel_traces');
    expect(
      compiledReplaced((sql, collections) =>
        compiled(
          q.uncached.select({
            items: [q.uncached.selectItem(q.uncached.ident('svc'))],
            from: withLevelContext(level(sql('otel_traces')), {
              timezone: 'UTC',
            }) as QueryRelationNode,
          }),
          (read) => expressionReplacement(read, table, collections),
          spec,
        ),
      ),
    ).toMatchInlineSnapshot(`
      {
        "all": "SELECT svc FROM (WITH countMerge(RequestCount_state) AS RequestCount, countMerge(SlowCount_state) AS SlowCount, otel_traces AS (SELECT *, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM otel_traces WHERE LongWait GROUP BY svc HAVING SlowCount / RequestCount > 0.1 ORDER BY RequestCount DESC))",
        "inline": "SELECT svc FROM (WITH countMerge(RequestCount_state) AS RequestCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces GROUP BY ServiceName HAVING RequestCount >= 20))",
        "rows": "SELECT svc FROM (WITH otel_traces AS (SELECT Duration, IsLongWait, ServiceName, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM otel_traces WHERE LongWait GROUP BY Service HAVING countIf(Duration >= 2000) > 0 ORDER BY Service))",
        "satisfied": "SELECT svc FROM (WITH countMerge(RequestCount_state) AS RequestCount, otel_traces AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces WHERE Duration > 5 GROUP BY ServiceName HAVING RequestCount >= 20))",
        "satisfiedAlone": "SELECT svc FROM (WITH otel_traces AS (SELECT ServiceName FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM otel_traces GROUP BY ServiceName))",
      }
    `);
  });

  test('replaces the expressions of a subquery level', () => {
    const view: ViewSpec = {
      ...spec,
      tables: tables(
        tableSpec('spans', 'otel_traces', TRACE_SCALARS),
        tableSpec('logs', 'otel_logs', { Severity: 'SeverityText' }),
      ),
    };
    const table = rowRollup('spans');
    expect(
      compiledReplaced((sql, collections) =>
        compiled(
          level(`SELECT Severity FROM logs WHERE ServiceName IN (${sql('spans')})`),
          (read) =>
            read.alias === 'spans' ? expressionReplacement(read, table, collections) : undefined,
          undefined,
          view,
        ),
      ),
    ).toMatchInlineSnapshot(`
      {
        "all": "WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH countMerge(RequestCount_state) AS RequestCount, countMerge(SlowCount_state) AS SlowCount, spans AS (SELECT *, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM spans WHERE LongWait GROUP BY svc HAVING SlowCount / RequestCount > 0.1 ORDER BY RequestCount DESC)))",
        "inline": "WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH countMerge(RequestCount_state) AS RequestCount, spans AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM spans GROUP BY ServiceName HAVING RequestCount >= 20)))",
        "rows": "WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH spans AS (SELECT Duration, IsLongWait, ServiceName, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service AS svc FROM spans WHERE LongWait GROUP BY Service HAVING countIf(Duration >= 2000) > 0 ORDER BY Service)))",
        "satisfied": "WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH countMerge(RequestCount_state) AS RequestCount, spans AS (SELECT * FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM spans WHERE Duration > 5 GROUP BY ServiceName HAVING RequestCount >= 20)))",
        "satisfiedAlone": "WITH logs AS (SELECT *, SeverityText AS Severity FROM otel_logs) SELECT * FROM (SELECT Severity FROM logs WHERE ServiceName IN (WITH spans AS (SELECT ServiceName FROM rollup_traces_5m) SELECT * FROM (SELECT ServiceName AS svc FROM spans GROUP BY ServiceName)))",
      }
    `);
  });

  test('replaces the expressions a template binds to its slots', () => {
    const template = q.template(
      'statement',
      { service: 'expression', condition: 'expression' },
      ({ service, condition }, tq) =>
        tq.select({
          items: [tq.selectItem(service)],
          from: tq.ident('otel_traces'),
          where: tq.binary(condition, { and: {} }, tq.ident('IsError')),
          group_by: [service],
        }),
    );
    const bound = template.bind({
      service: expression("ResourceAttributes['service.name']"),
      condition: expression("SpanName != '' AND Duration >= 2000"),
    });
    const table = rowRollup('otel_traces');
    expect(
      compiled(bound, (read) =>
        expressionReplacement(read, table, { inline: false, rows: true, satisfied: true }),
      ),
    ).toMatchInlineSnapshot(
      `"WITH otel_traces AS (SELECT IsError, IsLongWait, ServiceName, ServiceName AS Service, IsLongWait AS LongWait FROM rollup_traces_5m) SELECT * FROM (SELECT Service FROM otel_traces WHERE LongWait AND IsError GROUP BY Service)"`,
    );
  });

  test('keeps the level when no expression matches the replacement', () => {
    const table = rowRollup('otel_traces');
    expect(
      compiled(
        level(THRESHOLD),
        () =>
          new LevelTableReplacement(
            table,
            LevelTableReplacement.NO_NAMES,
            replacedExpressions({ 'Duration >= 2000': 'LongWait' }).rows,
            replacedExpressions({}, ["SpanName != ''"]).satisfied,
            ScalarExpressions.NONE,
          ),
      ),
    ).toBe(compiled(level(THRESHOLD), () => LevelTableReplacement.of(table)));
  });
});
