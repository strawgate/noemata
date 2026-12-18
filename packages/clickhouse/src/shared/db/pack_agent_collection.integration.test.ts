import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

type Scalar = string | { value: { expression: string } };
interface LogsView {
  view: {
    imports: { '@opentelemetry/views/logs': { with: Record<string, Scalar> } };
    tables: Record<
      string,
      { table: { from: string; where: string; with: Record<string, Scalar> } }
    >;
  };
}

const views = {
  claude_code: new URL(
    '../../../../../packages/integrations/claude_code/frames/views/logs.frame.json',
    import.meta.url,
  ),
  codex: new URL(
    '../../../../../packages/integrations/codex/frames/views/logs.frame.json',
    import.meta.url,
  ),
};

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

interface LogRow {
  event: string;
  scope: string;
  attributes: Record<string, string>;
}

function sqlString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

/** Selects scalars of a pack's log table from fixture rows, with the shipped definitions. */
async function selectFrom(
  pack: keyof typeof views,
  table: string,
  select: string,
  rows: LogRow[],
): Promise<unknown[]> {
  const { view } = JSON.parse(readFileSync(views[pack], 'utf8')) as LogsView;
  const scalars = { ...view.imports['@opentelemetry/views/logs'].with };
  const wheres: string[] = [];
  for (let name = table; name !== 'logs'; name = view.tables[name]!.table.from) {
    Object.assign(scalars, view.tables[name]!.table.with);
    wheres.push(`(${view.tables[name]!.table.where})`);
  }
  const aliases = Object.entries(scalars).map(
    ([name, scalar]) =>
      `(${typeof scalar === 'string' ? scalar : scalar.value.expression}) AS ${name}`,
  );
  const lines = rows
    .map((row) =>
      JSON.stringify({
        EventName: row.event,
        ScopeName: row.scope,
        LogAttributes: row.attributes,
      }),
    )
    .join('\n');
  const response = await client.query({
    query: `WITH ${aliases.join(', ')} ${select.replace(
      'FROM rows',
      () => `FROM (SELECT toDateTime64('2026-12-16 10:00:00', 3, 'UTC') AS Timestamp, map('', '') AS ResourceAttributes, EventName, ScopeName, LogAttributes
        FROM format(JSONEachRow, 'EventName String, ScopeName String, LogAttributes Map(String, String)', ${sqlString(lines)}))
      WHERE ${wheres.join(' AND ')}`,
    )}`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json();
}

const CLAUDE_EVENTS = 'com.anthropic.claude_code.events';
const CLAUDE_TRANSCRIPT = 'com.anthropic.claude_code.transcript';
const CLAUDE_SESSION = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const claudeNative: LogRow[] = [
  { event: 'user_prompt', scope: CLAUDE_EVENTS, attributes: { 'session.id': CLAUDE_SESSION } },
  { event: 'api_request', scope: CLAUDE_EVENTS, attributes: { 'session.id': CLAUDE_SESSION } },
  // A session that only started: it has no prompt, request, or transcript.
  { event: 'plugin_loaded', scope: CLAUDE_EVENTS, attributes: { 'session.id': 'started-only' } },
];
const claudeMessage = {
  event: 'transcript.user',
  scope: CLAUDE_TRANSCRIPT,
  attributes: { 'session.id': CLAUDE_SESSION, uuid: 'u1', gitBranch: 'main' },
};

it.each([
  {
    mode: 'full collection',
    rows: [
      ...claudeNative,
      { ...claudeMessage, attributes: { ...claudeMessage.attributes, message: '{"role":"user"}' } },
      {
        event: 'transcript.ai-title',
        scope: CLAUDE_TRANSCRIPT,
        attributes: { 'session.id': CLAUDE_SESSION, aiTitle: 'Fix the build' },
      },
    ],
    expected: { Label: 'Fix the build', Branch: 'main', Messages: 1, State: 'available' },
  },
  {
    mode: 'redacted content',
    rows: [...claudeNative, claudeMessage],
    expected: { Label: 'Session 11111111', Branch: 'main', Messages: 1, State: 'redacted' },
  },
  {
    mode: 'no transcripts',
    rows: claudeNative,
    expected: { Label: 'Session 11111111', Branch: '', Messages: null, State: 'not_collected' },
  },
])('lists a Claude Code session with $mode', async ({ rows, expected }) => {
  expect(
    await selectFrom(
      'claude_code',
      'sessions',
      'SELECT SessionLabel AS Label, SessionBranch AS Branch, TranscriptMessageCount AS Messages, ConversationState AS State FROM rows GROUP BY SessionId',
      rows,
    ),
  ).toEqual([expected]);
});

const CODEX_NATIVE = 'codex_otel.log_only';
const CODEX_TRANSCRIPT = 'com.openai.codex.transcript';
const CODEX_THREAD = '019a0000-0000-7000-8000-0000000000ff';
const codexNative: LogRow[] = [
  {
    event: 'codex.sse_event',
    scope: CODEX_NATIVE,
    attributes: {
      'session.id': CODEX_THREAD,
      'event.kind': 'response.completed',
      input_token_count: '90',
      output_token_count: '10',
    },
  },
];
const codexTranscript = (message: object): LogRow[] => [
  {
    event: 'codex.transcript.response_item.message',
    scope: CODEX_TRANSCRIPT,
    attributes: { 'session.id': CODEX_THREAD, payload: JSON.stringify(message) },
  },
  {
    event: 'codex.transcript.event_msg.task_complete',
    scope: CODEX_TRANSCRIPT,
    attributes: { 'session.id': CODEX_THREAD, payload: '{"type":"task_complete"}' },
  },
  {
    event: 'codex.transcript.event_msg.token_count',
    scope: CODEX_TRANSCRIPT,
    attributes: {
      'session.id': CODEX_THREAD,
      payload: '{"info":{"total_token_usage":{"total_tokens":250}}}',
    },
  },
];

it.each([
  {
    mode: 'full collection',
    rows: [...codexNative, ...codexTranscript({ role: 'user', content: [{ text: 'hi' }] })],
    expected: { Responses: 1, Turns: 1, Messages: 1, Tokens: 250, State: 'available' },
  },
  {
    mode: 'redacted content',
    rows: [...codexNative, ...codexTranscript({ role: 'user' })],
    expected: { Responses: 1, Turns: 1, Messages: 1, Tokens: 250, State: 'redacted' },
  },
  {
    mode: 'no transcripts',
    rows: codexNative,
    expected: { Responses: 1, Turns: null, Messages: null, Tokens: 100, State: 'not_collected' },
  },
])('lists a Codex thread with $mode', async ({ rows, expected }) => {
  expect(
    await selectFrom(
      'codex',
      'threads',
      'SELECT ThreadResponseCount AS Responses, TranscriptTurnCount AS Turns, TranscriptMessageCount AS Messages, toUInt32(ThreadTokens) AS Tokens, ConversationState AS State FROM rows GROUP BY SessionId',
      rows,
    ),
  ).toEqual([expected]);
});

it.each<{ mode: string; attributes: Record<string, string>; input: string }>([
  {
    mode: 'stored tool input',
    attributes: {
      tool_input: '{"q":"a"}',
      tool_parameters: '{"mcp_server_name":"My Server","mcp_tool_name":"search"}',
    },
    input: '{"q":"a"}',
  },
  {
    mode: 'redacted tool input',
    attributes: {
      tool_input_hash: 'abc',
      'mcp_server.name': 'My Server',
      'mcp_tool.name': 'search',
    },
    input: 'removed by redact_content',
  },
])('names the MCP tool and groups repeated calls with $mode', async ({ attributes, input }) => {
  const row: LogRow = {
    event: 'tool_result',
    scope: CLAUDE_EVENTS,
    attributes: { 'session.id': CLAUDE_SESSION, tool_name: 'mcp_tool', ...attributes },
  };
  expect(
    await selectFrom(
      'claude_code',
      'tool_executions',
      "SELECT ToolName AS Tool, McpServerName AS Server, any(ToolInputLabel) AS Input, toUInt32(count()) AS Calls FROM rows AND ToolInputHash != '' GROUP BY ToolName, McpServerName, ToolInputHash",
      [row, row],
    ),
  ).toEqual([{ Tool: 'mcp__My_Server__search', Server: 'My_Server', Input: input, Calls: 2 }]);
});
