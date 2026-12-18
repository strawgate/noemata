import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yaml from 'yaml';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type * as LoadIntegrations from '../../integrations/load_integrations.ts';
import { withStandInDefinition } from '../../testing/stand_in_integration.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { NOEMATA_BIN_DIR } from '../process/bin_dir.ts';
import { DEFAULT_COLLECTOR_VERSION } from './defaults.ts';
import { PROFILES_FEATURE_GATE } from './profiles_signal.ts';

vi.mock('../../integrations/load_integrations.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof LoadIntegrations>();
  return {
    ...actual,
    loadProjectIntegrations: async (projectDir: string, installedIds: readonly string[]) => {
      const loaded = await actual.loadProjectIntegrations(projectDir, installedIds);
      const codex = loaded.integrations.find((entry) => entry.id === 'codex')?.definition ?? {};
      return {
        ...loaded,
        integrations: withStandInDefinition(loaded.integrations, 'codex', {
          ...codex,
          probe: async () => ({ available: false }),
        }),
      };
    },
  };
});

import { writeCollectorConfig } from './write_config.ts';

/** File exporter fields used by these tests. */
interface ExportedLogs {
  resourceLogs: { scopeLogs: { logRecords: { body: { stringValue: string } }[] }[] }[];
}

const execFileAsync = promisify(execFile);

const PINNED_BINARY = path.join(NOEMATA_BIN_DIR, `otelcol-contrib-${DEFAULT_COLLECTOR_VERSION}`);

/**
 * Run the generated `collector.yml` through the real collector's `validate`
 * subcommand. The YAML is string-built at runtime, so `pnpm all` cannot catch a
 * key otelcol rejects (e.g. an unsupported `service::telemetry` shape) — only
 * the binary can. Skipped when the pinned binary was never installed on this
 * machine (CI); any `noemata compose up` installs it.
 */
describe.skipIf(!existsSync(PINNED_BINARY))('otelcol validate on the generated config', () => {
  let root: string;
  let paths: ProjectPaths;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-collector-validate-'));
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

  async function validate(...flags: string[]): Promise<void> {
    // Success prints nothing; on a config error otelcol exits non-zero and
    // execFile rejects with the message in stderr, failing the assertion.
    await expect(
      execFileAsync(PINNED_BINARY, [
        'validate',
        `--config=${paths.collector.configFile}`,
        ...flags,
      ]),
    ).resolves.toBeTruthy();
  }

  it('accepts the ClickHouse config with self-telemetry metrics and log export', async () => {
    const collect: ProjectConfig = {
      collect: {
        collector: {
          binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
        },
      },
      integrations: {},
    };
    const db: ProjectClickHouseConfig = {
      clickhouse: { binary: { http_port: 8123, native_port: 9000 } },
    };

    await writeCollectorConfig(paths, collect, db, 0);
    await validate();
  });

  it('accepts the profiles pipeline with the feature gate', async () => {
    const config: ProjectConfig = {
      collect: {
        collector: { binary: { version: DEFAULT_COLLECTOR_VERSION } },
        signals: { profiles: true },
      },
      integrations: {},
    };

    await writeCollectorConfig(
      paths,
      config,
      { clickhouse: { binary: { http_port: 8123, native_port: 9000 } } },
      0,
    );
    await validate(PROFILES_FEATURE_GATE);
  });

  it('accepts the redaction transform statements', async (ctx) => {
    const collect: ProjectConfig = {
      collect: {
        collector: {
          binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
        },
      },
      integrations: { installed: { claude_code: { redact_content: true } } },
    };

    await writeCollectorConfig(paths, collect, undefined, 0);
    const emitted = await fsp.readFile(paths.collector.configFile, 'utf-8');
    // The integration only contributes on a host that has Claude Code, so
    // there is nothing to validate on one that doesn't — say so rather than
    // passing vacuously.
    if (!emitted.includes('transform/claude_code')) {
      ctx.skip();
    }
    // OTTL is parsed by the transform processor at startup, so `validate` is
    // the only thing that can catch a malformed allowlist pattern or a
    // function that does not exist in the pinned collector.
    expect(emitted).toContain('keep_keys');
    await validate();
  });

  it('accepts the Codex native and transcript normalization transforms', async (ctx) => {
    const collect: ProjectConfig = {
      collect: {
        collector: {
          binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
        },
      },
      integrations: { installed: { codex: {} } },
    };

    await writeCollectorConfig(paths, collect, undefined, 0);
    const emitted = await fsp.readFile(paths.collector.configFile, 'utf-8');
    if (!emitted.includes('transform/codex')) {
      ctx.skip();
    }
    expect(emitted).toContain('transform/codex_transcript');
    expect(emitted).toContain('session.id');
    await validate();
  });

  it('accepts the debug config with self-telemetry off', async () => {
    const collect: ProjectConfig = {
      collect: {
        collector: {
          binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
        },
      },
      integrations: {},
    };

    await writeCollectorConfig(paths, collect, undefined, 0);
    await validate();
  });

  it('accepts an unreferenced Codex receiver when Codex is unavailable', async () => {
    const collect: ProjectConfig = {
      collect: {
        collector: {
          binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
        },
      },
      integrations: { installed: { codex: {} } },
    };

    await writeCollectorConfig(paths, collect, undefined, 0);
    const emitted = await fsp.readFile(paths.collector.configFile, 'utf-8');
    expect(emitted).toContain('file_log/codex:');
    expect(emitted).not.toContain('logs/codex:');
    await validate();
  });

  it('removes credentials from Codex transcript Git remote URLs', async () => {
    await writeCollectorConfig(
      paths,
      {
        collect: {
          collector: {
            binary: { version: DEFAULT_COLLECTOR_VERSION, http_port: 4318, grpc_port: 4317 },
          },
        },
        integrations: { installed: { codex: {} } },
      },
      undefined,
      0,
    );
    const generated = yaml.parse(await fsp.readFile(paths.collector.configFile, 'utf-8')) as {
      processors: Record<string, unknown>;
    };
    const processor = 'transform/codex_transcript';
    const transcriptFile = path.join(root, 'rollout.jsonl');
    const outputFile = path.join(root, 'telemetry.jsonl');
    const remotes = {
      'https://user:TOKEN@git.example/acme/shop.git': 'https://git.example/acme/shop.git',
      'https://TOKEN@git.example/shop.git': 'https://git.example/shop.git',
      'https://user:TO@KEN@git.example/shop.git': 'https://git.example/shop.git',
      'https://git.example/acme/shop.git': 'https://git.example/acme/shop.git',
      'git@git.example:acme/shop.git': 'git@git.example:acme/shop.git',
    };
    const record = (type: string, payload: unknown) => `${JSON.stringify({ type, payload })}\n`;
    const message = { type: 'message', content: 'see https://user@git.example/docs' };
    await fsp.writeFile(
      transcriptFile,
      [
        ...Object.keys(remotes).map((repository_url) =>
          record('session_meta', { git: { repository_url, branch: 'main' } }),
        ),
        record('session_meta', { cwd: '/work' }),
        record('response_item', message),
      ].join(''),
    );
    await fsp.writeFile(
      paths.collector.configFile,
      yaml.stringify({
        receivers: {
          'file_log/test': {
            include: [transcriptFile],
            start_at: 'beginning',
            poll_interval: '50ms',
            operators: [{ type: 'json_parser' }],
          },
        },
        processors: { [processor]: generated.processors[processor] },
        exporters: { file: { path: outputFile } },
        service: {
          telemetry: { logs: { level: 'info' }, metrics: { level: 'none' } },
          pipelines: {
            logs: { receivers: ['file_log/test'], processors: [processor], exporters: ['file'] },
          },
        },
      }),
    );

    let stderr = '';
    const collector = spawn(PINNED_BINARY, [`--config=${paths.collector.configFile}`], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    collector.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<void>((resolve) => {
      collector.once('exit', () => resolve());
    });
    try {
      await expect
        .poll(async () => fsp.readFile(outputFile, 'utf-8').catch(() => stderr), {
          interval: 50,
          timeout: 10_000,
        })
        .toContain('/docs');
    } finally {
      if (collector.exitCode === null && collector.signalCode === null) {
        collector.kill('SIGTERM');
      }
      await exited;
    }

    const output = await fsp.readFile(outputFile, 'utf-8');
    expect(output).not.toContain('TOKEN');
    expect(output).not.toContain('KEN@');
    const bodies = output
      .trim()
      .split('\n')
      .flatMap((line) => (JSON.parse(line) as ExportedLogs).resourceLogs)
      .flatMap(({ scopeLogs }) => scopeLogs)
      .flatMap(({ logRecords }) => logRecords)
      .map(({ body }) => JSON.parse(body.stringValue) as { payload: unknown });
    expect(bodies.map(({ payload }) => payload)).toEqual([
      ...Object.values(remotes).map((repository_url) => ({
        git: { repository_url, branch: 'main' },
      })),
      { cwd: '/work' },
      message,
    ]);
    // Each URL is in the body and in the parsed payload.
    expect(output.split('https://git.example/acme/shop.git')).toHaveLength(5);
    expect(output.split('https://git.example/shop.git')).toHaveLength(5);
    expect(stderr).not.toContain('failed to execute statement');
  });

  it('parses a newline-terminated JSONL record larger than 1 MiB', async () => {
    const transcriptDir = path.join(root, 'transcripts');
    const transcriptFile = path.join(transcriptDir, 'session.jsonl');
    const outputFile = path.join(root, 'telemetry.jsonl');
    const marker = 'oversized-transcript-record';
    await Promise.all([
      fsp.mkdir(transcriptDir, { recursive: true }),
      fsp.mkdir(paths.collector.dir, { recursive: true }),
    ]);
    await fsp.writeFile(transcriptFile, '');
    await fsp.writeFile(
      paths.collector.configFile,
      yaml.stringify({
        receivers: {
          'file_log/test': {
            include: [transcriptFile],
            start_at: 'beginning',
            poll_interval: '50ms',
            max_log_size: '4MiB',
            force_flush_period: '0s',
            operators: [{ type: 'json_parser' }],
          },
        },
        exporters: { file: { path: outputFile } },
        service: {
          telemetry: { logs: { level: 'info' }, metrics: { level: 'none' } },
          pipelines: {
            logs: { receivers: ['file_log/test'], exporters: ['file'] },
          },
        },
      }),
    );

    let stderr = '';
    const collector = spawn(PINNED_BINARY, [`--config=${paths.collector.configFile}`], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    collector.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        collector.once('exit', (code, signal) => resolve({ code, signal }));
      },
    );
    const rejectOnExit = exited.then(({ code, signal }) => {
      throw new Error(`collector exited with code ${code} and signal ${signal}: ${stderr}`);
    });

    try {
      await Promise.race([
        expect
          .poll(() => stderr, { interval: 25, timeout: 5_000 })
          .toContain('Everything is ready. Begin running and processing data.'),
        rejectOnExit,
      ]);
      await fsp.writeFile(
        transcriptFile,
        JSON.stringify({ marker, payload: 'x'.repeat(1_100_000) }),
      );
      await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 750)), rejectOnExit]);
      expect(await fsp.readFile(outputFile, 'utf-8').catch(() => '')).not.toContain(marker);
      await fsp.appendFile(transcriptFile, '\n');

      await Promise.race([
        expect
          .poll(async () => fsp.readFile(outputFile, 'utf-8').catch(() => ''), {
            interval: 50,
            timeout: 10_000,
          })
          .toContain(marker),
        rejectOnExit,
      ]);
      expect(stderr).not.toContain('failed to emit token');
    } finally {
      if (collector.exitCode === null && collector.signalCode === null) {
        collector.kill('SIGTERM');
      }
      await exited;
    }
  });
});
