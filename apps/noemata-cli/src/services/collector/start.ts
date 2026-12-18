import fsp from 'node:fs/promises';
import path from 'node:path';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { collectsProfiles } from '@noemata/project-config/collect/collect_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { ServiceUnsupportedError, type ServiceStart } from '../service_start.ts';
import { COLLECTOR_INSTANCE_ENV, getCollectorInstanceId } from './collector_instance.ts';
import { DEFAULT_COLLECTOR_VERSION } from './defaults.ts';
import { ensureCollectorInstalled } from './install.ts';
import { assertCollectorExportsProfiles, PROFILES_FEATURE_GATE } from './profiles_signal.ts';

/**
 * Build the argv to launch the OTel Collector with our managed
 * `collector.yml` as the base config, followed by every `*.yml` in
 * `overrides/` (alphabetical). The collector merges multiple
 * `--config` flags in order, so later files win.
 *
 * The binary is downloaded from the GitHub release matching the
 * configured version and cached under `~/.noemata/bin/`. Docker mode
 * is not yet wired up.
 */
export async function buildCollectorStart(
  project: Project,
  paths: ProjectPaths,
): Promise<ServiceStart> {
  const collector = project.config.collect?.collector;
  if (!collector) {
    throw new ServiceUnsupportedError('Collector is not configured for this project.');
  }

  const variant = fromExternalVariant(collector);

  if (variant.type === 'external') {
    throw new ServiceUnsupportedError(
      'External collectors are not managed by `noemata compose up`.',
    );
  }

  const version =
    'version' in variant.value
      ? (variant.value.version ?? DEFAULT_COLLECTOR_VERSION)
      : DEFAULT_COLLECTOR_VERSION;
  const installed = await ensureCollectorInstalled(version, paths.versionsLock);
  const profiles = collectsProfiles(project.config.collect);
  if (profiles) {
    // `latest` can resolve to an older version recorded in the lock file.
    assertCollectorExportsProfiles(installed.version);
  }
  const overrideFiles = await listOverrides(paths.collector.overridesDir);

  const command = [
    installed.binary,
    `--config=${paths.collector.configFile}`,
    ...overrideFiles.map((f) => `--config=${f}`),
    ...(profiles ? [PROFILES_FEATURE_GATE] : []),
  ];

  // Read by the generated config's `service.telemetry.resource` (self-telemetry
  // identity) and by the dev-remote override's instance tag on ingested data.
  return {
    command,
    cwd: paths.root,
    env: { [COLLECTOR_INSTANCE_ENV]: getCollectorInstanceId(project.worktreeName) },
  };
}

async function listOverrides(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fsp.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
  const candidates = entries
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()
    .map((name) => path.join(dir, name));

  // Skip files with no actual config (blank or comment-only) — the generated
  // `zz-overrides.yml` stub is one such file, and otelcol rejects an empty
  // `--config` document outright.
  const nonEmpty = await Promise.all(
    candidates.map(async (file) => ((await hasConfigContent(file)) ? file : null)),
  );
  return nonEmpty.filter((file): file is string => file !== null);
}

/** Whether a YAML file has any non-blank, non-comment line. */
async function hasConfigContent(file: string): Promise<boolean> {
  const content = await fsp.readFile(file, 'utf-8');
  return content
    .split('\n')
    .some((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
}
