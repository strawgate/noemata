import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  RELEASE_LABELS,
  releaseLabels,
  unpairedEarlierPatchLabels,
} from '../release/release_labels.mts';
import { rootDir } from './git_state.mts';

/**
 * GitHub PR state, as reported by `gh`. `OPEN` covers draft PRs too, which is
 * what we want: a draft is still an active branch to push to.
 */
type PrState = 'OPEN' | 'MERGED' | 'CLOSED';

export type BranchPrInfo = {
  number: number;
  state: PrState;
  url: string;
  /** The branch the PR targets. */
  base: string;
  labels: string[];
};

/**
 * A subprocess env with every GIT_* variable stripped, so `git` and `gh`
 * children resolve the repository from `cwd` rather than following whichever
 * GIT_DIR / GIT_WORK_TREE / GIT_COMMON_DIR the caller inherited. Worktree
 * hooks routinely export GIT_DIR pointing at this worktree's gitdir; that
 * value is correct for git itself but misdirects `gh` (which reads
 * `git config remote.origin.url` internally) when a nested wrapper alters it.
 * The strip is unconditional so hook, CLI, and test callers behave identically.
 */
export function sanitizedGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('GIT_')) {
      out[key] = value;
    }
  }
  return out;
}

/** How many recent PRs to fetch when resolving a branch's current state. */
const HEAD_LOOKUP_LIMIT = 10;

/**
 * The current PR whose head branch matches `branch`, or undefined when none
 * exists or `gh` cannot answer (unavailable, unauthenticated, offline,
 * rate-limited). Fails open: the pre-push guard treats "no answer" as "don't
 * block".
 *
 * A branch can have several PRs over its lifetime — a merged PR followed by a
 * new one after a re-push, or a reopened close. `gh pr list` gives no ordering
 * guarantee, so pull a small batch and pick the highest `number`; PR numbers
 * increase monotonically per repo, so max(number) is always the newest PR.
 */
async function fetchPrForBranch(branch: string): Promise<BranchPrInfo | undefined> {
  try {
    const { stdout } = await promisify(execFile)(
      'gh',
      [
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'all',
        '--limit',
        String(HEAD_LOOKUP_LIMIT),
        '--json',
        'number,state,url,baseRefName,labels',
      ],
      { cwd: rootDir, env: sanitizedGitEnv(), encoding: 'utf8' },
    );
    return pickNewest(parsePrList(stdout));
  } catch {
    return undefined;
  }
}

/** The PR with the highest `number`, or undefined for an empty list. */
export function pickNewest(prs: BranchPrInfo[]): BranchPrInfo | undefined {
  let best: BranchPrInfo | undefined;
  for (const pr of prs) {
    if (best === undefined || pr.number > best.number) {
      best = pr;
    }
  }
  return best;
}

export type MergedHead = { headRefName: string; headRefOid: string };
export type MergedHeadRefs = {
  /** Branch name → head SHA at merge time, one entry per merged PR. */
  byBranch: Map<string, string>;
  /** True when `gh` returned exactly the requested limit — older PRs may exist. */
  truncated: boolean;
};

/**
 * Every merged PR's head branch and the SHA that branch pointed at when the PR
 * merged. Used by the pruner to (a) intersect against local branches and (b)
 * check that a local branch tip still matches the merged SHA before deleting.
 * Returns an empty map with `truncated: false` when `gh` cannot answer.
 *
 * When several merged PRs shared a head branch, later entries overwrite earlier
 * ones; the newest merge is what the pruner should compare against.
 *
 * `truncated` is set when the returned count equals the requested limit: the
 * caller should print a warning and raise the ceiling rather than assume the
 * pruner saw every merged branch.
 */
export function fetchMergedHeadRefs(limit = 2000): MergedHeadRefs {
  let stdout: string;
  try {
    stdout = execFileSync(
      'gh',
      [
        'pr',
        'list',
        '--state',
        'merged',
        '--limit',
        String(limit),
        '--json',
        'headRefName,headRefOid',
      ],
      {
        cwd: rootDir,
        env: sanitizedGitEnv(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
  } catch {
    return { byBranch: new Map(), truncated: false };
  }
  const entries = parseMergedHeadList(stdout);
  const byBranch = new Map<string, string>();
  for (const entry of entries) {
    byBranch.set(entry.headRefName, entry.headRefOid);
  }
  return { byBranch, truncated: entries.length >= limit };
}

/** Parses `gh pr list --json number,state,url,baseRefName,labels` output. */
export function parsePrList(stdout: string): BranchPrInfo[] {
  const raw = safeParseArray(stdout);
  const out: BranchPrInfo[] = [];
  for (const entry of raw) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { number?: unknown }).number === 'number' &&
      isPrState((entry as { state?: unknown }).state) &&
      typeof (entry as { url?: unknown }).url === 'string' &&
      typeof (entry as { baseRefName?: unknown }).baseRefName === 'string' &&
      Array.isArray((entry as { labels?: unknown }).labels)
    ) {
      const record = entry as {
        number: number;
        state: PrState;
        url: string;
        baseRefName: string;
        labels: { name: string }[];
      };
      out.push({
        number: record.number,
        state: record.state,
        url: record.url,
        base: record.baseRefName,
        labels: record.labels.map(({ name }) => name),
      });
    }
  }
  return out;
}

/** Parses `gh pr list --json headRefName,headRefOid` output. */
export function parseMergedHeadList(stdout: string): MergedHead[] {
  const raw = safeParseArray(stdout);
  const out: MergedHead[] = [];
  for (const entry of raw) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { headRefName?: unknown }).headRefName === 'string' &&
      typeof (entry as { headRefOid?: unknown }).headRefOid === 'string'
    ) {
      const record = entry as { headRefName: string; headRefOid: string };
      out.push({ headRefName: record.headRefName, headRefOid: record.headRefOid });
    }
  }
  return out;
}

function safeParseArray(stdout: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isPrState(value: unknown): value is PrState {
  return value === 'OPEN' || value === 'MERGED' || value === 'CLOSED';
}

export type PrStateGateInput = {
  /** Branch about to be pushed, or undefined on a detached HEAD. */
  branch: string | undefined;
  /** Latest PR that targets `branch`, or undefined when none is known. */
  pr: BranchPrInfo | undefined;
};

/**
 * Pure decision: a human-readable rejection reason, or undefined when the push
 * may proceed. A closed PR that gets reopened is a real workflow, so a reopened
 * (state `OPEN`) PR never blocks; a still-merged or still-closed PR does.
 */
export function evaluatePrStateGate({ branch, pr }: PrStateGateInput): string | undefined {
  if (branch === undefined || pr === undefined || pr.state === 'OPEN') {
    return undefined;
  }
  const verb = pr.state === 'MERGED' ? 'merged' : 'closed';
  return (
    `PR #${pr.number} for '${branch}' is ${verb} (${pr.url}). ` +
    `Start a new branch for further work, or reopen the PR first if you need to keep this history.`
  );
}

/**
 * Pure decision: a rejection reason when an open PR against `main` lacks
 * exactly one release label, or carries a `patch-<major>.<minor>` label
 * without `patch`, or undefined when the push may proceed.
 * `pnpm release:backport` picks the `patch` PRs onto the latest release branch
 * and the `patch-<major>.<minor>` PRs onto the earlier supported one, so each
 * PR against `main` states which releases it ships in. A PR against
 * another branch, such as the parent of a stacked change, needs no label yet.
 */
export function evaluateReleaseLabelGate({ branch, pr }: PrStateGateInput): string | undefined {
  if (branch === undefined || pr === undefined || pr.state !== 'OPEN' || pr.base !== 'main') {
    return undefined;
  }
  const found = releaseLabels(pr.labels);
  const unpaired = unpairedEarlierPatchLabels(pr.labels);
  if (found.length === 1 && unpaired.length === 0) {
    return undefined;
  }
  if (found.length === 1) {
    return (
      `PR #${pr.number} for '${branch}' has the label ${unpaired.join(' and ')} without ${RELEASE_LABELS.patch} (${pr.url}). ` +
      `A fix for an earlier minor release also ships in the latest one: \`gh pr edit ${pr.number} --remove-label ${RELEASE_LABELS.nextMinor} --add-label ${RELEASE_LABELS.patch}\`.`
    );
  }
  return (
    `PR #${pr.number} for '${branch}' has ${found.length === 0 ? 'no release label' : `the labels ${found.join(' and ')}`} (${pr.url}). ` +
    `Give it exactly one: \`gh pr edit ${pr.number} --add-label ${RELEASE_LABELS.patch}\` for a change that ` +
    `also ships in the next patch release, or \`--add-label ${RELEASE_LABELS.nextMinor}\` otherwise.`
  );
}

/**
 * Looks up each named branch's PR concurrently and returns the first blocking
 * reason. Returns undefined when no branch is blocked or `gh` cannot answer;
 * the guard then fails open.
 */
export async function checkPrStateGates(
  branches: readonly (string | undefined)[],
): Promise<string | undefined> {
  const named = branches.filter((branch) => branch !== undefined);
  const prs = await Promise.all(named.map(fetchPrForBranch));
  return named
    .map(
      (branch, index) =>
        evaluatePrStateGate({ branch, pr: prs[index] }) ??
        evaluateReleaseLabelGate({ branch, pr: prs[index] }),
    )
    .find((block) => block !== undefined);
}
