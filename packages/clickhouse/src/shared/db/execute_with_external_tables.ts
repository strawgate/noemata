import { Table } from '@noemata/table/table.ts';
import {
  databaseSource,
  type TableSource,
  type TransportProvenance,
} from '@noemata/table/table_source.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import { dbStatementTags } from '@noemata/telemetry';
import { ClickHouseServerError } from '../clickhouse_errors.ts';
import { withArrowStreamFormat, withArrowStreamSettings } from './result_transport.ts';
import type { ClickHouseRequest } from './clickhouse_request.ts';
import type { ClickHouseConnection } from './create_clickhouse_db_runtime.ts';
import type { ClickHouseExternalTable } from './clickhouse_external_table.ts';

/**
 * Provenance the caller supplies so the result table can be stamped with
 * its {@link Table.source}: the user SQL, the executed SQL, and the
 * provenance of the external/input tables the query ran against. The
 * dispatched parameters are read from the request.
 */
export interface ExternalQueryProvenance {
  text?: string;
  executed: string;
  inputs?: ReadonlyMap<string, TableSource>;
}

/** What the caller's span wants to know about the transport, and the work the statement is tagged as. */
export interface ExternalQueryTelemetry {
  work: DBWork;
  /** Called with the decoded response body size. */
  onBytes?: (bytes: number) => void;
  /** Called with the uploaded external-table bytes plus the statement text, before sending. */
  onRequestBytes?: (bytes: number) => void;
}

/**
 * Execute a request with external tables.
 *
 * Routes through {@link ClickHouseConnection.externalTablesExecutor} when
 * one is configured (e.g. by integration tests against in-process chDB).
 * Otherwise falls back to the default HTTP transport: raw
 * `multipart/form-data` POST, bypassing `@clickhouse/client` because the
 * client itself does not support the external data API. See:
 * https://clickhouse.com/docs/engines/table-engines/special/external-data
 *
 * Unconditional: sharing and replaying these calls is the caller's job (the
 * driver's `send` runs this under the engine's query cache, keyed on the
 * tables' identity tokens), so `signal` here is whatever that layer supplies
 * and aborts the HTTP request directly.
 *
 * The POST goes to {@link ClickHouseConnection.url}, which in the browser is
 * the server's ClickHouse proxy route rather than ClickHouse itself — so this
 * path carries no DB credentials there either.
 */
export async function executeWithExternalTables(
  request: ClickHouseRequest,
  externalTables: ClickHouseExternalTable[],
  connection: ClickHouseConnection,
  provenance: ExternalQueryProvenance,
  telemetry: ExternalQueryTelemetry,
): Promise<Table> {
  request.signal.throwIfAborted();
  if (connection.externalTablesExecutor) {
    const table = await connection.externalTablesExecutor.execute(
      request,
      externalTables,
      connection,
    );
    // The pluggable executor (e.g. chDB in tests) reports no transport.
    return table.withSource(buildSource(request, provenance, undefined));
  }
  return executeViaHTTP(request, externalTables, connection, provenance, telemetry);
}

/** Stamp the `database` provenance onto an external-tables result. */
function buildSource(
  request: ClickHouseRequest,
  provenance: ExternalQueryProvenance,
  transport: TransportProvenance | undefined,
): TableSource {
  return databaseSource({
    text: provenance.text,
    executed: provenance.executed,
    parameters: request.query_params,
    transport,
    inputs: provenance.inputs,
  });
}

async function executeViaHTTP(
  request: ClickHouseRequest,
  externalTables: ClickHouseExternalTable[],
  connection: ClickHouseConnection,
  provenance: ExternalQueryProvenance,
  telemetry: ExternalQueryTelemetry,
): Promise<Table> {
  const sql = withArrowStreamFormat(request.query ?? '');

  const url = new URL(connection.url);
  const tags = dbStatementTags(telemetry.work);
  url.searchParams.set('query_id', tags.queryId);
  url.searchParams.set('log_comment', tags.logComment);
  // ClickHouse reads `database` and settings from the URL before it parses the
  // multipart body, so a `database` form field would be ignored and the query
  // would run against `default`.
  if (connection.database) {
    url.searchParams.set('database', connection.database);
  }
  // Booleans serialize as `1`/`0`, matching `@clickhouse/client`'s own
  // settings formatter.
  for (const [key, value] of Object.entries(withArrowStreamSettings(request.clickhouse_settings))) {
    if (value === undefined) {
      continue;
    }
    url.searchParams.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  }
  const formData = new FormData();

  formData.append('query', sql);

  if (request.query_params) {
    for (const [key, value] of Object.entries(request.query_params)) {
      formData.append(`param_${key}`, String(value));
    }
  }

  // Declare ArrowStream format and structure for each external table.
  // Even though ArrowStream is self-describing, the CH external data API
  // requires _structure or _types to be provided.
  for (const table of externalTables) {
    formData.append(`${table.name}_format`, 'ArrowStream');
    formData.append(`${table.name}_structure`, table.structure);
  }

  let uploaded = new TextEncoder().encode(sql).byteLength;
  for (const table of externalTables) {
    formData.append(table.name, new Blob([table.data.buffer as ArrayBuffer]));
    uploaded += table.data.byteLength;
  }
  telemetry.onRequestBytes?.(uploaded);

  // This raw `fetch` bypasses `@clickhouse/client` and Node's auto-instrumented
  // HTTP client, so add the trace and query-kind headers explicitly. The result
  // coding comes from `connection.fetch` on the server and from the proxy relay
  // in the browser (`db.clickhouse.compression`).
  const requestHeaders = tags.headers;
  // Called unbound, because a browser's `fetch` refuses to run with the connection as `this`.
  const send = connection.fetch;
  const response = await send(url.toString(), {
    method: 'POST',
    body: formData,
    signal: request.signal,
    headers: requestHeaders,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`ClickHouse external data query failed (${response.status}): ${errorText}`, {
      cause: ClickHouseServerError.parse(errorText),
    });
  }

  const buffer = await response.arrayBuffer();
  telemetry.onBytes?.(buffer.byteLength);

  return Table.fromArrowIPC(buffer).withSource(
    buildSource(request, provenance, {
      requestHeaders,
      responseHeaders: Object.fromEntries(response.headers),
      queryId: response.headers.get('x-clickhouse-query-id') ?? undefined,
    }),
  );
}
