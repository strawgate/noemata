import { expect, it } from 'vitest';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { testWorkflowView } from '@noemata/frames/shared/testing/workflow_view.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { Table } from '@noemata/table/table.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type { EffectEmitRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { createWorkflowTestStore } from '@noemata/workflows/server/store/workflow_test_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { executeWorkflowTestRun } from '@noemata/workflows/server/testing/execute_workflow_test_run.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import {
  fixedWorkflowRuntimeHost,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';

/** Records an MCP server as gone after it has no connection for seven days. */
const execute: WorkflowDefinition['execute'] = {
  steps: [
    {
      '@expr/query': {
        sql: "SELECT InstallationId, McpServerName AS Server, toJSONString(groupUniqArray(10)(SessionId)) AS SessionIds, toFloat64(toUnixTimestamp64Milli(max(Timestamp))) AS LastSeenAt FROM mcp_connections WHERE InstallationId != '' AND McpServerName != '' AND SessionId != '' AND McpConnectionStatus = 'connected' GROUP BY InstallationId, Server",
      },
    },
    {
      '@expr/query': {
        as: 'c',
        full_join: {
          from: {
            '@expr/workflow_state': {
              key: 'mcp_presence',
              defaults: {
                '@expr/query': {
                  sql: "SELECT InstallationId, McpServerName AS Server, toJSONString(groupUniqArray(10)(SessionId)) AS SessionIds, toFloat64(toUnixTimestamp64Milli(max(Timestamp))) AS LastSeenAt, toUInt8(0) AS Gone FROM mcp_connections WHERE InstallationId != '' AND McpServerName != '' AND SessionId != '' AND McpConnectionStatus = 'connected' GROUP BY InstallationId, Server",
                  timerange: { transform: { window: { value: 30, unit: 'days' } } },
                },
              },
            },
          },
          as: 'p',
          on: 'c.InstallationId = p.InstallationId AND c.Server = p.Server',
        },
        select: {
          as: {
            InstallationId: 'coalesce(c.InstallationId, p.InstallationId)',
            Server: 'coalesce(c.Server, p.Server)',
            SessionIds:
              "toJSONString(arraySlice(arrayDistinct(arrayConcat(JSONExtract(coalesce(p.SessionIds, '[]'), 'Array(String)'), JSONExtract(coalesce(c.SessionIds, '[]'), 'Array(String)'))), 1, 10))",
            LastSeenAt: 'greatest(c.LastSeenAt, p.LastSeenAt)',
            WasGone: 'coalesce(p.Gone, 0)',
          },
        },
        settings: { clickhouse: { join_use_nulls: 1 } },
      },
    },
    {
      '@expr/query': {
        select: [
          '*',
          {
            as: {
              Gone: "toUInt8(length(JSONExtract(coalesce(SessionIds, '[]'), 'Array(String)')) >= 10 AND _time_end - LastSeenAt >= 604800000)",
            },
          },
        ],
        where: 'LastSeenAt > _time_end - 2592000000',
      },
    },
    { '@expr/set_workflow_state': 'mcp_presence' },
    { '@expr/filter': { where: 'Gone == 1 && WasGone == 0' } },
    {
      '@expr/emit': {
        log: {
          event_name: 'noemata.extract',
          severity: 'info',
          body: {
            handlebars:
              'MCP server {{Server}} has had no connection for seven days after at least ten sessions on installation {{InstallationId}}.',
          },
          attributes: {
            'mcp_server.event': { literal: 'disappeared' },
            'mcp_server.property': { literal: 'InstallationId/Server' },
            'mcp_server.instance': { sql: "concat(InstallationId, '/', Server)" },
            'mcp_server.installation_id': { sql: 'InstallationId' },
            'mcp_server.name': { sql: 'Server' },
            'mcp_server.last_seen': {
              sql: "concat(substring(formatDateTime(fromUnixTimestamp64Milli(toInt64(LastSeenAt), 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z')",
            },
            'subject.type': { literal: 'mcp_server' },
            'subject.user.id': { sql: 'InstallationId' },
          },
        },
      },
    },
  ],
};

const DAY = 86_400_000;
const origin = Date.parse('2026-01-01T00:00:00Z');
const ref = '@frames/mcp.workflows.json#mcp_server_gone';

it('retains ten-session eligibility through absence, return, and thirty-day forgetting', async ({
  onTestFinished,
}) => {
  const lifetime = new AbortController();
  const client = createTestClient();
  const table = `mcp_disappearance_${crypto.randomUUID().replaceAll('-', '')}`;
  const engine = createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    querySettings: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: 'default',
    dispatch: createTestDispatch(client),
    connection: createTestConnection(),
    logger: SILENT_LOGGER,
    deployment: 'noemata',
    ledger: NO_RESOURCE_LEDGER,
  });
  const emitted: EffectEmitRecord[] = [];
  const store = await createWorkflowTestStore(lifetime.signal);
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host: fixedWorkflowRuntimeHost(engine),
    services: {
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,

      log: () => {},
      emit: {
        send: (batch) => {
          const result = materializeEmitBatch(batch);
          expect(result.failures).toEqual([]);
          emitted.push(...result.records);
        },
        available: true,
      },
    },
  });
  onTestFinished(async () => {
    lifetime.abort();
    await pool.dispose();
    await client.command({ query: `DROP TABLE ${table}` });
    await client.close();
  });
  await client.command({
    query: `CREATE TABLE ${table} (Timestamp DateTime64(3, 'UTC'), InstallationId String, McpServerName String, SessionId String, McpConnectionStatus String) ENGINE = Memory`,
  });
  const connect = async (
    day: number,
    installation: string,
    count: number,
    offset = 0,
    distinct = count,
  ) => {
    await client.command({
      query: `INSERT INTO ${table} SELECT fromUnixTimestamp64Milli({at:Int64}, 'UTC'), {installation:String}, 'server', toString(number % {distinct:UInt32} + {offset:UInt32}), 'connected' FROM numbers({count:UInt32})`,
      query_params: { at: origin + day * DAY, installation, count, offset, distinct },
      abort_signal: lifetime.signal,
    });
  };
  // Each occurrence resolves the workflow and its host again, so the nodes
  // of an earlier occurrence carry nothing to a later one: the journal does.
  const occurrenceInstance = async () =>
    workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'MCP disappearance',
          schedule: { every: '1h' },
          execute,
        },
        { ref, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      await testWorkflowView(
        '@mcp',
        {
          '@frames/@mcp.frame.json': {
            view: {
              tables: { mcp_connections: { table: { from: table, timestamp: 'Timestamp' } } },
            },
          },
        },
        CLICKHOUSE_TEST_VIEW_DIALECT,
      ),
    );
  const run = async (day: number, runJournal = store) => {
    const to = new Date(origin + day * DAY).toISOString();
    const status = await executeWorkflowTestRun({
      store: runJournal,
      pool,
      runId: crypto.randomUUID(),
      workflowRef: ref,
      instance: await occurrenceInstance(),
      trigger: { schedule: { occurrence: to, phaseMs: 0 } },
      window: { from: new Date(origin + (day - 1) * DAY).toISOString(), to, interval_ms: DAY },
      signal: lifetime.signal,
    });
    expect(status).toEqual({ completed: {} });
    return emitted
      .filter((record) => record.signal === 'log')
      .map((record) => ({
        kind: record.attributes['mcp_server.event'],
        installation: record.attributes['mcp_server.installation_id'],
        server: record.attributes['mcp_server.name'],
        time: new Date(record.timestamp).toISOString(),
      }));
  };
  // These occurrences are dependent: every run must read its predecessor's carried state.
  expect(await run(-31, await createWorkflowTestStore(lifetime.signal))).toEqual([]);
  await connect(-9, 'seeded', 10);
  await connect(0, 'eligible', 5);
  await connect(0, 'ineligible', 9);
  await connect(0, 'capped', 20);
  await connect(0, 'duplicates', 20, 0, 1);
  const seeded = {
    kind: 'disappeared',
    installation: 'seeded',
    server: 'server',
    time: '2026-01-02T00:00:00.000Z',
  };
  expect(await run(1)).toEqual([seeded]);
  await connect(1, 'eligible', 5, 5);
  await run(2);
  await connect(2, 'eligible', 1);
  await run(3);
  expect(await run(7)).toEqual([
    seeded,
    {
      kind: 'disappeared',
      installation: 'capped',
      server: 'server',
      time: '2026-01-08T00:00:00.000Z',
    },
  ]);
  await run(8);
  expect(await run(9)).toEqual([
    seeded,
    {
      kind: 'disappeared',
      installation: 'capped',
      server: 'server',
      time: '2026-01-08T00:00:00.000Z',
    },
    {
      kind: 'disappeared',
      installation: 'eligible',
      server: 'server',
      time: '2026-01-10T00:00:00.000Z',
    },
  ]);
  expect(await run(10)).toHaveLength(3);
  await connect(10, 'eligible', 1, 50);
  await run(11);
  expect(await run(17)).toHaveLength(4);
  const before = workflowStoreValue(
    (await store.load([workflowStoreValue((await store.read([ref]))[0]!)]))[0]!,
  );
  const state = decodeStepValue(before.state!.entries.mcp_presence!);
  expect(state).toBeInstanceOf(Table);
  if (!(state instanceof Table)) {
    throw new Error('Expected the carried presence table');
  }
  expect(
    state
      .toRecords()
      .map((row) => ({
        installation: row.InstallationId,
        sessions: JSON.parse(String(row.SessionIds)).length,
      }))
      .sort((a, b) => String(a.installation).localeCompare(String(b.installation))),
  ).toEqual([
    { installation: 'capped', sessions: 10 },
    { installation: 'duplicates', sessions: 1 },
    { installation: 'eligible', sessions: 10 },
    { installation: 'ineligible', sessions: 9 },
    { installation: 'seeded', sessions: 10 },
  ]);
  await run(40);
  await connect(40, 'eligible', 1, 60);
  await run(41);
  expect(await run(48)).toHaveLength(4);
});
