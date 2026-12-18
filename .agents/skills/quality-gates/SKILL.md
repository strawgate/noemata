---
name: quality-gates
description: Noemata's pre-push quality-gate checklist — changeset, ClickHouse docs, chakra design-system skill, test coverage, JSDoc/@noemata/docs freshness, prose style, and dead code. ALWAYS use this before `git push`, before opening or updating a PR, or when asked to "check quality gates" / confirm a change is ready to ship. Advisory judgement gates that cover what `pnpm all` and the test suite don't.
---

# Quality gates

Review this checklist before every `git push` (and before opening or updating a
PR). These are judgement gates, not automated checks: for each one, confirm the
current change satisfies it, or note why it doesn't apply. State the outcome
explicitly so the user can see the gates were considered.

`pnpm all` and the relevant tests are assumed already green — these gates cover
what those don't.

The `pnpm pre-push` gate requires a clean working tree to start. Commit all
your work before pushing. The gate commits files its checks rewrite and carries
the review stamp forward. You do not need to rerun the quality gates.

Evaluate each gate against the PR **as a whole**, in its final state. Docs,
changesets, the PR description, and comments should describe the change without
narrating its commit history (no "now also does X", "removed the earlier Y",
or "switched approach to Z"). Re-assess the full change on every review pass.

## The gates

- **Changeset.** `noemata` is our single user-facing entry point, and changes
  cascade down to it through the dependency graph (`noemata-app` →
  `noemata-cli`). A change needs a changeset when its effect reaches users
  through `noemata`, regardless of whether the package is private or published.
  Changes to a `packages/*` library that alter user-visible behavior need a
  changeset. Changes limited to development or internal work (refactors, tests,
  tooling, comments) do not. Run `pnpm changeset` when a changeset is required.
  Choose the bump by "Versioning and compatibility" in `AGENTS.md`: below
  `1.0.0`, `patch` only for a change with no breaking change, migration,
  schema-version change, or engine-resource DDL change, `minor` otherwise, and
  never `major`. A breaking change starts its changeset with `**Breaking:**`.
- **Schema version.** Does the change affect which builds can serve a
  deployment? While no release serves `schema_version`, `pnpm all` rewrites
  that version's snapshot when the generated schemas change. When a release
  serves `schema_version`, raise it by one, add a `minor` changeset for
  `noemata`, and run `pnpm all` again. If this build cannot serve revisions
  from older builds (for example, after removing a field or renaming an
  expression), set `oldest_served_schema_version` to `schema_version`; from
  `noemata@1.0.0`, add a `major` changeset instead of a `minor` one. Raise the
  relevant version bound for changes the generated schemas do not capture,
  such as a changed field meaning, revision or head layout, engine-resource
  DDL, or shared workflow state. Remove snapshots that would misread the
  files. `pnpm all` detects generated schema changes only when a release
  serves that version.
- **Release label.** Give the PR exactly one of the labels `patch` and
  `next-minor` with `gh pr edit <number> --add-label <label>`. Use `patch` when
  the change also belongs in the next patch release: its changesets are `patch`
  or absent, and it does not depend on a change the latest release lacks.
  `pnpm release:backport` cherry-picks `patch` PRs onto the latest release
  branch. Add `patch-<major>.<minor>` beside `patch` when the change also
  belongs in the next patch release of the earlier supported minor release.
  A PR with a `minor` changeset, a migration, or a schema-version change is
  `next-minor`. The pre-push guard requires exactly one release label on every
  open PR against `main`, and `patch` beside every `patch-<major>.<minor>`.
- **Migration label.** If the PR adds a migration script, apply the `migration`
  label with `gh pr edit <number> --add-label migration`.
- **ClickHouse / SQL & the `noemata-clickhouse` skill.** For any non-mundane
  change to ClickHouse, frames, or SQL (`packages/clickhouse`,
  `packages/frames`, `*.sql`), was the `noemata-clickhouse` skill consulted
  (correctness traps, measures, pruning rules; `clickhouse-dev` for the live
  deployment and instance ops)? Bad frame SQL is often only caught at live
  render, not by `pnpm all`. **If the change taught us something new about
  ClickHouse, hold it to the skill bar before folding it in**: a new entry must
  be (a) verified against live data, (b) general beyond the PR that found it,
  and (c) something that changes what an agent does next time. Most PR
  learnings do not clear the bar — the PR description is their home. One that
  does gets folded into the existing rule it refines (replace text, never
  append a story; at most one measured number per rule) — in the skill
  **source** (`packages/integrations/noemata/skills/noemata-clickhouse/`),
  never the installed copy.
- **UI / Chakra.** For UI changes (`.tsx`, `packages/ui`, `packages/stories`),
  was the `chakra-design-system` skill consulted before writing any px/rem/hex,
  inline `_hover`/`transition`, or `useColorModeValue`?
- **Tests.** Does changed source have accompanying test coverage? New behaviour
  and bug fixes should add or update tests, or there should be a clear reason
  why coverage is unchanged.
- **Docs, JSDoc & the agent skills.** If a public export changed, is its JSDoc
  still accurate? These user/agent-facing surfaces go stale easily and must be
  updated when behaviour they describe changes — frame/block/expression schema,
  CLI commands or flags, and integration/pack changes are the usual triggers:
  - **`@noemata/docs`** (`packages/docs/content/docs/**`, served at `/docs` and
    installed into workspaces at `@frames/@noemata/docs/`) — and the hand-declared
    sidebar in `apps/website/astro.config.mjs` when pages are added, moved, or
    renamed.
  - **The shipped skills** — `noemata-overview` and `noemata-clickhouse`, both
    sourced under `packages/integrations/noemata/skills/`
    (the gitignored `.agents/skills/noemata-*` and `.claude/skills/noemata-*`
    copies are installed by
    `noemata integration reinstall` in `pnpm all` — edit the source). The overview's examples, pack names, and doc links; the
    ClickHouse skill per the gate above.
  - **The `clickhouse-dev` skill** (`.agents/skills/clickhouse-dev/`) — the
    live-deployment and instance-ops playbook, when this change alters the
    deployment, its manifests, or an ops procedure.
  - **The changed integration's `frames/README.md`** — every integration pack
    ships a data reference (sources → streams and their scoped scalars →
    entities and which have shipped surfaces → frames → measure honesty →
    limits), verified against live data. A change to the integration's views,
    frames, collector shaping, or a newly verified data fact updates the
    README in the same PR: it must stay **honest** (says what the data
    actually records, including dead metrics and gaps) and **complete** (every
    stream, scalar, entity surface, and route it names exists verbatim in the
    pack).

  When updating any skill or doc, hold it to `.agents/styles/prose.md`
  and the AGENTS.md density rule: operational rules only — no narration, no
  history ("this used to…", "we switched to…"), no restatement. Fold new facts
  into the existing structure rather than appending; if a section reads as an essay,
  rewrite it, don't add to it.

  Is the PR description up to date with the change as it now stands?

- **Prose.** Everything the change ships or says about itself — PR
  description, changeset, commit messages, docs, skills, code comments —
  follows [`.agents/styles/prose.md`](../../styles/prose.md). Re-read that file
  and check the sentences you wrote against its bad examples: personified code,
  contrast constructions, unnamed references ("the convention", "it"), empty
  qualifiers, and rationale glued onto a field description.
- **Dead code.** No leftover unused exports, files, or dependencies introduced
  (run `pnpm knip` if unsure).
- **AGENTS.md standards.** Does the change comply with the standards in
  `AGENTS.md` (naming, error handling, parallel fetching, no
  agent-initiated `TODO` stubs, no `any`/`as unknown as`, external variants,
  etc.)? Re-read the relevant sections and verify the change against them.

Expand this list as new gates are agreed.

## Recording the review

For agent pushes, the pre-push guard requires a stamp for every pushed commit.
Stamp the reviewed commit as the **last** step, after committing all gate-driven
fixes:

```bash
pnpm gates:mark
```

The stamp names HEAD as it stands, so a commit made after it leaves the push
blocked. When that happens, re-assess the new commits against the gates above
and stamp again — re-invoke this skill only when the checklist is no longer in
context. The marker keeps the 50 most recent stamps. For a stack, confirm every
branch against the gates and stamp each tip with
`pnpm gates:mark --stack <bottom branch> … <top branch>`.

`pnpm release:backport`, `pnpm release:prepare`, and `pnpm release:forward-port`
stamp the commits they push themselves; skip this skill for those pushes.
