/**
 * Release labels for pull requests against `main`. Each such pull request
 * carries exactly one. `pnpm release:backport` picks `patch` pull requests
 * onto the latest release branch.
 */
export const RELEASE_LABELS = {
  /** The change ships in the next patch release and is cherry-picked onto the latest release branch. */
  patch: 'patch',
  /** Ships in the next minor release only. */
  nextMinor: 'next-minor',
} as const;

/** Matches the label of an earlier supported minor release, such as `patch-0.2`. */
const EARLIER_PATCH_LABEL = /^patch-\d+\.\d+$/;

/** Returns the release labels found in `labels`. A decided pull request has exactly one. */
export function releaseLabels(labels: readonly string[]): string[] {
  const known: readonly string[] = Object.values(RELEASE_LABELS);
  return labels.filter((label) => known.includes(label));
}

/**
 * The label that selects pull requests for `branch`: `patch` for the latest
 * release branch, and `patch-<major>.<minor>` for an earlier supported one,
 * such as `patch-0.2` for `release/0.2`.
 */
export function patchLabel(branch: string, latest: string): string {
  return branch === latest ? RELEASE_LABELS.patch : `patch-${branch.slice('release/'.length)}`;
}

/**
 * The `patch-<major>.<minor>` labels in `labels` that lack `patch`. A fix for
 * an earlier minor release also ships in the latest one, so each such label
 * requires `patch`.
 */
export function unpairedEarlierPatchLabels(labels: readonly string[]): string[] {
  return labels.includes(RELEASE_LABELS.patch)
    ? []
    : labels.filter((label) => EARLIER_PATCH_LABEL.test(label));
}
