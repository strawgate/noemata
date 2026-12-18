---
title: 'Send telemetry'
description: 'Ingest OpenTelemetry traces, logs, and metrics through the bundled collector.'
---

Noemata bundles an OpenTelemetry collector and starts it with the rest of the stack. It receives OTLP, writes it to ClickHouse, and the [OpenTelemetry semantic-layer views](../integrations/opentelemetry.md) turn those tables into something frames can query. Anything that speaks OTLP — an application SDK, another collector, a sidecar — can point at it.

## OTLP endpoints

The collector listens for OTLP on two ports:

- **HTTP** on `4318`
- **gRPC** on `4317`

When set to `"auto"`, both ports use the worktree offset. Check [`noemata compose status`](../reference/cli-commands.md#compose-status) or the startup logs to see the resolved ports.

Point any OTLP exporter at the HTTP endpoint with the usual environment variable:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

That's all most SDKs need. An app instrumented with OpenTelemetry, started with that variable set, sends its traces, logs, and metrics straight into Noemata.

## What lands in ClickHouse

The collector's ClickHouse exporter writes to fixed tables:

- `otel_traces`
- `otel_logs`
- `otel_metrics_sum`, `otel_metrics_gauge`, `otel_metrics_histogram`, `otel_metrics_exponential_histogram`, `otel_metrics_summary`
- `otel_profiles`, written when a collector runs a `profiles` pipeline. Set [`collect.signals.profiles`](../reference/project-config.md#collect) to `true` to add the pipeline to the managed collector, or to state that an external collector runs one. See [Collect profiles](collect-profiles.md) for profiler and collector setup.

The [OpenTelemetry integration](../integrations/opentelemetry.md#tables) declares all eight tables. Its base views read logs, traces, sum, gauge, and histogram metrics, and profiles. Frames can import these views, which expose OpenTelemetry semantic names such as `ServiceName`, `DurationP95`, and `IsError`. See [Views](../frames/views.md) for details.

## Who creates the tables

[`collect.schema`](../reference/project-config.md#collect) in `noemata.json` selects who creates the tables. Unless configured otherwise, the deployment owns the tables whether the project uses a managed `binary` collector, an `external` collector, or no collector:

- `noemata` — the deployment's first publication creates the tables from installed packs' [`table` entries](../accelerators/database-resources.md#table). The managed collector uses `create_schema: false` and only inserts. `noemata compose up` starts ClickHouse, prepares the deployment, then starts the collector.
- `collector` — the collector's exporter creates the tables (`create_schema: true`). `noemata compose up` starts the collector before preparing the deployment.

## Configuring the collector

The collector is configured under `collect.collector` in `noemata.json`, and defaults to a managed binary Noemata runs for you:

```json
{ "collect": { "collector": { "binary": {} } } }
```

- `http_port` / `grpc_port` — a number, or `"auto"` (the default) for the offset-based ports above.
- `version` — pin a collector release.

You rarely edit the pipeline by hand. [Integrations](../integrations/index.md) configure the collector for you — adding receivers that tail log files, scrape database stats, or collect host metrics — and `noemata compose up` writes their collector configuration on every start.

### Using your own collector

An `external` collector is one you run:

```json
{ "collect": { "collector": { "external": { "hosts": "http://otel:4318" } } } }
```

Noemata does not configure or start an external collector. The deployment owns its tables by default, so configure the collector:

- Set `create_schema` to `false` in its ClickHouse exporter. `noemata compose up` prints a warning that names this step.
- Start the collector after the first publication, or restart it then. The exporter reads table columns when it starts. A collector started before a table exists logs `schema detection failed` and retries inserts. After the table appears, it delivers queued rows, but columns detected at startup, such as `EventName`, remain empty until restart.
- Keep `create_schema: false`. If the exporter creates a table before the first publication, the table has no owner. `noemata init --adopt-tables` or `noemata publish --adopt-tables` adopts it, or drop the table to continue.

Set `collect.schema` to `{ "collector": {} }` to let the exporter create and own the tables (`create_schema: true`). Use it for a collector whose existing tables have another layout than the pack declares, such as metric tables written by a collector older than 0.157.0, which store times as `DateTime64(9)`. A publication refuses a declared column whose catalog type differs. With `collector`, the first publication reads the tables that the exporter creates, so start the collector before `noemata init`.

## Verifying ingestion

After pointing something at the collector, confirm data is flowing:

- Open a dashboard the [OpenTelemetry integration](../integrations/opentelemetry.md) installed (services, traces, logs) and check that rows appear.
- Query the tables directly in ClickHouse — a non-zero `count()` on `otel_traces` or `otel_logs` for a recent time window means the pipeline is writing.

If nothing arrives, the usual causes are an exporter pointed at the wrong port (the worktree offset moved it) or an app that never had `OTEL_EXPORTER_OTLP_ENDPOINT` set.

## Monitoring the collector

The managed collector routes its internal metrics and logs through its OTLP receiver into ClickHouse every 30 seconds. Enable the [OTel Collector integration](../integrations/otel_collector.md) to install the `@otel_collector` dashboard, which shows receiver and exporter throughput, refused and failed items, sending-queue saturation, process health, and collector logs. A rising queue or burst of exporter errors can identify where the pipeline is stuck. The collector's stderr is also written to `.data/log/collector.log` if the pipeline stops. Other collectors appear on the dashboard when they send their own metrics and logs to Noemata; see the integration's [prerequisites](../integrations/otel_collector.md#prerequisites).
