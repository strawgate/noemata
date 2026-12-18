import path from 'node:path';
import { parseArgs } from 'node:util';
import { cherryPick } from './backport_picks.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run } from './release_exec.mts';
import { stampReleaseCommit } from './release_gates.mts';
import { RELEASE_LABELS } from './release_labels.mts';
import { fetchReleaseRefs, outstandingForwardPort, resolvePatchBranch } from './release_state.mts';

/**
 * Cherry-picks the patch release commit onto
 * `forward-port/<release branch>-<release commit>` and opens a pull request
 * against `main`. The release commit carries the released versions and
 * changelogs, and removes the consumed changesets so the next minor release
 * does not list them again.
 *
 * `pnpm release:prepare` refuses to prepare another release until `main` has
 * the versions from the release branch.
 *
 * Usage: `pnpm release:forward-port [--base <release branch>] [--no-push]`.
 */
const rootDir = path.resolve(import.meta.dirname, '../../..');
const here = { cwd: rootDir };

function forwardPort(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      'no-push': { type: 'boolean', default: false },
    },
  });
  const status = capture('git', ['status', '--porcelain'], here);
  if (status !== '') {
    throw new ReleaseError(`The working tree has changes. Commit or remove them first:\n${status}`);
  }
  fetchReleaseRefs(rootDir);
  const base = resolvePatchBranch(rootDir, values.base);
  const outstanding = outstandingForwardPort(rootDir, base);
  if (outstanding === undefined) {
    process.stdout.write(`\n\`main\` has every version of \`${base}\`.\n`);
    return;
  }
  const branch = `forward-port/${base.replace('/', '-')}-${outstanding.commit.slice(0, 10)}`;
  if (capture('git', ['branch', '--show-current'], here) !== branch) {
    run('git', ['switch', '--force-create', branch, 'origin/main'], here);
    cherryPick(rootDir, outstanding.commit, 'pnpm release:forward-port');
  }
  if (values['no-push']) {
    process.stdout.write(`\nPicked ${outstanding.commit.slice(0, 12)} onto \`${branch}\`.\n`);
    return;
  }
  stampReleaseCommit(here);
  run('git', ['push', '--set-upstream', 'origin', branch], here);
  run(
    'gh',
    [
      ...['pr', 'create', '--base', 'main', '--head', branch],
      ...['--label', RELEASE_LABELS.nextMinor],
      ...['--title', `Forward-port the release of ${outstanding.ahead.join(', ')} to main`],
      ...[
        '--body',
        `Cherry-pick of ${outstanding.commit}, the release commit of \`${base}\`. It removes the ` +
          'changesets that the patch release consumed and carries its versions and changelog entries.',
      ],
    ],
    here,
  );
}

try {
  forwardPort();
} catch (error) {
  if (!ReleaseError.is(error)) {
    throw error;
  }
  process.stderr.write(`\n${error.message}\n`);
  process.exitCode = 1;
}
