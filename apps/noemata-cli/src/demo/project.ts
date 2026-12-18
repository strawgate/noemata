import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import { HOSTED_ONLY_FRAME_FILES } from '@noemata/demo/local_frames.ts';
import type { ProjectAppTLS } from '@noemata/project-config/app/app_config.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { updateEnvFile } from '@noemata/deployment/env/env_file.ts';
import { applyNonInteractiveConfig } from '../init/noninteractive_config.ts';
import { runExternalEditsStep } from '../init/steps/external_edits/external_edits_step.ts';
import { updateProject } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { resolveProjectForSetup } from '../project/resolve_project.ts';
import { isToolAvailable } from '../util/tls.ts';
import {
  type AgentIntegrationChoice,
  chooseAgentIntegrations,
  detectAgentIntegrations,
} from './agent_integrations.ts';
import type { DemoPackagePaths } from './package_dir.ts';
import { type DemoConfig, writeDemoConfig } from './demo_config.ts';
import type { DemoPorts } from './ports.ts';

/** Integrations installed in every demo project. */
const DEMO_INTEGRATIONS = [
  'noemata',
  'opentelemetry',
  'otel_collector',
  'clickhouse',
  'hostmetrics',
];

/** Retention of the `otel_*` tables that the publication of a new demo project creates. */
const DEMO_DEFAULT_RETENTION = '7d';

/** A remote ClickHouse that a new demo project writes its telemetry to. */
export interface DemoRemoteClickHouse {
  /** HTTP(S) URL of the server. */
  readonly hosts: string;
  readonly nativePort: number;
  /**
   * The Prometheus endpoint the project's collector scrapes with the
   * `CLICKHOUSE_PROMETHEUS_*` credentials in `.env`; `null` when the project
   * collects no server metrics.
   */
  readonly prometheus: string | null;
  /** The oldest server release as `major.minor`; `null` when the version could not be read. */
  readonly compatibility: string | null;
}

/**
 * The ClickHouse connection of a demo project: the cluster's published ports,
 * or a `remote` server with the deployment's database for the telemetry.
 */
function demoDBConfig(
  ports: DemoPorts,
  remote: DemoRemoteClickHouse | null,
  deploymentName: string,
): NonNullable<ProjectConfig['db']> {
  if (remote !== null) {
    return {
      clickhouse: {
        external: {
          hosts: remote.hosts,
          native_port: remote.nativePort,
          default_database: deploymentName,
        },
      },
    };
  }
  if (ports.clickhouse === null) {
    throw new Error(
      'A demo without a remote ClickHouse publishes the in-cluster ClickHouse ports.',
    );
  }
  return {
    clickhouse: {
      external: {
        hosts: `http://localhost:${ports.clickhouse.http}`,
        native_port: ports.clickhouse.native,
        default_database: 'default',
      },
    },
  };
}

/** The settings of the `clickhouse` integration for a `remote` ClickHouse. */
function clickHouseSettings(remote: DemoRemoteClickHouse | null): Record<string, unknown> {
  if (remote === null) {
    return {};
  }
  return {
    prometheus:
      remote.prometheus === null ? false : { endpoint: remote.prometheus, basic_auth: true },
    ...(remote.compatibility === null ? {} : { compatibility: remote.compatibility }),
  };
}

/**
 * Returns a generated deployment name for a new demo project. The name selects
 * the project's ClickHouse database and resource ledger, and names its cluster.
 */
export function demoDeploymentName(): string {
  return `noemata_demo_${randomBytes(4).toString('hex')}`;
}

/** Selects `mkcert` for a new demo project when installed; otherwise selects `self-signed`. */
export function defaultDemoTLS(): ProjectAppTLS {
  return isToolAvailable('mkcert', ['-CAROOT']) ? 'mkcert' : 'self-signed';
}

/**
 * Returns project configuration for the demo's ClickHouse connection, the
 * deployment, collector, local file store, UI server, and enabled
 * integrations.
 */
export function demoProjectConfig(
  ports: DemoPorts,
  remote: DemoRemoteClickHouse | null,
  tls: ProjectAppTLS,
  deploymentName: string,
  agentIntegrations: readonly string[] = [],
): ProjectConfig {
  return {
    db: demoDBConfig(ports, remote, deploymentName),
    deployment: { name: deploymentName },
    collect: {
      collector: { binary: {} },
      schema: { noemata: { default_retention: DEMO_DEFAULT_RETENTION } },
      signals: { profiles: true },
    },
    fs: { local: {} },
    app: { local: { port: 'auto', tls } },
    integrations: {
      ...(agentIntegrations.length === 0 ? { external_edits: false } : {}),
      installed: Object.fromEntries(
        [...DEMO_INTEGRATIONS, ...agentIntegrations].map((id) => [
          id,
          id === 'clickhouse' ? clickHouseSettings(remote) : {},
        ]),
      ),
    },
    workflows: { enabled: true },
  };
}

export interface EnsureDemoProjectOptions {
  readonly dir: string;
  readonly ports: DemoPorts;
  /**
   * The remote ClickHouse of a new project; `null` for an in-cluster
   * ClickHouse. An existing project with a remote ClickHouse keeps its
   * connection and integration settings.
   */
  readonly remote: DemoRemoteClickHouse | null;
  /** `.env` entries for a new remote ClickHouse, such as the account; `null` writes none. */
  readonly env: Readonly<Record<string, string>> | null;
  /** Deployment name used to name the project's cluster. */
  readonly deploymentName: string;
  /** Profile and shop port recorded in `.data/demo/config.json`. */
  readonly demo: DemoConfig;
  readonly pkg: DemoPackagePaths;
  /** Which detected coding agent integrations a new project installs. */
  readonly agents: AgentIntegrationChoice;
  /** The `--tls` flag. A new project without it uses {@link defaultDemoTLS}; an existing project keeps its backend. */
  readonly tls: ProjectAppTLS | undefined;
  readonly logger: Logger;
  readonly signal: AbortSignal;
}

/**
 * Creates or updates the project at `dir`, installs its selected packs, and
 * copies the shop frames, except {@link HOSTED_ONLY_FRAME_FILES}, into `@frames/`.
 * New projects may install detected agent integrations. Existing projects
 * receive the deployment name and in-cluster ClickHouse configuration and keep
 * their `collect` settings. A resumed remote demo keeps its ClickHouse
 * connection and integration settings. `options.tls` updates the TLS backend
 * when set, and `options.env` is written to `.env`. A new project asks about
 * agent integrations before writing `noemata.json`. The demo profile and shop
 * port are recorded after the frames are copied, so `demo stop` and `demo rm`
 * can find the project if integration installation or collector download fails.
 */
export async function ensureDemoProject(options: EnsureDemoProjectOptions): Promise<Project> {
  const resolved = await resolveProjectForSetup({
    cwd: process.cwd(),
    projectDir: options.dir,
    interactive: false,
    yes: true,
  });
  const created = resolved.create !== null;

  // Ask about agent integrations before creating the project directory.
  let config: ProjectConfig;
  if (created) {
    const tls = options.tls ?? defaultDemoTLS();
    const fresh = demoProjectConfig(options.ports, options.remote, tls, options.deploymentName);
    const detected = await detectAgentIntegrations(
      resolved.project.dir,
      fresh.db!,
      getWorktreePortOffset(resolved.project.worktreeName),
    );
    const agents = await chooseAgentIntegrations(options.agents, detected);
    config = demoProjectConfig(options.ports, options.remote, tls, options.deploymentName, agents);
    if (agents.length > 0 && options.agents === 'ask') {
      config = await runExternalEditsStep(
        resolved.project.dir,
        config,
        resolved.project.worktreeName,
      );
    }
    await resolved.create?.();
  } else {
    const existing = resolved.project.config;
    const local = existing.app && 'local' in existing.app ? existing.app.local : {};
    config = {
      ...existing,
      deployment: { name: options.deploymentName },
      // A resumed demo with a remote ClickHouse keeps its connection.
      db:
        options.remote === null && options.ports.clickhouse === null
          ? existing.db
          : demoDBConfig(options.ports, options.remote, options.deploymentName),
      ...(options.remote === null
        ? {}
        : {
            integrations: {
              ...existing.integrations,
              installed: {
                ...existing.integrations?.installed,
                clickhouse: {
                  ...existing.integrations?.installed?.clickhouse,
                  ...clickHouseSettings(options.remote),
                },
              },
            },
          }),
      ...(options.tls === undefined ? {} : { app: { local: { ...local, tls: options.tls } } }),
    };
  }
  const next: Project = { ...resolved.project, config };
  // `applyNonInteractiveConfig` writes the file only when its own fills change
  // the config it receives, so the demo's changes are written here.
  if (!isDeepStrictEqual(config, resolved.project.config)) {
    await updateProject(next);
    clack.log.success(`Wrote ${getProjectPaths(next).projectFile}.`);
  }
  // Copy the frames before writing the demo config.
  if (created) {
    const target = path.join(next.dir, '@frames');
    const hostedOnly = new Set(
      HOSTED_ONLY_FRAME_FILES.map((file) => path.join(options.pkg.frames, file)),
    );
    await fsp.cp(options.pkg.frames, target, {
      recursive: true,
      filter: (source) => !hostedOnly.has(source),
    });
    clack.log.success(`Copied the demo frames into ${target}.`);
  }
  if (options.env !== null) {
    await updateEnvFile(getProjectPaths(next).envFile, options.env);
  }
  await writeDemoConfig(next, options.demo);
  return applyNonInteractiveConfig(
    next,
    { checks: 'none', deferClickHouseCompatibility: true, signal: options.signal },
    options.logger,
  );
}
