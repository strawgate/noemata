import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { PROFILES_FEATURE_GATE } from './profiles_signal.ts';
import { buildCollectorStart } from './start.ts';

const home = vi.hoisted(() => ({ dir: '' }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof os }>();
  const fs = await import('node:fs');
  const nodePath = await import('node:path');
  home.dir = fs.mkdtempSync(nodePath.join(actual.default.tmpdir(), 'noemata-collector-home-'));
  return { default: { ...actual.default, homedir: () => home.dir } };
});

describe('buildCollectorStart', () => {
  afterAll(async () => {
    await fsp.rm(home.dir, { recursive: true, force: true });
  });

  /** Builds the start of a `latest` collector whose lock file and cache hold `locked`. */
  async function startLocked(locked: string, profiles: boolean) {
    const binDir = path.join(home.dir, '.noemata', 'bin');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-collector-project-'));
    const project: Project = {
      name: 'test',
      dir,
      config: { collect: { collector: { binary: { version: 'latest' } }, signals: { profiles } } },
      local: {},
      worktreeName: null,
    };
    const paths = getProjectPaths(project);
    await fsp.mkdir(binDir, { recursive: true });
    await Promise.all([
      fsp.writeFile(path.join(binDir, `otelcol-contrib-${locked}`), ''),
      fsp.writeFile(paths.versionsLock, JSON.stringify({ 'otelcol-contrib': locked })),
    ]);
    const { command } = await buildCollectorStart(project, paths);
    return {
      binary: path.basename(await fsp.readlink(command[0]!)),
      featureGate: command.includes(PROFILES_FEATURE_GATE),
    };
  }

  it('refuses to collect profiles when `latest` resolves to a locked version older than 0.156.0', async () => {
    await expect(startLocked('0.155.0', true)).rejects.toThrow(
      'collect.collector.binary.version: Collector 0.155.0 cannot export profiles to ClickHouse.',
    );
    expect({
      withoutProfiles: await startLocked('0.155.0', false),
      supported: await startLocked('0.156.0', true),
    }).toEqual({
      withoutProfiles: { binary: 'otelcol-contrib-0.155.0', featureGate: false },
      supported: { binary: 'otelcol-contrib-0.156.0', featureGate: true },
    });
  });
});
