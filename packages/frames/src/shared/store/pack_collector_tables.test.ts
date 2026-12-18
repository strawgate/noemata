import { expect, it } from 'vitest';
import {
  DEPLOYMENT_SETTINGS_PATH,
  deploymentSettingsFile,
  type DeploymentCollectSettings,
} from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';

/** The time column of each table that an `@opentelemetry` entry declares. */
const OWNED = {
  '@opentelemetry/tables.resources.json#otel_metrics_exponential_histogram': 'TimeUnix',
  '@opentelemetry/tables.resources.json#otel_metrics_summary': 'TimeUnix',
  '@opentelemetry/views/logs/tables.resources.json#otel_logs': 'Timestamp',
  '@opentelemetry/views/metrics_gauge/tables.resources.json#otel_metrics_gauge': 'TimeUnix',
  '@opentelemetry/views/metrics_histogram/tables.resources.json#otel_metrics_histogram': 'TimeUnix',
  '@opentelemetry/views/metrics_sum/tables.resources.json#otel_metrics_sum': 'TimeUnix',
  '@opentelemetry/views/profiles/tables.resources.json#otel_profiles': 'Timestamp',
  '@opentelemetry/views/traces/tables.resources.json#otel_traces': 'Timestamp',
};

/** The entries of other packs that list the columns their views read. */
const READ = [
  '@clickhouse/views/prometheus/tables.resources.json#otel_metrics_gauge',
  '@clickhouse/views/prometheus/tables.resources.json#otel_metrics_sum',
  '@noemata/views/clickhouse_cost/tables.resources.json#otel_metrics_gauge',
  '@otel_collector/views/collector/tables.resources.json#otel_metrics_gauge',
  '@otel_collector/views/collector/tables.resources.json#otel_metrics_sum',
];

/**
 * Returns `managed` and `retention` of each enabled `table` entry of the
 * packs in a revision that records `collect`, by resource name without
 * `@frames/`. `undefined` gives a revision that records no collect settings.
 */
async function collectorTables(collect: DeploymentCollectSettings | undefined) {
  const fixture = await createFrameFixture({
    ...packFiles(),
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster: 'default' } },
        ...(collect === undefined ? {} : { collect }),
        integrations: {},
      }).contents,
    ),
  });
  const store = fixture.store();
  try {
    const { tableDeclarations, errors } = await store.resourceDeclarations();
    expect([...errors.values()].flat()).toEqual([]);
    return Object.fromEntries(
      tableDeclarations
        .map(({ resource, table }) => [
          resource.replace('@frames/', ''),
          { managed: table.managed, retention: table.retention ?? null },
        ])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
  } finally {
    store.dispose();
  }
}

/** The enabled entries when Noemata owns the tables, with `retention` of each owned table. */
function declared(retention: (timeColumn: string) => unknown) {
  return Object.fromEntries(
    [
      ...Object.entries(OWNED).map(
        ([resource, timeColumn]) =>
          [resource, { managed: true, retention: retention(timeColumn) }] as const,
      ),
      ...READ.map((resource) => [resource, { managed: false, retention: null }] as const),
    ].sort(([a], [b]) => a.localeCompare(b)),
  );
}

it('declares the collector tables when Noemata owns them, and no table when the collector does', async () => {
  const [unset, noemata, retained, collector] = await Promise.all([
    collectorTables(undefined),
    collectorTables({ schema: { owner: 'noemata' } }),
    collectorTables({ schema: { owner: 'noemata', default_retention: '7d' } }),
    collectorTables({ schema: { owner: 'collector' } }),
  ]);

  expect({ unset, noemata, retained, collector }).toEqual({
    unset: declared(() => null),
    noemata: declared(() => null),
    retained: declared((column) => ({ column, keep: '7d' })),
    collector: {},
  });
});
