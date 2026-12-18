---
title: 'OpenTelemetry'
description: 'The semantic layer every OTel-based dashboard builds on, plus the dashboards built on it — one pack, always installed.'
---

`@opentelemetry` is one of the three [always-installed](index.md#the-always-installed-integrations) integrations. The pack declares and reads the tables written by the [collector](../connect-data/send-telemetry.md), and includes dashboards built on those views. It adds no collector config of its own.

## What it installs

- **Base views** — `@opentelemetry/views/traces`, `views/logs`, `views/metrics_sum` / `metrics_gauge` / `metrics_histogram`, `views/profiles`, `views/storage`, and `views/combined`. The views expose names such as `ServiceName`, `DurationP95`, and `IsError` for other packs to import. See [Views](../frames/views.md).
- **Dashboards** — a hub with six sections: Overview, RUM, Infrastructure, Volume, Databases, and Reliability. Overview shows the alerts-and-changes rail, services with the largest error-rate changes, and the busiest services. The other sections cover browser apps, hosts and pods, ingest volume and storage, database calls, and failure triage. Separate listings show services, traces, hosts, and Kubernetes namespaces. Entity pages cover services, entry operations, RUM sessions, traces, hosts and processes, and Kubernetes namespaces, workloads, and pods. Service, host, namespace, and pod pages show alerts and recorded changes for that entity and its descendants. Service, host, pod, and process pages have a Profile tab: profiled CPU over time, an on-CPU [flame graph](../pages/blocks/visualization.md#blockflamegraph), and the top functions by self time. Frame and function drawers list the services, pods, hosts, and processes that spent CPU time in the frame or function, and estimate on-demand cost per year from the host's `host.type`, `cloud.provider`, and `cloud.region`. See [Collect profiles](../connect-data/collect-profiles.md) to set up profiling.

## Tables

The pack declares the eight tables written by the collector's ClickHouse
exporter as [`table` entries](../accelerators/database-resources.md#table).
[`collect.schema`](../reference/project-config.md#collect) selects whether the
entries are enabled. When `collect.schema` is unset, the owner is `noemata` and
the entries are enabled. The entries define the columns, indexes, and keys for
the tables:

| Table                                                        | Entry                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `otel_logs`                                                  | `@frames/@opentelemetry/views/logs/tables.resources.json`              |
| `otel_traces`                                                | `@frames/@opentelemetry/views/traces/tables.resources.json`            |
| `otel_metrics_sum`                                           | `@frames/@opentelemetry/views/metrics_sum/tables.resources.json`       |
| `otel_metrics_gauge`                                         | `@frames/@opentelemetry/views/metrics_gauge/tables.resources.json`     |
| `otel_metrics_histogram`                                     | `@frames/@opentelemetry/views/metrics_histogram/tables.resources.json` |
| `otel_metrics_exponential_histogram`, `otel_metrics_summary` | `@frames/@opentelemetry/tables.resources.json`                         |
| `otel_profiles`                                              | `@frames/@opentelemetry/views/profiles/tables.resources.json`          |

- With `noemata`, the entries are enabled and `managed: true`: `noemata publish` creates the tables and owns them. A table that the exporter created has no owner. `noemata init`, `noemata publish`, and `noemata upgrade` adopt it after approval: they ask in a terminal, and `--adopt-tables` approves without a prompt.
- With `collector`, the entries are disabled: the exporter creates the tables, the views read them as the database describes them, and publication sends no statement to them.
- `retention` of each entry follows `collect.schema.noemata.default_retention`: publication sets the tables' `TTL` to that duration. Without the setting the entries declare no retention.
- Eight enabled [`column` entries](../accelerators/database-resources.md#column) in `@frames/@opentelemetry/views/logs/acceleration.resources.json` store `ResourceAttributes['k8s.cluster.name']`, `['k8s.container.name']`, `['k8s.deployment.name']`, `['k8s.namespace.name']`, `['k8s.node.name']`, `['k8s.pod.name']`, `['k8s.pod.uid']`, and `['deployment.environment.name']` of `otel_logs`, with either owner. The exporter's `__otel_materialized_*` columns satisfy the entries. Publication adds a stored column to a table that lacks one. With `noemata`, the entries for `k8s.namespace.name` and `k8s.pod.name` also declare a bloom filter index: publication adds it to those two columns, the exporter's columns of an adopted table included, and builds it for the existing rows. With `collector` the entries declare no index, and publication sends no statement to an `otel_logs` that has the exporter's columns.
- Ten `column` entries in `@frames/@opentelemetry/views/profiles/acceleration.resources.json` store eight resource attributes, `service.namespace`, and `service.instance.id` from `otel_profiles`. The exporter creates matching `__otel_materialized_*` columns, so publication adds no columns for these entries. They are disabled when the collector owns the tables and [`collect.signals.profiles`](../reference/project-config.md#collect) is not `true`.
- `otel_profiles` holds one row per profile sample, with the stack as arrays of frame fields, leaf first. Its entry has the exporter's sort key, `(ServiceName, SampleType, toDateTime(Timestamp))`. The table's `text` indexes require ClickHouse 26.2 or later. The exporter writes the table only in a collector that runs a `profiles` pipeline, which `collect.signals.profiles` adds to the managed collector. With `collector` as the owner and `collect.signals.profiles` not `true`, the view reads an empty inline view instead of the table, which may not exist. `@opentelemetry/views/profiles` reads the table. See [Collect profiles](../connect-data/collect-profiles.md) for collector and eBPF profiler setup. The pack's data reference, installed at `@frames/@opentelemetry/README.md`, lists its scalars and measures.
- A metric table that an older exporter created has `DateTime64(9)` time columns and `MetricName String`, where the entries declare `DateTime` and `LowCardinality(String)`. With `noemata`, publication refuses such a table and does not adopt it: recreate it, or set `collect.schema` to `{ "collector": {} }`. With `collector`, the views read the table as it is, and `TimeUnix` holds nanoseconds there.
- The `@clickhouse`, `@otel_collector`, and `@noemata` packs read `otel_metrics_sum` and `otel_metrics_gauge` through `managed: false` entries that list the columns their views read. `collect.schema` enables those entries as it enables the pack's own.

## Settings

None beyond enabling — there's no `integrations.installed.opentelemetry` configuration.
