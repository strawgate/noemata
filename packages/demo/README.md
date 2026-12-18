# @noemata/demo

This package contains the Kubernetes manifests for the Noemata demo platform, Helm values for the OpenTelemetry demo shop, and shop frames. The GKE overlay runs the hosted demo at demo.noemata.sh. `noemata demo start` deploys the local overlay to a k3d cluster. With `--clickhouse-url <url>`, the CLI removes the in-cluster ClickHouse objects and configures both ClickHouse exporters to write to the remote server (`apps/noemata-cli/src/demo/remote_manifests.ts`).

## Layout

| Path                              | Holds                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s/base/`                       | ClickHouse, the central collector, the node agent, the cluster collector, the eBPF profiler and the shop-smoke CronJob, in namespace `otel-demo`. Nothing in it names a cluster.                                                                                                                                                                                        |
| `k8s/gke/platform/`               | The base plus OBI (OpenTelemetry eBPF Instrumentation), node-pool scheduling, the GCP cluster identity, and `collector-internal`. OBI runs on every node and sends network flow and TCP metrics to the central collector. `collector-internal` exposes the central collector's OTLP/HTTP port through an internal load balancer that admits the `noemata-ci` pod range. |
| `k8s/gke/noemata/`                | The Noemata viewer and workflow-runner Deployments, plus the collector that forwards their telemetry. The deploy script substitutes `REPLACE_WITH_IMAGE`. `k8s/gke/` combines both overlays for a cluster-wide diff.                                                                                                                                                    |
| `k8s/local/`                      | The base with a 2 GiB ClickHouse instance, bounded collectors and profiler, the profiler's k3d node setup, the local cluster identity, and NodePorts 30123 (ClickHouse HTTP) and 30900 (ClickHouse native).                                                                                                                                                             |
| `shop/values.yaml`                | Shared chart values. `values.gke.yaml` and `values.local.yaml` add the cluster identity, scheduling, and service exposure. The local file exposes `frontend-proxy` on NodePort 30080.                                                                                                                                                                                   |
| `shop/values.profile.<name>.yaml` | The component selection of each profile in `src/profiles.ts`.                                                                                                                                                                                                                                                                                                           |
| `shop/chart.json`                 | The chart repository, name, version, release name and namespace.                                                                                                                                                                                                                                                                                                        |
| `shop/rendered/`                  | `helm template` output per profile for the local cluster, plus `inputs.json` with the digests of the files it was rendered from.                                                                                                                                                                                                                                        |
| `frames/`                         | The authored shop frames: the `otel-demo` hub, service pages under `@opentelemetry/services/`, shop templates, detector overrides, and accelerator resources. Integration installation copies these files into a workspace's `@frames/` directory. `noemata demo start` copies them except the files in `HOSTED_ONLY_FRAME_FILES` (`src/local_frames.ts`).              |

The changes-detector overrides for service error rate, service-version latency,
and database latency use workflow version 2. They query through normal rollup
routing with best-effort raw fallback. Publishing these versions resets their
cursors and component checkpoints. The overrides do not create rollups.

## Rendering the shop

```sh
pnpm --filter @noemata/demo render
```

Requires `helm`. `rendered_inputs.test.ts` fails while `shop/rendered/` is
older than `chart.json` or a values file.

## Applying an overlay

```sh
kubectl create namespace otel-demo
kubectl apply -k packages/demo/k8s/local
kubectl create namespace otel-demo-v3
kubectl apply -n otel-demo-v3 -f packages/demo/shop/rendered/standard.yaml
```

The central collector reads its cluster identity from the `K8S_CLUSTER_NAME`,
`CLOUD_PROVIDER`, `CLOUD_PLATFORM` and `CLOUD_ACCOUNT_ID` variables that each
overlay sets on the `otel-collector` Deployment. The shop collector gets the
same identity from the environment values file.

## Telemetry tables

The central and shop collectors write to ClickHouse with `create_schema: false`.
They do not create tables or set TTLs. When `collect.schema` assigns the
`otel_*` tables to Noemata, the deployment's publication creates them from
pack declarations. `src/exporter_tables.ts` lists the tables.

- The `otel-collector` init container waits for every table. The `noemata demo start` command prepares the deployment before the collector starts.
- The shop collector has no table wait. Apply the shop after the tables exist,
  as `noemata demo start` does, or restart its collector. The exporter reads
  table columns when the collector starts.

## Profiles

The `otel-profiler` DaemonSet (`k8s/base/profiler.yaml`) runs the
`otelcol-ebpf-profiler` distribution on every node in both overlays. It samples
each process's on-CPU stack at 20 samples per second per CPU, associates each
process with its pod through `container.id`, and sends profiles to the central
collector over OTLP/gRPC.

- The profiler reads `service.name` from the process's OpenTelemetry context or
  environment. If neither provides a name, the collector uses the pod's
  `app.kubernetes.io/name` label, Deployment, StatefulSet, DaemonSet, Job, or
  container name, in that order. If those sources have no name, it uses the
  executable name.
- The central collector's `profiles` pipeline writes to `otel_profiles`.
- A k3d node is a Docker container with its own PID namespace and no tracefs
  mount. `k8s/local/patches/profiler-k3d-node.yaml` sets
  `pid_namespace_translation_mode: auto` and adds an init container to mount
  tracefs on the node. These settings let the profiler run on clusters created
  by earlier `noemata demo start` commands without extra k3d options. Without
  PID translation, the receiver exits at startup with
  `system analysis request was not handled for pid N`. Without tracefs, it
  exits with `neither debugfs nor tracefs are mounted`. The profiler samples
  processes in the k3d node, including processes running in pods.
- The profiler and the central collector pass
  `--feature-gates=+service.profilesSupport`. The OTLP receiver rejects a
  profiles development version it does not know, so keep both images on the
  same collector release. `profiler.test.ts` checks both.

## ClickHouse metrics

The central `otel-collector` owns the `clickhouse-metrics:9363` Prometheus target.
Keep it at one replica with `strategy: Recreate` to prevent overlapping scrapes
on rollout. The scrape target is part of the collector Pod template through
`CLICKHOUSE_PROMETHEUS_TARGET`, so enabling or changing the target triggers a rollout.
Node agents, the shop collector, and the Noemata forwarding collector
must not scrape this target. The metrics Service is ClusterIP in both overlays;
the local demo's HTTP/native NodePorts do not expose metrics.
