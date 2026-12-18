import { planBackports, type BackportPlan } from './backport_plan.mts';
import { PUBLISHABLE } from './publishable_packages.mts';
import { compareVersions, supportedReleaseBranches } from './release_branches.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run, succeeds } from './release_exec.mts';
import { patchLabel, RELEASE_LABELS } from './release_labels.mts';
import { mergedPullRequests, pullRequestsInto, type MergedPullRequest } from './release_github.mts';

/** Fetches `main`, every release branch, and the tags from `origin`. */
export function fetchReleaseRefs(cwd: string): void {
  run(
    'git',
    [
      ...['fetch', '--tags', 'origin'],
      ...['+refs/heads/main:refs/remotes/origin/main'],
      ...['+refs/heads/release/*:refs/remotes/origin/release/*'],
    ],
    { cwd },
  );
}

/**
 * The release branches on `origin` that receive patches, latest minor first.
 * Empty before the first release.
 */
export function supportedBranches(cwd: string): string[] {
  return supportedReleaseBranches(
    capture(
      'git',
      ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/release'],
      {
        cwd,
      },
    ).split('\n'),
  );
}

/** The release branch of the latest minor release; `undefined` before the first release. */
export function latestBranch(cwd: string): string | undefined {
  return supportedBranches(cwd)[0];
}

/**
 * The release branch a command works on: `requested`, or the latest release
 * branch.
 *
 * @throws {ReleaseError} when `origin` has no such branch or the branch receives no patches.
 */
export function resolvePatchBranch(cwd: string, requested: string | undefined): string {
  const supported = supportedBranches(cwd);
  const base = requested ?? supported[0];
  if (base === undefined) {
    throw new ReleaseError('`origin` has no `release/<major>.<minor>` branch.');
  }
  if (!succeeds('git', ['rev-parse', '--verify', '--quiet', `origin/${base}`], { cwd })) {
    throw new ReleaseError(`\`origin\` has no branch \`${base}\`.`);
  }
  if (!supported.includes(base)) {
    throw new ReleaseError(
      `\`${base}\` receives no patches. Only ${supported.map((branch) => `\`${branch}\``).join(' and ')} do.`,
    );
  }
  return base;
}

/**
 * Reads from GitHub which pull requests merged into `main` since `base` was cut
 * belong on `base`, and which are already included. Pull requests merged
 * before the latest release branch was cut need the `patch` label. Later pull
 * requests need the label for `base` (`patchLabel`).
 */
export function readBackportPlan(cwd: string, base: string): BackportPlan {
  const latest = latestBranch(cwd);
  if (latest === undefined) {
    throw new ReleaseError('`origin` has no `release/<major>.<minor>` branch.');
  }
  const cutOf = (branch: string) =>
    capture('git', ['merge-base', 'origin/main', `origin/${branch}`], { cwd });
  const cut = cutOf(base);
  const since = capture('git', ['show', '--no-patch', '--format=%cs', cut], { cwd });
  // The position of each commit that `main` gained since the cut, oldest first.
  const onMain = new Map(
    capture('git', ['rev-list', '--reverse', `${cut}..origin/main`], { cwd })
      .split('\n')
      .map((commit, index) => [commit, index] as const),
  );
  const position = ({ mergeCommit }: MergedPullRequest) => onMain.get(mergeCommit) ?? -1;
  // -1 when `base` is the latest release branch.
  const latestCut = base === latest ? -1 : (onMain.get(cutOf(latest)) ?? -1);
  const label = patchLabel(base, latest);
  return planBackports({
    merged: mergedPullRequests(cwd, since)
      .filter((pullRequest) => position(pullRequest) !== -1)
      .sort((a, b) => position(a) - position(b)),
    labelOf: (pullRequest) => (position(pullRequest) <= latestCut ? RELEASE_LABELS.patch : label),
    into: pullRequestsInto(cwd, base),
  });
}

/** A release commit on a release branch whose versions `main` does not have yet. */
export interface OutstandingForwardPort {
  /** The latest commit of `base` that wrote changelogs: the commit of its last release. */
  commit: string;
  /** The packages whose version on `base` is ahead of `main`, as `name version`. */
  ahead: string[];
}

/**
 * The patch release of `base` that `main` lacks, or `undefined` when `main`
 * has every version of `base`. Without the forward-port, the changesets of the
 * patch release stay pending on `main` and the next minor release lists them
 * again.
 */
export function outstandingForwardPort(
  cwd: string,
  base: string,
): OutstandingForwardPort | undefined {
  const version = (ref: string, manifestPath: string) =>
    (JSON.parse(capture('git', ['show', `${ref}:${manifestPath}`], { cwd })) as { version: string })
      .version;
  const ahead = PUBLISHABLE.flatMap(({ name, manifestPath }) => {
    const released = version(`origin/${base}`, manifestPath);
    return compareVersions(released, version('origin/main', manifestPath)) > 0
      ? [`${name} ${released}`]
      : [];
  });
  if (ahead.length === 0) {
    return undefined;
  }
  const commit = capture(
    'git',
    ['log', '-1', '--format=%H', `origin/${base}`, '--', ':(glob)**/CHANGELOG.md'],
    { cwd },
  );
  return { commit, ahead };
}
