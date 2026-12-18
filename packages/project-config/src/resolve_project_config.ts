import { resolveAgentDirectories } from '@noemata/app-config/config/app/resolve_agent_directories.ts';
import { DEFAULT_DEPLOYMENT_NAME } from '@noemata/app-config/config/app/deployment_config.ts';
import { DEFAULT_DB_DATABASE } from '@noemata/app-config/config/db/db_config.ts';
import { resolveProjectPorts, type ProjectPortRequest } from './resolve_project_ports.ts';
import type { ResolvedProjectConfig } from './resolved_project_config.ts';
import {
  DEFAULT_CLICKHOUSE_HTTP_PORT,
  DEFAULT_CLICKHOUSE_NATIVE_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
} from './db/db_clickhouse_config.ts';
import {
  DEFAULT_COLLECTOR_HTTP_PORT,
  DEFAULT_COLLECTOR_GRPC_PORT,
  assertSchemaOwnerDatabase,
  resolveCollectSchema,
} from './collect/collect_config.ts';
import type { ProjectConfig } from './project_config.ts';
import { RuntimeConfigError } from './runtime_config_errors.ts';

/** Host-supplied context and cancellable port availability probing. */
export interface ProjectResolutionContext {
  portOffset: number;
  serverBasePort: number;
  /** Git worktree name; null for the main checkout or an installed host. */
  worktreeName: string | null;
  isPortAvailable(port: number, signal: AbortSignal): Promise<boolean>;
  signal: AbortSignal;
  /** Resolves paths against the absolute project directory using the host's path conventions. */
  resolvePath(path: string): string;
}

/** Resolves an initialized project, probing only auto ports through the supplied host callback. */
export async function resolveProjectConfig(
  config: ProjectConfig,
  context: ProjectResolutionContext,
): Promise<ResolvedProjectConfig> {
  context.signal.throwIfAborted();
  const { db, fs, collect, app } = config;
  const missing = (['db', 'fs', 'collect', 'app'] as const).filter(
    (key) => config[key] === undefined,
  );
  if (db === undefined || fs === undefined || collect === undefined || app === undefined) {
    throw new RuntimeConfigError(
      'project',
      `Missing ${missing.join(', ')}. Run noemata init to complete the configuration.`,
    );
  }
  if (!Number.isInteger(context.portOffset) || context.portOffset < 0) {
    throw new RuntimeConfigError('portOffset', 'Expected a nonnegative integer.');
  }
  const requests: ProjectPortRequest[] = [];
  const ch = 'binary' in db.clickhouse ? db.clickhouse.binary : null;
  if (ch) {
    requests.push(
      {
        path: 'db.clickhouse.binary.http_port',
        value: ch.http_port,
        base: DEFAULT_CLICKHOUSE_HTTP_PORT,
        active: true,
      },
      {
        path: 'db.clickhouse.binary.native_port',
        value: ch.native_port,
        base: DEFAULT_CLICKHOUSE_NATIVE_PORT,
        active: true,
      },
      {
        path: 'db.clickhouse.binary.keeper_port',
        value: ch.keeper_port,
        base: DEFAULT_CLICKHOUSE_KEEPER_PORT,
        active: 'remote' in fs,
      },
      {
        path: 'db.clickhouse.binary.keeper_raft_port',
        value: ch.keeper_raft_port,
        base: DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
        active: 'remote' in fs,
      },
    );
  }
  if (collect.collector && 'binary' in collect.collector) {
    requests.push(
      {
        path: 'collect.collector.binary.http_port',
        value: collect.collector.binary.http_port,
        base: DEFAULT_COLLECTOR_HTTP_PORT,
        active: true,
      },
      {
        path: 'collect.collector.binary.grpc_port',
        value: collect.collector.binary.grpc_port,
        base: DEFAULT_COLLECTOR_GRPC_PORT,
        active: true,
      },
    );
  }
  if ('local' in app) {
    requests.push({
      path: 'app.local.port',
      value: app.local.port,
      base: context.serverBasePort,
      active: true,
    });
  }
  const ports = await resolveProjectPorts(
    requests,
    context.portOffset,
    context.isPortAvailable,
    context.signal,
  );
  const port = (path: string): number => {
    const value = ports.get(path);
    if (value === undefined) {
      throw new RuntimeConfigError(path, 'No port request was declared.');
    }
    return value;
  };
  const clickhouse = db.clickhouse;
  let resolvedDB: ResolvedProjectConfig['configuration']['db'];
  let clickhouseEndpoint: string;
  if ('binary' in clickhouse) {
    const source = clickhouse.binary;
    const httpPort = port('db.clickhouse.binary.http_port');
    resolvedDB = {
      clickhouse: {
        binary: {
          ...source,
          default_database: source.default_database ?? DEFAULT_DB_DATABASE,
          http_port: httpPort,
          native_port: port('db.clickhouse.binary.native_port'),
          keeper_port: port('db.clickhouse.binary.keeper_port'),
          keeper_raft_port: port('db.clickhouse.binary.keeper_raft_port'),
          data_dir: context.resolvePath(source.data_dir ?? '.data/clickhouse/data'),
        },
      },
    };
    clickhouseEndpoint = `http://127.0.0.1:${httpPort}`;
  } else {
    const source = clickhouse.external;
    clickhouseEndpoint = endpoint(source.hosts, 'db.clickhouse.external.hosts');
    const url = new URL(clickhouseEndpoint);
    const httpPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (source.http_port !== undefined && source.http_port !== httpPort) {
      throw new RuntimeConfigError(
        'db.clickhouse.external.http_port',
        'The port must match the hosts URL.',
      );
    }
    resolvedDB = {
      clickhouse: {
        external: {
          ...source,
          hosts: clickhouseEndpoint,
          http_port: checkedPort(httpPort, 'db.clickhouse.external.http_port'),
          native_port: checkedPort(
            source.native_port ?? DEFAULT_CLICKHOUSE_NATIVE_PORT,
            'db.clickhouse.external.native_port',
          ),
          default_database: source.default_database ?? DEFAULT_DB_DATABASE,
        },
      },
    };
  }
  assertSchemaOwnerDatabase(
    collect,
    ('binary' in clickhouse ? clickhouse.binary : clickhouse.external).default_database ??
      DEFAULT_DB_DATABASE,
  );
  const resolvedCollect: ResolvedProjectConfig['configuration']['collect'] = {
    schema: resolveCollectSchema(collect),
    ...(collect.signals === undefined ? {} : { signals: collect.signals }),
  };
  let collectorEndpoint: string | null = null;
  if (collect.collector) {
    const collector = collect.collector;
    if ('binary' in collector) {
      const httpPort = port('collect.collector.binary.http_port');
      resolvedCollect.collector = {
        binary: {
          ...collector.binary,
          http_port: httpPort,
          grpc_port: port('collect.collector.binary.grpc_port'),
        },
      };
      collectorEndpoint = `http://127.0.0.1:${httpPort}`;
    } else {
      collectorEndpoint = endpoint(collector.external.hosts, 'collect.collector.external.hosts');
      resolvedCollect.collector = {
        external: { ...collector.external, hosts: collectorEndpoint },
      };
    }
  }
  let resolvedApp: ResolvedProjectConfig['configuration']['app'];
  let appEndpoint: string;
  if ('local' in app) {
    const appPort = port('app.local.port');
    const tls = app.local.tls ?? 'none';
    resolvedApp = { local: { ...app.local, port: appPort, tls } };
    appEndpoint = `${tls === 'none' ? 'http' : 'https'}://127.0.0.1:${appPort}`;
  } else {
    appEndpoint = endpoint(app.external.hosts, 'app.external.hosts');
    resolvedApp = { external: { ...app.external, hosts: appEndpoint } };
  }
  const agents = config.agents;
  return {
    configuration: {
      ...config,
      deployment: {
        name:
          config.deployment && 'worktree' in config.deployment
            ? worktreeDeploymentName(context.worktreeName)
            : (config.deployment?.name ?? DEFAULT_DEPLOYMENT_NAME),
      },
      db: resolvedDB,
      fs:
        'remote' in fs
          ? { remote: { ...fs.remote, disk: fs.remote.disk ?? false } }
          : { local: {} },
      collect: resolvedCollect,
      app: resolvedApp,
      ...(agents
        ? { agents: resolveAgentDirectories(agents, (path) => context.resolvePath(path)) }
        : {}),
    },
    endpoints: { clickhouse: clickhouseEndpoint, collector: collectorEndpoint, app: appEndpoint },
    paths: { project_dir: context.resolvePath('.'), state_dir: context.resolvePath('.data') },
  };
}

function checkedPort(value: number, path: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new RuntimeConfigError(path, 'Expected an integer from 1 to 65535.');
  }
  return value;
}

function endpoint(value: string | undefined, path: string): string {
  if (!value || value.includes(',')) {
    throw new RuntimeConfigError(path, 'Configure a single HTTP(S) endpoint.');
  }
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new RuntimeConfigError(path, 'Use an HTTP(S) URL without credentials or a fragment.');
    }
  } catch (cause) {
    if (RuntimeConfigError.is(cause)) {
      throw cause;
    }
    throw new RuntimeConfigError(path, 'Configure a valid HTTP(S) endpoint.', { cause });
  }
  return value;
}

function worktreeDeploymentName(name: string | null): string {
  if (name === null) {
    return DEFAULT_DEPLOYMENT_NAME;
  }
  const suffix = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!suffix) {
    throw new RuntimeConfigError(
      'deployment.worktree',
      'The worktree name must contain letters or digits.',
    );
  }
  return `noemata_wt_${suffix}`;
}
