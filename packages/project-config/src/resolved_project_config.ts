import { deploymentConfigSchema } from '@noemata/app-config/config/app/deployment_config.ts';
import { ts, type FromSchema } from '@noemata/tinyschema';
import { projectConfigProperties } from './project_config.ts';
import { clickHouseSharedSchema } from './db/db_clickhouse_config.ts';
import { PROJECT_APP_TLS_VALUES } from './app/app_config.ts';
import {
  projectCollectSchemaConfigSchema,
  projectCollectSignalsConfigSchema,
} from './collect/collect_config.ts';

const port = ts.number({ minimum: 1, maximum: 65535 });

/** Runtime settings retain authored fields while requiring concrete service values. */
export const resolvedProjectConfigSchema = ts.robject({
  configuration: ts.object(
    {
      ...projectConfigProperties,
      deployment: deploymentConfigSchema,
      db: ts.robject({
        clickhouse: ts.taggedUnion([
          ts.robject({
            binary: ts.allOf([
              clickHouseSharedSchema,
              ts.object(
                {
                  http_port: port,
                  native_port: port,
                  keeper_port: port,
                  keeper_raft_port: port,
                  data_dir: ts.string(),
                  default_database: ts.string(),
                  version: ts.string(),
                  max_memory_gb: ts.number(),
                },
                {
                  required: [
                    'http_port',
                    'native_port',
                    'keeper_port',
                    'keeper_raft_port',
                    'data_dir',
                    'default_database',
                  ],
                },
              ),
            ]),
          }),
          ts.robject({
            external: ts.allOf([
              clickHouseSharedSchema,
              ts.robject({
                hosts: ts.string(),
                http_port: port,
                native_port: port,
                default_database: ts.string(),
              }),
            ]),
          }),
        ]),
      }),
      fs: ts.taggedUnion([
        ts.robject({ local: ts.robject({}) }),
        ts.robject({ remote: ts.robject({ disk: ts.boolean() }) }),
      ]),
      collect: ts.object(
        {
          collector: ts.taggedUnion([
            ts.robject({
              binary: ts.object(
                { http_port: port, grpc_port: port, version: ts.string() },
                { required: ['http_port', 'grpc_port'] },
              ),
            }),
            ts.robject({ external: ts.robject({ hosts: ts.string() }) }),
          ]),
          schema: projectCollectSchemaConfigSchema,
          signals: projectCollectSignalsConfigSchema,
        },
        { required: ['schema'] },
      ),
      app: ts.taggedUnion([
        ts.robject({ local: ts.robject({ port, tls: ts.string([...PROJECT_APP_TLS_VALUES]) }) }),
        ts.robject({ external: ts.robject({ hosts: ts.string() }) }),
      ]),
    },
    { required: ['deployment', 'db', 'fs', 'collect', 'app'], additionalProperties: false },
  ),
  endpoints: ts.robject({
    clickhouse: ts.string(),
    collector: ts.oneOf([ts.string(), ts.null()]),
    app: ts.string(),
  }),
  paths: ts.robject({ project_dir: ts.string(), state_dir: ts.string() }),
});

/** Concrete project settings and service endpoints; a null collector endpoint means collection is disabled. */
export type ResolvedProjectConfig = FromSchema<typeof resolvedProjectConfigSchema>;
