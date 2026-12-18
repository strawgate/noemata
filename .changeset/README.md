# Changesets

This folder is managed by [changesets](https://github.com/changesets/changesets).
The publishable packages are versioned and released here: the `noemata` CLI,
`@noemata/integration-sdk`, `@noemata/demo`, `@noemata/integrations` (the
integrations the CLI ships, published so a project can pin them), and the
integration packages
installed from npm (`@noemata/integration-docker`). Every other workspace
package is `private` and ignored. `@noemata/integrations` publishes the `dist/`
its `prepack` build writes (`publishConfig.directory`): a generated
`package.json` whose `exports` point at the built modules, with the frame packs,
skills, schemas, and the `@noemata/docs` content copied beside them.

Add a changeset for any change that affects what a published package does for
consumers: `pnpm changeset`. (Changes confined to `private` packages with no
effect on a published one — and chores, tests, or internal docs — don't need
one.)

## Publishing

Releases publish to `latest`; snapshots publish to `canary` or another chosen
dist-tag.

**`latest` — releases.** `<base>` is `main` for a minor release and
`release/<major>.<minor>` for a patch release. The branches of the two latest
minor releases receive patches.

Every pull request against `main` carries exactly one of the labels `patch` and
`next-minor`. `patch` means the change also ships in the next patch release of
the latest minor release. `patch-<major>.<minor>`, such as `patch-0.3`, means
it also ships in the next patch release of the earlier supported minor release,
and requires `patch`. The pre-push guard refuses a push to an open pull request
against `main` without exactly one release label, or with
`patch-<major>.<minor>` and without `patch`. Before a patch release, bring the
pull requests onto the release branch:

- `pnpm release:backport [--base <release branch>]` cherry-picks the commit of
  each pull request that the release branch lacks, in the order of `main`, onto
  `backport/<release branch>-<release branch tip>`, then opens a backport pull
  request or updates the existing one. `--base` defaults to the latest release
  branch, which takes the `patch` pull requests. The earlier supported branch
  takes the `patch` pull requests merged before the latest release branch was
  cut and the `patch-<major>.<minor>` pull requests merged after. The command
  works in a temporary worktree and leaves the invoking checkout unchanged. It
  stops and lists merged pull requests that do not have exactly one release
  label. After a conflict, resolve it in the named worktree, run
  `git cherry-pick --continue` there, and run the command again. Merge the
  backport pull request.

Then two commands with a reviewed pull request between them:

1. `pnpm release:prepare [--base <base>]` checks out `origin/<base>` and checks
   the pending changesets against the versioning rules in `AGENTS.md`. It runs
   `pnpm version-packages`: the upgrade rehearsal from the last canary and every
   release (`pnpm upgrade:history`), `changeset version`, and the schema-version
   release record. It commits the result on `version-packages/<release>` and
   opens the release pull request. Merge that pull request.
2. `pnpm release:publish [--base <base>]` publishes the tip of `origin/<base>`.
   Run it in a terminal with `npm login` done and the tray signing variables set
   (`apps/tray/README.md`); npm asks for an approval per package. The script:
   - creates the release commit in a clone of the public repository
     `noematahq/noemata`, with the release tree and the previous public commit
     as its only parent;
   - packs every package whose version is not on npm, then asks for
     confirmation and uploads the tarballs to the `latest` dist-tag;
   - pushes the release commit and a `<package>@<version>` tag per package to
     the public repository, and the same tags to the development repository,
     where a minor release also gets its `release/<major>.<minor>` branch;
   - deploys the website to both Cloudflare Pages projects and creates the
     GitHub Release of `noemata`.

   A patch release of the earlier supported minor release uploads to the
   `release-<major>.<minor>` dist-tag instead of `latest`, and puts the release
   commit on `release/<major>.<minor>` of the public repository, whose first
   commit extends the previous public tag of that minor release. It deploys no
   website, and its GitHub Release is not marked as the latest release.

   `--dry-run` uploads, pushes, and deploys nothing. Run the script again after
   a failure: each step skips what an earlier run completed.

After a patch release of the latest minor release, `pnpm release:forward-port`
cherry-picks its release commit onto
`forward-port/<release branch>-<release commit>` and opens a pull request
against `main`. The release commit removes the changesets consumed by the
patch release, so the next minor release does not list them again.
A patch release of the earlier supported minor release needs no forward-port:
its changesets are also on the latest release branch. `pnpm release:prepare`
refuses a patch release while a pull request selected for the release branch is
missing from it. It also refuses any release while `main` lacks the last patch
release of the latest minor release.

`release:backport`, `release:prepare`, and `release:forward-port` run
`pnpm gates:mark` on the commit they push, so an agent run needs no
quality-gates review. The pushed commits are version commits and cherry-picks
of reviewed `main` commits. The full pre-push check pipeline still runs. Review
a conflict resolution in a backport worktree before running the command again.

After a minor release, add its tag to `sources` in
`apps/noemata-cli/src/upgrade/testing/history_rehearsal.ts`. The demo rollout
is a separate step: `./deploy.sh gke <tag>` in `noemata-demo`.

**Canary — per-commit snapshots.** One command:

```sh
pnpm release:snapshot           # publish <version>-canary-<commit> under the `canary` tag
pnpm release:snapshot pr-123    # ...or under any other dist-tag
```

It stamps each package with a prerelease of the release its branch leads to:
the next minor on `main`, or the next patch on a `release/<major>.<minor>`
branch, with a `-<tag>-<commit>` suffix. A package at `0.2.0` on `main` is
published as `0.3.0-canary-<sha>`. Pending changesets do not affect the snapshot
version. The script then runs `pnpm --filter <name> publish --tag <tag>
--no-git-checks` for each package in dependency order (see
`apps/dev-cli/release/snapshot.mts`).
Snapshots publish under a **non-`latest` dist-tag**, so a plain `npm i noemata`
never picks them up — consumers opt in with `noemata@canary`. The wrapper
refuses to run on a dirty tree and hard-restores the tree afterward, because
stamping the version is a throwaway mutation that must never be committed.

<!-- TODO(release): `pnpm release:snapshot` is not yet automated. Wire a GitHub
     Action to run it on every push to `main` so a canary publishes per commit.
     Until then, run it manually. -->

## Local development (no publish)

`pnpm cli:dist` builds the distributable; `pnpm cli:link` builds it and symlinks
the global `noemata` to it via `npm link`.

See the [common questions](https://github.com/changesets/changesets/blob/main/docs/common-questions.md)
for more detail.
