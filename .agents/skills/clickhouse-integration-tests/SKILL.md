---
name: clickhouse-integration-tests
description: Install chDB and run the @noemata/clickhouse integration tests without a docker ClickHouse container. Use when validating `@noemata/clickhouse` end-to-end, or when a contributor wants the fast in-process suite without Docker.
---

# ClickHouse integration tests without Docker

The `@noemata/clickhouse` integration tests can run in two backends:

- **`chdb` (default).** In-process chDB. No docker, no port. ~10 s for
  the full suite (~320 tests). The only mode that works without
  Docker.
- **`docker`.** Boots a real ClickHouse container via
  `dev-cli/clickhouse_services`. Requires Docker on the runner. Toggle
  with `NOEMATA_CH_ENGINE=docker`.

The selector lives in `packages/clickhouse/src/shared/testing/test_engine.ts`.
Anything other than `docker` (incl. empty / unset) resolves to `chdb`.

## Install

```bash
pnpm install
```

`chdb@3.x` ships its prebuilt native addon in platform-specific npm
subpackages (`@chdb/lib-linux-x64-gnu`, `@chdb/lib-linux-arm64-gnu`,
`@chdb/lib-darwin-{x64,arm64}`), listed in `chdb`'s `optionalDependencies`.
pnpm installs the subpackage for the host `os` and `cpu`. The `.node` binding
and `libchdb.so` come from `registry.npmjs.org`; installation requires no C++
toolchain, Python, or `node-gyp`.

`chdb` stays in `allowBuilds` (pnpm-workspace.yaml) only so its no-op
`install` runs without an "Ignored build scripts" warning; nothing is
compiled.

## Run only the ClickHouse integration tests

The root `pnpm test:integration` invokes every integration suite in the
repo, including `apps/noemata-cli`, `apps/gantry`, and `apps/profiler`. The
`apps/noemata-cli` suite starts a ClickHouse Keeper container with Docker and
is skipped when the engine is `chdb`. To run only the ClickHouse suites, scope
the run:

```bash
NOEMATA_CH_ENGINE=chdb pnpm test:integration --project '@noemata/clickhouse/*'
```

The `--project` glob matches both `@noemata/clickhouse/shared` and
`@noemata/clickhouse/server` from
`packages/clickhouse/src/{shared,server}/vitest.integration.config.ts`.

For tighter feedback loops, target a single config:

```bash
NOEMATA_CH_ENGINE=chdb pnpm vitest run \
  -c packages/clickhouse/src/shared/vitest.integration.config.ts
```

## Validating against real ClickHouse

Whenever the chDB shim changes (anything under
`packages/clickhouse/src/shared/testing/chdb_*`, or the
`ExternalTablesExecutor` plumbing in `create_clickhouse_db_runtime.ts` /
`execute_with_external_tables.ts`), also run the docker backend before
merging:

```bash
NOEMATA_CH_ENGINE=docker pnpm test:integration --project '@noemata/clickhouse/*'
```

This catches divergences the shim might paper over (timezone handling,
multipart external tables, error shapes). This step requires Docker.

## Table engines in tests

- `createClickHouseFramesDB({ engine })`
  (`server/frames/clickhouse_frames_db.ts`) selects the engine for each
  dataset's collector tables listed in `COLLECTOR_TABLES`. With `Memory`,
  `memoryTableDDL`
  (`shared/testing/memory_table_ddl.ts`) keeps each table's columns and removes
  skip indexes and clauses after the engine. `MergeTree` uses the schema as
  written.
- Use `Memory` when a test inserts rows and reads them through views, frames,
  or workflows.
- Use `MergeTree` when a test relies on skip indexes, projections,
  `MATERIALIZE COLUMN`, `system.parts`, table-level `SETTINGS`, or `FINAL`.
  `Memory` rejects `ALTER … ADD INDEX` and has no parts.
- `Memory` returns rows in insertion order. Add `ORDER BY` when an assertion
  depends on row order.
- Production tables keep their configured engines: file-store tables use
  `ReplacingMergeTree`, rollup targets use `AggregatingMergeTree`, and
  coordination tables use `KeeperMap`.
- `createPackTables` and `otel_sink_round_trip.integration.test.ts` create OTel
  tables with `MergeTree`.

## In-memory planner refusals

- Each `@noemata/clickhouse/server` integration file checks its planner
  refusals in an `afterAll` hook. The check counts queries whose inputs are all
  in memory. It excludes queries that read database tables or views.
- Declare exact refusal counts by reason at module scope with
  `expectPlannerRefusals({ '<reason>': <count> })` from
  `workflows/planner_coverage_setup.ts`. A file with no declaration expects no
  refusals.
- A failure lists each refusal reason and one SQL example.
- Run the complete file to check all refusal counts. A test-name filter may
  omit queries that contribute to the declared counts.

## Troubleshooting

- **`Cannot find module 'chdb'`** or `ChdbPlatformUnsupportedError: no
native binding for <platform>` — the per-platform `@chdb/lib-*`
  subpackage didn't install. Re-run `pnpm install`; confirm the host is
  one of the four published platforms (linux/macOS × x64/arm64 — no
  musl, no Windows; use WSL2 on Windows).
- **`ChdbBinaryVersionMismatchError`** — a stale or cross-arch copy in
  `node_modules`. `rm -rf node_modules && pnpm install`.
- **Download 403s from GitHub during install** — you're on `chdb@2.x`,
  which fetches libchdb from a GitHub release during postinstall. Upgrade to
  `chdb@3.x`, which installs npm-hosted binaries.
- **`Failed to create connection`** — chDB only allows one `Session`
  per process. The test client registry caches one session per
  `sessionId` per worker (`pool: 'forks'`), so this only surfaces if
  the test does something pathological. See
  `packages/clickhouse/src/shared/testing/chdb_session_registry.ts`.
- **Tests pass on `chdb` but fail on `docker` (or vice versa)** — the
  two backends are kept in lockstep; a divergence is a bug. Common
  culprits:
  - Inserting bare DateTime strings (e.g. `'2024-01-01 00:00:00'`).
    They're parsed in the server's session TZ; docker is hardcoded
    UTC, chDB picks up the host TZ. Use unix-epoch seconds — see
    `utcSeconds(...)` in
    `create_clickhouse_db_runtime.integration.test.ts`.
  - Custom `clickhouse_settings` on `client.query` / `client.command` —
    the chDB shim does not forward them. (`exec` with `values` does
    render them into a `SETTINGS` clause.)
  - `client.exec` without `values` and a non-`ArrowStream` `FORMAT` —
    the shim supports ArrowStream (returned via
    `queryAsync(...).bytes()`) and `clickhouse_settings.default_format:
JSONEachRow`; other formats throw.
  - Keep shim inputs aligned with `@clickhouse/client`. The client rejects
    RowBinary in `insert()` because its values encoder only accepts CSV, TSV,
    CustomSeparated, and Parquet raw formats. Use `exec({ query, values })`
    for a custom `FORMAT`; see `dev-docs/clickhouse-engine.md`. Check whether
    the client accepts an input before adding it to the shim.
