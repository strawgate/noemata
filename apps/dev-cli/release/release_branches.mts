import { RELEASE_BRANCH } from './snapshot_version.mts';

/** The number of minor releases whose release branches receive patches. */
const SUPPORTED_MINOR_RELEASES = 2;

/** Compares two released versions, such as `0.2.1` and `0.10.0`, by their numeric parts. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let index = 0; index < 3; index += 1) {
    const difference = (left?.[index] ?? 0) - (right?.[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * The release branches that receive patches among `branches`, latest minor
 * first, such as `['release/0.10', 'release/0.9']` from `release/0.2`,
 * `release/0.9`, and `release/0.10`. Names that are not release branches are
 * ignored.
 */
export function supportedReleaseBranches(branches: readonly string[]): string[] {
  return branches
    .filter((branch) => RELEASE_BRANCH.test(branch))
    .sort((a, b) => compareVersions(b.slice('release/'.length), a.slice('release/'.length)))
    .slice(0, SUPPORTED_MINOR_RELEASES);
}
