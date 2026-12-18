import { capture, succeeds } from './release_exec.mts';

/**
 * The release commit in the public repository clone. `pushed` is true when
 * `origin/<branch>` already points to the commit. Otherwise, `parent` is the
 * commit the release commit extends.
 */
export type PublicCommit =
  { pushed: true; commit: string } | { pushed: false; commit: string; parent: string };

/**
 * Creates a commit in the public repository clone with the tree of
 * `releaseCommit` on `branch`. Use `main` for the latest minor release and
 * `release/<major>.<minor>` for an earlier one. The parent is `origin/<branch>`,
 * or `fallbackParent` if that remote branch does not exist. The new commit uses
 * the parent's author and is checked out on `branch`.
 *
 * Repeated calls reuse the commit. `pushed` is true when `origin/<branch>`
 * already points to a commit with the release tree.
 */
export function preparePublicCommit(options: {
  clone: string;
  /** The development repository, which holds `releaseCommit`. */
  source: string;
  /** A commit that a ref of `source` points at. */
  releaseCommit: string;
  branch: string;
  /** A ref of the clone that names the parent while `origin/<branch>` does not exist. */
  fallbackParent: string;
  message: string;
}): PublicCommit {
  const { clone, source, releaseCommit, branch, fallbackParent, message } = options;
  const git = (...args: string[]) => capture('git', args, { cwd: clone });
  git('fetch', '--quiet', '--depth', '1', source, releaseCommit);
  const tree = git('rev-parse', 'FETCH_HEAD^{tree}');
  const remote = `refs/remotes/origin/${branch}`;
  const branchExists = succeeds('git', ['rev-parse', '--verify', '--quiet', remote], {
    cwd: clone,
  });
  const parent = git('rev-parse', `${branchExists ? remote : fallbackParent}^{commit}`);
  const checkOut = (commit: string) => git('checkout', '--quiet', '-B', branch, commit);
  if (branchExists && git('rev-parse', `${parent}^{tree}`) === tree) {
    checkOut(parent);
    return { commit: parent, pushed: true };
  }
  const head = git('rev-parse', 'HEAD');
  // An earlier run created the commit and stopped before the push.
  if (
    git('rev-list', '--parents', '-n', '1', head) === `${head} ${parent}` &&
    git('rev-parse', `${head}^{tree}`) === tree
  ) {
    return { commit: head, parent, pushed: false };
  }
  const [name, email] = git('log', '-1', '--format=%an%n%ae', parent).split('\n');
  const commit = capture('git', ['commit-tree', tree, '-p', parent, '-m', message], {
    cwd: clone,
    env: {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  });
  checkOut(commit);
  return { commit, parent, pushed: false };
}
