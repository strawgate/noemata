import { existsSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cherryPick, nonPatchChangesets, pickedCommits } from './backport_picks.mts';
import { backportMarker } from './backport_plan.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run, succeeds } from './release_exec.mts';
import type { MergedPullRequest } from './release_github.mts';
import { stampReleaseCommit } from './release_gates.mts';
import { RELEASE_LABELS } from './release_labels.mts';
import { fetchReleaseRefs, readBackportPlan, resolvePatchBranch } from './release_state.mts';

/**
 * Cherry-picks eligible pull requests merged into `main`, in merge order, onto
 * `backport/<release branch>-<release branch tip>`. Then opens a backport pull
 * request or adds the commits to the open one. The latest release branch takes
 * `patch` pull requests. The earlier supported branch takes `patch` pull
 * requests merged before the latest branch was cut, and
 * `patch-<major>.<minor>` pull requests merged after.
 *
 * Picks run in a worktree under the system's temporary directory because the
 * release branch may not contain the release scripts. The push runs that
 * branch's pre-push gate in the worktree, after the script records the
 * quality-gates stamp for the picks. A later run resumes an existing
 * worktree; the script removes it after opening the pull request.
 *
 * Each pull request merged into `main` since the release branch was cut must
 * have exactly one of `patch` and `next-minor`. The script lists any pull
 * requests without exactly one label and stops because picks can depend on
 * earlier changes. The backport pull request description records its pull
 * request numbers so later runs can identify completed and pending picks.
 *
 * A pick that conflicts stays in progress in the worktree. Resolve it there,
 * run `git cherry-pick --continue`, and run the script again.
 *
 * Usage: `pnpm release:backport [--base <release branch>] [--no-push]`.
 */
const rootDir = path.resolve(import.meta.dirname, '../../..');
const here = { cwd: rootDir };

function describe(pullRequests: readonly MergedPullRequest[]): string {
  return pullRequests.map(({ number, title }) => `- #${number} ${title}`).join('\n');
}

function backport(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      'no-push': { type: 'boolean', default: false },
    },
  });
  fetchReleaseRefs(rootDir);
  const base = resolvePatchBranch(rootDir, values.base);
  const plan = readBackportPlan(rootDir, base);
  if (plan.undecided.length > 0) {
    throw new ReleaseError(
      `These pull requests merged into \`main\` after \`${base}\` was cut without exactly one of ` +
        `the labels \`${RELEASE_LABELS.patch}\` and \`${RELEASE_LABELS.nextMinor}\`:\n` +
        `${describe(plan.undecided)}\n` +
        'Label each one with `gh pr edit <number> --add-label <label>`, then run the script again.',
    );
  }
  if (plan.unpaired.length > 0) {
    throw new ReleaseError(
      `These pull requests carry a \`patch-<major>.<minor>\` label without \`${RELEASE_LABELS.patch}\`:\n` +
        `${describe(plan.unpaired)}\n` +
        `A fix for an earlier minor release also ships in the latest one. Add \`${RELEASE_LABELS.patch}\`, then run the script again.`,
    );
  }
  const worktree = path.join(os.tmpdir(), 'noemata-backport', base.replace('/', '-'));
  const there = { cwd: worktree };
  const resuming = existsSync(worktree);
  // The pre-push guard refuses branches whose pull request is merged. A new
  // backport branch includes the release branch tip in its name.
  const branch = resuming
    ? capture('git', ['branch', '--show-current'], there)
    : (plan.open?.head ??
      `backport/${base.replace('/', '-')}-${capture('git', ['rev-parse', '--short=10', `origin/${base}`], here)}`);
  if (plan.pending.length === 0 && !resuming) {
    process.stdout.write(
      `\n\`${base}\` has every pull request it receives` +
        (plan.open === undefined ? '.\n' : ` once ${plan.open.url} is merged.\n`),
    );
    return;
  }

  if (resuming) {
    if (succeeds('git', ['rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD'], there)) {
      throw new ReleaseError(
        `A cherry-pick is in progress in ${worktree}. Resolve the conflict there, run ` +
          '`git cherry-pick --continue`, then run the script again.',
      );
    }
  } else {
    if (plan.open !== undefined) {
      run('git', ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], here);
    }
    run(
      'git',
      [
        ...['worktree', 'add', '-B', branch, worktree],
        `origin/${plan.open === undefined ? base : branch}`,
      ],
      here,
    );
  }
  const carried = [...plan.inFlight, ...plan.pending];
  for (const pullRequest of carried) {
    if (pickedCommits(worktree, `origin/${base}..HEAD`).has(pullRequest.mergeCommit)) {
      continue;
    }
    const changesets = nonPatchChangesets(rootDir, pullRequest.mergeCommit);
    if (changesets.length > 0) {
      throw new ReleaseError(
        `#${pullRequest.number} is selected for \`${base}\` and adds a changeset with a ` +
          `larger bump (${changesets.join(', ')}). Label it \`${RELEASE_LABELS.nextMinor}\`, or ` +
          'correct the changeset on `main`.',
      );
    }
    process.stdout.write(`Picking #${pullRequest.number} ${pullRequest.title}\n`);
    cherryPick(worktree, pullRequest.mergeCommit, 'pnpm release:backport');
  }
  const picked = pickedCommits(worktree, `origin/${base}..HEAD`);
  const onBranch = carried.filter(({ mergeCommit }) => picked.has(mergeCommit));

  if (values['no-push']) {
    process.stdout.write(`\nPicked onto \`${branch}\` in ${worktree}:\n${describe(onBranch)}\n`);
    return;
  }
  const body = path.join(os.tmpdir(), `noemata-backport-${process.pid}.md`);
  writeFileSync(
    body,
    [
      `Cherry-picks of the pull requests that \`${base}\` lacks, in merge order.`,
      describe(onBranch),
      backportMarker(onBranch.map(({ number }) => number)),
    ].join('\n\n'),
  );
  try {
    // The push runs the pre-push gate of the release branch in the worktree,
    // which compares the branch with the release branch it targets.
    run('pnpm', ['install', '--frozen-lockfile'], there);
    stampReleaseCommit(there);
    run('git', ['push', '--set-upstream', 'origin', branch], {
      ...there,
      env: { NOEMATA_PRE_PUSH_BASE: `origin/${base}` },
    });
    if (plan.open === undefined) {
      const title =
        onBranch.length > 4
          ? `Backport ${onBranch.length} pull requests to ${base}`
          : `Backport ${onBranch.map(({ number }) => `#${number}`).join(', ')} to ${base}`;
      run(
        'gh',
        ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body-file', body],
        here,
      );
    } else {
      run('gh', ['pr', 'edit', String(plan.open.number), '--body-file', body], here);
    }
  } finally {
    rmSync(body, { force: true });
  }
  run('git', ['worktree', 'remove', '--force', worktree], here);
  process.stdout.write(
    `\nMerge the backport pull request. \`pnpm release:prepare --base ${base}\` then prepares the patch release.\n`,
  );
}

try {
  backport();
} catch (error) {
  if (!ReleaseError.is(error)) {
    throw error;
  }
  process.stderr.write(`\n${error.message}\n`);
  process.exitCode = 1;
}
