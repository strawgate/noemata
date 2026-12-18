import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yaml from 'yaml';
import type { ProjectCollectSignalsConfig } from '@noemata/project-config/collect/collect_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type * as LoadIntegrations from '../../integrations/load_integrations.ts';
import { withStandInDefinition } from '../../testing/stand_in_integration.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';

vi.mock('../../integrations/load_integrations.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof LoadIntegrations>();
  return {
    ...actual,
    loadProjectIntegrations: async (projectDir: string, installedIds: readonly string[]) => {
      const loaded = await actual.loadProjectIntegrations(projectDir, installedIds);
      const definitionOf = (id: string) =>
        loaded.integrations.find((entry) => entry.id === id)?.definition ?? {};
      return {
        ...loaded,
        integrations: withStandInDefinition(
          withStandInDefinition(loaded.integrations, 'codex', {
            ...definitionOf('codex'),
            probe: async () => ({ available: false }),
          }),
          'claude_code',
          { ...definitionOf('claude_code'), probe: async () => ({ available: true }) },
        ),
      };
    },
  };
});
import {
  assertPipelineProcessorsDefined,
  finalizeFilelogReceivers,
  injectBasePipelineProcessors,
  isUndefinedPipelineProcessorError,
  writeCollectorConfig,
} from './write_config.ts';

interface CollectorYAML {
  receivers: Record<string, unknown>;
  processors: Record<string, unknown>;
  exporters: Record<string, unknown>;
  extensions?: Record<string, unknown>;
  service: {
    extensions?: string[];
    telemetry: {
      resource?: { attributes: Array<{ name: string; value: string }> };
      logs: {
        level: string;
        processors?: Array<{
          batch?: { exporter: { otlp: { protocol: string; endpoint: string } } };
        }>;
      };
      metrics: {
        level?: string;
        readers?: Array<{
          periodic?: {
            interval: number;
            exporter: { otlp: { protocol: string; endpoint: string } };
          };
        }>;
      };
    };
    pipelines: Record<string, { receivers: string[]; processors: string[]; exporters: string[] }>;
  };
}

describe('writeCollectorConfig', () => {
  let root: string;
  let paths: ProjectPaths;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-collector-write-config-'));
    const collectorDir = path.join(root, 'config', 'collector');
    paths = {
      root,
      collector: {
        dir: collectorDir,
        configFile: path.join(collectorDir, 'collector.yml'),
        overridesDir: path.join(collectorDir, 'overrides'),
        overridesFile: path.join(collectorDir, 'overrides', 'zz-overrides.yml'),
        storageDir: path.join(root, '.data', 'collector', 'storage'),
      },
    } as ProjectPaths;
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  async function read(): Promise<CollectorYAML> {
    return yaml.parse(await fsp.readFile(paths.collector.configFile, 'utf-8')) as CollectorYAML;
  }

  const baseCollector: ProjectConfig = {
    collect: { collector: { binary: { version: '0.151.0', http_port: 4318, grpc_port: 4317 } } },
  };

  const baseDB: ProjectClickHouseConfig = {
    clickhouse: { binary: { http_port: 8123, native_port: 9000 } },
  };

  it('binds the OTLP receiver to loopback and configures no CORS', async () => {
    await writeCollectorConfig(paths, baseCollector, baseDB, 0);

    const config = await read();
    expect(config.receivers.otlp).toEqual({
      protocols: {
        grpc: { endpoint: '127.0.0.1:4317' },
        // No `cors`: the browser exports through the server's same-origin
        // `/internal/otlp` proxy, so allowing cross-origin exports here would
        // only let any page the user visits write into their database.
        http: { endpoint: '127.0.0.1:4318' },
      },
    });
  });

  it('scrapes managed ClickHouse once when no optional integrations are enabled', async () => {
    await writeCollectorConfig(paths, baseCollector, baseDB, 0);

    const config = await read();
    expect(Object.keys(config.service.pipelines).sort()).toEqual([
      'logs',
      'metrics',
      'metrics/clickhouse',
      'traces',
    ]);
    expect(config.receivers).toEqual({
      otlp: expect.any(Object),
      'prometheus/clickhouse': expect.any(Object),
    });
    expect(
      Object.values(config.service.pipelines).filter((pipeline) =>
        pipeline.receivers.includes('prometheus/clickhouse'),
      ),
    ).toHaveLength(1);
    // No filelog receivers, but the ClickHouse exporter's persistent sending
    // queue still needs the shared storage extension declared + enabled.
    expect(config.extensions).toHaveProperty('file_storage');
    expect(config.service.extensions).toEqual(['file_storage']);
    expect(
      config.exporters.clickhouse as {
        async_insert: boolean;
        timeout: string;
        sending_queue?: {
          num_consumers?: number;
          storage?: string;
          batch?: { min_size?: number; flush_timeout?: string };
        };
      },
    ).toMatchObject({
      async_insert: true,
      timeout: '60s',
      sending_queue: {
        num_consumers: 10,
        storage: 'file_storage',
        batch: { min_size: 5000, flush_timeout: '5s' },
      },
    });
    expect(config.processors).not.toHaveProperty('batch');
    // `system` first, so the OS hostname wins over anything `gcp` reports.
    expect(config.processors.resource_detection).toMatchObject({ detectors: ['system', 'gcp'] });
  });

  it('lets the exporter create the tables only when the collector owns the schema', async () => {
    const createSchema = async (collect: ProjectConfig['collect']) => {
      await writeCollectorConfig(paths, { collect }, baseDB, 0);
      return ((await read()).exporters.clickhouse as { create_schema: boolean }).create_schema;
    };
    const collector = baseCollector.collect!.collector;
    expect({
      unset: await createSchema({ collector }),
      noemata: await createSchema({ collector, schema: { noemata: {} } }),
      collector: await createSchema({ collector, schema: { collector: {} } }),
    }).toEqual({ unset: false, noemata: false, collector: true });
  });

  it('adds a profiles pipeline only when the project collects profiles', async () => {
    const pipelinesOf = async (signals: ProjectCollectSignalsConfig | undefined) => {
      await writeCollectorConfig(
        paths,
        { collect: { collector: { binary: {} }, ...(signals === undefined ? {} : { signals }) } },
        baseDB,
        0,
      );
      return (await read()).service.pipelines;
    };
    const [unset, off, on] = [
      await pipelinesOf(undefined),
      await pipelinesOf({ profiles: false }),
      await pipelinesOf({ profiles: true }),
    ];
    expect({ unset: unset.profiles, off: off.profiles, on: on.profiles }).toEqual({
      unset: undefined,
      off: undefined,
      on: {
        receivers: ['otlp'],
        processors: ['memory_limiter', 'resource_detection'],
        exporters: ['clickhouse'],
      },
    });
  });

  it('refuses to collect profiles with a collector older than 0.156.0', async () => {
    const write = (version: string) =>
      writeCollectorConfig(
        paths,
        { collect: { collector: { binary: { version } }, signals: { profiles: true } } },
        baseDB,
        0,
      );
    await expect(write('0.155.0')).rejects.toThrow(
      'collect.collector.binary.version: Collector 0.155.0 cannot export profiles to ClickHouse.',
    );
    await expect(write('0.156.0')).resolves.toBeUndefined();
    await expect(write('latest')).resolves.toBeUndefined();
  });

  it('exports into the collector database, or else the database the app reads', async () => {
    const exportDatabase = async (projectConfig: ProjectConfig) => {
      await writeCollectorConfig(
        paths,
        projectConfig,
        {
          clickhouse: { binary: { default_database: 'telemetry' } },
        },
        0,
      );
      return (await read()).exporters.clickhouse as { database: string };
    };
    expect({
      default: (await exportDatabase(baseCollector)).database,
      collector: (
        await exportDatabase({
          collect: {
            collector: { binary: { version: '0.151.0', database: 'telemetry_local' } },
            schema: { collector: {} },
          },
        })
      ).database,
    }).toEqual({ default: 'telemetry', collector: 'telemetry_local' });
  });

  it('rejects a collector database other than the app database when Noemata owns the schema', async () => {
    await expect(
      writeCollectorConfig(
        paths,
        { collect: { collector: { binary: { version: '0.151.0', database: 'telemetry_local' } } } },
        { clickhouse: { binary: { default_database: 'telemetry' } } },
        0,
      ),
    ).rejects.toThrow(
      'collect.collector.binary.database: The collector exports into "telemetry_local", and a deployment that owns the collector\'s tables creates them in "telemetry".',
    );
  });

  it('leaves external database collection to the deployment owner', async () => {
    await writeCollectorConfig(
      paths,
      baseCollector,
      {
        clickhouse: { external: { hosts: 'http://localhost:8123' } },
      },
      0,
    );
    const config = await read();
    expect(Object.keys(config.service.pipelines).sort()).toEqual(['logs', 'metrics', 'traces']);
    expect(config.receivers).toEqual({ otlp: expect.any(Object) });
  });

  it('pushes self-telemetry into ClickHouse via an OTLP reader targeting the OTLP receiver', async () => {
    const shifted: ProjectConfig = {
      collect: { collector: { binary: { version: '0.151.0', http_port: 4418, grpc_port: 4317 } } },
    };

    await writeCollectorConfig(paths, shifted, baseDB, 0);

    const config = await read();
    const periodic = config.service.telemetry.metrics.readers?.find((r) => r.periodic)?.periodic;
    expect(periodic?.exporter.otlp).toEqual({
      protocol: 'http/protobuf',
      endpoint: 'http://127.0.0.1:4418',
    });
    // Internal logs ride the same loop, and the resource carries the stable
    // per-worktree instance tag next to the SDK's per-boot instance id.
    const logBatch = config.service.telemetry.logs.processors?.find((p) => p.batch)?.batch;
    expect(logBatch?.exporter.otlp).toEqual({
      protocol: 'http/protobuf',
      endpoint: 'http://127.0.0.1:4418',
    });
    expect(config.service.telemetry.logs.level).toBe('info');
    expect(config.service.telemetry.resource).toEqual({
      attributes: [
        {
          name: 'noemata.collector.instance',
          value: '${env:NOEMATA_COLLECTOR_INSTANCE:-unknown}',
        },
      ],
    });
  });

  it('disables self-telemetry and log export outright when there is no ClickHouse exporter', async () => {
    // No `db` → the exporter is `debug`, so self-metrics have nowhere useful to
    // land. `level: none` keeps the default Prometheus endpoint on 8888 closed;
    // an empty `readers` list would be rejected at collector config load.
    await writeCollectorConfig(paths, baseCollector, undefined, 0);

    const config = await read();
    expect(config.exporters).toEqual({ debug: expect.any(Object) });
    expect(config.service.telemetry.metrics).toEqual({ level: 'none' });
    expect(config.service.telemetry.logs).toEqual({ level: 'info' });
  });

  it('merges Claude Code receivers and adds a per-integration log pipeline when enabled', async () => {
    // The wizard would have set this; we simulate by passing it directly.
    const collectWithClaude: ProjectConfig = {
      collect: baseCollector.collect,
      integrations: { installed: { claude_code: {} } },
    };

    await writeCollectorConfig(paths, collectWithClaude, baseDB, 0);

    const config = await read();
    const claudeLogsKey = 'logs/claude_code';
    expect(config.receivers).toHaveProperty('file_log/claude_code');
    // The filelog receiver is pointed at the shared storage extension, and
    // the extension is declared + enabled on the service. Polling is slowed
    // from upstream's 200ms default — see finalizeFilelogReceivers.
    const filelogReceiver = config.receivers['file_log/claude_code'] as {
      storage?: string;
      poll_interval?: string;
    };
    expect(filelogReceiver.storage).toBe('file_storage');
    expect(filelogReceiver.poll_interval).toBe('5s');
    expect(config.extensions).toHaveProperty('file_storage');
    expect(config.service.extensions).toEqual(['file_storage']);
    expect(config.service.pipelines[claudeLogsKey].receivers).toContain('file_log/claude_code');
    expect(config.service.pipelines[claudeLogsKey].processors).toEqual(
      expect.arrayContaining(['memory_limiter', 'resource_detection']),
    );
    expect(config.service.pipelines[claudeLogsKey].processors).not.toContain('batch');
    expect(config.service.pipelines[claudeLogsKey].exporters).toEqual(['clickhouse']);

    // The desktop service-name transform is spliced into the shared
    // metrics/logs/traces pipelines, after memory_limiter and before
    // resource_detection — so native OTLP from `claude-code-desktop` is
    // normalized before it reaches ClickHouse.
    expect(config.processors).toHaveProperty('transform/claude_code');
    for (const signal of ['metrics', 'logs', 'traces'] as const) {
      const procs = config.service.pipelines[signal].processors;
      expect(procs).toContain('transform/claude_code');
      expect(procs.indexOf('transform/claude_code')).toBeGreaterThan(
        procs.indexOf('memory_limiter'),
      );
      expect(procs.indexOf('transform/claude_code')).toBeLessThan(
        procs.indexOf('resource_detection'),
      );
    }
  });

  it('keeps component definitions without activating an unavailable integration', async () => {
    await writeCollectorConfig(
      paths,
      {
        collect: baseCollector.collect,
        integrations: { installed: { codex: {} } },
      },
      baseDB,
      0,
    );

    const config = await read();
    expect(config.receivers).toHaveProperty('file_log/codex');
    expect(config.processors).toHaveProperty('transform/codex_transcript');
    expect(config.service.pipelines).not.toHaveProperty('logs/codex');
  });

  it('skips the integration merge when the collector is external', async () => {
    const collectExternal: ProjectConfig = {
      collect: { collector: { external: { hosts: 'http://otel.example:4318' } } },
      integrations: { installed: { claude_code: {} } },
    };

    await writeCollectorConfig(paths, collectExternal, baseDB, 0);

    // External collector: no managed config written.
    await expect(fsp.stat(paths.collector.configFile)).rejects.toThrow();
  });

  it('uses IPv4 loopback for an external ClickHouse localhost URL, and exports as the instance identity', async () => {
    const externalDB: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://localhost:8123', native_port: 9000 } },
    };

    await writeCollectorConfig(paths, baseCollector, externalDB, 0);

    expect((await read()).exporters.clickhouse).toMatchObject({
      endpoint: 'tcp://127.0.0.1:9000?compress=lz4',
      username: '${env:NOEMATA_INSTANCE_IDENTITY_USERNAME}',
      password: '${env:NOEMATA_INSTANCE_IDENTITY_PASSWORD}',
    });
  });

  it('exports over TLS to an https ClickHouse, on port 9440 unless native_port is set', async () => {
    const exporters: Record<string, unknown> = {};
    for (const [name, external] of Object.entries({
      default_port: { hosts: 'https://abc.clickhouse.cloud:8443' },
      native_port: { hosts: 'https://abc.clickhouse.cloud:8443', native_port: 9441 },
    })) {
      await writeCollectorConfig(paths, baseCollector, { clickhouse: { external } }, 0);
      exporters[name] = (await read()).exporters.clickhouse;
    }

    expect(exporters).toMatchObject({
      default_port: { endpoint: 'tcp://abc.clickhouse.cloud:9440?compress=lz4&secure=true' },
      native_port: { endpoint: 'tcp://abc.clickhouse.cloud:9441?compress=lz4&secure=true' },
    });
  });
});

describe('finalizeFilelogReceivers', () => {
  it('defaults poll_interval, keeps a contributed one, wires storage, and leaves other receivers untouched', () => {
    const receivers: Record<string, unknown> = {
      otlp: { protocols: {} },
      'file_log/defaulted': { include: ['/tmp/a/*.log'] },
      'file_log/custom': { include: ['/tmp/b/*.log'], poll_interval: '500ms' },
      // The pre-0.149 spelling is deliberately not matched: one name for the
      // type, so a stale receiver key is a thing to fix rather than a second
      // spelling to remember.
      'filelog/legacy': { include: ['/tmp/c/*.log'] },
    };

    const keys = finalizeFilelogReceivers(receivers);

    expect(keys.sort()).toEqual(['file_log/custom', 'file_log/defaulted']);
    expect(receivers).toEqual({
      otlp: { protocols: {} },
      'file_log/defaulted': {
        include: ['/tmp/a/*.log'],
        poll_interval: '5s',
        storage: 'file_storage',
      },
      'file_log/custom': {
        include: ['/tmp/b/*.log'],
        poll_interval: '500ms',
        storage: 'file_storage',
      },
      'filelog/legacy': { include: ['/tmp/c/*.log'] },
    });
  });
});

describe('injectBasePipelineProcessors', () => {
  type Pipeline = { receivers?: string[]; processors?: string[]; exporters?: string[] };

  function basePipelines(): Record<string, Pipeline> {
    const shared = (): string[] => ['memory_limiter', 'resource_detection'];
    return {
      metrics: { receivers: ['otlp'], processors: shared(), exporters: ['clickhouse'] },
      logs: { receivers: ['otlp'], processors: shared(), exporters: ['clickhouse'] },
      traces: { receivers: ['otlp'], processors: shared(), exporters: ['clickhouse'] },
    };
  }

  it('splices contributed processors directly after memory_limiter on each named signal', () => {
    const pipelines = basePipelines();
    injectBasePipelineProcessors({
      pipelines,
      contributed: { metrics: ['transform/x'], traces: ['transform/x'] },
    });
    expect(pipelines.metrics.processors).toEqual([
      'memory_limiter',
      'transform/x',
      'resource_detection',
    ]);
    expect(pipelines.traces.processors).toEqual([
      'memory_limiter',
      'transform/x',
      'resource_detection',
    ]);
    // A signal not named in the contribution is left untouched.
    expect(pipelines.logs.processors).toEqual(['memory_limiter', 'resource_detection']);
  });

  it('keeps receivers and exporters intact and preserves multi-processor order', () => {
    const pipelines = basePipelines();
    injectBasePipelineProcessors({ pipelines, contributed: { metrics: ['a', 'b'] } });
    expect(pipelines.metrics.processors).toEqual([
      'memory_limiter',
      'a',
      'b',
      'resource_detection',
    ]);
    expect(pipelines.metrics.receivers).toEqual(['otlp']);
    expect(pipelines.metrics.exporters).toEqual(['clickhouse']);
  });

  it('is a no-op for undefined, empty, or zero-length contributions', () => {
    const pipelines = basePipelines();
    injectBasePipelineProcessors({ pipelines, contributed: undefined });
    injectBasePipelineProcessors({ pipelines, contributed: {} });
    injectBasePipelineProcessors({ pipelines, contributed: { metrics: [] } });
    expect(pipelines.metrics.processors).toEqual(['memory_limiter', 'resource_detection']);
  });

  it('falls back to the front of the list when memory_limiter is absent', () => {
    const pipelines: Record<string, Pipeline> = {
      metrics: { processors: ['resource_detection'] },
    };
    injectBasePipelineProcessors({ pipelines, contributed: { metrics: ['transform/x'] } });
    expect(pipelines.metrics.processors).toEqual(['transform/x', 'resource_detection']);
  });

  it('skips signals that are absent or carry no processors array (no throw)', () => {
    const pipelines: Record<string, Pipeline> = {
      metrics: { processors: ['memory_limiter'] },
      traces: { receivers: ['otlp'] },
    };
    injectBasePipelineProcessors({
      pipelines,
      contributed: { metrics: ['transform/x'], logs: ['transform/x'], traces: ['transform/x'] },
    });
    expect(pipelines.metrics.processors).toEqual(['memory_limiter', 'transform/x']);
    expect(pipelines.logs).toBeUndefined();
    expect(pipelines.traces.processors).toBeUndefined();
  });

  it('stacks injections from successive callers after memory_limiter', () => {
    const pipelines = basePipelines();
    injectBasePipelineProcessors({ pipelines, contributed: { metrics: ['first'] } });
    injectBasePipelineProcessors({ pipelines, contributed: { metrics: ['second'] } });
    // Each caller inserts at memory_limiter+1, so the later one lands ahead.
    expect(pipelines.metrics.processors).toEqual([
      'memory_limiter',
      'second',
      'first',
      'resource_detection',
    ]);
  });
});

describe('assertPipelineProcessorsDefined', () => {
  it('passes when every referenced processor is defined', () => {
    const pipelines = {
      metrics: { processors: ['memory_limiter', 'transform/x', 'batch'] },
      logs: { processors: ['memory_limiter'] },
    };
    expect(() =>
      assertPipelineProcessorsDefined(
        pipelines,
        new Set(['memory_limiter', 'transform/x', 'batch']),
      ),
    ).not.toThrow();
  });

  it('throws UndefinedPipelineProcessorError naming the pipeline + processor for a dangling reference', () => {
    const pipelines = { metrics: { processors: ['memory_limiter', 'transform/missing'] } };
    let thrown: unknown;
    try {
      assertPipelineProcessorsDefined(pipelines, new Set(['memory_limiter']));
    } catch (err) {
      thrown = err;
    }
    expect(isUndefinedPipelineProcessorError(thrown)).toBe(true);
    if (isUndefinedPipelineProcessorError(thrown)) {
      expect(thrown.pipeline).toBe('metrics');
      expect(thrown.processor).toBe('transform/missing');
    }
  });

  it('tolerates pipelines that carry no processors array', () => {
    const pipelines = { metrics: { receivers: ['otlp'] } };
    expect(() => assertPipelineProcessorsDefined(pipelines, new Set())).not.toThrow();
  });
});
