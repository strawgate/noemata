import { describe, expect, it } from 'vitest';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  AliasCapturesPhysicalTableError,
  ConflictingCommonExpressionError,
  UncompiledNestedLevelError,
} from '@noemata/sql/compile/compile_errors.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import type { QueryNode, QuerySelectNode } from '@noemata/sql/query_node.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';

import {
  buildView,
  paramBinding,
  scalarBinding,
  scalarNodeOf,
  tableBinding,
} from '../testing/view_fixtures.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import {
  NARROWS_EVERY_COLUMN,
  discovered,
  compileView,
  queryLevels,
  rootSpec,
} from '../testing/compile_view.ts';
import { buildViewSpec } from './build_view_spec.ts';
import { LazyTableSpecs } from './lazy_table_specs.ts';
import type { DBResources } from './resources/db_resources.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return testDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/** The default assembly: the compiled SQL of a statement or node against `view`. */
function sql(
  query: Query | QueryNode,
  view: LoweredParameterizedViewNode,
  resources: DBResources = NARROWS_EVERY_COLUMN,
): string {
  const node = typeof query === 'string' || 'sql' in query ? parsed(query) : query;
  return compileView(node, view, {}, resources).sql;
}

describe('compileQuery — subquery levels', () => {
  const view = buildView({
    tables: {
      spans: tableBinding({
        table: 'otel_traces',
        scalars: { Model: "Attributes['model']", Requests: 'count()' },
      }),
      logs: tableBinding({ table: 'otel_logs', where: 'Level > 1' }),
      // A nested level cannot define a table whose physical table's name is an alias of the view.
      metrics: tableBinding({ scalars: { Name: 'MetricName' } }),
      gauges: tableBinding({ table: 'metrics', where: "Kind = 'gauge'" }),
    },
  });

  it('compiles a subquery that only reads a single view table as its own level', () => {
    const query =
      'SELECT m, c FROM (SELECT Model AS m, count() AS c FROM spans GROUP BY m) WHERE c > 1';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"SELECT m, c FROM (WITH spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m, count() AS c FROM spans GROUP BY m)) WHERE c > 1"`,
    );
  });

  it('compiles a subquery that reads rows', () => {
    const query = 'SELECT m, count() FROM (SELECT Model AS m FROM spans) GROUP BY m';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"SELECT m, count() FROM (WITH spans AS (SELECT Attributes, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m FROM spans)) GROUP BY m"`,
    );
  });

  it('compiles each side of a join as its own level', () => {
    const query =
      'SELECT s.m, s.c, l.n FROM (SELECT Model AS m, Requests AS c FROM spans GROUP BY m) AS s ' +
      'LEFT JOIN (SELECT Service AS m, count() AS n FROM logs GROUP BY m) AS l ON s.m = l.m';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"SELECT s.m, s.c, l.n FROM (WITH count() AS Requests, spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m, Requests AS c FROM spans GROUP BY m)) AS s LEFT JOIN (WITH logs AS (SELECT * FROM otel_logs WHERE Level > 1) SELECT * FROM (SELECT Service AS m, count() AS n FROM logs GROUP BY m)) AS l ON s.m = l.m"`,
    );
  });

  it('wraps each arm of a set operation that it compiles in a derived table', () => {
    const query =
      'SELECT Model, count() AS c FROM spans GROUP BY Model UNION ALL SELECT Service, 0 AS c FROM logs';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"SELECT * FROM (WITH spans AS (SELECT Attributes, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model, count() AS c FROM spans GROUP BY Model)) UNION ALL SELECT * FROM (WITH logs AS (SELECT Level, Service FROM otel_logs WHERE Level > 1) SELECT * FROM (SELECT Service, 0 AS c FROM logs))"`,
    );
  });

  it('compiles a CTE body and nested subqueries', () => {
    const query =
      'WITH per AS (SELECT Model AS m, count() AS c FROM spans GROUP BY m) ' +
      'SELECT max(c) FROM (SELECT * FROM (SELECT m, c FROM per))';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH per AS (WITH spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m, count() AS c FROM spans GROUP BY m)) SELECT max(c) FROM (SELECT * FROM (SELECT m, c FROM per))"`,
    );
  });

  it('compiles a materialized CTE body as its own level and keeps AS MATERIALIZED', () => {
    const query =
      'WITH per AS MATERIALIZED (SELECT Model AS m, count() AS c FROM spans GROUP BY m), ' +
      'top AS (SELECT m FROM per WHERE c > 1) ' +
      'SELECT p.m, p.c FROM per AS p INNER JOIN top AS t ON p.m = t.m';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH per AS MATERIALIZED (WITH spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m, count() AS c FROM spans GROUP BY m)), top AS (SELECT m FROM per WHERE c > 1) SELECT p.m, p.c FROM per AS p INNER JOIN top AS t ON p.m = t.m"`,
    );
  });

  it('compiles expression subqueries and the enclosing level independently', () => {
    const query =
      "SELECT count() FROM spans WHERE TraceId IN (SELECT TraceId FROM spans WHERE Model != '') " +
      'AND Duration > (SELECT max(Value) FROM logs)';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT * FROM otel_traces) SELECT * FROM (SELECT count() FROM spans WHERE TraceId IN (WITH spans AS (SELECT Attributes, TraceId, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT TraceId FROM spans WHERE Model != '')) AND Duration > (WITH logs AS (SELECT Level, Value FROM otel_logs WHERE Level > 1) SELECT * FROM (SELECT max(Value) FROM logs)))"`,
    );
  });

  it('leaves a subquery that names an entry of an enclosing WITH', () => {
    const query =
      "WITH 'gpt' AS wanted SELECT c FROM (SELECT count() AS c FROM spans WHERE Model = wanted)";
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (WITH 'gpt' AS wanted SELECT c FROM (SELECT count() AS c FROM spans WHERE Model = wanted))"`,
    );
  });

  it('compiles a CTE body whose subquery reads an earlier CTE', () => {
    const query =
      "WITH picked AS (SELECT TraceId FROM spans WHERE Model = 'gpt'), " +
      'per AS (SELECT Model AS m, count() AS c FROM spans WHERE TraceId IN (SELECT TraceId FROM picked) GROUP BY m) ' +
      'SELECT m, c FROM per';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH picked AS (WITH spans AS (SELECT Attributes, TraceId, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT TraceId FROM spans WHERE Model = 'gpt')), per AS (WITH spans AS (SELECT *, Attributes['model'] AS Model FROM otel_traces) SELECT * FROM (SELECT Model AS m, count() AS c FROM spans WHERE TraceId IN (SELECT TraceId FROM picked) GROUP BY m)) SELECT m, c FROM per"`,
    );
  });

  it('keeps a subquery in its enclosing level when its CTE body names a view table', () => {
    // ClickHouse resolves `spans` in `picked` at the `per` reference, within the level's scope.
    const query =
      'WITH picked AS (SELECT TraceId FROM spans AS s), ' +
      'per AS (SELECT count() AS c FROM spans WHERE TraceId IN (SELECT TraceId FROM picked)) ' +
      'SELECT c FROM per';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT * FROM otel_traces) SELECT * FROM (WITH picked AS (SELECT TraceId FROM spans AS s), per AS (SELECT count() AS c FROM spans WHERE TraceId IN (SELECT TraceId FROM picked)) SELECT c FROM per)"`,
    );
  });

  it('leaves a subquery that reads a CTE named like an aggregate of its table', () => {
    // Compiled on its own, the level would hide `Requests` and read the CTE instead of `count()`.
    expect(
      sql('WITH Requests AS (SELECT 1 AS x) SELECT c FROM (SELECT Requests AS c FROM spans)', view),
    ).toMatchInlineSnapshot(
      `"WITH count() AS Requests, spans AS (SELECT * FROM otel_traces) SELECT * FROM (WITH Requests AS (SELECT 1 AS x) SELECT c FROM (SELECT Requests AS c FROM spans))"`,
    );
  });

  it('leaves a subquery that reads a nested level whose query reads a CTE that names a view table', () => {
    // `lvl` reads `raw`, and ClickHouse would resolve `raw`'s `spans` inside the level `per` defines.
    const nested = parsed(
      'SELECT TraceId FROM logs WHERE TraceId IN (SELECT TraceId FROM raw)',
    ) as QuerySelectNode;
    const query = q.uncached.select({
      with: {
        entries: [
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('raw'),
            parsed('SELECT TraceId FROM spans AS s'),
          ),
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('lvl'),
            q.uncached.select({ ...nested.body, context: { timezone: 'UTC' } }),
          ),
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('per'),
            parsed('SELECT count() AS c FROM spans WHERE TraceId IN (SELECT TraceId FROM lvl)'),
          ),
        ],
      },
      items: [q.uncached.selectStar()],
      from: q.uncached.ident('per'),
    });
    expect(sql(query, view)).not.toContain('per AS (WITH');
  });

  it('leaves a subquery that correlates with the select that holds it', () => {
    const query =
      'SELECT Service, (SELECT count() FROM spans WHERE spans.Service = l.Service) AS n FROM logs AS l';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT * FROM otel_traces), logs AS (SELECT * FROM otel_logs WHERE Level > 1) SELECT * FROM (SELECT Service, (SELECT count() FROM spans WHERE spans.Service = l.Service) AS n FROM logs AS l)"`,
    );
  });

  it('leaves a subquery over a table whose physical table is named like an alias of the view', () => {
    expect(
      sql('SELECT n FROM (SELECT Value AS n FROM gauges GROUP BY n)', view),
    ).toMatchInlineSnapshot(
      `"WITH gauges AS (SELECT * FROM metrics WHERE Kind = 'gauge') SELECT * FROM (SELECT n FROM (SELECT Value AS n FROM gauges GROUP BY n))"`,
    );
    const query = 'SELECT n FROM (SELECT Name AS n FROM metrics GROUP BY n)';
    expect(sql(query, view)).toMatchInlineSnapshot(
      `"WITH metrics AS (SELECT *, MetricName AS Name FROM metrics) SELECT * FROM (SELECT n FROM (SELECT Name AS n FROM metrics GROUP BY n))"`,
    );
  });
});

describe('compileQuery — table specs', () => {
  it('builds the spec of each table the level reads, and of no other', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({ scalars: { Model: "Attributes['model']" } }),
        logs: tableBinding({ derivedScalars: { Errors: "countIf(Level = 'ERROR')" } }),
        metrics: tableBinding({ scalars: { Value: 'Sum' } }),
      },
    });
    const declared = buildViewSpec(view, testDialect);
    const built = (query: string): string[] => {
      const aliases: string[] = [];
      const spec: ViewSpec = {
        ...declared,
        tables: new LazyTableSpecs(
          view.relations,
          (alias) => {
            aliases.push(alias);
            return declared.tables.get(alias)!;
          },
          (name) => declared.tables.declaring(name),
        ),
      };
      compileQuery(parsed(query), spec, testDialect);
      return aliases;
    };
    expect({
      sole: built('SELECT Model FROM spans WHERE ServiceName IN (SELECT ServiceName FROM logs)'),
      external: built('SELECT * FROM service_series'),
      aggregate: built('SELECT Errors FROM service_series'),
    }).toEqual({ sole: ['logs', 'spans'], external: [], aggregate: ['logs'] });
  });
});

describe('compileQuery — the wrapping assembly', () => {
  const spans = buildView({
    tables: {
      spans: tableBinding({
        scalars: { Model: "Attributes['model']", Upper: 'upper(Model)' },
        where: "SeverityText = 'ERROR'",
      }),
    },
  });

  it('returns the query unchanged when the view has no tables', () => {
    expect(sql('SELECT 1', buildView({}))).toBe('SELECT 1');
  });

  it('wraps the select under the table CTE, projecting only the scalars it reaches', () => {
    expect(sql('SELECT Model FROM spans', spans)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT Attributes, SeverityText, Attributes['model'] AS Model FROM spans WHERE SeverityText = 'ERROR') SELECT * FROM (SELECT Model FROM spans)"`,
    );
  });

  it('keeps every scalar for a bare `SELECT *`, which reads columns by name', () => {
    expect(sql('SELECT * FROM spans', spans)).toMatchInlineSnapshot(
      `"WITH spans AS (SELECT *, Attributes['model'] AS Model, upper(Model) AS Upper FROM spans WHERE SeverityText = 'ERROR') SELECT * FROM (SELECT * FROM spans)"`,
    );
  });

  it('pins the row scalars of the tables a `SELECT *` reads, and of no other table', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({ scalars: { Model: 'upper(Base)' } }),
        logs: tableBinding({ scalars: { Level: 'lower(Other)' } }),
      },
      bindings: { Base: scalarBinding("'b'"), Other: scalarBinding("'o'") },
    });
    expect({
      spans: sql('SELECT * FROM spans', view),
      external: sql('SELECT * FROM service_series', view),
    }).toMatchInlineSnapshot(`
      {
        "external": "SELECT * FROM service_series",
        "spans": "WITH 'b' AS Base, spans AS (SELECT *, upper(Base) AS Model FROM spans) SELECT * FROM (SELECT * FROM spans)",
      }
    `);
  });

  it('declares the scalars a query reads from a view without tables', () => {
    const tableless = buildView({
      bindings: { _host_frame_id: scalarBinding("'services/checkout'") },
    });
    expect({
      reads: sql('SELECT _host_frame_id AS Host FROM inline', tableless),
      ignores: sql('SELECT 1 AS One FROM inline', tableless),
    }).toMatchInlineSnapshot(`
      {
        "ignores": "SELECT 1 AS One FROM inline",
        "reads": "WITH 'services/checkout' AS _host_frame_id SELECT * FROM (SELECT _host_frame_id AS Host FROM inline)",
      }
    `);
  });

  it('leaves a select alone when nothing is prepended: no CTE, no wrap', () => {
    const bare = buildView({ tables: { spans: tableBinding() } });
    expect(sql('SELECT count() FROM spans', bare)).toBe('SELECT count() FROM spans');
    expect(sql('SELECT count() FROM other', spans)).toBe('SELECT count() FROM other');
  });

  it('carries a structured root the same way as text', () => {
    expect(sql(structuredQueryToNode({ select: ['Model'], from: 'spans' }), spans)).toBe(
      sql('SELECT Model FROM spans', spans),
    );
  });

  it('keeps the table CTE for a relation the dialect carries as text, found by its tokens', () => {
    expect(sql('SELECT Model FROM spans FINAL', spans)).toBe(
      "WITH spans AS (SELECT *, Attributes['model'] AS Model FROM spans WHERE SeverityText = 'ERROR') SELECT * FROM (SELECT Model FROM spans FINAL)",
    );
  });

  it('leaves the render context of the root off the compiled tree', () => {
    const context = {
      timerange: { start: 0, end: 3_600_000 },
      resolution: 'high' as const,
      interval: { value: 1, unit: 'minutes' as const },
      timezone: 'UTC' as const,
    };
    const select = (window: typeof context) =>
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('Model'))],
        from: q.uncached.ident('spans'),
        where: q.uncached.ident('Model'),
        context: window,
      });
    const root = rootSpec(spans, {});
    const options = { levels: queryLevels(spans, root).levels };
    const compiled = compileQuery(select(context), root, testDialect, options);
    const moved = compileQuery(
      select({ ...context, timerange: { start: 3_600_000, end: 7_200_000 } }),
      root,
      testDialect,
      options,
    );
    expect({
      rendered: testDialect.render(compiled, { levels: true }),
      closed: compiled.closed,
      equal: compiled.exactKey === moved.exactKey,
    }).toMatchInlineSnapshot(`
      {
        "closed": true,
        "equal": true,
        "rendered": {
          "levels": [],
          "placeholders": [],
          "sql": "WITH spans AS (SELECT Attributes, SeverityText, Attributes['model'] AS Model FROM spans WHERE SeverityText = 'ERROR') SELECT * FROM (SELECT Model FROM spans WHERE Model)",
        },
      }
    `);
  });

  describe('WITH scalars', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          scalars: { Requests: 'count()', Mean: 'avg(Duration)', Model: "Attributes['model']" },
        }),
      },
      bindings: { Limit: scalarBinding('100') },
    });

    it('promotes the aggregates and top-level bindings the select reaches, and prunes the rest', () => {
      expect(sql('SELECT Requests FROM spans WHERE Duration < Limit', view)).toMatchInlineSnapshot(
        `"WITH 100 AS \`Limit\`, count() AS Requests SELECT * FROM (SELECT Requests FROM spans WHERE Duration < \`Limit\`)"`,
      );
    });

    it('keeps the first reached binding when an unused binding has the same body', () => {
      const metrics = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Unused: 'count()', Requests: 'count()', Twice: 'Requests * 2' },
          }),
        },
      });
      expect(sql('SELECT Twice FROM spans', metrics)).toBe(
        'WITH count() AS Requests, Requests * 2 AS Twice SELECT * FROM (SELECT Twice FROM spans)',
      );
    });

    it('projects wildcard dependencies and skips unused internal aliases of physical columns', () => {
      const metrics = buildView({
        tables: {
          samples: tableBinding({
            scalars: { Rate: 'Value / Seconds' },
            internalScalars: { Seconds: 'Seconds', Unused: 'Unused' },
          }),
        },
      });
      expect(sql('SELECT * FROM samples', metrics)).toBe(
        'WITH samples AS (SELECT *, Value / Seconds AS Rate, Seconds AS Seconds FROM samples) SELECT * FROM (SELECT * FROM samples)',
      );
    });

    it('lets an output alias take a promoted name: inside the wrap the alias wins', () => {
      expect(sql('SELECT count() * 2 AS Requests FROM spans', view)).toMatchInlineSnapshot(
        `"SELECT count() * 2 AS Requests FROM spans"`,
      );
    });

    it('leaves a user WITH inside the wrap, where it cannot collide with the prelude', () => {
      expect(
        sql('WITH Model AS (SELECT 1) SELECT Requests FROM spans', view),
      ).toMatchInlineSnapshot(
        `"WITH count() AS Requests SELECT * FROM (WITH Model AS (SELECT 1) SELECT Requests FROM spans)"`,
      );
    });

    it('wraps a set operation', () => {
      expect(
        sql('SELECT Model FROM spans UNION ALL SELECT Model FROM spans', view),
      ).toMatchInlineSnapshot(
        `"WITH spans AS (SELECT *, Attributes['model'] AS Model FROM spans) SELECT * FROM (SELECT Model FROM spans UNION ALL SELECT Model FROM spans)"`,
      );
    });

    it('compiles a raw union nested with a context as a level against the spec its context reads', () => {
      const timed = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Model: "Attributes['model']" },
            timestamp: 'Timestamp',
          }),
        },
      });
      const outer = q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.syntax.statement(
          'SELECT Model FROM spans UNION ALL SELECT Model FROM spans',
          {
            timerange: { start: 0, end: 3_600_000 },
            timezone: 'UTC',
          },
        ),
      });
      expect(sql(outer, timed)).toMatchInlineSnapshot(
        `"SELECT * FROM (WITH spans AS (SELECT *, Attributes['model'] AS Model FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Model FROM spans UNION ALL SELECT Model FROM spans))"`,
      );
    });

    it('compiles a level nested in a union arm against its own spec', () => {
      const timed = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Model: "Attributes['model']" },
            timestamp: 'Timestamp',
          }),
          logs: tableBinding({ scalars: { Model: "Attributes['model']" }, timestamp: 'Timestamp' }),
        },
      });
      const arm = q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('Model'))],
        from: q.uncached.ident('logs'),
        context: { timerange: { start: 0, end: 60_000 }, timezone: 'UTC' },
      });
      const union = q.uncached.setOperation({
        left: q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Model'))],
          from: q.uncached.ident('spans'),
        }),
        operator: { union: {} },
        quantifier: { all: {} },
        right: q.uncached.select({ items: [q.uncached.selectStar()], from: arm }),
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      const outer = q.uncached.select({ items: [q.uncached.selectStar()], from: union });
      expect(sql(outer, timed)).toMatchInlineSnapshot(
        `"SELECT * FROM (WITH spans AS (SELECT *, Attributes['model'] AS Model, toDateTime64(Timestamp, 3, 'UTC') AS _ts FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Model FROM spans UNION ALL SELECT * FROM (WITH logs AS (SELECT Attributes, Timestamp, Attributes['model'] AS Model FROM logs WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_2:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_2:Int64})) SELECT * FROM (SELECT Model FROM logs))))"`,
      );
    });

    it('compiles the tagged arms of a union beneath a wrapper that carries the trailing clauses', () => {
      // A union level with `limit` lowers to `SELECT * FROM (<arm> UNION ALL <arm>) LIMIT n`:
      // the wrapper is the level, and the chain beneath it carries no context of its own.
      const timed = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Model: "Attributes['model']" },
            timestamp: 'Timestamp',
          }),
        },
      });
      const arm = (context: object) =>
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Model'))],
          from: q.uncached.ident('spans'),
          context,
        });
      const wrapper = q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.setOperation({
          left: arm({ timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' }),
          operator: { union: {} },
          quantifier: { all: {} },
          right: arm({ timezone: 'UTC' }),
        }),
        fetch: { count: 10 },
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      expect(sql(wrapper, timed)).toMatchInlineSnapshot(
        `"SELECT * FROM (SELECT * FROM (WITH spans AS (SELECT Attributes, Timestamp, Attributes['model'] AS Model FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Model FROM spans)) UNION ALL SELECT * FROM (WITH spans AS (SELECT Attributes, Attributes['model'] AS Model FROM spans) SELECT * FROM (SELECT Model FROM spans))) LIMIT 10"`,
      );
    });

    it('isolates the WITH of a compiled arm in a derived table', () => {
      // ClickHouse applies the WITH of a set operation's first arm to the arms
      // after it; a later arm over the physical table would read the first
      // arm's filtered definition.
      const timed = buildView({
        tables: { spans: tableBinding({ timestamp: 'Timestamp' }) },
      });
      const arm = (context: object) =>
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Model'))],
          from: q.uncached.ident('spans'),
          context,
        });
      const union = q.uncached.setOperation({
        left: arm({ timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' }),
        operator: { union: {} },
        quantifier: { all: {} },
        right: arm({ timezone: 'UTC' }),
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      expect(sql(union, timed)).toMatchInlineSnapshot(
        `"SELECT * FROM (WITH spans AS (SELECT Model, Timestamp FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Model FROM spans)) UNION ALL SELECT Model FROM spans"`,
      );
    });

    it('leaves a union-level CTE to the tagged arms that read it', () => {
      // The level's `WITH events AS (…)` encloses the arms, so an arm reading
      // `events` reads that CTE, not the view table of the same name.
      const named = buildView({
        tables: {
          events: tableBinding({
            scalars: { Model: "Attributes['model']" },
            timestamp: 'Timestamp',
          }),
        },
      });
      const arm = (context: object) =>
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('n'))],
          from: q.uncached.ident('events'),
          context,
        });
      const wrapper = q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('events'),
              q.uncached.select({
                items: [
                  q.uncached.aliasedSelectItem(
                    q.uncached.selectItem(q.uncached.number(123)),
                    q.uncached.unqualifiedIdentifier('n'),
                  ),
                ],
              }),
            ),
          ],
        },
        items: [q.uncached.selectStar()],
        from: q.uncached.setOperation({
          left: arm({ timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' }),
          operator: { union: {} },
          quantifier: { all: {} },
          right: arm({ timezone: 'UTC' }),
        }),
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      expect(sql(wrapper, named)).toMatchInlineSnapshot(
        `"WITH events AS (SELECT 123 AS n) SELECT * FROM (SELECT n FROM events UNION ALL SELECT n FROM events)"`,
      );
    });

    it('leaves a union-level scalar binding to the tagged arms that read it', () => {
      // `WITH 7 AS Requests` encloses the arms, so an arm never promotes the
      // view aggregate of that name over it.
      const counted = buildView({
        tables: {
          spans: tableBinding({ scalars: { Requests: 'count()' }, timestamp: 'Timestamp' }),
        },
      });
      const arm = (context: object) =>
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Requests'))],
          from: q.uncached.ident('spans'),
          context,
        });
      const wrapper = q.uncached.select({
        with: {
          entries: [
            q.uncached.cse(q.uncached.unqualifiedIdentifier('Requests'), q.uncached.number(7)),
          ],
        },
        items: [q.uncached.selectStar()],
        from: q.uncached.setOperation({
          left: arm({ timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' }),
          operator: { union: {} },
          quantifier: { all: {} },
          right: arm({ timezone: 'UTC' }),
        }),
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      expect(sql(wrapper, counted)).toMatchInlineSnapshot(
        `"WITH 7 AS Requests SELECT * FROM (SELECT * FROM (WITH spans AS (SELECT * FROM spans WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start_1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end_1:Int64})) SELECT * FROM (SELECT Requests FROM spans)) UNION ALL SELECT Requests FROM spans)"`,
      );
    });

    it('refuses a nested level in a position the level mapping does not traverse', () => {
      // A level inside a scalar subquery would run with its view aliases and
      // time filter as written; the compile reports it instead.
      const timed = buildView({
        tables: { spans: tableBinding({ timestamp: 'Timestamp' }) },
      });
      const level = q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.call('count', []))],
        from: q.uncached.ident('spans'),
        context: { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' },
      });
      const outer = q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.scalarSubquery(level))],
        from: q.uncached.ident('spans'),
      });
      expect(() => sql(outer, timed)).toThrow(UncompiledNestedLevelError);
    });

    it('wraps text the dialect cannot read, keeping the entries its tokens name', () => {
      expect(
        sql(q.uncached.syntax.statement('SELECT Requests FROM spans WHERE'), view),
      ).toMatchInlineSnapshot(
        `"WITH count() AS Requests SELECT * FROM (SELECT Requests FROM spans WHERE)"`,
      );
    });

    it('never promotes an aggregate a top-level binding hides', () => {
      const hidden = buildView({
        tables: { spans: tableBinding({ scalars: { Requests: 'count()' } }) },
        bindings: { Requests: scalarBinding('7') },
      });
      expect(sql('SELECT Requests FROM spans', hidden)).toBe(
        'WITH 7 AS Requests SELECT * FROM (SELECT Requests FROM spans)',
      );
    });
  });

  describe('parameters', () => {
    it('merges the query parameters with the view param bindings under the rendered ones', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ scalars: { Model: 'm' }, where: 'Service = {service:String}' }),
        },
        bindings: { service: paramBinding('api') },
      });
      expect(
        compileView(
          parsed({ sql: 'SELECT Model FROM spans LIMIT {n:UInt64}', parameters: { n: 5 } }),
          view,
        ),
      ).toMatchInlineSnapshot(`
        {
          "parameters": {
            "qp0": 5,
            "service": "api",
          },
          "sql": "WITH spans AS (SELECT Service, m, m AS Model FROM spans WHERE Service = {service:String}) SELECT * FROM (SELECT Model FROM spans LIMIT {qp0:UInt64})",
        }
      `);
    });
  });

  describe('scan narrowing', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({
          derivedScalars: {
            Errors: "countIf(Status = 'ERROR')",
            Slow: 'countIf(Duration > 1000)',
            Total: 'count()',
          },
        }),
      },
    });

    it('ANDs the union of the reached scopes into the scan', () => {
      expect(sql('SELECT Errors, Slow FROM spans', view)).toMatchInlineSnapshot(
        `"WITH countIf(Status = 'ERROR') AS Errors, countIf(Duration > 1000) AS Slow, spans AS (SELECT * FROM spans WHERE Status = 'ERROR' OR Duration > 1000) SELECT * FROM (SELECT Errors, Slow FROM spans)"`,
      );
    });

    it('narrows a grouping select by the scopes of lowered measures, whose empty reading is no reading', () => {
      expect(sql('SELECT Route, Errors, Slow FROM spans GROUP BY Route', view)).toContain(
        "FROM spans WHERE Status = 'ERROR' OR Duration > 1000)",
      );
      expect(
        sql(
          structuredQueryToNode({ select: ['Errors'], from: 'spans', group_by: ['Route'] }),
          view,
        ),
      ).toContain("FROM spans WHERE Status = 'ERROR')");
    });

    it("stands down for a grouping select's own filtered aggregate, whose empty group reads a true zero", () => {
      // Without this a service with no errors drops out of the result instead
      // of reading 0. An author who wants it gone writes the predicate in the
      // query's own WHERE, which prunes the scan just as well.
      expect(
        sql("SELECT Route, countIf(Status = 'ERROR') FROM spans GROUP BY Route", view),
      ).not.toContain('WHERE');
      expect(
        sql('SELECT Errors, countIf(Duration > 5) FROM spans GROUP BY Route', view),
      ).not.toContain('WHERE');
    });

    it('stands down for a grouping select reaching an aggregate scalar the author wrote', () => {
      const authored = buildView({
        tables: {
          spans: tableBinding({
            scalars: { ApiErrors: 'countIf(IsApiCall AND IsError)' },
            derivedScalars: { Errors: "countIf(Status = 'ERROR')" },
          }),
        },
      });
      expect(sql('SELECT Route, ApiErrors FROM spans GROUP BY Route', authored)).not.toContain(
        'WHERE',
      );
      expect(
        sql('SELECT Route, Errors, ApiErrors FROM spans GROUP BY Route', authored),
      ).not.toContain('WHERE');
      expect(sql('SELECT ApiErrors FROM spans', authored)).toContain(
        'FROM spans WHERE IsApiCall AND IsError)',
      );
    });

    it('treats every grouping form as grouping, and an empty GROUP BY as none', () => {
      const grouped = (clause: string) =>
        sql(`SELECT countIf(Duration > 5) FROM spans${clause}`, view);
      expect(grouped(' GROUP BY Route')).not.toContain('WHERE');
      expect(grouped(' GROUP BY Route WITH ROLLUP')).not.toContain('WHERE');
      expect(grouped(' GROUP BY GROUPING SETS ((Route))')).not.toContain('WHERE');
      expect(grouped('')).toContain('FROM spans WHERE Duration > 5)');
    });

    it('leaves out a conjunct that excludes a value read out of a column, keeping the groups it would empty', () => {
      // The shape a failure counter takes: one metric, minus the rows that
      // succeeded. `Attributes['success'] != 'true'` skips no granule, so
      // dropping it costs no pruning and keeps a tool whose calls all passed.
      const metrics = buildView({
        tables: {
          m: tableBinding({
            scalars: { CpuState: "Attributes['state']" },
            derivedScalars: {
              ToolFailures:
                "countIf(MetricName = 'codex.tool.call' AND Attributes['success'] != 'true')",
              Denials:
                "countIf(MetricName = 'codex.guardian.review' AND Attributes['decision'] IN ('denied', 'deny'))",
              CpuBusy: "sumIf(Value, MetricName = 'system.cpu.time' AND CpuState != 'idle')",
              NetRx: "sumIf(Value, MetricName = 'system.network.io' AND Device != 'lo')",
            },
          }),
        },
      });
      expect(sql('SELECT Tool, ToolFailures FROM m GROUP BY Tool', metrics)).toContain(
        "FROM m WHERE MetricName = 'codex.tool.call')",
      );
      // Reached through a scalar that reads the value out of the map.
      expect(sql('SELECT Host, CpuBusy FROM m GROUP BY Host', metrics)).toContain(
        "FROM m WHERE MetricName = 'system.cpu.time')",
      );
      // A positive match is answered by an index over the same values, and a
      // conjunct that names a column skips rows however it compares.
      expect(sql('SELECT A, Denials FROM m GROUP BY A', metrics)).toContain(
        "WHERE MetricName = 'codex.guardian.review' AND Attributes['decision'] IN ('denied', 'deny')",
      );
      expect(sql('SELECT Host, NetRx FROM m GROUP BY Host', metrics)).toContain(
        "WHERE MetricName = 'system.network.io' AND Device != 'lo'",
      );
    });

    it('leaves out every spelling that reads a value out of a column without matching it', () => {
      const spellings = {
        NotEq: "Attributes['ok'] != 'true'",
        NotLike: "Attributes['ok'] NOT LIKE 'tru%'",
        Like: "Attributes['ok'] LIKE 'tru%'",
        NotBetween: "Attributes['n'] NOT BETWEEN 1 AND 5",
        NotNull: "Attributes['ok'] IS NOT NULL",
        NotIn: "Attributes['ok'] NOT IN ('a', 'b')",
      };
      const kept = {
        Eq: "Attributes['ok'] = 'true'",
        In: "Attributes['ok'] IN ('a', 'b')",
        KeyFn: 'toStartOfFiveMinutes(TimeUnix) > TimeUnix',
        MapHas: "mapContains(Attributes, 'ok')",
      };
      const view = buildView({
        tables: {
          m: tableBinding({
            derivedScalars: Object.fromEntries(
              Object.entries({ ...spellings, ...kept }).map(([name, rest]) => [
                name,
                `countIf(MetricName = 'b' AND ${rest})`,
              ]),
            ),
          }),
        },
      });
      for (const name of Object.keys(spellings)) {
        expect(sql(`SELECT G, ${name} FROM m GROUP BY G`, view)).toContain(
          "FROM m WHERE MetricName = 'b')",
        );
      }
      for (const [name, rest] of Object.entries(kept)) {
        expect(sql(`SELECT G, ${name} FROM m GROUP BY G`, view)).toContain(
          `WHERE MetricName = 'b' AND ${rest}`,
        );
      }
      // An ungrouped select retains the table filter.
      expect(sql('SELECT NotEq FROM m', view)).toContain(
        "WHERE MetricName = 'b' AND Attributes['ok'] != 'true'",
      );
    });

    it('treats DISTINCT as folding rows, exactly as GROUP BY', () => {
      const distinct = buildView({
        tables: {
          spans: tableBinding({
            scalars: { Authored: "countIf(Status = 'ERROR')" },
            derivedScalars: { Errors: "countIf(Status = 'ERROR')" },
          }),
        },
      });
      expect(sql('SELECT DISTINCT Route, countIf(IsError) FROM spans', distinct)).not.toContain(
        'WHERE',
      );
      expect(sql('SELECT DISTINCT Route, Authored FROM spans', distinct)).not.toContain('WHERE');
      expect(sql('SELECT DISTINCT Route, Errors FROM spans', distinct)).toContain(
        "FROM spans WHERE Status = 'ERROR')",
      );
      expect(sql('SELECT countIf(IsError) FROM spans', distinct)).toContain(
        'FROM spans WHERE IsError)',
      );
    });

    it('stands down when the select reaches a top-level binding that aggregates', () => {
      const bound = buildView({
        tables: {
          spans: tableBinding({ derivedScalars: { Errors: "countIf(Status = 'ERROR')" } }),
        },
        bindings: { Overall: scalarBinding('count()') },
      });
      expect(sql('SELECT Route, Errors, Overall FROM spans GROUP BY Route', bound)).not.toContain(
        'WHERE',
      );
      expect(sql('SELECT Route, Errors FROM spans GROUP BY Route', bound)).toContain(
        "FROM spans WHERE Status = 'ERROR')",
      );
    });

    it('narrows a structured query with a quoted table name', () => {
      expect(sql(structuredQueryToNode({ select: ['Errors'], from: '`spans`' }), view)).toContain(
        "FROM spans WHERE Status = 'ERROR')",
      );
    });

    it('stands down when a reached aggregate has no scope', () => {
      expect(sql('SELECT Errors, Total FROM spans', view)).not.toContain('WHERE');
    });

    it('stands down when the select computes an unfiltered aggregate of its own', () => {
      expect(sql('SELECT Errors, count() FROM spans', view)).not.toContain('WHERE');
    });

    it('joins a filtered aggregate the select computes itself, and narrows by it alone when it reaches no measure', () => {
      expect(sql('SELECT Errors, countIf(Duration > 5) AS Slow5 FROM spans', view)).toContain(
        "FROM spans WHERE Duration > 5 OR Status = 'ERROR')",
      );
      expect(sql('SELECT countIf(Duration > 5) FROM spans', view)).toContain(
        'FROM spans WHERE Duration > 5)',
      );
    });

    it('narrows a scan a reached window reads only by filters over its partition columns', () => {
      const windowed = buildView({
        tables: {
          metrics: tableBinding({
            internalScalars: {
              Key: 'cityHash64(MetricName, Host)',
              Prev: 'lagInFrame(Value) OVER (PARTITION BY Key ORDER BY t)',
            },
            determines: { Key: ['MetricName', 'Host'] },
            derivedScalars: { Bytes: "sumIf(Value - Prev, MetricName = 'bytes')" },
            scalars: { Drops: "countIf(Value - Prev < 0, MetricName = 'bytes')" },
          }),
        },
      });
      expect(sql('SELECT Bytes FROM metrics', windowed)).toContain(
        "AS Prev FROM metrics WHERE MetricName = 'bytes')",
      );
      expect(sql('SELECT Drops FROM metrics', windowed)).toContain(
        "AS Prev FROM metrics WHERE MetricName = 'bytes')",
      );
      expect(sql("SELECT Bytes, countIf(Prev = 0, Host = 'h') FROM metrics", windowed)).toContain(
        "AS Prev FROM metrics WHERE Host = 'h' OR MetricName = 'bytes')",
      );
      expect(
        sql('SELECT Bytes, countIf(Prev = 0, Value > 0) FROM metrics', windowed),
      ).not.toContain('WHERE');
    });

    it('stands down for an own filter the table CTE cannot evaluate', () => {
      const bound = buildView({
        tables: {
          spans: tableBinding({
            derivedScalars: { Errors: "countIf(Status = 'ERROR')" },
            scalars: { Model: "Attributes['model']", Rank: 'row_number() OVER (ORDER BY Ts)' },
          }),
        },
        bindings: { Limit: scalarBinding('5') },
      });
      expect(sql('SELECT Errors, countIf(Duration > Limit) FROM spans', bound)).not.toContain(
        'WHERE',
      );
      expect(sql('SELECT Errors, countIf(Rank < 3) FROM spans', bound)).not.toContain('WHERE');
      expect(sql("SELECT Model AS M, countIf(M = 'x') FROM spans GROUP BY M", bound)).not.toContain(
        'WHERE',
      );
      expect(sql('SELECT Errors, sum(Duration) OVER () FROM spans', bound)).not.toContain('WHERE');
    });

    it('narrows by an aggregate filter that uses an output alias', () => {
      const aliased = buildView({
        tables: {
          spans: tableBinding({
            derivedScalars: { Errors: "countIf(Status = 'ERROR')" },
            scalars: { Model: "Attributes['model']" },
          }),
        },
      });
      expect(sql("SELECT Model AS M, countIf(M = 'x') FROM spans", aliased)).toContain(
        "WHERE Model = 'x')",
      );
    });

    it('stands down when the select reads columns dynamically', () => {
      expect(sql('SELECT *, Errors FROM spans', view)).not.toContain('WHERE');
    });

    it('leaves a conjunct over a text-indexed column out of the scan, and stands down when none is left', () => {
      const logs = buildView({
        tables: {
          logs: tableBinding({
            table: 'otel_logs',
            scalars: { EventName: "LogAttributes['event.name']" },
            derivedScalars: {
              Starts: "countIf(EventName = 'start' AND ServiceName = 'web')",
              Sessions: "uniqExactIf(LogAttributes['session.id'], EventName = 'start')",
              Errors: "countIf(SeverityText = 'ERROR')",
            },
          }),
        },
      });
      const otelLogs = {
        ...NO_INSTALLED_RESOURCES,
        unnarrowable: new Set(['LogAttributes', 'Body']),
      };
      const indexed: DBResources = discovered((table) =>
        table === 'otel_logs' ? otelLogs : undefined,
      );
      expect(sql('SELECT Starts, Errors FROM logs', logs, indexed)).toContain(
        "FROM otel_logs WHERE ServiceName = 'web' OR SeverityText = 'ERROR')",
      );
      expect(sql('SELECT Sessions, Errors FROM logs', logs, indexed)).not.toContain('WHERE');
      expect(sql("SELECT countIf(hasToken(Body, 'x')) FROM logs", logs, indexed)).not.toContain(
        'WHERE',
      );
      expect(sql('SELECT Starts, Errors FROM logs', logs)).toContain(
        "FROM otel_logs WHERE EventName = 'start' AND ServiceName = 'web' OR SeverityText = 'ERROR')",
      );
    });

    it('narrows a table the engine discovered no resources on as if no index covered it', () => {
      expect(sql('SELECT Errors FROM spans', view, () => undefined)).toContain(
        "WHERE Status = 'ERROR'",
      );
    });

    it('stands down when a subquery reads the same table, which would see the narrowed rows too', () => {
      expect(
        sql('SELECT Errors FROM spans WHERE Id IN (SELECT Id FROM spans)', view),
      ).not.toContain('spans AS (');
    });
  });

  /**
   * A table whose `Rate` reads a window over `_series_epoch`, and carries a
   * window-free body for queries whose groups hold whole epochs. `Host` and
   * `Name` read keys of one map, which the epoch reads whole.
   */
  function windowedRates(): LoweredParameterizedViewNode {
    const metrics = tableBinding({
      scalars: {
        Host: "ResourceAttributes['host']",
        Name: "ResourceAttributes['name']",
        Share: 'Rate / Cores',
        RowShare: 'Rate / count()',
      },
      internalScalars: {
        _series_epoch: 'cityHash64(Host, MetricName, StartTimeUnix)',
        Prev: 'lagInFrame(Value) OVER (PARTITION BY _series_epoch ORDER BY t)',
      },
      derivedScalars: {
        Rate: "sumIf(Value - Prev, MetricName = 'cpu')",
        Cores: "maxIf(Value, MetricName = 'cores')",
      },
      determines: { _series_epoch: ['Host', 'MetricName', 'StartTimeUnix'] },
    });
    const scalars = new Map(metrics.scalars);
    scalars.set('Rate', {
      ...scalars.get('Rate')!,
      wholePartitions: {
        expression: testDialect.parseExpressionOrThrow(
          q.uncached,
          "sumIf(Value, MetricName = 'cpu')",
        ),
        partition: '_series_epoch',
      },
    });
    return buildView({ tables: { metrics: { ...metrics, scalars } } });
  }

  describe('window-free aggregate bodies', () => {
    const view = windowedRates();
    const windowFree = "sumIf(Value, MetricName = 'cpu') AS Rate";

    it('reads the window-free body when every group holds whole partitions', () => {
      for (const query of [
        'SELECT Rate FROM metrics',
        'SELECT Host, Rate FROM metrics GROUP BY Host',
        "SELECT Host, Rate FROM metrics WHERE MetricName = 'cpu' GROUP BY Host",
        "SELECT ResourceAttributes['host'] AS h, Rate FROM metrics GROUP BY ResourceAttributes['host']",
        'SELECT Host, MetricName, Rate FROM metrics GROUP BY ROLLUP(Host, MetricName)',
        "SELECT lower(Host), Rate FROM metrics WHERE startsWith(MetricName, 'c') GROUP BY lower(Host)",
        'SELECT Share FROM metrics',
        // An output alias reads as the expression it names.
        'SELECT Host AS H, Rate FROM metrics GROUP BY H',
        "SELECT ResourceAttributes['host'] AS h, Rate FROM metrics WHERE h != '' GROUP BY h",
        // Inside its own expression, an alias's name reads the scalar it shadows.
        'SELECT lower(Host) AS Host, Rate FROM metrics GROUP BY Host',
      ]) {
        const compiled = sql(query, view);
        expect(compiled, query).toContain(windowFree);
        expect(compiled, query).not.toContain('lagInFrame');
      }
    });

    it('reads the windowed body when a group can split a partition', () => {
      for (const query of [
        'SELECT t, Rate FROM metrics GROUP BY t',
        'SELECT Rate FROM metrics WHERE Value > 0',
        'SELECT Host, Rate FROM metrics GROUP BY 1',
        'SELECT t AS Host, Rate FROM metrics GROUP BY Host',
        'SELECT Host, t, Rate FROM metrics GROUP BY ROLLUP(Host, t)',
        'SELECT Rate FROM metrics WHERE Host IN (SELECT Host FROM hosts)',
        // Another key of the map `Host` reads by key: not part of the series.
        'SELECT Name, Rate FROM metrics GROUP BY Name',
        'SELECT Rate FROM metrics WHERE rand() < 0.5',
        // ClickHouse can read a parameter in GROUP BY as a select item's position.
        'SELECT t, Rate FROM metrics GROUP BY {g:UInt8}',
        // A subquery that does not define `Rate` would read this level's body.
        'SELECT Host, Rate, (SELECT 1) AS one FROM metrics GROUP BY Host',
        // An alias naming a literal is still a position.
        'SELECT 1 AS one, Rate FROM metrics GROUP BY one',
        'SELECT t AS Time, Rate FROM metrics GROUP BY Time',
      ]) {
        const compiled = sql(query, view);
        expect(compiled, query).not.toContain(windowFree);
        expect(compiled, query).toContain('lagInFrame');
      }
    });
  });

  describe('a WHERE below a window', () => {
    const view = windowedRates();

    it('moves the conjuncts over the partition columns of every reached window into the scan', () => {
      expect(
        sql("SELECT t, Rate, count() FROM metrics WHERE Host = 'h' AND Value > 0 GROUP BY t", view),
      ).toContain("AS Prev FROM metrics WHERE Host = 'h')");
      expect(
        sql("SELECT Rate FROM metrics WHERE Value > 0 AND MetricName IN ('cpu', 'io')", view),
      ).toContain("AS Prev FROM metrics WHERE MetricName IN ('cpu', 'io') AND MetricName = 'cpu')");
    });

    it('checks a scalar that reads a window through another scalar by the window it reads', () => {
      const stepped = buildView({
        tables: {
          metrics: {
            ...windowedRates().relations.get('metrics')!,
            scalars: new Map([
              ...windowedRates().relations.get('metrics')!.scalars,
              ['Step', scalarNodeOf({ title: 'Step', expression: 'Value - Prev' })],
            ]),
          },
        },
      });
      expect(sql("SELECT sum(Step) FROM metrics WHERE MetricName = 'cpu'", stepped)).toContain(
        "AS Step FROM metrics WHERE MetricName = 'cpu')",
      );
    });

    it('refuses a partition member that calls an impure function', () => {
      const random = buildView({
        tables: {
          m: tableBinding({
            internalScalars: {
              Prev: 'lagInFrame(Value) OVER (PARTITION BY rand() % 4 ORDER BY t)',
            },
            derivedScalars: { S: "sumIf(Value - Prev, MetricName = 'x')" },
          }),
        },
      });
      expect(sql('SELECT t, S, count() FROM m WHERE rand() % 4 = 0 GROUP BY t', random)).toContain(
        'AS Prev FROM m) SELECT',
      );
    });

    it('moves a WHERE conjunct over an output alias below the window', () => {
      expect(
        sql("SELECT t, Host AS H, Rate, count() FROM metrics WHERE H = 'h' GROUP BY t, H", view),
      ).toContain("AS Prev FROM metrics WHERE Host = 'h')");
    });

    it('keeps a conjunct that varies within a partition above the window', () => {
      // `Name` reads a key of the map that `Host` reads another key of, and
      // `rand()` returns a different value per row.
      expect(
        sql(
          "SELECT t, Rate, count() FROM metrics WHERE Name = 'x' AND rand() < 0.5 AND Host = 'h' GROUP BY t",
          view,
        ),
      ).toContain("AS Prev FROM metrics WHERE Host = 'h')");
    });

    it('leaves a WHERE to ClickHouse when the scan reaches no window', () => {
      expect(sql("SELECT count() FROM metrics WHERE Host = 'h'", view)).toContain(
        "AS Host FROM metrics) SELECT * FROM (SELECT count() FROM metrics WHERE Host = 'h')",
      );
      expect(sql("SELECT Host, Rate FROM metrics WHERE Host = 'h' GROUP BY Host", view)).toContain(
        "FROM metrics WHERE MetricName = 'cpu')",
      );
    });

    it('keeps a conjunct that names an output alias out of the scan', () => {
      expect(
        sql("SELECT t AS Host, Rate FROM metrics WHERE Host = 'h' GROUP BY Host", view),
      ).toContain("AS Prev FROM metrics WHERE MetricName = 'cpu')");
    });

    it('moves an IN subquery over partition columns into the scan and out of the select', () => {
      expect(
        sql(
          "SELECT t, Rate FROM metrics WHERE (Host, MetricName) IN (SELECT h, n FROM hosts) AND Value > 0 AND MetricName = 'cpu' GROUP BY t",
          view,
        ),
      ).toMatchInlineSnapshot(
        `"WITH sumIf(Value - Prev, MetricName = 'cpu') AS Rate, metrics AS (SELECT *, ResourceAttributes['host'] AS Host, cityHash64(Host, MetricName, StartTimeUnix) AS _series_epoch, lagInFrame(Value) OVER (PARTITION BY _series_epoch ORDER BY t) AS Prev FROM metrics WHERE (Host, MetricName) IN (SELECT h, n FROM hosts) AND MetricName = 'cpu' AND MetricName = 'cpu') SELECT * FROM (SELECT t, Rate FROM metrics WHERE Value > 0 AND MetricName = 'cpu' GROUP BY t)"`,
      );
      // `Name` is not constant over a partition, so its subquery stays in the select.
      expect(
        sql('SELECT t, Rate FROM metrics WHERE Name IN (SELECT n FROM names) GROUP BY t', view),
      ).toMatchInlineSnapshot(
        `"WITH sumIf(Value - Prev, MetricName = 'cpu') AS Rate, metrics AS (SELECT *, ResourceAttributes['host'] AS Host, ResourceAttributes['name'] AS Name, cityHash64(Host, MetricName, StartTimeUnix) AS _series_epoch, lagInFrame(Value) OVER (PARTITION BY _series_epoch ORDER BY t) AS Prev FROM metrics WHERE MetricName = 'cpu') SELECT * FROM (SELECT t, Rate FROM metrics WHERE Name IN (SELECT n FROM names) GROUP BY t)"`,
      );
    });

    it('keeps an IN in the select of a nested level when the CTE it reads names the table', () => {
      // ClickHouse resolves `metrics` in `picks` where `picks` is read. Inside
      // the level's own `metrics` CTE, that name would not read the level's table.
      const level = parsed(
        "SELECT t, Rate, count() FROM metrics WHERE Host IN (SELECT h FROM picks) AND MetricName = 'cpu' GROUP BY t",
      ) as QuerySelectNode;
      const wrapper = q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('picks'),
              parsed('SELECT Host AS h FROM metrics'),
            ),
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('lvl'),
              q.uncached.select({ ...level.body, context: { timezone: 'UTC' } }),
            ),
          ],
        },
        items: [q.uncached.selectStar()],
        from: q.uncached.ident('lvl'),
        context: { timezone: 'UTC' },
      });
      const compiled = sql(wrapper, view);
      const nested = compiled.slice(compiled.indexOf('lvl AS ('));
      expect(nested).toContain(
        "AS Prev FROM metrics WHERE MetricName = 'cpu') SELECT * FROM (SELECT t, Rate, count() FROM metrics WHERE Host IN (SELECT h FROM picks) AND MetricName = 'cpu' GROUP BY t)",
      );
    });

    it('keeps an IN whose subquery qualifies a column with the table in the select', () => {
      expect(
        sql(
          'SELECT t, Rate FROM metrics WHERE Host IN (SELECT h FROM hosts WHERE hosts.env = metrics.Env) GROUP BY t',
          view,
        ),
      ).toContain(
        'SELECT * FROM (SELECT t, Rate FROM metrics WHERE Host IN (SELECT h FROM hosts WHERE hosts.env = metrics.Env) GROUP BY t)',
      );
    });

    it('compiles a CTE whose IN subquery reads an earlier CTE, and moves the IN into its scan', () => {
      // A nested level can define `metrics` only when its physical table has another name.
      const otel = buildView({
        tables: {
          metrics: { ...windowedRates().relations.get('metrics')!, table: 'otel_metrics' },
        },
      });
      const query =
        "WITH picks AS MATERIALIZED (SELECT Host AS h FROM metrics WHERE MetricName = 'cores' GROUP BY h), " +
        'usage AS (SELECT t, Host AS h, Rate FROM metrics WHERE Host IN (SELECT h FROM picks) GROUP BY t, h) ' +
        'SELECT h, sum(Rate) FROM usage GROUP BY h';
      expect(sql(query, otel)).toMatchInlineSnapshot(
        `"WITH picks AS MATERIALIZED (WITH metrics AS (SELECT *, ResourceAttributes['host'] AS Host FROM otel_metrics) SELECT * FROM (SELECT Host AS h FROM metrics WHERE MetricName = 'cores' GROUP BY h)), usage AS (WITH sumIf(Value - Prev, MetricName = 'cpu') AS Rate, metrics AS (SELECT *, ResourceAttributes['host'] AS Host, cityHash64(Host, MetricName, StartTimeUnix) AS _series_epoch, lagInFrame(Value) OVER (PARTITION BY _series_epoch ORDER BY t) AS Prev FROM otel_metrics WHERE Host IN (SELECT h FROM picks) AND MetricName = 'cpu') SELECT * FROM (SELECT t, Host AS h, Rate FROM metrics GROUP BY t, h)) SELECT h, sum(Rate) FROM usage GROUP BY h"`,
      );
    });
  });

  describe('a grouping select over scalars that combine measures', () => {
    const view = windowedRates();

    it('narrows by the scopes of the measures an authored scalar combines', () => {
      expect(sql('SELECT t, Share FROM metrics GROUP BY t', view)).toContain(
        "AS Prev FROM metrics WHERE MetricName = 'cpu' OR MetricName = 'cores')",
      );
    });

    it('stands down when the authored scalar calls an aggregate of its own', () => {
      expect(sql('SELECT t, RowShare FROM metrics GROUP BY t', view)).toContain(
        'AS Prev FROM metrics) SELECT',
      );
    });
  });

  describe('parameters', () => {
    it('binds only the route params the rendered statement references', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ scalars: { IsThis: 'ServiceName = {ServiceName:String}' } }),
        },
        bindings: { ServiceName: paramBinding('web'), TraceId: paramBinding('abc') },
      });
      expect(
        compileView(q.uncached.syntax.statement('SELECT IsThis FROM spans'), view).parameters,
      ).toEqual({
        ServiceName: 'web',
      });
      expect(
        compileView(q.uncached.syntax.statement('SELECT count() FROM spans'), view).parameters,
      ).toBeUndefined();
    });
  });

  describe('combined views', () => {
    it('promotes only the sole FROM table when a sibling defines a matching column', () => {
      const view = buildView({
        tables: {
          sums: tableBinding({ scalars: { Sum: 'sum(Value)' } }),
          histograms: tableBinding({ scalars: { Count: 'sum(Count)' } }),
        },
      });
      expect(sql('SELECT Sum FROM histograms', view)).toBe('SELECT Sum FROM histograms');
      expect(sql('SELECT Sum FROM sums', view)).toBe(
        'WITH sum(Value) AS Sum SELECT * FROM (SELECT Sum FROM sums)',
      );
    });

    it('promotes every author-written aggregate for a JOIN, and rejects conflicting definitions', () => {
      const identical = buildView({
        tables: {
          a: tableBinding({ scalars: { Total: 'count()' } }),
          b: tableBinding({ scalars: { Total: 'count()' } }),
        },
      });
      expect(sql('SELECT Total FROM a JOIN b ON a.id = b.id', identical)).toMatchInlineSnapshot(
        `"WITH count() AS Total SELECT * FROM (SELECT Total FROM a INNER JOIN b ON a.id = b.id)"`,
      );
      const conflicting = buildView({
        tables: {
          a: tableBinding({ scalars: { Total: 'count()' } }),
          b: tableBinding({ scalars: { Total: 'sum(n)' } }),
        },
      });
      expect(() => sql('SELECT Total FROM a JOIN b ON a.id = b.id', conflicting)).toThrow(
        ConflictingCommonExpressionError,
      );
    });

    it('withholds an engine-derived aggregate from a JOIN, whose bare columns would bind leftmost', () => {
      const view = buildView({
        tables: {
          a: tableBinding({ derivedScalars: { Rate: 'sum(Value)' } }),
          b: tableBinding(),
        },
      });
      expect(sql('SELECT Rate FROM a JOIN b ON a.id = b.id', view)).not.toContain('WITH');
    });
  });

  describe('table aliases', () => {
    it('keeps a thin CTE for a renaming alias, and reads a dotted table as a qualified path', () => {
      const view = buildView({
        tables: { logs: tableBinding({ table: 'system.metric_log' }) },
      });
      expect(sql('SELECT x FROM logs', view)).toBe(
        'WITH logs AS (SELECT x FROM system.metric_log) SELECT * FROM (SELECT x FROM logs)',
      );
    });

    it('refuses an alias whose physical table a sibling alias is named after', () => {
      const view = buildView({
        tables: {
          logs: tableBinding({ where: 'a = 1' }),
          errors: tableBinding({ table: 'logs', where: 'b = 1' }),
        },
      });
      expect(() => sql('SELECT * FROM errors JOIN logs ON errors.id = logs.id', view)).toThrow(
        AliasCapturesPhysicalTableError,
      );
    });
  });
});

describe('compileQuery — declared tables', () => {
  const logs = buildView({
    tables: {
      logs: tableBinding({
        table: 'otel_logs',
        scalars: { Pod: "ResourceAttributes['k8s.pod.name']" },
        where: "ServiceName = 'web'",
      }),
    },
  });

  it('reads the table as declared', () => {
    expect(sql('SELECT Pod FROM logs', logs)).toContain(
      "ResourceAttributes['k8s.pod.name'] AS Pod",
    );
  });
});

describe('compileQuery — tagged from', () => {
  const view = buildView({
    tables: {
      part_events: tableBinding({
        table: 'system.part_log',
        relation: {
          query: {
            from: 'system.part_log',
            left_join: {
              from: {
                unbound_query: {
                  select: ['database', 'table', 'partition_id', 'count() AS active_parts'],
                  from: 'system.parts',
                  where: 'active AND modification_time >= fromUnixTimestamp64Milli(_time_start)',
                  group_by: ['database', 'table', 'partition_id'],
                },
              },
              as: 'ap',
              using: ['database', 'table', 'partition_id'],
            },
          },
        },
        where: 'error = 0',
        scalars: { ActiveParts: 'active_parts', EventCount: 'count()' },
      }),
      busy_partitions: tableBinding({
        table: 'system.parts',
        relation: {
          unbound_query: {
            select: ['database', 'count() AS parts'],
            from: 'system.parts',
            group_by: ['database'],
          },
        },
      }),
    },
  });

  it('selects the CTE from the join relation and applies the table WHERE to the joined rows', () => {
    expect(sql('SELECT ActiveParts, EventCount FROM part_events', view)).toMatchInlineSnapshot(
      `"WITH count() AS EventCount, part_events AS (SELECT *, active_parts AS ActiveParts FROM system.part_log LEFT JOIN (WITH 7258118400000 AS _time_start SELECT * FROM (SELECT database, table, partition_id, count() AS active_parts FROM system.parts WHERE active AND modification_time >= fromUnixTimestamp64Milli(_time_start) GROUP BY database, table, partition_id)) AS ap USING (database, table, partition_id) WHERE error = 0) SELECT * FROM (SELECT ActiveParts, EventCount FROM part_events)"`,
    );
  });

  it('keeps a CTE over a derived table even when it projects nothing of its own', () => {
    expect(sql('SELECT parts FROM busy_partitions', view)).toMatchInlineSnapshot(
      `"WITH busy_partitions AS (SELECT * FROM (SELECT database, count() AS parts FROM system.parts GROUP BY database)) SELECT * FROM (SELECT parts FROM busy_partitions)"`,
    );
  });
});

describe('compileQuery — the level positions of a template', () => {
  const timed = buildView({ tables: { spans: tableBinding({ timestamp: 'Timestamp' }) } });
  const window = { timerange: { start: 0, end: 3_600_000 }, timezone: 'UTC' as const };
  const template = q.template(
    'statement',
    { bound: 'number', inner: 'context' },
    ({ bound, inner }, tq) =>
      tq.select({
        items: [tq.selectStar()],
        from: tq.select({
          items: [tq.selectStar()],
          from: tq.ident('spans'),
          where: tq.binary(tq.ident('n'), { greater_than: {} }, bound),
          context: inner,
        }),
      }),
  );
  const invocation = (bound: number) =>
    template.bind({ bound: q.uncached.number(bound), inner: window });

  it('checks the positions once for invocations whose arguments hold no level', () => {
    const accounting = enableNodeAccounting(new NodeAccounting());
    const compiles = (() => {
      try {
        return [10, 20, 30].map((bound) => ({
          sql: sql(invocation(bound), timed),
          walks:
            accounting.passCounts().traversals.find(({ pass }) => pass === 'nestedLevelCount')
              ?.traversals ?? 0,
        }));
      } finally {
        disableNodeAccounting();
      }
    })();
    const [first, second, third] = compiles;
    expect({
      sql: compiles.map((compile) => compile.sql),
      walks: [first!.walks > 0, second!.walks === first!.walks, third!.walks === first!.walks],
    }).toEqual({
      sql: [10, 20, 30].map((bound) => sql(expandInvocations(invocation(bound)), timed)),
      walks: [true, true, true],
    });
  });
});
