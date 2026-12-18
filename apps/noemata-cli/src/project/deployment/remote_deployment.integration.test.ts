import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import type { ResourceSQL } from '@noemata/clickhouse/shared/db/resources/resource_sql.ts';
import { ledgerRollups } from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import { rollupPhysicalName } from '@noemata/clickhouse/shared/db/rollup/rollup_plan.ts';
import { isChDBEngine } from '@noemata/clickhouse/shared/testing/test_engine.ts';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { withHash } from '@noemata/cwd/file_system';
import { VERSION_MUTABLE } from '@noemata/cwd/file_store';
import { TrackedPaths } from '@noemata/cwd/host/tracked_paths';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import type { Project } from '@noemata/project-config/project_config.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { withProjectDB } from '../db/project_db.ts';
import { frameJSON } from '../../testing/frame_json.ts';
import { withProjectDeployment } from './with_project_deployment.ts';
import { upgradeDeploymentStorage } from './initialize_deployment.ts';

const exec = promisify(execFile);
const entry = fileURLToPath(new URL('../../main.ts', import.meta.url));
const fixture = new URL('../../../../../packages/clickhouse/src/server/dev-cli/', import.meta.url);
const container = `noemata-cli-keeper-${randomUUID().slice(0, 8)}`;
const FRAME = '@frames/views/traces/index.frame.json';
const RESOURCES = '@frames/views/traces/spans.resources.json';
const auth = { username: 'default', password: '' };
const lifetime = new AbortController();
const signal = lifetime.signal;

let root: string;
let url: string;
let channel: ClickHouseChannel | undefined;
let sql: ResourceSQL;
let project: Project;
let database: string;

async function docker(...args: string[]): Promise<string> {
  return (await exec('docker', args, { timeout: 60_000 })).stdout.trim();
}

async function put(instance: Project, path: string, contents: string): Promise<void> {
  const file = join(instance.dir, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents);
}

async function instance(name: string, disk = true): Promise<Project> {
  const instance: Project = {
    name,
    dir: join(root, database, name),
    config: {
      db: { clickhouse: { external: { hosts: url, default_database: database } } },
      deployment: { name: database },
      fs: { remote: { disk } },
      app: { external: { hosts: 'http://localhost:3210' } },
      collect: {},
      agents: false,
      integrations: {},
    },
    local: {},
    worktreeName: null,
  };
  await put(instance, 'noemata.json', JSON.stringify(instance.config));
  return instance;
}

async function cli(instance: Project, command: string, ...args: string[]) {
  return exec(process.execPath, [entry, command, '--project', instance.dir, ...args], {
    timeout: 120_000,
    env: {
      ...process.env,
      NOEMATA_USERNAME: auth.username,
      NOEMATA_PASSWORD: auth.password,
      NOEMATA_INSTANCE_IDENTITY_USERNAME: auth.username,
      NOEMATA_INSTANCE_IDENTITY_PASSWORD: auth.password,
    },
  }).catch((error: Error & { stdout: string; stderr: string }) => {
    error.message += `\n${error.stdout}\n${error.stderr}`;
    throw error;
  });
}

async function init(instance: Project): Promise<void> {
  await cli(
    instance,
    'init',
    '--yes',
    '--no-external-edits',
    '--no-skills',
    '--no-validate',
    '--no-register',
  );
}

async function failedPublication(): Promise<string> {
  const failure = await cli(project, 'publish', '--force').then(
    () => {
      throw new Error('Expected resource backfill to fail');
    },
    (error: Error & { code: number; killed: boolean; stdout: string; stderr: string }) => error,
  );
  expect(failure.code, failure.stdout).toBe(1);
  expect(failure.killed, failure.stderr).toBe(false);
  const output = `${failure.stdout}\n${failure.stderr}`;
  expect(output).toContain("Cannot parse string 'bad' as UInt64");
  return output;
}

async function state() {
  return withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
    withProjectDeployment({ db, reads: 'serving', signal }, async ({ history, areaLayers }) => {
      let head: string | null;
      try {
        head = await history.headID(signal);
      } catch (error) {
        if (!CoordinationNotInitializedError.is(error)) throw error;
        head = null;
      }
      const revisions = await history.storedRevisions(signal);
      const ledger = fileResourceLedger({ layers: areaLayers, database, signal });
      return {
        head,
        revisions: revisions.map(({ id, generation }) => ({ id, generation })),
        rollups: ledgerRollups((await ledger.read([`${database}.spans`], signal))[0]!).map(
          ({ state }) => state,
        ),
      };
    }),
  );
}

/** Returns the text files in the served revision by path, omitting binary files such as pack `.arrow` tables. */
async function served(): Promise<Record<string, string>> {
  return withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
    withProjectDeployment({ db, reads: 'serving', signal }, async ({ history }) => {
      const { content } = await history.snapshot(signal);
      const files = await history.read([...content.entries.values()], signal);
      return Object.fromEntries(
        files.flatMap((result) => {
          if ('error' in result) throw result.error;
          const { path, contents } = result.file;
          return 'string' in contents ? [[path, contents.string]] : [];
        }),
      );
    }),
  );
}

async function telemetryTables(): Promise<string[]> {
  const rows = await sql.query<{ name: string }>(
    `SELECT name FROM system.tables WHERE database = '${database}' AND startsWith(name, 'otel_') ORDER BY name`,
    {},
    signal,
  );
  return rows.map(({ name }) => name);
}

async function rollup(async: boolean): Promise<void> {
  await sql.command(
    `CREATE TABLE ${database}.spans (Timestamp DateTime64(9), ServiceName String)
     ENGINE = MergeTree ORDER BY Timestamp`,
    signal,
  );
  await sql.command(
    // The materialized-view preflight reads the last hour; older rows fail during backfill.
    `INSERT INTO ${database}.spans SELECT now64(9) - INTERVAL 2 HOUR, 'bad' FROM numbers(3)`,
    signal,
  );
  await put(
    project,
    FRAME,
    JSON.stringify({
      view: {
        tables: {
          spans: {
            table: {
              from: 'spans',
              timestamp: 'Timestamp',
              with: { Requests: 'sum(toUInt64(ServiceName))' },
            },
          },
        },
      },
    }),
  );
  await put(
    project,
    RESOURCES,
    JSON.stringify({
      resources: {
        by_service: {
          enabled: true,
          rollup: {
            async,
            from: 'spans',
            dimensions: ['ServiceName'],
            measures: ['Requests'],
            variants: { '1m': { grain: '1m' } },
          },
        },
      },
    }),
  );
}

async function repairSource(): Promise<void> {
  await sql.command(
    `ALTER TABLE ${database}.spans UPDATE ServiceName = '7' WHERE 1 SETTINGS mutations_sync = 2`,
    signal,
  );
}

async function requests(): Promise<number> {
  const [row] = await sql.query<{ requests: string }>(
    `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${database}.noemata_rollup_${rollupPhysicalName(RESOURCES, 'by_service/1m')}`,
    {},
    signal,
  );
  return Number(row!.requests);
}

// chDB has no Keeper. Docker runs a private server at a randomly assigned HTTP port.
describe.skipIf(isChDBEngine())('remote deployment with ClickHouse Keeper', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'noemata-cli-keeper-'));
    const image = parseEnv(await readFile(new URL('.env', fixture), 'utf8')).CLICKHOUSE_IMAGE;
    if (!image) throw new Error('Missing integration ClickHouse image pin');
    await docker(
      'run',
      '-d',
      '--name',
      container,
      '-p',
      '127.0.0.1::8123',
      '-e',
      'CLICKHOUSE_SKIP_USER_SETUP=1',
      '-v',
      `${fileURLToPath(new URL('keeper.xml', fixture))}:/etc/clickhouse-server/config.d/keeper.xml:ro`,
      image,
    );
    url = `http://${await docker('port', container, '8123/tcp')}`;
    channel = new ClickHouseChannel({ hosts: url, coordination: 'none' });
    await vi.waitFor(
      async () => {
        expect(await channel!.ping()).toEqual({ success: true });
      },
      { timeout: 30_000, interval: 200 },
    );
    sql = channel.as({ auth, database: 'default' }).resources;
    vi.stubEnv('NOEMATA_USERNAME', auth.username);
    vi.stubEnv('NOEMATA_PASSWORD', auth.password);
    vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', auth.username);
    vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', auth.password);
  }, 90_000);

  beforeEach(async () => {
    database = `cli_keeper_${randomUUID().replaceAll('-', '')}`;
    await sql.command(`CREATE DATABASE ${database}`, signal);
    project = await instance('publisher');
  }, 60_000);

  afterAll(async () => {
    lifetime.abort();
    vi.unstubAllEnvs();
    await channel?.close();
    await docker('rm', '-f', '-v', container);
    if (root) await rm(root, { recursive: true, force: true });
  });

  it.each([false, true])(
    'initializes installed packs and telemetry tables with disk=%s',
    { timeout: 120_000, tags: 'keeper-deployment-2' },
    async (disk) => {
      project = await instance('publisher', disk);
      await put(project, '@frames/.local/private.frame.json', frameJSON('Private'));
      await put(project, 'noemata.local.json', JSON.stringify({ agents: false }));
      await init(project);

      const initial = await state();
      expect(initial.revisions).toEqual([{ id: initial.head, generation: 0 }]);
      const files = await served();
      expect(Object.keys(files)).toEqual(
        expect.arrayContaining([
          '.settings.json',
          '@frames/@opentelemetry/services/index.frame.json',
        ]),
      );
      expect(
        Object.keys(files).filter(
          (path) =>
            path.includes('/.local/') ||
            ['.env', 'noemata.json', 'noemata.local.json'].includes(path),
        ),
      ).toEqual([]);
      expect(await telemetryTables()).toEqual([
        'otel_logs',
        'otel_metrics_exponential_histogram',
        'otel_metrics_gauge',
        'otel_metrics_histogram',
        'otel_metrics_sum',
        'otel_metrics_summary',
        'otel_profiles',
        'otel_traces',
      ]);
      const tracked = await new TrackedPaths(project.dir).read();
      expect(tracked.revision).toBe(disk ? initial.head : null);
      expect([...tracked.paths.keys()]).toEqual(expect.arrayContaining(Object.keys(files)));
      expect((await cli(project, 'status')).stdout).toContain('The draft changes 0 file(s).');

      await put(project, '@frames/unpublished.frame.json', frameJSON('Draft'));
      await init(project);
      expect(await state()).toEqual(initial);
      expect(await served()).toEqual(files);
    },
  );

  it(
    'refuses invalid initial files and installs the corrected draft on retry',
    { timeout: 120_000, tags: 'keeper-deployment-4' },
    async () => {
      const path = '@frames/invalid.frame.json';
      await put(project, path, JSON.stringify({ title: 123 }));
      await expect(init(project)).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining('Fix them, then repeat'),
      });
      expect(await state()).toMatchObject({ head: null, revisions: [] });
      expect(await telemetryTables()).toEqual([]);

      await put(project, path, frameJSON('Corrected'));
      await init(project);
      expect(JSON.parse((await served())[path]!)).toMatchObject(JSON.parse(frameJSON('Corrected')));
      expect(await telemetryTables()).toContain('otel_logs');
    },
  );

  it.each(['@frames/stored.frame.json', '@frames/.local/stored.frame.json'])(
    'preserves existing remote working files at %s instead of publishing the checkout',
    { timeout: 120_000, tags: 'keeper-deployment-1' },
    async (path) => {
      const contents = frameJSON('Stored');
      await withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
        withProjectDeployment({ db, reads: 'serving', signal }, async (deployment) => {
          await deployment.ensureCoordination(signal);
          await upgradeDeploymentStorage(deployment, SILENT_LOGGER, signal);
          await deployment.fileStore!.write(
            withHash({
              path,
              contents: { string: contents },
              condition: { ifAbsent: {} },
              namespace: 'shared',
              version: VERSION_MUTABLE,
            }),
            signal,
          );
        }),
      );
      await put(project, '@frames/unpublished.frame.json', frameJSON('Draft'));
      await init(project);
      const files = await served();
      expect(Object.keys(files).sort()).toEqual(
        path.includes('/.local/') ? ['.settings.json'] : ['.settings.json', path],
      );
      if (!path.includes('/.local/')) {
        expect(files[path]).toBe(contents);
      }
      expect(await telemetryTables()).toEqual([]);
    },
  );

  for (const [disk, tags] of [
    [false, 'keeper-deployment-3'],
    [true, 'keeper-deployment-4'],
  ] as const) {
    it(
      `recovers generation 0 from a fresh checkout after losing the head with disk=${disk}`,
      { timeout: 180_000, tags },
      async () => {
        project = await instance('publisher', disk);
        const path = '@frames/original.frame.json';
        await put(project, path, frameJSON('Original'));
        await init(project);
        const initial = await state();
        const files = await served();
        expect(initial.revisions).toEqual([{ id: initial.head, generation: 0 }]);

        await sql.command(`DROP TABLE ${database}.noemata_coordination SYNC`, signal);
        const fresh = await instance('fresh', disk);
        await put(fresh, '@frames/unpublished.frame.json', frameJSON('Draft'));
        await expect(init(fresh)).rejects.toMatchObject({
          code: 1,
          stdout: expect.stringContaining(`publish --restore-head ${initial.head}`),
        });
        expect(await state()).toEqual({ ...initial, head: null });
        await expect(readFile(join(fresh.dir, path))).rejects.toMatchObject({ code: 'ENOENT' });

        await cli(fresh, 'publish', '--restore-head', initial.head!);
        expect(await state()).toEqual(initial);
        expect(await served()).toEqual(files);
      },
    );
  }

  it(
    'recovers interrupted remote initialization from its stored generation 0',
    { timeout: 180_000, tags: 'keeper-deployment-3' },
    async () => {
      await rollup(false);
      await expect(init(project)).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining("Cannot parse string 'bad' as UInt64"),
      });
      const interrupted = await state();
      expect(interrupted).toEqual({
        head: null,
        revisions: [{ id: expect.any(String), generation: 0 }],
        rollups: ['backfilling'],
      });
      const revision = interrupted.revisions[0]!.id;
      const fresh = await instance('fresh');
      await expect(init(fresh)).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining(`publish --restore-head ${revision}`),
      });
      expect(await state()).toEqual(interrupted);
      await repairSource();
      await cli(fresh, 'publish', '--restore-head', revision);
      expect(await state()).toEqual({ ...interrupted, head: revision, rollups: ['ready'] });
      expect(JSON.parse((await served())[RESOURCES]!)).toHaveProperty(
        'resources.by_service.rollup',
      );
      expect(await requests()).toBe(21);
    },
  );

  it(
    'attaches a fresh disk instance at generation 1 and preserves local conflicts',
    { timeout: 180_000, tags: 'keeper-deployment-4' },
    async () => {
      await init(project);
      const initial = (await state()).head!;
      const path = '@frames/a.frame.json';
      const remote = JSON.stringify({ $schema: '../.data/schemas/frame.json', title: 'Remote' });
      await put(project, path, remote);
      await cli(project, 'publish', '--force');
      const published = await state();
      const publishedFiles = await served();
      const publishedHashes = await withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
        withProjectDeployment({ db, reads: 'serving', signal }, async ({ history }) => {
          const { content } = await history.snapshot(signal);
          return Object.fromEntries(
            [...content.entries]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([path, entry]) => [path, entry.hash]),
          );
        }),
      );
      const fresh = await instance('fresh');
      await init(fresh);
      expect(await readFile(join(fresh.dir, path), 'utf8')).toBe(remote);
      expect(
        Object.fromEntries(
          [...(await new TrackedPaths(fresh.dir).read()).paths].sort(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
      ).toEqual(publishedHashes);
      await init(fresh);
      expect(await state()).toEqual(published);
      await sql.command(`DROP TABLE ${database}.noemata_coordination SYNC`, signal);
      await expect(init(project)).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining(`publish --restore-head ${published.head}`),
      });
      expect(await state()).toEqual({ ...published, head: null });
      await cli(project, 'publish', '--restore-head', published.head!);
      expect(await state()).toEqual(published);
      expect(await served()).toEqual(publishedFiles);
      const edited = await instance('edited');
      const local = JSON.stringify({ $schema: '../.data/schemas/frame.json', title: 'Local' });
      await put(edited, path, local);
      await init(edited);
      expect(await readFile(join(edited.dir, path), 'utf8')).toBe(local);
      const remoteOnly = await instance('remote-only', false);
      await init(remoteOnly);
      await expect(readFile(join(remoteOnly.dir, path))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(cli(project, 'publish', '--restore-head', initial)).rejects.toMatchObject({
        code: 1,
      });
      expect(await state()).toEqual(published);
    },
  );

  it(
    'publishes a settings change after init without a fetch',
    { timeout: 180_000, tags: 'keeper-deployment-3' },
    async () => {
      const remote = await instance('remote-settings', false);
      await init(remote);
      remote.config.collect = { schema: { noemata: { default_retention: '3d' } } };
      await put(remote, 'noemata.json', JSON.stringify(remote.config));
      const planned = await cli(remote, 'publish', '--dry-run');
      expect(planned.stdout).not.toContain('Differ on first run');
      await cli(remote, 'publish');
      project = remote;
      expect(JSON.parse((await served())['.settings.json']!)).toMatchObject({
        collect: { schema: { owner: 'noemata', default_retention: '3d' } },
      });
    },
  );

  it(
    'leaves a lost head absent until stored synchronous resources install successfully',
    { timeout: 240_000, tags: 'keeper-deployment-1' },
    async () => {
      await init(project);
      await rollup(false);
      const initial = (await state()).head;
      const failure = await failedPublication();
      // Store metadata as a publication interrupted before head activation does.
      const revision = await withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
        withProjectDeployment({ db, reads: 'serving', signal }, async ({ history }) => {
          const plan = new DeploymentPlan({
            base: await history.snapshot(signal),
            content: await Promise.all(
              [FRAME, RESOURCES].map(async (path) =>
                withHash({
                  path,
                  contents: { string: await readFile(join(project.dir, path), 'utf8') },
                }),
              ),
            ),
            author: { name: auth.username, username: auth.username },
            message: 'Interrupted publication',
            noemataVersion: '0.0.0-test',
            schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
          });
          await expect(
            history.publish(plan, signal, async () => {
              throw new Error('Interrupted before head activation');
            }),
          ).rejects.toThrow('Interrupted before head activation');
          return plan.revision;
        }),
      );
      const failed = await state();
      expect(failed, failure).toMatchObject({ head: initial, rollups: ['backfilling'] });
      await sql.command(`DROP TABLE ${database}.noemata_coordination SYNC`, signal);
      await cli(project, 'publish', '--restore-head', revision.id, '--dry-run');
      const [tables] = await sql.query<{ count: string }>(
        `SELECT count() AS count FROM system.tables WHERE database = '${database}' AND name = 'noemata_coordination'`,
        {},
        signal,
      );
      expect(Number(tables!.count)).toBe(0);
      expect(await state()).toEqual({ ...failed, head: null });
      await expect(cli(project, 'publish', '--restore-head', revision.id)).rejects.toMatchObject({
        code: 1,
      });
      expect((await state()).head).toBeNull();
      await repairSource();
      // Recovery reads the stored revision even when the disk draft is broken.
      await put(project, RESOURCES, '{"unpublished":true}');
      await cli(project, 'publish', '--restore-head', revision.id);
      expect(await state()).toEqual({ ...failed, head: revision.id, rollups: ['ready'] });
      expect(JSON.parse((await served())[RESOURCES]!)).toHaveProperty(
        'resources.by_service.rollup',
      );
      expect(await requests()).toBe(21);
      await cli(project, 'publish', '--restore-head', revision.id);
      expect(await requests()).toBe(21);
      expect((await state()).revisions).toEqual(failed.revisions);
    },
  );

  it(
    'repairs asynchronous work at the served head without publishing draft changes',
    { timeout: 240_000, tags: 'keeper-deployment-2' },
    async () => {
      await init(project);
      await rollup(true);
      const failure = await failedPublication();
      const failed = await state();
      const revision = failed.revisions.find(({ generation }) => generation === 1)!;
      expect(failed, failure).toMatchObject({ head: revision.id, rollups: ['backfilling'] });
      const fresh = await instance('fresh-with-pending-resources');
      await init(fresh);
      expect(await state()).toEqual(failed);
      expect(JSON.parse(await readFile(join(fresh.dir, RESOURCES), 'utf8'))).toHaveProperty(
        'resources.by_service.rollup',
      );
      await repairSource();
      await put(project, FRAME, '{"unpublished":true}');
      await cli(project, 'publish', '--restore-head', revision.id);
      expect(await state()).toEqual({ ...failed, rollups: ['ready'] });
      expect(JSON.parse((await served())[FRAME]!)).toHaveProperty('view.tables.spans');
      expect(await requests()).toBe(21);
    },
  );
});
