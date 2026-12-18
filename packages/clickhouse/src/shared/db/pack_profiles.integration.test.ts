import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createCollectorTables } from '../testing/collector_tables.ts';
import { createTestClient } from '../testing/test_client.ts';
import { uniqueTestPrefix } from '../testing/unique_test_prefix.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const view = new URL(
  '../../../../../packages/integrations/opentelemetry/frames/views/profiles.frame.json',
  import.meta.url,
);
const profileTemplates = new URL(
  '../../../../../packages/integrations/opentelemetry/frames/tabs/profile.templates.json',
  import.meta.url,
);
const start = Date.UTC(2026, 0, 1);
const lifetime = new AbortController();
const database = uniqueTestPrefix('pack_profiles');
let client: ClickHouseClientLike;
let instance: ViewInstanceNode;

/** The on-CPU period of the eBPF profiler at its default 20 Hz, in nanoseconds. */
const EBPF_PERIOD = 50_000_000;
/** The on-CPU period of a Go pprof CPU profile at 100 Hz, in nanoseconds. */
const PPROF_PERIOD = 10_000_000;

/** A stack frame represented in the exporter's parallel frame arrays. */
interface Frame {
  address: number;
  name: string;
  file: string;
  line: number;
  mapping: string;
}

/** A named frame. The profiler reports mapping files by base name. */
const symbolized = (name: string, line: number): Frame => ({
  address: 0x400000 + line,
  name,
  file: `${name}.go`,
  line,
  mapping: 'checkout',
});
const native = (address: number): Frame => ({
  address,
  name: '',
  file: '',
  line: 0,
  mapping: 'libc.so.6',
});
/** An interpreted frame the profiler could not name: no name, mapping, or address. */
const unnamed: Frame = { address: 0, name: '', file: '', line: 0, mapping: '' };

/**
 * Returns a row with the exporter's insert columns and leaf-first frame data.
 * An eBPF on-CPU row has an empty `values` array and one timestamp per
 * occurrence.
 */
function row(options: {
  sampleType: string;
  sampleUnit: string;
  periodType: string;
  period: number;
  stackHash: number;
  frames: readonly Frame[];
  values: readonly number[];
  timestamps: number;
  /** Defaults to `checkout`, whose pod is `checkout-0`. */
  service?: string;
}) {
  const service = options.service ?? 'checkout';
  const nanos = BigInt(start) * 1_000_000n;
  return {
    Timestamp: new Date(start).toISOString().replace('T', ' ').replace('Z', ''),
    ProfileId: '',
    SampleType: options.sampleType,
    SampleUnit: options.sampleUnit,
    ServiceName: service,
    ResourceAttributes: {
      'k8s.cluster.name': 'demo',
      'k8s.namespace.name': 'shop',
      'k8s.pod.name': `${service}-0`,
      'host.name': 'node-a',
    },
    ScopeName: 'go.opentelemetry.io/ebpf-profiler',
    ScopeVersion: 'v0.0.0',
    ProfileAttributes: {},
    SampleAttributes: { 'thread.name': 'checkout' },
    StackHash: options.stackHash,
    Addresses: options.frames.map((frame) => frame.address),
    FunctionNames: options.frames.map((frame) => frame.name),
    FileNames: options.frames.map((frame) => frame.file),
    LineNumbers: options.frames.map((frame) => frame.line),
    MappingFileNames: options.frames.map((frame) => frame.mapping),
    Values: options.values,
    TimestampsUnixNano: Array.from({ length: options.timestamps }, (_, i) =>
      String(nanos + BigInt(i) * BigInt(options.period)),
    ),
    DurationNano: 5_000_000_000,
    Period: options.period,
    PeriodType: options.periodType,
    PeriodUnit: 'nanoseconds',
    TraceId: '',
    SpanId: '',
  };
}

const ebpf = (stackHash: number, frames: readonly Frame[], timestamps: number, service?: string) =>
  row({
    service,
    sampleType: 'samples',
    sampleUnit: 'count',
    periodType: 'cpu',
    period: EBPF_PERIOD,
    stackHash,
    frames,
    values: [],
    timestamps,
  });

beforeAll(async () => {
  client = createTestClient();
  await client.command({ query: `CREATE DATABASE ${database}`, abort_signal: lifetime.signal });
  await createCollectorTables(client, {
    database,
    owner: null,
    engine: 'MergeTree',
    tables: ['otel_profiles'],
    signal: lifetime.signal,
  });
  const document = MergedDocument.fromText(
    frameDocumentKind,
    readFileSync(view, 'utf8').replaceAll('"otel_profiles"', `"${database}.otel_profiles"`),
    { path: '@frames/@opentelemetry/views/profiles.frame.json', cached: testInterning.cached },
  );
  const views = new FrameViews(async (ref) => {
    throw new Error(`Unexpected import: ${ref}`);
  }, clickhouseViewDialect);
  instance = unroutedInstance((await views.view(document)).parameterize(UNSCOPED));
  await client.insert({
    table: `${database}.otel_profiles`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [
      ebpf(1, [symbolized('crc32', 12), symbolized('main', 3)], 3),
      row({
        sampleType: 'samples',
        sampleUnit: 'count',
        periodType: 'cpu',
        period: PPROF_PERIOD,
        stackHash: 2,
        frames: [symbolized('encode', 40), symbolized('handle', 21), symbolized('main', 3)],
        values: [5],
        timestamps: 0,
      }),
      // The exporter's StackHash covers names and files only, so two
      // unsymbolized stacks of equal depth share it.
      ebpf(3, [native(0x29d90), native(0x1f00)], 1),
      ebpf(3, [native(0x2a010), native(0x1f00)], 2),
      ebpf(4, [unnamed, symbolized('main', 3)], 4),
      // The same stack in a second service: its nodes belong to no single service or pod.
      ebpf(1, [symbolized('crc32', 12), symbolized('main', 3)], 2, 'payment'),
      // The exporter writes a sample without locations as a stack with no frames.
      ebpf(5, [], 1, 'idle'),
      row({
        sampleType: 'off_cpu',
        sampleUnit: 'nanoseconds',
        periodType: 'off_cpu',
        period: 1,
        stackHash: 1,
        frames: [symbolized('crc32', 12), symbolized('main', 3)],
        values: [7_000_000],
        timestamps: 1,
      }),
    ],
  });
});

afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await client.close();
});

it('returns one row per stack with leaf-first frame labels and the summed sample value', async () => {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      instance,
      structuredQueryToNode({
        from: 'profiles',
        where: "ServiceName = 'checkout' AND IsOnCpu",
        select: ['FrameLabels', 'ProfileValue', 'CpuTimeSeconds'],
        group_by: 'StackId',
        order_by: { by: { ProfileValue: 'desc' } },
      }),
      { timerange: { start: start - 86_400_000, end: start + 86_400_000 } },
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });

  expect(await response.json()).toEqual([
    { FrameLabels: ['encode', 'handle', 'main'], ProfileValue: 5, CpuTimeSeconds: 0.05 },
    { FrameLabels: ['[unknown]', 'main'], ProfileValue: 4, CpuTimeSeconds: 0.2 },
    { FrameLabels: ['crc32', 'main'], ProfileValue: 3, CpuTimeSeconds: 0.15 },
    {
      FrameLabels: ['libc.so.6 0x02a010', 'libc.so.6 0x1f00'],
      ProfileValue: 2,
      CpuTimeSeconds: 0.1,
    },
    {
      FrameLabels: ['libc.so.6 0x029d90', 'libc.so.6 0x1f00'],
      ProfileValue: 1,
      CpuTimeSeconds: 0.05,
    },
  ]);
});

it('merges each run of unnamed frames from one binary into one frame', async () => {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      instance,
      structuredQueryToNode({
        from: 'profiles',
        where: "ServiceName = 'checkout' AND IsOnCpu",
        select: ['MergedFrameLabels', 'MergedFrameFiles', 'MergedFrameBinaries', 'ProfileValue'],
        group_by: 'StackId',
        order_by: { by: { ProfileValue: 'desc' } },
      }),
      { timerange: { start: start - 86_400_000, end: start + 86_400_000 } },
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });

  expect(await response.json()).toEqual([
    {
      MergedFrameLabels: ['encode', 'handle', 'main'],
      MergedFrameFiles: ['encode.go', 'handle.go', 'main.go'],
      MergedFrameBinaries: ['checkout', 'checkout', 'checkout'],
      ProfileValue: 5,
    },
    {
      MergedFrameLabels: ['[unknown]', 'main'],
      MergedFrameFiles: ['', 'main.go'],
      MergedFrameBinaries: ['', 'checkout'],
      ProfileValue: 4,
    },
    {
      MergedFrameLabels: ['crc32', 'main'],
      MergedFrameFiles: ['crc32.go', 'main.go'],
      MergedFrameBinaries: ['checkout', 'checkout'],
      ProfileValue: 3,
    },
    {
      MergedFrameLabels: ['libc.so.6 (unresolved)'],
      MergedFrameFiles: [''],
      MergedFrameBinaries: ['libc.so.6'],
      ProfileValue: 2,
    },
    {
      MergedFrameLabels: ['libc.so.6 (unresolved)'],
      MergedFrameFiles: [''],
      MergedFrameBinaries: ['libc.so.6'],
      ProfileValue: 1,
    },
  ]);
});

it('returns empty merged frame columns for a stack with no frames', async () => {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      instance,
      structuredQueryToNode({
        from: 'profiles',
        where: "ServiceName = 'idle' AND IsOnCpu",
        select: ['MergedFrameLabels', 'MergedFrameFiles', 'MergedFrameBinaries', 'ProfileValue'],
        group_by: 'StackId',
      }),
      { timerange: { start: start - 86_400_000, end: start + 86_400_000 } },
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });

  expect(await response.json()).toEqual([
    { MergedFrameLabels: [], MergedFrameFiles: [], MergedFrameBinaries: [], ProfileValue: 1 },
  ]);
});

/**
 * The fold of the pack's Profile tab (`tabs/profile.templates.json`), which
 * `@block/flamegraph` reads: one row per call-tree node, weighted by on-CPU
 * time. A node is named by the running sum of the position-salted hashes of
 * its root-first labels, and the trim total is a window sum, so the per-stack
 * step runs once.
 */
const profileTab = JSON.parse(readFileSync(profileTemplates, 'utf8')) as {
  templates: {
    expressions: Record<
      'profile_nodes' | 'profile_nodes_by_service',
      { reference: { '@expr/query': string } }
    >;
    blocks: {
      frame_detail: {
        reference: {
          '@block/context': { extend: { frame_entities: { '@expr/query': string } } };
        };
      };
    };
  };
};
const FOLD = profileTab.templates.expressions.profile_nodes.reference['@expr/query'];
/** The fold of host and pod pages, which also returns the service of a node whose stacks share one. */
const FOLD_BY_SERVICE =
  profileTab.templates.expressions.profile_nodes_by_service.reference['@expr/query'];
/** The query of the frame drawer: the entities whose stacks pass through one node. */
const FRAME_ENTITIES =
  profileTab.templates.blocks.frame_detail.reference['@block/context'].extend.frame_entities[
    '@expr/query'
  ];

interface FoldNode {
  node_id: string;
  parent_id: string | null;
  label: string;
  frame_kind: string;
  value: number;
  self: number;
  /** Returned by {@link FOLD_BY_SERVICE} only. */
  service?: string;
}

/** The nodes of `fold`, one line each, with the service when the fold returns one. */
async function foldLines(fold: string): Promise<string[]> {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, fold), {
      timerange: { start: start - 86_400_000, end: start + 86_400_000 },
    }),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const nodes = await response.json<FoldNode>();
  const labels = new Map(nodes.map((node) => [node.node_id, node.label]));
  return nodes
    .map((node) => {
      const path = `${node.parent_id === null ? '' : `${labels.get(node.parent_id)} > `}${node.label}`;
      const service = node.service === undefined ? '' : `, ${node.service || 'shared'}`;
      return `${path} [${node.frame_kind}]: ${node.value.toFixed(2)} s (self ${node.self.toFixed(2)} s)${service}`;
    })
    .sort();
}

it('folds the on-CPU stacks into one row per call-tree node for the Profile tab', async () => {
  expect(await foldLines(FOLD)).toEqual([
    'handle > encode [symbolized]: 0.05 s (self 0.05 s)',
    'libc.so.6 (unresolved) [unsymbolized]: 0.15 s (self 0.15 s)',
    'main > [unknown] [unsymbolized]: 0.20 s (self 0.20 s)',
    'main > crc32 [symbolized]: 0.25 s (self 0.25 s)',
    'main > handle [symbolized]: 0.05 s (self 0.00 s)',
    'main [symbolized]: 0.50 s (self 0.00 s)',
  ]);
});

it('names the service of a node whose stacks all come from one service', async () => {
  expect(await foldLines(FOLD_BY_SERVICE)).toEqual([
    'handle > encode [symbolized]: 0.05 s (self 0.05 s), checkout',
    'libc.so.6 (unresolved) [unsymbolized]: 0.15 s (self 0.15 s), checkout',
    'main > [unknown] [unsymbolized]: 0.20 s (self 0.20 s), checkout',
    'main > crc32 [symbolized]: 0.25 s (self 0.25 s), shared',
    'main > handle [symbolized]: 0.05 s (self 0.00 s), checkout',
    'main [symbolized]: 0.50 s (self 0.00 s), shared',
  ]);
});

it('lists the entities whose stacks pass through one node for the frame drawer', async () => {
  // The id of the root node `main`, read as text: a 64-bit id loses digits as a JSON number.
  const id = await client.query({
    query: "SELECT toString(cityHash64(1, 'main')) AS node_id",
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const [main] = await id.json<{ node_id: string }>();
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      instance,
      clickhouseDialect.parseOrThrow(q.uncached, FRAME_ENTITIES),
      { timerange: { start: start - 86_400_000, end: start + 86_400_000 } },
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: { ...compiled.parameters, node_id: main!.node_id },
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const rows = await response.json<{
    service: string;
    host: string;
    pod_cluster: string;
    pod_namespace: string;
    pod: string;
    cpu_seconds: number;
  }>();

  expect(
    rows
      .map(
        (entity) =>
          `${entity.service} on ${entity.host}, ${entity.pod_cluster}/${entity.pod_namespace}/${entity.pod}: ${entity.cpu_seconds.toFixed(2)} s`,
      )
      .sort(),
  ).toEqual([
    'checkout on node-a, demo/shop/checkout-0: 0.40 s',
    'payment on node-a, demo/shop/payment-0: 0.10 s',
  ]);
});
