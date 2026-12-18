import { expect, it } from 'vitest';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { workflowVersion } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type { EffectEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { createWorkflowTestStore } from '@noemata/workflows/server/store/workflow_test_store.ts';
import { executeWorkflowTestRun } from '@noemata/workflows/server/testing/execute_workflow_test_run.ts';
import {
  fixedWorkflowRuntimeHost,
  hostViewInstance,
  workflowInstanceOf,
} from '@noemata/frames/shared/testing/workflow_instance.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseDBEngine } from '../../shared/db/create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from '../../shared/db/resources/resource_ledger_store.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../../shared/testing/test_client.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../shared/testing/clickhouse_test_view_dialect.ts';

const PART_LOG_RESOURCES = '@frames/@clickhouse/views/parts/system_logs.resources.json';
const WORKFLOWS = '@frames/@clickhouse/detectors.workflows.json';

it('runs merge_backlog_growth in the @clickhouse frame over the per-host part state', async ({
  onTestFinished,
}) => {
  const lifetime = new AbortController();
  const client = createTestClient();
  const prefix = `merge_backlog_${crypto.randomUUID().replaceAll('-', '')}`;
  const table = `${prefix}_table`;
  const partLog = `${prefix}_part_log`;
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
  const records: EffectEmitLogRecord[] = [];
  const workflowStore = await createWorkflowTestStore(lifetime.signal);
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host: fixedWorkflowRuntimeHost(engine),
    services: {
      log: () => {},
      emit: {
        send: (batch) =>
          records.push(...materializeEmitBatch(batch).records.filter(isEmitLogRecord)),
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
  });
  onTestFinished(async () => {
    lifetime.abort();
    await pool.dispose();
    await Promise.all(
      [table, partLog].map((name) => client.command({ query: `DROP TABLE IF EXISTS ${name}` })),
    );
    await client.close();
  });

  // Four active parts in partition 1 of a table that delays inserts at 10 parts.
  await client.command({
    query: `CREATE TABLE ${table} (p UInt8, v UInt8) ENGINE = MergeTree PARTITION BY p ORDER BY v SETTINGS parts_to_delay_insert = 10`,
  });
  await client.command({ query: `SYSTEM STOP MERGES ${table}` });
  for (const value of [1, 2, 3, 4]) {
    await client.command({
      query: `INSERT INTO ${table} VALUES (1, ${value})`,
      clickhouse_settings: { async_insert: 0 },
    });
  }
  // Five new parts and one merge of three parts in the window: a net growth of
  // three parts in six hours, so the six free parts last 12 hours.
  await client.command({
    query: `CREATE TABLE ${partLog} (event_time DateTime('UTC'), hostname String, database String, table String, partition String, partition_id String, part_name String, event_type String, merge_reason String, error UInt16, merged_from Array(String)) ENGINE = Memory`,
  });
  await client.command({
    query: `INSERT INTO ${partLog} SELECT toDateTime('2026-09-07 10:00:00', 'UTC') + number, FQDN(), currentDatabase(), {table:String}, '1', '1', concat('1_', toString(number)), if(number < 5, 'NewPart', 'MergeParts'), if(number < 5, '', 'RegularMerge'), 0, if(number < 5, [], ['a', 'b', 'c']) FROM numbers(6)`,
    query_params: { table },
  });

  const files = packFiles();
  const fixture = await createFrameFixture({
    ...files,
    // chDB has no clusters and no system.part_log.
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster: null } },
        collect: { schema: { owner: 'noemata' } },
        integrations: {},
      }).contents,
    ),
    [PART_LOG_RESOURCES]: JSON.stringify({
      resources: { part_log: { enabled: true, inline_view: { query: { from: partLog } } } },
    } satisfies ResourcesFileDefinition),
  });
  const store = fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  onTestFinished(() => store.dispose());
  const { entries } = await store.listWorkflows();
  const entry = entries.find(
    (candidate) => candidate.path === WORKFLOWS && candidate.name === 'merge_backlog_growth',
  )!;
  // Version 1 carries partition alert state without a Host column.
  expect(workflowVersion(entry.resolved.definition)).toBeGreaterThan(1);
  const view = await hostViewInstance(store, entry.path);
  expect(view.route?.fileFrame.frameDocumentId).toBe('@clickhouse');
  const instance = workflowInstanceOf(entry.resolved, view);
  const runAt = async (occurrence: string) =>
    executeWorkflowTestRun({
      store: workflowStore,
      pool,
      runId: `merge-backlog-${occurrence}`,
      workflowRef: entry.ref,
      instance,
      trigger: { schedule: { occurrence, phaseMs: 0 } },
      window: {
        from: new Date(Date.parse(occurrence) - 6 * 3_600_000).toISOString(),
        to: occurrence,
        interval_ms: 900_000,
      },
      signal: lifetime.signal,
    });
  // The alert fires after two consecutive readings below the warning level.
  expect([await runAt('2026-09-07T12:00:00Z'), await runAt('2026-09-07T12:15:00Z')]).toEqual([
    { completed: {} },
    { completed: {} },
  ]);
  expect(
    records.map((record) => ({
      kind: record.attributes['noemata.alert.transition'],
      level: record.attributes['noemata.alert.level'],
      table: record.attributes['noemata.detection.group.Table'],
      value: record.attributes['noemata.threshold.value'],
    })),
  ).toEqual([{ kind: 'fired', level: 'warning', table, value: 12 }]);
});
