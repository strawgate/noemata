import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import { hashFileContents } from '../file_system/file_hash.ts';
import { textContents } from '../file_system/file_contents.ts';
import { isTombstone, type Tree, type TreeEntry } from '../file_layer/tree.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';

/** The revision path of the deployment settings file. */
export const DEPLOYMENT_SETTINGS_PATH = '.settings.json';

/** The database settings recorded in each revision and projected from server config. */
export interface DeploymentDBSettings {
  clickhouse: {
    /** The cluster `clusterAllReplicas` reads, or `null` when `db.clickhouse.cluster` is `false`. */
    cluster: string | null;
  };
}

/** The variant of `collect.schema` that selects who creates and manages the `otel_*` tables. */
export type CollectSchemaOwner = 'noemata' | 'collector';

/** The resolved collect settings recorded in a revision. */
export interface DeploymentCollectSettings {
  schema: {
    /** The resolved `collect.schema` variant. */
    owner: CollectSchemaOwner;
    /**
     * The `collect.schema.noemata.default_retention` of the project config, a duration
     * such as `7d`. Absent when the owner is `collector` or the project config
     * does not set it.
     */
    default_retention?: string;
  };
  /**
   * The optional signals that the project config sets to `true` in
   * `collect.signals`. Absent when it sets none.
   */
  signals?: { profiles: true };
}

/**
 * The values a revision records for an integration's keys listed in
 * `revision_settings` and set under `integrations.installed.<id>`.
 */
export type DeploymentIntegrationSettings = Record<string, unknown>;

/** The resolved config values recorded in each revision. */
export interface DeploymentSettings {
  db: DeploymentDBSettings;
  /** Absent from revisions published by builds that predate `collect.schema`. */
  collect?: DeploymentCollectSettings;
  /** The recorded settings of each integration that sets a listed key, by integration ID. */
  integrations: Record<string, DeploymentIntegrationSettings>;
}

/**
 * Returns whether `path` is {@link DEPLOYMENT_SETTINGS_PATH}. The match is
 * case-sensitive.
 */
export function isDeploymentSettingsPath(path: string): boolean {
  return path === DEPLOYMENT_SETTINGS_PATH;
}

/** The settings file of a revision that records `settings`. */
export function deploymentSettingsFile(settings: DeploymentSettings): File {
  const contents = { string: `${JSON.stringify(settings, null, 2)}\n` };
  return { path: DEPLOYMENT_SETTINGS_PATH, hash: hashFileContents(contents), contents };
}

/** Parses the contents of a revision's settings file. */
export function parseDeploymentSettings(file: Pick<File, 'contents'>): DeploymentSettings {
  return JSON.parse(textContents(file.contents)) as DeploymentSettings;
}

/** A settings field whose value differs between two settings files. */
export interface DeploymentSettingsDifference {
  /** The dotted path of the field, such as `db.clickhouse.cluster`. */
  path: string;
  /** The value in the revision's settings file; `undefined` when the file lacks the field. */
  recorded: unknown;
  /** The value projected from the config; `undefined` when the projection lacks the field. */
  expected: unknown;
}

/**
 * The leaf values of `settings`, such as a {@link DeploymentSettings}, keyed by
 * dotted path (`db.clickhouse.cluster`) in key order. A plain object is walked;
 * any other value, arrays included, is a leaf.
 */
export function deploymentSettingsLeaves(settings: object): Map<string, unknown> {
  const leaves = new Map<string, unknown>();
  const walk = (value: unknown, path: string): void => {
    if (path !== '' && !isPlainObject(value)) {
      leaves.set(path, value);
      return;
    }
    for (const [key, item] of Object.entries(value as object)) {
      walk(item, path === '' ? key : `${path}.${key}`);
    }
  };
  walk(settings, '');
  return leaves;
}

/**
 * Returns the fields whose values differ between `recorded` and `expected`,
 * sorted by path. Each argument can be a full {@link DeploymentSettings} or
 * one of its sections.
 */
export function deploymentSettingsDifferences<T extends object>(
  recorded: T,
  expected: T,
): DeploymentSettingsDifference[] {
  const left = deploymentSettingsLeaves(recorded);
  const right = deploymentSettingsLeaves(expected);
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((path) => left.get(path) !== right.get(path))
    .sort()
    .map((path) => ({ path, recorded: left.get(path), expected: right.get(path) }));
}

/**
 * Reads the settings file listed in `tree` through `reader`. Returns `null` if
 * `tree` has no settings file. `tree` can be a revision snapshot or a layer listing.
 */
export async function readDeploymentSettings(
  reader: {
    read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]>;
  },
  tree: Tree<TreeEntry>,
  signal: AbortSignal,
): Promise<DeploymentSettings | null> {
  const entry = tree.entries.get(DEPLOYMENT_SETTINGS_PATH);
  if (entry === undefined || isTombstone(entry)) {
    return null;
  }
  const [result] = await reader.read([entry], signal);
  if ('error' in result!) {
    throw result.error;
  }
  return parseDeploymentSettings(result.file);
}

/** Whether `a` and `b` record the same values; two `null`s are the same. */
export function sameDeploymentSettings(
  a: DeploymentSettings | null,
  b: DeploymentSettings | null,
): boolean {
  return a === b || (a !== null && b !== null && deploymentSettingsDifferences(a, b).length === 0);
}
