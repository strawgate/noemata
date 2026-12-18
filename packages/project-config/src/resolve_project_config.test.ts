import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ProjectConfig } from './project_config.ts';
import { resolveProjectConfig, type ProjectResolutionContext } from './resolve_project_config.ts';

const local: ProjectConfig = {
  db: {
    clickhouse: {
      binary: {
        http_port: 'worktree',
        native_port: 'worktree',
        keeper_port: 'worktree',
        keeper_raft_port: 'worktree',
      },
    },
  },
  fs: { local: {} },
  collect: { collector: { binary: { http_port: 'worktree', grpc_port: 'worktree' } } },
  app: { local: { port: 'worktree', tls: 'self-signed' } },
};
let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());
const context: ProjectResolutionContext = {
  portOffset: 7,
  serverBasePort: 3210,
  worktreeName: null,
  isPortAvailable: async () => true,
  get signal() {
    return lifetime.signal;
  },
  resolvePath: (path) => resolve('/project', path),
};

it('resolves local service settings without mutating authored configuration', async () => {
  const authored = structuredClone(local);
  const before = structuredClone(authored);
  expect(await resolveProjectConfig(authored, context)).toEqual({
    configuration: {
      deployment: { name: 'noemata' },
      db: {
        clickhouse: {
          binary: {
            http_port: 8130,
            native_port: 9007,
            keeper_port: 9188,
            keeper_raft_port: 9257,
            default_database: 'default',
            data_dir: '/project/.data/clickhouse/data',
          },
        },
      },
      fs: { local: {} },
      collect: {
        collector: { binary: { http_port: 4325, grpc_port: 4324 } },
        schema: { noemata: {} },
      },
      app: { local: { port: 3217, tls: 'self-signed' } },
    },
    endpoints: {
      clickhouse: 'http://127.0.0.1:8130',
      collector: 'http://127.0.0.1:4325',
      app: 'https://127.0.0.1:3217',
    },
    paths: { project_dir: '/project', state_dir: '/project/.data' },
  });
  expect(authored).toEqual(before);
});

it('honors explicit ports, relative paths, and pass-through settings', async () => {
  const authored: ProjectConfig = {
    ...local,
    deployment: { name: 'authored' },
    db: {
      clickhouse: {
        binary: {
          http_port: 8129,
          native_port: 9010,
          keeper_port: 9190,
          keeper_raft_port: 9270,
          data_dir: '../storage',
          request_timeout: 25,
          default_database: 'logs',
          query_settings: { max_threads: 3 },
        },
      },
    },
    collect: {
      collector: { binary: { http_port: 4320, grpc_port: 4321 } },
      schema: { noemata: { default_retention: '7d' } },
    },
    app: { local: { port: 5555 } },
    agents: { claude_code: { cwd: 'agent' } },
    integrations: { external_edits: false },
  };
  const result = await resolveProjectConfig(authored, { ...context, worktreeName: 'feature' });
  expect(result.configuration).toMatchObject({
    ...authored,
    db: { clickhouse: { binary: { data_dir: '/storage' } } },
    agents: { claude_code: { cwd: '/project/agent' } },
  });
  expect(result.endpoints).toEqual({
    clickhouse: 'http://127.0.0.1:8129',
    collector: 'http://127.0.0.1:4320',
    app: 'http://127.0.0.1:5555',
  });
});

it('keeps external endpoints independent of worktree offsets and preserves disabled collection', async () => {
  const result = await resolveProjectConfig(
    {
      db: {
        clickhouse: { external: { hosts: 'https://db.example:8443/path', native_port: 9440 } },
      },
      fs: { remote: {} },
      collect: {},
      app: { external: { hosts: 'https://app.example' } },
    },
    context,
  );
  expect(result).toMatchObject({
    configuration: {
      db: {
        clickhouse: {
          external: {
            hosts: 'https://db.example:8443/path',
            http_port: 8443,
            native_port: 9440,
            default_database: 'default',
          },
        },
      },
      fs: { remote: { disk: false } },
      collect: { schema: { noemata: {} } },
    },
    endpoints: {
      clickhouse: 'https://db.example:8443/path',
      collector: null,
      app: 'https://app.example',
    },
  });
});

it('preserves external collector endpoints, collected signals, and absolute data paths', async () => {
  const result = await resolveProjectConfig(
    {
      ...local,
      db: { clickhouse: { binary: { data_dir: '/volume/data' } } },
      collect: {
        collector: { external: { hosts: 'https://otel.example:443/prefix' } },
        signals: { profiles: true },
      },
      fs: { remote: { disk: true } },
    },
    context,
  );
  expect(result).toMatchObject({
    configuration: {
      db: { clickhouse: { binary: { data_dir: '/volume/data' } } },
      fs: { remote: { disk: true } },
      collect: { schema: { noemata: {} }, signals: { profiles: true } },
    },
    endpoints: { collector: 'https://otel.example:443/prefix' },
  });
});

it.each(['db', 'fs', 'collect', 'app'] as const)(
  'requires init when %s is missing',
  async (key) => {
    const config = { ...local };
    delete config[key];
    await expect(resolveProjectConfig(config, context)).rejects.toThrow(
      `Missing ${key}. Run noemata init`,
    );
  },
);

it.each([0, -1, 65536, 1.5])('rejects unusable local ports: %s', async (port) => {
  await expect(
    resolveProjectConfig({ ...local, app: { local: { port } } }, context),
  ).rejects.toThrow('app.local.port');
});

it.each([
  undefined,
  '',
  'ftp://db.example',
  'https://user:secret@db.example',
  'https://db.example#fragment',
  'https://a.example,https://b.example',
])('rejects incomplete or invalid external endpoints: %s', async (hosts) => {
  await expect(
    resolveProjectConfig({ ...local, db: { clickhouse: { external: { hosts } } } }, context),
  ).rejects.toThrow('db.clickhouse.external.hosts');
});

it('rejects conflicting external HTTP port declarations', async () => {
  await expect(
    resolveProjectConfig(
      {
        ...local,
        db: { clickhouse: { external: { hosts: 'https://db.example', http_port: 8123 } } },
      },
      context,
    ),
  ).rejects.toThrow('The port must match the hosts URL.');
});

it.each([-1, 1.5, Number.NaN])('rejects invalid host offsets: %s', async (portOffset) => {
  await expect(resolveProjectConfig(local, { ...context, portOffset })).rejects.toThrow(
    'portOffset',
  );
});
