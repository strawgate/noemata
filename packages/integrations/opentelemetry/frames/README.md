# OpenTelemetry — data reference

Workflow defaults in this reference apply only when the deployment sets
`workflows.enabled: true` in `noemata.json` (default `false`; setup offers
`true`). Sync instances never schedule. Workflow overlays that you commit can
disable individual rules or configure the site-specific opt-ins.

Recommendation workflows attach `recommend: { title, body, name?, where?, attributes? }`
to a detection, optionally with alert lifecycle settings. Events use
`noemata.detection.<kind>`; recommendation attributes enrich the same event.
Use `emit.log.body` for custom event bodies and `recommend.body` for advice.
Detector `emit` and `alert.emit` independently replace or disable their defaults.
Identity-change properties use `change: { name, of, from, to }`.

The `@opentelemetry` pack turns the tables the [OTel Collector ClickHouse
exporter][exporter] writes into a semantic layer plus a set of dashboards.
This document is the reference for **what data exists and how to query it**;
every claim below was verified against a live ingest (the OTel demo — 19
services, 9 SDK languages, ~5 M spans/day — plus kubeletstats/k8scluster,
hostmetrics, dockerstats, Kafka JMX and browser RUM).

[exporter]: https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/exporter/clickhouseexporter

## The tables

The pack declares eight tables written by the collector's ClickHouse
exporter. The seven log, trace, and metric entries match the columns, types,
and sort keys created by collectors 0.158.0 through 0.166.0 on
ClickHouse 26.10. Collectors 0.165.0 and later create every column with
`ZSTD(3)` instead of the declared `ZSTD(1)`, and collectors 0.164.0 and later
add the skip index `idx_event_name` to `otel_logs`. When the deployment adopts
a table that such a collector created, publication reports each column whose
codec differs as a notice and changes nothing. The `otel_profiles` entry
declares the columns, types, codecs, `text` indexes, and sort key of the table
that collector 0.166.0 creates.

| Table                                | Signal                     | Entry in                   | Declared sort key                                                                      |
| ------------------------------------ | -------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `otel_traces`                        | spans                      | `views/traces/`            | `(ServiceName, SpanName, toDateTime(Timestamp))`                                       |
| `otel_logs`                          | log records                | `views/logs/`              | `(toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp)`                            |
| `otel_metrics_sum`                   | counters                   | `views/metrics_sum/`       | `(ServiceName, MetricName, toStartOfHour(TimeUnix), cityHash64(Attributes), TimeUnix)` |
| `otel_metrics_gauge`                 | gauges                     | `views/metrics_gauge/`     | same as `otel_metrics_sum`                                                             |
| `otel_metrics_histogram`             | explicit-bucket histograms | `views/metrics_histogram/` | same as `otel_metrics_sum`                                                             |
| `otel_metrics_exponential_histogram` | exponential histograms     | the pack root              | same as `otel_metrics_sum`                                                             |
| `otel_metrics_summary`               | summaries                  | the pack root              | same as `otel_metrics_sum`                                                             |
| `otel_profiles`                      | profile samples            | `views/profiles/`          | `(ServiceName, SampleType, toDateTime(Timestamp))`                                     |

- **Who creates the tables.** `enabled` of each entry reads
  `collect.schema.owner` from the deployment settings, through the `enabled`
  expression template of `collector_tables.templates.json`. `collect.schema`
  of `noemata.json` sets the owner; without it the owner is `noemata`.
  - With `noemata`, the entries are enabled and `managed: true`: publication
    creates each table with the deployment as its owner and adds a missing
    declared column.
  - With `collector`, the entries are disabled: the exporter creates the
    tables, publication compares nothing and sends no statement to them, and
    `noemata validate` checks the views against no declaration.
- **Retention.** `retention` of each entry reads `collect.schema.default_retention`
  and names `Timestamp` (logs, traces, and profiles) or `TimeUnix` (metrics)
  as its column.
  Publication sets the table's `TTL` to that duration. Without the setting
  the entries declare no retention and publication leaves a table's `TTL`
  clause as it is. With `collector`, the exporter's `ttl` sets the retention.
- **What a view table reads.** With `noemata`, `logs`, `traces`,
  `metrics_sum`, `metrics_gauge`, `metrics_histogram`, and `profiles` bind to
  the entry in their folder. The view cannot use columns omitted from its entry.
  With `collector`, they read the columns that the catalog lists for the
  table. No view reads `otel_metrics_exponential_histogram` or
  `otel_metrics_summary`; the pack root declares them so that publication
  creates every table the exporter inserts into.
- **Exponential histograms and summaries are not displayed.** The JVM and
  Node.js garbage-collection charts read `jvm.gc.duration` and
  `v8js.gc.duration` from `otel_metrics_histogram`; base-2 exponential
  histograms leave those charts empty. The Prometheus summary
  `go_gc_duration_seconds` is not shown. The metrics-only service overview
  lists cumulative sums and gauges.
- **Older tables.** The exporter of an earlier collector version created the
  metric tables with `DateTime64(9)` time columns, `MetricName String`, and
  a sort key of `ServiceName`, `MetricName`, `Attributes`, and
  `toUnixTimestamp64Nano(TimeUnix)`.
  - With `collector`, views and rollups read such a table as it is. Its
    `TimeUnix` holds nanoseconds where the declared column holds whole
    seconds: `max(TimeUnix)` returns `DateTime64(9)` there, and
    `uniqExact(TimeUnix)` counts the points of one second separately.
  - With `noemata`, publication refuses the metric entries on such a table
    because `TimeUnix` has type `DateTime64(9)` and the entry declares
    `DateTime`. Publication does not adopt the table.
    Recreate the table in the declared layout, or set `collect.schema` to
    `{ "collector": {} }`.
- **Profiles need a profiles pipeline.** The exporter writes
  `otel_profiles` only in a collector that runs a `profiles` pipeline with
  the `service.profilesSupport` feature gate. Setting
  `collect.signals.profiles` to `true` adds the pipeline and feature gate to
  the collector that Noemata manages. The table's `text` indexes require
  ClickHouse 26.2 or later.
- **Objects the pack does not declare.** No entry declares
  `otel_traces_trace_id_ts` or the materialized view
  `otel_traces_trace_id_ts_mv` that fills it, and no view reads them. With
  `noemata` neither object exists. With `collector` and
  `create_schema: true` the exporter creates both.

Consequences worth knowing:

- **Traces and metrics prune by service.** `ServiceName` leads their sort
  keys, so a service- or metric-scoped query reads only its own rows. Whole-
  table scans (the service map) are proportional to the time window instead.
- **Logs prune by time, not service.** The five-minute bucket leads, so a
  sparse service's logs still scan every in-window bucket; a service
  predicate only narrows inside each one. Log surfaces consolidate to one
  query per page rather than one per stat.
- **Retention is bounded.** With `collect.schema.noemata.default_retention` set, "all time" means
  the retention window, a paired comparison needs 2× the window inside it, and
  trace lookups older than that return nothing. The demo project sets `7d`.
- `otel_traces` has a `TraceId` bloom-filter index: **equality probes on a
  trace id are cheap** anywhere in the window. It also carries bloom filters
  on attribute keys/values and a `Duration` minmax index.
- **Metric `TimeUnix` and `StartTimeUnix` are second-precision `DateTime`**
  in tables that collector 0.157.0 or later created, and `DateTime64(9)` in
  older ones. ClickHouse's Arrow output encodes a `DateTime` column as
  `UInt32`. A query output that returns either column with its own type
  reaches a page as a number. An `@expr/use` in a `from:` or `union_all` slot
  also crosses into the outer query as an external table, where `DateTime`
  becomes `UInt32`. Cast returned values with `toDateTime64(..., 9)`;
  `packages/integration-testing/src/pack_datetime_outputs.test.ts` checks pack
  outputs for uncast `TimeUnix` expressions.
- **Infrastructure metrics carry no service.** Every k8s _metric_ receiver
  writes under `ServiceName = ''` (63 metric names, 248 k gauge rows/h), so the
  leading sort column is a constant and `MetricName` is the only prefix left
  pruning. A query scoped by an entity attribute alone reads every metric
  that carries it — measured **213,915 rows across 114 distinct metric
  names** carrying `k8s.node.name` in one hour, in the gauge table alone.
  Kubernetes **events** carry no service either, and like the metrics they are
  scoped by what produced them — `ScopeName`, the receiver's own scope.
- **Entity- and host-scoped scans over traces don't prune at all**
  (`HostName`, `K8sPodName`, `K8sNamespaceName` are resource-attribute
  expressions, not sort-key columns). Those surfaces run on short default
  windows and cost proportionally more as the window widens.

## The views (semantic layer)

Page-less base views under `views/` define every semantic-convention binding
once; dashboards and third-party packs (the Claude Code dashboard among them)
build on them via `imports` / `view.tables[].from.frame`:

| View                                     | Table                         |
| ---------------------------------------- | ----------------------------- |
| `@opentelemetry/views/traces`            | `otel_traces`                 |
| `@opentelemetry/views/logs`              | `otel_logs`                   |
| `@opentelemetry/views/metrics_sum`       | `otel_metrics_sum`            |
| `@opentelemetry/views/metrics_gauge`     | `otel_metrics_gauge`          |
| `@opentelemetry/views/metrics_histogram` | `otel_metrics_histogram`      |
| `@opentelemetry/views/profiles`          | `otel_profiles`               |
| `@opentelemetry/views/combined`          | all five                      |
| `@opentelemetry/views/alerts`            | `otel_logs` (alert records)   |
| `@opentelemetry/views/recommendations`   | `otel_logs` (recommendations) |
| `@opentelemetry/views/changes`           | `otel_logs` (change records)  |
| `@opentelemetry/views/extractions`       | `otel_logs` (extract records) |
| `@opentelemetry/views/runtime_jvm`       | JVM streams + measures        |
| `@opentelemetry/views/runtime_nodejs`    | Node/V8 streams + measures    |
| `@opentelemetry/views/runtime_go`        | Go streams + measures         |
| `@opentelemetry/views/runtime_python`    | CPython streams + measures    |
| `@opentelemetry/views/runtime_dotnet`    | .NET streams + measures       |
| `@opentelemetry/views/hosts`             | Host streams + measures       |

**A runtime's streams live in its own view, not the base one.** A measure names a
metric, so the frame that owns `jvm.gc.duration` is the one that knows what it
means; the base views carry the signal's shape and the cross-cutting streams
only. `combined` splices the five signal views — import a `runtime_*` view
explicitly when a page needs one (`services/{ServiceName}` does).

Each view is **one base table plus a set of streams**. A stream is a derived
table (`"from": "<base>"` + a `where`) that names a grain — handled
requests, database calls, page loads, one metric family — and scopes the
scalars only that grain has. The rules that follow from it:

- **The base table survives** as the all-rows table (`traces`, `logs`,
  `metrics_sum`, …). The service map's self-join and raw-explore surfaces
  read it; everything with a grain reads a stream.
- **Measures are view-wide, dimensions are stream-scoped.** Aggregates live
  on the base table so a predicate-`If` measure stays union-valid and a
  multi-measure panel scans once. Never join sibling metric streams to build
  one row of measures — sibling metrics interleave in granules.
- **Stream names are unique across all five views**, because `combined`
  imports them into one namespace. That is why a family present in two
  physical tables carries a `_counters` / `_gauges` / `_histograms` suffix on
  its secondary table.
- Formats and titles ride on the scalars (`DurationP95` renders as "p95
  latency" in auto-ranged duration units wherever it appears), so tables and
  plots inherit sensible labels without per-panel formatting.

### Traces (`@opentelemetry/views/traces`)

Import level carries identity, span shape and every measure:

- **Entity counts** — `RumSessionCount` (distinct `session.id`) and
  `DistinctPageCount` (distinct normalized `PagePath`). Read these rather than
  restating them: they were hand-rolled identically in five and four places
  respectively, which is how two surfaces come to disagree about what a session
  is.
- **Resource dimensions** — `ServiceNamespace`, `ServiceInstanceId`,
  `InstanceId` (instance id → pod → host; many SDKs never set
  `service.instance.id`), `ServiceVersion`, `DeploymentEnvironment` (new +
  old semconv keys coalesced), `TelemetrySdkLanguage`, `TelemetrySdkVersion`,
  `IsBrowser` (SDK language `webjs`, a `browser.name`, `browser.language`,
  `browser.platform` or `browser.brands` resource attribute, or a non-empty
  resource `user_agent.original`; the span-level `user_agent.original` that
  backend server spans carry does not count), `ProcessRuntimeName`, `ProcessRuntimeVersion`, `HostName`, `HostId`,
  `HostArch`, `OsType`, `OsVersion`, the Kubernetes and cloud set below,
  `RumSessionId` (`''` off-browser), `PageUrl`, `PagePath`.
- **Kubernetes identity** — identical on `traces`, `logs`, `metrics_gauge`,
  `metrics_sum` and `metrics_histogram`. The views expose `K8sClusterName` and
  `K8sClusterUid` (the `kube-system` namespace UID), `K8sNamespaceName`,
  `K8sNodeName` and `K8sNodeUid`, `K8sPodName`, `K8sPodUid` and `K8sPodIp`,
  `K8sContainerName`, and a `K8s<Kind>Name`/`K8s<Kind>Uid` pair for
  `Deployment`, `ReplicaSet`, `StatefulSet`, `DaemonSet`, `Job` and `CronJob`.
  Kubernetes semconv defines no namespace UID. `K8sWorkloadKind`,
  `K8sWorkloadName` and `K8sWorkloadUid` identify the owning workload of a pod
  and the kind of a workload-level row. Precedence is Deployment,
  StatefulSet, DaemonSet, CronJob, Job, then ReplicaSet. This assigns a
  CronJob-owned Job pod to its CronJob and a Deployment-owned ReplicaSet pod to
  its Deployment. A `k8sattributes` processor on a collector in the record's
  path adds UIDs to pod-associated records; `resourcedetection` with
  `k8s_api` adds node and cluster UIDs, and the cluster receiver adds each
  object's UID to its own metrics. On `logs`, eight enabled `column` entries
  in `views/logs/acceleration.resources.json` store cluster, namespace, node,
  pod, deployment and container names, pod UID, and
  `deployment.environment.name` ([Resources](#resources)). The view reads
  `ResourceAttributes['<key>']`, and the compiled query reads the stored
  column, also for a filter that writes the subscript, such as the
  `scope.where` of the namespace, pod and container routes. The text index
  on `mapValues(ResourceAttributes)` does not prune a filter on a stored
  column. When `collect.schema` names `noemata`, `logs_k8s_namespace_name` and
  `logs_k8s_pod_name` declare a bloom filter index: on a synthetic
  4-million-row `otel_logs` the pod route's filter read 4 of 490 granules and
  the namespace route's 206. With `collector` the entries declare no index,
  and both filters read 490 granules of a table without one. The other six
  stored columns have no index with either owner, so a filter on the
  cluster, node or container name alone prunes no granule.
- **Cloud identity** — on the same five views: `CloudProvider` (Cloud
  provider), `CloudRegion` (Region), `CloudAvailabilityZone` (Zone),
  `CloudAccountId` and `HostType` (Instance type, the semconv `host.type`), and
  `HostFamily` (Instance family: the `HostType` prefix before the first `-` or
  `.`, so `e2-standard-4` → `e2` and `m7i.xlarge` → `m7i`; Azure
  `Standard_D4s_v5` → `Dsv5`), which matches `family` in the cloud pricing
  reference. `HostType` is set only where a `k8s_attributes` processor copies
  the node's `node.kubernetes.io/instance-type` label into `host.type` on every
  collector in the record's path.
- **Descriptive Kubernetes scalars** on `metrics_gauge` and `metrics_sum`:
  `K8sPodQosClass`, `K8sPodAppName` (the `app.kubernetes.io/name` label),
  `K8sPodStartTime`, `K8sContainerLastTerminatedReason`, `K8sHpaName`,
  `K8sHpaUid`, `K8sHpaTargetKind` and `K8sHpaTargetName` (the HPA's
  `scaleTargetRef`, the only link from an HPA to its workload),
  `K8sServiceName`, `K8sServiceUid`, `K8sServiceType`, `K8sResourceQuotaName`,
  `K8sResourceQuotaUid`, `K8sPersistentVolumeName`, `K8sPersistentVolumeUid`,
  `K8sPersistentVolumeReclaimPolicy`, `K8sPersistentVolumeClaimName`,
  `K8sPersistentVolumeClaimUid`, `K8sStorageClassName`, `K8sVolumeName`,
  `K8sVolumeType`, `K8sNodeKubeletVersion`, `K8sNodeOsDescription` and
  `K8sNodeContainerRuntime`. These scalars come from the cluster receiver and
  kubeletstats resource attributes and are present only on rows for their kind.
  The receiver emits no service selector, so service metrics cannot link a
  Service to its pods.
- **Span shape** — `DurationMs` (formatted), `DurationSec`, alongside the
  physical `TraceId`, `SpanId`, `ParentSpanId`, `SpanName`, `SpanKind`,
  `StatusCode`, `StatusMessage`, `Events.*`, `SpanAttributes`.
- **Role predicates** — `IsServerSpan`, `IsClientSpan`, `IsProducerSpan`,
  `IsConsumerSpan`, `IsRootSpan`, `IsEntrySpan` (server ∨ consumer ∨ root —
  "a request handled here"), `IsDbCall`, `IsError` (status error ∨ HTTP ≥ 500
  ∨ a gRPC error: any non-zero code on a client span, or `UNKNOWN`,
  `DEADLINE_EXCEEDED`, `UNIMPLEMENTED`, `INTERNAL`, `UNAVAILABLE`, or
  `DATA_LOSS` on a server span). `HttpStatusCode`, `HttpStatusClass`
  (`2xx`…`5xx`) and `GrpcStatusCode` are import-level because `IsError` uses
  them. `GrpcStatusCode` reads the number in `rpc.grpc.status_code`, or, on a
  span whose RPC system is `grpc`, converts the status name in
  `rpc.status_code` (SemConv 1.45) or `rpc.response.status_code` (SemConv
  1.40) to its number. Names outside the 17 gRPC codes produce NULL.
- **Outcome vocabulary** — `ResponseStatus` decodes one span's outcome per row
  (the HTTP code where it carries one, the gRPC status **name** where it
  carries a gRPC status, the span's own `StatusCode` otherwise),
  `ResponseStatusClass` buckets the same thing (`2xx`…`5xx` / status name), and
  `StatusMessagePattern` masks digits out of `StatusMessage` so a thousand
  failures collapse to the handful of ways a service actually breaks. They are
  view scalars because three surfaces cluster on them — the operation page's
  digest, the service's, and the attribute contrast — and a 16-name gRPC ladder
  restated per panel is a correctness risk, not just repetition.
- **Aggregates** — `DurationAvg/P50/P75/P90/P95/P99/Max`,
  `EntryDurationP95`, `RequestCount` (spans), `EntryRequestCount`
  (requests), `ServerRequestCount`, `ClientRequestCount`, `ErrorCount`,
  `ErrorRate`, `ServerErrorRate`, `EntryErrorRate`, `Throughput`,
  `EntryThroughput`, `TotalDuration`, `RumSessionCount`, `FirstSeen`, `LastSeen`
  (`minOrNull` and `maxOrNull` of `Timestamp`),
  `ExampleErrorTraceId` (the latest failed span's trace).
- **Browser and RUM aggregates** — `PageLoadCount`, `PageLoadP75`,
  `RouteChangeCount`, `InteractionCount`, `JsErrorCount`, `LongTaskCount`,
  `ClientErrorCount` and `SessionSeconds` (first to last span). The exception filter
  `has(Events.Name, 'exception')` is written inline and stored in the `span_exceptions`
  rollup as the `HasException` dimension. `web_vitals` adds `LcpMax`, `FidMax`,
  `InpMax` and `ClsMax`.
- **Attribute picks and first/last timestamps use inline aggregates.** Pages use
  `anyIf(X, X != '')`, `argMax(X, Timestamp)`,
  `argMinOrNull(PagePath, Timestamp)`, `any(ServiceName)` and `min`/`max` of
  `Timestamp`. Rollup entries store the same expressions under `as`.
- **Group attributes** — `ServiceVersions` (the sorted, comma-joined versions),
  `ServiceKind` (`browser` when any span has `IsBrowser` or is named `documentLoad`,
  `documentFetch` or `resourceFetch`; `metrics_only` without spans; `backend`
  otherwise — a propagated `session.id` does not make a browser app) and
  `ServiceConsumerKind`
  (`consumer` when the service receives messages).
- **`DurationBucket`** — `DurationMs` rounded down to the latency heatmap's
  bucket edges (0, 1, 3, 10, 30, 100, 300 ms, 1, 3, 10, 30 s).

**`IsEntrySpan` is the central role predicate**: RED numbers count entry
spans, so one request is one unit whatever its internal fan-out. An entry
span is a server span, a consumer span, or a root span of any kind. Root
spans of kind `Internal` (schedulers, timers, background jobs) and root
`Client` spans (load generators, metric scrapes) therefore count as requests
in `EntryRequestCount`, the error rate, latency percentiles, and the SLIs.
Measured over 6 hours, internal root spans were 58% of the requests of
`noemata-server`.

Streams:

| Stream                | Predicate — grain                                               | Scoped scalars                                                                                                              |
| --------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `entry_requests`      | `IsEntrySpan` — one handled request                             | `Operation` (= `SpanName`), `HttpMethod`, `HttpRoute`, `HttpUrl`, `HttpHost`, `HttpUserAgent`, `Rpc{System,Service,Method}` |
| `outbound_calls`      | `IsClientSpan ∨ IsProducerSpan` — one dependency call           | `PeerService`, `PeerKind`, `HttpMethod`, `HttpUrl`, `HttpHost`, `Rpc*`                                                      |
| `db_calls`            | `IsDbCall`                                                      | `DbSystem`, `DbNamespace`, `DbOperation`, `DbCollection`, `DbStatement`, `PeerService`                                      |
| `messaging_publishes` | producer ∧ `messaging.system` set                               | `MessagingOperation` (`MessagingSystem` and `MessagingDestination` are import-level)                                        |
| `messaging_receives`  | consumer ∧ `messaging.system` set                               | same                                                                                                                        |
| `page_loads`          | `IsBrowser` ∧ `SpanName = 'documentLoad'`                       | `HttpUserAgent`, `ScreenSize`                                                                                               |
| `web_vitals`          | `IsBrowser` ∧ `SpanName = 'webvitals'`                          | `Lcp`, `Fid`, `Cls`, `Inp` (`toFloat64OrNull`), `LcpP75`, `InpP75`, `ClsP75`, `BrowserUser{Id,Email}`                       |
| `interactions`        | `IsBrowser` ∧ `event_type` set                                  | `EventType`, `TargetElement`, `TargetXpath`                                                                                 |
| `browser_errors`      | `IsBrowser` ∧ `SpanName IN ('onerror','unhandledrejection')`    | `ErrorMessage` (`error.message`), `ErrorType` (`error.object`), `ErrorStack`, `BrowserUser{Id,Email}`                       |
| `browser_requests`    | derives from `outbound_calls`: `IsBrowser` ∧ client — one fetch | `RequestTarget` (host+path, scheme and query stripped), `BrowserUser{Id,Email}`                                             |
| `route_changes`       | `IsBrowser` ∧ `SpanName = 'routeChange'`                        | `PrevHref`, `BrowserUser{Id,Email}`                                                                                         |
| `long_tasks`          | `IsBrowser` ∧ `SpanName = 'longtask'`                           | `BrowserUser{Id,Email}`                                                                                                     |
| `resource_fetches`    | `IsBrowser` ∧ `SpanName IN ('resourceFetch','documentFetch')`   | `ResourceUrl`, `ResourceSize`, `ResourceHost`, `ResourceInitiatorType`, `BrowserUser{Id,Email}`                             |

- **Browser error surfaces require error spans.** `browser_errors`, `JsErrorCount`,
  the JS error and errored-session tiles, `browser_error_rate`, and
  `new_browser_error_type` read `onerror` and `unhandledrejection` spans with
  `error.object` and `error.message`. Splunk's OpenTelemetry browser SDK
  distribution (`@splunk/otel-web`) emits these spans. The upstream web
  instrumentations do not, so apps using only those instrumentations report no
  JS errors and the two rules remain silent. The errored-session share also
  requires a `session.id` span attribute.

`PageHost` is available on every trace-derived browser stream and reads the
host from `PageUrl`. `ResourceHost` reads the host from `ResourceUrl`.

The `error` span attribute is the literal string `'true'` — a flag, never a
message.

`BrowserUserId` reads the `user.id` span attribute, or `enduser.id` when
`user.id` is empty. `BrowserUserEmail` reads `user.email`. Both are empty
unless the application sets these attributes on its browser spans. An
application that sets `enduser.id` to a session ID makes `BrowserUserId` count
sessions instead of users.

**Span-event grain is not a view table.** `exception` events ship as a
shared query partial instead — see
[Relations & shared partials](#relations--shared-partials).

### Logs (`@opentelemetry/views/logs`)

Import level: the same identity dimensions (K8s identity, `HostName`'s node
half and `DeploymentEnvironment` read the exporter's materialized columns —
`host.name` is **not** materialized, so `HostName` coalesces the materialized
`k8s.node.name` with `ResourceAttributes['host.name']`), plus `LogSource`,
`LogStream`, `EventLabel` (`EventName` → `event.name` attr → `ScopeName`),
`SeverityLevel`, `SeverityRank`, `SeverityOrder`, `IsError`, `IsWarn`,
`IsTraceLinked`, `IsContainerLog`, and the physical `Body`, `TraceId`, `SpanId`,
`ScopeName`.

`SeverityLevel` is the correctness layer: **9,768 rows in 6 h carry
`SeverityNumber = 0` with a real `SeverityText`** (`'error'`), so it falls
back to a `SeverityText` ladder (fatal/crit/emerg → 21, error/err/severe →
17, warn → 13, info → 9, debug/fine → 5, trace → 1). `SeverityRank`,
`SeverityOrder`, `IsError` and `IsWarn` all derive from it and therefore
agree.

| Stream           | Predicate                                    | Notes                                                                                             |
| ---------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `app_logs`       | `NOT IsContainerLog`                         | **Every log KPI lives here**: `LogCount`, `LogErrorCount`, `WarnCount`, `LogRate`, `LogErrorRate` |
| `container_logs` | `IsContainerLog`                             | Pod stdout/stderr — see [Container logs](#container-logs-container_logs) below                    |
| `k8s_events`     | `ScopeName = '…/receiver/k8seventsreceiver'` | Kubernetes events — see [Kubernetes events](#kubernetes-events-k8s_events) below                  |

`app_logs` carries the KPIs because container stdout is not application
logging and would distort every one of them.

Import-level aggregates on `logs`: `LogRecordCount` and `LogRecordRate` (every
record, container logs included). The error clustering key of the
reliability tab masks hex runs and digits out of `Body` and keeps 160 characters; it is
written inline and stored in the `log_errors` rollup as the `LogPattern` dimension.

- **Container logs double-count the services that also export OTLP.** A service
  logging through an OTel appender usually writes the same line to stdout too,
  so both paths carry the same event: `ad` emits `Targeted ad request received
for […]` once as a structured record with a `ScopeName` and a `TraceId`, and
  again as a raw stdout line. Counting both inflates `LogCount` for the 9 of 15
  traced services that export OTLP while leaving the other 6 counted once.
  Container logs also carry **no severity and no trace id** (0 of 4,245 rows in
  5 minutes had either), so they pull `LogErrorRate` and `IsTraceLinked` toward
  zero by dilution.

  The split is the base-view scalar `IsContainerLog`, which is
  `mapContains(LogAttributes, 'log.iostream')`. **Not `log.file.name`**, which
  looks equivalent and is not: that attribute marks any record a `file_log`
  receiver produced, including the Claude Code and Codex transcript streams that
  Noemata ships. In one 6-hour window, 2,789 `claude-code` rows carried it and no
  `log.iostream`. Keying on it drops every transcript record out of `app_logs`
  and files it as pod stdout. `log.iostream` is set only by the stanza
  `container` operator, so it names the grain rather than the transport, and
  `mapContains` reads only the map's keys subcolumn — the values half is never
  decompressed by a predicate that runs on every log KPI query. The overlap is small in volume — **10.2 % of container-log
  rows come from a pod whose service also exports OTLP** — but it falls entirely
  on the best-instrumented services, which is what makes the count inconsistent
  between services rather than merely larger.

Kubernetes events are **not** excluded: at 0.3 % they change nothing, and
whether cluster events count as application logs is a decision about one
deployment's collector rather than a property of the records.

#### Container logs (`container_logs`)

Every pod's stdout/stderr, read from `/var/log/pods` by a `file_log` receiver on
a node-agent DaemonSet and CRI-parsed by the stanza `container` operator.
This is the only log source for a service that does not export OTLP itself.
In the OTel demo, 6 of 15 traced services emit no OTLP log records at all.
It is also the drill-down the `k8s_events` stream points at: an event says a
container is in `BackOff`, and the container's log says why.

Identity comes from the base view unchanged — `K8sNamespaceName`, `K8sPodName`,
`K8sContainerName`, `K8sNodeName`, `K8sDeploymentName` and `LogStream`
(`log.iostream`). Stream scalars: `ContainerLogPath`, `IsStderr`, and the
measures `ContainerLogCount`, `StderrCount`, `ContainerLogRate`,
`LoggingContainerCount`. **`LogSource` is the restart count, not a name** — a
kubelet calls the file `<restart_count>.log`, so read `ContainerLogPath` for
anything identifying. It cannot be switched off to save the map entry:
`include_file_name` is tagged `omitempty` on a bool defaulting to true, so an
explicit `false` reads as unset.

- **`ServiceName` is whatever your collector derives, and a stock collector
  derives nothing useful.** The receiver sets no service. Without a derivation,
  the column is empty and a service-scoped panel over this stream returns one
  bucket for everything. A `transform` processor on the node agent can fill it
  from the pod's resource attributes:

  ```yaml
  transform/container_service_name:
    log_statements:
      - context: resource
        statements:
          - set(attributes["service.name"], attributes["k8s.pod.label.app.kubernetes.io/name"]) where attributes["k8s.pod.label.app.kubernetes.io/name"] != nil
          - set(attributes["service.name"], attributes["k8s.deployment.name"]) where attributes["service.name"] == nil and attributes["k8s.deployment.name"] != nil
          - set(attributes["service.name"], attributes["k8s.statefulset.name"]) where attributes["service.name"] == nil and attributes["k8s.statefulset.name"] != nil
          - set(attributes["service.name"], attributes["k8s.daemonset.name"]) where attributes["service.name"] == nil and attributes["k8s.daemonset.name"] != nil
          - set(attributes["service.name"], attributes["k8s.job.name"]) where attributes["service.name"] == nil and attributes["k8s.job.name"] != nil
          - set(attributes["service.name"], attributes["k8s.container.name"]) where attributes["service.name"] == nil and attributes["k8s.container.name"] != nil
  ```

  The `k8s.pod.label.app.kubernetes.io/name` attribute requires a
  `k8sattributes` processor that extracts that pod label. When the label matches
  the service's `service.name`, a service's stdout lines and its OTLP records
  share one `ServiceName`. Filling it also lets a service-scoped query narrow
  inside each five-minute bucket, since `ServiceName` is the sort key's second
  column. The stream itself still doesn't prune, because the predicate is a map
  lookup.

- **The derivation reads `app.kubernetes.io/name`, then the workload name, and
  never `app.kubernetes.io/instance`.** `k8sattributes` has its own `service.name`
  rule, which ranks `instance` above `name`. Helm sets `instance` to the release
  name, so every pod of a chart would report the same service. A pod without
  labels resolves through its workload name.
- **No severity, no trace id, ever.** A stdout line is unparsed text: 0 of 4,245
  rows in 5 minutes carried `SeverityNumber`, `SeverityText` or `TraceId`. So
  `SeverityRank` reads `unspecified` and `IsError`/`IsWarn` are false for the
  whole stream. Do not build an error-rate panel on it without parsing the body
  first — the answer will be zero, not "no errors".
- **Workload identity comes from `k8sattributes`.** A `k8sattributes` processor
  on the node agent resolves pod → ReplicaSet → Deployment for this stream.
  `app_logs` records get the same attributes only from a collector on their
  path that runs `k8sattributes`. Records that pass through no such collector
  contain only the resource attributes set by their SDK or resource detector.
- **Volume depends on how much your containers write.** In the OTel demo,
  container logs were ~2.4 M rows/day (3,287 rows in 2 minutes), against
  ~1.6 M/day for everything else in `otel_logs` combined. At the 138.7 B/row
  this table compresses to, that is ~2 GiB over a 7-day TTL. Volume
  concentrates in a few containers: 77 of 124 containers logged nothing in a
  10-minute window, while the top three produced 40 % of all lines.
- **Exclude the collectors' own logs at the receiver.** A collector that tails
  its own log turns one export error into a log line, which becomes a record,
  which fails to export, which logs again. Collector health is in the
  `otelcol_*` metrics the collectors emit about themselves.
- **Set `poll_interval` to 1s instead of the 200 ms default.** The receiver
  re-globs `include` and re-reads each matched file's leading
  `fingerprint_size` bytes every poll, so cost scales with files × poll rate.

#### Kubernetes events (`k8s_events`)

What the control plane decided, which no metric records: **why** the scheduler could not
place a pod, **which** probe failed, what the kubelet killed and what a
controller scaled. `k8s.pod.phase` reports Failed and
`k8s.container.status.reason` reports CrashLoopBackOff; neither reports
`FailedScheduling`, `Unhealthy`, `Killing`, `Evicted`, `NodeNotReady`,
`BackOff` or `ScalingReplicaSet`. Emitted by a `k8s_events` receiver
(`k8seventsreceiver`), which watches core/v1 events in every namespace. Run it
on a single-replica collector, because every replica emits every event.

Dimensions: `EventReason`, `EventAction`, `EventOccurrences`,
`EventReportingController`, `ObjectKind`, `ObjectName`, `ObjectUid`,
`ObjectFieldPath`, `ObjectNamespace`, `EventNodeName`. Measures:
`K8sEventCount`, `K8sWarningEventCount`, `AffectedObjectCount`.

What the shape demands, all verified live:

- **The stream is keyed on `ScopeName`, and events carry no service.** A
  Kubernetes event is produced by the control plane about an object, so there is
  no service that emitted it and `ServiceName` is `''`, exactly as for the infra
  metrics. The discriminator is the receiver's scope
  (`github.com/open-telemetry/opentelemetry-collector-contrib/receiver/k8seventsreceiver`),
  which is a property of the telemetry rather than of any one collector's
  config — so the stream works against any collector running
  `k8seventsreceiver`. That predicate is not a sort-key prefix, so the stream
  reads every in-window bucket.
- **Namespace comes from a log attribute, not the resource.**
  `ResourceAttributes['k8s.namespace.name']` is empty on **every** event row
  (0 of 21 filled) because the receiver puts `k8s.namespace.name` on the log
  record, not the resource. So the view's `K8sNamespaceName` is blank here and
  `ObjectNamespace` reads `LogAttributes['k8s.namespace.name']` instead. Group
  by `ObjectNamespace`; `K8sNamespaceName` returns an empty string for every
  row.
- **The node is absent on scheduler and controller events** (13 of 21 rows
  filled). It is `Source.Host`, which only kubelet-sourced events set — a
  `FailedScheduling` from `default-scheduler` and a `SuccessfulCreate` from
  `daemonset-controller` carry none. `EventNodeName` nullifs the empty string
  so the gap reads as absent rather than as a host named `''`.
- **Severity is already correct**, so the view's existing ladder works
  unchanged: event type `Warning` arrives as `SeverityNumber = 13`, `Normal` as
  `9`. `IsWarn` and `IsError` need no special case, which is why
  `K8sWarningEventCount` is `countIf(IsWarn)` rather than a string compare.
- **`EventOccurrences` is nullable** (18 of 21 filled). The receiver omits
  `k8s.event.count` when the event's `Count` is 0, which is what a
  single-shot `FailedScheduling` reports. Read a null as one occurrence, not
  as zero.
- **`ObjectFieldPath` is the container within the pod** (`spec.containers{app}`)
  and is set only on container-scoped events (13 of 21). It is what separates
  an `Unhealthy` probe failure on one sidecar from another.
- **Events that happen while the collector is down are lost, permanently.** The
  receiver stamps its own start time and discards any event older than it
  (`allowEvent`), so nothing from before a restart is ever emitted. The
  receiver's `storage:` option does not change this: it persists the watch's
  resourceVersion and the apiserver does replay from it, but the replayed events
  are then dropped by that same start-time filter. Verified live — an event
  created during a 7-second downtime never arrived, with the persisted
  resourceVersion loaded and no error logged. **A rule over this stream must
  tolerate gaps**: treat a quiet window as "no data", never as "nothing
  happened". Duplicates are the mirror image and cannot occur — the watch runs
  with `IncludeInitialState: false`, so a restart never re-emits what it already
  sent.

**Volume is negligible on a stable cluster** — 21 rows in the hour after
rollout, against ~120 k application log rows, and the only churn in it was the
collectors' own restart. That is the steady state for a cluster where nothing
is happening — events exist only when something changes. It also means
`dedup_interval` stays at its default (emit every `MODIFIED`), so a repeat
count a rule wants to watch is not throttled away. A cluster that is actually
churning will produce far more, and the receiver is a watch, not a poll, so
the rate follows the cluster rather than a collection interval.

**Pin `ServiceName = ''` in a panel over this stream.** Events carry no service,
and `ServiceName` is the sort key's second column, so the literal lets the
primary index seek within each five-minute bucket instead of reading it whole —
the same 1.8–3.4× lever the k8s metric panels use. It belongs in the panel rather
than the stream's `where`, because a user's pipeline may enrich event rows with a
service name. `mapContains(ResourceAttributes, 'k8s.object.uid')` is the second
lever: it rides the table's resource-attribute-key bloom filter on a key only
event rows carry.

`k8s_events` is the stream the alerting pack's Kubernetes rules read. Because
it is a logs stream, an evaluation window bounds it through `Timestamp`, and
the event's own timestamp is what lands there (the receiver sets it, unlike
`k8sobjects` — see below).

**Why `k8s_events` and not `k8sobjects`**, even though the latter is beta and
this one alpha: `k8sobjects` emits the whole Event object as a **map body**
with three attributes (`k8s.resource.name`, `event.domain`, `event.name`), and
sets only `ObservedTimestamp` — so every row would land at the Unix epoch in a
table partitioned on `Timestamp`, and every field would need JSON digging out
of `Body`. `k8s_events` emits the flat, already-queryable shape above at the
event's own time. The cost of the choice is the alpha stability label.

### Detection records (`@opentelemetry/views/{alerts,recommendations,changes,extractions}`)

The pages read detections through `views/combined`, which imports
`@core/views/detections` and restricts it to the `detections` table. The table
includes records owned by or observed on the page's frame or a descendant. Rules
from `@clickhouse`, `@noemata`, and `@otel_collector` set `observed_route` to a
service page, so those pages show the corresponding detections. The view disables
automatic route scoping, and the rail filters by `SubjectFrameId`. The workload page
binds `all_frame_detections` as `detections` with `frames` set to `[""]`, so
it reads every record.
`views/combined` also imports
`views/alerts`, restricted to the `alerts` table, because three detection
rules read that table. The `alert_transitions` rollup in
`views/alerts/acceleration.resources.json` serves those rules.
`reports.frame.json` imports `views/combined` and the legacy `views/changes`
and `views/recommendations`, each restricted to its own table. Both report
frames override `detections` to read every record so their workflows can
summarize detections from every pack. The `alerts`, `changes`, and
`recommendations` views derive from `frame_detections`, whose `frames` default
`[""]` selects every detection record. No page imports
`views/extractions` directly.

`frame_detections` selects the seven default `noemata.detection.<kind>` event
names from `EventName` and requires `ScopeName = 'noemata.workflows'`. Custom
`emit.log.event_name` values are excluded from the default detection views.
Query custom streams through `logs` with an explicit `EventName` filter. The
views expose `DetectionKind`, `Instance`, `EventId`, and `WorkflowRef`. Instance
identity is scoped by workflow reference and step; the instance hash alone is
not globally unique. Use `EventId` to deduplicate delivery.

- `alerts` selects alert-transition attribute presence. `Kind`, `State`, `Level`,
  `PreviousLevel`, `Value`, `FiredAt`, and `EvaluatedLevel` describe the transition.
  Aggregate `IsFiring` per workflow/instance; one-shot findings have no persistent state.
- `recommendations` selects advice presence and exposes `RecommendationName`, `RecommendationTitle`,
  `RecommendationBody`, `AlertTransition`, `AlertState`, and `Value`. Conditional
  advice may omit recoveries; read current alert state from `alerts`.
- `changes` selects appears, disappears, changes, and value_change detections,
  including recovery events. Unmatched one-shot findings remain events, so an upward-only alert preserves downward change points at their detected severity. `Kind` is the detector kind; use `AlertTransition`
  to distinguish recovery. Measurements include `Of`, `ValueBefore`, `ValueAfter`,
  `Magnitude`, `Direction`, `ChangeType`, `FirstSeen`, and `LastSeen`.
- `extractions` includes extraction detections and standalone extract/report/brief
  records; `Level` reads OTel severity and `SourceEventName` identifies the source.

`traces` declares `EntryAvailability` from `EntryGoodRequestCount` and
`EntryRequestCount`, and `EntryLatencyCompliance` from `EntryFastRequestCount`
and `EntryRequestCount`. All three counters count entry spans. Good requests
exclude explicit span errors, HTTP statuses of at least 500, and positive gRPC statuses;
missing or unparseable protocol statuses alone do not count as errors.
Fast requests take at most 500 ms. Burn-rate templates
reference these SLIs. A window that an enabled, installed rollup storing the SLI
answers reads the rollup, and any other window reads the source tables.

All views inherit resource-native identity and `Subject*` fields from logs.
Detections write their subject's resource attributes with `resource_attributes`.
See [record conventions](/docs/reference/record-conventions) for attribute names
and default measurements. Burn-rate gauges use `noemata.burn_rate` with
`noemata.burn_rate.window_seconds` for distinct windows; maximum long-window
burn and remaining budget use `noemata.burn_rate.max` and
`noemata.burn_rate.budget_remaining`. Threshold and burn-rate defaults emit measurements;
persistent alerts additionally emit `noemata.alert.level`, ranks 1–3 while firing
and one final zero. Level changes retain the same metric series.

Configured detectors reference workflow templates in the same folder. The
Detection rules section below lists each default, condition, and measured
cost. Site-specific rules are configured but disabled; costly on-demand
rules have no schedule. Use a local workflow overlay to change defaults.

Kubernetes warning logs are configured in
`k8s/detectors.workflows.json`. The service error-budget rule runs every five minutes
and defaults to a 99.5% objective over seven days. Its partial template
accepts an objective override.

### Metrics

**This view declares no measures, deliberately.** A measure names what a
reading _is_, which is a statement about one metric — so a measure belongs
to the pack that knows the metric, not to a base view spanning 170 of
them. The base view owns the shape a measure lowers against (below), and
every downstream pack inherits it; a measure in `@opentelemetry/views/hosts`
therefore says only what it measures. See
`@frames/@noemata/docs/frames/measures.md`.

Pack counters reading `Value` declare `nullable: false` because the exporter
column is non-nullable. The named .NET and Go lifetime counters also declare
`monotonic: true` under their full OTel identity and `StartTimeUnix` epoch.
Host and Kubernetes counters leave monotonicity undeclared: narrowed host/PID
identities can span resets, and Kubernetes restart gauges have no accumulation
epoch. A clean sampled window does not establish either guarantee.

A generic counter over "every monotonic cumulative sum" cannot be such a
statement, because it has to trust `IsMonotonic` for all of them at once,
and the flag is the emitter's claim rather than a guarantee.
`process.runtime.cpython.gc_count` sets it while reporting
`gc.get_count()` — the _current_ per-generation counts, which drop to
zero on every collection. Measured over 3 h it fell 27,981 against a rise
of 27,769 (ratio 1.008, 461 drops in 1,077 samples), so a generic reading
over it was ~150× the real increase. That is one metric of 170, and no
predicate that keeps the measure generic excludes it. To find the next
one, probe a counter's own rows for falls inside a single accumulation
epoch, where a reset cannot explain them — see
`@frames/@noemata/docs/frames/measures.md`.

Rules a measure here still has to get right: a non-monotonic sum is an
UpDownCounter, a level that legitimately falls with no increase defined
for it — and 45% of cumulative-sum rows here are non-monotonic, so
reading them as a counter reports 196 GB of "memory usage" against a
16.7 GB level. A cumulative counter reads per sample rather than per-group
`max − min`, and that per-sample form is exact at every grain (measured on
`hostmetrics`: 31,361,717,099 summed over 1 h buckets and over the whole
window alike, against 31,135,125,219 for the per-bucket form). It also
credits a series born inside the window in full
(`noemata.browser.web_vital.duration`: 0 observations without that
correction, 12 with).

All three base tables are a `timeseries` on the same identity (service +
resource + metric + attributes); `metrics_sum` and `metrics_histogram` add
`accumulation_start` = `StartTimeUnix`. So any pack that knows its metric can
declare a `counter`, `level` or `distribution` on a stream extending them, and
read quantiles off a histogram's ladder — prefer that to the trace-derived
`DurationP*` where sampling would bias the answer, or where the service emits no
spans at all (`kafka`: 720 histogram rows, 0 spans in 6h).

Metric series identity includes the full `ResourceAttributes` map. In one
hour, 255,840 of 269,097 gauge rows had no `service.instance.id`; the
Kubernetes, Kafka and host metrics receivers identify sources by pod, node or
host attributes. Using only `service.instance.id` merged 14,624 sum series
into 1,460. The full map increased the V8 heap panel's reads from 1.32 MB to
13.46 MB and median runtime from 19 ms to 29 ms across eight alternating
runs. The `k8s_*` and `kafka_consumer` streams declare narrower identities.
In the one-hour sample, those identities kept distinct series separate. Rows
with two entries at one timestamp were duplicate points.

The base `metrics_gauge` and `metrics_sum` tables expose row scalars and declare
no measures over `Value`. Each metric reading is a measure on its named stream.
Attribute picks and first/last timestamps use inline aggregates such as
`argMax(HostName, TimeUnix)` and `maxOrNull(TimeUnix)`. Rollups store those
expressions under `as`.
All three metric views expose `ProcessRuntimeName` and `ProcessRuntimeVersion`;
runtime-family streams inherit them.

Rates divide by the observed sample span rather than `_time_grain`; a
single-sample group nulls to an honest gap. Histogram units differ by
metric: `MetricUnit` is `ms` for `http.server.duration`, `s` for
`http.server.request.duration`, and `By` for `http.server.response.size`, so
a pack that reads a histogram scales it for the metrics it knows.

Family streams, with the table that holds each family's **primary** signal
in bold. Every stream's `MetricName` predicate is a WHERE (`IN` list or
`LIKE` prefix), so it prunes:

| Family                             | `metrics_sum`                  | `metrics_gauge`             | `metrics_histogram`         | Matches                                                                                                                                                                   |
| ---------------------------------- | ------------------------------ | --------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JVM _(`runtime_jvm`)_              | **`jvm`**                      | `jvm_gauges`                | `jvm_histograms`            | `jvm.%`                                                                                                                                                                   |
| Go runtime _(`runtime_go`)_        | **`go_runtime`**               | —                           | —                           | `go.%` — the Go 1.20+ runtime/metrics names. No GC-count or GC-pause measure: those instruments have no equivalent in the `go.*` family.                                  |
| CPython _(`runtime_python`)_       | **`python_runtime`**           | `python_runtime_gauges`     | —                           | `process.runtime.cpython.%`. Python's system-metrics instrumentation dual-emits, so a service also emits `process.*` and `cpython.gc.*`; the view reads the legacy names. |
| Node / V8 _(`runtime_nodejs`)_     | `nodejs_runtime_counters`      | **`nodejs_runtime_gauges`** | `nodejs_runtime_histograms` | `nodejs.%` ∨ `v8js.%` — **both** event-loop spellings                                                                                                                     |
| .NET _(`runtime_dotnet`)_          | **`dotnet_runtime`**           | —                           | —                           | `dotnet.%`                                                                                                                                                                |
| Pod usage (kubeletstats)           | `k8s_pod_usage_counters`       | **`k8s_pod_usage`**         | —                           | explicit `k8s.pod.{cpu,memory,filesystem,network}.*` lists                                                                                                                |
| Container usage (kubeletstats)     | `k8s_container_usage_counters` | **`k8s_container_usage`**   | —                           | explicit `container.*` list                                                                                                                                               |
| Node usage (kubeletstats)          | `k8s_node_usage_counters`      | **`k8s_node_usage`**        | —                           | explicit `k8s.node.{cpu,memory,filesystem,network}.*` lists                                                                                                               |
| Pod phase (cluster)                | —                              | `k8s_pod_phase`             | —                           | `k8s.pod.phase`, decoded to `K8sPodPhase`                                                                                                                                 |
| Container status (cluster)         | —                              | `k8s_container_status`      | —                           | `k8s.container.{ready,restarts,cpu_request,cpu_limit,memory_request,memory_limit}`                                                                                        |
| Workloads (cluster)                | —                              | `k8s_workloads`             | —                           | `k8s.{deployment,replicaset,daemonset,statefulset}.%`                                                                                                                     |
| Node status (cluster)              | —                              | `k8s_node_status`           | —                           | `k8s.node.allocatable_*` + `k8s.node.condition_*`                                                                                                                         |
| Service endpoints (cluster)        | —                              | `k8s_service_endpoints`     | —                           | `k8s.service.endpoint.count`; `K8sServiceEndpointCondition`                                                                                                               |
| HPA (cluster)                      | —                              | `k8s_hpa`                   | —                           | `k8s.hpa.%`                                                                                                                                                               |
| Volumes (kubeletstats)             | —                              | `k8s_volumes`               | —                           | `k8s.volume.%`; `K8sVolumeName`                                                                                                                                           |
| Resource quota (cluster)           | —                              | `k8s_resource_quota`        | —                           | `k8s.resource_quota.%`; `K8sResourceQuotaName`, `K8sQuotaResource`                                                                                                        |
| Jobs (cluster)                     | —                              | `k8s_jobs`                  | —                           | `k8s.job.%`                                                                                                                                                               |
| CronJobs (cluster)                 | —                              | `k8s_cronjobs`              | —                           | `k8s.cronjob.active_jobs`                                                                                                                                                 |
| Namespaces (cluster)               | —                              | `k8s_namespaces`            | —                           | `k8s.namespace.phase`, decoded to `K8sNamespacePhase`                                                                                                                     |
| Pod status (cluster)               | —                              | `k8s_pod_status`            | —                           | `k8s.pod.status_reason`, decoded to `K8sPodStatusReason`                                                                                                                  |
| Container state by state (cluster) | `k8s_container_status_state`   | —                           | —                           | `k8s.container.status.state`; `K8sContainerState`, `ContainerStateActive`                                                                                                 |
| Persistent volumes (cluster)       | `k8s_persistent_volumes`       | —                           | —                           | `k8s.persistentvolume.{status.phase,storage.capacity}`; `K8sPersistentVolumePhase`                                                                                        |
| PVC status (cluster)               | `k8s_pvc_status`               | —                           | —                           | `k8s.persistentvolumeclaim.{status.phase,storage.capacity,storage.request}`; `K8sPersistentVolumeClaimPhase`                                                              |
| Container state (cluster)          | `k8s_container_state`          | —                           | —                           | `k8s.container.status.reason`; `K8sContainerStatusReason`, `ContainerStatusActive`                                                                                        |
| Kafka broker                       | **`kafka_broker`**             | `kafka_broker_gauges`       | —                           | `kafka.%` minus `kafka.consumer.%`                                                                                                                                        |
| Kafka consumer client              | `kafka_consumer_counters`      | **`kafka_consumer`**        | —                           | `kafka.consumer.%`                                                                                                                                                        |
| Host _(`hosts`)_                   | **`hostmetrics`**              | `hostmetrics_gauges`        | —                           | `system.%` with no `service.name`                                                                                                                                         |
| Per-process _(`hosts`)_            | **`host_processes`**           | —                           | —                           | `process.%` minus `process.runtime.%`, with no `service.name`                                                                                                             |
| Network flows (OBI)                | **`network_flows`**            | —                           | —                           | `obi.network.flow.bytes`; see [Network flows and TCP connections](#network-flows-and-tcp-connections-obi)                                                                 |
| TCP connections (OBI)              | **`tcp_connections`**          | —                           | `tcp_rtt`                   | `obi.stat.tcp.{successful,failed}.connections`, `obi.stat.tcp.retransmits`; `obi.stat.tcp.rtt`                                                                            |

**Every runtime panel reads a measure, not an aggregate expression.** The
service page's runtime tabs select these by name:

| View             | Measures                                                                                                                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime_jvm`    | `JvmHeapUsed`, `JvmHeapLimit`, `JvmThreads`, `JvmCpuUtilization`; `JvmGcPauses` → `JvmGc{Collections,MeanPause,P95Pause}`                                                                                                                                                       |
| `runtime_nodejs` | `V8HeapUsed`, `NodejsEventLoop{Utilization,DelayMean,DelayP99,DelayMax}`; `V8GcPauses` → `V8Gc{Collections,MeanPause,P95Pause}`                                                                                                                                                 |
| `runtime_go`     | `GoGoroutines`, `GoMemoryUsed` (grouped by `GoMemoryType`: stack vs other), `GoMemoryLimit`, `GoGcGoal`; `GoMemAllocated` and `GoMemAllocationCount` (counters); `GoProcessorLimit`, `GoGogc` for GOMAXPROCS and GOGC                                                           |
| `runtime_python` | `PythonMemory`, `PythonThreads`, `PythonPendingObjects`, `PythonCpuUtilization`                                                                                                                                                                                                 |
| `runtime_dotnet` | `DotnetGcHeapSize` (grouped by `DotnetGeneration`), `DotnetGcCommitted`, `DotnetWorkingSet`; `DotnetGcAllocated`, `DotnetGcCollectionCount`, `DotnetGcPauseTime`, `DotnetCpuTime`, `DotnetExceptionCount`, `DotnetMonitorContentionCount` (counters); `DotnetThreadPoolThreads` |

GC pauses are `distribution` measures on the two histogram streams that have
them. They replaced an unpinned `max(Count) - min(Count)`, which measures the
_spread between instances_ rather than the increase over time: measured on
`noemata-server` (37 instances, 6 h) it read 4,181 minor collections against a
true 848, and 87 major against 37. It is exact where a group holds one series,
which is why the single-instance JVM services read the same before and after.
The measure costs more to read — bucket arrays rather than two scalars, 17 ms →
53 ms and 878 KB → 10.5 MB on that panel — and adds a p95 the old form could not
express at all.

The levels replaced `argMaxIfOrNull(Value, TimeUnix, …)`, which reads one
arbitrary series per group. Measured over 1 h: V8 heap by space on
`noemata-server` (6 instances) understated the fleet by 2.3–2.5× per space and
38× on `new_space`; `jvm.thread.count` on `ad` understated `timed_waiting` by
84% and `waiting` by 150%, because `jvm.thread.daemon` splits each state into
two series the old form picked between. Where a group already holds one series —
every single-instance JVM and CPython service — the readings are unchanged.
The sampled gauges (`JvmCpuUtilization`, `PythonCpuUtilization`,
`NodejsEventLoopUtilization`, `…DelayMean`) are `avg` × `avg`: each series' own
mean over the bucket, averaged across series. That drops the bias toward
instances that report more often — event-loop utilization read 2.6× higher than
an average over samples — and reads every sample rather than the last one, which
would swing with scrape timing.

`PythonPendingObjects` is a level, not a counter, because
`process.runtime.cpython.gc_count` is `gc.get_count()` — the objects each
generation currently has queued, which fall on every collection.
`NodejsEventLoopDelayP99` combines across instances with `max`, not `avg`: the
tail a request feels is the worst loop's, not the fleet's mean.

Stream-scoped dimensions follow the family: `Jvm{MemoryPool,MemoryType,ThreadState,ThreadDaemon}`,
`JvmGc{Name,Action}`, `Python{CpuTimeState,ContextSwitchType,MemoryType,GcGeneration}`,
`NodejsEventLoopState`, `V8HeapSpaceName`, `V8GcType`, `K8sPodPhase`,
`K8sPodStatusReason`, `K8sNamespacePhase`, `K8sContainerState`,
`K8sPersistentVolumePhase`, `K8sPersistentVolumeClaimPhase`,
`K8sServiceEndpointCondition`, base `ContainerImage`/`ContainerImageTag`, and
scoped `ContainerId`/`ContainerImageName`/`ContainerImageTag`,
and `Kafka{RequestType,NetworkDirection,IsrOperation,ClientId,NodeId,Topic,Partition}`.
The host attribute set moved out with its streams — see
[Hosts](#hosts-opentelemetryviewshosts).

The `k8s_*` and `kafka_consumer` streams declare a narrower identity than the base
tables and carry the measures the pages and detectors select. Every measure is a `level`
(`reduce` `latest`) unless stated; `combine` is `sum` unless stated.

| Stream                       | Identity                                                                                                         | Measures                                                                                                                                                                                                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s_pod_usage`              | `ServiceName`, `K8sPodUid`, `MetricName`                                                                         | `PodCpuUsage`, `PodCpuUsageAvg` (`reduce` `avg`), `PodMemoryWorkingSet`, `PodMemoryRss`, `PodFsUsage`, `PodFsCapacity`, `PodMemoryLimitUtilization` (`combine` `max`)                                                                                                        |
| `k8s_node_usage`             | `ServiceName`, `K8sClusterName`, `K8sNodeName`, `MetricName`                                                     | `NodeCpuUsage`, `NodeMemoryWorkingSet`, `NodeMemoryAvailable`, `NodeFsUsage`, `NodeFsCapacity`                                                                                                                                                                               |
| `k8s_node_status`            | `ServiceName`, `K8sClusterName`, `K8sNodeName`, `MetricName`                                                     | `NodeConditionReady`, `NodeDiskPressure`, `NodeMemoryPressure`, `NodePidPressure` (`combine` `max`); `NodePressure` (the three pressure metrics under one name, for a query grouped by `MetricName`); `NodeAllocatableCpu`, `NodeAllocatableMemory`, `NodeAllocatablePods`   |
| `k8s_pod_phase`              | `ServiceName`, `K8sPodUid`, `MetricName`                                                                         | `PodPhaseCode` (`combine` `max`; `K8sPodPhase` decodes the row value)                                                                                                                                                                                                        |
| `k8s_container_status`       | `ServiceName`, `K8sPodUid`, `K8sContainerName`, `MetricName`                                                     | `WindowRestartCount` (`counter`, restarts in the window); `ContainerRestartCount` (`reduce` `max`, the lifetime count); `ContainerReady` (`combine` `min`); `ContainerCpuRequestCores`, `ContainerCpuLimitCores`, `ContainerMemoryRequestBytes`, `ContainerMemoryLimitBytes` |
| `k8s_workloads`              | `ServiceName`, `K8sWorkloadUid`, `MetricName`                                                                    | `WorkloadDesired`, `WorkloadAvailable` (the deployment, statefulset, daemonset and replicaset metric of one quantity); `DeploymentDesiredMin`, `DeploymentDesiredMax` (`reduce` `min` and `max`)                                                                             |
| `k8s_container_state`        | `ServiceName`, `K8sPodUid`, `K8sContainerName`, `MetricName`, `K8sContainerStatusReason`                         | `ContainerStatusActive` (`reduce` and `combine` `max`)                                                                                                                                                                                                                       |
| `k8s_service_endpoints`      | `ServiceName`, cluster, namespace, `K8sServiceName`, `MetricName`, `Attributes`                                  | `ServiceEndpoints` (`reduce` and `combine` `max`, across the ready, serving and terminating series)                                                                                                                                                                          |
| `k8s_hpa`                    | `ServiceName`, cluster, namespace, `K8sHpaName`, `MetricName`                                                    | `HpaCurrentReplicas`, `HpaDesiredReplicas`, `HpaMinReplicas`, `HpaMaxReplicas` (`combine` `max`)                                                                                                                                                                             |
| `k8s_volumes`                | `ServiceName`, `K8sPodUid`, `K8sVolumeName`, `MetricName`                                                        | `VolumeAvailable`, `VolumeCapacity`                                                                                                                                                                                                                                          |
| `k8s_resource_quota`         | `ServiceName`, cluster, namespace, `K8sResourceQuotaName`, `K8sQuotaResource`, `MetricName`                      | `QuotaUsed`, `QuotaHardLimit` (`combine` `max`)                                                                                                                                                                                                                              |
| `k8s_jobs`                   | `ServiceName`, cluster, namespace, `K8sJobName`, `MetricName`                                                    | `JobActivePods`, `JobSuccessfulPods`, `JobFailedPods`, `JobDesiredSuccessfulPods`, `JobMaxParallelPods`                                                                                                                                                                      |
| `k8s_cronjobs`               | `ServiceName`, cluster, namespace, `K8sCronJobName`, `MetricName`                                                | `CronJobActiveJobs`                                                                                                                                                                                                                                                          |
| `k8s_namespaces`             | `ServiceName`, cluster, namespace, `MetricName`                                                                  | `NamespaceActive` (`combine` `max`)                                                                                                                                                                                                                                          |
| `k8s_pod_status`             | `ServiceName`, `K8sPodUid`, `MetricName`                                                                         | `PodStatusReasonCode` (`combine` `max`; `K8sPodStatusReason` decodes the row value)                                                                                                                                                                                          |
| `k8s_container_status_state` | `ServiceName`, `K8sPodUid`, `K8sContainerName`, `MetricName`, `K8sContainerState`                                | `ContainerStateActive` (`reduce` and `combine` `max`)                                                                                                                                                                                                                        |
| `k8s_persistent_volumes`     | `ServiceName`, cluster, `K8sPersistentVolumeName`, `MetricName`, `K8sPersistentVolumePhase`                      | `PvPhaseActive` (`reduce` and `combine` `max`), `PvCapacity` (`combine` `max`; the capacity series carries no phase)                                                                                                                                                         |
| `k8s_pvc_status`             | `ServiceName`, cluster, namespace, `K8sPersistentVolumeClaimName`, `MetricName`, `K8sPersistentVolumeClaimPhase` | `PvcPhaseActive` (`reduce` and `combine` `max`), `PvcCapacity`, `PvcRequest` (`combine` `max`; the capacity and request series carry no phase)                                                                                                                               |
| `kafka_consumer`             | `ServiceName`, `ServiceInstanceId`, `MetricName`, `Attributes`                                                   | `KafkaConsumerLagMax` (`reduce` and `combine` `max`), `KafkaConsumerPartitions`                                                                                                                                                                                              |

- **A container's series is its pod and container name, not its resource map.** The
  cluster receiver stamps `container.id` on `k8s.container.restarts`, so a restarted
  container opens a new series that starts at the old count (63, then 64). Keyed on the
  full map, `WindowRestartCount` reads 0 for it; keyed on `(K8sPodUid, K8sContainerName)` it
  reads the 1 restart.
- **`WindowRestartCount` is a counter over a gauge table with no accumulation start**, so
  a rollup cannot store it. `StartTimeUnix` of these rows is the collector's start, which says
  nothing about a container.
- **A container with no request or limit has no sample.** Its request and limit
  measures read `0`. Write `nullIf(ContainerCpuLimitCores, 0)` where an absent limit must read
  as absent, which the saturation panels and the pod container tables do.
- **Pod samples can outlive deleted pods.** Level measures read each series'
  last sample in the window, so counts and sums can include pods replaced or
  completed earlier. In 24 hours on the demo cluster, 294 non-running pods
  appeared although only 4 still existed. The pod and namespace stats, cluster
  Nodes and Namespaces tables, and namespaces list count pods whose latest
  sample is within five minutes of the newest sample:
  `max(TimeUnix) >= max(max(TimeUnix)) OVER () - INTERVAL 5 MINUTE`. Other sums
  of `PodCpuUsage` or `PodMemoryWorkingSet`, including workload tables, still
  include those pods.
- **Unreported pressure conditions have no reading.** `k8s_cluster` reports
  only `Ready` unless `node_conditions_to_report` includes `MemoryPressure`,
  `DiskPressure`, and `PIDPressure`. The pressure measures then read `0`; the
  cluster Nodes table, node page, and host page show no reading, and
  `node_pressure` cannot fire. The collector pack's `receiver_metric_disabled`
  rule recommends enabling the three conditions.
- **A measure cannot be selected in a query that joins another relation.** The service
  page's pod and container tables filter by `K8sPodName IN (SELECT K8sPodName FROM svc_pods)`.
- **`WorkloadDesired` and `WorkloadAvailable` read the kind's own metric**: a
  Deployment's `k8s.deployment.desired`, a StatefulSet's `k8s.statefulset.desired_pods`, a
  DaemonSet's `k8s.daemonset.desired_scheduled_nodes`. A query that groups by workload name
  and kind holds one series.
- A panel that needs a different reading of the same metric, such as the window mean
  (`PodCpuUsageAvg`) or the peak, selects a second measure over the same metric.

**The two k8s receivers run independently**, so a deployment can have one and
not the other, and a panel must not mix them:

- **kubeletstats** — live usage: `k8s.pod.cpu.usage` (cores),
  `k8s.pod.memory.working_set` (bytes), `k8s.{pod,node}.filesystem.*`,
  `container.cpu.usage`, `container.memory.working_set`, and the
  `k8s.{pod,node}.cpu.time` / `network.io` counters. Its rows carry
  `k8s.{deployment,replicaset,daemonset,statefulset}.name` **and**
  `k8s.pod.label.app.kubernetes.io/name`. When a chart sets that label to the
  service's `service.name`, pod → workload → service joins need no regex.
- **k8sclusterreceiver** — the control plane's view: `k8s.pod.phase`
  (1 Pending … 5 Unknown), the per-container `k8s.container.*` spec and status
  metrics (`ready`, `restarts`, `cpu_request`, `cpu_limit`, `memory_request`,
  `memory_limit`), `k8s.deployment.desired/available`, `k8s.replicaset.*`,
  `k8s.daemonset.*`, `k8s.statefulset.*`, `k8s.job.*`, and node allocatable + conditions.

A sibling-entity count must read a metric from the **same** receiver as the
panel's other columns; the two see different entity sets. Coverage on a
healthy pipeline is complete — all 50 pods carry both `k8s.pod.cpu.usage` and
`k8s.pod.memory.working_set`, and all 50 carry `container.cpu.usage` /
`k8s.container.ready` / `k8s.container.restarts`.

**Saturate against the limit rather than the request.** A request is a
scheduling floor: a pod above its request is normal. Measured over 1 h,
usage ÷ request put 9 pods over 1.0 (`collector` 4.03×, `email` 2.12×,
`payment` 2.09× on memory), while usage ÷ limit spanned 0.0–0.64 across
the whole fleet. Two rules follow, and both apply wherever a saturation
ratio is drawn:

- **A pod has a ceiling only when _every_ container declares one.**
  Summing the limits that happen to be declared understates the ceiling
  and overstates saturation by exactly the missing containers: 13 of 51
  pods declare a CPU limit on only some of their containers (4 for
  memory). Gate on `countIf(ContainerLimit IS NOT NULL) = count()` over
  the containers `k8s.container.ready` reports, which is the cluster
  receiver's own census.
- **No ceiling renders as "no ceiling" rather than as idle or hot.** A
  NULL colour value takes the waffle's muted path, which is the honest
  render. Expect a lot of it. In the OTel demo, 19 of 28 application pods
  declare full CPU limits and 23 of 28 declare full memory limits, while
  `kube-system` (burstable by design) declares CPU limits on 1 of 19 pods.

#### What the receivers leave off

**Every receiver here ships part of its catalogue disabled**, and the
failure mode is silent: an absent metric and an idle machine both render
"—". The rule the packs hold to is **collect a metric unless it duplicates
something already collected**. A pack ships a complete semantic layer, not
a minimal one; the test is not whether a shipped dashboard renders the
metric today, because the next question a user or an agent asks is not
bounded by that set. Two things do disqualify a metric:

1. **It restates collected data.** `system.cpu.utilization` is
   `1 − Δidle/Δtotal` over `system.cpu.time`, carrying that counter's entire
   attribute grid a second time (17,200 rows/h over 96 `cpu × state`
   combinations across 3 hosts). Same for
   `system.{memory,paging,filesystem}.utilization`, `system.memory.limit`
   (= Σ of `memory.usage`'s states), `system.memory.linux.hugepages.utilization`
   and `process.{cpu,memory}.utilization`. These are view expressions.
2. **It multiplies the largest family.** Only one case survives rule 1 and dies
   here: the per-PID `process.*` extras (uptime, context switches, page faults,
   disk operations, pending signals) cost ~100k rows/h **each** against a
   `process.*` family already the largest in the data at 672,909 rows/h from a
   single host. They are off by default and opt-in via
   `integrations.installed.hostmetrics.metrics.process_details`.

Everything else the receivers ship disabled is now collected. Grain is
what keeps that affordable: a host-, container-, pod- or node-grain metric
costs ~120 rows/h. `system.cpu.physical.count` is **0.018%** of the
process family, and the whole host-level catalogue is 6% of it.

What that adds, by receiver:

| Receiver     | Now collected                                                                                                                                                                                                                                                                              | Notes                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hostmetrics  | `system.cpu.{logical,physical}.count`, `system.cpu.frequency`, `system.linux.memory.{available,dirty}`, `system.memory.{page_size,linux.shared}`, `system.memory.linux.hugepages.*`, `system.network.conntrack.{count,max}`                                                                | Core counts are the only capacity figures the receiver reports; `logical.count` is default-on upstream and listed anyway so the count does not depend on the collector version, and the physical count beside it is not recoverable from `cpu.time` at all. Linux-only families emit nothing off Linux, which costs nothing      |
| kubeletstats | `k8s.{pod,container}.{cpu,memory}_{limit,request}_utilization`, `k8s.{pod,container}.{cpu,memory}.node.utilization`, `k8s.{pod,node}.uptime`, `container.uptime`, `k8s.pod.volume.usage` (+ the `volume` metric group), and `extra_metadata_labels` for `k8s.volume.type` + `container.id` | The receiver's own saturation against the pod spec it already reads, plus volume and container identity. Live: `cpu_limit_utilization` lands on **20 of 50 pods** and `cpu_request_utilization` on 42 — the limit ratios are withheld when any container in the pod declares none, the same rule the pod waffle enforces by hand |
| k8scluster   | `k8s.pod.status_reason`, `k8s.container.status.{reason,state}`, `k8s.job.*`, `k8s.daemonset.{desired_scheduled_nodes,ready_nodes}`, `k8s.statefulset.{desired_pods,ready_pods}`, `k8s.persistentvolume{,claim}.*`, `k8s.service.{endpoint.count,load_balancer.ingress.count}`              | The control plane's "why" and desired-state counts: `k8s.container.restarts` does not identify an OOM kill, and pod metrics cannot report a failed Job or missing DaemonSet replica                                                                                                                                              |
| k8sevents    | Kubernetes events into `otel_logs` — the `k8s_events` logs stream                                                                                                                                                                                                                          | The same collector's only logs pipeline. Reasons no metric carries: `FailedScheduling`, `Unhealthy`, `Killing`, `Evicted`, `NodeNotReady`. See [Kubernetes events](#kubernetes-events-k8s_events)                                                                                                                                |
| docker_stats | Every opt-in metric but `container.cpu.usage.percpu` — see [`@noemata/integration-docker`](../../../containers/docker/frames/README.md#what-the-receiver-leaves-off)                                                                                                                       | Written under `ServiceName = 'docker'`, so it is the `@noemata/integration-docker` pack's surface, not this one's                                                                                                                                                                                                                |

The `filesystem` scraper also ships an `exclude_fs_types` list (`autofs`,
`devfs`, `overlay`, `tmpfs`, `proc`, `sysfs`, … 26 in all). The receiver's
`include_virtual_filesystems` defaults to false but covers neither darwin's
`devfs`/`autofs` nor a Linux box's container mounts, and every filesystem
panel used to repeat the same
`FsType NOT IN (…)` by hand. Excluding by type at the receiver makes it
one decision; mount **paths** depend on the deployment rather than on the
filesystem, so those stay in `config/collector/overrides/`.

Deliberately still off:

- **`k8s.node.condition`** — `node_conditions_to_report` already emits
  `k8s.node.condition_{ready,memory_pressure,disk_pressure,pid_pressure}`,
  which the Nodes listing reads; the attribute-keyed form is a second copy of
  the same readings, not more data.
- **`container.cpu.usage.percpu`** (docker) and the `process.*` extras — the two
  multipliers, both opt-in.

Reading the new k8s metrics honestly:

- **`k8s.pod.memory_limit_utilization` divides `memory.usage`, not
  `working_set`** — that is the receiver's code (`kubelet/mem.go`:
  `UsageBytes / memoryLimit`), so it holds on every cluster, not just this one.
  Since `working_set = usage − inactive_file`, the ratio is **≥ 1× the
  working-set ratio by construction**; only the size is workload-dependent (here,
  a median 1.08× and up to 2.18× across 50 pods). Neither reading is wrong: the
  receiver's is the cgroup's own accounting, page cache included — what reclaim
  pressure looks like — while working set is what the kubelet **evicts** on. A
  saturation surface that means "how close to eviction" therefore derives its own
  from `k8s.pod.memory.working_set`, which is what the pod waffle does and why its
  join against the cluster receiver's limits stays. Read the receiver's ratio when
  the question is cgroup pressure, not eviction risk.
- **`k8s.pod.status_reason` carries the reason in its _value_, not an
  attribute.** The datapoint has no attributes at all (`mapKeys(Attributes)` is
  empty on every live row) and none is missing: the receiver encodes the reason
  as an integer — 1 Evicted, 2 NodeAffinity, 3 NodeLost, 4 Shutdown,
  5 UnexpectedAdmissionError, 6 Unknown. `k8s.pod.phase` is the same shape
  (1 Pending … 5 Unknown). Decode the value; do not go looking for a
  `reason` attribute or a receiver setting that would add one. A pod with no
  reported reason reads `6` (Unknown), not NULL — all 50 pods report it on a
  healthy cluster, so read it as an enum with a null-ish member, never as a
  count of problems.
- **`k8s.container.status.reason` is absent for a healthy container** (0 rows
  live), while `k8s.container.status.state` reports every state at every
  interval with only the current one non-zero. So the reason is a sparse
  event-like signal and the state is a dense one; a panel joining them must not
  assume both are present.
- **`k8s.persistentvolume*` / `k8s.persistentvolumeclaim*` land in
  `otel_metrics_sum`, not the gauge table**, despite reading like levels.
- **Volume identity is on the resource, not the datapoint.** `k8s.volume.*`
  rows carry no datapoint attributes; `k8s.volume.name`, `k8s.volume.type` and
  `k8s.persistentvolumeclaim.name` are all **resource** attributes. Read them
  from `ResourceAttributes`, and expect `mapKeys(Attributes)` to be empty.
- **A PVC-backed volume is `k8s.volume.type = 'persistentVolumeClaim'` plus
  `k8s.persistentvolumeclaim.name`** — that pair is how a storage view tells a
  real disk from a mounted ConfigMap.
  The type comes from `extra_metadata_labels`; without it the volume group
  emits `k8s.volume.name` alone and every mount looks alike.
- **`projected` volumes get no type, and every pod has one.** The receiver's
  volume-source switch has no `projected` case, so the `kube-api-access-*`
  service-account token mount on each pod, and every other projected volume,
  reports an empty `k8s.volume.type`. In one 2-minute window on a GKE cluster,
  every untyped volume was projected. **Filter
  `k8s.volume.type != ''` to drop token mounts**, and read an empty type as
  "projected" rather than as an unrecognised kind.
- **On GKE a PVC keeps `persistentVolumeClaim` as its type.** The receiver
  overwrites the type with the underlying source for in-tree volumes
  (`gcePersistentDisk` → adds `gce.pd.name`, AWS EBS → `aws.volume.id`), but
  GKE's PVs are CSI (`pd.csi.storage.gke.io`), which matches no case — so the
  PVC type survives. Do not expect `gce.pd.name` here.
- **`container.id` is set but not universal** (1,116 of 1,283
  `container.cpu.time` rows). The receiver drops it for a container the API
  server reports with an empty container ID, which is what a just-created
  container looks like. Join on it only with a null guard.
- **`k8s.service.load_balancer.ingress.count` is empty in a cluster without
  `LoadBalancer` services.**

The `kafka.*` families are outside the audit: the broker's JMX metrics and the
Java client's `kafka.consumer.*` come from the application's own deployment and
SDK instrumentation, so the collector configuration doesn't choose what they
emit.

**Node host metrics need the scraper set `noemata compose up` installs.** On
Kubernetes, run a `hostmetrics` receiver on the node-agent DaemonSet with the
host filesystem mounted, scraping `cpu`, `load`, `memory`, `disk`, `paging`,
`system`, `filesystem`, `network` and `processes` every 30 s, and `process`
every 60 s with kernel threads excluded by name. Process metrics name the node as their host and carry
no pod identity, so a node's `node` series under Processes sums every Node.js
pod on it; per-pod memory is kubeletstats' `k8s.pod.memory.working_set`.
kubeletstats' `k8s.node.network.io` reports node network totals beside
`system.network.*`. The `network` scraper reads the interfaces of the
collector's own network namespace, so the DaemonSet needs `hostNetwork: true`
(with `dnsPolicy: ClusterFirstWithHostNet`) and an `include` filter for the
node's physical interfaces, because pod veths, CNI bridges and tunnels repeat
the same bytes and the hosts pack sums every interface except loopback.

Metric names deliberately **not** carved into a stream — query them off the
base table with your own `MetricName IN (…)`: `k8s.hpa.*`,
`k8s.namespace.phase`, `k8s.resource_quota.*`; the dockerstats
receiver's `container.cpu.usage.total` / `container.network.io.usage.*` /
`container.blockio.*` / `container.memory.usage.*` (written under
`ServiceName = 'docker'` — which is why the k8s container streams use
explicit name lists, not a `container.%` prefix); and application/SDK metrics
(`http.server.*`, `db.client.*`, `feature_flag.flagd.*`, `otelcol_*`,
`claude_code.*`).

#### Network flows and TCP connections (OBI)

[OpenTelemetry eBPF Instrumentation](https://opentelemetry.io/docs/zero-code/obi/)
(OBI) reports network-flow bytes and TCP statistics from the kernel. These
streams use OBI v0.15.2's [telemetry registry](https://github.com/open-telemetry/opentelemetry-ebpf-instrumentation/tree/v0.15.2/site/docs).
Their scalar names use PascalCase forms of the registry's attribute keys.
Metrics and attributes marked `development` may change in later OBI releases.
The streams have no rows when OBI is not running.

**Run OBI as a privileged `hostNetwork` DaemonSet** that exports OTLP to a
collector. The streams were verified against an OBI configuration with these
settings:

- Enable `metrics.features`: `network`, `network_flow_packets`,
  `stats_tcp_rtt`, `stats_tcp_failed_connections`,
  `stats_tcp_successful_connections`, `stats_tcp_retransmits`. These streams do
  not require a discovery selector; without one, OBI does not attach probes to
  application processes or emit spans. `network_flow_packets` emits
  `obi.network.flow.packets` with the byte counter's attributes and doubles the
  number of flow rows.
- `network.guess_ports: ordinal`. OBI knows a flow's initiator only when it saw
  the SYN; without the port guess, connections opened before OBI started read
  `direction = unknown` for that OBI's lifetime.
- `attributes.select` with `k8s.cluster.name`, the `k8s.src.*` and `k8s.dst.*`
  namespace, owner name and owner type, `src.zone`, `dst.zone` and `obi.ip` on
  every metric. Include `direction` and both `k8s.*.node.name` attributes on
  each flow metric, and `network.tcp.handshake.role` on TCP stats (`reason` on
  failed connections). `network_flows` needs both node names to count a flow
  between nodes once (below). A non-empty `include` replaces OBI's default set. The
  default TCP stats set includes `src.address` and `dst.address`, which create
  separate series for each pod IP. List each flow metric under its own name:
  on k3d with OBI v0.15.2, a glob `obi.network.flow.*` applied to the packet
  counter only and left the byte counter with identity defaults. The zones come
  from the `topology.kubernetes.io/zone` label on each endpoint's node. OBI
  reports `''` when a node has no zone label.
- `attributes.kubernetes.cluster_name` equal to the cluster name the
  collector stamps.
- The host's `/sys/kernel/tracing` mounted at the same path. The TCP stats
  attach to kernel tracepoints through tracefs and exit without it. A k3d node
  container has no tracefs mounted.

OBI puts Kubernetes identity in `Attributes`, while its resource contains only
`host.id` and the OBI version. The collector's `k8s_attributes` processor does
not add resource attributes, and `ServiceName` is `''`. Each stream reads
`otel_metrics_sum` or `otel_metrics_histogram` directly with the series shape
of `metrics_sum` and `metrics_histogram`, and defines `K8sClusterName` from
`Attributes['k8s.cluster.name']` for the `k8s/{K8sClusterName}` route scope.
The resource scalars of `metrics_sum`, such as `K8sNamespaceName` and
`K8sWorkloadName`, are not on the OBI streams; they would read `''` for OBI
rows.

| Scalar                                                  | Attribute                                                                                    |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `K8sSrcNamespace`, `K8sSrcOwnerName`, `K8sSrcOwnerType` | `k8s.src.namespace`, `k8s.src.owner.name`, `k8s.src.owner.type`                              |
| `K8sDstNamespace`, `K8sDstOwnerName`, `K8sDstOwnerType` | `k8s.dst.namespace`, `k8s.dst.owner.name`, `k8s.dst.owner.type`                              |
| `ObiIp`                                                 | `obi.ip`, the reporting node's IP under `hostNetwork`                                        |
| `SrcZone`, `DstZone`, `IsInterZone`                     | `src.zone`, `dst.zone`; both non-empty and different                                         |
| `K8sSrcNodeName`, `K8sDstNodeName` _(flows)_            | `k8s.src.node.name`, `k8s.dst.node.name`; the owner name for a `Node` endpoint               |
| `IsCrossNode`, `IsNodeToNode` _(flows)_                 | both node names set and different; both endpoints `Node`                                     |
| `FlowDirection` _(flows)_                               | `direction`: `request`, `response`, `unknown`                                                |
| `TcpHandshakeRole` _(TCP stats)_                        | `network.tcp.handshake.role`: `client`, `server`, `unknown`; absent on `retransmits`         |
| `TcpFailedConnectionReason` _(failed connections)_      | `reason`: `refused`, `reset`, `timed-out`, `host-unreachable`, `net-unreachable`, `other`, … |
| `Client{Namespace,OwnerName,OwnerType}`, `Server{…}`    | the two ends oriented client → server (below)                                                |

`K8s*OwnerType` holds the top-level owner's kind (`Deployment`, `StatefulSet`,
`DaemonSet`, …), the spelling `K8sWorkloadKind` uses, or `Service` or `Node`.
When OBI cannot match an endpoint to a pod, Service or node, such as an address
outside the cluster, all three owner fields are `''`.

The endpoint scalars are oriented from client to server. A flow's `src` sends
the bytes, so `network_flows` takes the client from `src` on `request` rows and
from `dst` on `response` rows. A TCP stat's `src` is the local socket, so
`tcp_connections` and `tcp_rtt` take the client from `dst` for the `server` role
and from `src` for the `client` role. Other roles and retransmit rows produce
empty `Client*` and `Server*` fields. In the local demo, oriented edges matched
known calls: `checkout` → `kafka`, `cart` → `valkey-cart`, and shop services →
`otel-collector-agent`.

Filter `IsServiceAddressed` rows when building workload edges. A connection to
a ClusterIP produces a flow with a `Service` endpoint; OBI also reports the
same bytes pod to pod. On the local demo, 465 of 962 flow rows had identical
values to their pod-to-pod copies. Client-side TCP records can also end at a
`Service` whose name differs from the workload behind it. For example, the
shop connects to the `otel-collector` Service, while the server is the
`otel-collector-agent` DaemonSet. Server-side records resolve both endpoints
to pods.

| Stream            | Measures                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `network_flows`   | `FlowBytesDelta`, `FlowRequestBytesDelta`, `FlowResponseBytesDelta`, `InterZoneBytesDelta` (bytes with `IsInterZone` and not `IsNodeToNode`), `FlowPacketsDelta` (cumulative counters); `FlowByteRate` |
| `tcp_connections` | `TcpConnectionsAcceptedDelta` (server role), `TcpConnectionsOpenedDelta` (client role), `TcpConnectionsFailedDelta`, `TcpRetransmitsDelta` (cumulative counters)                                       |
| `tcp_rtt`         | `TcpRtt` distribution → `TcpRttP50`, `TcpRttP95`, `TcpRttMean`, `TcpRttSamples`                                                                                                                        |

`k8s/network.templates.json` adds network panels from `network_flows`. The
cluster and namespace pages show a Network graph with one vertex per workload
or node and caller-to-callee edges weighted by `FlowBytesDelta`. Workload IDs
use `namespace/name`. Vertices sit in one box per namespace
(`nodes.group` on `K8sNamespaceName`); a vertex with an empty namespace sits
outside the boxes. Vertices show the OTel service language from
`entry_requests`, when available, or an icon for the endpoint kind. Alert
stripes use `AlertTone` from `k8s/alerts.templates.json#/expr/workload_alerts`.
Selecting a vertex opens a drawer with its page link and peers. Workload pages
list peers, their relation (Callee when the workload opened the connections,
Caller when the peer did), byte share, and bytes sent and received.

If a flow in the window has a zone on both ends, three stats above the graph
show cross-zone bytes, their share of the bytes with a zone on both ends, and
their cost per day. Only pods and nodes of the cluster have a zone, and only
when OBI selects `src.zone` and `dst.zone`, which are not defaults.
Service-addressed flows, endpoints outside the cluster and `IsNodeToNode` flows
are left out of all three stats. The cost therefore does not cover managed
databases, NAT gateways, load balancers, internet egress, traffic between
regions, or the encapsulation overhead of an overlay CNI. It applies the
`inter_zone` price of the provider most nodes report to every flow. That price
holds every direction the provider bills: AWS bills the sending and the
receiving side, GCP the sending side, and Azure neither. On a k3d cluster with
nodes in two zones, 320 MiB sent from a pod in one zone to a pod in the other
read 320.4 MiB of cross-zone bytes, through the pod IP and through a ClusterIP.
Workload frames also declare `workload_tcp` over `tcp_connections`; the
`tcp_connection_failures` guide charts its opened and failed connections.

Each frame declares a `workload_flows` table over `network_flows`. The cluster
frame uses route scoping. Namespace and workload frames disable route scoping
and filter by either endpoint because route scope compares `ResourceAttributes`,
which OBI rows do not contain. The panels exclude `IsServiceAddressed` rows and
rows with `FlowDirection = 'unknown'`. A `network_probe` count hides a section
when its table has no rows in the window. The graph appears after the cluster's
Workloads table or the namespace KPI row. In the local demo, the graph showed
shop workloads and the `checkout` peer list matched known calls.

- `obi.ip` and resource `host.id` are part of the inherited series identity.
  They keep each node's counter in a separate series. `host.id` is empty on
  k3d, so `obi.ip` is needed there to keep two nodes' series separate.
- Every series' `StartTimeUnix` is the OBI process start time. Restarting OBI
  starts a new counter accumulation.
- When both ends run on nodes with
  OBI, a connection appears in one `client` and one `server` record; the two
  accepted/opened counters split them. A refused or timed-out connection
  never reaches the server, so failures are client-side records whose server
  end is often a `Service`.
- `successful.connections` rises only when a connection opens. OBI stops
  exporting a series 5 minutes after its last change. Flows keep reporting
  bytes for the same connection.
- The RTT bucket bounds are `0.0005, 0.001, …, 1` seconds. Quantiles below
  0.5 ms interpolate within the first bucket, and the mean can be below p50.
- OBI on each node reports a flow between two nodes, with `obi.ip` set to the
  reporting node and nearly equal byte counts, so every `network_flows`
  counter weighs an `IsCrossNode` row by one half. A `Node` endpoint, which is
  also how OBI resolves a `hostNetwork` pod, carries its node in the owner name
  and no node name attribute. On the GKE demo, every flow key with two
  reporters was `IsCrossNode` and every key with one reporter was not; the
  weighted bytes were within 0.15% of the larger report. A flow whose other
  node runs no OBI reads half, and a flow without node names, when OBI does not
  select them, reads twice. `k8s.src.node.ip` and `k8s.dst.node.ip` cannot
  select one reporter instead: OBI leaves them empty on `Node` endpoints.
- An endpoint outside the cluster has no node. Traffic that enters through a
  NodePort or load balancer on a node other than the pod's node can be
  reported by both nodes and counts twice.
- On an overlay CNI, such as flannel or Cilium VXLAN, OBI also reports the
  encapsulated packets as a `Node` to `Node` flow between the two nodes, with
  the bytes of the pod flows inside. The Network graph shows them as an edge
  between the node vertices. GKE's routed VPC-native network had no
  `IsNodeToNode` rows in 24 hours.
- TCP stats come from kernel tracepoints on each socket, so the client's node
  records the `client` role and the server's node the `server` role, once per
  connection. On k3d, where every node container shares one kernel, every OBI
  instance records every connection.

Three rules in `k8s/detectors.workflows.json` read these streams. `new_network_peer`
records a client workload and server pair first seen in 14 days from
`network_flows`. `tcp_connection_failures` measures the failed share of each
client workload's attempts per server using client-role records from
`tcp_connections`. `obi_node_silent` detects an `obi.ip` that stops reporting
flow rows. The rules remain dormant when OBI streams have no data.

### Hosts (`@opentelemetry/views/hosts`)

The host semantic layer: five streams over the metrics the OTel
[`hostmetricsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/hostmetricsreceiver)
emits, plus the measures the host dashboards read. Import it explicitly;
`combined` does not carry it, the same rule the `runtime_*` views follow.

| Stream                 | Table                | Rows                                                                               |
| ---------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| `hostmetrics`          | `otel_metrics_sum`   | `system.%`; `OsVersion`, `MemTotalBytes`                                           |
| `host_utilization`     | `otel_metrics_sum`   | named-host CPU time, logical-core count, and memory usage; narrow measure identity |
| `host_cpu_utilization` | `otel_metrics_sum`   | named-host CPU time and logical-core count; narrow measure identity                |
| `hostmetrics_gauges`   | `otel_metrics_gauge` | `system.%` (load averages, uptime, clock, page size)                               |
| `host_processes`       | `otel_metrics_sum`   | `process.%` minus `process.runtime.%` (the SDK's own)                              |

`filesystem_filling_up` selects `FsUsedBytes` and `FsFreeBytes` and writes the first reading of
the window inline (`argMinIf(Value, TimeUnix, …)`), which no measure expresses.

**A host reading is one that carries no `service.name`.** All three streams
scope on `ServiceName = ''`, because `system.*` is not the receiver's
private namespace: the OTel Python SDK also exports `system.cpu.time`,
`system.disk.io`, `system.network.io` and `system.network.connections` for
the machine its process happens to sit on (live: `load-generator` and
`recommendation`, ~30 k rows/h each, describing a node three other
collectors already report). Counting those would double the machine.

The same rule decides where a collector's own host metrics land. A
collector that stamps a `service.name` on them has declared them that
service's, so they land on the service's page and not in the host
inventory. The `hostmetrics` integration stamps none, so the machine
running Noemata appears in the inventory beside every other host.

**Identity is `(HostName, MetricName, Attributes)` rather than the whole
resource map.** `HostName` is the base views' coalesce of `k8s.node.name`
over `host.name`, so a node and its host are one series key. Narrowing
`identity` is a claim about the data, so check it: against the full-map
key over 2 h of live sums, both give **the same 139,250 groups with 0
merged**. Dropping the map read took the process map from 420.6 MiB / 4.4 s
to 65.9 MiB / 1.1 s over the same 740 k rows. `host_processes` keys on
`(HostName, ProcessPid, MetricName, Attributes)` for the same reason, and
a recycled PID still reads honestly because a new process opens a new
accumulation epoch (31 of 4,162 PIDs were reused inside 6 h; 30 carry a
distinct `StartTimeUnix`). `ProcessName` is `descriptive`: a query that
filters or groups by it moves the filter below the measure window and reads
a whole-window rate from each epoch's first and last sample. A process that
`exec`s keeps its PID and start time and changes its executable name (9 of
108,114 process epochs over 24 h); such a query drops the counter step
across the `exec`.

Dimensions, by stream. `hostmetrics`: `Cpu`, `CpuState`, `MemoryState`,
`Device`, `Direction`, `Mountpoint`, `FsType`, `FsMode`, `FsState`,
`PagingState`, `PagingDirection`, `PagingType`, `ConnectionFamily`,
`ConnectionProtocol`, `ConnectionState`, `ProcessStatus`. `hostmetrics_gauges`:
`Cpu`. `host_processes`: `ProcessPid`, `ProcessParentPid`, `ProcessName`,
`ProcessPath`, `ProcessCommand`, `ProcessOwner`, `ProcessCpuState`,
`ProcessDiskDirection`. `ProcessCpuState` coalesces `Attributes['state']` over
`Attributes['cpu.mode']`: the process scraper's semconv-v1 gates
(`scraper.process.EmitV1SystemConventions`, collector 0.158.0+) re-emit
`process.cpu.time` under the same name with the new attribute, so a collector
upgrade would otherwise blank every per-process CPU breakdown.

The measures, by family:

| Family     | Measures                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU        | `CpuBusySecsDelta` / `CpuIdleSecsDelta` (counters) → `CpuCoresUsed` / `CpuIdleCores` (rates); `CpuBusyShare`, `CoresLogical`, `CoresPhysical`                                                                                                                                                                                                                                    |
| Memory     | `MemBytes`, `MemTotalBytes` (every `system.memory.usage` state except the Linux `slab_*` states, which overlap `cached` and `used`), `MemUsedBytes`, `MemUsedShare`; `SwapBytes`, `SwapUsedBytes`, `SwapUsedShare`                                                                                                                                                               |
| Filesystem | `FsBytes`, `FsUsedBytes`, `FsFreeBytes`, `FsUsedShare` (without a mount grouping, a capacity-weighted blend of all mounts), `FsInodes`, `FsInodesUsed`, `FsInodesUsedShare`                                                                                                                                                                                                      |
| Disk       | `DiskRead*` / `DiskWrite*` (counter + rate), `DiskTotalRate`, `DiskOpsCountDelta` / `DiskOpsTotalRate`, `DiskOperationTime*`, `DiskLatencySeconds` (whole disks only: `IsWholeDisk` excludes partitions such as `sda1`, `nvme0n1p1`, `mmcblk0p1`, and `disk0s1`, and the virtual `dm-*`, `loop*`, and `ram*` devices, whose I/O the whole disk already counts), `DiskPendingOps` |
| Network    | `NetRx*` / `NetTx*` (counter + rate), `NetTotalRate`, `NetPackets*`, `NetErrors*`, `NetDropped*` (all loopback-excluded), `TcpConnections`, `TcpListening`                                                                                                                                                                                                                       |
| Paging     | `PagingOpsDelta` / `PagingOpsRate`, `PagingFaultsDelta` / `PagingFaultsRate`                                                                                                                                                                                                                                                                                                     |
| Processes  | `ProcessesTotal` (system-wide count); `ProcCpuSecsDelta` → `ProcCpuCores`, `ProcRssBytes`, `ProcVirtualBytes`, `ProcThreads`, `ProcOpenFds`, `ProcDisk*`, `ProcessInstanceCount`                                                                                                                                                                                                 |
| Gauges     | `Load1` / `Load5` / `Load15` (`avg` × `avg`), `Uptime`, `CpuFrequency`, `MemoryPageSize`                                                                                                                                                                                                                                                                                         |

**No generic readings live here.** A `CounterDelta` or `LevelLatest` over
"whatever metric you are looking at" would repeat the mistake the base
views avoid, and it carries a cost beyond the modelling one: an unpinned
aggregate contributes no metric predicate, so the compiler's narrowing
stands down and the query reads the whole `system.%` range. Every reading
above names its metric. A liveness column is written as a query-level
alias (`"Seen": "maxOrNull(TimeUnix)"`) — the same shape the rest of this
pack uses — inside a query that already pins its metrics.

Three things to know before reading a number off them:

- **`CpuBusyShare` divides by `CoresLogical`, which reads a collected metric
  and derives nothing.** `system.cpu.logical.count` is on by default upstream
  and enabled explicitly by the `hostmetrics` integration, so a stock collector
  reports it. Deriving the count instead — `uniqExact(Cpu)` over
  `system.cpu.time` — costs a scan of the whole `cpu × state` grid for a number
  the receiver reports as one point, and it blocks the measure narrowing that
  keeps every core read cheap (3.65 s against 1.29 s on the same rows). A
  collector that emits neither leaves the column blank.
- **`MetricName` is the only predicate that reduces a host read.**
  `HostName` is a resource-attribute expression rather than a sort-key
  column, so a host-scoped query reads every in-window row for the metrics
  it selects across **all** hosts and filters afterwards — measured
  identical `read_rows` with and without the host predicate, which only
  adds its own subcolumn read (+5.6 MiB per 125 k rows for the two
  subscripts `HostName` coalesces). The exporter's `mapValues` bloom
  filter barely helps the host metrics. The sort key of the measured table
  is `(ServiceName, MetricName, Attributes, TimeUnix)`
  ([Older tables](#the-tables)), and the rows of every
  host interleave inside each granule. Nearly every granule therefore
  matches every host: a day of `system.%` gauges reads 216 granules without
  a host predicate and 205 with one. The cost grows with the number of
  hosts. A large fleet needs a host-ordered rollup to cut it, because no
  index can.

  `hosts/{HostName}` filters by `HostName = {HostName:String}` in `scope.where`, and every route
  beneath it inherits that comparison. The workload route filters by
  `K8sWorkloadName = {K8sWorkloadName:String}` the same way. `HostName` falls back across
  `k8s.node.name` and `host.name`, and `K8sWorkloadName` across the deployment, statefulset,
  daemonset and replicaset names, so neither comparison matches a bloom filter or a sort-key
  prefix. A rollup with `HostName` or `K8sWorkloadName` among its dimensions answers a
  filtered query that names its measures from its own rows; other filtered queries read
  the source tables.

  A consequence: **every host query has to pin its own metrics**. The
  compiler folds a measure's `where` into the stream CTE, but only when
  every selected scalar is pinned. One unpinned aggregate — a bare
  `maxOrNull(TimeUnix)` or an authored `anyIf(…)` — stands the narrowing
  down, and the query reads the whole `system.%` range. Any query that
  writes one has to write its own `MetricName` predicate. Pinning the
  host header took it from 130,957 rows / 16.2 MB to 32,487 / 3.44 MB,
  and the inventory from 1,159,672 / 151.5 MB to 220,003 / 23.2 MB. A
  `where` in a sub-query over the CTE does not recover the pruning,
  because the counter measures' `lagInFrame(…) OVER (…)` blocks
  predicate pushdown; the inventory reads two pinned top-level queries
  and joins them for that reason.

- **`host_capacity` is the same stream with route-param auto-scoping off**,
  for a page parameterized on a column `hostmetrics` does not carry. The
  per-process pages sit under
  `hosts/{HostName}/processes/{ProcessName}`, so a `ProcessName` auto-WHERE
  would otherwise compile into the machine-total denominators. This
  variant opts out and names its host by hand
  (`HostName = {HostName:String}`).

### Profiles (`@opentelemetry/views/profiles`)

The `profiles` view reads one row per OTLP sample from `otel_profiles` and
uses `Timestamp` as its time column. Resource, scope, profile, and sample
attributes are maps. The stack is stored in parallel arrays
`Addresses`, `FunctionNames`, `FileNames`, `LineNumbers`, and
`MappingFileNames`, with one entry per frame in **leaf-first** order. An
inlined location contributes one entry per line, with the caller last.
`Timestamp` is the profile start time. `TimestampsUnixNano` holds occurrence
times.

The view exposes resource scalars from `logs` and `traces` under the same names
(`ServiceNamespace`, `ServiceVersion`, `DeploymentEnvironment`, `HostName`,
`K8sClusterName`, `K8sNamespaceName`, `K8sNodeName`, `K8sPodName`,
`K8sContainerName`, `K8sWorkloadKind`, `K8sWorkloadName`, the other `K8s*`
names, `Cloud*`, `HostType`, and `HostFamily`), plus:

| Scalar                                               | Expression                                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `ContainerId`                                        | `ResourceAttributes['container.id']`                                                                  |
| `ProcessPid`, `ProcessExecutableName`, `ProcessPath` | `ResourceAttributes['process.pid']`, `['process.executable.name']`, and `['process.executable.path']` |
| `ThreadName`                                         | `SampleAttributes['thread.name']`                                                                     |
| `IsOnCpu`                                            | `SampleType = 'samples' AND PeriodType = 'cpu'`                                                       |
| `IsTraceLinked`                                      | `TraceId != ''`                                                                                       |
| `StackId`                                            | `cityHash64(StackHash, Addresses, LineNumbers, MappingFileNames)`                                     |
| `SampleValue`                                        | `if(empty(Values), toInt64(length(TimestampsUnixNano)), arraySum(Values))`                            |

The eBPF profiler reports an executable basename such as `clickhouse`.
Hostmetrics reports the kernel process name, such as `clickhouse-server`,
truncated to 15 characters. `ProcessExecutableName` holds the profiler's value.
Join profiled processes to `host_processes` by `HostName` and `ProcessPid`. In
demo data, names differed for 13 of 322 PIDs present in both sources. Those
PIDs accounted for two thirds of profiled CPU.

| Measure                                   | Expression                                                                                                                                                                                               | Notes                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `ProfileValue`                            | `sum(SampleValue)`                                                                                                                                                                                       | The flame graph value of a stack, in the sample type's unit            |
| `FrameLabels`                             | Per frame, `FunctionNames[i]`; otherwise the mapping file and address, the address alone, or `'[unknown]'` when neither is available                                                                     | Group by `StackId`                                                     |
| `MergedFrameLabels`                       | `FrameLabels` with each run of two or more consecutive frames that have no function name and the same mapping file replaced by one `<mapping> (unresolved)` frame, or `[unknown]` without a mapping file | Group by `StackId`; `FrameRunStarts` marks the first frame of each run |
| `MergedFrameFiles`, `MergedFrameBinaries` | `FileNames` and `MappingFileNames` at the first frame of each run, aligned with `MergedFrameLabels`                                                                                                      | Group by `StackId`                                                     |
| `CpuTimeSeconds`                          | `sumIf(SampleValue * Period, IsOnCpu) / 1e9`                                                                                                                                                             | On-CPU time                                                            |
| `CpuCores`                                | `CpuTimeSeconds` divided by the time grain in seconds                                                                                                                                                    | Average busy cores                                                     |

`@block/flamegraph` reads one row per call-tree node. The Profile tab folds
each on-CPU stack into its root-first prefixes and sums `CpuTimeSeconds` per
node (`tabs/profile.templates.json#/expr/profile_nodes`):

```sql
WITH stacks AS (
  SELECT arrayReverse(MergedFrameLabels) AS path_frames, CpuTimeSeconds AS weight
  FROM profiles WHERE IsOnCpu GROUP BY StackId
), paths AS (
  SELECT path_frames, weight, sum(weight) OVER () AS total,
    arrayCumSum(arrayMap((frame, position) -> cityHash64(position, frame),
      path_frames, arrayEnumerate(path_frames))) AS path
  FROM stacks
)
SELECT path[depth] AS node_id, any(if(depth = 1, NULL, path[depth - 1])) AS parent_id,
  any(path_frames[depth]) AS label,
  if(match(label, '(^| )0x[0-9a-f]+$|^[[]unknown[]]$| [(]unresolved[)]$'), 'unsymbolized', 'symbolized') AS frame_kind,
  sum(weight) AS value, sumIf(weight, depth = length(path_frames)) AS self
FROM paths ARRAY JOIN arrayEnumerate(path_frames) AS depth
GROUP BY node_id
HAVING value >= any(total) * 0.001
```

- **Use `sum(weight) OVER ()` for the trim total.** A scalar subquery over
  `stacks` repeats the per-stack step.
- **Keep the trim.** Without `HAVING`, the result has one node per frame in
  every stack. The 0.1% threshold keeps the result under 5,000 nodes.
- **Filter by one sample type** and, where the page has one, by `ServiceName`.
  The sort key prunes by service, sample type, and time.
- **Merge unresolved runs.** The eBPF profiler does not symbolize native
  frames. Interpreted runtimes
  (`node`, `python3.14`, `libc.so.6`) and stripped binaries (`clickhouse`,
  `envoy`) therefore produce runs of address-only frames. The Profile tab folds
  each run within one binary into one `MergedFrameLabels` entry. Runs of
  different depths at the same call-tree position share a node because the
  merged label does not include frame count. Runs from different binaries stay
  separate.
- **Frame colour comes from the label.** Labels ending in `0x<hex>` or
  ` (unresolved)`, and labels equal to `[unknown]`, are unsymbolized. A
  `detail` column with `file:line` requires `FileNames` and `LineNumbers`. In
  the measured query, adding `detail` increased query time by 43%.

#### The Profile tab

Backend and metrics-only service pages, host pages, pod pages, and process
(PID) pages include a `profile` section
(`tabs/profile.templates.json#/block/body`). It filters profiles by service,
host, pod, or the PID page's `HostName` and `ProcessPid`. The PID page's
`overview` section shows hostmetrics data. The executable page
(`processes/{ProcessName}`) has no sections because its `{ProcessPid}` child
route would also match a section path.

- **Profiled CPU**: `CpuCores` per bucket, on-CPU rows only.
- **On-CPU time**: the `profile_nodes` flame graph, sized by CPU time and
  formatted as a duration. Symbolized frames are teal; unsymbolized frames are
  red.
- **Frame drawer**: the action button on a frame opens `#/block/frame_detail`.
  The drawer shows CPU time, self time, frame type, estimated cost, and the
  services, pods, hosts, and processes in on-CPU stacks through that frame at
  its call-tree position. A single entity links to its page. Multiple entities
  show a count that opens a table ordered by CPU time; no entities show a dash.
- **Process links**: process links use the hostmetrics process name when a
  series matches by `HostName` and `ProcessPid`. Otherwise, they use the
  profiler's executable name. The PID page's Profile tab can still show the
  process when hostmetrics has no matching series; its Overview has no data.
- **Cost**: the drawer and each table row estimate on-demand CPU
  cost per year from profiled CPU time and the host's `host.type`,
  `cloud.provider`, and `cloud.region`, using
  `cloud_pricing.templates.json#/expr/compute_prices`. CPU time is multiplied
  by the vCPU-hour price and scaled from the selected window to a year. The
  drawer shows total cost, self cost, and the share of frame CPU time without
  a matching price. Unpriced CPU adds no cost. The Hosts table shows the price
  that covers most of each host's CPU time, or the reason no price is
  available. The estimate assumes freed CPU reduces spending and excludes
  idle node capacity. The drawer query recomputes each stack's path and keeps
  stacks whose path contains the frame's `node_id`, matching the fold's rows.
- **Service link**: on host and pod pages, the fold is
  `profile_nodes_by_service`, which adds a `service` column. The column holds
  the service name when every stack through the node comes from one service
  and is empty otherwise. A frame with a service links to that service's
  page: a modified click or the context menu of the action button follows the
  link, and a plain click opens the drawer. Service pages pass
  `frame_link: "none"` to `#/block/body` and use `profile_nodes`, because
  every frame belongs to the page's service. Adding a per-stack aggregate to
  the fold of one service raised its time from 172 ms to 214 ms and its peak
  memory from 785 MiB to 1,350 MiB on 2 million rows; on a host or pod range
  the difference was within run-to-run variation.
- **Top functions by self time**: the ten labels with the largest `self`
  values in `profile_nodes`. A second query reads the folded rows; it does not
  read a table. Frames below the trim threshold are excluded.
- **Function drawer**: selecting a top-function row opens `#/block/function_detail`
  for every frame with that label, including frames below the flame graph's
  trim threshold. It shows CPU time, self time, share of on-CPU time, estimated
  cost, source, callers, callees, and the frame drawer's entity rows. Source,
  caller, and callee rows show one value or a count that opens a table. Rows
  without values show `None`. Source rows distinguish binaries that share a
  function label; the file is empty when the profiler did not symbolize a
  frame. Recursive functions count each stack once, at the leaf-most
  occurrence.
- When no on-CPU samples match and `collect.signals.profiles` is `true`, a
  panel explains the profiles-pipeline requirement and the eBPF profiler's
  `service.name` requirement. When the setting is not `true`, the panel says
  that profiles are not enabled and how to enable them.

At 1,600 × 1,200, the Profile tab is about 790 px tall. The host page ends
at about 1,185 px and the service page at about 960 px.

- **One sample type.** The tab reads `IsOnCpu` rows. Shipped pipelines write
  on-CPU rows; adding another type, such as off-CPU or heap, needs a
  `?sample=` switch in the tab, a weight and format for each type (off-CPU
  `SampleValue` in nanoseconds, `inuse_*` heap types read at one instant
  instead of summed), and a predicate scalar like `IsOnCpu` for each type.
- **No namespace, cluster, node, or workload tab.** A namespace or cluster
  range includes stacks from every service and exceeds the interactive bound
  below at a day. Kubernetes node and workload pages have no sections; a
  node's profile is on its host page.
- **A missing `otel_profiles` table.** Under `collect.schema: { "collector": {} }`
  the table exists only when the collector runs a profiles pipeline. Unless
  `collect.signals.profiles` is `true`, the `otel_profiles_empty` inline view
  (`views/profiles/tables.resources.json`) replaces the table with
  `null('<columns>')`, which returns no rows, and the pack's `column` entries on
  `profiles` are disabled. When the setting is `true` and the table is missing,
  the Profile tab shows the `UNKNOWN_TABLE` error, `noemata test` fails every
  route of the service, host, and pod frames, and publication refuses the
  `column` entries.
- **Interactive bound.** In the measured query, the fold stayed under 2 s
  for up to about 10 million rows in range with up to 200 thousand distinct
  stacks, such as one large
  service over 7 days. All services over a day of a busy fleet exceeded that
  bound.

- **`SampleValue` is the weight of a row.** The eBPF profiler's on-CPU rows
  have an empty `Values` and one timestamp per occurrence, so
  `arraySum(Values)` is 0 for them. pprof-derived rows and the profiler's
  off-CPU and heap rows carry their weight in `Values`. Use `SampleValue` to
  sum both row types.
- **Sum only one sample type.** Each sample type is its own profile, and
  units differ (`count`, `nanoseconds`, `bytes`). Filter by `SampleType` (and
  `PeriodType`) before summing. `inuse_*` heap types describe one instant,
  so summing them across profiles does not produce a meaningful reading.
- **Group by `StackId`.** The exporter's `StackHash` hashes only function and
  file names, so unsymbolized native stacks of equal depth can share a hash.
  `StackId` also hashes the addresses, line numbers, and mapping files.
- **`ServiceName` is empty for a process that names no service.** The eBPF
  profiler (0.166.0) sets `service.name` when a process publishes an
  OpenTelemetry process context or has `OTEL_SERVICE_NAME` or
  `OTEL_RESOURCE_ATTRIBUTES` in its environment. Otherwise, the exporter
  writes `''`. Use a processor such as `transform` to set `service.name` when
  the leading sort-key column must distinguish those processes.
- **Unsymbolized frames.** The exporter drops build IDs, mapping offsets, and
  frame types. A native frame without a name is labelled by its mapping file
  and address; the table lacks the data needed to symbolize it later.

## Identity rules

One scalar owns each entity's identity. Read these before deriving your own:

- **`HostName` = `k8s.node.name` when set, else `host.name`.** On GKE,
  `host.name` **is the pod name** (`frontend-86bf8c8bb5-2ww9b`), set by
  `resource_detection`. Grouping by `host.name` creates one host
  per pod. Several services carry `k8s.node.name` and no `host.name` at all;
  browser and ClickHouse rows carry neither. Off-cluster, `host.name` is the
  real machine.
- **`Operation` = `SpanName`**, scoped to `entry_requests`. `http.route`
  exists on only **4 of 19 services**, so it is enrichment (`HttpRoute`),
  never identity. Operation values contain slashes and spaces
  (`GET /api/products`) — the route segment encoding handles that.
- **`PagePath`** normalizes `path(location.href)` (query and fragment
  dropped): split on `/`, and any segment containing a digit that is
  all-digits or ≥ 8 characters becomes `{id}`. Measured: **102 raw paths →
  4 normalized paths** over 113 k browser spans in 3 h.
- **`RumSessionId` = `SpanAttributes['session.id']`** (the OTel semconv
  session id attribute the upstream browser SDK stamps on each span).
- **`InstanceId`** falls back `service.instance.id` → `k8s.pod.name` →
  `host.name`; instance counts use it because `service.instance.id` is often
  absent.
- **`PeerService`** falls back `peer.service` → `RpcService` →
  `db.system(.name)` → `server.address` → `net.peer.name`.
- **`RpcSystem`, `RpcService`, `RpcMethod`** read both RPC conventions.
  `RpcSystem` uses `rpc.system.name` (SemConv 1.40) before `rpc.system`.
  SemConv 1.40 removes `rpc.service` and puts `<service>/<method>` in
  `rpc.method`. For the systems whose method names cannot contain `/`
  (`grpc`, `connectrpc`, `connect_rpc`, `dubbo`, `apache_dubbo`), `RpcService`
  uses `rpc.service` when present and otherwise the part of `rpc.method`
  before its last `/`, and `RpcMethod` is the part after the last `/`. For
  every other system, such as `jsonrpc`, whose method names may contain `/`,
  `RpcService` is `rpc.service` and `RpcMethod` is `rpc.method`. The
  `SpanMethod`, `SpanTarget`, and
  `SpanProtocolStatus` columns in `spans.templates.json#/expr/trace_spans`
  read the same keys.

## Relations & shared partials

Relations are defined once, in `relations.templates.json`, and consumed as
query partials — `"from": { "@expr/use": { "ref": "…#/expr/<name>", "params":
{ … } } }`. An `@expr/use` in a `from:` slot **materializes as an external
table** (only a tagged `{query: …}` pushes down), so each partial _is_ the
finished aggregate and takes `order_by` / `limit` as parameters.

| Partial               | Grain / definition                                                               | Outputs                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `span_events`         | one `exception` event                                                            | `ServiceName`, `SpanName`, `TraceId`, `SpanId`, `IsError`, `Event{Name,Time,Index}`, `Exception{Type,Message,Pattern}`                                                                            |
| `exceptions`          | `exception` span events, clustered                                               | `ServiceName`, `ExceptionType`, `ExceptionPattern` (digits → `N`), `ExceptionCount`, `AffectedTraceCount`, `ErroredSpanCount`, `LastSeen`, `Example{Message,Stacktrace,Operation,TraceId,SpanId}` |
| `service_call_sample` | span-volume probe for the map                                                    | `SpanVolume`, `SampleMod`, `SampleNote` (the sentence the map panel prints)                                                                                                                       |
| `service_call_edges`  | span self-join on `(TraceId, ParentSpanId = SpanId)` crossing a service boundary | `Source`, `Target`, `CallCount` (scaled by `sample_mod`)                                                                                                                                          |
| `service_hosts`       | `(ServiceName, HostName)` over spans                                             | `ServiceName`, `HostName`, `RequestCount`, `LastSeen`                                                                                                                                             |

The span-event partial expands with a single
`arrayJoin(arrayFilter(i -> Events.Name[i] = '…', arrayEnumerate(Events.Name)))`
index: one `arrayJoin` keeps the parallel `Events.*` arrays correlated _and_
materializes only matching events, so the 9 k/h gRPC `message` events never
produce a row. Their outputs are query aliases, not view scalars — a
consumer sets its own column formats.

`service_call_edges.sample_mod` is schema-validated raw JSON and must be a
**literal**, so the map drives it through an `@expr/case` ladder over the
probe's `SampleMod` values (1, 2, 4 … 128).

## The service map

The map derives edges from parent → child span pairs that cross a service
boundary — a `traces` self-join on `(TraceId, ParentSpanId = SpanId)`. That
join is exact but O(spans²/traces); at ~5 M spans/day it costs ~13 s over 24 h.
The map therefore **adapts to volume** in one query:

1. `service_call_sample` counts spans in the window and derives
   `SampleMod = 2^⌈log2(count / 1M)⌉` (1 when under a million).
2. Both join sides filter `cityHash64(TraceId) % {sample_mod} = 0` —
   **trace-coherent sampling**: a trace is either fully in or fully out, so
   edges never tear; call counts are scaled back up by the modulus.
3. Only when sampling (`sample_mod > 1`) both sides also pre-filter to
   boundary kinds (child server/consumer ← parent client/producer), which
   covers > 99.99 % of cross-service hops on verified data. Below the
   threshold the query stays kind-unfiltered, so exotic hops (e.g.
   internal-kind children from span-log mappings) still appear.
4. Edge width tracks call volume; the panel description states the exact
   sampling rate (or that the map is complete). Nodes are clickable — the
   drawer embeds `service_peek` on demand. The peek shows service facts, an alerts and changes timeline, and request-rate, p95-latency, and error-rate plots.
5. Each vertex carries its SDK-language mark, left-joined from
   `entry_requests` on `ServiceName` (`nodes.icon`, keyed by the
   `telemetry.sdk.language` value itself). Services that report no language —
   proxies, infrastructure, anything uninstrumented — keep the default glyph.

Measured: 1 h (complete) ≈ 1.5 s; 24 h at 1/8 ≈ 2.5 s with ≤ 3 % error on
edge weights; 7 d at 1/32 stays bounded by the scan (~10 s) rather than the
join.

## Resources

The `table` entries of [The tables](#the-tables) are enabled when
`collect.schema` names `noemata`.

The pack ships an `acceleration.resources.json` file in the folder of each
base view frame whose tables the entries are bound to. Each entry defines one
stored column, projection or rollup. Eight `column` entries of `views/logs/`
ship with `enabled: true`: `logs_k8s_cluster_name`, `logs_k8s_container_name`,
`logs_k8s_deployment_name`, `logs_k8s_namespace_name`, `logs_k8s_node_name`,
`logs_k8s_pod_name`, `logs_k8s_pod_uid` and
`logs_deployment_environment_name`, each storing
`ResourceAttributes['<key>']`. Ten `column` entries of `views/profiles/` are
enabled unless the collector owns the tables and `collect.signals.profiles` is
not `true`. They store the ten keys whose `__otel_materialized_*` columns the
exporter creates on `otel_profiles`: the same eight keys, as
`profiles_k8s_*` and `profiles_deployment_environment_name`, and
`profiles_service_namespace` and `profiles_service_instance_id`. Every other
entry ships with `enabled: false`. A disabled entry is validated and is not
installed.

Publication installs these entries on `otel_logs` and `otel_profiles` with
either owner of `collect.schema`, and waits for the mutations it starts. The
rules below name the logs entries; the profiles entries behave the same way:

- **Column.** The exporter's `__otel_materialized_<key>` column of the same
  expression satisfies an entry, and publication adds no column. On a table
  without one, publication adds a `MATERIALIZED` column `__nm_<hash>` of type
  `LowCardinality(String)` with `CODEC(ZSTD(1))` and runs
  `MATERIALIZE COLUMN`, a mutation that writes the column into the existing
  parts.
- **Index.** `index` of `logs_k8s_namespace_name` and `logs_k8s_pod_name`
  reads `collect.schema.owner`. With `noemata` the entries add a skip index
  `__nm_<hash>` of type
  `bloom_filter(0.01) GRANULARITY 1` on the stored column, the exporter's
  column of an adopted table included, and run `MATERIALIZE INDEX`, a
  mutation that builds the index for the existing parts. With `collector`
  the entries declare no index.
- **A table the collector owns.** With `collector`, publication sends no
  statement to an `otel_logs` that has the exporter's eight columns, and the
  view reads those columns. An index that another deployment added stays in
  place, and publication neither reports nor drops it. On an `otel_logs`
  without the exporter's columns, the entries add their columns as above.
- A later publication of the same entries plans no statement.

The folder of `views/<name>.frame.json` is `views/<name>/`:

- `views/traces/` — the `traces_*` stored columns and the rollups of `traces`,
  `entry_requests`, `outbound_calls`, `db_calls`, `messaging_publishes`,
  `messaging_receives`, and the browser tables `page_loads`, `web_vitals`,
  `browser_errors` and `long_tasks`.
- `views/logs/` — the `logs_*` stored columns, the `logs_by_service_time`
  projection, and the rollups of `logs` and `app_logs`.
- `views/alerts/` — the `alert_transitions` rollup of `alerts`.
- `views/metrics_gauge/` — the `metrics_gauge_*` stored columns and the rollups
  of `metrics_gauge`, its Kubernetes tables and `kafka_consumer`.
- `views/metrics_sum/` — the `metrics_sum_*` stored columns and the rollups of
  `metrics_sum`, its Kubernetes tables, `network_flows` and `tcp_connections`.
- `views/metrics_histogram/` — the `histogram_samples` rollup of
  `metrics_histogram`.
- `views/hosts/` — the rollups of `hostmetrics`, `hostmetrics_gauges` and
  `host_processes`.
- `views/profiles/` — the `otel_profiles` table entry, the `otel_profiles_empty`
  inline view, and the `profiles_*`
  stored columns: the ten exporter keys, and the disabled
  `profiles_stack_id` and `profiles_sample_value`, which store the
  expressions of `StackId` and `SampleValue`.

`views/combined` imports the signal views and `views/alerts`, and
`views/hosts` imports `metrics_sum` and `metrics_gauge`. Each page imports
these views directly or through `views/combined` or `views/hosts`, so the
chain of each table a page reads includes the base view table that the entries
are bound to.

Enable entries in an `acceleration.resources.overrides.json` file beside the
pack file that declares them. The integration install preserves the override
file. An override entry can set `enabled` alone. An override entry with the
same kind key replaces the fields it names, so `rollup.variants` is replaced as
a whole. For example,
`@frames/@opentelemetry/views/traces/acceleration.resources.overrides.json`:

```json
{
  "resources": {
    "traces_http_route": { "enabled": true },
    "entry_requests": {
      "enabled": true,
      "rollup": {
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "1h": { "grain": "1h", "retention": "400d" }
        }
      }
    }
  }
}
```

The identity of a resource is `<file path>#<key>`, such as
`@frames/@opentelemetry/views/traces/acceleration.resources.json#entry_requests`.

Each stored-column entry is named `<table>_<attribute key>`:

- `views/traces`: `traces_*` — `ResourceAttributes` and `SpanAttributes` keys for
  identity (`service_version`, `service_instance_id`,
  `deployment_environment_name`, `deployment_environment`,
  `telemetry_sdk_language`, `telemetry_sdk_version`, `service_namespace`,
  `host_name`, `k8s_node_name`, `k8s_namespace_name`, `k8s_pod_name`), status codes
  (`http_response_status_code`, `http_status_code`, `rpc_grpc_status_code`,
  `rpc_status_code`, `rpc_response_status_code`), HTTP and RPC
  (`http_request_method`, `http_method`, `http_route`, `url_path`,
  `http_target`, `url_full`, `http_url`, `rpc_system_name`, `rpc_system`,
  `rpc_service`, `rpc_method`), peers
  (`peer_service`, `server_address`, `net_peer_name`), database
  (`db_system_name`, `db_system`, `db_namespace`, `db_name`,
  `db_operation_name`, `db_operation`, `db_collection_name`, `db_sql_table`),
  messaging (`messaging_system`, `messaging_destination_name`), browser
  (`session_id`, `location_href`, `event_type`).
- `views/logs`: `logs_*` — `service_instance_id`, `host_name`,
  `telemetry_sdk_language`, `telemetry_sdk_version`, `service_namespace`, and the
  detection-record keys `workflow_ref` (`ScopeAttributes['noemata.workflow.ref']`),
  `alert_transition`, `detection_kind` and `event_id` (the `noemata.*`
  `LogAttributes` keys).
- `views/metrics_gauge`: `metrics_gauge_*` — `host_name`, `service_instance_id`,
  and the keys for pod and container dimensions:
  `k8s_namespace_name`, `k8s_pod_name`, `k8s_container_name`,
  `container_image_tag`, `container_image_name`, `k8s_deployment_name`,
  `k8s_statefulset_name`, `k8s_daemonset_name`, `k8s_replicaset_name`,
  `k8s_pod_start_time`, `k8s_pod_label_app_kubernetes_io_name`,
  `k8s_node_name`, `k8s_cluster_name`, `k8s_pod_uid`, and the object UIDs
  `k8s_node_uid`, `k8s_deployment_uid`, `k8s_statefulset_uid`,
  `k8s_daemonset_uid`, `k8s_job_uid`, `k8s_hpa_uid`, `k8s_service_uid`, and
  `k8s_resourcequota_uid`.
- `views/metrics_sum`: `metrics_sum_*` — `host_name`, `k8s_node_name`,
  `service_instance_id`, `os_version`, `process_pid`, `process_parent_pid`,
  `process_executable_name`,
  `process_command_line`, `process_owner`, the claim UID
  `k8s_persistentvolumeclaim_uid`, and the `attr_*` OBI attribute keys.
- `views/metrics_histogram`: `metrics_histogram_*` — `service_instance_id`,
  `host_name`, and `k8s_node_name`.
- The `@otel_collector` and `@noemata` packs use the `service.instance.id`,
  `host.name`, and `k8s.node.name` columns of the metric and log tables
  without declaring them.

Rules for the stored columns and projection:

- View tables read an enabled, installed stored column when their scalars, aggregates or `where` use its expression. A query that writes the expression itself also reads the stored column when it reads raw rows, except inside a lambda, subquery or `WITH` entry, or in an unaliased select item. A table-qualified expression also reads the source map.
- Enable the stored columns of a table as a set. A query reads the whole attribute map unless every subscript it reads is stored, so a partial set gives no gain and can be slower.
- A measure reads the whole `ResourceAttributes` and `Attributes` maps to build the series key, so stored columns speed up metric pages less than log and trace pages: 1.5 to 3 times on host and Kubernetes pages.
- `logs_by_service_time` is a `projection` entry on `logs`, ordered by `ServiceName` and `Timestamp`. It stores `ScopeName`, `EventName`, `SeverityNumber`, `SeverityText` and every `logs_*` stored column of the file, 3% of the size of a `SELECT *` projection. Enable it together with every `logs_*` column entry: an enabled projection item needs an enabled `column` entry that stores its expression. A `SELECT *` projection on the table does not contain stored columns, so a query that reads one cannot use it. It is in `views/logs/acceleration.resources.json` and lists the expressions of the `logs_*` columns of that file.
- Two entries declare a skip index when `collect.schema` names `noemata`: `logs_k8s_namespace_name` and `logs_k8s_pod_name`. `otel_logs` sorts by time first, so a namespace or pod filter prunes only through the index: on the synthetic table the pod route's count read 32,768 of 4,000,000 rows. No other skip-index entry ships. On a stored column that a service-scoped query reads, an index pruned granules without reducing CPU in every case measured on a copy of live data.

`service_header` and `service_instances` store the group's host, pod, namespace,
version, environment and language as the `Any*` scalars of `traces`
(`anyIf(X, X != '')` over the row scalar). Each rollup in `views/traces/`,
`views/logs/` and `views/alerts/` ships the variants `1m` kept 7 days, `5m`
kept 30 days, `15m` kept 90 days and `1h` kept 400 days:

| Entry                 | From                  | Dimensions                                                                    | Stores measures for                                                                                                                          |
| --------------------- | --------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `entry_requests`      | `entry_requests`      | `ServiceName`, `Operation`, `ServiceVersion`, `IsError`, `IsBrowser`          | RED charts, operations table, the service Overview's grouping sets                                                                           |
| `entry_latency`       | `entry_requests`      | `ServiceName`, `IsRootSpan`, `DurationBucket`                                 | latency heatmaps (service backend tab, traces page)                                                                                          |
| `operation_latency`   | `entry_requests`      | `ServiceName`, `Operation`, `OperationDurationBucket`                         | operation page latency heatmap (buckets from 0.1 ms)                                                                                         |
| `outbound_calls`      | `outbound_calls`      | `ServiceName`, `PeerService`                                                  | dependencies                                                                                                                                 |
| `db_calls`            | `db_calls`            | `ServiceName`, `DbSystem`, `DbNamespace`, `DbOperation`, `DbCollection`       | database calls, database summary (`CallingServiceCount`, `OperationCount`)                                                                   |
| `messaging_publishes` | `messaging_publishes` | `ServiceName`, `MessagingSystem`, `MessagingDestination`                      | published messages                                                                                                                           |
| `messaging_receives`  | `messaging_receives`  | `ServiceName`, `MessagingSystem`, `MessagingDestination`                      | received messages                                                                                                                            |
| `messaging_traffic`   | `traces`              | `MessagingSystem`, `MessagingDestination`, `IsProducerSpan`, `IsConsumerSpan` | `consumer_stall` (`countIf(IsProducerSpan)` and `countIf(IsConsumerSpan)` read the stored `RequestCount`)                                    |
| `app_logs`            | `app_logs`            | `ServiceName`, `SeverityRank`, `SeverityLevel`                                | log volume by severity, `logging_stopped`, `debug_logs_share`, `fatal_log_records`                                                           |
| `service_header`      | `traces`              | `ServiceName`                                                                 | page header (environment, versions, …), volume by service, `service_error_budget`, `weekly_service_report`, `deployment_environment_missing` |
| `service_instances`   | `traces`              | `ServiceName`, `InstanceId`                                                   | instances table, `service_error_budget`                                                                                                      |
| `service_hosts`       | `traces`              | `ServiceName`, `HostName`                                                     | hosts table                                                                                                                                  |
| `service_overview`    | `entry_requests`      | `ServiceName`, `TelemetrySdkLanguage`, `IsBrowser`                            | overview and inventory RED, reliability service failures, service map language                                                               |
| `entry_outcomes`      | `entry_requests`      | `ServiceName`, `Operation`, `ResponseStatusClass`                             | operation outcome series, `new_status_class`                                                                                                 |
| `span_exceptions`     | `traces`              | `ServiceName`, `HasException`                                                 | reliability exception count                                                                                                                  |
| `log_volume`          | `logs`                | `ServiceName`                                                                 | volume tab log rows, `service_name_missing`                                                                                                  |
| `sdk_versions`        | `logs`                | `ServiceName`, `TelemetrySdkLanguage`, `TelemetrySdkVersion`                  | `new_sdk_language`, `sdk_outdated`                                                                                                           |
| `log_errors`          | `app_logs`            | `ServiceName`, `LogPattern`; keeps `IsError` rows only                        | reliability error-pattern table                                                                                                              |
| `alert_transitions`   | `alerts`              | `ServiceName`, `WorkflowRef`, `Instance`, `Kind`                              | `alert_flapping`, `alert_storm`, `correlated_alerts`                                                                                         |
| `rum_vitals`          | `web_vitals`          | `ServiceName`, `PagePath`                                                     | Web Vitals p75 by page and service                                                                                                           |
| `rum_errors`          | `browser_errors`      | `ServiceName`, `PagePath`, `ErrorType`; first and last error time             | browser error counts, `browser_error_rate`, `new_browser_error_type`                                                                         |
| `rum_page_loads`      | `page_loads`          | `ServiceName`, `PagePath`                                                     | page load counts, p75 and `RumSessionCount`, `browser_error_rate`                                                                            |
| `rum_long_tasks`      | `long_tasks`          | `ServiceName`, `PagePath`                                                     | long tasks by page                                                                                                                           |
| `rum_sessions`        | `traces`              | `ServiceName`, `RumSessionId`                                                 | browser session list and session page header (`DistinctPageCount`, entry page)                                                               |
| `rum_session_vitals`  | `web_vitals`          | `ServiceName`, `RumSessionId`                                                 | session page Web Vitals (maximum per metric, user id and email)                                                                              |
| `span_names`          | `traces`              | `ServiceName`; keeps rows with `SpanName != ''`                               | `span_name_cardinality` (distinct and dynamic span names)                                                                                    |

A query level reads an enabled, installed rollup of this table when it names only
the rollup's dimensions and stored measures and holds its `where` ("How queries
read resources" in `@frames/@noemata/docs/accelerators/database-resources.md`). A query that writes an aggregate
inline under an alias, such as `count() AS n` or `anyIf(X, X != '') AS x`, reads the rollup when
the rollup stores the aggregate's states for a listed measure, or the states of the aggregate
without its `If` condition when the condition reads only dimensions; a whole `WHERE` condition or `GROUP BY` expression that a query writes inline reads the dimension that stores its definition, or is dropped when it has the definition of a condition of the rollup's `where`; a query that writes another expression inline reads raw rows.

A query reads the coarsest ready variant whose grain divides its bucket and
the bucket grid its window is widened to (range ÷ 64, snapped to 1m, 2m, 5m,
10m, 15m, 30m, 1h, 2h, …). With the shipped variants, a 4h or 12h range reads
`5m`, 24h and 2d read `15m`, and 7d or longer reads `1h`. Ranges of 3h and
shorter read `1m`; ranges of 30m and shorter use sub-minute buckets and read
raw rows. A `10m` variant serves only 12h and 2d; at 4h, 6h and 24h it falls
back to `1m`.

- Rollups at the shipped variants and retentions hold about 1.2 GB (`1m` 39,
  `5m` 9.7, `15m` 2.5, `1h` 1.0 MB a day); raw OTel data is about 4.5 GB a day.
  The stored columns add 22 MB a day, 4.3% of `otel_metrics_gauge` and 0.4% of
  `otel_traces`.
- No rollup can store these statements:
  - the callers table (`backend_inbound`) joins every client span in the window
    with the service's entry spans; no rollup can store the join;
  - the pod and container tables filter by a subquery over the `svc_pods` context table,
    and the saturation tables join pod usage with a container-limit subquery;
  - the operations sparklines filter by `Operation IN (SELECT … FROM visible)`;
  - the slowest-requests and log tables read rows; the runtime charts read small
    metric tables.
- Tail quantiles (`DurationP95`, `DurationP99`) use a `quantileDD` sketch in
  the rollup. Sparse tails can make the sketch and raw `quantile` select
  adjacent ranks with values that differ by tens of percent.

### Trace and log rollups

- `entry_requests` keeps `IsBrowser` as a dimension. `operation_went_silent` and `logging_stopped` compose five-minute grouped reads before testing daily activity coverage; the latter shares `app_logs` aggregates with `log_volume_change`.
- `traffic_drop` counts only its three comparison periods. A separate service-name scan preserves services with no requests in those periods, including their recovery behavior.

- `log_errors` keeps only error rows (`where: IsError`) and stores `argMax(Body, Timestamp)` per
  `LogPattern`; its size grows with the number of distinct normalised error bodies.
- `rum_sessions` stores one row per session and bucket. Backend spans share the
  `RumSessionId = ''` row of their service.
- No rollup can store these queries:
  - distinct counts over a `EventCount` array join (the reliability exception clusters,
    `AffectedTraceCount`) and `uniqExact` attribute cardinalities (`attribute_cardinality`);
  - per-row tables (slowest requests, DB statements, log tables, span and trace lists, the
    detection timeline), single-entity pages (`traces/{TraceId}`) and the session page's
    event, fetch, error and interaction lists;
  - caller tables and detectors that join spans to their parents (`new_caller`,
    `n_plus_one_db_calls`) or group by `TraceId` (`retry_storm`, `sequential_fanout`);
  - `appears` detectors whose `from` selects `_ts` per row (`new_service_version`,
    `new_dependency`, `new_error_signature`, `new_log_signature`): the group column names are
    part of the detection's state, so a plain `group_by` of the view scalars would reset it;
  - detectors with a time condition inside an aggregate (`traffic_drop`,
    `version_canary`) and pattern watchlists. Their `multiMatchAny` filters
    would run for every ingested row.
- A workflow window whose edges fall inside a rollup bucket reads the edge buckets raw.

### Kubernetes and host rollups

The metric rollups ship the same `variants` as the trace and log rollups. They store
the measures of their view table. A `level` or
`counter` is stored per series, so the dimensions cover the table's `identity`: `K8sPodUid` for the
pod tables, `K8sPodUid` and `K8sContainerName` for container status, `K8sWorkloadUid` for
workloads, `K8sClusterName` and `K8sNodeName` for the node tables, `Attributes` for the host
and endpoint tables. The rollups keep `MetricName` among their dimensions, because the pages and
detectors filter by it. The `Node`, `App`, `ImageName`, `OsName` and `Arch` measures are
`anyIf(X, X != '')` under `as`, the same text the pages write. A page that writes one of
these aggregates under an alias reads the state stored under `as`.

| Entry                   | From                    | Dimensions                                                                                                                                                                      | Stores measures for                                                                                                                   |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s_pod_usage`         | `k8s_pod_usage`         | `ServiceName`, `MetricName`, namespace, pod, cluster, `K8sPodUid`, workload, workload kind, node, `HostName`, pod start text (`PodStartText`); stores `UsageP95` and `UsageP90` | pod tables and series on node, namespace, pod pages, rightsizing detectors and report, `pod_outlier_in_workload`, `pod_memory_growth` |
| `k8s_node_usage`        | `k8s_node_usage`        | `ServiceName`, `MetricName`, `K8sClusterName`, `K8sNodeName`, `HostName`                                                                                                        | node usage series (host overview)                                                                                                     |
| `k8s_node_status`       | `k8s_node_status`       | `ServiceName`, `MetricName`, `K8sClusterName`, `K8sNodeName`, `HostName`; stores `NodeCount` (`uniq(K8sNodeName)`)                                                              | node inventory and facts, host overview facts, `node_left`                                                                            |
| `k8s_pod_phase`         | `k8s_pod_phase`         | `ServiceName`, `MetricName`, cluster, namespace, pod, `K8sPodUid`, `K8sPodPhase`; stores `PodCount`, `NamespaceCount` (`uniq`)                                                  | pod phase, namespace pod counts, `pod_stuck_pending`                                                                                  |
| `k8s_container_status`  | `k8s_container_status`  | `ServiceName`, `MetricName`, cluster, namespace, pod, `K8sPodUid`, container, image name, image tag                                                                             | requests and limits, total restarts                                                                                                   |
| `k8s_workloads`         | `k8s_workloads`         | `ServiceName`, `MetricName`, cluster, namespace, workload, workload kind, `K8sWorkloadUid`, `K8sDeploymentName`, `K8sDaemonSetName`, `K8sStatefulSetName`                       | desired and ready replicas, DaemonSet and StatefulSet detectors, `single_replica_deployment`                                          |
| `k8s_container_state`   | `k8s_container_state`   | `ServiceName`, `MetricName`, cluster, namespace, pod, `K8sPodUid`, container, `K8sContainerStatusReason`                                                                        | `container_crash_looping`, `container_stuck_waiting`, `container_oom_killed`                                                          |
| `k8s_service_endpoints` | `k8s_service_endpoints` | `ServiceName`, `MetricName`, cluster, namespace, `K8sServiceName`, `Attributes`                                                                                                 | `service_endpoints_gone`                                                                                                              |
| `k8s_hpa`               | `k8s_hpa`               | `ServiceName`, `MetricName`, cluster, namespace, `K8sHpaName`; stores `LastAt` (`max(TimeUnix)`)                                                                                | `hpa_at_max`, `hpa_bounds_changed`                                                                                                    |
| `k8s_volumes`           | `k8s_volumes`           | `ServiceName`, `MetricName`, cluster, namespace, pod, `K8sPodUid`, `K8sVolumeName`; stores `VolumeAvailableP5`                                                                  | `pvc_low_space`, `pvc_oversized`                                                                                                      |
| `k8s_resource_quota`    | `k8s_resource_quota`    | `ServiceName`, `MetricName`, cluster, namespace, `K8sResourceQuotaName`, `K8sQuotaResource`                                                                                     | `quota_near_limit`                                                                                                                    |
| `k8s_jobs`              | `k8s_jobs`              | `ServiceName`, `MetricName`, cluster, namespace, `K8sJobName`                                                                                                                   | the metric half of `job_failed`                                                                                                       |
| `kafka_consumer_lag`    | `kafka_consumer`        | `ServiceName`, `ServiceInstanceId`, `MetricName`, `Attributes`                                                                                                                  | consumer lag and assigned partitions on the service page                                                                              |
| `sum_samples`           | `metrics_sum`           | `ServiceName`; stores `SampleCount` (`count()`) and `LastSampleAt` (`maxOrNull(TimeUnix)`)                                                                                      | metric volume by table, service lists with a last metric time                                                                         |
| `gauge_samples`         | `metrics_gauge`         | none; stores `SampleCount`                                                                                                                                                      | metric volume by table                                                                                                                |
| `histogram_samples`     | `metrics_histogram`     | none; stores `SampleCount`                                                                                                                                                      | metric volume by table                                                                                                                |
| `host_levels`           | `hostmetrics`           | `HostName`, `MetricName`, `Attributes`                                                                                                                                          | memory, swap, filesystem, core count, connection levels, host header                                                                  |
| `host_filesystem_trend` | `hostmetrics`           | `HostName`, `MetricName`, `Attributes`                                                                                                                                          | `filesystem_filling_up`                                                                                                               |
| `host_gauges`           | `hostmetrics_gauges`    | `HostName`, `MetricName`, `Attributes`                                                                                                                                          | load, uptime, clock speed, last sample                                                                                                |
| `network_flows`         | `network_flows`         | `ServiceName`, `ResourceAttributes`, `MetricName`, `Attributes`, `StartTimeUnix`, `K8sClusterName`; stores five flow counters and `SampleCount`                                 |
| `tcp_connections`       | `tcp_connections`       | `ServiceName`, `ResourceAttributes`, `MetricName`, `Attributes`, `StartTimeUnix`, `K8sClusterName`; stores four TCP counters                                                    |
| `host_process_levels`   | `host_processes`        | `HostName`, `ProcessPid`, `MetricName`, `Attributes`, `ProcessName`, `ProcessParentPid`                                                                                         | `ProcVirtualBytes`, `ProcessInstanceCount`                                                                                            |
| `host_process_peaks`    | `host_processes`        | `HostName`, `ProcessName`, `MetricName`                                                                                                                                         | `ProcRssBytes`, `ProcThreads`, `ProcOpenFds`; the process page's memory and open-files charts, `fd_usage_high`                        |

- A `level` measure that folds per series needs the table's identity among the dimensions.
  `host_levels`, `host_gauges` and `host_process_levels` store `Attributes` for that reason; every
  `Attributes['…']` scalar (`Mountpoint`, `Device`, `FsState`, `Cpu`) is computed from it.
- A cumulative `counter` read from a rollup matches the raw read when each stored row (series,
  accumulation start, and bucket) contains at most one drop. The drop must fall below the row's
  first value, and later values must stay below the earlier maximum. This covers a process that
  reports 0 at exit and a Docker container restart. The Docker stats receiver gives each container
  the collector's start time, so a restarted container's counter drops to 0 under the same
  `StartTimeUnix`. A counter with several drops in one bucket, such as
  `process.runtime.cpython.gc_count`, stores a different increase in the rollup than a raw read
  computes.
- `network_flows` and `tcp_connections` store cumulative counters. Their dimensions include the
  full series identity and `StartTimeUnix`, as required by the installer. Each bucket row then
  holds one series, and the reduction uses the export interval against the grain (a 15m variant
  folds 15 one-minute exports). The stream scalars that read `Attributes['…']` use the stored
  map. `tcp_rtt` has no rollup because no page
  reads it. The `metrics_sum_attr_*` stored columns hold the OBI attribute keys read by the
  streams (`k8s.cluster.name`, the six `k8s.src.*` and `k8s.dst.*` keys, `direction`, `src.zone`,
  `dst.zone`, `network.tcp.handshake.role`, `reason`). Enable the columns as a set.
- A `rate` measure cannot be stored: a rollup bucket does not keep each series' sample span. The
  host pages' `CpuCoresUsed`, `NetRxRate`, `DiskReadRate`, `ProcCpuCores` and similar read raw
  rows, and so does any panel that selects one beside a level.
- `host_process_peaks` stores the `sumMapIf([toDateTime(TimeUnix, 'UTC')], [Value], …)` state for
  `ProcRssBytes`, `ProcThreads`, and `ProcOpenFds`. The state has one entry per second with samples.
  Merging the state combines processes of one executable within each second, so the rollup can
  calculate the same window peak as raw rows without `ProcessPid` among its dimensions. The state
  size does not shrink with the grain. On the demo, the three metrics store about 5.3 M entries per
  day per variant (12 bytes each, uncompressed). A `1h` variant with 400-day retention would add
  about 24 GiB uncompressed at steady state. The resource declares `1m` (7d) and `5m` (30d)
  variants. Queries that select `ProcCpuCores` or group by `ProcessPid`, including the process tables
  and the process page's summary, read raw rows.
- `k8s_pod_usage` stores the pod start time as the string `PodStartText`: the
  `K8sPodStartTime` scalar parses it without a time zone, which a rollup refuses.
- `host_filesystem_trend` stores `FsUsedBytes`, `FsFreeBytes`, `UsedThen` (the `argMinIf` of `Value`
  over the used `system.filesystem.usage` rows, the first reading of the window) and `FirstAt` and
  `LastAt` (`min` and `max` of `TimeUnix`).
- `host_levels` stores `SampleCount` (`count()`), which keeps every `system.%` row. A host level reads
  no `MetricName` filter of its own, and a rollup that kept only the rows of its measures would
  drop buckets the raw query returns with empty measures. It also stores `OsName` and `Arch`
  (the `anyIf` of `OsType` and `HostArch`) for the host header.
- `k8s_hpa`, `k8s_volumes`, `k8s_resource_quota` and `k8s_jobs` read the view table of one metric
  family each, so the rollup keeps only that family's rows. `VolumeAvailableP5` is the
  `quantileIf(0.05)` of `pvc_oversized` under `as`, with the detector's own text. `K8sPodUid` and
  `UsageP95` / `UsageP90` in `k8s_pod_usage` hold the usage of the rightsizing detectors, which group the usage
  level by pod UID.
- `WindowRestartCount` is not stored: a rollup cannot keep a counter over a table with no
  accumulation start.
- `k8s_pod_phase` stores `PodCount` and `NamespaceCount`, and `k8s_node_status` stores `NodeCount`
  (`uniq` sketches). `uniqIf(x, cond)` and `uniqOrNullIf(x, cond)` read the sketch when `cond` reads
  only dimensions, which is why `K8sPodPhase` is a dimension of `k8s_pod_phase`. `host_process_levels`
  stores `ProcessInstanceCount`. `uniqIfOrNull` returns NULL only for a group without rows, which a
  sketch does not answer, so a rollup stores `uniqOrNullIf` only.
- No rollup can store these panels:
  - every panel that selects a `rate` measure, such as the host page rates: their cumulative source counters declare no `monotonic: true`, so no rollup serves
    the rate. A rollup that lists a counter serves a rate over it only when the counter declares
    `nullable: false` and, for a cumulative counter, `monotonic: true`;
  - the `hpa_thrashing` and `node_underutilized` window functions;
  - every panel and detector that selects `WindowRestartCount`;
  - detectors that select `TimeUnix AS _ts` per row (`new_namespace`, `new_node`, `new_workload`,
    `image_changed`, `host_rebooted`, `os_version_changed`) or `toStartOfHour(TimeUnix)`
    (`node_disk_forecast`, `pvc_forecast`), or put a time condition inside an aggregate
    (`close_wait_growth`);
  - `idle_workload`, whose levels read no table of an installed pack rollup.

## Query guidance

- Frame queries bind the page's time range automatically; `{Name:Type}`
  placeholders resolve from context (route params, url state,
  `@block/context` extend values).
- Count with a bare `count()` / `countIf(…)` — the client reads `UInt64`
  exactly, and a `toUInt32(…)` wrapper truncates above 4.29e9. Quantiles with
  `quantileOrNull`. Read a metric through a measure of its stream (`PodCpuUsage`,
  `NodeConditionReady`, `FsUsedBytes`). Write an aggregate over `Value` inline only for a
  reading no measure expresses: a quantile over raw samples, a window function, or the first
  sample of a window.
- **A per-metric condition inside an aggregate does not prune.** Every
  `MetricName = 'x'` written inside an `…If(…)` must also appear in the
  query's (or the stream's) `WHERE MetricName IN (…)`, or the query reads
  every metric on the entity.
- **A measure reads `0` for a group that has no sample of its metric**, and the query scans
  only the rows its selected measures name, so a group with no sample of any of them is absent.
  A container with no limit reads `0`: write `nullIf(ContainerCpuLimitCores, 0)` where an absent
  limit must read `—` or must not count as a ceiling.
- **Sums are cumulative, including the level-shaped ones.** Every `sum`
  family verified here is `AggregationTemporality = 2` — `jvm.memory.used`,
  `jvm.thread.count`, `go.goroutine.count`, `go.memory.used`,
  `dotnet.gc.last_collection.heap.size`,
  `process.runtime.cpython.thread_count`, `system.memory.usage` included. So:
  a **level** is a `level` measure; a real **counter** is a `counter` measure, which reads per
  series and clamps a restart at zero.
- **Sums are mixed-temporality and mixed-monotonicity.** Measured over 2 h:
  160 metrics cumulative against 8 delta, and among the cumulative ones 116
  monotonic against 44 non-monotonic. Histograms are cumulative except the
  `vitest.*` histograms from `@noemata/vitest-instrumentation`, which are delta.
  A measure that assumes temporality or monotonicity must filter on
  `AggregationTemporality` or `IsMonotonic` in its own `where` clause.
- **`system.*` is not the hostmetrics receiver's private namespace.** The
  Python SDK's system-metrics instrumentation emits `system.memory.usage`
  into `otel_metrics_gauge` beside the receiver's `otel_metrics_sum` copy, so
  blending `hostmetrics` and `hostmetrics_gauges` on that name double-counts.
  Worse for a coalesce: in the OTel demo, the **only** rows of
  `system.cpu.utilization` / `system.memory.utilization` are that SDK's, from
  two pods, carrying the `k8s.node.name` of the node they sit on — read
  unpinned, a container's cgroup view becomes the node's. Pin
  `ServiceName = ''` (the receiver writes no service) and one source per panel.
- **Pin `ServiceName` in metrics panel queries** — it leads the sort key,
  and while it is unconstrained `MetricName` barely prunes. Infra metrics
  write an empty service, so k8s/host panels add the literal
  `ServiceName = ''` (1.8–3.4× fewer rows measured); runtime panels pin the
  real service (7.3×). Keep the pin in the panel, not the stream — a
  user's pipeline may enrich receiver rows with a service name.
- **`system.*.utilization` is opt-in; the counters behind it are not.** The
  hostmetrics receiver ships `system.cpu.time` and `system.memory.usage`
  enabled and `system.cpu.utilization` / `system.memory.utilization`
  **disabled**, so a panel reading only the utilization gauges is blank on a
  stock collector. Derive instead, and coalesce the gauge over it where a
  deployment does emit one: CPU busy is `1 − Δidle/Δtotal` over per-`(host,
cpu, state)` deltas of `system.cpu.time`; memory and swap are the `used`
  share of the latest per-state sample of `system.memory.usage` /
  `system.paging.usage`. Measured on the demo's nodes, that reads 34 % and
  19 % busy where the utilization gauges reported nothing at all.
- **Units are not uniform**: `nodejs.eventloop.delay.*` is **seconds**
  (mean ≈ 0.012), `dotnet.gc.pause.time` is a cumulative counter in
  **seconds** (not a histogram like `jvm.gc.duration`), container/pod CPU
  usage and `k8s.container.cpu_request/cpu_limit` are all cores.
- **`IsError` is NULL, not false, on a span carrying neither an HTTP nor a
  gRPC status code** — the majority of spans. `if()` treats a NULL condition
  as false and returns a non-nullable type, so `if(IsError, …)` and
  `countIf(IsError)` are still correct; a three-way NULL-aware bucketing is
  not.
- A query output alias must not collide with a view scalar of the same name
  (any table) unless it references it (`any(DeploymentEnvironment)` is fine,
  a fresh expression named `Rate` is not).
- `group_by` must reference select aliases, never a bare expression.
- **The far side of a caller join must opt out of scoping.** Route params
  scope every table in the view, which would also constrain the parent span
  of an inbound-caller join to the current service. Join against a table
  declared `"disable_auto_scope": true` (`all_spans` on the service page,
  `unscoped_spans` on the operation page).
- **Look an entity up by id with `@expr/unbound_query` + an explicit
  `timerange`**, not the page window: the RUM session page reads
  `{ "start": "now-7d" }` (the whole retention) so a session resolves
  whatever the picker says, and trace lookups expand ±48 h.
- Restarts in the window are the `WindowRestartCount` counter; the lifetime count is
  `ContainerRestartCount`.

## Design conventions

The general rules live in `@noemata/docs` → _Authoring Frames → Designing
dashboards_; the pack holds itself to them, and changes are reviewed against
them:

- **Every panel passes the context test** — what does this value tell the
  user _on this page_? Prefer trends, time-over-time comparisons, and ranks
  over raw levels; no stat rows stamped across pages as boilerplate.
- **Verdicts only against owned thresholds.** The pack tints CWV at
  Google's published p75 thresholds and pod usage against declared
  requests/limits — nothing else renders a judgment. Alerting is the
  detection rules' job (below); rank-and-change surfaces must not grow
  invented cutoffs.
- **Red is reserved for failure** (outcome palette, severity, error
  strips); categorical hue is identity, held consistent by the shared color
  scale. Nothing is tinted decoratively.
- **Sampling, caps, and defers state themselves** in the panel description
  with the rate or bound — the service map's sampling note is the model.
- Direction and open work items: `packages/dev-docs/content/opentelemetry-dashboards.md`.

## Dashboards in this pack

Host charts and process tables retain `Device`, `ProcessPid`, `ProcessName`, `ProcCpuCores`, and `ProcRssBytes` as output names. Use these names in chart channels and row expressions.

Each entity has its own route. The `services`, `traces`, `hosts`, `k8s`, and
`k8s/{K8sClusterName}/namespaces` routes provide listings. The cluster page
lists nodes, namespaces, and workloads. Services, HorizontalPodAutoscalers,
PersistentVolumeClaims, and PersistentVolumes have pages without listings;
detections and links open those routes. Every Kubernetes entity route has a
README beside its frame (see [`k8s/README.md`](k8s/README.md)). The remaining
fleet questions are **sections of the `@opentelemetry` page**, each a route
of its own (`@opentelemetry/<section>`). A hub panel that shows a slice of an
entity carries an `aside` link to its listing: the overview's Services
inventory → `services`, the infrastructure Nodes and Namespaces stats → `hosts` /
`k8s`. The hub sets the **4 h** default window in
`settings.default_timerange`; child routes inherit it. The host page and its two process pages set a **1 h**
window because their host-scoped rollups cannot prune by sort key. Their shorter
window limits the scan. Each of these defaults compares against one day earlier
(`comparison`), and every query bar shows the comparison dropdown.

Pages declare sections under `routes.children` and render them with
`@block/tabs`. Each section has its own URL, such as
`services/{S}/operations`, `hosts/{H}/disk`, or
`k8s/{C}/namespaces/{Ns}/pods/{P}/logs`. The service page also accepts `?kind=`
as a link hint (below).

| Route                                                                           | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@opentelemetry`                                                                | The hub, showing its `routes.default` section (`overview`)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@opentelemetry/{overview,rum,infrastructure,volume,database,reliability}`      | One section of the hub (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@opentelemetry/storage`                                                        | On-disk footprint from `system.parts`: stats, the treemap, per-service share of the `?vol_table=` table (default `otel_logs`). Its own frame because `system.parts` shares no column with the signal tables; the Volume section embeds its body                                                                                                                                                                                                                                            |
| `@opentelemetry/services`                                                       | Service inventory: every service with namespace and environment beneath the name, kind badge, language, instances, traffic and error sparks, error rate, a latency spark, p95, and last seen; ranked by traffic. Browser apps sit in a second table because their trace roots are interactions                                                                                                                                                                                             |
| `@opentelemetry/services/{ServiceName}`                                         | One service, **kind-forked** (below); `?kind=` link hint. The backend overview's p95 line is change-annotated (`changes`): severity-coloured rules mark detected steps, spikes and trend changes, dashed while provisional                                                                                                                                                                                                                                                                 |
| `@opentelemetry/services/{S}/operations/{Operation}`                            | One entry operation: facts, RED stats, percentiles, requests by response status, latency distribution, example requests (`?examples=`), and probe-gated callers and failures (below). No detections rail: operation subjects are URL-encoded and cannot be matched from the route param                                                                                                                                                                                                    |
| `@opentelemetry/services/{S}/sessions/{RumSessionId}`                           | One RUM session: the session facts, captured vitals against the CWV thresholds when reported, then the visitor's timeline (loads, route changes, interactions, fetches, long tasks, errors). 7-day id lookup                                                                                                                                                                                                                                                                               |
| `@opentelemetry/traces`                                                         | Every trace in the window, one row per root span: duration heatmap coloured by each band's share of its bucket, beside the whole-window histogram, then the table (`?traces=` Recent / Slowest / Errors) with root operation, service and status beneath, duration, span and service counts, started                                                                                                                                                                                       |
| `@opentelemetry/traces/{TraceId}`                                               | One request, titled by its root span: the trace status, start time, the root span's service, pod and node (each hidden when empty), then duration, span, service and error counts. When the span carries a cluster name, pod and node open their Kubernetes pages. The page also shows a cross-service waterfall sized to the span count (16 rows visible, scroll beyond), the spans table and the trace's log lines. Waterfall and spans table open the same span drawer. ±48 h id lookup |
| `@opentelemetry/hosts`                                                          | Every machine in one table: platform and zone or OS and architecture, then cores and memory, beneath the name; CPU and memory sparks with busy and used shares, load 1m, uptime, a Kubernetes node link, node condition, last seen. A node and its host are one row                                                                                                                                                                                                                        |
| `@opentelemetry/hosts/{HostName}`                                               | One machine: identity facts, the detections rail, a Kubernetes node strip with links to the cluster and node pages, then the sections the probe allows. 1 h window                                                                                                                                                                                                                                                                                                                         |
| `@opentelemetry/hosts/{H}/{overview,memory,disk,network,processes,profile}`     | One section of the host page (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `@opentelemetry/hosts/{H}/processes/{ProcessName}`                              | One executable: instances, CPU, memory, open files and last seen as stats, CPU by state, resident memory, open files and instance count over time, and a row per PID with its command line beneath. 1 h window                                                                                                                                                                                                                                                                             |
| `@opentelemetry/hosts/{H}/processes/{ProcessName}/{ProcessPid}`                 | One instance: command line, executable, owner, parent PID, five stats, CPU by state, resident memory, threads and open files. 1 h window                                                                                                                                                                                                                                                                                                                                                   |
| `@opentelemetry/k8s`                                                            | Every cluster the cluster receiver reports, with its UID and node count. A row opens the cluster                                                                                                                                                                                                                                                                                                                                                                                           |
| `@opentelemetry/k8s/{K8sClusterName}`                                           | One cluster: the detections rail, then its nodes with conditions and allocatable capacity, its namespaces by pod count, and its workloads (CronJobs included) with desired and available counts                                                                                                                                                                                                                                                                                            |
| `@opentelemetry/k8s/{C}/nodes/{K8sNodeName}`                                    | One node: conditions, pressure, allocatable capacity, kubelet, runtime and OS versions, a link to the host page, and the pods on the node                                                                                                                                                                                                                                                                                                                                                  |
| `@opentelemetry/k8s/{C}/namespaces`                                             | Every namespace: workloads, pods with the phase split beneath, open alerts, restarts in the window with their per-bucket bars, CPU and memory. A row opens the namespace                                                                                                                                                                                                                                                                                                                   |
| `@opentelemetry/k8s/{C}/namespaces/{K8sNamespaceName}`                          | One namespace: `overview` and `pods` sections (below)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/workloads/{K8sWorkloadKind}/{W}`        | One workload of one kind. Deployments, StatefulSets, DaemonSets and ReplicaSets: facts, replicas available vs desired, restarts per bucket by pod, CPU and memory by pod, and its pods. CronJobs: active jobs, run counts, a Runs table that opens each Job, and its pods. Jobs: active, succeeded and failed pods, completions, parallelism, the owning CronJob, and its pods                                                                                                             |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/pods/{K8sPodName}`                      | One pod: facts, then `overview` (usage vs request and limit, restarts, network, containers, traffic served), `logs`, `events` and `profile` sections                                                                                                                                                                                                                                                                                                                                       |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/pods/{P}/containers/{K8sContainerName}` | One container of one pod: state, last exit, ready, image, pod, workload and node links, then `overview` (usage vs request and limit, restarts, waiting and terminated reasons), `logs` (stdout and stderr) and `events` sections                                                                                                                                                                                                                                                           |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/services/{K8sServiceName}`              | One Service: the detections rail and its endpoint counts by type and condition                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/hpas/{K8sHpaName}`                      | One HorizontalPodAutoscaler: the detections rail and its current, desired, minimum and maximum replicas. A row opens the workload it scales                                                                                                                                                                                                                                                                                                                                                |
| `@opentelemetry/k8s/{C}/namespaces/{Ns}/pvcs/{K8sPersistentVolumeClaimName}`    | One PersistentVolumeClaim: the detections rail, its phase, requested and provisioned capacity and storage class, and the pods that mount it                                                                                                                                                                                                                                                                                                                                                |
| `@opentelemetry/k8s/{C}/pvs/{K8sPersistentVolumeName}`                          | One PersistentVolume: the detections rail, its phase, capacity, storage class and reclaim policy                                                                                                                                                                                                                                                                                                                                                                                           |

Hub sections:

| Section          | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`       | The landing surface. Environment and Namespace filters above the detections rail, then **Active alerts** beside the service map, the pod saturation map (CPU or memory by switch), and the **Services** inventory with traffic bars, request count, error rate, p95 and open alerts; the inventory links to `services`                                                                                                                                                                                                                                                                                                    |
| `rum`            | Real users, fleet-wide: the browser-app inventory (sessions, page loads, load p75, JS errors, sessions with an error), sessions per bucket by app beside the errors visitors hit (JS errors and failed fetches), top pages across apps, and the error digest when JS errors exist. Probe-gated on any browser span existing                                                                                                                                                                                                                                                                                               |
| `infrastructure` | The platform: Namespace and Node filters, the detections rail over host and Kubernetes subjects, node / namespace / pods running / pods not running / container restart stats (the Nodes and Namespaces stats link to those listings), container restarts per bucket by namespace beside pods by phase, the pod waffle (CPU or memory by switch, against declared limits, shared scale, every cell links to its pod), and the Pods table (workload and node beneath the pod, namespace, phase, CPU, memory, usage vs limit tinted against the limit, restarts, with link columns to the pod, namespace and node)          |
| `volume`         | What is this costing? Rows ingested per bucket by physical table beside the top producers of the selected table (`?vol_table=`), then the probe-gated storage section: on-disk stats, the footprint treemap, and the estimated per-service share of that table. Storage is its own frame (`@opentelemetry/storage`, views `storage` + `combined`) whose body this section renders through `@block/frame`'s `block`; `system.parts` shares no column with the signal tables, so it stays out of the hub's view. `?vol_table=` and the `signal_rows` query are expression templates in `tabs/volume.templates.json#/expr/*` |
| `database`       | The database inventory: one row per database, whatever kind of system serves it — name, `Kind` badge, call bars, call rate, error strip, error rate, p95, distinct services and operations; a row click opens the database peek. A kind that addresses a single unnamed database takes the kind's name as its name. Then calls per bucket and p95 broken down by `?db_by=`. Probe-gated at zero base-scan cost: the inventory query doubles as the probe                                                                                                                                                                  |
| `reliability`    | Fleet triage: Service and Environment filters, failed requests / error rate / services with failures / log errors against the comparison window (one day earlier by default), failed requests per bucket by the top five services beside log errors per bucket by severity, **Where failures land** (eight services by failures, with their share), and **Error clusters** — exception span events and error logs clustered by service and masked message, each row opening the latest example with its stack trace and trace hop                                                                                         |

Host page sections, gated by one probe over `hostmetrics` (`host_facts.Sections`):
`overview`, `memory`, `disk` and `profile` render for every host, `network` when
`system.network.io` was reported, and `processes` when
`system.processes.count` was.

| Section     | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`  | Six stats with sparks (CPU busy, memory used, load 1m, disk read and write, filesystems used), CPU by state against the core count beside memory by state, load 1m / 5m / 15m against the core count beside disk I/O, the Kubernetes node facts (cluster, status, pressure, allocatable CPU and memory, pod capacity) when the cluster receiver knows this machine, then Pods on this node beside Services running here for a node, Top processes by CPU beside Services running here for a scraped host, and Services running here alone otherwise |
| `memory`    | Paging operations and page faults per bucket, then the top processes by memory                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `disk`      | Filesystems per mount (device and type beneath; used, total, share, inodes), throughput beside operations, operation latency beside pending operations                                                                                                                                                                                                                                                                                                                                                                                              |
| `network`   | Received / transmitted / TCP connection / listening socket stats, throughput beside packets, TCP connections by state beside dropped packets, and the per-interface table                                                                                                                                                                                                                                                                                                                                                                           |
| `processes` | Process count stats, process count by status over time, and every process the collector can read with its command line beneath, CPU and memory with their share of the machine, threads and open files; a row click opens the process page                                                                                                                                                                                                                                                                                                          |
| `profile`   | The shared Profile tab ([Profiles](#profiles-opentelemetryviewsprofiles)) over every process on the host whose profile rows carry the host's `HostName`                                                                                                                                                                                                                                                                                                                                                                                             |

The Overview section is the **landing surface**. Its filters sit above the
detections rail. Below the rail:

- **Active alerts** groups up to 500 `@opentelemetry` pages with alert
  episodes in the selected window by page kind (service, operation, host,
  process, namespace, workload, pod, or RUM session). It reads
  `@core/detections.templates.json#/expr/alert_episodes`. Each cell shows the
  page's latest state: the most severe alert still firing (`critical`,
  `warning`, or `info`), `stale` when an alert is stale, or `resolved` after
  every alert for the page resolves. Cells use the `annotation_severity` palette,
  with `resolved` and `stale` as aliases of `ok` and `neutral`, and link to
  their pages.
- The **service map** colours a service's stripe from the same alert rollup
  through `nodes.color`: `error` for critical, `warning`, then `info`.
- **Pods · CPU** and **Pods · Memory** maps sit side by side. They use the
  Infrastructure section's `pod_map_cpu` and `pod_map_memory` templates over
  the `pod_inventory` expression template. The Infrastructure section and the
  cluster page use `pod_map_switch`, which shows one `pod_map` waffle with a
  CPU / memory switch (`?pods=`).
- **Services** lists up to 500 non-browser services that handled a request,
  busiest first. Rows show traffic bars, request count, error rate, p95 and
  the number of alert instances firing for the service or its operations.
  Browser apps are listed on the RUM section.

The overview omits fleet-wide request rate, p95, and error share because those
values combine services with different traffic patterns. For example,
`product-catalog` at 1.4 ms and `claude-code` at half an hour produce a value
that shifts with the traffic mix. The overview places comparable readings
side by side and puts non-comparable readings in one table as
columns.

Explore surfaces (log streams, topic panels) are not hub sections: they live on
the entity that owns them — a service's Logs tab, a pod's Logs section, a
broker's own service page. The hub answers fleet questions and hands off. The
one fleet-wide explore surface is the `traces` listing, which is an entity
index first: one row per trace, not per span.

### The detections rail

The hub overview and the service, host, and Kubernetes pages show an
**Alerts and changes** timeline rail. The rail uses
`@core/detections.templates.json#/block/detections_rail`, which is also used by
the ClickHouse pages. It reads rows from the `caption_events` context entry.
The `rows` parameter sets their names (`Alerts` and `Changes` by default), and
`description` and `empty` override the displayed text. A badge beside the
title counts the alerts that fired inside the range and the alerts still
firing. Reading rows by name
lets the rail show its full-height loading skeleton while the query runs; a
query passed as a template parameter delays rendering until it resolves.
`entity_detections` renders it through
`@core/detections.templates.json#/block/frame_rail`, which binds the rows of
`#/expr/rail_events`. The service pages
and the service peek use `service_detections`, which sets `entity_frame` to
`@opentelemetry/services/{ServiceName}`. The Kubernetes pages use
`k8s_entity_detections`, which adds an `Events` row (below). The
`fy` channel reads `row`, which assigns changes without alert state to the
`Changes` row and all other records to the `Alerts` row. The rail reads the
`detections` table (`@core/views/detections`, imported by `views/combined`,
see [Detection records](#detection-records-opentelemetryviewsdetectionsalertsrecommendationschangesextractions))
and keeps the rows whose `subject_frame_id` is the page's frame id or a frame beneath
it: `subject_frame_id = {entity_frame} OR startsWith(subject_frame_id, entity_frame + '/')`.
Each page sets `entity_frame` to its own route through `@block/context`
(`@opentelemetry/services/{{ServiceName}}`,
`@opentelemetry/hosts/{{HostName}}`, …), so a service page also shows the
detections recorded for its operations and sessions, and the hub overview,
whose `entity_frame` is `@opentelemetry`, shows every detection in the pack.
A bar spans the time an alert was firing; a marker is a recorded change (a
deploy, a new error signature, a restart, a step in a rate). The rail combines
transition and change records inside the window with one window per alert
episode from `@core/detections.templates.json#/expr/alert_episodes`. The
template reads the `noemata.alert.level` gauge in `alert_readings` from
`@core/views/detections`, imported by `views/combined`. Transition records that mark the start of an alert window
are omitted because the gauge supplies the bar. An alert already firing when
the window starts draws from the left edge. Rule labels use the earliest event
time, clamped to the window start, so an episode that began earlier can still
be labeled. An episode is stale when its last nonzero reading is more than two
schedule intervals before the window end, capped at now. Stale bars use the
neutral color and end one interval after the last reading. The rail groups
events by rule. Selecting a rule opens a drawer with workflow facts, the
workflow guide, and an **Instances** rail showing events in the
selected time range. The rail has one row per instance, captioned with its
instance key; captions and markers link to the instance page. The facts and
guide use `@core/workflows.templates.json#/block/workflow_details`. A
Kubernetes event reason has no workflow, so its drawer shows only the event
rail. Modified clicks on captions open the rule page at
`{owner}/+/detections/workflows/{W}`. The rail title links to the
`+/detections/alerts` section of `entity_frame`.

`k8s_entity_detections` is a partial over the same rows with two additions. A
`subject_pattern` parameter matches further subjects: the workload page passes
the workload name plus the hash suffixes Kubernetes appends, so it shows its
pods' restarts and alerts. A third union arm reads the frame's
`k8s_object_events` table, the `k8s_events` stream narrowed to the page's
object (see [Kubernetes pages](#kubernetes-pages)), and draws each event as a
marker on an `Events` row: the caption is the event reason, a `Warning` event
is amber, the hover card carries the message and the recurrence count, and
the marker links to the page of the object the event is about. The
`WorkflowName` and `InstanceKey` link params are null on event rows, so the
object link carries no query string. The infrastructure section
(`tabs/infrastructure.templates.json#/block/rail`) uses the same partial. Its
`caption_events` contains subjects under `@opentelemetry/hosts` and
`@opentelemetry/k8s`, and its `entity_frame` is `@opentelemetry`. The trace,
operation, session and process pages have no rail; the operation page cannot
have one because operation subjects are URL-encoded and cannot be matched from
the route param.

### The service page

`services/{ServiceName}` resolves **kind** from the facts query the header
already pays: `ServiceKind` is `browser` when any span has `IsBrowser` or
the service emits `documentLoad` / `documentFetch` / `resourceFetch` spans,
`metrics_only` when the window holds no spans, and `backend` otherwise. A
propagated `session.id` does not make a service a browser app. List surfaces
pass `kind` as a link hint (`?kind=`) so warm navigation skips the probe; the
probe is the deep-link fallback. The header carries Environment, Version, and
Instance filters. Its facts list each distinct environment and version in the
window, sorted and separated by commas, along with the service language. Tabs
by kind:

- **backend** — Overview (the rail; latency p50 / p95 / p99 with `changes` on p95
  and version rules, beside requests per bucket by outcome; the saturation
  slot beside **Where the time goes**, the five operations by total time with
  their transport beneath) · Operations (one table with operation, requests,
  traffic and error bars, latency spark, p95, total time,
  error rate; a row opens the operation) · Dependencies (Outbound calls, whose row
  peeks the dependency, beside Inbound callers, whose row opens the caller
  with its calling operation beneath and a waterfall hop in the last column,
  then Database calls, Topics produced to, Topics consumed from) · Reliability
  (error rate over time by `?errors_by=` beside Failing operations, then **How
  it fails** — failure clusters with the attribute contrast in their drawer) ·
  Traces (duration heatmap beside histogram, then Requests with the
  `?traces=` Slowest / Recent / Errors switch, outcome badge and waterfall hop)
  · Logs (log rate, error share and warning stats, log volume by severity,
  the log stream with the scope beneath each message and the full body in a
  drawer) · Infrastructure (Instances beside Versions, Pods with usage vs
  limit tinted and restarts beside Hosts, then the runtime family panels —
  JVM, Go, CPython, Node.js, .NET — chosen by SDK language with a metric-name
  probe fallback and omitted when no runtime metric exists). The Overview's
  percentiles, traffic, versions and where-the-time-goes panels share one
  `GROUP BY GROUPING SETS` scan of `entry_requests` (`svc_entry_sets`), and
  each reads its set with `@expr/grouping_set`; the stat row keeps its own
  paired query. With the `entry_requests` rollup enabled, the grouping-sets
  query reads the rollup. `OperationLabel` is a row expression over
  `Operation`. `Transport` reads the stored `RpcSpanCount`, `AnyRpcSystem`,
  `HttpSpanCount` and `AnySpanKind` states. In a four-hour demo query for
  `frontend`, the raw-span query used 1,087 ms of CPU. A hand-written query
  over the installed 1m rollup used 103 ms of CPU and decompressed 6.5 MB; the
  new targets were not installed on the demo, so this measurement estimates
  their performance. · Profile (the shared Profile tab; see
  [Profiles](#profiles-opentelemetryviewsprofiles)).
- **browser** — Overview (the rail; page load p75, sessions, JS errors and
  sessions with an error; the LCP / INP / CLS p75 tiles, each stating when no
  `webvitals` span carried its metric; page views per bucket beside
  fetches by outcome; Top pages) · Pages (load p50 / p75 / p95 beside
  interactions per bucket, the Pages table, Interactions by element) · Vitals
  (probe-gated: LCP, INP and CLS distributions with threshold bands, p75 over
  time, vitals by page) · Requests (fetch stats, fetches by outcome beside
  fetch time p50 / p95, Endpoints called from the browser with method and host
  beneath and a trace link, Individual fetches with the `?fetches=` Failed /
  Slowest / Recent switch) · Errors (probe-gated: JS errors by class beside
  failed fetches by status, the error digest, failed fetches by endpoint) ·
  Sessions (stats, sessions per bucket beside the session length
  distribution, the 500 most recent sessions). The browser tabs read span
  names on `traces`, because a browser SDK may report no
  `telemetry.sdk.language`, which leaves the language-keyed RUM tables empty.
- **metrics_only** — Overview (the counter and gauge families the service
  reports, with series counted by resource and data-point attributes,
  points, last seen and, for gauges, the range of series' last readings) · Logs ·
  Infrastructure · Profile.

Core Web Vitals are evaluated at **p75** against the official thresholds
everywhere they appear: LCP 2500 / 4000 ms, INP 200 / 500 ms, CLS 0.1 / 0.25
(unitless). FID is legacy — drawer and session page only.

### Kubernetes pages

Each Kubernetes entity route has a `README.md` beside its frame. The file documents the object identity, page data sources, panels, observing rules, and verified limits. Each object page shows Kubernetes events on the rail and in an Events table (`k8s/events.templates.json#/block/object_events`), both reading the frame’s `k8s_object_events` table. [`k8s/README.md`](k8s/README.md) indexes the entity references and documents shared routing, identity, collector, detection, resource, and report behavior.

### Templates and shared partials

Each hub section's content lives in `tabs/<section>.templates.json`: named
blocks per panel group (`filters`, `rail`, `kpis`, `service_map`, …) plus a
`body` block that assembles them, so a section stays a small, focused file and
every panel group is addressable by name. The service page's arms live the
same way in `services/{ServiceName}/{backend,browser}.templates.json` under
`backend_<tab>` / `browser_<tab>` ids, the host page's sections in
`hosts/{HostName}/tabs/<section>.templates.json`, the Profile tab that
service, host and pod pages share in `tabs/profile.templates.json`, and a
listing with more
than one panel group keeps its own file beside the frame
(`services/inventory.templates.json`, `hosts/inventory.templates.json`); a
single-panel listing is authored inline.

Entity pages use named template blocks for panels. Add an `.overrides` file to
replace a panel by name. `hosts/{HostName}/host.templates.json` carries the
host page's identity, rail, node facts and node tables;
`k8s/…/pods/{K8sPodName}/pod.templates.json` one block per section;
`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/namespace.templates.json` and
`traces/{TraceId}/trace.templates.json` their page's panels; the frame keeps
the route's params, view, probe and layout. Shared partials live in
`opentelemetry.templates.json`, the detections rail in
`detections.templates.json`, relations in `relations.templates.json`, badges
in `badges.templates.json` (severity, HTTP status, span kind, status code,
environment, service kind, database kind, workload kind), and the span
vocabulary in `spans.templates.json`: `#/expr/trace_spans` is the one ±48 h
span query the waterfall and spans table read, and `#/block/span_detail` is
the span drawer's body (KV strip, status message, events, attributes,
operation link). The trace page's waterfall and spans table, and the
waterfall hop's peek, open that same body: the block's `as: "selected"`
publishes the clicked row, so the body binds `from: "selected"` identically
wherever it is used.

The waterfall labels each span with its `SpanName`, its `ServiceName` on a
second line, and colours the bar by that service on a `share: "service"`
scale, so a hop between services is visible in the timeline itself and the
colours agree with any sibling chart sharing that key.

The pack uses shared partials for trace, service, and database links. When a
row has a trace ID, `trace_waterfall_hop` (which takes a string `trace_id`)
renders a **View trace** button. The button opens the trace in a nested drawer
through `@block/frame` on `traces/{TraceId}`, outside the host page's scope.
The drawer includes an **Open the full trace** link. Selecting a span opens its
detail drawer above the trace. The reliability section's error
clusters, the service page's dependencies, traces and failure drawers, and the
operation page's callers and example requests all use it. `service_peek`
(the service map and the dependencies tab) and `database_peek` (the Databases
section) are the same idea for a service and a database.

`failure_cluster_detail` is the body every failure-cluster drawer opens — the
service's **How it fails** digest and the operation page's — and it carries
`failure_contrast`, the "what distinguishes these?" partial: span and resource
attributes ranked by how much more often this cluster carries them than the
rest of the traffic in scope. Three rules keep it readable:

- **Capped at 2,000 requests a side**, sampled independently, so the shares are
  within-side and an uneven cap cannot skew them.
- **A value must appear at least twice** in the selection. Without it a
  per-request identifier wins outright when a cluster is small: 28 failures
  each carrying a distinct `app.user.id` gives every one of them a 3.6 % inside
  share against 0.05 % outside — measured, and it filled the whole panel.
- **One row per attribute key** (`LIMIT 1 BY`), so a near-continuous key reads
  as one trait instead of twelve spellings of it, and the status attributes the
  cluster is keyed on are excluded, since they contrast only with themselves.

It is scoped by whatever the page scopes: on the operation page the baseline
is that operation's other requests, on the service page it is every operation
the service handles, which is where a route or method contrast has room to
appear. Measured on `frontend`: 100 % of its 500s are `POST`, 90 % are
`/api/checkout`, against 0.3 % of everything else.

### The saturation slot

The backend Overview carries the fourth golden signal, and which form it takes
is decided by two probes the page already pays for:

- **Pods with a declared ceiling** — usage over `k8s.container.cpu_limit` /
  `memory_limit`, under the same every-container rule the infrastructure
  section's waffles use. This is the one panel on a service page that renders
  a judgment, and it can because the operator owns the threshold: amber from
  80 %, red at 100 %, since crossing a limit means throttling or an OOM kill. A
  pod without a ceiling reads "—", not an empty bar.
- **Consumer-kind services** — `messaging_receives` traffic makes lag the
  saturation signal, read from `kafka.consumer.records_lag_max` as a **max**
  across instances (the backlog a message waits in is the worst partition's,
  not the fleet's mean), beside the partition count so a rebalance is visible
  when lag climbs. Untinted: nothing owns a threshold for lag.
- **Both, when both apply.** A consumer that also declares pod limits has two
  saturation signals and they answer different questions; the page shows both
  rather than picking.
- **Neither** — no panel. `saturation_probe` decides from the already-
  materialized per-pod table, and `facts.ServiceConsumerKind` rides the
  header's own scan, so an absent slot costs no query of its own.

### Row clicks vs link columns

A row click means one thing, so a table only takes one when a **single**
entity is the row's subject. The whole-row click then navigates to that
entity (the service inventory, Where failures
land, the Operations and Failing operations tables, Inbound callers and the
operation page's Callers, the traces, hosts and namespaces listings, the
Workloads table, Containers that restarted, Services running here, the
Processes and Instances tables, the Sessions table), peeks it (Outbound calls,
the Databases inventory), or opens the row's own drawer (Error clusters, How
it fails, Example requests, the Spans table, the log streams). When a row
carries **two or more** entity identities, each gets its own `@block/link`
column and the row takes no click at all: the Pods tables on the
infrastructure section and the namespace, workload and host pages (pod,
namespace or workload, node), and the service page's Instances and Hosts
tables (instance or host, pod). A link whose frame param resolves empty
renders as plain text, so a missing identity degrades to a label rather than
a dead link.

`Calling operation` is deliberately **not** a link. It names the caller's
client span, and a client span name is almost never one of the caller's own
handled operations (measured live: 4 of the 25 busiest caller spans), so
linking it would land on an empty operation page. The waterfall column shows
that call instead.

### The operation page's probe gating

`operation_facts` is the page's first-paint query and carries every probe it
needs — `HasCallers` (any request that is not a trace root) and
`HasFailures` (any `IsError`) — so no panel that would render empty for most
operations occupies default space, and no extra request pays for the
decision. Callers is replaced by a sentence when every request started its
own trace; the failure digest is absent entirely when there is nothing in it.
On a root-only operation this drops the page from 131 MB to 38 MB read at
24 h, because the caller self-join never runs.

Responses are decoded per span: the HTTP status class when an HTTP status is
present, the gRPC status name when `GrpcStatusCode` is present, and the span's
own `StatusCode` otherwise. The failure digest groups failed requests by the
decoded status and `StatusMessage` with digits masked. Live, checkout's 1.3 k
failures collapse to two rows, as they do in the exception digest.

## Detection rules (`detectors.workflows.json`)

Identity detectors batch initialization using the inherited frame timerange.
Host capacity, HPA bounds, workload scaling, caller joins, and the three
presence-guarded silence detectors (`service_went_silent`, `logging_stopped`,
`operation_went_silent`) use `initialization: { "batch": false }` because their
derived sources require whole-window evaluation. Row-local identities and OS
observations use default batching. Set `initialization.max_source_range` to
override the duration.

Service/operation error rates, dependency failures, and fatal log records use
five-minute evaluation windows with a one-minute ingestion delay. Operation
error rates require three evaluations; dependency failures require two.
The five-minute cadence is under measurement and is not yet cost-validated.

The first 346 persisted evaluations per rule in full replay
`dc196b66-3d5f-49e4-b375-64784485adcd` exceeded the 6000ms p95 cost limit
for a one-minute cadence. These are provisional results from an ongoing replay.
Separate 24-hour replays evaluate the five-minute candidate against its 30000ms
p95 cost limit; their final counts, outcomes, and timings remain pending.

| Workflow               | One-minute provisional p95 (ms) |
| ---------------------- | ------------------------------: |
| `service_error_rate`   |                           10200 |
| `dependency_failures`  |                            9687 |
| `operation_error_rate` |                            9625 |
| `fatal_log_records`    |                            9125 |

SDK currency compares numeric release components and prerelease identifiers,
orders a prerelease below its release, and ignores build metadata.
The seven-day grace is keyed by service and language; version changes do not
reset it. Freshness is relative to the occurrence window's end, including in replay.

The `traffic_drop` rule and the on-demand `version_canary` rule evaluate comparison
windows and deployment age relative to the requested occurrence window's end.
Historical manual runs do not use the database's current clock for these guards.
The host rule `close_wait_growth` uses the same occurrence-relative clock for
its recent count and historical baseline. These rules and `filesystem_filling_up`
read their history through a trailing `timerange.transform.window`. That window
ends at the occurrence end: `_time_end` is the occurrence end, and no later row
is read.

The September 7 historical replay of `sdk_outdated` persisted one successful daily
run with a 40210ms p95 in `noemata_wt_noemata20` (replay `6ddc5faf-004b-4950-8276-d57d46a84585`).
This is a single-sample measurement over surviving history: its seven-day
lookback extends beyond the retained non-Claude logs. A recent-window manual
cross-check ending September 10 at 01:55:12.852 UTC completed in 56734ms
(run `7ee0b973-4ed9-412b-a436-ae6ba89de065`). That probe uses raw logs and a
local journal, so it is not a scheduled-run p95 or a like-for-like latency comparison.

Page-path threshold rules admit at most 50 alert or recommendation instances
per rule. Admission limits preserve every group for recovery evaluation.

Each `detectors.workflows.json` defines its rules. A rule with parameters uses a template in the `workflows.templates.json` beside the detectors file; every other rule holds its `execute` inline. The pack-root `guides.templates.json` holds the `{ use }` guides for `new_error_signature`, `operation_latency_regression`, `hosts/major_faults_high`, and `hosts/host_stopped_reporting`. The `new_error_signature` guide shows the error and its latest occurrences, whether it is new (versions and similar patterns), the failed requests, and the operations and span kinds that fail. The `operation_latency_regression` guide shows the p95 and median with the detected change points and the recorded step, and the slowest requests. Both guides chart a route, instance, or version over time against the other groups only when it differs significantly from the rest: a one-sided Mann–Whitney U test for latency and a pooled two-proportion z-test for error rates, Bonferroni-corrected at 0.01, among the 20 most frequent groups. The breakdowns are templates in the same file: `latency_by_route`, `latency_by_instance`, and `latency_by_version` read `entry_requests` of the operation frame they render in, and `error_pattern_by_version` and `error_pattern_by_instance` take the masked status message as `pattern`. The instance guides render inside the observed frame, which the `+/detections` instance page binds, so they read the host, service, or operation view directly and take firing windows and change records from the `@core/detections.templates.json` templates, which filter by the `workflow_ref` and `instance_key` in context.

The `Default` column records whether each workflow runs after installation and what it records. Rules marked with † need a deployment-specific threshold and remain disabled. A `detectors.workflows.overrides.json` overlay can change `enabled`, `schedule`, template parameters, or inline `execute` logic.

Detection records set `noemata.frame_id` when their group columns identify a frame route. The runtime infers the page from route column names. `pod_outlier_in_workload` groups by both a pod and a workload; its `observed_route` names the pod page. `failed_scheduling` and `probe_failures` set `observed_route` to the pod named by the Kubernetes event. `new_caller` sets it to the callee service.

### Services, logs, and browser (`detectors.workflows.json`)

The three `disappears` rules (`service_went_silent`, `logging_stopped`, and
`operation_went_silent`) use a trailing-day presence query with
`initialization: { "batch": false }`. The query tracks an identity only when
rows appear in at least 259 of the day's 288 five-minute buckets. This keeps
intermittent services and operations from firing. Over 24.2 M entry-span rows,
the query took 3.4 s per run at a five-minute cadence.

Every browser stream filters on `IsBrowser`, and `new_operation`,
`operation_went_silent`, and `operation_latency_regression` exclude
`IsBrowser` spans. A browser SDK may report no `telemetry.sdk.language`, like
many backends, so `IsBrowser` also reads the `browser.*` and
`user_agent.original` resource attributes. In the OTel demo over one day,
`IsBrowser` matched every span of the two browser apps and none of any other
service. Reading those attributes loads the whole
`ResourceAttributes` map: a one-hour `entry_requests` scan read about 280 MiB
against 28 MiB for the `telemetry.sdk.language` column alone, at the same
wall-clock and CPU time.

| Rule                             | Default        | Kind           | Variant    | Behavior                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | -------------- | -------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service_error_rate`             | on · fault     | fault          | threshold  | entry error rate > 5% warning / > 20% critical with ≥ 20 requests for two consecutive runs; resolves under 3%                                                                                                                                                                                                   |
| `fatal_log_records`              | on · fault     | fault          | threshold  | any fatal-severity (≥ 21) log record — live baseline is zero across every service                                                                                                                                                                                                                               |
| `operation_error_rate`           | on · fault     | fault          | threshold  | error rate > 5% per (service, operation) for three runs, capped at 100 instances — one broken endpoint inside a healthy service                                                                                                                                                                                 |
| † `entry_latency`                | off · site     | fault          | threshold  | entry p95 > 1s warning / > 5s critical, sustained three runs                                                                                                                                                                                                                                                    |
| `service_error_budget`           | on · fault     | fault          | burn rate  | 99.5% availability SLO over 7 days every 5 minutes from stored 10s/1m/5m/1h components (7-day source retention); fast-burn alerts at 14.4× critical and 6× warning                                                                                                                                              |
| † `latency_slo_burn`             | off · site     | fault          | burn rate  | 99% of entry requests under 500ms over 7 days                                                                                                                                                                                                                                                                   |
| `dependency_failures`            | on · fault     | fault          | threshold  | outbound error rate > 10% per (service, dependency) for two runs — a failing dependency before it becomes your error rate                                                                                                                                                                                       |
| `db_call_errors`                 | on · fault     | fault          | threshold  | database call error rate > 5% per (service, DB system) with ≥ 20 calls for two runs, capped at 100; resolves under 2%                                                                                                                                                                                           |
| † `db_call_latency`              | off · site     | fault          | threshold  | database call p95 > 500ms per (service, DB system). Live true positive: ClickHouse calls p95 well above it                                                                                                                                                                                                      |
| `service_went_silent`            | on · change    | change         | disappears | a steadily traced service (presence query above) absent for twelve runs; forgotten after 6h                                                                                                                                                                                                                     |
| `logging_stopped`                | on · change    | change         | disappears | a steadily logging service absent from `app_logs` for twelve runs; forgotten after 6h. Noemata's own records are not application logs                                                                                                                                                                           |
| `operation_went_silent`          | on · change    | change         | disappears | a steadily requested non-browser (service, operation) absent for twelve runs; forgotten after 6h, capped at 200 instances                                                                                                                                                                                       |
| `log_error_rate`                 | on · fault     | fault          | threshold  | error share of `app_logs` > 20% with ≥ 50 rows for two runs — covers services that only log                                                                                                                                                                                                                     |
| `new_error_signature`            | on · change    | change         | appears    | a `StatusMessagePattern` (first line, tokens of 16+ characters and digits masked, 160 characters) never seen per service in 7 days; info, capped at 200 per run                                                                                                                                                 |
| `new_log_signature`              | on · change    | change         | appears    | the same masking over error-level `app_logs` bodies, hashed; info, capped at 200 per run                                                                                                                                                                                                                        |
| `log_pattern_watchlist`          | on · fault     | fault          | threshold  | curated failure patterns (OOM, panic, disk full, DNS failure, connection refused/reset, TLS handshake, deadlock, fd exhaustion, port conflict, cert expiry) in warning-or-higher records with a `ServiceName`, so agent transcripts and info rows do not match                                                  |
| `new_service_version`            | on · change    | change         | appears    | records a version's first sighting — the deploy marker the timeline correlates against                                                                                                                                                                                                                          |
| `new_dependency`                 | on · change    | change         | appears    | records a (service, peer) pair's first call — architecture drift as data                                                                                                                                                                                                                                        |
| `traffic_drop`                   | on · fault     | fault          | threshold  | every 15m: the current 15m entry count under 50%/25% of the mean of the same window 1d and 7d ago (the day alone while the week-old window is empty), baseline ≥ 40, two runs                                                                                                                                   |
| `web_vitals_poor`                | on · fault     | fault          | threshold  | LCP p75 > 4s, INP p75 > 500ms, or CLS p75 > 0.25 per (service, page) — Google's published poor bands                                                                                                                                                                                                            |
| `consumer_stall`                 | on · fault     | fault          | threshold  | publishes > 3× one consumer service's receives per (destination, consumer) over 5m, for consumers seen in the trailing day, ≥ 20 publishes, three runs — a second consumer group no longer masks a stalled one                                                                                                  |
| `instance_outlier`               | on · fault     | fault          | threshold  | an instance's error rate > 5× its service cohort's median, computed in one window function; records carry `service.name` and `service.instance.id` from `InstanceId`                                                                                                                                            |
| `instance_churn`                 | on · fault     | fault          | threshold  | hourly: distinct instances in the last hour > 3× the service's median hourly count over the trailing day, with ≥ 3 instances, two runs — a crash loop or redeploy storm                                                                                                                                         |
| `version_canary`                 | on-demand      | fault          | threshold  | after a version change, compares the new version's latency and errors against the prior 24h; fires only on a significant and material regression with ≥ 200 samples on both sides; live scheduled evaluation timed out                                                                                          |
| `alert_storm`                    | on · fault     | fault          | threshold  | ≥ 10 distinct alert instances fired in 5m — one incident, not ten pages; its own fires are excluded by the `rule_name` template parameter (default `alert_storm`)                                                                                                                                               |
| `alert_flapping`                 | on · recommend | recommendation | threshold  | an instance firing/resolving > 10 times in the trailing 24h, evaluated hourly — rule hygiene as a rule                                                                                                                                                                                                          |
| `correlated_alerts`              | on · fault     | fault          | threshold  | two or more other distinct threshold or burn-rate rules fired at warning or critical on one service (`ServiceName` on `alerts`) inside 10m; change annotations and the rule's own fires do not count                                                                                                            |
| `service_throughput_spike`       | on · change    | change         | changes    | one info record per confirmed request-count spike of ≥ 3 standard deviations per service; empty buckets read as zero                                                                                                                                                                                            |
| `exception_event_spike`          | on · change    | change         | changes    | spans carrying an `exception` event per service spike ≥ 3 standard deviations to ≥ 10 in a five-minute bucket                                                                                                                                                                                                   |
| `weekly_service_report`          | on · report    | report         | pipeline   | Monday 07:00 UTC: one `noemata.report` record per service (`report.kind` `weekly_service`) (requests, errors, availability, p95) over the week                                                                                                                                                                  |
| `service_error_rate_change`      | on · change    | change         | changes    | entry error rate stepped up ≥ 2 points at magnitude ≥ 1 per service; one critical alert per confirmed step                                                                                                                                                                                                      |
| `version_error_rate_step`        | on · change    | change         | changes    | entry error rate per (service, version) stepped up ≥ 2 points — the cheap scheduled sibling of `version_canary`                                                                                                                                                                                                 |
| `service_version_latency_step`   | on · change    | change         | changes    | p95 per (service, version) stepped up ≥ 1.5× at magnitude ≥ 2 (critical: 2× at magnitude ≥ 3)                                                                                                                                                                                                                   |
| `operation_latency_regression`   | on · change    | change         | changes    | 15-minute p95 per non-browser (service, operation) stepped up ≥ 1.5× to ≥ 50ms, capped at 100                                                                                                                                                                                                                   |
| `dependency_latency_step`        | on · change    | change         | changes    | 15-minute outbound p95 per (service, peer) stepped up ≥ 1.5× to ≥ 50ms, capped at 100 — a peer slowing you down before your own p95 moves                                                                                                                                                                       |
| `client_error_share_step`        | on · change    | change         | changes    | the 4xx share of entry requests per service stepped up ≥ 2 points — auth or validation breakage                                                                                                                                                                                                                 |
| `new_caller`                     | on-demand      | change         | appears    | a (caller → callee) edge never seen, from a parent–child span join — "who is calling this service" as a record; live scheduled evaluation timed out                                                                                                                                                             |
| † `client_ip_concentration`      | off · site     | fault          | threshold  | one client IP over 30% of entry requests with ≥ 100 in 5m; an inner query groups entry spans by address before computing share. Addresses coalesce `client.address` → `net.sock.peer.addr` → `net.peer.ip`; behind a cluster ingress these are internal hops, so scope it to internet-facing services on enable |
| `new_service`                    | on · change    | change         | appears    | a service name never seen (30-day memory) — the fleet-membership marker; `service_went_silent` is its disappearance twin                                                                                                                                                                                        |
| `new_operation`                  | on · change    | change         | appears    | a non-browser (service, operation) never seen in 14d, capped at 200; the operation name has its query string stripped and identifier segments masked to `{id}`                                                                                                                                                  |
| `log_volume_change`              | on · change    | change         | changes    | a service's log volume stepped ≥ 2 standard deviations — warning down (a lost pipeline), info up                                                                                                                                                                                                                |
| `db_latency_change`              | on · change    | change         | changes    | database-call p95 per (service, DB system) stepped up ≥ 1.5× (critical: 2× to ≥ 50ms) — the relative twin of `db_call_latency`'s fixed bar                                                                                                                                                                      |
| `span_error_watchlist`           | on · fault     | fault          | threshold  | known-bad failure text in span status messages or exception types, per service and pattern                                                                                                                                                                                                                      |
| `browser_error_rate`             | on · fault     | fault          | threshold  | browser errors exceed 10% of page loads per (service, page), with at least 20 loads and 50 instances                                                                                                                                                                                                            |
| `new_status_class`               | on · change    | change         | appears    | every 15m: a response status class first seen per service in 30d; initialization reads 24h per batch                                                                                                                                                                                                            |
| `new_exception_type`             | on · change    | change         | appears    | an exception-event type appears for a service for the first time in 14d                                                                                                                                                                                                                                         |
| `new_browser_error_type`         | on · change    | change         | appears    | a browser error type appears for a service for the first time in 14d                                                                                                                                                                                                                                            |
| `new_sdk_language`               | on · change    | change         | appears    | an OpenTelemetry SDK language appears for a service for the first time in 14d, read from `app_logs`                                                                                                                                                                                                             |
| `n_plus_one_db_calls`            | on-demand      | extraction     | extract    | traces with at least five matching DB statements from the entry operation's own service whose spans total more than 50ms                                                                                                                                                                                        |
| `sequential_fanout`              | on-demand      | extraction     | extract    | traces with at least three sequential outbound calls over 500ms from one service and more than 2s potential savings                                                                                                                                                                                             |
| `retry_storm`                    | on-demand      | extraction     | extract    | at least five matching outbound calls to one peer inside a trace                                                                                                                                                                                                                                                |
| † `users_affected_by_errors`     | off · site     | fault          | threshold  | at least ten distinct browser user ids on error spans per service in 15m                                                                                                                                                                                                                                        |
| `service_name_missing`           | on · recommend | recommendation | threshold  | more than 1% of spans and logs lack `service.name`; set `OTEL_SERVICE_NAME` or the resource attribute                                                                                                                                                                                                           |
| `service_version_missing`        | on · recommend | recommendation | threshold  | an active service has at least 100 entry spans and missing `service.version` rows in a day                                                                                                                                                                                                                      |
| `deployment_environment_missing` | on · recommend | recommendation | threshold  | a service emits spans without `deployment.environment.name`; one `<fleet>` record instead of one per service when at least half of the services lack it                                                                                                                                                         |
| `span_name_cardinality`          | on · recommend | recommendation | threshold  | more than 500 span names per service with at least half containing identifier-like text                                                                                                                                                                                                                         |
| `attribute_cardinality`          | on-demand      | recommendation | threshold  | a span attribute exceeds 100k values per service per day; the live daily scan exceeded 60s                                                                                                                                                                                                                      |
| `debug_logs_share`               | on · recommend | recommendation | threshold  | debug or trace rows exceed 20% of at least 10k service log rows in an hour                                                                                                                                                                                                                                      |
| `log_top_talker`                 | on · recommend | recommendation | threshold  | one of at least three services emits over half of at least 100k log rows in an hour                                                                                                                                                                                                                             |
| `sdk_outdated`                   | on · recommend | recommendation | threshold  | a service's OpenTelemetry SDK is behind the newest version seen for its language for seven daily runs; the daily scan of seven days of logs takes 26–55s live, under a 3m deadline                                                                                                                              |
| `long_task_share`                | on · recommend | recommendation | threshold  | page-load p75 exceeds five long tasks with at least 20 loads                                                                                                                                                                                                                                                    |
| `large_resource`                 | on · recommend | recommendation | threshold  | browser resource encoded-size p75 exceeds 512 KiB, capped at 50 instances                                                                                                                                                                                                                                       |
| † `third_party_script_share`     | off · site     | recommendation | threshold  | third-party script resources exceed 60% of browser load time p75 per page                                                                                                                                                                                                                                       |

Forty-six service, log, and browser rule guides embed evidence cells between
**Levels** and **Next steps**, rendered on an instance page inside the service
frame. The cells are templates in the pack-root `guides.templates.json`:
`service_red` and `operation_red` chart requests, error rate, and p95 of the
service or of the operation the instance names; `operations_table`,
`newest_operations`, `versions_table`, `instances_table`, and
`dependencies_table` list the service's operations, versions, instances, and
peers; `versions_series`, `versions_latency_series`, and `instances_series`
chart error rate or p95 by version or instance; `peer_series`,
`db_system_series`, and `db_statements` read the peer or database system the
instance names through `detection_group`; `log_severity`, `error_messages`, and
`status_classes` group records and responses;
`exception_patterns` and `exception_type_patterns` group exception events from
the `exceptions` template in `relations.templates.json`, all types or the type
the instance names; `log_pattern_matches` and `span_pattern_matches` apply the
watchlist rules' own pattern classification and keep the records or spans of
the instance's pattern;
`page_vitals` and `browser_errors_table` cover the browser rules; and
`service_alerts` and `fleet_alerts` list the rules that fired on the service or
across the pack. The `new_operation` cell renders in the service frame,
because the rule observes the operation page of the masked name, which matches
no span name. Charts shade the firing windows and mark the change records.
The **Next steps** paragraphs link the service tabs and the hub sections with
`frame:` links. Rules that group by something other than a service (`consumer_stall`,
`new_caller`, `client_ip_concentration`, `service_name_missing`,
`deployment_environment_missing`), the extract rules, the SDK and attribute
rules, the resource rules, `alert_flapping`, and the weekly report keep prose
guides.

### Kubernetes (`k8s/detectors.workflows.json`)

Verified against the live cluster receivers (all metric families flowing; the
status-reason enum confirmed with all nine reasons at zero on a healthy
cluster). `failed_scheduling`, `probe_failures`, and the five `*_warning_events` rules
read only the `k8s_events` stream and are dormant where no `k8seventsreceiver`
runs; `pod_evicted` and `job_failed` read it beside a cluster-receiver metric,
so they work without it. Events are unavailable while the receiving collector
is down. Quiet event data does not show that nothing happened.

**Resource attributes.** Every Kubernetes detection rule except the
`*_warning_events` rules writes its subject's semconv resource attributes:
`k8s.<kind>.uid` with `k8s.cluster.name`, `k8s.namespace.name`, and
`k8s.<kind>.name`. Container rules write `k8s.pod.uid`, the pod's names, and
`k8s.container.name`. Rules group by names and read the UID as
`any(nullIf(K8sPodUid, ''))`, so each rule's source outputs its UID column.
`failed_scheduling`, `probe_failures`, `pod_evicted`, and `job_failed` read the
event's `ObjectUid`. The `*_warning_events` rules alert on events of any object
kind and identify each object with `k8s.object.kind`, `k8s.object.name` and
`k8s.object.uid` beside `k8s.cluster.name` and `k8s.namespace.name`, and with
`subject.type = kubernetes.resource`, `subject.k8s.cluster.name`,
`subject.k8s.namespace.name`, and `subject.name`. Each rule observes one
route family (pods, workloads, nodes, claims, or the cluster for every other
kind), because one `observed_route` cannot name pages of several kinds.

| Subject                                                 | Rules                                                                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| container (`k8s.pod.uid`, `k8s.container.name`)         | `pod_crash_looping`, `container_crash_looping`, `container_stuck_waiting`, `container_oom_killed`, `pod_cpu_limit_saturated`                                                                                                                     |
| pod (`k8s.pod.uid`)                                     | `pod_stuck_pending`, `pod_memory_near_limit`, `pod_evicted`, `pod_outlier_in_workload`, `pod_memory_growth`, `failed_scheduling`, `probe_failures`, and the volume rules (`pvc_low_space`, `pvc_forecast`, `pvc_oversized`, `volume_inodes_low`) |
| node (`k8s.node.uid`)                                   | `node_not_ready`, `node_pressure`, `node_left`, `new_node`, `node_disk_forecast`, `node_underutilized`, `node_requests_near_allocatable`, `node_pods_near_capacity`, `node_memory_available_low`                                                 |
| Deployment (`k8s.deployment.uid`)                       | `replicas_below_desired`, whose `K8sWorkloadName` holds the deployment name, and `single_replica_deployment`                                                                                                                                     |
| StatefulSet (`k8s.statefulset.uid`)                     | `statefulset_mismatch`                                                                                                                                                                                                                           |
| DaemonSet (`k8s.daemonset.uid`)                         | `daemonset_missing_pods`                                                                                                                                                                                                                         |
| Job (`k8s.job.uid`)                                     | `job_failed`                                                                                                                                                                                                                                     |
| HPA (`k8s.hpa.uid`)                                     | `hpa_at_max`, `hpa_bounds_changed`, `hpa_thrashing`                                                                                                                                                                                              |
| Service (`k8s.service.uid`)                             | `service_endpoints_gone`                                                                                                                                                                                                                         |
| ResourceQuota (`k8s.resourcequota.uid`)                 | `quota_near_limit`                                                                                                                                                                                                                               |
| PersistentVolumeClaim (`k8s.persistentvolumeclaim.uid`) | `pvc_not_bound`                                                                                                                                                                                                                                  |
| namespace (`k8s.cluster.name`, `k8s.namespace.name`)    | `new_namespace`, and the rules keyed by `K8sWorkloadName` across workload kinds (`workload_scaled`, `new_workload`, `idle_workload`, `image_changed`, and the request, limit, and image-tag recommendations)                                     |

A workload keyed by `K8sWorkloadName` can be any kind, and a pod volume has no
semconv resource attributes of its own. Those rules keep `subject.type`
(`workload` or `volume`), `subject.k8s.cluster.name`,
`subject.k8s.namespace.name`, and `subject.name`; their resource attributes
name the namespace or pod that contains the subject. The container
recommendations also set `subject.k8s.container.name`.

Projection fixtures verify the three `subject.*` mappings of the workload
rules with different names in one namespace and the same name in different
namespaces. Recent 24-hour manual checks completed in 2047ms for
`replicas_below_desired` (measurement `bfa3cb48-6254-4703-8289-d36faf01df19`)
and 701ms for `hpa_at_max` (`2b70649c-76a9-4069-8948-8c8317e3ddcb`). These are
query-cost cross-checks, not scheduled-run p95 measurements.

Kubernetes workflow sources select receiver metrics by metric name and resource
identity. The collector service name may be empty or named. Object detection
rules group by `K8sClusterName` and write `k8s.cluster.name`, so objects with
the same names in different clusters have separate alert instances. The
node-count guards in `node_underutilized` and `single_replica_deployment` count
nodes within each cluster.

**Volume rules read `k8s.volume.type`.** The attribute is collected (see the
kubeletstats row under Metrics): emptyDir and configMap volumes report the
node's root filesystem, projected service-account token mounts report a tmpfs
sized to half the node's memory with an empty type, and only
`persistentVolumeClaim` names a claim an operator can resize. `pvc_low_space`,
`pvc_forecast`, `pvc_oversized`, and `volume_inodes_low` filter on that type;
without it a full node disk fires once per emptyDir and configMap volume on it
(116 duplicates on the demo) and `pvc_oversized` recommends shrinking 59
kubelet token mounts.

**Counters and sampled reasons.** `k8s.container.restarts` is cumulative, so
`pod_crash_looping` evaluates the counter delta over the trailing hour; a rule
on the raw value fires for every pod that ever restarted and never resolves.
`OOMKilled` is visible as an active status reason for one 30-second sample, so
`container_oom_killed` is an `appears` record rather than a threshold that
clears on the next run. `k8s.service.endpoint.count` carries `ready`, `serving`,
and `terminating` conditions as datapoint attributes; `service_endpoints_gone`
reads the `ready` condition, because a terminating endpoint must not mask an
empty ready set.

`daemonset_missing_pods` and `statefulset_mismatch` require both desired and
ready metrics within the evaluation window. Missing samples exclude the object
from evaluation; observed zero counts remain valid. Metric names identify the
source independently of the collector service name. Both rules use a
five-minute cadence and three-evaluation persistence.

**Rules infer their routes from `group_by`.** Every rule groups by
`K8sClusterName`, so a rule that groups by nothing else observes the cluster
page; node rules group by `K8sNodeName` and observe the node page; workload
rules group by `K8sWorkloadKind` and `K8sWorkloadName` and observe the
workload page. The kind-specific rules (`daemonset_missing_pods`,
`statefulset_mismatch`, `single_replica_deployment`, `job_failed`) output
`K8sWorkloadKind` as a literal and the kind's name as `K8sWorkloadName` for
the same reason. `failed_scheduling` and `probe_failures` read events, whose
object columns are `ObjectNamespace` and `ObjectName`, so they set
`observed_route` to the pod route explicitly. The rightsizing rules that
derive the workload name in SQL (`pod_cpu_request_oversized`,
`pod_memory_request_oversized`, `pod_memory_request_undersized`,
`container_no_memory_limit`, `container_no_requests`, `image_tag_latest`,
`pod_cpu_request_undersized`) group by `K8sWorkloadName` without a kind and
observe the namespace page.

**Guides.** The Markdown guides of the Kubernetes rules embed evidence cells
between their **Levels** and **Next steps** paragraphs, rendered on an instance
page inside the observed frame. The cells reuse the pod page's panels
(`pod_usage`, `pod_restarts`, `pod_network`, `pod_containers` in
`pod.templates.json`), the workload page's panels (`workload_replicas`,
`workload_restarts`, `workload_cpu_by_pod`, `workload_memory_by_pod`,
`workload_pods` in `workload.templates.json`), the namespace tables, and the
host page's node facts and pods table. `k8s/guides.templates.json` adds the
evidence those pages lack: `object_events` (the events of the pod, Job,
DaemonSet, StatefulSet, or claim the instance names, through `detection_group`),
`node_events`, `hpa_replicas`, `service_endpoints`, `pod_volume`,
`namespace_quotas`, `node_memory`, and `node_filesystem`, with the firing
windows shaded. The **Next steps** paragraphs link the pod, workload, namespace,
and host pages with `frame:` links. The weekly rightsizing report keeps prose
only.
Fixtures execute the shipped queries for named and unnamed collectors, healthy
and short replica counts, observed zeros, and either missing metric. Source-matched
recent 24-hour manual checks completed in 790ms for `daemonset_missing_pods`
(`9b962eeb-248a-4458-a8db-020a15092cf1`) and 589ms for `statefulset_mismatch`
(`314beb25-e4bd-45ba-adb0-ab7d7baab797`). These are query-cost cross-checks;
replacement stateful replay measurements remain pending.

**Recommendations key on the workload, not the pod.** A request, limit, or
image tag is a property of the workload spec, so `pod_cpu_request_oversized`,
`pod_memory_request_oversized`, `pod_memory_request_undersized`,
`pod_cpu_request_undersized`, `container_no_memory_limit`,
`container_no_requests`, and `image_tag_latest` group by cluster, namespace,
workload, and container (the workload is the deployment, StatefulSet,
DaemonSet, or ReplicaSet name, falling back to the pod name for bare pods).
A pod replacement therefore continues the same recommendation instead of
reopening it; on the demo, pod churn alone had produced 69 of 83 open
recommendation instances. The sizing rules join the seven-day p95 of the
kubeletstats container usage (`container.cpu.usage`,
`container.memory.working_set`) to the container's request, taking the latest
value per pod within the final hour and the maximum across the workload's
pods, and carry enter/leave hysteresis so daily p95 jitter around the bar does
not flap the record. Missing request or usage coverage produces no
recommendation. `container_no_memory_limit` and `container_no_requests`
compare observed ready containers with matching limit or request metrics by
the same key, through an explicitly nullable presence marker independent of
ClickHouse's join defaults; CPU or memory request presence is sufficient to
exclude a container from `container_no_requests`. Namespaces whose names
start with `kube-`, the prefix Kubernetes reserves for system namespaces, and
containers without readiness observations are excluded.

| Rule                             | Default        | Kind           | Variant      | Behavior                                                                                                                                                                                                                                                                  |
| -------------------------------- | -------------- | -------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pod_crash_looping`              | on · fault     | fault          | threshold    | restart counter delta ≥ 2 per (cluster, namespace, pod, container) over the trailing hour, evaluated every 5 m                                                                                                                                                            |
| `container_crash_looping`        | on · fault     | fault          | threshold    | `CrashLoopBackOff` / `CreateContainerConfigError` / `ContainerCannotRun` active per container                                                                                                                                                                             |
| `container_stuck_waiting`        | on · fault     | fault          | threshold    | `ImagePullBackOff` / `ErrImagePull` active per container                                                                                                                                                                                                                  |
| `container_oom_killed`           | on · change    | change         | appears      | one warning record per (pod, container) with an active `OOMKilled` reason, remembered 24 h; `change.of: oom_kill`                                                                                                                                                         |
| `pod_stuck_pending`              | on · fault     | fault          | threshold    | pod phase held at Pending (1) across three runs                                                                                                                                                                                                                           |
| `replicas_below_desired`         | on · fault     | fault          | threshold    | desired − available > 0 per deployment, sustained three runs so ordinary rollouts pass                                                                                                                                                                                    |
| `pod_memory_near_limit`          | on · fault     | fault          | threshold    | 5 m mean of `k8s.pod.memory_limit_utilization` > 95% warning (clears < 90%) / > 99% critical (clears < 97%), three runs — the OOM-kill loop before the kill                                                                                                               |
| `hpa_at_max`                     | on · fault     | fault          | threshold    | autoscaler at its ceiling for three runs — saturation, not a scaling event                                                                                                                                                                                                |
| `node_not_ready`                 | on · fault     | fault          | threshold    | `condition_ready` = 0, sustained two runs                                                                                                                                                                                                                                 |
| `node_pressure`                  | on · fault     | fault          | threshold    | memory/disk/PID pressure condition = 1, per (node, condition)                                                                                                                                                                                                             |
| `service_endpoints_gone`         | on · fault     | fault          | threshold    | max `ready`-condition endpoint count over the window = 0, three runs — max, never latest: the raw series flaps zero rows in between                                                                                                                                       |
| `pvc_low_space`                  | on · fault     | fault          | threshold    | PVC-backed volume free share < 10% warning (clears > 15%) / < 5% critical, two runs                                                                                                                                                                                       |
| `quota_near_limit`               | on · fault     | fault          | threshold    | namespace quota used/hard > 90% per (quota, resource)                                                                                                                                                                                                                     |
| `node_disk_forecast`             | on · fault     | fault          | threshold    | with less than 15% free, the 6h regression projects a node filesystem full within 4d warning / 1d critical                                                                                                                                                                |
| `failed_scheduling`              | on · fault     | fault          | threshold    | any `FailedScheduling`/`NotTriggerScaleUp` event per pod in 5m                                                                                                                                                                                                            |
| `probe_failures`                 | on · fault     | fault          | threshold    | at least three `Unhealthy` probe events per pod in 5m                                                                                                                                                                                                                     |
| `*_warning_events` (5)           | on · fault     | fault          | threshold    | a Warning event per object kind, name and reason in the trailing 30m, excluding reasons with a rule of their own; `pod_`, `workload_`, `node_` and `volume_claim_` observe their pages, `kubernetes_` the cluster for every other kind                                    |
| `pod_evicted`                    | on · change    | change         | appears      | one warning record per evicted pod, from `k8s.pod.status_reason = 1` (cluster receiver) or an `Evicted` event, remembered 24 h                                                                                                                                            |
| `workload_scaled`                | on · change    | change         | value_change | the latest desired replica count of a deployment or StatefulSet changes; `change.of: replicas`, 7 d history                                                                                                                                                               |
| `new_node`                       | on · change    | change         | appears      | a node joins the cluster (info alert) — topology as data, `node_not_ready` covers its health                                                                                                                                                                              |
| `new_workload`                   | on · change    | change         | appears      | a (namespace, workload, kind) never seen in 14 d, ReplicaSets excluded — a rollout's ReplicaSet is a deploy (`image_changed`), not a new workload                                                                                                                         |
| `pod_outlier_in_workload`        | on · fault     | fault          | threshold    | one Deployment or StatefulSet pod's working set > 2× the median of ≥ 3 siblings (clears < 1.5×), three runs; DaemonSet pods differ by node load and are excluded                                                                                                          |
| `pod_memory_growth`              | on · fault     | fault          | threshold    | a pod's `k8s.pod.memory.working_set` grows in both halves of the last 72h by > 0.1%/h of its current level (critical > 0.5%/h) for two hourly runs at ≥ 128 MiB; resolves below 0.05%/h; limited to 50 alerts                                                             |
| `pvc_forecast`                   | on · fault     | fault          | threshold    | with less than 15% available, a 6h regression projects a PVC-backed volume full within 4d                                                                                                                                                                                 |
| `node_left`                      | on · change    | change         | disappears   | a node is absent for three runs and forgotten after 7d                                                                                                                                                                                                                    |
| `new_namespace`                  | on · change    | change         | appears      | a namespace appears for the first time in 30d                                                                                                                                                                                                                             |
| `image_changed`                  | on · change    | change         | appears      | a (namespace, workload, container, image:tag) never seen in 14 d outside namespaces prefixed `kube-`; rows whose tag is a 64-hex digest are ignored, since managed components alternate between tag and digest                                                            |
| `hpa_bounds_changed`             | on · change    | change         | value_change | an HPA min/max pair changes; both bounds must be present                                                                                                                                                                                                                  |
| `job_failed`                     | on · fault     | fault          | threshold    | failed pods or a `BackoffLimitExceeded` event is present for a Job                                                                                                                                                                                                        |
| `daemonset_missing_pods`         | on · fault     | fault          | threshold    | desired scheduled nodes exceed ready nodes for three runs                                                                                                                                                                                                                 |
| `statefulset_mismatch`           | on · fault     | fault          | threshold    | desired pods exceed ready pods for three runs                                                                                                                                                                                                                             |
| `pod_cpu_request_oversized`      | on · recommend | recommendation | threshold    | per workload container with a request of at least 250m: 7 d p95 `container.cpu.usage` below 30% of the request (clears above 40%); impact is the request minus 1.2 × p90 usage, in cores per replica                                                                      |
| `pod_memory_request_oversized`   | on · recommend | recommendation | threshold    | per workload container with a request of at least 256 MiB: 7 d p95 working set below 40% of the request (clears above 50%); impact is the request minus 1.1 × p95, in bytes per replica                                                                                   |
| `pod_memory_request_undersized`  | on · recommend | recommendation | threshold    | per workload container: 7 d p95 working set exceeds the memory request by more than 20% (clears below 10%)                                                                                                                                                                |
| `container_no_memory_limit`      | on · recommend | recommendation | threshold    | a non-system workload container has no memory-limit metric                                                                                                                                                                                                                |
| `container_no_requests`          | on · recommend | recommendation | threshold    | a non-system workload container has neither a CPU nor a memory request                                                                                                                                                                                                    |
| `image_tag_latest`               | on · recommend | recommendation | threshold    | a non-system workload container image has no tag or uses `latest`, keyed per (workload, container, image, tag)                                                                                                                                                            |
| `idle_workload`                  | on-demand      | recommendation | threshold    | a workload has p95 CPU below 5m and no entry spans over 7d from its pods (by namespace and pod name) or from a service named like the workload; callee-only datastores such as `valkey-cart` are still reported; a one-day window took about 12s on the shared deployment |
| `node_underutilized`             | on · recommend | recommendation | threshold    | ≥ 3 nodes in the node's cluster; finite 7d p95 CPU < 20% and memory < 30%; impact is allocatable cores                                                                                                                                                                    |
| `pvc_oversized`                  | on · recommend | recommendation | threshold    | a PVC-backed volume's p95 used share over the day, from the 5th percentile of its available space, is under 10%; impact is the 5th-percentile available bytes                                                                                                             |
| `hpa_thrashing`                  | on · recommend | recommendation | threshold    | an HPA changes current replicas more than six times in 1h; the first observation establishes the baseline                                                                                                                                                                 |
| † `single_replica_deployment`    | off · site     | recommendation | threshold    | a non-system deployment remains at one desired replica for 24h in a cluster with at least three nodes                                                                                                                                                                     |
| `node_requests_near_allocatable` | on · fault     | fault          | threshold    | the latest container CPU or memory requests on a node sum to > 90% of `k8s.node.allocatable_{cpu,memory}` (clears < 85%), two runs, per (node, resource)                                                                                                                  |
| `pod_cpu_request_undersized`     | on · recommend | recommendation | threshold    | per non-system workload: 7 d p95 of `k8s.pod.cpu_request_utilization` > 2 (clears < 1.5)                                                                                                                                                                                  |
| `pvc_not_bound`                  | on · fault     | fault          | threshold    | a claim's `k8s.persistentvolumeclaim.status.phase` is `Pending` (warning) or `Lost` (critical), two runs                                                                                                                                                                  |
| `volume_inodes_low`              | on · fault     | fault          | threshold    | PVC-backed volume free inode share < 10% warning (clears > 15%) / < 5% critical, two runs                                                                                                                                                                                 |
| `node_pods_near_capacity`        | on · fault     | fault          | threshold    | running pods on a node > 90% of `k8s.node.allocatable_pods` (clears < 85%), two runs                                                                                                                                                                                      |
| `pod_cpu_limit_saturated`        | on · fault     | fault          | threshold    | 5 m mean of `k8s.container.cpu_limit_utilization` > 90% (clears < 80%), three runs — the throttling proxy while the receiver emits no throttled-time counter                                                                                                              |
| `node_memory_available_low`      | on · fault     | fault          | threshold    | `k8s.node.memory.available` < 10% of allocatable memory warning (clears > 15%) / < 5% critical, two runs — fires before the kubelet's own pressure condition                                                                                                              |
| `new_network_peer`               | on · change    | change         | appears      | a (client workload, server workload or node) pair in OBI `network_flows` never seen in 14 d; Service-addressed and `unknown`-direction flows excluded; the server in `network.peer.*`                                                                                     |
| `tcp_connection_failures`        | on · fault     | fault          | threshold    | failed / (failed + opened) client-role TCP attempts per (client workload, server) over 5 m > 10% (clears < 5%), two runs, ≥ 20 attempts; the top `reason` in `network.tcp.failure.reason`                                                                                 |
| `obi_node_silent`                | on · fault     | fault          | disappears   | an `obi.ip` with flow rows in ≥ 22 of the last 24 five-minute buckets that reports none for three runs (15 m); forgotten after 2 h; observes the cluster page                                                                                                             |

### Hosts (`hosts/detectors.workflows.json`)

`host_stopped_reporting` evaluates every 5m with a 30s ingestion delay.
Three absent runs require about 15m of missing observations before warning.

The September 7 accelerated replay of `host_stopped_reporting` persisted all
1440 minute occurrences with zero failures and an exact p95 of 5812ms, below
the 6000ms cadence gate. Replay `ff7abfb5-0ac9-4d6d-b6b8-c2d4d18cdec8` stores
its records in `noemata_wt_noemata20`.

The corrected `close_wait_growth` replay persisted all 96 quarter-hour
occurrences for September 7 with zero failures and an exact p95 of 5612ms.
Replay `f51a7faf-1c5b-44e8-ac66-35167c2b36dd` uses the same isolated database.

Host rules sit beside the host frames and read `@opentelemetry/views/hosts`
(`hostmetrics`, `hostmetrics_gauges`, `host_processes`). Every rule guards
`HostName != ''`: some node agents report `system.*` under an empty
`host.name`, and a host rule must not adopt them as one ghost host.

| Rule                          | Default        | Kind           | Variant      | Behavior                                                                                                                                                                                                                                 |
| ----------------------------- | -------------- | -------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `filesystem_used`             | on · fault     | fault          | threshold    | used share > 90% per (host, mount, device); resolves under 85%; `FsMode = 'ro'` mounts (installer images) are excluded. APFS volumes sharing a container fire together                                                                   |
| `filesystem_inodes`           | on · fault     | fault          | threshold    | inode share > 90% per (host, mount, device); resolves under 85%; `ro` mounts excluded                                                                                                                                                    |
| `filesystem_filling_up`       | on · fault     | fault          | threshold    | per (host, container): with less than 15% free, both the 6h slope and the 1h slope project full within 24h warning / 2h critical for two runs (the longer projection counts); APFS volumes of one `/dev/diskN` count once; `ro` excluded |
| `host_stopped_reporting`      | on · change    | change         | disappears   | a host absent for three runs emits a warning; forgotten after 7d. The single alert for a host going offline                                                                                                                              |
| `host_reporting_intermittent` | on · fault     | fault          | threshold    | fewer than 3 `system.cpu.logical.count` scrapes in a 5m run for two runs while the host still reports                                                                                                                                    |
| `cpu_busy_sustained`          | on · fault     | fault          | threshold    | CPU busy share > 90% for six runs                                                                                                                                                                                                        |
| `load_per_core`               | on · fault     | fault          | threshold    | 5m load per logical core > 2 warning / > 4 critical for three runs                                                                                                                                                                       |
| `cpu_iowait`                  | on · fault     | fault          | threshold    | `wait` share of `system.cpu.time` deltas > 20% for three runs                                                                                                                                                                            |
| `cpu_steal`                   | on · fault     | fault          | threshold    | `steal` share of `system.cpu.time` deltas > 10% for three runs                                                                                                                                                                           |
| `memory_pressure`             | on · fault     | fault          | threshold    | available memory < 10% for three runs; macOS inactive pages count as available                                                                                                                                                           |
| `major_faults_high`           | on · fault     | fault          | threshold    | major page faults per second over the last 15m > 3× the host's rate over the prior day, at least 100/s, for three runs                                                                                                                   |
| `disk_latency`                | on · fault     | fault          | threshold    | mean operation time per device > 100 ms with ≥ 10 operations/s for three runs                                                                                                                                                            |
| `disk_busy`                   | on · fault     | fault          | threshold    | `system.disk.io_time` delta over wall time per device > 90% for three runs                                                                                                                                                               |
| `disk_queue_depth`            | on · fault     | fault          | threshold    | `system.disk.pending_operations` per device > 64 for three runs                                                                                                                                                                          |
| `close_wait_growth`           | on · fault     | fault          | threshold    | CLOSE_WAIT count ≥ 100 and > 3× its own 24h average                                                                                                                                                                                      |
| `network_errors`              | on · fault     | fault          | threshold    | non-loopback interface error rate > 0 for six runs                                                                                                                                                                                       |
| `network_drops`               | on · fault     | fault          | threshold    | dropped share of packets per physical device > 0.1% with ≥ 1 drop/s for three runs; `lo`, `utun*`, `awdl*`, `bridge*` excluded                                                                                                           |
| `zombie_processes`            | on · fault     | fault          | threshold    | `system.processes.count{status=zombies}` > 50 for two 15m runs                                                                                                                                                                           |
| † `host_cpu_outlier`          | off · site     | fault          | threshold    | one host's busy share > 2× the fleet median, requiring ≥ 4 hosts. Off: on a fleet mixing workstations and nodes the median is not a baseline                                                                                             |
| `host_rebooted`               | on · change    | change         | appears      | a boot instant, rounded to 5m, appears for the first time                                                                                                                                                                                |
| `new_host`                    | on · change    | change         | appears      | a host appears for the first time in 30d                                                                                                                                                                                                 |
| `host_resized`                | on · change    | change         | value_change | a host's (logical cores, total memory rounded to 1 GiB) tuple changes; the total excludes Linux slab states, whose sum jitters by up to 1% between scrapes                                                                               |
| `os_version_changed`          | on · change    | change         | value_change | a host's OS version changes, including a return to an earlier version. Needs `os.version` from the collector's `system` resource detector, which is off by default; the rule is silent while the attribute is empty                      |
| `mount_appeared`              | on · change    | change         | appears      | a writable (host, mount) tuple appears for the first time in 30d; `ro` mounts excluded                                                                                                                                                   |
| `mount_disappeared`           | on · change    | change         | disappears   | a writable (host, mount) tuple absent for three runs records an info change; forgotten after 7d; `ro` mounts excluded. Carries no warning: a host going offline raises `host_stopped_reporting` once, not once per mount                 |
| `process_memory_growth`       | on · fault     | fault          | threshold    | summed process RSS by host and executable name grows in both halves of the last 72h by ≥ 0.1%/h (critical ≥ 0.5%/h) for two hourly runs at ≥ 128 MiB with an unchanged process count; resolves below 0.05%/h; limited to 50 alerts       |
| † `watched_process_gone`      | off · site     | change         | disappears   | a (host, executable) from the `process_names` parameter absent for two runs; the default list is empty                                                                                                                                   |
| † `runaway_process`           | off · site     | fault          | threshold    | a process by executable name uses > 4 cores for 15m; empty executable names excluded                                                                                                                                                     |
| † `fd_usage_high`             | off · site     | fault          | threshold    | a process by executable name uses > 8192 file descriptors                                                                                                                                                                                |
| `swap_in_use`                 | on · recommend | recommendation | threshold    | swap exceeds 50% of capacity or 1 GiB, whichever is lower, for 30m; recommends adding memory or reducing the working set                                                                                                                 |
| `host_underutilized`          | on · recommend | recommendation | threshold    | finite 7d p95 CPU < 20% and memory < 30% on a host with a `CloudProvider`; recommends downsizing daily                                                                                                                                   |
| `host_scraper_coverage`       | on · recommend | recommendation | threshold    | a host reports fewer `system.*` metric families than the most any host in the fleet reports, hourly; recommends enabling the missing scrapers                                                                                            |
| `uptime_over_180d`            | on · recommend | recommendation | threshold    | uptime exceeds 180d; recommends a reboot for pending kernel and OS updates daily                                                                                                                                                         |

Thirty host rule guides embed evidence cells between **Levels** and **Next
steps**. On an instance page, cells render in the host or process frame. They
reuse the host page's CPU by state, Memory by state, Load average, Paging
operations, Filesystems, Operation latency, Pending operations, Throughput,
Dropped packets, Interfaces, TCP connections by state, By status, and top
processes by CPU and memory panels. Other cells chart uptime, used bytes per
mount, scrapes per bucket, reported metric families, and process CPU,
descriptors, memory, and instance count. Charts show firing windows where
relevant. On workflow pages, cells render only for
`cpu_busy_sustained` and `host_cpu_outlier`, which chart CPU busy share across
the fleet. The **Next steps** paragraphs link to host tabs and process pages
with `frame:` links. `os_version_changed` and `uptime_over_180d` have no
evidence cells.

Rules without a measure for their reading (`disk_busy`, `cpu_iowait`,
`cpu_steal`, and `major_faults_high`) calculate counter deltas as
`max(Value) - min(Value)` per series over the run window, grouped by
`MetricName`. A counter reset can produce a negative or inflated delta for one
run; `require` and `for` absorb that result. No host rule sets
`observed_route`; rules grouped by `HostName` infer the
`@opentelemetry/hosts/{HostName}` route, so their records open the host page.
Network and CLOSE_WAIT rules require the `hostmetrics` `network` scraper,
zombie rules require the `processes` scraper, and process rules require the
`process` scraper. `host_scraper_coverage` records the missing
metric families.

## Known limits (read before trusting a number)

- **Browser trace roots are not requests.** A web SDK's interaction spans
  (`click`/`mousedown`/`mouseup`/`change`/`submit`) and its fetch spans are
  trace roots, so `IsEntrySpan` counts them: the OTel demo's `frontend-web`
  yields **43.8 k "requests" per 3 h**, of which almost none are requests. Fleet RED (the
  overview's Services table, the reliability section's stats and failure
  tables) therefore filters `NOT IsBrowser`, and browser
  apps get their own honest measures — page loads, sessions, CWV p75, JS
  errors — on the RUM section and in the browser tab set. Never mix the two in one column set. The
  service page's Traces tab is the deliberate exception — its heatmap and
  requests table cover every handled span of that service, browser included,
  and the panel says so.
- **`app_logs` carries no `k8s.container.name`** — 0 of 76.5 k rows over 2 h.
  Pod and container identity are set on every `container_logs` row instead.
  The pod page's `pod_logs` table reads `app_logs`, so it lists that pod's
  OTLP application logs rather than its container stdout, and its
  `K8sContainerName` column is always empty.
- **Each `webvitals` span carries a subset of the vitals** (of 876 spans in
  3 h: lcp 240, inp 198, cls 198). Aggregate per vital with `OrNull`
  quantiles; a row requiring all vitals at once returns nothing.
- **Entry-span RED needs sane span kinds.** SDKs that mark everything
  `Internal` still count via the trace-root fallback, but per-operation
  server stats will undercount.
- **`service.instance.id` is often absent** (the demo never sets it);
  `InstanceId` falls back to pod, then host.
- **Deploy rules mark the first `service.version` seen _in the window_**,
  which for a service whose version didn't change is the window's left edge,
  not a deploy: measured **14 of 16 versioned services** first-seen inside
  the first minute of a 3 h window. Read the rule as "this version was
  already running", not "it shipped here".
- **A host page is only as complete as the collector on that machine.** The
  process scraper runs where the collector runs, so a Kubernetes node agent
  without the `process` and `network` scrapers gives CPU / memory / disk /
  filesystem and nothing under Processes or Network. On macOS, `process.disk.io` is never emitted, `system.processes.created` is
  Linux/OpenBSD-only, and `system.disk.*` reads zero on the prebuilt non-cgo
  `otelcol-contrib` binaries (Homebrew's build is cgo-enabled and reports real
  numbers). Without elevation the process scraper sees only the invoking user's
  processes, which is what the Processes section's "Seen in window" stat against
  the system-wide count makes visible.
- **Every APFS volume of one container reports the container's figures.** Five
  mounts (`/`, `/System/Volumes/{Data,Preboot,Update,VM}`) each read an identical
  used and total, because that is what `statfs` returns per volume. The
  filesystem table reports the source faithfully.
- **Summed virtual memory is a nonsense number.** `ProcVirtualBytes` adds each
  instance's address space, which on macOS runs to hundreds of terabytes for a
  few hundred Chrome renderers. The column is on the memory table because the
  per-PID value on an instance page is meaningful; the sum across instances of
  one executable tells a reader nothing.
- **Process memory, threads, and open files are peak concurrent totals.**
  `ProcRssBytes`, `ProcThreads`, and `ProcOpenFds` add the samples of every
  process in the group within each second and take the largest total in
  the window or bucket. Instances that ran at different times don't add up.
  The measures group samples by whole second with `toDateTime(TimeUnix, 'UTC')`,
  including when a table stores `TimeUnix` as `DateTime64(9)`. A scrape that
  crosses a second boundary splits its process samples across two totals. Each
  total then includes only some of the processes. Over 24 hours on the demo,
  collector 0.160.0 on the GKE nodes split 0.23% of scrapes for executables
  with multiple processes. A split scrape read 71% of its full total on
  average. Collector 0.158.0 on macOS split no scrapes. A 1-minute bucket
  containing a split scrape shows a dip. The window peak was unaffected on
  every GKE node.
- **There is no per-process network data.** The receiver stops at per-interface
  counters and system-wide TCP state counts, so "which process is using the
  network" has no answer in this pack.
- **The k8s and host pages need the collector receivers**
  (`kubelet_stats`, `k8s_cluster`, `host_metrics`). App telemetry alone
  yields k8s _identity_ on spans but no resource metrics. On the demo, every
  span with `k8s.pod.name` also carries `k8s.deployment.name` (6.97 M of 36 M
  spans per day), but StatefulSet and DaemonSet pods have no deployment name,
  so span-side workload joins go through the pod.
- **`k8s.cluster.name` comes from the collector's resource detection.** On
  the GKE demo, the `gcp` resource detector sets it on every `k8s.*` metric
  row, but only about 3 M of 36 M spans per day carry it. Without a detector
  or processor that sets it, the `Cluster` filter has nothing to select, and
  the Kubernetes rules group every cluster under an empty name.
- **`DbStatement` requires the SDK to record statements**; the slowest-
  statements table filters to rows that carry one. The Database tab is shown
  only when a probe query finds database spans, and it reads any
  `db.system.name`.
- **Trace-id lookups look ±48 h around the page window** — the waterfall, its
  peek, and the trace's log lines all use the same expansion (bloom-indexed
  and cheap on spans; the logs read is bounded by that window, since
  `otel_logs` prunes by time and a bare trace-id predicate would scan the
  whole retention). Older traces are gone with the TTL anyway.
- **Long-running streams dominate "Slowest"** (e.g. flagd's `EventStream`
  gRPC calls, minutes long) — that is honest data, not a bug; switch the
  table to Recent/Errors for request-shaped work.
- **`message` span events (9 k/h) are gRPC message markers, not errors** —
  `exception` is the exception signal (534/h here).
- **Feature flags have no surface.** `feature_flag` span events are still in
  the data and still queryable, but nothing in this pack renders them: the
  entity was demo-specific (flagd), and a pack that ships with every install
  should not carry it.
- **The universe is shared.** Anything writing to these tables appears in the
  fleet surfaces, Noemata's own services included — `clickhouse` alone is
  775 k spans/3 h, more than the whole demo. Filter by service, namespace or
  environment when you mean "the app".
- **Histogram-derived quantiles** (bucket interpolation) aren't available;
  latency percentiles come from spans instead.
- **Messaging has no fleet surface.** Topic throughput, producer→consumer
  lag, broker request time and consumer-client panels were dropped when the
  hub went entity-first; the data is still reachable, but only per entity —
  a producer's or consumer's **Dependencies** tab carries its topic legs, and
  the broker's own service page carries the JMX families. A fleet-wide
  "which topic is backing up" question has no single surface today.
- **`?section=` no longer selects a section.** Each section is a route
  (`@opentelemetry/volume`), so an old `?section=…` deep link opens the hub on
  Overview and the parameter is ignored. The services inventory
  `?section=services` used to name is the `services` route.
- **The trace listing counts browser roots as traces.** A web SDK's
  interaction, fetch and `onerror` spans are trace roots, so they are rows on
  `@opentelemetry/traces` alongside server-handled work — honest for a trace
  index, misleading if read as request volume. Filter by service or language,
  and read RED off the service surfaces instead.
- **Every service's metric footprint costs a full `otel_metrics_sum` scan.**
  `TimeUnix` is fourth in the sort key of the measured table
  ([Older tables](#the-tables)), so a window predicate prunes nothing:
  listing which services emit metrics reads ~21 M rows / 189 MB at
  24 h. `maxOrNull(TimeUnix)` rides that scan free (the column is already
  read), but `uniqExact(MetricName)` costs **+483 MB** — which is why the
  service inventory reports Last seen and not a metric-family count.

## Reports

`reports.workflows.json` defines these workflows with an inline `execute`.
Override enabled state or cadence in `reports.workflows.overrides.json`.

| Workflow                        | Default cadence | Output                                                                                                                                                                                                                                                             |
| ------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alert_brief`                   | 15m             | One investigation prompt per warning or critical alert fired in the window, one per rule and alert instance, linked by `brief.for`; names the host, service, namespace, session, or user, and includes the reading, condition, and observed outbound dependencies. |
| `daily_changes_digest`          | Daily 07:00     | Counts by pack, rule and kind, the 20 most changed subjects per group, and version changes where a group has any; backfills at most seven occurrences.                                                                                                             |
| `open_alerts_digest`            | Daily 07:00     | Latest warning or critical instances of `threshold`, `burn_rate` and `disappears` rules per pack, named by subject and ordered by fire time; info-level change records are left out.                                                                               |
| `recommendations_digest`        | Monday 07:00    | Latest open recommendations per pack, one line per recommendation body with its instance count.                                                                                                                                                                    |
| `escalation_reminder`           | Disabled; 15m   | One reminder on each whole UTC hour for an instance continuously critical for over one hour.                                                                                                                                                                       |
| `k8s/weekly_rightsizing_report` | Monday 07:00    | Current requests, summed container p95 CPU/memory usage over seven days, and the positive difference, grouped by cluster, namespace, and resource; CPU records add the daily on-demand cost of the difference.                                                     |

Briefs emit `noemata.brief`; other reports emit `noemata.report`.
`@opentelemetry/views/extractions` includes both and exposes `ReportKind`
(`report.kind`) and `BriefFor` (`brief.for`). Reports do not send notifications.
Briefs write one record per rule and alert instance. A brief names its subject
by the alert's host, service, namespace, session, or user, in that order, or by
the instance key. Outbound dependencies are attached when the alert's resource
has `service.name`.
Open-state digests and reminders reconstruct state from transitions retained
within 30 days. Instances without a retained transition are absent. Rightsizing
matches usage and requests by cluster, namespace, workload, and container.
Requests must have been observed in the last hour. Kubernetes metric names
select the source regardless of collector service name. Missing cluster names
are labeled unreported, and bare pods use their pod name as the workload name.
Summed container p95 values are not a simultaneous namespace peak.
Rightsizing prices reclaimable CPU using the `cloud_pricing.arrow` compute
price for the cloud provider, region, and price family of the cluster's most
common node type among nodes that reported `k8s.node.allocatable_cpu` in the
window's last hour.
`report.reclaimable_usd_per_day` is the reclaimable cores multiplied by
`price_usd` and 24; `report.price_usd_per_vcpu_hour` carries the per-vCPU-hour
price. Memory records and clusters whose node type has no price omit both
attributes. For example, at 0.0369 USD per vCPU-hour, 1.14 reclaimable cores
cost 1.01 USD per day.
The Sep 7 rightsizing replay completed one unique persisted run with zero
failures and a 12.204 s single-sample p95. Its seven-day window extends beyond
the live gauge retention. A recent seven-day probe completed in 18.725 s and
persisted nine report records. Fixtures cover cross-cluster names, replaced
pod UIDs, named collectors, multiple containers, stale requests, and missing
request or usage coverage.
Recommendation digests count open instances per recommendation body
(`noemata.recommendation.body`); instances whose bodies have the same text
share a line. The digests carry no impact values.

## Cloud pricing reference

The table lists on-demand compute prices per vCPU-hour, SSD storage prices per
GB-month, and inter-zone traffic prices per GiB for GCP, AWS, and Azure. Update
it with `apps/dev-cli/scripts/update_cloud_pricing.ts` (requires `gcloud`
authentication for GCP); its `--arrow-only` flag rebuilds the Arrow table from
the committed JSON without fetching prices. A fetch adds to the price history:
a changed price closes the current row on the fetch date and opens a new row
from that date. Rows for prices the fetch no longer returns stay in the table.
Backdate a change by editing `valid_from` and `valid_until` in
`cloud_pricing.json`, then rebuild with `--arrow-only`.

The pack ships `cloud_pricing.arrow` (Arrow IPC, file format).
`cloud_pricing.json` sits at the integration root (outside `frames/`, not
shipped) with the same rows plus a `label` per provider, for review. The Arrow
table has these columns:

| Column        | Arrow type | Values                                                                     |
| ------------- | ---------- | -------------------------------------------------------------------------- |
| `provider`    | `utf8`     | `gcp`, `aws`, `azure`                                                      |
| `region`      | `utf8`     | Provider-specific region code                                              |
| `category`    | `utf8`     | `compute`, `storage`, or `network`                                         |
| `family`      | `utf8`     | Compute, storage, or network family (see below)                            |
| `unit`        | `utf8`     | `vCPU-hour` (compute), `GB-month` (storage), or `GiB` (network)            |
| `price_usd`   | `float64`  | Price in USD                                                               |
| `valid_from`  | `dateDay`  | First day the price applies (inclusive); null for the first price of a key |
| `valid_until` | `dateDay`  | First day the price no longer applies (exclusive); null for current prices |

Rows are sorted by `(provider, category, region, family, valid_from)`.

**Families per provider.** A compute family has one memory-to-vCPU ratio, so
its price covers both:

| Provider | Compute                                                                                                  | Storage       | Network      |
| -------- | -------------------------------------------------------------------------------------------------------- | ------------- | ------------ |
| GCP      | `e2`, `n2`, `n4`, and `c3`, each with `-standard`, `-highmem`, and `-highcpu` (for example `e2-highmem`) | `pd-ssd`      | `inter_zone` |
| AWS      | `m7i`, `m6i`, `c7i`, `c6i`, `r7i`, `r6i`                                                                 | `gp3`         | `inter_zone` |
| Azure    | `Dsv5`, `Dsv4`, `Esv5`, `Esv4`, `Fsv2`                                                                   | `premium_ssd` | `inter_zone` |

AWS and Azure compute prices divide the price of a 4-vCPU instance (`xlarge`,
`D4s`, `E4s`, `F4s`) by four. GCP prices add the `Instance Core` SKU to the
`Instance Ram` SKU per GiB-hour times the class's memory per vCPU: 4 GiB for
`standard`, 8 GiB for `highmem`, and 1 GiB (`e2`, `n2`) or 2 GiB (`n4`, `c3`)
for `highcpu`. Prices are rounded to four decimals. Azure storage uses the
1024 GiB P30 LRS tier divided by 1024.

Each provider has one `network` row for traffic between zones of one region
(GCP `us-central1`, AWS `us-east-1`, Azure `eastus`). The price includes every
direction the provider bills:

| Provider | `price_usd` | Source                                                                                                                                        |
| -------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| GCP      | 0.01        | Cloud Billing Catalog SKU `Network Inter Zone Data Transfer Out` (`InterzoneEgress`). GCP bills egress only.                                  |
| AWS      | 0.02        | `AWSDataTransfer` offer: `DataTransfer-Regional-Bytes` is 0.01 per GB on both the sending and receiving side.                                 |
| Azure    | 0           | Hand-entered on 2026-10-28. Azure stopped charging for inter-zone traffic on 2024-05-21; the Retail Prices API still lists an unbilled meter. |

**Lookup.** Read prices valid on the query window's last day with
`@frames/@opentelemetry/cloud_pricing.templates.json#/expr/prices`, which
filters `cloud_pricing.arrow` on `valid_from` and `valid_until`; the pack's
pages and the `@noemata` cost cards read it as `cost_pricing`. A query that
reads `cloud_pricing.arrow` with `@expr/from_arrow` must add the same date
condition, or a join returns one row per price period. To price hosts, declare
`cost_pricing` and a `cost_price_hosts` key with `CloudProvider`,
`CloudRegion`, and `HostType` columns, then read
`@frames/@opentelemetry/cloud_pricing.templates.json#/expr/compute_prices`.
It returns one row per host key with `PriceFamily`, `PriceUsd`, and
`PriceSource`. `PriceFamily` is the AWS instance family (`c7i.xlarge` is
`c7i`), the Azure series (`Standard_E4s_v5` is `Esv5`), or the GCP series and
class (`e2-highmem-4` is `e2-highmem`) of `host.type`.

`PriceUsd` is the price of that provider, region, and family, or `NULL` when
the table has none. GCP shared-core and custom types (`e2-medium`,
`n2-custom-…`) and families the table does not list have no price. For a host
without a price, `PriceSource` says why: no `cloud.provider`, `host.type`, or
`cloud.region`, or no row for the family in that region. Pages show no cost for
a host without a price and show that reason instead. Arrow columns are
nullable, so an unmatched `price_usd` reads `NULL` in a ClickHouse join.
The join example in `@frames/@noemata/docs/pages/expressions/queries.md`
("Two ways to write a query") joins process CPU to the prices directly.
To price traffic between zones, use the `network` row of the cloud provider
that most nodes report; the Kubernetes Network sections
(`k8s/network.templates.json#/expr/inter_zone_price`) do this and show no cost
when that provider has no row.
