import { DEFAULT_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import type {
  FramesIntegrationContext,
  IntegrationDataset,
  SyntheticSpanKind,
  SyntheticSpanStatus,
  TelemetryConventions,
  TelemetryDataset,
  TelemetryTableKey,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { DEFAULT_DEPLOYMENT_NAME } from '@noemata/app-config/config/app/deployment_config.ts';
import { mimesis } from '@noemata/mimesis';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { NO_RESOURCE_LEDGER } from '../../shared/db/resources/resource_ledger_store.ts';
import { createClickHouseDBEngine } from '../../shared/db/create_clickhouse_db_runtime.ts';
import type { InsertClient } from '../../shared/otel/client.ts';
import { TABLE_NAMES } from '../../shared/otel/table_names.ts';
import { ClickHouseWriter } from '../../shared/otel/writer.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../../shared/testing/test_client.ts';
import { COLLECTOR_TABLES, createCollectorTables } from '../../shared/testing/collector_tables.ts';
import { clickhouseClientInsertClient } from '../otel/insert_client.ts';
import { datasetToEnvelopes } from './dataset_to_envelopes.ts';

const logger = new ServerLoggerProvider().get();

/**
 * How the ClickHouse OTLP sink (Mimesis + the RowBinary writer) stores the
 * neutral telemetry: title-cased status/kind strings and nanosecond durations.
 */
const STATUS_CODE: Record<SyntheticSpanStatus, string> = {
  ok: 'Ok',
  error: 'Error',
  unset: 'Unset',
};

const SPAN_KIND: Record<SyntheticSpanKind, string> = {
  server: 'Server',
  client: 'Client',
  internal: 'Internal',
  producer: 'Producer',
  consumer: 'Consumer',
};

const conventions: TelemetryConventions = {
  statusCode: (status) => STATUS_CODE[status],
  spanKind: (kind) => SPAN_KIND[kind],
  durationValue: (durationMs) => durationMs * 1_000_000,
  // Mimesis stores the OTLP severity text verbatim (uppercase).
  logSeverity: (severity) => severity,
};

function uniqueId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** The engine used for the collector tables in each test dataset. */
export type OtelTableEngine = 'MergeTree' | 'Memory';

export interface ClickHouseFramesDBOptions {
  engine: OtelTableEngine;
}

/**
 * Concrete {@link FramesIntegrationContext} backed by an in-process chDB
 * ClickHouse. One connection/engine is shared; each {@link IntegrationDataset}
 * is an isolated database with the collector's tables, created from the
 * `@opentelemetry` pack's declarations and ingested via Mimesis. This is the
 * injection point the DB-agnostic Frames suite consumes.
 */
export async function createClickHouseFramesDB(
  options: ClickHouseFramesDBOptions,
): Promise<FramesIntegrationContext> {
  const sessionId = `frames-it-${uniqueId()}`;
  const client = createTestClient({ sessionId });
  // Aborted when the context is disposed.
  const lifetime = new AbortController();
  const insertClient: InsertClient = clickhouseClientInsertClient(client);
  const engine = createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    querySettings: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: DEFAULT_CLICKHOUSE_CLUSTER,
    dispatch: createTestDispatch(client),
    connection: createTestConnection({ sessionId }),
    logger,
    deployment: DEFAULT_DEPLOYMENT_NAME,
    // Integration datasets install no resources.
    ledger: NO_RESOURCE_LEDGER,
  });

  return {
    engine,
    conventions,
    async createDataset(): Promise<IntegrationDataset> {
      const database = `frames_it_ds_${uniqueId()}`;
      await client.command({ query: `CREATE DATABASE ${database}` });
      await createCollectorTables(client, {
        database,
        owner: DEFAULT_DEPLOYMENT_NAME,
        engine: options.engine,
        tables: COLLECTOR_TABLES,
        signal: lifetime.signal,
      });
      const writer = new ClickHouseWriter({ client: insertClient, database });
      // One generator per dataset so ids stay unique across repeated ingests.
      const generator = mimesis({ seed: 1 });
      return {
        tableName(key: TelemetryTableKey): string {
          return `${database}.${TABLE_NAMES[key]}`;
        },
        async ingest(dataset: TelemetryDataset): Promise<void> {
          await writer.write(datasetToEnvelopes(dataset, generator), { signal: null });
        },
        async dispose(): Promise<void> {
          await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
        },
      };
    },
    async dispose(): Promise<void> {
      lifetime.abort();
      engine[Symbol.dispose]();
      await client.close();
    },
  };
}
