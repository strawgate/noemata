import { describe, expect, it } from 'vitest';
import {
  evaluatePrStateGate,
  evaluateReleaseLabelGate,
  parseMergedHeadList,
  parsePrList,
  pickNewest,
  sanitizedGitEnv,
  type BranchPrInfo,
} from './pr_state_check.mts';

const BRANCH = 'claude/feature';
const OPEN_PR: BranchPrInfo = {
  number: 42,
  state: 'OPEN',
  url: 'https://github.com/org/repo/pull/42',
  base: 'main',
  labels: ['next-minor'],
};
const MERGED_PR: BranchPrInfo = {
  number: 42,
  state: 'MERGED',
  url: 'https://github.com/org/repo/pull/42',
  base: 'main',
  labels: ['next-minor'],
};
const CLOSED_PR: BranchPrInfo = {
  number: 42,
  state: 'CLOSED',
  url: 'https://github.com/org/repo/pull/42',
  base: 'main',
  labels: ['next-minor'],
};

describe('evaluatePrStateGate', () => {
  it('allows a detached HEAD (no branch to check)', () => {
    expect(evaluatePrStateGate({ branch: undefined, pr: MERGED_PR })).toBeUndefined();
  });

  it('allows a branch with no PR yet', () => {
    expect(evaluatePrStateGate({ branch: BRANCH, pr: undefined })).toBeUndefined();
  });

  it('allows a branch whose PR is open (including reopened ones)', () => {
    expect(evaluatePrStateGate({ branch: BRANCH, pr: OPEN_PR })).toBeUndefined();
  });

  it('blocks a merged PR and names it', () => {
    const reason = evaluatePrStateGate({ branch: BRANCH, pr: MERGED_PR });
    expect(reason).toMatch(/PR #42 for 'claude\/feature' is merged/);
    expect(reason).toContain(MERGED_PR.url);
  });

  it('blocks a closed PR and names it', () => {
    const reason = evaluatePrStateGate({ branch: BRANCH, pr: CLOSED_PR });
    expect(reason).toMatch(/PR #42 for 'claude\/feature' is closed/);
    expect(reason).toContain(CLOSED_PR.url);
  });
});

describe('evaluateReleaseLabelGate', () => {
  it('allows an open PR against main with exactly one release label', () => {
    expect({
      nextMinor: evaluateReleaseLabelGate({ branch: BRANCH, pr: OPEN_PR }),
      patch: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, labels: ['migration', 'patch'] },
      }),
    }).toEqual({ nextMinor: undefined, patch: undefined });
  });

  it('allows patch-<major>.<minor> beside patch and blocks it without patch', () => {
    expect({
      paired: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, labels: ['patch', 'patch-0.2'] },
      }),
      unpaired: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, labels: ['next-minor', 'patch-0.2'] },
      }),
    }).toEqual({
      paired: undefined,
      unpaired:
        "PR #42 for 'claude/feature' has the label patch-0.2 without patch (https://github.com/org/repo/pull/42). " +
        'A fix for an earlier minor release also ships in the latest one: `gh pr edit 42 --remove-label next-minor --add-label patch`.',
    });
  });

  it('blocks an open PR against main without a release label, or with both', () => {
    expect({
      none: evaluateReleaseLabelGate({ branch: BRANCH, pr: { ...OPEN_PR, labels: ['migration'] } }),
      both: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, labels: ['patch', 'next-minor'] },
      }),
    }).toEqual({
      none:
        "PR #42 for 'claude/feature' has no release label (https://github.com/org/repo/pull/42). " +
        'Give it exactly one: `gh pr edit 42 --add-label patch` for a change that also ships in the next patch release, or `--add-label next-minor` otherwise.',
      both:
        "PR #42 for 'claude/feature' has the labels patch and next-minor (https://github.com/org/repo/pull/42). " +
        'Give it exactly one: `gh pr edit 42 --add-label patch` for a change that also ships in the next patch release, or `--add-label next-minor` otherwise.',
    });
  });

  it('allows a PR against another branch, a branch without a PR, and a merged PR', () => {
    expect({
      stacked: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, base: 'claude/parent', labels: [] },
      }),
      releaseBranch: evaluateReleaseLabelGate({
        branch: BRANCH,
        pr: { ...OPEN_PR, base: 'release/0.2', labels: [] },
      }),
      none: evaluateReleaseLabelGate({ branch: BRANCH, pr: undefined }),
      merged: evaluateReleaseLabelGate({ branch: BRANCH, pr: { ...MERGED_PR, labels: [] } }),
    }).toEqual({
      stacked: undefined,
      releaseBranch: undefined,
      none: undefined,
      merged: undefined,
    });
  });
});

describe('pickNewest', () => {
  it('returns undefined for an empty list', () => {
    expect(pickNewest([])).toBeUndefined();
  });

  it('picks the PR with the highest number', () => {
    const older: BranchPrInfo = { ...MERGED_PR, number: 100, url: 'u1' };
    const newer: BranchPrInfo = { ...OPEN_PR, number: 150, url: 'u2' };
    expect(pickNewest([older, newer])).toEqual(newer);
    expect(pickNewest([newer, older])).toEqual(newer);
  });
});

describe('parsePrList', () => {
  it('parses a valid entry', () => {
    const parsed = parsePrList(
      JSON.stringify([
        {
          number: 7,
          state: 'MERGED',
          url: 'https://example/pull/7',
          baseRefName: 'main',
          labels: [{ name: 'patch' }],
        },
      ]),
    );
    expect(parsed).toEqual([
      {
        number: 7,
        state: 'MERGED',
        url: 'https://example/pull/7',
        base: 'main',
        labels: ['patch'],
      },
    ]);
  });

  it('drops malformed entries and unknown states', () => {
    const parsed = parsePrList(
      JSON.stringify([
        { number: 'nope', state: 'MERGED', url: 'x', baseRefName: 'main', labels: [] },
        { number: 1, state: 'DRAFT', url: 'x', baseRefName: 'main', labels: [] },
        { number: 3, state: 'OPEN', url: 'z' },
        { number: 2, state: 'OPEN', url: 'y', baseRefName: 'main', labels: [] },
      ]),
    );
    expect(parsed).toEqual([{ number: 2, state: 'OPEN', url: 'y', base: 'main', labels: [] }]);
  });

  it('returns an empty list on unparseable output', () => {
    expect(parsePrList('not json')).toEqual([]);
    expect(parsePrList('')).toEqual([]);
  });
});

describe('parseMergedHeadList', () => {
  it('parses head-ref entries', () => {
    const parsed = parseMergedHeadList(
      JSON.stringify([
        { headRefName: 'a', headRefOid: 'abc' },
        { headRefName: 'b', headRefOid: 'def' },
      ]),
    );
    expect(parsed).toEqual([
      { headRefName: 'a', headRefOid: 'abc' },
      { headRefName: 'b', headRefOid: 'def' },
    ]);
  });

  it('drops entries missing either field', () => {
    const parsed = parseMergedHeadList(
      JSON.stringify([
        { headRefName: 'a' },
        { headRefOid: 'x' },
        { headRefName: 'c', headRefOid: 'y' },
      ]),
    );
    expect(parsed).toEqual([{ headRefName: 'c', headRefOid: 'y' }]);
  });
});

describe('sanitizedGitEnv', () => {
  it('strips every GIT_* variable', () => {
    const clean = sanitizedGitEnv({
      GIT_DIR: '/some/gitdir',
      GIT_WORK_TREE: '/some/tree',
      GIT_COMMON_DIR: '/some/common',
      GIT_INDEX_FILE: '/some/index',
      PATH: '/usr/bin',
      HOME: '/home/user',
    });
    expect(Object.keys(clean).sort()).toEqual(['HOME', 'PATH']);
  });

  it('leaves non-GIT variables untouched', () => {
    const clean = sanitizedGitEnv({ PATH: '/usr/bin', GITHUB_TOKEN: 'x' });
    expect(clean).toEqual({ PATH: '/usr/bin', GITHUB_TOKEN: 'x' });
  });
});
