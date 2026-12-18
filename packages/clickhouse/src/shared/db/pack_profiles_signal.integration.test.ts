import { afterAll, beforeAll, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';
import { memoryResourceLedger } from '../testing/memory_resource_ledger.ts';
import { createTestClient } from '../testing/test_client.ts';
import { uniqueTestPrefix } from '../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { ClickHouseResourceInstaller } from './resources/resource_installer.ts';
import { clickhouseResourceSQL } from './resources/resource_sql.ts';

const TEMPLATES = '@frames/@opentelemetry/tabs/profile.templates.json';
const lifetime = new AbortController();
/** A database without an `otel_profiles` table. */
const database = uniqueTestPrefix('pack_profiles_signal');
let admin: ClickHouseClientLike;
let client: ClickHouseClientLike;

beforeAll(async () => {
  admin = createTestClient();
  await admin.command({ query: `CREATE DATABASE ${database}`, abort_signal: lifetime.signal });
  client = createTestClient({ database });
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
  await admin.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await admin.close();
});

/**
 * Runs `work` with a store of the packs in a revision whose collector owns
 * the tables. The store is open until `work` settles.
 */
async function withPackStore<T>(
  profiles: boolean,
  work: (store: FrameStore) => Promise<T>,
): Promise<T> {
  const fixture = await createFrameFixture({
    ...packFiles(),
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster: 'default' } },
        collect: {
          schema: { owner: 'collector' },
          ...(profiles ? { signals: { profiles: true } } : {}),
        },
        integrations: {},
      }).contents,
    ),
  });
  const store = fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    return await work(store);
  } finally {
    store.dispose();
  }
}

/** The rows of `sql` over the pack's `profiles` view. */
function profileRows(sql: string, profiles: boolean): Promise<unknown[]> {
  return withPackStore(profiles, async (store) => {
    const instance = new ViewInstanceNode(
      await store.getRouteInvocation('@opentelemetry/views/profiles'),
      null,
      TEST_NODE_HOST,
    );
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, sql), {
        timerange: { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) },
      }),
      clickhouseDialect,
    );
    const response = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    return response.json();
  });
}

/** The reasons for which publication refuses the pack's resources on `otel_profiles`. */
function refusals(profiles: boolean): Promise<string[]> {
  return withPackStore(profiles, async (store) => {
    const all = await store.resourceDeclarations();
    const installer = new ClickHouseResourceInstaller({
      sql: clickhouseResourceSQL(client),
      ledger: memoryResourceLedger(),
      deployment: database,
      database,
      logger: new ServerLoggerProvider({ level: 'error' }).get(),
      clock: { now: async () => Date.now(), sleep: async () => {} },
      onProgress: () => {},
    });
    const plan = await installer.plan(
      {
        ...all,
        tables: new Map([...all.tables].filter(([table]) => table === 'otel_profiles')),
      },
      lifetime.signal,
    );
    return plan.refusals.map(({ reason }) => reason);
  });
}

it('reads a missing otel_profiles as an empty table unless the project collects profiles', async () => {
  const { templates } = JSON.parse(packFiles()[TEMPLATES]!) as {
    templates: { expressions: Record<string, { reference: { '@expr/query': string } }> };
  };
  const fold = (name: string) => templates.expressions[name]!.reference['@expr/query'];
  expect({
    nodes: await profileRows(fold('profile_nodes'), false),
    nodes_by_service: await profileRows(fold('profile_nodes_by_service'), false),
  }).toEqual({ nodes: [], nodes_by_service: [] });
  await expect(profileRows(fold('profile_nodes'), true)).rejects.toThrow('otel_profiles');
});

it('refuses no resource for a missing otel_profiles unless the project collects profiles', async () => {
  const [off, on] = await Promise.all([refusals(false), refusals(true)]);
  expect({ off, on }).toEqual({
    off: [],
    on: Array.from(
      { length: 10 },
      () => 'the table does not exist, or the account holds no grant on it',
    ),
  });
});
