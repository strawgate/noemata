import { readFileSync } from 'node:fs';
import { createClient } from '@clickhouse/client';
import { withDeadline } from '@noemata/std/abort.ts';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { clickhouseResourceSQL } from '../db/resources/resource_sql.ts';
import { readDeclaredTableForms } from '../db/tables/declared_table_forms.ts';
import { createTableStatement, releaseTableStatement } from '../db/tables/table_ddl.ts';
import { TABLE_NAMES, type TableKey } from '../otel/table_names.ts';
import { memoryTableDDL } from './memory_table_ddl.ts';

/**
 * The resources files of the `@opentelemetry` pack whose `table` entries
 * declare the collector's tables. Each file is named by a literal URL, so a
 * change to one selects the tests that import this module.
 */
const DECLARATION_FILES = [
  new URL('../../../../integrations/opentelemetry/frames/tables.resources.json', import.meta.url),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/logs/tables.resources.json',
    import.meta.url,
  ),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/traces/tables.resources.json',
    import.meta.url,
  ),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/metrics_sum/tables.resources.json',
    import.meta.url,
  ),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/metrics_gauge/tables.resources.json',
    import.meta.url,
  ),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/metrics_histogram/tables.resources.json',
    import.meta.url,
  ),
  new URL(
    '../../../../integrations/opentelemetry/frames/views/profiles/tables.resources.json',
    import.meta.url,
  ),
];

/**
 * The tables the collector's exporter writes that {@link TABLE_NAMES} omits,
 * because `ClickHouseWriter` writes no rows to them. Tests create them from
 * their declarations and insert rows directly.
 */
const DECLARED_ONLY_TABLES = ['otel_profiles'] as const;

/** The name of a table the OpenTelemetry Collector's ClickHouse exporter writes. */
export type CollectorTable = (typeof TABLE_NAMES)[TableKey] | (typeof DECLARED_ONLY_TABLES)[number];

/** The tables the collector's exporter writes. */
export const COLLECTOR_TABLES: readonly CollectorTable[] = [
  ...Object.values(TABLE_NAMES),
  ...DECLARED_ONLY_TABLES,
];

/**
 * Returns the `@opentelemetry` pack's declaration of each collector table, by
 * table name. Each declaration is managed and has no retention: the pack
 * derives both fields from deployment settings, and a test table has neither
 * setting.
 */
function collectorTableDeclarations(): ReadonlyMap<CollectorTable, TableDeclaration> {
  const names = new Set<string>(COLLECTOR_TABLES);
  const declarations = new Map<CollectorTable, TableDeclaration>();
  for (const file of DECLARATION_FILES) {
    const { resources } = JSON.parse(readFileSync(file, 'utf8')) as ResourcesFileDefinition;
    for (const [key, entry] of Object.entries(resources)) {
      if ('table' in entry && names.has(key)) {
        // `managed` and `retention` are the entry's only expressions.
        const { managed: _managed, retention: _retention, ...literals } = entry.table;
        declarations.set(key as CollectorTable, { ...literals, managed: true });
      }
    }
  }
  const missing = COLLECTOR_TABLES.filter((table) => !declarations.has(table));
  if (missing.length > 0) {
    throw new Error(`The @opentelemetry pack declares no table ${missing.join(', ')}`);
  }
  return declarations;
}

export interface CollectorTablesOptions {
  /** The database the tables are created in, which exists. */
  database: string;
  /**
   * The deployment that the tables' owner comment names. `null` creates
   * tables without an owner comment, as the collector's exporter does.
   */
  owner: string | null;
  /**
   * `MergeTree` creates each table as publication does. `Memory` keeps the
   * columns and drops the keys, indexes, settings, and the owner comment.
   */
  engine: 'MergeTree' | 'Memory';
  /** The tables to create. */
  tables: readonly CollectorTable[];
  signal: AbortSignal;
}

/**
 * Creates the collector's tables in `options.database` from the
 * `@opentelemetry` pack's declarations, with the `CREATE TABLE` statement
 * that publication renders for a managed entry.
 */
export async function createCollectorTables(
  client: ClickHouseClientLike,
  options: CollectorTablesOptions,
): Promise<void> {
  const { database, owner, signal } = options;
  const sql = clickhouseResourceSQL(client);
  const declared = collectorTableDeclarations();
  const declarations = options.tables.map((table) => declared.get(table)!);
  const forms = await readDeclaredTableForms(sql, declarations, signal);
  await Promise.all(
    options.tables.map(async (name, i) => {
      const result = forms[i]!;
      const declaration = declarations[i]!;
      if ('refused' in result) {
        throw new Error(`ClickHouse refuses the declaration of ${name}: ${result.refused}`);
      }
      const table = `${database}.${name}`;
      const statement = createTableStatement({
        table,
        declaration,
        // The pack's entries declare the engine and the sort key.
        engine: declaration.engine!,
        forms: result.forms,
        sortingKey: result.forms.sortingKey!,
        // A table without an owner is created with a comment that the next statement clears.
        deployment: owner ?? database,
        replicated: false,
      });
      if (options.engine === 'Memory') {
        await sql.command(memoryTableDDL(statement.sql), signal);
        return;
      }
      await sql.command(statement.sql, signal);
      if (owner === null) {
        await sql.command(releaseTableStatement(table).sql, signal);
      }
    }),
  );
}

/** The time {@link createCollectorTablesAt} allows for creating the tables. */
const CREATE_TABLES_TIMEOUT_MS = 60_000;

/**
 * Creates the collector tables at `url` using {@link createCollectorTables}. The
 * function allows one minute for creation and is intended for scripts without
 * a client or a cancellation lifecycle.
 */
export async function createCollectorTablesAt(
  url: string,
  options: Omit<CollectorTablesOptions, 'signal'>,
): Promise<void> {
  const client = createClient({ url });
  try {
    await withDeadline(null, CREATE_TABLES_TIMEOUT_MS, (signal) =>
      createCollectorTables(client, { ...options, signal }),
    );
  } finally {
    await client.close();
  }
}
