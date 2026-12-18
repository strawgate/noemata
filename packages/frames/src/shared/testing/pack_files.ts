import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { DEPLOYMENT_SETTINGS_PATH, deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import type {
  ResourcesFileDefinition,
  ResourcesFileDefinitionOverride,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';

const INTEGRATIONS = new URL('../../../../../packages/integrations/', import.meta.url);

/** The core pack's `@core` directory, installed at `@frames/@core/` in every project. */
const CORE = new URL('core/@core/', INTEGRATIONS);

/** The core pack's root inherited-route layer, installed at `@frames/+/` in every project. */
const CORE_LAYER = new URL('core/+/', INTEGRATIONS);

/** The demo frames copied into `@frames/` by `noemata demo start`. */
const DEMO_FRAMES = new URL('../../../../../packages/demo/frames/', import.meta.url);

/** Returns the JSON files under `dir`, keyed by `prefix` followed by the path in `dir`. */
function jsonFiles(dir: URL, prefix: string): [string, string][] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.json'))
    .map((file) => [`${prefix}${file}`, readFileSync(new URL(file, dir), 'utf8')]);
}

/** Returns the JSON files of the demo shop frames, keyed by workspace path. */
export function demoFiles(): Record<string, string> {
  return Object.fromEntries(jsonFiles(DEMO_FRAMES, '@frames/'));
}

/**
 * The settings file that `noemata publish` records for a project that leaves
 * `db.clickhouse.cluster` unset. Packs read it with `@expr/from_settings`.
 */
const SETTINGS_FILE: [string, string] = [
  DEPLOYMENT_SETTINGS_PATH,
  textContents(
    deploymentSettingsFile({
      db: { clickhouse: { cluster: 'default' } },
      collect: { schema: { owner: 'noemata' } },
      integrations: {},
    }).contents,
  ),
];

/**
 * Returns the JSON files of every pack and of the core pack, keyed by
 * workspace path, and the settings file of a project with default settings.
 */
export function packFiles(): Record<string, string> {
  return Object.fromEntries([
    SETTINGS_FILE,
    ...jsonFiles(CORE, '@frames/@core/'),
    ...jsonFiles(CORE_LAYER, '@frames/+/'),
    ...readdirSync(INTEGRATIONS)
      .filter((pack) => existsSync(new URL(`${pack}/frames/`, INTEGRATIONS)))
      .flatMap((pack) => jsonFiles(new URL(`${pack}/frames/`, INTEGRATIONS), `@frames/@${pack}/`)),
  ]);
}

/**
 * Returns the workspace paths of the `.arrow` data files in every pack, such as
 * `@frames/@codex/llm_pricing.arrow`.
 */
export function packDataFilePaths(): string[] {
  return readdirSync(INTEGRATIONS)
    .filter((pack) => existsSync(new URL(`${pack}/frames/`, INTEGRATIONS)))
    .flatMap((pack) =>
      readdirSync(new URL(`${pack}/frames/`, INTEGRATIONS), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.arrow'))
        .map((file) => `@frames/@${pack}/${file}`),
    );
}

/**
 * Returns an override beside each resources file in `files` that enables the
 * entries `enabled` selects. Every entry is enabled when `enabled` is omitted.
 * An `inline_view` entry keeps its own `enabled`, because it selects the source
 * of a table and can exclude another entry.
 */
export function enablingOverrides(
  files: Record<string, string>,
  enabled: (path: string, name: string) => boolean = () => true,
): Record<string, ResourcesFileDefinitionOverride> {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path.endsWith('.resources.json'))
      .map(([path, text]) => [
        path.replace(/\.json$/, '.overrides.json'),
        {
          resources: Object.fromEntries(
            Object.entries((JSON.parse(text) as ResourcesFileDefinition).resources)
              .filter(([name, entry]) => !('inline_view' in entry) && enabled(path, name))
              .map(([name]) => [name, { enabled: true }]),
          ),
        },
      ]),
  );
}
