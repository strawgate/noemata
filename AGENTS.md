# Noemata

Noemata is an Observability platform where humans and agents collaborate. It aims to create a semantic layer on top of analytical SQL-based databases such as ClickHouse and Apache Doris. Its two main features are:

- A virtual free-form file store that is searchable and versioned, and functions as a continuously updating semantic layer.
- Frames, which describe how to partition, query and display the user's Observability data.

## Databases

Currently, the only supported database is ClickHouse. The plan is to add support for Apache Doris and DuckDB/SQLite later. See [Connect a database](packages/docs/content/docs/connect-data/connect-a-database.md) for configuration, security, and examples.

Two ClickHouse skills, split by audience:

- **`noemata-clickhouse`** is for _users_ of Noemata — query & metric correctness, performance, benchmarking, measures, ClickHouse vocabulary. Deployment-independent and **shipped with the product** by the `noemata` integration: the source is `packages/integrations/noemata/skills/noemata-clickhouse/`; the gitignored copies at `.agents/skills/noemata-clickhouse/` and `.claude/skills/noemata-clickhouse/` are installed by `noemata integration reinstall` (`pnpm all`) — edit the source, never the copies.
- **`clickhouse-dev`** (`.agents/skills/clickhouse-dev/`, repo-only) is for _operating_ ClickHouse: the live GKE deployment and instance management (TTLs, disk, image pinning, grants). Engine/client internals are not skill content — they live in JSDoc at the call sites and `dev-docs/clickhouse-engine.md`.

**A new ClickHouse insight earns a skill entry only when it is verified against live data, generalizes beyond the PR that found it, and changes what an agent does next time.** Fold it into the existing rule it refines — replace text, don't append a story — and keep at most one measured number per rule. Anything below that bar belongs in the PR description, not the skill. The `quality-gates` skill holds this bar before every push.

### Live ClickHouse (maintainers with access to the Noemata demo cluster)

This section applies only to maintainers with access to the Noemata demo cluster. Contributors without that access use `pnpm dev-local`.

See the `clickhouse-dev` skill for the full playbook (port-forward, curl idioms, kubectl access, ops/incident lessons); the essentials:

The shared "live" ClickHouse (`dev-remote` target, real OTel data in the `default` DB) runs in the GKE `noemata-otel-demo` cluster, not locally. Reach it via `pnpm port-forward up` (binds `localhost:8123`/`9000`; `apps/dev-cli/src/deploy/deploy_otel_demo_gcp.ts`). Query with a raw POST body — `curl -s 'http://localhost:8123/' --data-binary 'SELECT …'`, **not** `--data-urlencode "query=…"` (it corrupts the SQL). `otel_logs` is time-bucket-first in its PK, so bound `claude-code`/sparse-service scans tightly by `Timestamp`.

**This is production data.** Read freely; treat writes with extreme care. Avoid DDL (`ALTER`/`DROP`/`TRUNCATE`/`CREATE`) unless it is genuinely required, and then only after confirming with the user, understanding the blast radius, and executing deliberately.

## File store

In Noemata, almost every artifact is a file: frame definitions, markdown files, SQL queries, notebooks, conversations (TBD), jobs (TBD), and other content. Users edit these files in a workspace, store changes locally, and commit them to the repository, the shared source of truth. Agent edits also live in workspaces or worktrees, where users can validate and commit them.

## Frames

Frames are the structural semantic layer. They define what some call "entities": services, hosts, but also things like service groups, API endpoints and users. They consist of a database view (table and scalar expressions) and a page (how to visualize the data).

## Documentation

These surfaces describe Noemata to users and agents, and all of them go stale easily — keep them in sync with behaviour changes (the `quality-gates` skill enforces this before every push):

- **`@noemata/docs`** (`packages/docs/content/docs/**`) — the user-facing documentation. It is served on the website at `/docs` (Starlight, via `apps/website`) and installed into every workspace at `@frames/@noemata/docs/`. The sidebar is hand-declared in `apps/website/astro.config.mjs`, so adding, moving, or renaming a page also means updating that sidebar.
- **The `noemata-overview` skill** (`packages/integrations/noemata/skills/noemata-overview/SKILL.md`) — the agent orientation shipped by the `noemata` integration. It carries a high-level overview plus example frames, blocks, and expressions, the guaranteed installed packs, and links into `@frames/@noemata/docs/`.
- **Per-integration data references** (`packages/integrations/*/frames/README.md`) — each pack's verified description of its sources, streams and their scoped scalars, entities (and which have shipped surfaces), frames, and measure caveats. Changing an integration's views, frames, or collector shaping means updating its README in the same change so it stays honest and complete.

When you change anything they describe — frame/block/expression schema, CLI commands or flags, integrations/packs, or the docs structure itself — update them so the examples, command lists, pack names, and doc links stay correct.

**Skills and docs are operational rule lists, not essays.** Write dense, scannable rules an agent acts on — commands, paths, verified facts, gotchas — where every sentence changes what the reader does. No narration, no history ("this used to…", "we switched to…", "before the fix…" — how a thing came to be belongs in the PR or commit, not the doc), no restating what another sentence already covers. When adding to a skill, fold the new fact into the existing structure; don't append a story.

## Development

### Tooling

- Run checks through `pnpm all`; never run `tsc` directly. ESLint and Prettier cover files changed from `origin/main` (or `NOEMATA_PRE_PUSH_BASE`), including uncommitted files. The `integrations` check runs `noemata integration reinstall` for each project under `projects/` except `dev-remote`, then validates the Git-tracked files under each project's `@frames/` directory. Reinstallation writes the shipped frame packs from source to each project's `@frames/` directory and the skill packs to `.agents/skills/noemata-*` and `.claude/skills/noemata-*`. Git ignores these copies, and a fresh clone has none until `pnpm all` runs. See the `run-checks` skill for flags, the task graph, failures, the checks lock, and the pre-push gate.
- **Schema version.** `pnpm all` rewrites the schema snapshot and `schema_version_snapshots.ts` under `packages/deployment/src/schema_versions/` when the generated authored-file schemas change; commit both. Follow "Schema version" in `dev-docs/deployment-publication.md` when `pnpm all` fails on a schema change, and when a change removes a field, renames an expression, changes the meaning of an existing field, or changes a revision or head file layout, engine-resource DDL, or shared workflow state files. `pnpm all` detects only the first case; the others need `schema_version` or `oldest_served_schema_version` raised by hand in `packages/cwd/src/shared/deployment/deployment_schema_version.json`, with a changeset. Never edit the snapshot of a released version or of a version below `schema_version`.
- **Upgrade migrations.** When changing persisted formats, follow [the agent guidelines for workspace upgrades](dev-docs/workspace-upgrades.md). Add an ordered script for supported conversions and test reruns, separate workspace/deployment completion, and unpublished edits. Add the `migration` label to any PR that adds a migration script.
- **Quality gates.** Before every `git push`, you MUST invoke the `quality-gates` skill and confirm the current change satisfies each gate (or note why a gate doesn't apply). These are advisory judgement gates, not automated checks. Commit the fixes they call for, then record the reviewed commit with `pnpm gates:mark`; the pre-push guard checks every pushed commit against the stamps. The stamp names the current HEAD, so run it after the last commit. If further commits land afterwards, re-assess those commits against the gates and stamp again rather than re-reading the skill. For stacked branches, use `pnpm gates:mark --stack <bottom> … <top>` to stamp every tip, then push them with `pnpm push-stack <bottom> … <top>`.
- **One check run at a time.** `pnpm all`, `pnpm test:run`, `pnpm test:integration`, and `pnpm pre-push` take a lock shared by every worktree of this repository. A run that finds the lock held waits up to 5 minutes. If the lock is still held, the run exits 1 with `Gave up after waiting … for the checks lock`; no check ran, so run the command again once the named run finishes. Give these commands a 10-minute command timeout (600000 ms) and don't treat a quiet wait as a hang. A script that needs an idle machine, such as a benchmark, takes the same lock with `withChecksLock`; see "The checks lock" in the `run-checks` skill.
- **Pushing.** `pnpm pre-push` requires a clean working tree and commits the files its checks rewrite. Commit all your work, then run the gates, then push. The gate runs unit tests and ClickHouse integration tests (on chDB) for files affected by the diff against the configured base. When a changed path matches `UPGRADE_HISTORY_INPUTS`, the gate also rehearses `noemata upgrade` from the last canary and every release (`pnpm upgrade:history`, about 75 seconds). Set `NOEMATA_PRE_PUSH_BASE=<git-ref>` to use another base, such as the parent of a stacked change, and use the same value for the following `git push`. The gate refuses to push a branch whose latest PR on GitHub is merged or closed; start a new branch, or reopen the PR first.
- **Default to shipping a PR.** Once a self-contained change is implemented and verified (`pnpm all` + relevant tests green), bias towards opening a PR rather than stopping at "done locally": run the `quality-gates` skill, commit on a feature branch (never the default branch), push, and open a PR with `gh`. Don't wait to be asked to push — only hold off when the user explicitly wants to keep iterating locally, the change is an exploratory spike, or pushing would be premature for a reason worth surfacing. When you do hold off, say so and why.
- **End a turn with nothing left behind.** By default a turn ends with the working tree clean and the branch pushed: commit what you wrote, and push it to the branch its PR tracks (a PR already open takes the commits — don't open a second one for the same work). Uncommitted edits, unpushed commits, and scratch files are not a resting state; a later turn, a recycled worktree, or a stray `git checkout` loses them silently. When something genuinely must stay behind — a spike you were asked to keep, work blocked on a decision, a push blocked by a failing gate — **say so explicitly in your reply**, naming what is uncommitted or unpushed and why. Never let the user discover it themselves.
- `pnpm git:prune-branches` deletes local branches whose PR on GitHub is merged. `--dry-run` reports what would be deleted, and `--force` also deletes branches whose local tip differs from the merged head SHA. For a branch still checked out in a worktree, run `pnpm worktree:remove` first; it also drops the worktree's database and kills its dev processes.
- Use `pnpm` to install packages. Prefer using `catalog:` for a package so there's no version drift across packages.
- Use `pnpm test:run` to run unit tests, and `pnpm test:integration` to run all integration tests. Run focused tests with path filters, e.g. `pnpm test:run packages/frames/*`, instead of a check local to a package. Use `--reporter=dot` for compact output without ANSI noise.
- `pnpm test:run` always tees the full combined output (stdout + stderr, ANSI-free) to `test-output/test-run.log` and prints that path when it finishes. Don't redirect to a temp file yourself — just run the command, then `grep` / `Read` `test-output/test-run.log` for the per-test failure detail (assertion diffs, stack traces). The file is gitignored and overwritten each run. (`test:integration` does not tee.)
- Load the `writing-tests` skill before writing or debugging a test. It covers how unit test files share workers, the `mocks` projects for `vi.mock`, temp files, the test git helper, the Vitest caches, tests that read files from disk, and type tests.
- Noemata uses type-stripping, so you can use `node ...` to run any scripts.
- The repo's `.mcp.json` runs the `playwright` MCP server from the local `@playwright/mcp` devDependency (`node_modules/.bin/playwright-mcp`, launched directly so it stays a single process for clean reaping). It needs `pnpm install` and no global install.

### Parallel worktrees

**You are almost certainly running inside a git worktree, not the main checkout.** Treat `git rev-parse --show-toplevel` as the current worktree root and do every edit, command, and git operation there. The main checkout is the parent of the shared directory reported by `git rev-parse --path-format=absolute --git-common-dir`; never read, write, `cd` into, or run `git -C` against it from a linked worktree. The main checkout belongs to the user and to other concurrently-running agents. Use relative paths or paths rooted at the current worktree. If a task genuinely requires the main checkout, ask the user first. An absolute path into the main checkout is a different directory and is not translated to the worktree. A freshly created worktree has no `node_modules`; run `pnpm install` before tests.

- **Contributors without access to the maintainers' infrastructure run the stack with `pnpm dev-local` (`projects/dev-local`).** It downloads and starts its own ClickHouse and collector.
- `pnpm dev-ws`, `pnpm dev-remote`, `pnpm port-forward`, and `pnpm demo:publish` need access to the Noemata demo cluster.
- **Maintainers run the stack with `pnpm dev-ws` (`projects/dev-ws`).** It uses the shared external ClickHouse and a scratch deployment database for each checkout (`noemata_wt_<name>` in a worktree, `noemata_dev_ws` in the main tree). It sets `external_edits: false` and points at the main checkout's collector, so host telemetry is ingested once and nothing outside the repository is written. Before it starts, it upgrades that scratch deployment when its schema version is below the one this build serves, so a checkout behind `main` needs no manual `noemata upgrade`.
- **`dev-remote` reads and writes the demo deployment** (`noemata`, served by `demo.noemata.sh`). `publish`, `init`, `resource reinstall`, and `resource prune` on `projects/dev-remote` change the demo. Publish source edits with `pnpm demo:publish`.
- If you must run `dev-remote` or `dev-local` from a worktree, use the `pnpm dev-*` scripts, which pass `--no-external-edits` in a linked worktree, and pass `--no-external-edits` to `noemata integration reinstall` and `noemata integration watch` there too. Without the flag, an integration install from the worktree rewrites the OTEL endpoint in the global `~/.claude/settings.json` to the worktree's collector port, which breaks the user's telemetry once the worktree stack stops.
- Every local service port shifts by an offset in `[1, 64]` derived from the worktree name: the server listens on `3210 + offset`, Storybook on `6006 + offset`. Read the app URL from the `compose up` banner. The `validate-frames-dev` skill lists every port, the overrides (`NOEMATA_WORKTREE_OFFSET`, `NOEMATA_API_SERVER_PORT`), how `deployment.name` selects the ClickHouse database, and the details of each `projects/dev-*` stack.

## General behaviour

- Interview the user aggressively to weed out hand-waving and vague requirements. Think through the consequences and present dilemmas to the user. Give them options, present pros & cons, and weigh them against each other.
- Write well-defined but concise plans. Focus on what the design is trying to achieve, the high level interactions and abstractions, starting from the use cases to the implementation.
- Make sure to look critically at instructions or conclusions from the user that might be the result of a rushed assessment. When in doubt, ask.

## Prose style

Applies to everything you write: replies, plans, PR descriptions, commit messages, changesets, docs, skills, comments. **The full guide is [`.agents/styles/prose.md`](.agents/styles/prose.md).** Claude Code loads the guide as the `Prose` output style in every session. Other agents read it before writing any of those. State facts directly and write full sentences. No personified code ("the compiler knows"), no contrast constructions used as a template ("it's not X — it's Y"), no metaphor jargon ("load-bearing", "the tell"), no dramatic time framing ("the moment you pan"), no unnamed references ("stamps the convention", "produce it"), no empty qualifiers ("canonical", "automatically"). Concise means leaving out low-value detail, not compressing sentences into fragments.

## Standards

- Prefer high-quality, well-designed code, with elegant and consistent APIs.
- Avoid using `any` and `as unknown as ...` where possible. Consider why it's needed and fix if possible.
- Use consistent terminology across the repository.
- Use external variants (e.g. { a: { ... } } | { b: { ... }} ) where possible, as this is better for autocompletion.
- Capitalize abbreviations fully (e.g. `DB`, `SQL`, `CTE`, `CSE`, not `Db`, `Sql`).
- **Authored fields use `snake_case`.** Field names that users author or that are serialized on disk/over the wire — frame, block (`@block/*` props), and expression (`@expr/*`) definitions, plus `specs` config and the CLI `noemata.json` / server config — must use `snake_case` (e.g. `icon_type`, `row_height`, `http_port`, `cert_path`), not `camelCase`. The internal runtime boundary stays `camelCase` because it's a React/library contract, not authored vocabulary: `@element/*` output props, `on*`/`set*`/`aria*` handlers, the names Observable Plot receives (authored snake options are mapped back at `to_plot_mark.ts`), OTel SDK option names, TS locals/params, and React/SVG props. When adding an authored mark option that differs from Observable Plot's name, add it to the type-safe `PLOT_OPTION_RENAMES` table in `marks/mark.ts`.
- **Licensing.** The repository is licensed under Apache-2.0. Before copying or adapting third-party code, data, or assets, confirm that the source states a license on the allowlist in `apps/dev-cli/checks/license_check.mts`. Keep the source's copyright and license notice in the file and credit the source in `NOTICE`. `pnpm all` checks the licenses of dependencies only, so no check covers copied material.
- Put tests in {filename}.test.ts.
- Prefer serialized, readable structures over many individual assertions. When testing objects backed by `Map` or other non-plain containers, convert them to sorted plain objects (e.g. `Object.fromEntries([...map].sort(...))`) so that `.toEqual()` produces clear, self-documenting diffs. Create a per-domain `serialize*` helper when reused across tests.
- Prefer smaller files (e.g. one component per file, one class per file etc), but putting groups of objects, like interfaces or schemas in a single file is fine.
- Avoid barrel files and wildcard imports/exports unless instructed to do so.
- Use named exports and imports.
- Code should be performant - e.g. fetch in parallel where possible.
- **Avoid sequential async fetching** — when multiple independent `await` calls can run concurrently, use `Promise.all` or `Promise.allSettled`. Sequential loops such as `for...of` with `await` inside are a performance anti-pattern.
- Avoid placeholder shortcuts, assumptions, and hardcoded values — ask to verify when unsure.
- Avoid leaving `TODO` stubs on your own initiative — implement properly or discuss with the user before proceeding. (A `TODO` the user explicitly asks for is fine.)
- Do not use inline section header comments (e.g. `// -- Section ---` or `// === Section ===`). Method and interface-level JSDoc provides sufficient structure.
- Keep comments lean. Comment when the code can't speak for itself — a non-obvious constraint, a gotcha, why an approach was chosen over the obvious one. A short JSDoc on an exported symbol is fine. Don't narrate what the code already says, restate history, or write multi-paragraph essays justifying a decision; if the rationale is that long, it belongs in a commit message, PR, or design doc, not inline. Prefer one tight sentence over a paragraph.
- Always use curly braces for `if`, `else`, `for`, and `while` blocks, even for single-line bodies.
- Declare `get` and `set` accessors on classes. V8 allocates an `AccessorPair` in old space for each object created by an object literal with an accessor and for each `Object.defineProperty` call with an accessor descriptor, and only a major collection frees what the accessor's scope references. The lint rule `no-object-literal-accessor` reports both forms outside tests.
- Declare a function before assigning it to a property or element: use a class field, an object literal member, or a `const`. V8 allocates a function literal assigned directly to a property or element in old space, where the function and its captured scope survive until a major collection. The `no-assigned-function-literal` lint rule reports direct assignments outside tests.
- **Don't make production code accommodate test-only states.** Production code must not carry optional/nullable fields, sentinels (e.g. `''`), or guards that exist only because tests construct objects loosely. If tests are the sole reason a value could be absent, make the field required and update the tests to construct realistic values — even when that touches many files; it is usually mechanical. Nullability (or any "absent" representation) must be justified by a real production state, and documented at the declaration site with which state it models.

## Error Handling

- Prefer custom `Error` classes with a static `is(error: unknown): error is X` type guard over generic `Error` throws. Use `Foo.is(err)`, not a free-standing `isFooError(err)` helper. Put these into separate files (e.g. foo_errors.ts).
- Use `{ cause }` for error chaining to preserve root cause context.
- Use `AggregateError` when collecting multiple errors (e.g. batch operations).
- Errors that represent user-actionable states (e.g. conflicts, validation failures) should be specific classes so the UI can handle them appropriately.

## Cancellation

Read `dev-docs/cancellation.md` before adding or changing an `AbortSignal` parameter. It gives the reason for each rule.

- **Tie every `AbortSignal` to a lifecycle.** Abort the controller where the owner of the work ends: a request `close`, an effect cleanup, an rxjs teardown/`finalize`, a zone task's `dispose`, a SIGINT/SIGTERM latch.
- **On an internal helper, `signal` is required.** Write `signal: AbortSignal | null` when a caller may have nothing to cancel; don't use `?` or `| undefined`. A required `signal` field inside an optional options bag is still optional, so tighten the parameter and the field together.
- **Optional `signal` is for a boundary where fire-and-forget is a real use case**, such as the generic HTTP client. State that decision in the JSDoc.
- **Derive a controller from the parent signal** with `withScopedSignal`, and bound work with `withDeadline` instead of `AbortSignal.any([parent, AbortSignal.timeout(ms)])` (both in `@noemata/std/abort.ts`).
- **Don't pass an inline `new AbortController().signal`** to satisfy a required parameter. Find the lifetime, or say in a comment why none exists.
- Use the existing idioms before writing teardown by hand: `withAbort` / `isAbortError` (`@noemata/std/abort.ts`), `runAbortable` and `abortableShareReplay` (frames), and `BlockRuntimeZone.run` (block runtime).

## Data Conversion

- Only cast or convert values when there is a concrete type mismatch. Do not defensively guard against hypothetical representations (`=== '1' || === true || ...`).
- Serialize and deserialize in a single, centralized place per boundary (e.g. one `serializeRow`/`deserializeRow` pair for the storage client).

## Versioning and compatibility

`noemata` follows semantic versioning. Below `1.0.0`, a minor release may contain breaking changes and a patch release may not.

- **Breaking change.** A user must change their files, configuration, commands, or queries after upgrading: a removed or renamed authored field, expression, block, CLI command or flag, or config key, a removed or renamed pack view, scalar, measure, or route, or a changed meaning of one of these. A change that ships an upgrade migration converting the user's files and deployment ([workspace upgrades](dev-docs/workspace-upgrades.md)) is not breaking.
- **Changeset bump.** Use `patch` for a change with no breaking change, no migration script, no `schema_version` or `oldest_served_schema_version` change, and no changed DDL for engine resources: installing a patch release never requires `noemata upgrade`. Use `minor` for everything else. Add no `major` changeset below `1.0.0`. Start the changeset of a breaking change with `**Breaking:**` and state what the user must change.
- **One form per format.** Keep no deprecated alias, fallback reader, or second code path for an old format. Convert persisted formats with a migration script, and update every consumer of a changed internal API in place.
- **Migrations run from release to release.** Write a migration for a format that a release shipped. A format that existed only on `main` between two releases gets none, so `noemata@canary` builds have no upgrade path between each other.
- **Branches.** `main` is the next minor release. Each minor release has a `release/<major>.<minor>` branch cut from its tag, such as `release/0.2`. The branches of the two latest minor releases receive patches. A fix for a released version lands on `main` first and is cherry-picked to the release branches it belongs on. Older minor releases receive no patches.
- **Release labels.** Give every pull request against `main` exactly one of the labels `patch` and `next-minor` (`gh pr edit <number> --add-label <label>`). Use `patch` for a change that also belongs in the next patch release: a `patch` changeset or none, and no dependency on a change the latest release lacks. Add `patch-<major>.<minor>`, such as `patch-0.3`, beside `patch` for a change that also belongs in the next patch release of the earlier supported minor release; the label requires `patch`. `pnpm release:backport` cherry-picks the `patch` pull requests onto the latest release branch, and `pnpm release:backport --base release/<major>.<minor>` cherry-picks the `patch-<major>.<minor>` pull requests onto the earlier one. The pre-push guard requires exactly one release label on every open pull request against `main`, and `patch` beside every `patch-<major>.<minor>`.
- **Channels.** `pnpm release:prepare` opens the pull request of a release, and `pnpm release:publish` publishes the merged release to the `latest` dist-tag, the public repository, and the website (`.changeset/README.md`). A patch release of the earlier supported minor release publishes to the `release-<major>.<minor>` dist-tag and the `release/<major>.<minor>` branch of the public repository, and deploys no website. `pnpm release:snapshot` publishes the current commit to `canary` as a prerelease of the release its branch leads to: the next minor, or the next patch on a release branch. A package at `0.2.0` on `main` is published as `0.3.0-canary-<commit>`.
- **Integration packages.** The published compatibility range of a first-party integration package ends at the next breaking version of `noemata`. Add a changeset for every integration package to each minor release ([integration packages](packages/integrations/CONTRIBUTING.md)).
- **Demo.** `demo.noemata.sh` deploys release candidates, release tags, and release-branch tips. It does not deploy other commits of `main`, because they have no migrations between each other.
