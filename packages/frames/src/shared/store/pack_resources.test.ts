import { expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { demoFiles, enablingOverrides, packFiles } from '../testing/pack_files.ts';
import { diagnosticMessagesOf } from '../testing/serialize_diagnostics.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';

/** The entries of every pack resources file, as `[<path>#<key>, entry]`. */
function packResourceEntries() {
  return Object.entries(packFiles())
    .filter(([path]) => path.endsWith('.resources.json'))
    .flatMap(([path, text]) =>
      Object.entries((JSON.parse(text) as ResourcesFileDefinition).resources).map(
        ([name, entry]) => [`${path}#${name}`, entry] as const,
      ),
    );
}

it('ships every column, projection, and rollup disabled, apart from the logs and profiles columns the exporter also creates', () => {
  const enabled = packResourceEntries()
    .filter(([, entry]) => entry.enabled && !('inline_view' in entry) && !('table' in entry))
    .map(([name]) => name);

  const logs = '@frames/@opentelemetry/views/logs/acceleration.resources.json';
  const profiles = '@frames/@opentelemetry/views/profiles/acceleration.resources.json';
  expect(enabled).toEqual([
    `${logs}#logs_deployment_environment_name`,
    `${logs}#logs_k8s_cluster_name`,
    `${logs}#logs_k8s_container_name`,
    `${logs}#logs_k8s_deployment_name`,
    `${logs}#logs_k8s_namespace_name`,
    `${logs}#logs_k8s_node_name`,
    `${logs}#logs_k8s_pod_name`,
    `${logs}#logs_k8s_pod_uid`,
    `${profiles}#profiles_deployment_environment_name`,
    `${profiles}#profiles_k8s_cluster_name`,
    `${profiles}#profiles_k8s_container_name`,
    `${profiles}#profiles_k8s_deployment_name`,
    `${profiles}#profiles_k8s_namespace_name`,
    `${profiles}#profiles_k8s_node_name`,
    `${profiles}#profiles_k8s_pod_name`,
    `${profiles}#profiles_k8s_pod_uid`,
    `${profiles}#profiles_service_instance_id`,
    `${profiles}#profiles_service_namespace`,
  ]);
});

it('enables every collector table entry by collect.schema, with a literal managed', () => {
  const tables = Object.fromEntries(
    packResourceEntries().flatMap(([name, entry]) =>
      'table' in entry ? [[name, { enabled: entry.enabled, managed: entry.table.managed }]] : [],
    ),
  );
  const enabled = {
    '@expr/use': '@frames/@opentelemetry/collector_tables.templates.json#/expr/enabled',
  };
  const owned = { enabled, managed: true };
  const read = { enabled, managed: false };
  expect(tables).toEqual({
    '@frames/@clickhouse/views/prometheus/tables.resources.json#otel_metrics_gauge': read,
    '@frames/@clickhouse/views/prometheus/tables.resources.json#otel_metrics_sum': read,
    '@frames/@noemata/views/clickhouse_cost/tables.resources.json#otel_metrics_gauge': read,
    '@frames/@opentelemetry/tables.resources.json#otel_metrics_exponential_histogram': owned,
    '@frames/@opentelemetry/tables.resources.json#otel_metrics_summary': owned,
    '@frames/@opentelemetry/views/logs/tables.resources.json#otel_logs': owned,
    '@frames/@opentelemetry/views/metrics_gauge/tables.resources.json#otel_metrics_gauge': owned,
    '@frames/@opentelemetry/views/metrics_histogram/tables.resources.json#otel_metrics_histogram':
      owned,
    '@frames/@opentelemetry/views/metrics_sum/tables.resources.json#otel_metrics_sum': owned,
    '@frames/@opentelemetry/views/profiles/tables.resources.json#otel_profiles': owned,
    '@frames/@opentelemetry/views/traces/tables.resources.json#otel_traces': owned,
    '@frames/@otel_collector/views/collector/tables.resources.json#otel_metrics_gauge': read,
    '@frames/@otel_collector/views/collector/tables.resources.json#otel_metrics_sum': read,
  });
});

it.for(['noemata', 'collector'] as const)(
  'declares each resource of every pack once its entries are enabled (collect.schema: %s)',
  async (owner) => {
    const files = {
      ...packFiles(),
      [DEPLOYMENT_SETTINGS_PATH]: textContents(
        deploymentSettingsFile({
          db: { clickhouse: { cluster: 'default' } },
          // Without the signal, `profiles` reads an inline view, which hosts no stored column.
          collect: { schema: { owner }, signals: { profiles: true } },
          integrations: {},
        }).contents,
      ),
    };
    const paths = Object.keys(files)
      .filter((path) => path.endsWith('/acceleration.resources.json'))
      .sort();
    // A `table` entry keeps the `enabled` that follows `collect.schema`.
    const tableEntries = new Set(
      packResourceEntries().flatMap(([name, entry]) => ('table' in entry ? [name] : [])),
    );
    const fixture = await createFrameFixture({
      ...files,
      ...enablingOverrides(files, (path, name) => !tableEntries.has(`${path}#${name}`)),
    });
    const store = fixture.store({
      resources: {
        deployment: 'noemata',
        dialect: passThroughViewDialect(clickhouseDialect),
        supports: () => ({ ok: true }),
        projectionItem: testProjectionItem(clickhouseDialect),
        columnType: testColumnType,
        columnCodec: testColumnCodec,
        indexType: testIndexType,
      },
    });

    const { tables, tableDeclarations, errors } = await store.resourceDeclarations();
    const { diagnostics } = await store.validateAll();
    const declared = [...tables.values()].flat();

    expect({
      tables: tableDeclarations.length,
      errors: [...errors.values()].flat().map((error) => error.message),
      validationErrors: paths.flatMap((path) => diagnosticMessagesOf(diagnostics.errors, path)),
      warnings: paths.flatMap((path) => diagnosticMessagesOf(diagnostics.warnings, path)),
      declared: Object.fromEntries(
        paths.map((path) => {
          const keys = declared
            .filter((declaration) => declaration.name.startsWith(`${path}#`))
            .map((declaration) => declaration.name.split('#')[1]!);
          return [
            path.replace('/acceleration.resources.json', ''),
            {
              columns: keys.filter((key) => !key.includes('/')).length,
              rollupVariants: keys.filter((key) => key.includes('/')).length,
            },
          ];
        }),
      ),
    }).toEqual({
      // The same columns and rollups are declared whether or not the tables are.
      tables: owner === 'noemata' ? 13 : 0,
      errors: [],
      validationErrors: [],
      warnings: [],
      declared: {
        '@frames/@claude_code/views/logs': { columns: 33, rollupVariants: 68 },
        '@frames/@claude_code/views/metrics': { columns: 13, rollupVariants: 12 },
        '@frames/@claude_code/views/spans': { columns: 10, rollupVariants: 20 },
        '@frames/@codex/views/logs': { columns: 23, rollupVariants: 68 },
        '@frames/@codex/views/metrics_histogram': { columns: 10, rollupVariants: 40 },
        '@frames/@codex/views/metrics_sum': { columns: 13, rollupVariants: 28 },
        '@frames/@noemata/views/db_statements': { columns: 0, rollupVariants: 7 },
        '@frames/@noemata/views/detections': { columns: 0, rollupVariants: 4 },
        '@frames/@noemata/views/logs': { columns: 15, rollupVariants: 4 },
        '@frames/@noemata/views/metrics_gauge': { columns: 3, rollupVariants: 4 },
        '@frames/@noemata/views/metrics_sum': { columns: 3, rollupVariants: 0 },
        '@frames/@noemata/views/spans': { columns: 17, rollupVariants: 48 },
        '@frames/@opentelemetry/views/alerts': { columns: 0, rollupVariants: 4 },
        '@frames/@opentelemetry/views/hosts': { columns: 0, rollupVariants: 18 },
        '@frames/@opentelemetry/views/logs': { columns: 18, rollupVariants: 16 },
        '@frames/@opentelemetry/views/metrics_gauge': { columns: 24, rollupVariants: 64 },
        '@frames/@opentelemetry/views/metrics_histogram': { columns: 3, rollupVariants: 4 },
        '@frames/@opentelemetry/views/metrics_sum': { columns: 22, rollupVariants: 28 },
        '@frames/@opentelemetry/views/profiles': { columns: 12, rollupVariants: 0 },
        '@frames/@opentelemetry/views/traces': { columns: 43, rollupVariants: 84 },
        '@frames/@otel_collector/views/collector': { columns: 0, rollupVariants: 4 },
        '@frames/@otel_collector/views/logs': { columns: 2, rollupVariants: 0 },
        '@frames/@otel_collector/views/metrics_gauge': { columns: 4, rollupVariants: 4 },
        '@frames/@otel_collector/views/metrics_histogram': { columns: 3, rollupVariants: 4 },
        '@frames/@otel_collector/views/metrics_sum': { columns: 8, rollupVariants: 4 },
      },
    });
  },
);

it('validates the demo resources files over the packs', async () => {
  const demo = demoFiles();
  const fixture = await createFrameFixture({ ...packFiles(), ...demo });
  const store = fixture.store({
    resources: {
      deployment: 'noemata',
      dialect: passThroughViewDialect(clickhouseDialect),
      supports: () => ({ ok: true }),
      projectionItem: testProjectionItem(clickhouseDialect),
      columnType: testColumnType,
      columnCodec: testColumnCodec,
      indexType: testIndexType,
    },
  });
  const paths = Object.keys(demo)
    .filter((path) => path.endsWith('.resources.json'))
    .sort();

  const { diagnostics } = await store.validateAll();

  expect({
    paths,
    errors: paths.flatMap((path) => diagnosticMessagesOf(diagnostics.errors, path)),
  }).toEqual({
    paths: [
      '@frames/@opentelemetry/views/logs/demo-accelerators.resources.json',
      '@frames/@opentelemetry/views/traces/demo-accelerators.resources.json',
    ],
    errors: [],
  });
});
