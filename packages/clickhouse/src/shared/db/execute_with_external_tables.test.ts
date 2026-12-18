import { tableFromArrays, tableToIPC } from '@uwdata/flechette';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';
import { ARROW_STREAM_SETTINGS } from './result_transport.ts';

/** A connection whose transport is the global `fetch` at call time, which the tests stub. */
const CONNECTION = {
  url: new URL('http://127.0.0.1:8123'),
  fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
};

describe('executeWithExternalTables — HTTP transport', () => {
  it('rejects a pre-aborted request before calling fetch', async () => {
    const reason = new Error('request cancelled');
    const transport = vi.fn<typeof fetch>();
    await expect(
      executeWithExternalTables(
        { query: 'SELECT * FROM ext', signal: AbortSignal.abort(reason) },
        [],
        { ...CONNECTION, fetch: transport },
        { executed: 'SELECT * FROM ext' },
        { work: { kind: 'panel' } },
      ),
    ).rejects.toBe(reason);
    expect(transport).not.toHaveBeenCalled();
  });

  it('preserves the database error code as the HTTP error cause', async ({ onTestFinished }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('Code: 33. DB::Exception: Cannot read all data. (CANNOT_READ_ALL_DATA)', {
            status: 500,
          }),
      ),
    );
    await expect(
      executeWithExternalTables(
        { query: 'SELECT * FROM ext', signal: lifetime.signal },
        [],
        CONNECTION,
        { executed: 'SELECT * FROM ext' },
        { work: { kind: 'panel' } },
      ),
    ).rejects.toMatchObject({
      cause: { name: 'ClickHouseServerError', code: '33', type: 'CANNOT_READ_ALL_DATA' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends through the connection's transport, such as the browser channel's", async () => {
    const ipcBytes = tableToIPC(tableFromArrays({ n: [1] }), { format: 'stream' })!;
    const transport = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(ipcBytes.buffer as ArrayBuffer, { status: 200 }),
    );
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);

    await executeWithExternalTables(
      { query: 'SELECT * FROM ext', signal: new AbortController().signal },
      [dataTableToClickHouseExternal('ext', Table.fromArrays({ id: [1] }))],
      { url: new URL('http://127.0.0.1:8123'), fetch: transport },
      { executed: 'SELECT * FROM ext' },
      { work: { kind: 'panel' } },
    );

    expect([transport.mock.calls.length, globalFetch.mock.calls.length]).toEqual([1, 0]);
  });

  it('serializes clickhouse_settings as URL parameters (booleans as 1/0)', async () => {
    const ipcBytes = tableToIPC(tableFromArrays({ n: [1] }), { format: 'stream' })!;
    const fetchMock = vi.fn(
      async (_input: string | URL) => new Response(ipcBytes.buffer as ArrayBuffer, { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeWithExternalTables(
      {
        query: 'SELECT * FROM ext',
        clickhouse_settings: { max_threads: 2, use_skip_indexes: false, skipped: undefined },
        signal: new AbortController().signal,
      },
      [dataTableToClickHouseExternal('ext', Table.fromArrays({ id: [1] }))],
      CONNECTION,
      { executed: 'SELECT * FROM ext' },
      { work: { kind: 'panel' } },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.searchParams.get('max_threads')).toBe('2');
    expect(url.searchParams.get('use_skip_indexes')).toBe('0');
    expect(url.searchParams.has('skipped')).toBe(false);
  });

  it('sends the connection database as a URL parameter', async () => {
    const ipcBytes = tableToIPC(tableFromArrays({ n: [1] }), { format: 'stream' })!;
    const fetchMock = vi.fn(
      async (_input: string | URL, _init?: RequestInit) =>
        new Response(ipcBytes.buffer as ArrayBuffer, { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeWithExternalTables(
      { query: 'SELECT * FROM ext', signal: new AbortController().signal },
      [dataTableToClickHouseExternal('ext', Table.fromArrays({ id: [1] }))],
      { ...CONNECTION, database: 'scratch' },
      { executed: 'SELECT * FROM ext' },
      { work: { kind: 'panel' } },
    );

    const [url, init] = fetchMock.mock.calls[0]!;
    expect({
      url: new URL(url).searchParams.get('database'),
      body: (init?.body as FormData).has('database'),
    }).toEqual({ url: 'scratch', body: false });
  });

  it('requests unframed Arrow and leaves the result coding to the connection', async () => {
    // `ClickHouseConnection.fetch` on the server and the proxy relay in the
    // browser set the coding from `db.clickhouse.compression`.
    const ipcBytes = tableToIPC(tableFromArrays({ n: [1] }), { format: 'stream' })!;
    const fetchMock = vi.fn(
      async (_input: string | URL, _init?: RequestInit) =>
        new Response(ipcBytes.buffer as ArrayBuffer, { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeWithExternalTables(
      { query: 'SELECT * FROM ext', signal: new AbortController().signal },
      [dataTableToClickHouseExternal('ext', Table.fromArrays({ id: [1] }))],
      CONNECTION,
      { executed: 'SELECT * FROM ext' },
      { work: { kind: 'panel' } },
    );

    const [url, init] = fetchMock.mock.calls[0]!;
    expect({
      acceptEncoding: (init?.headers as Record<string, string>)['accept-encoding'],
      httpCompression: new URL(url).searchParams.get('enable_http_compression'),
      arrowCompression: new URL(url).searchParams.get('output_format_arrow_compression_method'),
    }).toEqual({
      acceptEncoding: undefined,
      httpCompression: null,
      arrowCompression: ARROW_STREAM_SETTINGS.output_format_arrow_compression_method,
    });
  });
});
