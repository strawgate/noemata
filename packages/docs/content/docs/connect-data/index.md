---
title: 'Connect your data'
description: 'Point Noemata at ClickHouse and ingest OpenTelemetry traces, logs, metrics, and profiles.'
---

Frames read from tables in ClickHouse. Before a page shows anything, two things have to be true: Noemata is pointed at a database, and that database has data. This section covers both — where the rows live, and how they get there.

You can connect Noemata to an external ClickHouse server or ClickHouse Cloud that already receives your OpenTelemetry data, or let `noemata compose up` run a managed ClickHouse binary and OpenTelemetry collector alongside the app server.

## The pieces

- **A database.** ClickHouse holds every table a frame queries — your telemetry (`otel_traces`, `otel_logs`, `otel_metrics_*`, `otel_profiles`, or custom tables) plus Noemata's file store and coordination tables when running in `fs.remote` mode. Point at an external server / ClickHouse Cloud, or use the managed local binary.
- **A collector.** The bundled OpenTelemetry collector receives OTLP over HTTP and gRPC and exports to ClickHouse, or you can use your own collector pipeline writing to the ClickHouse OpenTelemetry schema.

## In this section

- **[Connect a database](connect-a-database.md)** — external ClickHouse / ClickHouse Cloud and managed binary configuration, ClickHouse accounts, user authentication (`sign_in`, `basic`, `run_as`), and row policies.
- **[Send telemetry](send-telemetry.md)** — ingesting OpenTelemetry traces, logs, and metrics through the collector.
- **[Collect profiles](collect-profiles.md)** — setting up OpenTelemetry eBPF profiling and collector pipelines for `otel_profiles`.

For installing pre-built semantic layers and pages for specific sources, see **[Integrations](../integrations/index.md)**. For accelerating queries with stored columns, projections, and rollups, see **[Accelerators](../accelerators/index.md)**.
