import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

type Scalar = string | { value: { expression: string } };
type SelectItem = string | { as: Record<string, string> };
type Source =
  string | { query: Level } | { '@expr/use': string } | { '@expr/from_arrow': { file: string } };
interface Level {
  from: Source;
  as?: string;
  left_join?: { from: Source; as: string; on: string };
  with?: Record<string, { cse: string }>;
  where?: string;
  select: SelectItem | SelectItem[];
  group_by?: string | string[];
}
interface LogRow {
  time: string;
  event: string;
  scope: string;
  attributes: Record<string, string>;
}

const PACKS = {
  claude_code: { templates: 'claude_code.templates.json', service: 'claude-code' },
  codex: { templates: 'codex.templates.json', service: 'codex' },
};
type Pack = keyof typeof PACKS;

function packFile(pack: Pack, path: string): unknown {
  return JSON.parse(
    readFileSync(
      new URL(`../../../../../packages/integrations/${pack}/${path}`, import.meta.url),
      'utf8',
    ),
  );
}

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

function sqlString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

function jsonRows(structure: string, rows: object[]): string {
  const lines = rows.map((row) => JSON.stringify(row)).join('\n');
  return `format(JSONEachRow, ${sqlString(structure)}, ${sqlString(lines)})`;
}

const WINDOW = { start: '2026-12-16T10:00:00Z', end: '2026-12-16T18:00:00Z' };

/** Evaluates a pack relation template or query against fixture log rows. */
async function evaluate(
  pack: Pack,
  template: string | Level,
  select: string,
  rows: LogRow[],
): Promise<unknown[]> {
  const { view } = packFile(pack, 'frames/views/logs.frame.json') as {
    view: {
      imports: { '@opentelemetry/views/logs': { with: Record<string, Scalar> } };
      tables: Record<
        string,
        { table: { from: string; where: string; with: Record<string, Scalar> } }
      >;
    };
  };
  const { templates } = packFile(pack, `frames/${PACKS[pack].templates}`) as {
    templates: {
      expressions: Record<string, { reference: { '@expr/struct/query': { query: Level } } }>;
    };
  };
  const logs = `(SELECT parseDateTime64BestEffort(time, 3, 'UTC') AS Timestamp, map('', '') AS ResourceAttributes, EventName, ScopeName, LogAttributes FROM ${jsonRows(
    'time String, EventName String, ScopeName String, LogAttributes Map(String, String)',
    rows.map((row) => ({
      time: row.time,
      EventName: row.event,
      ScopeName: row.scope,
      LogAttributes: row.attributes,
    })),
  )})`;

  const relation = (name: string) =>
    renderLevel(templates.expressions[name]!.reference['@expr/struct/query'].query);
  const source = (from: Exclude<Source, string>): string => {
    if ('query' in from) {
      return `(${renderLevel(from.query)})`;
    }
    if ('@expr/use' in from) {
      return `(${relation(from['@expr/use'].replace(/^.*#\/expr\//, ''))})`;
    }
    const prices = packFile(pack, 'llm_pricing.json') as { rows: Record<string, unknown>[] };
    const structure = Object.keys(prices.rows[0]!).map((column) => {
      const type = ['model', 'service_tier'].includes(column)
        ? 'String'
        : column.startsWith('valid_')
          ? 'Date'
          : 'Float64';
      return `${column} Nullable(${type})`;
    });
    return jsonRows(structure.join(', '), prices.rows);
  };
  const renderLevel = (level: Level): string => {
    const scalars = Object.entries(level.with ?? {}).map(
      ([name, { cse }]) => `(${cse}) AS ${name}`,
    );
    const wheres = level.where === undefined ? [] : [`(${level.where})`];
    let from: string;
    if (typeof level.from === 'string') {
      const viewScalars = { ...view.imports['@opentelemetry/views/logs'].with };
      for (let name = level.from; name !== 'logs'; name = view.tables[name]!.table.from) {
        Object.assign(viewScalars, view.tables[name]!.table.with);
        wheres.push(`(${view.tables[name]!.table.where})`);
      }
      scalars.push(
        ...Object.entries(viewScalars).map(
          ([name, scalar]) =>
            `(${typeof scalar === 'string' ? scalar : scalar.value.expression}) AS ${name}`,
        ),
      );
      from = logs;
    } else {
      from = source(level.from);
    }
    const items = [level.select]
      .flat()
      .flatMap((item) =>
        typeof item === 'string'
          ? [item]
          : Object.entries(item.as).map(([name, expression]) => `${expression} AS ${name}`),
      );
    const join = level.left_join;
    return [
      scalars.length > 0 ? `WITH ${scalars.join(', ')}` : '',
      `SELECT ${items.join(', ')} FROM ${from}${level.as === undefined ? '' : ` AS ${level.as}`}`,
      join === undefined || typeof join.from === 'string'
        ? ''
        : `LEFT JOIN ${source(join.from)} AS ${join.as} ON ${join.on}`,
      wheres.length > 0 ? `WHERE ${wheres.join(' AND ')}` : '',
      level.group_by === undefined ? '' : `GROUP BY ${[level.group_by].flat().join(', ')}`,
    ].join(' ');
  };

  const response = await client.query({
    query:
      `SELECT ${select.replace('FROM relation', () => `FROM (${typeof template === 'string' ? relation(template) : renderLevel(template)})`)}`
        .replaceAll('_time_start', `toInt64(${Date.parse(WINDOW.start)})`)
        .replaceAll('_time_end', `toInt64(${Date.parse(WINDOW.end)})`),
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    // An Arrow price row arrives nullable, so an unmatched join side reads NULL.
    clickhouse_settings: { join_use_nulls: 1 },
  });
  return response.json();
}

const CLAUDE_EVENTS = 'com.anthropic.claude_code.events';
let sequence = 0;

/** A request at Opus 5.5 list price: $4 input, $0.20 cache read, $5 and $8 cache writes, $20 output. */
function claudeRequest(
  time: string,
  prompt: string,
  source: string,
  tokens: { read?: number; write5m?: number; write1h?: number; output?: number },
  attributes: Record<string, string> = {},
): LogRow {
  const { read = 0, write5m = 0, write1h = 0, output = 0 } = tokens;
  return {
    time,
    event: 'api_request',
    scope: CLAUDE_EVENTS,
    attributes: {
      'session.id': 's1',
      'prompt.id': prompt,
      'event.sequence': String(sequence++),
      query_source: source,
      model: 'claude-opus-5-5',
      input_tokens: '0',
      cache_read_tokens: String(read),
      cache_creation_tokens: String(write5m + write1h),
      cache_creation_5m_tokens: String(write5m),
      cache_creation_1h_tokens: String(write1h),
      output_tokens: String(output),
      cost_usd: String((read * 0.2 + write5m * 5 + write1h * 8 + output * 20) / 1e6),
      duration_ms: '0',
      ...attributes,
    },
  };
}

const agent = { agent_id: 'a1' };
const claudeRows: LogRow[] = [
  claudeRequest('2026-12-16T09:30:00Z', 'p1', 'sdk', { write1h: 100_000 }),
  claudeRequest('2026-12-16T10:05:00Z', 'p2', 'sdk', {
    read: 100_000,
    write1h: 10_000,
    output: 1000,
  }),
  claudeRequest('2026-12-16T10:06:00Z', 'p2', 'agent:builtin:Explore', { write5m: 50_000 }, agent),
  claudeRequest('2026-12-16T10:20:00Z', 'p2', 'agent:builtin:Explore', { write5m: 51_000 }, agent),
  claudeRequest('2026-12-16T10:50:00Z', 'p2', 'compact', { read: 110_000, output: 1000 }),
  {
    time: '2026-12-16T12:00:00Z',
    event: 'compaction',
    scope: CLAUDE_EVENTS,
    attributes: { 'session.id': 's1', 'event.sequence': String(sequence++), trigger: 'auto' },
  },
  claudeRequest('2026-12-16T12:00:05Z', 'p3', 'repl_main_thread', { write1h: 30_000 }),
  claudeRequest('2026-12-16T12:01:00Z', 'p3', 'repl_main_thread:outputStyle:Learning', {
    read: 30_000,
    write1h: 1000,
  }),
  claudeRequest('2026-12-16T14:00:00Z', 'p4', 'sdk', { write1h: 32_000 }),
  claudeRequest(
    '2026-12-16T14:01:00Z',
    'p4',
    'sdk',
    { write1h: 33_000 },
    { cache_outcome: 'miss', cache_miss_cause: 'tools_changed' },
  ),
];

it('reports Claude Code cache misses with their cause and extra cost', async () => {
  expect(
    await evaluate(
      'claude_code',
      'cache_misses',
      'PromptId, RequestClass, CacheMissCause, toUInt32(RebuiltTokens) AS Tokens, round(RebuildCost, 4) AS Cost FROM relation ORDER BY Timestamp',
      claudeRows,
    ),
  ).toEqual([
    {
      PromptId: 'p2',
      RequestClass: 'agent',
      CacheMissCause: 'ttl_expired_5m',
      Tokens: 50_000,
      Cost: 0.24,
    },
    {
      PromptId: 'p4',
      RequestClass: 'main',
      CacheMissCause: 'ttl_expired_1h',
      Tokens: 31_000,
      Cost: 0.2418,
    },
    {
      PromptId: 'p4',
      RequestClass: 'main',
      CacheMissCause: 'tools_changed',
      Tokens: 32_000,
      Cost: 0.2496,
    },
  ]);
});

it('groups Claude Code requests into turns whose cost parts add up', async () => {
  expect(
    await evaluate(
      'claude_code',
      'turns',
      'PromptId, TurnRequestCount AS Requests, SubagentCount AS Subagents, round(TurnCost, 4) AS Cost, round(InputCost + CacheWriteCost + CacheReadCost + OutputCost + UnsplitCost, 4) AS Parts, round(SubagentCost, 4) AS Agents, IdleBeforeSeconds AS Idle FROM relation ORDER BY TurnStart',
      claudeRows,
    ),
  ).toEqual([
    {
      PromptId: 'p2',
      Requests: 4,
      Subagents: 1,
      Cost: 0.667,
      Parts: 0.667,
      Agents: 0.505,
      Idle: 2100,
    },
    { PromptId: 'p3', Requests: 2, Subagents: 0, Cost: 0.254, Parts: 0.254, Agents: 0, Idle: 6905 },
    { PromptId: 'p4', Requests: 2, Subagents: 0, Cost: 0.52, Parts: 0.52, Agents: 0, Idle: 7140 },
  ]);
});

it('weighs a Claude Code compaction against keeping the context', async () => {
  expect(
    await evaluate(
      'claude_code',
      'compaction_costs',
      'toUInt32(ContextBeforeTokens) AS Before, toUInt32(ContextAfterTokens) AS After, LaterRequestCount AS Later, CacheHadExpired AS Expired, round(SummaryCost, 4) AS Summary, round(RebuildCost, 4) AS Rebuild, round(AvoidedRebuildCost, 4) AS Avoided, round(SavingPerRequest, 4) AS Saving, BreakEvenRequestCount AS BreakEven, round(NetSaving, 4) AS Net FROM relation',
      claudeRows,
    ),
  ).toEqual([
    {
      Before: 110_000,
      After: 30_000,
      Later: 4,
      Expired: 1,
      Summary: 0.042,
      Rebuild: 0.234,
      Avoided: 0.858,
      Saving: 0.016,
      BreakEven: 0,
      Net: 0.646,
    },
  ]);
});

const CODEX_TRANSCRIPT = 'com.openai.codex.transcript';

function codexRecord(time: string, thread: string, kind: string, payload: object): LogRow {
  return {
    time,
    event: `codex.transcript.${kind}`,
    scope: CODEX_TRANSCRIPT,
    attributes: {
      'session.id': thread,
      ordinal: String(sequence++),
      payload: JSON.stringify(payload),
    },
  };
}

function codexResponse(
  time: string,
  thread: string,
  turn: string,
  usage: { input: number; cached: number; output: number },
  extra: { root?: string; model?: string } = { model: 'gpt-6.3-astra' },
): LogRow {
  return codexRecord(time, thread, 'token_usage_record', {
    response_id: `r${sequence}`,
    turn_id: turn,
    root_turn_id: extra.root ?? turn,
    ...(extra.model === undefined ? {} : { model: extra.model }),
    usage: {
      input_tokens: usage.input,
      cached_input_tokens: usage.cached,
      cache_write_input_tokens: 0,
      output_tokens: usage.output,
      reasoning_output_tokens: 0,
    },
  });
}

// GPT-6.3 Astra list price: $8 input, $0.40 cached input, $40 output.
const codexRows: LogRow[] = [
  // The record of the first response names no model, so the turn context supplies it.
  codexRecord('2026-12-16T10:00:00Z', 't1', 'turn_context', {
    turn_id: 'u1',
    root_turn_id: 'u1',
    model: 'gpt-6.3-astra',
    effort: 'high',
  }),
  codexResponse(
    '2026-12-16T10:00:10Z',
    't1',
    'u1',
    { input: 100_000, cached: 0, output: 1000 },
    {},
  ),
  codexResponse(
    '2026-12-16T10:00:20Z',
    't2',
    'child',
    { input: 10_000, cached: 0, output: 0 },
    { root: 'u1', model: 'gpt-6.3-astra' },
  ),
  // The child thread inherits a compaction record of its parent and no response before it.
  codexRecord('2026-12-16T10:00:05Z', 't2', 'compacted', {}),
  codexResponse('2026-12-16T12:00:10Z', 't1', 'u2', { input: 101_000, cached: 0, output: 0 }),
  codexResponse('2026-12-16T12:00:20Z', 't1', 'u2', {
    input: 102_000,
    cached: 101_000,
    output: 2000,
  }),
  codexRecord('2026-12-16T12:00:21Z', 't1', 'compacted', {}),
  codexResponse('2026-12-16T12:00:30Z', 't1', 'u2', { input: 22_000, cached: 12_000, output: 0 }),
  codexResponse(
    '2026-12-16T12:00:40Z',
    't1',
    'u3',
    { input: 22_000, cached: 22_000, output: 0 },
    { model: 'no-price' },
  ),
];

it('reports Codex cache misses after idle time', async () => {
  expect(
    await evaluate(
      'codex',
      'cache_misses',
      'RootTurnId, CacheMissCause, toUInt32(RebuiltTokens) AS Tokens, round(RebuildCost, 4) AS Cost FROM relation',
      codexRows,
    ),
  ).toEqual([{ RootTurnId: 'u2', CacheMissCause: 'idle_over_1h', Tokens: 100_000, Cost: 0.76 }]);
});

it('adds child threads to the Codex turn that started them', async () => {
  expect(
    await evaluate(
      'codex',
      'turns',
      'RootTurnId, SessionId, TurnEffort, TurnRequestCount AS Requests, SubagentCount AS Subagents, round(TurnCost, 4) AS Cost, round(SubagentCost, 4) AS Agents, UnpricedRequestCount AS Unpriced FROM relation ORDER BY TurnStart',
      codexRows,
    ),
  ).toEqual([
    {
      RootTurnId: 'u1',
      SessionId: 't1',
      TurnEffort: 'high',
      Requests: 2,
      Subagents: 1,
      Cost: 0.92,
      Agents: 0.08,
      Unpriced: 0,
    },
    {
      RootTurnId: 'u2',
      SessionId: 't1',
      TurnEffort: '',
      Requests: 3,
      Subagents: 0,
      Cost: 1.0212,
      Agents: 0,
      Unpriced: 0,
    },
    {
      RootTurnId: 'u3',
      SessionId: 't1',
      TurnEffort: '',
      Requests: 1,
      Subagents: 0,
      Cost: null,
      Agents: 0,
      Unpriced: 1,
    },
  ]);
});

it('weighs a Codex compaction and skips records inherited by a child thread', async () => {
  expect(
    await evaluate(
      'codex',
      'compaction_costs',
      'SessionId, toUInt32(ContextBeforeTokens) AS Before, toUInt32(ContextAfterTokens) AS After, LaterRequestCount AS Later, round(SummaryCost, 4) AS Summary, round(RebuildCost, 4) AS Rebuild, round(SavingPerRequest, 4) AS Saving, BreakEvenRequestCount AS BreakEven FROM relation',
      codexRows,
    ),
  ).toEqual([
    {
      SessionId: 't1',
      Before: 102_000,
      After: 22_000,
      Later: 2,
      Summary: 0.1284,
      Rebuild: 0.076,
      Saving: 0.032,
      BreakEven: 7,
    },
  ]);
});

it('names the reasons for the cost of a Claude Code turn', async () => {
  expect(
    await evaluate(
      'claude_code',
      'explained_turns',
      'PromptId, TurnReasons FROM relation ORDER BY TurnStart',
      [
        ...claudeRows,
        claudeRequest('2026-12-16T14:30:00Z', 'p5', 'sdk', { read: 250_000, output: 10_000 }),
      ],
    ),
  ).toEqual([
    { PromptId: 'p2', TurnReasons: '1 subagent' },
    { PromptId: 'p3', TurnReasons: 'cache rebuilt after 2h idle' },
    { PromptId: 'p4', TurnReasons: 'cache rebuilt after 2h idle' },
    { PromptId: 'p5', TurnReasons: 'large output · 250K context' },
  ]);
});

it.each(['claude_code', 'codex'] as const)(
  'splits a %s cost change into factors that add up',
  async (pack) => {
    const { templates } = packFile(pack, 'frames/tabs/overview.templates.json') as {
      templates: {
        blocks: {
          cost_change: {
            reference: {
              '@block/grid': {
                items: [
                  { '@block/table': { from: { '@expr/query': { from: { query: Level } } } } },
                ];
              };
            };
          };
        };
      };
    };
    const [table] = templates.blocks.cost_change.reference['@block/grid'].items;
    const level = table['@block/table'].from['@expr/query'].from.query;
    const scalars = Object.entries(level.with!).map(([name, { cse }]) => `(${cse}) AS ${name}`);
    const columns = [level.select]
      .flat()
      .flatMap((item) => (typeof item === 'string' ? [] : Object.entries(item.as)))
      .map(([name, expression]) => `${expression} AS ${name}`);
    const period = (cost: number, turns: number, requests: number) =>
      `(SELECT ${cost} AS PeriodCost, ${turns} AS PeriodTurns, ${requests} AS PeriodRequests)`;
    const effects = async (now: string, before: string) => {
      const response = await client.query({
        query: `SELECT Factor.1 AS FactorOrder, round(CostEffect, 2) AS Effect FROM (WITH ${scalars.join(', ')} SELECT ${columns.join(', ')} FROM ${now} AS now CROSS JOIN ${before} AS before WHERE ${level.where}) ORDER BY FactorOrder`,
        format: 'JSONEachRow',
        abort_signal: lifetime.signal,
      });
      return (await response.json<{ Effect: number }>()).map(({ Effect }) => Effect);
    };

    // Twice the turns at the same requests per turn and cost per request.
    expect(await effects(period(20, 4, 40), period(10, 2, 20))).toEqual([10, 0, 0, 10]);
    const [turns, requests, cost, total] = await effects(period(30, 4, 60), period(10, 2, 20));
    expect(turns! + requests! + cost!).toBeCloseTo(20, 1);
    expect(total).toBe(20);
    expect(await effects(period(20, 4, 40), period(0, 0, 0))).toEqual([]);
  },
);

it('reduces a Codex Git remote to its repository without exposing credentials', async () => {
  const expected = {
    'git@github.com:acme/shop.git': 'acme/shop',
    'ssh://git@git.example:7999/acme/shop.git': 'acme/shop',
    'https://github.com/acme/shop': 'acme/shop',
    'https://github.com/acme/shop/': 'acme/shop',
    'https://gitlab.example/group/team/shop.git': 'team/shop',
    'https://user:TOKEN@github.com/acme/shop.git': 'acme/shop',
    'https://user:TOKEN@git.example/shop.git': 'shop',
    'https://TOKEN@git.example/shop': 'shop',
    'user:TOKEN@git.example/shop.git': 'git.example/shop',
    'https://git.example/acme/shop.git?token=TOKEN': 'acme/shop',
    'https://user:TOKEN@git.example': '',
    'https://user:TOKEN@git.example/': '',
    'file:///home/dev/shop': '',
    '/home/dev/shop': '',
    TOKEN: '',
    '': '',
  };
  const remotes = Object.keys(expected);
  const rows = (await evaluate(
    'codex',
    'thread_repositories',
    'SessionId, RepositoryName FROM relation ORDER BY toUInt32(SessionId)',
    remotes.map((repository_url, index) => ({
      time: '2026-12-16T10:00:00Z',
      event: 'codex.transcript.session_meta',
      scope: 'com.openai.codex.transcript',
      attributes: {
        'session.id': String(index),
        payload: JSON.stringify({ git: { repository_url } }),
      },
    })),
  )) as { SessionId: string; RepositoryName: string }[];
  expect(
    Object.fromEntries(
      rows.map(({ SessionId, RepositoryName }) => [remotes[Number(SessionId)], RepositoryName]),
    ),
  ).toEqual(expected);
});

it("preserves a subagent's five-minute cache lifetime after a cache read", async () => {
  const request = (time: string, tokens: { read?: number; write5m?: number }) =>
    claudeRequest(time, 'p1', 'agent:builtin:Explore', tokens, agent);
  const rows = [
    request('2026-12-16T11:00:00Z', { write5m: 100_000 }),
    request('2026-12-16T11:01:00Z', { read: 100_000 }),
  ];
  expect(
    await evaluate('claude_code', 'cache_misses', 'CacheMissCause FROM relation', [
      ...rows,
      request('2026-12-16T11:11:00Z', { write5m: 100_000 }),
    ]),
  ).toEqual([{ CacheMissCause: 'ttl_expired_5m' }]);
  expect(
    await evaluate(
      'claude_code',
      'compaction_costs',
      'CacheHadExpired AS Expired, round(AvoidedRebuildCost, 4) AS Avoided, round(NetSaving, 4) AS Net FROM relation',
      [
        ...rows,
        {
          time: '2026-12-16T11:10:00Z',
          event: 'compaction',
          scope: CLAUDE_EVENTS,
          attributes: {
            'session.id': 's1',
            'event.sequence': String(sequence++),
            trigger: 'auto',
            ...agent,
          },
        },
        request('2026-12-16T11:11:00Z', { write5m: 20_000 }),
      ],
    ),
  ).toEqual([{ Expired: 1, Avoided: 0.48, Net: 0.4 }]);
});

it('prices each Codex response at its own service tier', async () => {
  const native = (time: string, input: number, tier: string, model = 'gpt-6.3-astra'): LogRow => ({
    time,
    event: 'codex.sse_event',
    scope: 'codex_otel.log_only',
    attributes: {
      'session.id': 't1',
      'event.kind': 'response.completed',
      model,
      input_token_count: String(input),
      output_token_count: '0',
      ...(tier === '' ? {} : { service_tier: tier }),
    },
  });
  const response = (time: string, turn: string, input: number) =>
    codexResponse(time, 't1', turn, { input, cached: 0, output: 0 });
  expect(
    await evaluate(
      'codex',
      'turns',
      'RootTurnId, round(TurnCost, 4) AS Cost FROM relation ORDER BY TurnStart',
      [
        native('2026-12-16T11:00:00Z', 5_000, 'priority', 'gpt-6-luna'),
        native('2026-12-16T11:01:00Z', 100_000, ''),
        response('2026-12-16T11:01:00Z', 'standard', 100_000),
        native('2026-12-16T11:02:00Z', 100_001, 'priority'),
        response('2026-12-16T11:02:00Z', 'fast', 100_001),
        // No native event arrived within one second, so the latest earlier native event
        // supplies the tier.
        response('2026-12-16T11:03:00Z', 'unmatched', 100_002),
        // These native events match earlier responses' token counts but report different tiers.
        native('2026-12-16T11:04:00.010Z', 100_000, 'priority'),
        response('2026-12-16T11:04:00Z', 'repeated-fast', 100_000),
        native('2026-12-16T11:05:00Z', 100_001, ''),
        response('2026-12-16T11:05:00.010Z', 'repeated-standard', 100_001),
        // The native event with matching token counts is outside the one-second window.
        native('2026-12-16T11:06:00Z', 5_000, 'priority'),
        response('2026-12-16T11:07:00Z', 'repeated-unmatched', 100_001),
      ],
    ),
  ).toEqual([
    { RootTurnId: 'standard', Cost: 0.8 },
    { RootTurnId: 'fast', Cost: 1.6 },
    { RootTurnId: 'unmatched', Cost: 1.6 },
    { RootTurnId: 'repeated-fast', Cost: 1.6 },
    { RootTurnId: 'repeated-standard', Cost: 0.8 },
    { RootTurnId: 'repeated-unmatched', Cost: 1.6 },
  ]);
});

it('measures the starting context and the cache miss cost that Claude Code rules alert on', async () => {
  const user = { 'user.id': 'i1', 'user.email': 'dev@example.com' };
  const session = (id: string, start: number) => [
    claudeRequest(
      '2026-12-16T11:00:00Z',
      `${id}-1`,
      'sdk',
      { write1h: start },
      { ...user, 'session.id': id },
    ),
    claudeRequest(
      '2026-12-16T11:01:00Z',
      `${id}-2`,
      'sdk',
      { read: start },
      { ...user, 'session.id': id },
    ),
  ];
  const { workflows } = packFile('claude_code', 'frames/detectors.workflows.json') as {
    workflows: { context_overhead: { execute: { threshold: { from: { '@expr/query': Level } } } } };
  };
  // Three sessions, six main requests, and cache reads at $0.20 per million tokens.
  expect(
    await evaluate(
      'claude_code',
      workflows.context_overhead.execute.threshold.from['@expr/query'],
      'InstallationId, OverheadEmail, StartTokens, round(OverheadUsd, 4) AS Usd FROM relation',
      [...session('a', 60_000), ...session('b', 70_000), ...session('c', 300_000)],
    ),
  ).toEqual([
    { InstallationId: 'i1', OverheadEmail: 'dev@example.com', StartTokens: 70_000, Usd: 0.084 },
  ]);

  const { templates } = packFile('claude_code', 'frames/workflows.templates.json') as {
    templates: {
      workflows: {
        cache_miss_cost: {
          partial: { template: { execute: { threshold: { from: { '@expr/query': Level } } } } };
        };
      };
    };
  };
  expect(
    await evaluate(
      'claude_code',
      templates.workflows.cache_miss_cost.partial.template.execute.threshold.from['@expr/query'],
      'UserEmail, toUInt32(MissCount) AS Misses, round(MissUsd, 4) AS Usd FROM relation',
      claudeRows.map((row) => ({ ...row, attributes: { ...row.attributes, ...user } })),
    ),
  ).toEqual([{ UserEmail: 'dev@example.com', Misses: 3, Usd: 0.7314 }]);
});
