# @noemata/demo

## 0.4.0

### Minor Changes

- b5878f8: The GKE overlay runs the OpenTelemetry eBPF profiler as the `otel-profiler` DaemonSet on every node. It associates process profiles with Kubernetes pods through `container.id` and sets `service.name` from the process context or, when absent, from the workload or executable name.

  The central collector writes profiles to `otel_profiles`. The collector's init container and `noemata demo start` wait for that table, so the demo requires a Noemata release whose `@opentelemetry` pack declares it. The demo's contrib and Kubernetes collectors, including the shop collector, move from 0.160.0 to 0.166.0. In 0.166.0, `kubelet_stats` computes CPU usage from the change in CPU time between scrapes and omits CPU usage on the first scrape after startup.

### Patch Changes

- 1d5efa1: `noemata demo start` runs the eBPF profiler on the local k3d cluster, so CPU profiles of the cluster's processes reach `otel_profiles` as they do in the hosted demo. The local overlay mounts tracefs on the k3d node and enables PID namespace translation; clusters created by earlier releases need no change.
- cbb7d01: The demo service pages for ad, checkout, currency, fraud-detection, payment, product-catalog, recommendation, and shipping now include the Profile tab.

## 0.3.2

### Patch Changes

- 37ee0de: The GKE overlay adds the `collector-internal` Service, which exposes the central collector's OTLP/HTTP port inside the VPC. The Service admits traffic from the `noemata-ci` pod range and uses the regional internal address reserved as `collector-internal`.

## 0.3.1

## 0.3.0

## 0.2.1

## 0.2.0

### Minor Changes

- 70988b0: `@noemata/demo@0.2.0` is the first published version. It contains the Kubernetes manifests for the Noemata demo platform, chart values for the OpenTelemetry demo shop, and frames for the shop. `noemata demo start` deploys the copy bundled with the CLI. Its version follows `noemata`.
