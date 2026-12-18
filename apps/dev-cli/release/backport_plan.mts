import type { MergedPullRequest, ReleaseBranchPullRequest } from './release_github.mts';
import { RELEASE_LABELS, releaseLabels, unpairedEarlierPatchLabels } from './release_labels.mts';

/** The line of a backport pull request's description that names the pull requests it carries. */
export function backportMarker(numbers: readonly number[]): string {
  return `<!-- backports: ${numbers.join(' ')} -->`;
}

/** The pull request numbers in the {@link backportMarker} of `body`. */
export function backportedNumbers(body: string): number[] {
  const marker = /<!-- backports:([\d ]*)-->/.exec(body);
  return marker === null ? [] : (marker[1]?.trim().split(/\s+/).filter(Boolean).map(Number) ?? []);
}

/** Where each pull request merged into `main` since a release stands for its release branch. */
export interface BackportPlan {
  /** Without exactly one release label. Their place in the pick order is unknown. */
  undecided: MergedPullRequest[];
  /** Labelled `patch-<major>.<minor>` without `patch`. */
  unpaired: MergedPullRequest[];
  /** Selected for this branch but absent from every backport pull request. */
  pending: MergedPullRequest[];
  /** Selected for this branch and included in an open backport pull request. */
  inFlight: MergedPullRequest[];
  /** The open backport pull request; `undefined` when none is open. */
  open: ReleaseBranchPullRequest | undefined;
}

/**
 * Sorts the pull requests merged into `main` since the release branch was cut.
 * A pull request belongs on the release branch when it carries the label that
 * `labelOf` returns for it. A backport pull request names included pull requests
 * in its description ({@link backportMarker}), so the list survives commit
 * squashing.
 */
export function planBackports(options: {
  /** Merged into `main` after the release branch was cut, in merge order. */
  merged: readonly MergedPullRequest[];
  /** The label that puts a pull request on the release branch, such as `patch` or `patch-0.2`. */
  labelOf(pullRequest: MergedPullRequest): string;
  /** Every pull request against the release branch. */
  into: readonly ReleaseBranchPullRequest[];
}): BackportPlan {
  const { merged, labelOf, into } = options;
  const carried = (state: ReleaseBranchPullRequest['state']) =>
    new Set(
      into
        .filter((pullRequest) => pullRequest.state === state)
        .flatMap((pr) => backportedNumbers(pr.body)),
    );
  const backported = carried('MERGED');
  const opened = carried('OPEN');
  const undecided = merged.filter(({ labels }) => releaseLabels(labels).length !== 1);
  const unpaired = merged.filter(({ labels }) => unpairedEarlierPatchLabels(labels).length > 0);
  const patches = merged.filter(
    (pullRequest) =>
      !undecided.includes(pullRequest) &&
      !unpaired.includes(pullRequest) &&
      pullRequest.labels.includes(labelOf(pullRequest)),
  );
  return {
    undecided,
    unpaired,
    pending: patches.filter(({ number }) => !backported.has(number) && !opened.has(number)),
    inFlight: patches.filter(({ number }) => !backported.has(number) && opened.has(number)),
    open: into.find(
      (pullRequest) =>
        pullRequest.state === 'OPEN' && backportedNumbers(pullRequest.body).length > 0,
    ),
  };
}

/** The reasons a patch release cannot be prepared yet, from the backport plan. */
export function backportProblems(base: string, plan: BackportPlan): string[] {
  const numbers = (pullRequests: readonly MergedPullRequest[]) =>
    pullRequests.map(({ number }) => `#${number}`).join(', ');
  return [
    ...(plan.undecided.length > 0
      ? [
          `${numbers(plan.undecided)} merged into \`main\` without exactly one of the labels ` +
            `\`${RELEASE_LABELS.patch}\` and \`${RELEASE_LABELS.nextMinor}\`. Label them.`,
        ]
      : []),
    ...(plan.unpaired.length > 0
      ? [
          `${numbers(plan.unpaired)} carry a \`patch-<major>.<minor>\` label without ` +
            `\`${RELEASE_LABELS.patch}\`. A fix for an earlier minor release also ships in the latest one.`,
        ]
      : []),
    ...(plan.pending.length > 0
      ? [`${numbers(plan.pending)} are not on \`${base}\`. Run \`pnpm release:backport\`.`]
      : []),
    ...(plan.open !== undefined
      ? [`The backport pull request #${plan.open.number} is open. Merge it first.`]
      : []),
  ];
}
