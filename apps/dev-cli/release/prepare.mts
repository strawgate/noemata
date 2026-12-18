import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { PUBLISHABLE } from './publishable_packages.mts';
import {
  publishedReleases,
  releaseProblems,
  releaseTitle,
  unappliedReleases,
  type PackageRelease,
} from './release_bumps.mts';
import { backportProblems } from './backport_plan.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run, succeeds } from './release_exec.mts';
import { stampReleaseCommit } from './release_gates.mts';
import { publishCommand, releasePullRequestBody } from './release_pull_request.mts';
import {
  fetchReleaseRefs,
  latestBranch,
  outstandingForwardPort,
  readBackportPlan,
  supportedBranches,
} from './release_state.mts';
import { RELEASE_BRANCH } from './snapshot_version.mts';

/**
 * Versions the pending changesets on a new branch and opens a pull request
 * with the release commit. `pnpm release:publish` publishes the merged commit.
 *
 * Checks out `origin/<base>` and validates its pending changesets against the
 * release rules in `AGENTS.md`. Then runs `pnpm version-packages`, which
 * rehearses upgrades and writes package versions and changelogs. Commits the
 * result on `version-packages/<release>` and opens a pull request against
 * `<base>`.
 *
 * `<base>` is `main` for a minor release and the `release/<major>.<minor>`
 * branch of one of the two latest minor releases for a patch release. The
 * script refuses a patch release while a pull request selected for the release
 * branch is missing from it (`pnpm release:backport`), and any release while
 * `main` lacks the last patch release of the latest minor release (`pnpm
 * release:forward-port`).
 *
 * Usage: `pnpm release:prepare [--base <branch>] [--no-push]` (`--base`
 * defaults to `main`; `--no-push` stops after the commit).
 */
const rootDir = path.resolve(import.meta.dirname, '../../..');
const here = { cwd: rootDir };
/** `changeset status` resolves its output path against the working directory. */
const STATUS_FILE = '.changeset-status.json';

function pendingReleases(): PackageRelease[] {
  try {
    if (!succeeds('pnpm', ['changeset', 'status', `--output=${STATUS_FILE}`], here)) {
      throw new ReleaseError('`changeset status` failed: there may be no pending changeset.');
    }
    const status = JSON.parse(readFileSync(path.join(rootDir, STATUS_FILE), 'utf8')) as {
      releases: PackageRelease[];
    };
    return status.releases;
  } finally {
    rmSync(path.join(rootDir, STATUS_FILE), { force: true });
  }
}

/** Reads the published package's `package.json`. */
function manifestOf(name: string): { version: string; publishConfig?: { directory?: string } } {
  const published = PUBLISHABLE.find((candidate) => candidate.name === name);
  if (published === undefined) {
    throw new ReleaseError(`${name} is not a published package.`);
  }
  return JSON.parse(readFileSync(path.join(rootDir, published.manifestPath), 'utf8'));
}

/**
 * Removes build output directories used to publish packages from subdirectories.
 * `changeset version` can otherwise update the copied manifest and leave the
 * package's source manifest unchanged.
 */
function removePublishDirectories(): void {
  for (const { name, dir } of PUBLISHABLE) {
    const directory = manifestOf(name).publishConfig?.directory;
    if (directory !== undefined) {
      rmSync(path.join(rootDir, dir, directory), { recursive: true, force: true });
    }
  }
}

function prepare(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'main' },
      'no-push': { type: 'boolean', default: false },
    },
  });
  const { base } = values;
  if (base !== 'main' && !RELEASE_BRANCH.test(base)) {
    throw new ReleaseError(
      `\`${base}\` is not a release base. Use \`main\` or \`release/<major>.<minor>\`.`,
    );
  }
  const status = capture('git', ['status', '--porcelain'], here);
  if (status !== '') {
    throw new ReleaseError(`The working tree has changes. Commit or remove them first:\n${status}`);
  }
  fetchReleaseRefs(rootDir);
  const supported = supportedBranches(rootDir);
  const latest = latestBranch(rootDir);
  const receivesPatches = RELEASE_BRANCH.test(base) && supported.includes(base);
  const blockers = [
    ...(RELEASE_BRANCH.test(base) && !receivesPatches
      ? [
          `\`${base}\` receives no patches. Only ${supported.map((branch) => `\`${branch}\``).join(' and ')} do.`,
        ]
      : []),
    ...(receivesPatches ? backportProblems(base, readBackportPlan(rootDir, base)) : []),
    ...(latest === undefined ? [] : [outstandingForwardPort(rootDir, latest)]).flatMap(
      (outstanding) =>
        outstanding === undefined
          ? []
          : [
              `\`main\` lacks the release of ${outstanding.ahead.join(', ')}. ` +
                'Run `pnpm release:forward-port` and merge its pull request.',
            ],
    ),
  ];
  if (blockers.length > 0) {
    throw new ReleaseError(
      `A release cannot be prepared on \`${base}\` yet:\n` +
        blockers.map((blocker) => `- ${blocker}`).join('\n'),
    );
  }
  run('git', ['switch', '--detach', `origin/${base}`], here);
  run('pnpm', ['install', '--frozen-lockfile'], here);
  removePublishDirectories();

  const pending = pendingReleases();
  const problems = releaseProblems(base, pending);
  if (problems.length > 0) {
    throw new ReleaseError(
      `The pending changesets on \`${base}\` cannot be released:\n` +
        problems.map((problem) => `- ${problem}`).join('\n') +
        `\nThe checkout is detached at origin/${base}.`,
    );
  }
  const releases = publishedReleases(pending);
  const title = releaseTitle(
    releases.map(({ name, newVersion }) => ({ name, version: newVersion })),
  );
  const branch = `version-packages/${title.replaceAll(/[^a-z0-9.]+/gi, '-').toLowerCase()}`;
  if (succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], here)) {
    throw new ReleaseError(
      `The branch \`${branch}\` exists. Delete it, or push it and open its pull request.`,
    );
  }

  run('pnpm', ['version-packages'], here);
  const unapplied = unappliedReleases(releases, (name) => manifestOf(name).version);
  if (unapplied.length > 0) {
    throw new ReleaseError(
      '`pnpm version-packages` did not version every released package:\n' +
        unapplied.map((line) => `- ${line}`).join('\n') +
        '\nThe working tree holds its changes. Discard them before the next run.',
    );
  }
  run('git', ['switch', '-c', branch], here);
  run('git', ['add', '--all'], here);
  run('git', ['commit', '--message', `Version packages for ${title}`], here);

  if (values['no-push']) {
    process.stdout.write(
      `\nCommitted on \`${branch}\`. Push it and open a pull request against \`${base}\`.\n`,
    );
    return;
  }
  const body = path.join(os.tmpdir(), `noemata-release-${process.pid}.md`);
  writeFileSync(
    body,
    releasePullRequestBody({
      base,
      releases,
      changelogOf: (name) => {
        const dir = PUBLISHABLE.find((published) => published.name === name)?.dir;
        if (dir === undefined) {
          throw new ReleaseError(`${name} is not a published package.`);
        }
        return readFileSync(path.join(rootDir, dir, 'CHANGELOG.md'), 'utf8');
      },
    }),
  );
  try {
    stampReleaseCommit(here);
    // The gate compares the branch with the branch it targets.
    run('git', ['push', '--set-upstream', 'origin', branch], {
      ...here,
      env: { NOEMATA_PRE_PUSH_BASE: `origin/${base}` },
    });
    run(
      'gh',
      [
        ...['pr', 'create', '--base', base, '--head', branch],
        ...['--title', `Release ${title}`, '--body-file', body],
      ],
      here,
    );
  } finally {
    rmSync(body, { force: true });
  }
  process.stdout.write(`\nMerge the pull request, then run \`${publishCommand(base)}\`.\n`);
}

try {
  prepare();
} catch (error) {
  if (!ReleaseError.is(error)) {
    throw error;
  }
  process.stderr.write(`\n${error.message}\n`);
  process.exitCode = 1;
}
