---
name: clickhouse-dev
description: Operating ClickHouse for Noemata development — the live GKE `otel-demo` deployment (the `dev-remote` target with real production OTel data), and managing ClickHouse instances (system-log TTLs, disk incidents, image pinning, users & grants, config diagnosis). Use when port-forwarding to / querying / operating the live deployment (`pnpm port-forward up` / `down` / `restart` / `status`), doing DDL on shared data, or debugging the ClickHouse instances behind dev stacks. For query correctness and performance technique, use `noemata-clickhouse`.
---

The live-deployment sections apply to maintainers with access to the Noemata demo cluster. The general sections (system-log TTLs, disk incidents, image pinning, users and grants) apply to any ClickHouse.

# ClickHouse operations in Noemata

This skill covers the ClickHouse instances used during Noemata development. Use
the shipped `noemata-clickhouse` skill for query and metric guidance. Find
engine and client implementation notes in call-site JSDoc and
`dev-docs/clickhouse-engine.md`.

## Dev targets

- **Per-worktree local** (`noemata compose up`, binary or docker): HTTP
  `8123 + <worktree offset>`, native `9000 + offset`; file store scoped to the
  worktree's own DB. Treat this instance as disposable and prototype DDL here.
- **chDB in-process** for `@noemata/clickhouse` integration tests
  (`NOEMATA_CH_ENGINE=chdb`, the default; `docker` for a real container) — see
  the `clickhouse-integration-tests` skill. chDB embeds its own engine
  (`chdb` 3.3.0 → ClickHouse 26.7.2.1, new analyzer enabled — verified via
  `enable_analyzer` and the MATERIALIZED-behind-`SELECT *` probe), which lags
  `pin.ts`. chDB is pinned by hand in the `pnpm-workspace.yaml` catalog, not by
  `sync:ch-pins`: bump it to the newest release whose embedded version does not
  exceed `pin.ts` (the `@chdb/lib-*` versions in its `optionalDependencies`
  name the engine line), then re-probe `SELECT version()` and run the suite on
  both engines. Verify version- and settings-sensitive behaviour against a
  real ClickHouse at the deployment's version.
- **The live GKE deployment** (below) — the `dev-remote` project target and
  its worktree variant `dev-ws`.

Frame SQL in shipped packs is not validated by `pnpm all` — render it live
(`noemata run`, `noemata test`).

## The live GKE deployment (otel-demo)

Holds **real production data** in the `default` DB: OTel-demo microservice
traffic plus `claude-code` and `noemata-*` telemetry. **Read freely; treat
writes with extreme care.** Any write — `INSERT` or DDL — only when genuinely
required, after confirming with the user, following the DDL safety protocol in
`noemata-clickhouse`'s performance reference.

`otel-demo-v3` runs the upstream OpenTelemetry demo 3.0.0 chart on the same
cluster (its own `otel-collector` in namespace `otel-demo-v3`), and its
ClickHouse exporter writes into `default` on the same ClickHouse pod. Shop
traces and metrics land in the same `default.otel_*` tables the noemata
central collector writes to, so queries against `default` cover both the
shop and the noemata self-telemetry. Container stdout from v3 pods is scraped
by the `default` DaemonSet too — those lines appear once in
`default.otel_logs`, unstructured, alongside the structured records the shop
services emit through OTLP.

| Fact           | Value                                                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cluster        | `noemata-otel-demo`, zone `europe-west4-a`                                                                                                                                                                        |
| kube context   | `gke_<project>_europe-west4-a_noemata-otel-demo`                                                                                                                                                                  |
| Namespace      | `otel-demo`                                                                                                                                                                                                       |
| ClickHouse pod | StatefulSet `clickhouse` → pod `clickhouse-0` (single-node, non-replicated)                                                                                                                                       |
| DB / user      | `default` DB, `default` user — full DDL, `readonly=0` on direct access                                                                                                                                            |
| Version        | pinned in `packages/demo/k8s/base/clickhouse.yaml`, kept in sync with `packages/clickhouse-sql/scripts/pin.ts` by `pnpm all`; never `:latest`.                                                                    |
| Driver         | `apps/dev-cli/src/deploy/deploy_otel_demo_gcp.ts` (`pnpm port-forward`) reaches the cluster. `packages/demo/k8s/gke` declares the cluster resources. The `noemata-demo` repository applies them with `deploy.sh`. |

The app path's security boundary is the CH user's own privileges — the
browser→CH `_proxy` pins `readonly` to `db.clickhouse.readonly` (default 1), but direct `default`-user access
(curl/kubectl) is unconstrained.

A read-only user (hosted viewer, demo) needs `GRANT SELECT` on the data DB
**and on `system.*`** — the app reads `system.databases` and
`system.completions`, so a data-only grant breaks database listing and SQL
autocomplete. When `db.clickhouse.cluster` is set, the `@clickhouse` history
logs and per-host state tables also require `GRANT REMOTE ON *.*`. Without
that grant, `clusterAllReplicas()` returns `ACCESS_DENIED` even with
`SELECT ON system.*`. `REMOTE` works with `readonly=1`. Existing users here:
`viewer` and `gantry_ro` (neither holds `REMOTE`).

`writer` (`clickhouse/writer.sql` in `noemata-demo`) also writes `noemata.*`
and only reads `default.*`. `./deploy.sh role viewer|writer` selects which of
the two accounts the demo viewer runs as. The instance sets
`default_materialized_view_sql_security = DEFINER`, so materialized views that
`writer` creates can run as `writer` on collector inserts. Check
`system.tables.definer` and drop or recreate those views before dropping
`writer` or revoking its `INSERT`; otherwise inserts into `default.otel_*` can
fail.

### Node placement

ClickHouse runs on the single-node `clickhouse` pool, which sets the label and
taint in its pool configuration. Other workloads run on `apps`, which has two
nodes and autoscales to three. See "Node pools" in the `noemata-demo` README
for the `gcloud` commands that create both pools.

GKE applies both to every node it creates for that pool, so they survive
auto-upgrade and auto-repair replacements. Never set them by hand with
`kubectl label` / `kubectl taint`: every pool auto-upgrades on the REGULAR
channel and recreates every node roughly monthly, which drops a hand-set label
and leaves `clickhouse-0` Pending until someone notices. Nothing alerts on that.

The StatefulSet's node affinity is preferred, so a missing label leaves
ClickHouse running on a shared node instead of Pending. Confirm placement after
any node replacement:

```bash
kubectl get pod -n otel-demo clickhouse-0 -o wide
```

The telemetry DaemonSets (`otel-agent`, `obi`, `otel-profiler`, and the shop
chart's collector) tolerate the taint. `NoSchedule` does not evict pods already
running on the node. Evict application pods individually after the replacement
pod lands; do not drain the database node. To move ClickHouse to a specific
node, cordon every other node, then delete `clickhouse-0`. ClickHouse requests
3 CPUs and 8 GiB RAM. It has a 10 GiB memory limit, an 8 GiB server memory
budget, and no CPU limit. It saturates all four vCPUs of an `e2-standard-4` on
its own.

### Reaching it

```bash
pnpm port-forward up
```

Run it from the repository root; the commands are `up`, `down`, `restart` and
`status`, and anything else exits with the usage line.

`up` binds `localhost:8123` (HTTP) + `localhost:9000` (native) → in-cluster
ClickHouse in `otel-demo`, and `localhost:8080` → `frontend-proxy` in
`otel-demo-v3`. It starts a detached supervisor and exits after every
selected tunnel binds its local port. Startup failures produce a nonzero exit
and name the log path. Repeated starts exit successfully and report the existing
supervisor. The supervisor restarts failed tunnels and writes logs to
`~/.noemata/logs/otel-demo-port-forward.log`. Drop targets with `--skip=clickhouse` or
`--skip=frontend-proxy`. The in-cluster collector's `:4318` is deliberately not
forwarded — sustained OTLP through the kube-apiserver SPDY stream collapses
with "broken pipe"; local apps emit to a local collector.

- If `localhost:8123` is dead, the tunnel isn't running — start it (needs
  `gcloud`/`kubectl` creds) or ask the user to.
- `up` checks each local port before spawning the supervisor and names the PID
  holding a taken one. A `kubectl port-forward` whose supervisor died without
  its process group keeps its listening socket while carrying no traffic, so a
  held port is an orphan to `kill`; it does not mean a tunnel is up.
- The `status` command runs `kubectl get pods/svc` for every namespace the
  port-forward targets use (`otel-demo` and `otel-demo-v3`). The detached
  supervisor and `status` fetch cluster credentials before calling `kubectl`.
- Applying cluster changes (the CH StatefulSet + ConfigMap, the infra-metrics
  DaemonSet, or the shop chart) is an operator action taken from the
  `noemata-demo` repository — `./deploy.sh infra` for the noemata-owned infra,
  `./deploy.sh otel-demo` for the shop chart. Neither is driven by this CLI.

### Querying over curl

Raw POST body, never url-encoded (`noemata-clickhouse` has the measurement
idiom):

```bash
curl -s 'http://localhost:8123/' --data-binary 'SELECT count() FROM otel_logs'
```

- Bind params via the URL query string (`?param_svc=frontend`) — multipart
  doesn't combine with a `--data-binary` body and silently drops the query.
- **Bound sparse-service scans by `Timestamp`.** `otel_logs` is
  time-bucket-first, so a `ServiceName='claude-code'` filter can't prune on
  this shared, noisy DB — always add a tight `Timestamp` bound.

### Verifying the pod directly (kubectl)

The port-forward is not authoritative — a stray local `noemata compose up` ClickHouse
can silently seize `localhost:8123` (its `hostName()` flips to your Mac). For
anything load-bearing, go through the pod:

```bash
kubectl exec -n otel-demo clickhouse-0 -- clickhouse-client -q "SELECT hostName(), version()"
kubectl exec -n otel-demo clickhouse-0 -- df -h /var/lib/clickhouse   # disk headroom
kubectl -n otel-demo logs clickhouse-0 --tail=200                     # boot / flush errors
```

### Changing a collector config

Three noemata-owned collectors, all in namespace `otel-demo`, declared under
`packages/demo/k8s/base/`. The central Deployment `otel-collector`
(`collector.yaml`) is the only ClickHouse writer. It receives OTLP from the
Noemata pods, the `otel-agent` DaemonSet (`agent.yaml`), and the singleton
`otel-k8s-cluster` Deployment (`cluster-collector.yaml`). The `otel-profiler`
DaemonSet (`profiler.yaml`) sends eBPF CPU profiles to the central collector's
`profiles` pipeline. On GKE, `gke/platform/patches/profiler-toleration.yaml`
schedules the profiler on the ClickHouse node. The GKE `obi` DaemonSet
(`gke/platform/obi.yaml`) sends network and TCP metrics to the central
collector. The central collector owns the `clickhouse-metrics:9363` Prometheus
target. Keep the central collector at one replica with
`strategy: Recreate`; node agents and forwarding collectors must not scrape the
target. External Noemata projects do not scrape
their database unless `integrations.installed.clickhouse.prometheus.endpoint`
is explicitly configured.

The central collector reads its cluster identity from the `K8S_CLUSTER_NAME` and
`CLOUD_*` variables an overlay sets.

- **`otel-agent` and `otel-k8s-cluster` run `otel/opentelemetry-collector-k8s`;
  `otel-collector` runs contrib**, because only contrib ships the ClickHouse
  exporter. Before adding a component to the first two, list what the image
  includes with `docker run --rm otel/opentelemetry-collector-k8s:<tag> components`.
  A missing component fails validation with `unknown type`.
- **Keep `otel-profiler` and `otel-collector` on the same collector release.**
  The OTLP receiver rejects profiles encoded with an unsupported development
  version. Both containers need `--feature-gates=+service.profilesSupport` for
  a `profiles` pipeline to validate. The profiler resolves pods by
  `container.id` and sets `service.name` on the node.
- **Edit configs in `packages/demo` and apply them from `noemata-demo`.**
  Run `./deploy.sh build <ref>` there to install the package. Then
  `./deploy.sh diff` compares the installed manifests with the live cluster
  and exits 1 when they differ.
  `./deploy.sh infra` prints the diff, asks, applies, and restarts each
  workload that mounts a changed ConfigMap; it refuses a ClickHouse StatefulSet
  change unless `ALLOW_CLICKHOUSE_RESTART=1`. The README's "Cluster
  infrastructure" section has the `validate` recipe for a collector config.
- **Upgrade demo content before rolling out a new build.** In `noemata-demo`,
  `./deploy.sh upgrade --dry-run` fetches and prepares local demo files, then
  previews the generic CLI upgrade. Drain on the old build and stop every
  runner before `./deploy.sh gke --confirm-workflows-stopped`. Review the full workspace
  publication; the command applies DDL and publishes before rolling out pods.
  Keep runners stopped after failure and retry the pending target recorded in
  `rollout.json`. Scaling to zero alone does not drain continuations.
- **The central collector enriches only records that carry a Kubernetes
  identity.** It receives OTLP forwarded on behalf of other resources:
  `otel-agent` records, runner detection records about their subject, and
  browser telemetry the viewer proxies. Never add a `from: connection` pod
  association to it, because that source IP belongs to the forwarder. Its
  `k8s_attributes` `pod_association` and `extract` must equal `otel-agent`'s;
  `packages/demo/src/k8s_attributes_parity.test.ts` enforces that. Region
  and zone come from the
  node's `topology.kubernetes.io/*` labels. `resource_detection` has no
  per-record condition, so add cluster-wide constants in
  `transform/cluster_identity`, whose `conditions` require a namespace, node
  or persistent volume and no `k8s.cluster.name`.
- **A singleton collector Deployment needs `strategy: Recreate`.** At
  `replicas: 1` the default RollingUpdate's 25% maxSurge rounds up to one
  extra pod, so a rollout briefly runs two collectors and double-counts every
  metric they emit. `otel-k8s-cluster` uses `Recreate` for this reason; any
  similar cluster-singleton scraper (events, cluster metrics, volume
  metadata) needs the same.
- **Collector releases from 0.149.0 onward rename component types**, one
  component per release (`host_metrics` in 0.151.0, `resource_detection` in
  0.153.0). The old spellings still work as deprecated aliases and warn on
  start, so a stale name gets shipped silently. A collector older than the
  release that renamed a component rejects the new name. Before adding or renaming a component, read its upstream
  `metadata.yaml` — that file carries `type:` and `deprecated_type:`. The
  `otlp` exporter became `otlp_grpc` (and `otlphttp` became `otlp_http`),
  while the `otlp` **receiver** kept its name; before renaming anything
  called `otlp`, check which kind it is.
- **`k8s_events` does not backfill across a receiver restart.** Its
  `discard_older_events_since_start` filter runs after replay, so setting
  `storage:` does not help — a rollout drops every event between stop and
  start. Assume any `k8s_events` window that overlaps a rollout is missing
  data.

## Managing an instance (incident-derived rules)

The deployment owns the `01-system-logs.xml` system-log TTLs and the
`02-keeper.xml` embedded single-node Keeper (client 9181 / Raft 9234,
container-local; backs the KeeperMap coordination tables under
`/keeper_map`), both in `clickhouse-otel-collector.yml` in `noemata-demo`.

The collectors do not create the `otel_*` tables or set their TTL: both
ClickHouse exporters (`packages/demo/k8s/base/collector.yaml`,
`packages/demo/shop/values.yaml`) set `create_schema: false`. A publication
of the Noemata deployment that owns the tables creates them and sets their
retention from the packs' `table` entries. The `otel-collector` init
container waits until the eight exporter tables exist, so a pod stuck in
`Init` on a new ClickHouse means that no publication has created them.

- **Batch ClickHouse exports in the exporter's `sending_queue`.** Keep the
  standalone `batch` processor out of the ClickHouse pipelines: its 200 ms
  flush produces small MergeTree parts at this deployment's volume. The
  manifest pins the collector image and batches at 5,000 items or 5 seconds;
  preserve both when changing the collector.

- **Disk-full deadlocks `TRUNCATE`** (it needs to reserve ~1 MiB it doesn't
  have). Break it with `DROP TABLE … SYNC` on junk/orphan tables first (DROP
  reserves nothing; `SYNC` skips the deferred-drop delay), then `TRUNCATE`
  the bloated log. The usual culprit is the stock system-log suite with no
  TTL (`text_log`, `trace_log`), not the `otel_*` data.
- **TTL must live in config, not runtime.** A restart rebuilds config-managed
  system logs and strips any runtime `ALTER … MODIFY TTL`. Durable retention
  = `<ttl>` in the `<*_log>` section of the manifest. (`otel_*` TTLs are not
  config-managed and do survive restart.)
- **Never add `<ttl>` to a system log the stock config defines with an
  explicit `<engine>`** (e.g. `opentelemetry_span_log`). ClickHouse refuses
  engine+ttl together and the server won't boot (exit 36 →
  CrashLoopBackOff). Put the span log's seven-day TTL inside its `<engine>`
  definition in `opentelemetry.xml`. The 13 logs in `01-system-logs.xml` are safe only
  because stock defines them with `<partition_by>` and no `<engine>`.
- **Keeper config changes need a pod restart** (the `config.d` drop-in is
  read at boot), and KeeperMap rows live in Keeper **memory** — the
  scheduler's housekeeping `sweep` is what bounds per-occurrence claim
  growth; a wedged deployment can inspect rows via
  `SELECT * FROM <db>.<prefix>_coordination` and znodes via
  `SELECT * FROM system.zookeeper WHERE path = '/keeper_map'`.
- **Pin the image; never `:latest`.** When `:latest` drifts past the on-disk
  system-log schema, every restart renames `system.*_log` → `<name>_N`,
  orphaning data and resetting dashboards.
- **A `<startup_scripts>` entry gated on an `otel_*` table needs two
  boots** — startup scripts run before a publication can have created the
  table, and `throw_on_error: false` skips silently with no retry. Check the
  `span_log_to_otel_traces` MV exists
  (`SELECT count() FROM system.tables WHERE name = '…'`); restart ClickHouse
  if it is 0 and `otel_traces` has since been created.
- **Diagnose config changes safely** with a throwaway `clickhouse-server`
  inside the pod — temp `--path`, high ports, against a **copy** of the real
  config. Reproduces boot errors without touching the live server.
- **`otel_logs` carries a hand-added projection** — `proj_service_time
(SELECT * ORDER BY ServiceName, Timestamp)`, in **no** shipped schema file
  (a fresh deployment won't have it), ~4.7 GiB beside the ~9.2 GiB base. It
  is what makes sparse-service log scans cheap; the claude-code transcript
  queries are written projection-eligible (native-`WHERE` only) to ride it.
  Eligibility rules: `noemata-clickhouse` performance reference; usage via
  `system.query_log.projections`.

## Cluster DDL (deferred design decision)

There is no general OSS-cluster DDL story yet (Cloud and single-node work).
When needed, the chosen path is the **`Replicated` database engine**: create
Noemata DBs as `ENGINE=Replicated` and keep emitting plain table DDL
(auto-`ReplicatedMergeTree`, no `ON CLUSTER`/macros), gated on
server-capability detection.
