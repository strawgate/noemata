import { describe, expect, it } from 'vitest';
import {
  backportedNumbers,
  backportMarker,
  backportProblems,
  planBackports,
} from './backport_plan.mts';
import type { MergedPullRequest, ReleaseBranchPullRequest } from './release_github.mts';

function merged(number: number, ...labels: string[]): MergedPullRequest {
  return {
    number,
    title: `Change ${number}`,
    labels,
    mergeCommit: `commit-${number}`,
    mergedAt: `2026-12-10T10:${number}:00Z`,
  };
}

function into(
  number: number,
  state: ReleaseBranchPullRequest['state'],
  carried: readonly number[],
): ReleaseBranchPullRequest {
  return {
    number,
    state,
    body: carried.length === 0 ? 'Version packages.' : `Picks.\n\n${backportMarker(carried)}`,
    head: 'backport/release-0.2',
    url: `https://github.com/org/repo/pull/${number}`,
  };
}

/** The pull request numbers of each list of a plan. */
function numbers(plan: ReturnType<typeof planBackports>) {
  return {
    undecided: plan.undecided.map(({ number }) => number),
    unpaired: plan.unpaired.map(({ number }) => number),
    pending: plan.pending.map(({ number }) => number),
    inFlight: plan.inFlight.map(({ number }) => number),
    open: plan.open?.number,
  };
}

describe('backportedNumbers', () => {
  it('reads the numbers a marker holds', () => {
    expect({
      marker: backportedNumbers(`Picks.\n\n${backportMarker([3401, 3402])}`),
      none: backportedNumbers('Version packages.'),
    }).toEqual({ marker: [3401, 3402], none: [] });
  });
});

describe('planBackports', () => {
  const pullRequests = [
    merged(10, 'patch'),
    merged(11, 'next-minor'),
    merged(12),
    merged(13, 'patch', 'next-minor'),
    merged(14, 'patch', 'migration'),
    merged(15, 'patch'),
    merged(16, 'patch'),
  ];

  it('sorts merged pull requests by label and by the backport that carries them', () => {
    const plan = planBackports({
      merged: pullRequests,
      labelOf: () => 'patch',
      into: [
        into(20, 'MERGED', [10]),
        into(21, 'CLOSED', [14]),
        into(22, 'OPEN', [15]),
        into(23, 'MERGED', []),
      ],
    });
    expect(numbers(plan)).toEqual({
      undecided: [12, 13],
      unpaired: [],
      pending: [14, 16],
      inFlight: [15],
      open: 22,
    });
    expect(backportProblems('release/0.2', plan)).toEqual([
      '#12, #13 merged into `main` without exactly one of the labels `patch` and `next-minor`. Label them.',
      '#14, #16 are not on `release/0.2`. Run `pnpm release:backport`.',
      'The backport pull request #22 is open. Merge it first.',
    ]);
  });

  it('reports no problem once every patch pull request is backported', () => {
    const plan = planBackports({
      merged: [merged(10, 'patch'), merged(11, 'next-minor')],
      labelOf: () => 'patch',
      into: [into(20, 'MERGED', [10])],
    });
    expect({ plan: numbers(plan), problems: backportProblems('release/0.2', plan) }).toEqual({
      plan: { undecided: [], unpaired: [], pending: [], inFlight: [], open: undefined },
      problems: [],
    });
  });

  it('selects pull requests for an earlier release branch by the label that applies to each', () => {
    // #10 and #11 merged before the latest release branch was cut, #12 to #15 after.
    const plan = planBackports({
      merged: [
        merged(10, 'patch'),
        merged(11, 'next-minor'),
        merged(12, 'patch'),
        merged(13, 'patch', 'patch-0.2'),
        merged(14, 'next-minor', 'patch-0.2'),
        merged(15, 'next-minor'),
      ],
      labelOf: ({ number }) => (number <= 11 ? 'patch' : 'patch-0.2'),
      into: [],
    });
    expect({ plan: numbers(plan), problems: backportProblems('release/0.2', plan) }).toEqual({
      plan: { undecided: [], unpaired: [14], pending: [10, 13], inFlight: [], open: undefined },
      problems: [
        '#14 carry a `patch-<major>.<minor>` label without `patch`. A fix for an earlier minor release also ships in the latest one.',
        '#10, #13 are not on `release/0.2`. Run `pnpm release:backport`.',
      ],
    });
  });
});
