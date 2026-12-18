import type { CollectSchemaOwner } from '@noemata/cwd/deployment/settings';
import { WHOLE_SECONDS_DURATION_PATTERN } from '@noemata/std/duration.ts';
import { ts } from '@noemata/tinyschema';
import { type LocalServicePort, localServicePortSchema } from '../local_service_port.ts';
import { RuntimeConfigError } from '../runtime_config_errors.ts';

/** Standard OTLP receiver ports, used as the base a worktree offset is added to. */
export const DEFAULT_COLLECTOR_HTTP_PORT = 4318;
export const DEFAULT_COLLECTOR_GRPC_PORT = 4317;

interface ProjectCollectorConfigShared {
  http_port?: LocalServicePort;
  grpc_port?: LocalServicePort;
}

const sharedSchema = ts.exact<ProjectCollectorConfigShared>()(
  ts.def(
    'ProjectCollectorConfigShared',
    ts.object({
      http_port: localServicePortSchema,
      grpc_port: localServicePortSchema,
    }),
  ),
);

interface ProjectCollectorConfigBinary extends ProjectCollectorConfigShared {
  version?: string;
  /**
   * ClickHouse database the managed collector exports telemetry into. Defaults
   * to `db.clickhouse.<shape>.default_database`, or `default` when unset.
   */
  database?: string;
}

const binarySchema = ts.exact<ProjectCollectorConfigBinary>()(
  ts.def(
    'ProjectCollectorConfigBinary',
    ts.allOf([
      sharedSchema,
      ts.object({
        version: ts.string(),
        database: ts.string(),
      }),
    ]),
  ),
);

interface ProjectCollectorConfigDocker extends ProjectCollectorConfigShared {
  image?: string;
  tag?: string;
  name?: string;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const dockerSchema = ts.exact<ProjectCollectorConfigDocker>()(
  ts.def(
    'ProjectCollectorConfigDocker',
    ts.allOf([
      sharedSchema,
      ts.object({
        image: ts.string(),
        tag: ts.string(),
        name: ts.string(),
      }),
    ]),
  ),
);

interface ProjectCollectorConfigExternal {
  hosts?: string;
}

const externalSchema = ts.exact<ProjectCollectorConfigExternal>()(
  ts.def(
    'ProjectCollectorConfigExternal',
    ts.object({
      hosts: ts.string(),
    }),
  ),
);

export type ProjectCollectorConfig =
  | { binary: ProjectCollectorConfigBinary }
  // | { docker: ProjectCollectorConfigDocker }
  | { external: ProjectCollectorConfigExternal };

const projectCollectorConfigSchema = ts.exact<ProjectCollectorConfig>()(
  ts.def(
    'ProjectCollectorConfig',
    ts.taggedUnion([
      ts.robject({ binary: binarySchema }),
      // ts.robject({ docker: dockerSchema }),
      ts.robject({ external: externalSchema }),
    ]),
  ),
);

interface ProjectCollectSchemaConfigNoemata {
  /** Names Noemata as the creator and manager of the tables. */
  noemata: {
    /**
     * Default row retention for tables Noemata manages, as a duration such as
     * `7d`. When unset, publication leaves each table's retention unchanged.
     */
    default_retention?: string;
  };
}

interface ProjectCollectSchemaConfigCollector {
  /**
   * Names the collector's ClickHouse exporter as the creator of the tables.
   * The exporter's own configuration sets their retention.
   */
  collector: {};
}

/**
 * Selects who creates and manages the `otel_*` tables used by the collector.
 */
export type ProjectCollectSchemaConfig =
  ProjectCollectSchemaConfigNoemata | ProjectCollectSchemaConfigCollector;

export const projectCollectSchemaConfigSchema = ts.exact<ProjectCollectSchemaConfig>()(
  ts.def(
    'ProjectCollectSchemaConfig',
    ts.taggedUnion([
      ts.robject({
        noemata: ts.object(
          { default_retention: ts.string({ pattern: WHOLE_SECONDS_DURATION_PATTERN }) },
          { required: [], additionalProperties: false },
        ),
      }),
      ts.robject({ collector: ts.robject({}, { additionalProperties: false }) }),
    ]),
  ),
);

/** Optional signals that the project collects in addition to logs, traces, and metrics. */
export interface ProjectCollectSignalsConfig {
  /**
   * Whether the project collects profiles in `otel_profiles`. For a `binary`
   * collector, `true` adds a `profiles` pipeline to the generated config and
   * requires version 0.156.0 or later. For an `external` collector, `true`
   * states that it runs a profiles pipeline. Defaults to `false`.
   */
  profiles?: boolean;
}

export const projectCollectSignalsConfigSchema = ts.exact<ProjectCollectSignalsConfig>()(
  ts.def(
    'ProjectCollectSignalsConfig',
    ts.object({ profiles: ts.boolean() }, { required: [], additionalProperties: false }),
  ),
);

export interface ProjectCollectConfig {
  collector?: ProjectCollectorConfig;
  /**
   * Selects who creates and manages the collector's `otel_*` tables.
   *
   * - `noemata`: the deployment's first publication creates the tables. The
   *   generated config of a `binary` collector sets the ClickHouse exporter's
   *   `create_schema` to `false`, and `noemata compose up` starts the collector
   *   after the deployment is ready.
   * - `collector`: the exporter creates the tables (`create_schema: true`), and
   *   the collector starts before the deployment is prepared.
   *
   * Defaults to `noemata` whether a collector is configured or not.
   */
  schema?: ProjectCollectSchemaConfig;
  /** Selects the optional signals that the project collects. */
  signals?: ProjectCollectSignalsConfig;
}

export const projectCollectConfigSchema = ts.exact<ProjectCollectConfig>()(
  ts.def(
    'ProjectCollectConfig',
    ts.object({
      collector: projectCollectorConfigSchema,
      schema: projectCollectSchemaConfigSchema,
      signals: projectCollectSignalsConfigSchema,
    }),
  ),
);

/**
 * Returns the `collect.schema` of `collect`, or `{ noemata: {} }` when
 * `collect` or its `schema` is unset.
 */
export function resolveCollectSchema(
  collect: Pick<ProjectCollectConfig, 'schema'> | undefined,
): ProjectCollectSchemaConfig {
  return collect?.schema ?? { noemata: {} };
}

/** Returns whether `collect.signals.profiles` is `true`. */
export function collectsProfiles(
  collect: Pick<ProjectCollectConfig, 'signals'> | undefined,
): boolean {
  return collect?.signals?.profiles === true;
}

/** Returns the owner selected by `schema`. */
export function collectSchemaOwner(schema: ProjectCollectSchemaConfig): CollectSchemaOwner {
  return 'noemata' in schema ? 'noemata' : 'collector';
}

/**
 * Throws a {@link RuntimeConfigError} when Noemata owns the tables and
 * `collect.collector.binary.database` differs from `defaultDatabase`, the
 * project's `db.clickhouse.<shape>.default_database`. Publication creates the
 * tables in `defaultDatabase`, where the collector must insert its records.
 */
export function assertSchemaOwnerDatabase(
  collect: ProjectCollectConfig,
  defaultDatabase: string,
): void {
  const collector = collect.collector;
  if (
    collector === undefined ||
    !('binary' in collector) ||
    collectSchemaOwner(resolveCollectSchema(collect)) !== 'noemata'
  ) {
    return;
  }
  const { database } = collector.binary;
  if (database !== undefined && database !== defaultDatabase) {
    throw new RuntimeConfigError(
      'collect.collector.binary.database',
      `The collector exports into "${database}", and a deployment that owns the collector's tables creates them in "${defaultDatabase}". ` +
        'Remove `database`, or set `collect.schema` to `{ "collector": {} }`.',
    );
  }
}
