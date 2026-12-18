# Contributing to Noemata

## Setup

You need Node.js 24.15 or newer, pnpm 11 (the version is pinned in `package.json` under `packageManager`), git, and macOS or Linux.

```bash
pnpm install
```

`pnpm install` also installs the repository's Git hooks. The pre-push hook runs `pnpm pre-push`. `git push --no-verify` skips the hook for a single push.

## Running Noemata from source

- `pnpm dev-local` runs the stack with a local ClickHouse and collector (`projects/dev-local`). Use it to run Noemata from source. The other development stacks (`pnpm dev-ws`, `pnpm dev-remote`) and the `pnpm port-forward` and `pnpm demo:publish` scripts need access to the maintainers' demo cluster.
- `pnpm cli <command>` runs the CLI from source, for example `pnpm cli compose status --project=projects/dev-local`.
- `pnpm storybook` starts Storybook for the UI components.

Each linked git worktree uses its own port offset, so several checkouts can run their stacks at the same time. The [`validate-frames-dev` skill](.agents/skills/validate-frames-dev/SKILL.md#port-allocation--worktrees) lists the ports.

## Checks and tests

- `pnpm all` runs the dependency check, schema generation, the schema version snapshots, the ClickHouse version pin sync, the skill docs generation, ESLint, the integration install into the development projects, Prettier, the Chakra type generation, type checking, and the license allowlist. Use `pnpm all` for checks; don't run `tsc` directly.
- `pnpm test:run` runs the unit tests. Filter by path, for example `pnpm test:run packages/frames/*`.
- `pnpm test:integration` runs the integration tests. `NOEMATA_CH_ENGINE=chdb pnpm test:integration --project '@noemata/clickhouse/*'` runs only the ClickHouse suites, in process on chDB.
- `pnpm pre-push` runs `pnpm all`, the unit tests affected by your change, the affected ClickHouse integration tests on the in-process chDB engine, and the distributable build. It requires a clean working tree and an `origin/main` it can resolve. When `pnpm all` rewrites files during a push, the gate commits them as a fixup commit and the push fails. Push again to include the fixup commit.

`pnpm all`, `pnpm test:run`, `pnpm test:integration`, and `pnpm pre-push` share a lock across worktrees. A second run waits up to 5 minutes for the lock. If the lock is still held after 5 minutes, the second run exits with `Gave up after waiting … for the checks lock` without running any check.

## Making a change

The public repository at [github.com/noematahq/noemata](https://github.com/noematahq/noemata) receives one commit per release and has pull requests disabled. Report bugs and propose changes through an [issue](https://github.com/noematahq/noemata/issues).

The steps below describe how maintainers contribute in the development repository.

1. Work on a feature branch.
2. Put tests next to the code in `<filename>.test.ts`.
3. Add a changeset with `pnpm changeset` when the change's effect reaches users through the `noemata` CLI, whether the changed package is private or published. Changes limited to refactors, tests, tooling, or comments don't need a changeset.
4. Update the documentation the change affects: the user docs in `packages/docs/content/docs`, the `noemata-overview` skill, and the integration's `frames/README.md`. A new or moved docs page also needs an entry in the sidebar in `apps/website/astro.config.mjs`.
5. Push and open a pull request. Label it `patch` when the change also belongs in the next patch release, and `next-minor` otherwise. Add `patch-<major>.<minor>`, such as `patch-0.3`, beside `patch` when the change also belongs in the next patch release of the earlier supported minor release.

### Pushing from a coding agent

The pre-push hook refuses a push from a Claude Code session (`CLAUDECODE=1`) or a Codex session (`NOEMATA_AGENT=codex`) until the tip commit of each pushed branch is stamped. `pnpm push-stack` applies the same check. Run the [`quality-gates` skill](.agents/skills/quality-gates/SKILL.md), commit its fixes, then run `pnpm gates:mark` to record the reviewed commit. The stamps live in the worktree's git directory. Pushes from other environments, including a person's terminal, are not checked.

[AGENTS.md](AGENTS.md) contains the full coding standards, the prose style guide, and the instructions for coding agents. Both people and agents follow it.

## Reporting bugs and security issues

Open a GitHub issue for bugs and feature requests. Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

Contributions are licensed under the [Apache License 2.0](LICENSE).
