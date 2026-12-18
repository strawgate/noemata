---
title: 'Collect profiles'
description: 'Set up OpenTelemetry eBPF profiling and configure collectors to write CPU profiles to ClickHouse.'
---

Noemata reads continuous CPU profiles from the `otel_profiles` table in ClickHouse. The [OpenTelemetry integration](../integrations/opentelemetry.md) adds a **Profile** tab to service, host, pod, and process pages, with profiled CPU over time, an on-CPU flame graph, top functions by self time, and estimated annual on-demand CPU cost per frame or function.

Collecting profiles requires three pieces:

1. `collect.signals.profiles: true` in `noemata.json`, applied with `noemata publish`.
2. A collector running `otel/opentelemetry-collector-contrib` with a `profiles` pipeline that exports to ClickHouse.
3. A profiler on each Linux host or Kubernetes node, such as the [OpenTelemetry eBPF profiler](https://github.com/open-telemetry/opentelemetry-ebpf-profiler), forwarding profiles over OTLP to that collector.

For background on the signal and upstream components, see the [OpenTelemetry Profiles documentation](https://opentelemetry.io/docs/concepts/signals/profiles/), the [`otelcol-ebpf-profiler` distribution](https://github.com/open-telemetry/opentelemetry-collector-releases/tree/main/distributions/otelcol-ebpf-profiler), and the [ClickHouse exporter README](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/exporter/clickhouseexporter).

## Requirements and collector architecture

- **Two collectors for eBPF profiling.** The [`otelcol-ebpf-profiler`](https://github.com/open-telemetry/opentelemetry-collector-releases/tree/main/distributions/otelcol-ebpf-profiler) distribution includes the `profiling` receiver, `k8s_attributes`, `resource_detection`, `transform`, and OTLP exporters, and omits the `clickhouse` exporter. Run `otel/opentelemetry-collector-ebpf-profiler` on each Linux host or node and forward profiles over OTLP/gRPC to a collector running `otel/opentelemetry-collector-contrib` (version **0.156.0** or later) that writes to ClickHouse.
- **Pin both collectors to the same release.** The OTLP profiles signal uses a development protocol version checked by the receiving OTLP receiver. Run the same release tag on both `otel/opentelemetry-collector-ebpf-profiler` and `otel/opentelemetry-collector-contrib` (for example, `0.166.0`). Mismatched versions cause the receiving collector to reject profile batches.
- **Enable the profiles feature gate on both collectors.** Pass `--feature-gates=+service.profilesSupport` to both the eBPF profiler collector and the collector that writes to ClickHouse.
- **Linux kernel 5.10 or later (`amd64` or `arm64`) with tracefs.** The OpenTelemetry eBPF profiler runs on Linux only, requires kernel 5.10 or later, and attaches to the `sched_process_free` tracepoint through `/sys/kernel/tracing`. Loading eBPF programs and reading memory mappings of other processes require root (`UID 0`) and `CAP_BPF`, `CAP_PERFMON`, and `CAP_SYS_ADMIN` (or a privileged container with `hostPID: true`).

## Enable profiling in Noemata

Set `collect.signals.profiles` to `true` in `noemata.json`:

```json
{
  "collect": {
    "collector": { "external": { "hosts": "http://otel:4318" } },
    "signals": { "profiles": true }
  }
}
```

Run `noemata publish` after editing `noemata.json`. Publication writes `collect.signals.profiles` to `.settings.json` in the served revision and enables the Profile tab across the OpenTelemetry dashboards. Pages read the settings of the revision that contains them, so the Noemata server does not need a restart.

Table creation and **collector** restart order depend on [`collect.schema`](../reference/project-config.md#collect) (see [Who creates the tables](send-telemetry.md#who-creates-the-tables)):

- **`noemata` (default).** `noemata publish` creates `otel_profiles` and sets its `TTL` from `collect.schema.noemata.default_retention`. Configure `create_schema: false` on the ClickHouse exporter, and start or restart the ClickHouse-writing collector after `otel_profiles` exists. The exporter reads table columns when the collector starts; a collector started before the table exists leaves columns detected at startup empty until it restarts.
- **`collector`.** Set `create_schema: true` on the ClickHouse exporter and start or restart the collector with its `profiles` pipeline before running `noemata publish`. With `collect.signals.profiles` set to `true`, publication fails if `otel_profiles` does not exist yet.

## Collector configuration

Add a `profiles` pipeline to your `otel/opentelemetry-collector-contrib` collector and start it with `--feature-gates=+service.profilesSupport`. The snippet below shows only the profiling-relevant sections:

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317

processors:
  # Optional: stamp cluster and cloud attributes on Kubernetes profiles.
  transform/cluster_identity:
    error_mode: ignore
    profile_statements:
      - context: resource
        conditions:
          - resource.attributes["k8s.cluster.name"] == nil and (resource.attributes["k8s.namespace.name"] != nil or resource.attributes["k8s.node.name"] != nil)
        statements:
          - set(resource.attributes["k8s.cluster.name"], "${env:K8S_CLUSTER_NAME}") where "${env:K8S_CLUSTER_NAME}" != ""
          - set(resource.attributes["cloud.provider"], "${env:CLOUD_PROVIDER}") where resource.attributes["cloud.provider"] == nil and "${env:CLOUD_PROVIDER}" != ""
          - set(resource.attributes["cloud.platform"], "${env:CLOUD_PLATFORM}") where resource.attributes["cloud.platform"] == nil and "${env:CLOUD_PLATFORM}" != ""
          - set(resource.attributes["cloud.account.id"], "${env:CLOUD_ACCOUNT_ID}") where resource.attributes["cloud.account.id"] == nil and "${env:CLOUD_ACCOUNT_ID}" != ""

exporters:
  clickhouse:
    endpoint: tcp://clickhouse:9000?compress=lz4
    database: default
    # Keep false when Noemata owns the otel_* tables (the default).
    # Set true only when collect.schema is { "collector": {} }.
    create_schema: false

service:
  pipelines:
    # ... existing traces, metrics, and logs pipelines ...
    profiles:
      receivers: [otlp]
      processors: [transform/cluster_identity]
      exporters: [clickhouse]
```

`transform/cluster_identity` reads `K8S_CLUSTER_NAME` and the optional `CLOUD_PROVIDER`, `CLOUD_PLATFORM`, and `CLOUD_ACCOUNT_ID` from the collector's environment. Set `K8S_CLUSTER_NAME` on the collector; the pod Profile tab filters by cluster name.

When Noemata owns the schema (`create_schema: false`), ensure `otel_profiles` exists before the collector starts. In Kubernetes, add an init container that waits until `EXISTS TABLE default.otel_profiles` returns `1`.

### Resource attributes expected by Noemata

Each Profile tab and cost estimate reads specific resource attributes from `otel_profiles`:

| Attribute                                                | Used by                                                                     | How to populate                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service.name`                                           | Service Profile tab and leading sort key (`ServiceName`)                    | Set by the eBPF profiler from OpenTelemetry process context, `OTEL_SERVICE_NAME`, or `OTEL_RESOURCE_ATTRIBUTES`. Add a [`transform`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/transformprocessor) fallback processor for uninstrumented processes.                                                                                                                       |
| `k8s.node.name` or `host.name`                           | Host Profile tab (`HostName` reads `k8s.node.name` first, then `host.name`) | Set `k8s.node.name` via [`resource_detection`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/resourcedetectionprocessor) (`k8s_api`) or [`k8s_attributes`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/k8sattributesprocessor) in Kubernetes. On Linux VMs outside Kubernetes, set `host.name` via `resource_detection` (`system`). |
| `k8s.cluster.name`, `k8s.namespace.name`, `k8s.pod.name` | Pod Profile tab                                                             | Extract pod and namespace via `k8s_attributes` (associated by `container.id`) and stamp `k8s.cluster.name` on the profiler or central collector.                                                                                                                                                                                                                                                                      |
| `process.pid`                                            | Process (PID) Profile tab (matched with `HostName`)                         | Set by the `profiling` receiver.                                                                                                                                                                                                                                                                                                                                                                                      |
| `host.type`, `cloud.provider`, `cloud.region`            | Estimated annual on-demand CPU cost in the frame and function drawers       | Extract `host.type` (`node.kubernetes.io/instance-type`) and `cloud.region` (`topology.kubernetes.io/region`) from [Kubernetes well-known node labels](https://kubernetes.io/docs/reference/labels-annotations-taints/) and set `cloud.provider` to `aws`, `azure`, or `gcp`. On Linux VMs, use cloud `resource_detection` detectors.                                                                                 |

Without a `service.name` fallback processor, processes that do not export an OpenTelemetry process context or set `OTEL_SERVICE_NAME` / `OTEL_RESOURCE_ATTRIBUTES` write an empty `ServiceName`. Because `ServiceName` leads the `(ServiceName, SampleType, toDateTime(Timestamp))` sort key of `otel_profiles`, populating `service.name` also lets service-scoped queries prune by sort key.

## Kubernetes setup

Deploy `otel/opentelemetry-collector-ebpf-profiler` as a `DaemonSet` so every Linux node runs one profiler pod. Keep its image tag equal to your central `otel/opentelemetry-collector-contrib` collector (for example, `0.166.0`).

In release `0.166.0`, the `profiling` receiver defaults to on-CPU stack sampling at 20 samples per second per CPU, exports one batch every 5 seconds, and leaves off-CPU profiling disabled.

### Cloud provider compatibility

- **Supported clusters:** Standard Linux nodes on **GKE Standard**, **AWS EKS** (managed node groups, Karpenter, or self-managed EC2 nodes), **Azure AKS** (Linux node pools), and self-managed Kubernetes clusters running **Linux kernel 5.10 or later** (such as GKE Container-Optimized OS, EKS Amazon Linux 2023 or Bottlerocket, and AKS Ubuntu or Azure Linux). Older Amazon Linux 2 nodes running kernel 5.4 are below the 5.10 minimum.
- **Unsupported serverless compute:** **GKE Autopilot**, **AWS EKS Fargate**, and **AKS Virtual Nodes** disallow `hostPID: true`, `privileged: true`, or `hostPath` mounts and cannot run the eBPF profiler DaemonSet.
- **Cloud metadata without IMDS access:** The `k8s_attributes` configuration below reads `node.kubernetes.io/instance-type`, `topology.kubernetes.io/region`, and `topology.kubernetes.io/zone`, which the cloud controller manager populates on GKE, EKS, and AKS. `cloud.provider` (`aws`, `azure`, or `gcp`) and `k8s.cluster.name` are not standard node labels; stamping them via `transform/cluster_identity` on the central collector avoids querying cloud metadata endpoints (and avoids EKS IMDSv2 hop-limit configuration) from profiler pods.

### RBAC

Bind a `ServiceAccount` (`otel-profiler`) to a `ClusterRole` with these rules so `k8s_attributes` can watch node pods and resolve owning Deployments and CronJobs, and `resource_detection` (`k8s_api`) can read node and cluster UIDs:

```yaml
rules:
  - apiGroups: ['']
    resources: ['pods', 'namespaces', 'nodes']
    verbs: ['get', 'list', 'watch']
  - apiGroups: ['apps']
    resources: ['replicasets']
    verbs: ['get', 'list', 'watch']
  - apiGroups: ['batch']
    resources: ['jobs']
    verbs: ['get', 'list', 'watch']
```

### Profiler configuration

Mount this collector config at `/etc/otelcol/config.yaml`. Keep `container.id` in `k8s_attributes.extract.metadata`: the `k8s_attributes` processor requires at least one container attribute in `extract.metadata` for `container.id` pod association to match containers on `containerd` and `CRI-O`.

```yaml
receivers:
  profiling:
    # Use `none` on standard Linux nodes and `auto` in nested PID namespaces (k3d, kind).
    pid_namespace_translation_mode: ${env:PID_NAMESPACE_TRANSLATION_MODE}

processors:
  # Adds k8s.node.name, k8s.node.uid, and k8s.cluster.uid to every process,
  # including host processes outside pods.
  resource_detection/node:
    detectors: [k8s_api]
    override: false
    k8s_api:
      node_from_env_var: K8S_NODE_NAME

  k8s_attributes:
    auth_type: serviceAccount
    passthrough: false
    filter:
      node_from_env_var: K8S_NODE_NAME
    pod_association:
      - sources:
          - from: resource_attribute
            name: container.id
    extract:
      metadata:
        - k8s.cluster.uid
        - k8s.namespace.name
        - k8s.pod.name
        - k8s.node.name
        - k8s.deployment.name
        - k8s.statefulset.name
        - k8s.daemonset.name
        - k8s.job.name
        - k8s.cronjob.name
        - container.id
        - k8s.container.name
      labels:
        - tag_name: k8s.pod.label.app.kubernetes.io/$$1
          key_regex: 'app\.kubernetes\.io/(.*)'
          from: pod
        - tag_name: host.type
          key: node.kubernetes.io/instance-type
          from: node
        - tag_name: cloud.region
          key: topology.kubernetes.io/region
          from: node
        - tag_name: cloud.availability_zone
          key: topology.kubernetes.io/zone
          from: node

  # Populates service.name when the process does not declare one.
  transform/service_name:
    error_mode: ignore
    profile_statements:
      - context: resource
        conditions:
          - resource.attributes["service.name"] == nil
        statements:
          - set(resource.attributes["service.name"], resource.attributes["k8s.pod.label.app.kubernetes.io/name"]) where resource.attributes["k8s.pod.label.app.kubernetes.io/name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["k8s.deployment.name"]) where resource.attributes["service.name"] == nil and resource.attributes["k8s.deployment.name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["k8s.statefulset.name"]) where resource.attributes["service.name"] == nil and resource.attributes["k8s.statefulset.name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["k8s.daemonset.name"]) where resource.attributes["service.name"] == nil and resource.attributes["k8s.daemonset.name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["k8s.job.name"]) where resource.attributes["service.name"] == nil and resource.attributes["k8s.job.name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["k8s.container.name"]) where resource.attributes["service.name"] == nil and resource.attributes["k8s.container.name"] != nil
          - set(resource.attributes["service.name"], resource.attributes["process.executable.name"]) where resource.attributes["service.name"] == nil and resource.attributes["process.executable.name"] != nil

exporters:
  otlp_grpc:
    endpoint: collector:4317
    tls:
      insecure: true

service:
  pipelines:
    profiles:
      receivers: [profiling]
      processors:
        - resource_detection/node
        - k8s_attributes
        - transform/service_name
      exporters: [otlp_grpc]
```

### DaemonSet pod spec

The DaemonSet pod template requires `hostPID: true`, privileged root execution, and a read-only mount of `/sys/kernel/tracing`. Add `tolerations` for tainted nodes (such as dedicated database nodes) if you want profiles from those nodes.

```yaml
spec:
  serviceAccountName: otel-profiler
  hostPID: true
  containers:
    - name: otel-profiler
      image: otel/opentelemetry-collector-ebpf-profiler:0.166.0
      args:
        - --config=/etc/otelcol/config.yaml
        - --feature-gates=+service.profilesSupport
      securityContext:
        privileged: true
        runAsUser: 0
        runAsGroup: 0
      env:
        - name: K8S_NODE_NAME
          valueFrom:
            fieldRef:
              fieldPath: spec.nodeName
        - name: PID_NAMESPACE_TRANSLATION_MODE
          value: none
      resources:
        requests:
          cpu: 50m
          memory: 192Mi
        limits:
          memory: 512Mi
      volumeMounts:
        - name: config
          mountPath: /etc/otelcol
        - name: tracefs
          mountPath: /sys/kernel/tracing
          readOnly: true
  volumes:
    - name: config
      configMap:
        name: otel-profiler-config
    - name: tracefs
      hostPath:
        path: /sys/kernel/tracing
        type: Directory
```

### Nested PID namespaces (k3d, kind, Docker-in-Docker)

In container-based Kubernetes distributions such as k3d or kind, each node runs in a nested PID namespace and `/sys/kernel/tracing` is often an empty directory without tracefs mounted. Make two adjustments to the DaemonSet pod spec:

1. Set `PID_NAMESPACE_TRANSLATION_MODE` to `auto`. With `none`, the `profiling` receiver exits at startup with `system analysis request was not handled for pid`.
2. Add a privileged init container that mounts tracefs on the node before `otel-profiler` starts:

```yaml
initContainers:
  - name: mount-tracefs
    image: alpine:3.21
    command:
      - sh
      - -c
      - test -e /host/sys/kernel/tracing/events || mount -t tracefs tracefs /host/sys/kernel/tracing
    securityContext:
      privileged: true
    volumeMounts:
      - name: tracefs
        mountPath: /host/sys/kernel/tracing
        mountPropagation: Bidirectional
```

## Standalone Linux host setup

On a Linux VM or bare-metal host outside Kubernetes, run `otel/opentelemetry-collector-ebpf-profiler` on the host and forward profiles to your `otel/opentelemetry-collector-contrib` collector over OTLP/gRPC.

Use `resource_detection` to stamp `host.name` and cloud metadata (select `ec2`, `gcp`, or `azure` to match your host), and fall back from missing `service.name` to `process.executable.name`:

```yaml
receivers:
  profiling:
    pid_namespace_translation_mode: none

processors:
  resource_detection:
    # Replace `gcp` with `ec2` or `azure`, or omit on bare metal.
    detectors: [system, gcp]
    system:
      hostname_sources: [os]

  transform/service_name:
    error_mode: ignore
    profile_statements:
      - context: resource
        conditions:
          - resource.attributes["service.name"] == nil
        statements:
          - set(resource.attributes["service.name"], resource.attributes["process.executable.name"]) where resource.attributes["process.executable.name"] != nil

exporters:
  otlp_grpc:
    endpoint: collector.internal:4317
    tls:
      insecure: true

service:
  pipelines:
    profiles:
      receivers: [profiling]
      processors: [resource_detection, transform/service_name]
      exporters: [otlp_grpc]
```

Run the profiler container with host PID visibility, privileges, and `/sys/kernel/tracing` mounted read-only:

```sh
docker run -d --name otel-profiler \
  --pid=host \
  --privileged \
  -v /etc/otel-profiler/config.yaml:/etc/otelcol/config.yaml:ro \
  -v /sys/kernel/tracing:/sys/kernel/tracing:ro \
  otel/opentelemetry-collector-ebpf-profiler:0.166.0 \
  --config=/etc/otelcol/config.yaml \
  --feature-gates=+service.profilesSupport
```

### Local Linux development with Noemata's managed collector

On a Linux machine or Linux VM running Noemata's managed `binary` collector for local development, setting `collect.signals.profiles` to `true` in `noemata.json` adds a `profiles` pipeline to the generated collector configuration and starts the collector with `--feature-gates=+service.profilesSupport`:

```json
{
  "collect": {
    "collector": {
      "binary": { "version": "0.166.0" }
    },
    "signals": { "profiles": true }
  }
}
```

Pin `collect.collector.binary.version` to `0.156.0` or later and match the release tag of your local eBPF profiler. Restart the managed collector with `noemata compose stop` followed by `noemata compose up` (a running collector is not restarted by `compose up`), then run `noemata publish`. Point the local eBPF profiler's `otlp_grpc` exporter at the managed collector's gRPC port (`127.0.0.1:4317` by default, or `collect.collector.binary.grpc_port` when set; in a linked Git worktree, 4317 plus the worktree's port offset).

## Verify ingestion

Query `otel_profiles` in ClickHouse to confirm samples are arriving with the expected attributes:

```sql
SELECT
  ServiceName,
  ResourceAttributes['k8s.node.name'] AS node,
  ResourceAttributes['host.name'] AS host,
  SampleType,
  PeriodType,
  count() AS rows
FROM otel_profiles
WHERE Timestamp >= now() - INTERVAL 10 MINUTE
GROUP BY ServiceName, node, host, SampleType, PeriodType
ORDER BY rows DESC
LIMIT 20
```

Once rows appear, open the **Profile** tab on a service, host, pod, or process (PID) page in the OpenTelemetry dashboards:

- The tab displays on-CPU samples (`SampleType = 'samples' AND PeriodType = 'cpu'`). Other sample types sent over OTLP, such as off-CPU or heap profiles, are stored in `otel_profiles` and can be queried through `@opentelemetry/views/profiles`, though the built-in Profile tab filters to on-CPU samples.
- Symbolized frames appear in teal. Unsymbolized native frames appear in red, with consecutive unresolved frames from the same binary merged into one node. Because the ClickHouse exporter drops build IDs and mapping offsets, native frames without symbol names at collection time cannot be symbolized after ingestion.
- Selecting a frame opens the frame drawer with CPU time, self time, estimated annual cost, and the services, pods, hosts, and processes passing through that frame. Selecting a row in **Top functions by self time** opens the function drawer with sources, callers, callees, entities, and estimated cost.

## Troubleshooting

| Symptom                                                                             | Cause                                                                                                                       | Fix                                                                                                                                         |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Receiving collector rejects OTLP profile requests                                   | The eBPF profiler and the receiving collector run different releases.                                                       | Pin both images or binaries to the same version (for example, `0.166.0`).                                                                   |
| Collector fails at startup on the `profiles` pipeline                               | Missing feature gate.                                                                                                       | Pass `--feature-gates=+service.profilesSupport` to both the profiler and the ClickHouse-writing collector.                                  |
| Profiler exits with `neither debugfs nor tracefs are mounted`                       | `/sys/kernel/tracing` is not mounted in the container or on the node.                                                       | Mount `/sys/kernel/tracing` into the container. On k3d or kind nodes, mount tracefs with the `mount-tracefs` init container.                |
| Profiler exits with `system analysis request was not handled for pid N`             | The profiler runs inside a nested PID namespace with `pid_namespace_translation_mode: none`.                                | Set `pid_namespace_translation_mode: auto`.                                                                                                 |
| Profile tab shows **Profiles are not enabled**                                      | `collect.signals.profiles` is not `true`, or `noemata publish` has not run since changing it.                               | Set `collect.signals.profiles` to `true` in `noemata.json` and run `noemata publish`.                                                       |
| Profile tab fails with `UNKNOWN_TABLE` or `noemata publish` refuses profile columns | `collect.schema` is `{ "collector": {} }` and `collect.signals.profiles` is `true`, but `otel_profiles` does not exist yet. | Start the collector with a `profiles` pipeline and `create_schema: true`, then run `noemata publish`.                                       |
| Host Profile tab has data, but Service Profile tab is empty                         | Profiled processes have an empty `ServiceName`.                                                                             | Set `OTEL_SERVICE_NAME` / `OTEL_RESOURCE_ATTRIBUTES`, emit an OpenTelemetry process context, or add the `transform/service_name` processor. |
| Estimated annual CPU cost is missing in drawers                                     | Profile rows lack `host.type`, `cloud.provider`, or `cloud.region`.                                                         | Extract `host.type` and `cloud.region` from node labels (or cloud `resource_detection` detectors) and stamp `cloud.provider`.               |
