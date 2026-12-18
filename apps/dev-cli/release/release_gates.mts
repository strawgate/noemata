import { run, type ExecOptions } from './release_exec.mts';

/**
 * Records the quality-gates stamp for `HEAD` of the checkout in `options.cwd`,
 * so an agent push of a release branch passes the pre-push guard. The release
 * scripts push only version commits and cherry-picks of reviewed `main`
 * commits, which the judgement gates do not apply to. The full check pipeline
 * still runs on the push.
 *
 * Runs that checkout's own `pnpm gates:mark`, whose marker format matches the
 * guard that the push runs there: a backport worktree has the release branch's
 * scripts.
 */
export function stampReleaseCommit(options: ExecOptions): void {
  run('pnpm', ['gates:mark'], options);
}
