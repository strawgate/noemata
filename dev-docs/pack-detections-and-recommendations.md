# Pack detections and recommendations — the default-on catalog

Rollout policy: **deployment scheduling defaults off** through
`workflows.enabled: false`. The catalog has 250 enabled rules and 17 disabled
opt-ins; enabling the deployment switch runs its enabled scheduled rules. Use
[Workflow rollout follow-ups](workflow-rollout-followups.md) for the current
recommendations, exclusions, and runtime work required before enabling defaults.

Status: **implementation in progress; full-catalog validation pending.** This document evaluates the
detection workflows the integration packs ship today, sets the posture for
what runs without configuration, and lists every addition and change. This
document updates the unmerged use-case catalog from PR #891, retaining its 93
conditions and four-bar default-on test where they still hold. It revises the
catalog where the detection surface in `dev-docs/detections.md` (PRs 1–12)
changed the cost of a rule.

Scope: detection and recommendation records only. Delivery (`connect`,
`dev-docs/connectors-and-secrets.md`) stays out of scope; §8 covers the
workflows whose output is shaped for a notification or an agent prompt, so
the records are ready when a connector reads them.

## 1. Baseline before implementation

Nine packs ship 121 workflow templates, 99 of them configured in a
`detectors.workflows.json`, and every configured one carries `enabled: false`.
The remaining 22 are template-only (`†` in the READMEs): their threshold is a
number the deployment owns, so no configured workflow exists and a user writes
a workflow file naming the template.

| Pack                        | Configured | Template-only | threshold | appears | disappears | changes | burn_rate | extract | steps |
| --------------------------- | ---------- | ------------- | --------- | ------- | ---------- | ------- | --------- | ------- | ----- |
| `@opentelemetry` (services) | 28         | 7             | 19        | 8       | 1          | 5       | 2         | 1       | 1     |
| `@opentelemetry` k8s        | 18         | 3             | 15        | 4       | 0          | 0       | 0         | 0       | 0     |
| `@opentelemetry` hosts      | 9          | 2             | 8         | 2       | 1          | 0       | 0         | 0       | 0     |
| `@otel_collector`           | 4          | 1             | 3         | 1       | 0          | 1       | 0         | 0       | 0     |
| `@docker`                   | 5          | 0             | 3         | 1       | 0          | 1       | 0         | 0       | 0     |
| `@clickhouse`               | 10         | 4             | 10        | 3       | 0          | 1       | 0         | 0       | 0     |
| `@claude_code`              | 13         | 4             | 10        | 4       | 0          | 1       | 0         | 0       | 1     |
| `@codex`                    | 6          | 0             | 4         | 2       | 0          | 0       | 0         | 0       | 0     |
| `@noemata`                  | 6          | 1             | 2         | 1       | 3          | 1       | 0         | 0       | 0     |

(Variant counts are over templates, so a row's variants sum to configured
plus template-only.)

What the inventory says:

- **Coverage of faults is good; nothing runs.** The rules cover most of the
  #891 catalog's breach, absence, appearance and composition classes, the
  Kubernetes gap #891 named is closed, `changes` covers the rolling form of
  deviation, and `burn_rate` exists as two `†` templates. A fresh install
  still records nothing, because enabling is an `.overrides` overlay a user writes
  by hand. The eleven rules #891 nominated for default-on all exist and are
  all disabled.
- **There are no recommendations.** Every rule reports a fault or a change.
  Nothing in any pack says "this is working but you should change it" —
  rightsizing, unused configuration, outdated software, missing
  instrumentation. The record conventions have no place for such a record;
  §4 adds one.
- **Nothing reports on software currency.** `AppVersion` (Claude Code, Codex),
  `ServiceVersion`, and the collector's `service.version` are collected;
  `telemetry.sdk.version`, `process.runtime.version`, `os.version`, the
  ClickHouse server revision, and container image tags are in the raw data
  but have no view scalar. No rule reads any of them except as a change
  marker (`new_service_version`).
- **Infrastructure change coverage is partial.** Shipped: workload scaled,
  new workload, node joined, host rebooted, new service version, new
  container, new table, new database user. Missing: image changed, node left,
  host resized, OS upgraded, mount added or removed, schema changed, server
  version changed, HPA bounds changed, plugin or hook added, permission mode
  or sandbox policy relaxed.
- **The `†` convention costs too much to adopt.** A template-only rule needs a
  whole workflow file to enable, while a configured rule needs one overlay
  line. Every `†` template can ship as a configured, disabled workflow with a
  default parameter value instead; the parameter stays overridable.
- **No rule is otel-demo specific.** The grep for demo service names, the
  `flagd` feature-flag service and the demo's namespaces over every pack JSON
  returns nothing. Two rules carry a deployment assumption worth stating in
  their title rather than removing: `client_ip_concentration` reads internal
  hops as one client behind a cluster ingress, and `swap_in_use` fires on any
  macOS host, which idles with swap in use.
- **One shipped threshold is mislabelled.** `web_vitals_poor` fires when a
  vital leaves the good band (LCP 2.5 s, INP 200 ms, CLS 0.1), which is the
  needs-improvement boundary; the poor band starts at 4 s, 500 ms and 0.25
  (§7.1).
- **Every rule reads real data.** The READMEs record a live baseline per
  rule, which is what the default-on decision below leans on.

## 2. What a default-on rule is for

Connectors do not exist, so a default-on rule never pages anyone. Its records
land in the `alerts`, `changes` and `extractions` views, on the entity pages
that read them, and in the context an agent gathers. The bar is therefore lower
than a vendor's recommended-monitor list (which asks "would you wake someone
for this") and higher than "ship everything": a record has to be worth
reading on a page nobody was paged to open, and the evaluation has to be
cheap enough to run on a laptop install beside ClickHouse.

Three kinds of record, and each has its own bar:

- **Fault** (`noemata.alert`, level `warning` or `critical`): firing means
  broken. The threshold is a property of the mechanism (a limit, a capacity, a
  count that is zero on a healthy system) or of an external standard (Core
  Web Vitals, HTTP status classes, SLO burn arithmetic), never of the user's
  traffic.
- **Change** (`noemata.change`, and `noemata.alert` at `info` where a
  detector classifies): annotation-grade, zero threshold, bounded by `remember`
  or `forget`. Its value is on a timeline and in an investigation brief, so
  the bar is "would an investigator want this on the chart".
- **Recommendation** (`noemata.recommendation`, §4): working but suboptimal, holds until the condition
  clears. The bar is "a competent operator would act on this on any install";
  where the advice only holds at fleet scale (downsize a node, consolidate)
  the rule requires the fleet size in its `require` guard so a one-machine
  install produces nothing.

Every default-on rule must also clear the four #891 bars, restated for the
shipped surface:

1. **Bounded cardinality.** A closed identity set (mounts, hosts, workloads,
   configured servers) needs nothing. An open one (operations, sessions,
   users, error signatures, client IPs) needs `alert.limit` on threshold rules
   and a `remember`/`forget` horizon on identity rules. The tracked-set cap
   (`workflows-backlog.md` §2) is still unbuilt; §9 names it as the trigger
   for the one group of rules this proposal enables ahead of it.
2. **Cheap.** One grouped query over the occurrence window at ≤ 5 m cadence;
   a lookback of ≤ 24 h at ≥ 15 m cadence; anything reading 7 d or more runs
   at ≥ 1 h cadence or as a `burn_rate` whose components are stored. The
   `workflow_runs` view carries `DurationMs` per run, so the gate is
   measurable: a default-on rule's p95 run duration must stay under 10% of its
   cadence on the shared deployment, and §9 makes that measurement the first
   step of the flip.
3. **Silent on absent data.** A rule over a stream the install never
   populates evaluates to an empty table and records nothing. This holds for
   every variant (`disappears` seeds from the data it sees, so it never fires
   for identities that were never there). A recommendation rule that would
   otherwise advise on an absent stream (§7.9, "instrument this") is the one
   deliberate exception and is scoped to installs where the neighbouring
   stream is present.
4. **Portable.** No otel-demo names, no deployment-specific service list, no
   number tuned to the shared cluster; the READMEs' live baselines justify a
   bar, they never become it.

The resulting defaults, in one line per tier:

| Default            | Meaning                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **on · fault**     | Scheduled from install; `warning`/`critical` levels.                                                                                                                             |
| **on · change**    | Scheduled from install; records `noemata.change` and, where levelled, `info`.                                                                                                    |
| **on · recommend** | Scheduled from install; opens and resolves as a `noemata.recommendation` record.                                                                                                 |
| **on · report**    | Scheduled from install; a `steps` workflow emitting one summary record per period.                                                                                               |
| **off · site**     | Configured with a default parameter and `enabled: false`: the number is site knowledge (an SLO objective, a spend budget, an absolute latency bar). One overlay line enables it. |
| **on-demand**      | Configured with `schedule: false`: correct but too expensive or too noisy to schedule; run through `noemata workflow run` by an investigation.                                   |

## 3. Cost of the default-on set

Counting the rules this document marks **on** (every tier except off · site
and on-demand): 101 faults, 78 changes, 53 recommendations and 13 reports,
by cadence:

| Cadence | Rules | Evaluations per minute |
| ------- | ----- | ---------------------- |
| 1 m     | 6     | 6.0                    |
| 5 m     | 94    | 18.8                   |
| 10–30 m | 68    | 4.5                    |
| 1 h     | 17    | 0.3                    |
| 6 h–1 d | 50    | 0.04                   |
| weekly  | 13    | —                      |

About 30 evaluation queries per minute at full deployment of every pack,
against a `max_concurrent_runs` of 4 per instance. Most are one grouped
aggregate over a 1–5 minute window on a table whose sort key leads with
service or time, which is the cheapest query shape the tables have. The
expensive shapes are named in the catalog and given the cadence they can
afford: `traffic_drop` and the forecast rules read 8 d and 6 h windows and run
at 15 m; `version_canary` reads 48 h per service and runs at 30 m; the
rightsizing recommendations read 7 d and run daily. No rule reads more than
the occurrence window at 1 m.

The budget is accepted (decision 7). The number to hold the flip to: the shared deployment (~30 M spans, 2.4 M
container-log rows per day) runs every on rule of every pack for 24 h, and
each rule's p95 `DurationMs` from `workflow_runs` stays under 10% of its
cadence. A rule that misses widens its cadence or moves to on-demand; the
result is recorded in the pack README beside the rule.

## 4. The recommendation record type

Recommendations use the `noemata.recommendation` log convention. Lifecycle
evaluation, recommendation metadata, and emission are separate operations.

### 4.1 Authored surface

`threshold`, `appears`, `disappears`, and `burn_rate` accept a
`recommendation` side-car alongside `alert`. The alert has one configured
level and owns its condition, persistence, missing-data behavior, and
admission limits. Recommendation metadata contains a required `action`
(an `EmitValue`) and optional `impact: { value, unit }`.

`emit: { log: {} }` delivers the decorated transition records. Override
the rendered body with `emit.log.body`. Without a log emit the alert
machine still advances state but emits no alert or recommendation logs.
The authored `recommend` field is not supported.

### 4.2 Lowering

The evaluation projects action and impact at the detector's grouped grain.
The alert machine carries lifecycle state and retains SQL action text for
missing-data recovery. It returns transition rows without emitting.
The record stage applies recommendation action, impact, event name,
attribute namespace, `info` severity, and the `opened`/`resolved` kind
mapping after the machine. Only explicit log children deliver those records.
Metric children consume the evaluated rows independently.

The recommendation schema is defined in `recommendation_schema.ts`.
Lifecycle controls remain in `alert_schema.ts`. The record stage delegates
delivery to `@expr/emit` within the same checkpointed workflow step.

`record_names.ts` adds `RECOMMENDATION_EVENT_NAME = 'noemata.recommendation'`
and `RECOMMENDATION_KINDS = ['opened', 'resolved']`; `record_attributes.ts`
adds `RECOMMENDATION_ATTRIBUTES` and `recommendationRecordAttributes()`. The
carried state stays under `ALERT_STATE_KEY`: one step carries one machine.

### 4.3 The record

Timestamp = occurrence window end. Severity `info`, always. Event id =
hash(ref, step, instance, kind, occurrence), as for alerts.

| Attribute                                                 | Value                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `recommendation.name`                                     | Defaults to the workflow ref; authorable                                        |
| `recommendation.kind`                                     | `opened` · `resolved`                                                           |
| `recommendation.instance` / `recommendation.group.<name>` | Identity values joined `/`; each group column                                   |
| `recommendation.value`                                    | The reading, a double or omitted                                                |
| `recommendation.opened_at`                                | ISO instant the instance opened, on both kinds                                  |
| `recommendation.values`                                   | The ring buffer, oldest → latest                                                |
| `recommendation.action`                                   | The authored action, rendered per row                                           |
| `recommendation.impact` / `recommendation.impact_unit`    | The authored impact, when present                                               |
| `recommendation.condition.*` / `recommendation.condition` | The configured alert comparator flattened, or the predicate text; `opened` only |
| `subject.*`                                               | From the detection-level `attributes`, as for every record type                 |

### 4.4 The view

`packages/integrations/opentelemetry/frames/views/recommendations.frame.json`,
modelled on `alerts.frame.json`: `where: "EventName = 'noemata.recommendation'"`,
scalars `Kind`, `RecommendationName` (falling back to the scope's
`noemata.workflow.ref`), `Instance`, `Value`, `OpenedAt`, `Action`, `Impact`,
`ImpactUnit`, `EventId`, the `Subject*` set, `WorkflowRef`, `WorkflowRunId`,
`WorkflowHash`, `IsOpen` (`argMax(Kind, Timestamp) = 'opened'`) and
`IsResolved`. The `alerts` view is untouched. The install description in
`opentelemetry.ts` names the new view.

### 4.5 Docs and tests

- `packages/docs/content/docs/reference/record-conventions.md`: a
  `noemata.recommendation` section with the §4.3 table and the view in "The
  views"; `reference/frame-schema.md#detections`: the `recommendation` side-car;
  `workflows/index.md`: the fourth outcome in the opening
  paragraph; the `noemata-overview` skill's record-types sentence; the
  OpenTelemetry README's views table and detection-record section.
- Unit: `alert_emit.test.ts` (the override maps event name, kinds,
  attribute names, severity), `detection_schema` tests (`recommendation`
  requires `alert`; lifecycle fields are rejected on the side-car; `action` is required).
- Integration, chDB: `packages/clickhouse/src/server/workflows/recommendation_detection.integration.test.ts`
  on the `detection_scenario.ts` harness, mirroring
  `threshold_detection.integration.test.ts`: an instance opens, holds across
  an occurrence with the condition still true (no second record), resolves
  when the row clears, and its records carry `recommendation.action`,
  `subject.*` and a `noemata.event.id` that a replayed occurrence reproduces.

## 5. Software currency without a network

Decided 2026-09-09: fleet-relative only. No expression fetches external
data, and shipped version constants are not adopted for now, so every
currency rule compares an instance against the newest version seen for the
same software across the deployment. A fleet that is uniformly behind is not
detected; that needs a fetched reference and waits on the `connect` layer.

The rule shape, for an implementer (all four currency rules are this
threshold over a sub-query `from`, grouped by the instance, daily):

```json
{
  "threshold": {
    "from": {
      "from": {
        "from": "events",
        "select": [
          {
            "as": {
              "Instance": "HostName"
            }
          },
          {
            "as": {
              "Version": "AppVersion"
            }
          },
          {
            "as": {
              "VersionKey": "tuple(arrayMap(segment -> toUInt64OrZero(segment), splitByChar('.', extract(AppVersion, '^([0-9]+[.][0-9]+[.][0-9]+)'))), empty(extract(AppVersion, '^[0-9]+[.][0-9]+[.][0-9]+-([^+]+)')), arrayMap(part -> tuple(NOT match(part, '^[0-9]+$'), toUInt64OrZero(part), if(match(part, '^[0-9]+$'), '', part)), splitByChar('.', extract(AppVersion, '^[0-9]+[.][0-9]+[.][0-9]+-([^+]+)'))))"
            }
          },
          {
            "as": {
              "LastSeen": "max(Timestamp)"
            }
          }
        ],
        "where": "AppVersion != ''",
        "group_by": ["Instance", "Version", "VersionKey"]
      },
      "select": [
        "Instance",
        "Version",
        "LastSeen",
        {
          "as": {
            "Newest": "argMax(Version, tuple(VersionKey, Version)) OVER ()"
          }
        },
        {
          "as": {
            "Behind": "toFloat64(VersionKey < max(VersionKey) OVER ())"
          }
        }
      ],
      "timerange": {
        "transform": {
          "expand": {
            "value": 7,
            "unit": "days"
          }
        }
      }
    },
    "group_by": "Instance",
    "value": "max(Behind)",
    "require": "max(LastSeen) >= fromUnixTimestamp64Milli(_time_end) - INTERVAL 1 DAY",
    "attributes": {
      "subject.type": {
        "literal": "host"
      },
      "subject.host.name": {
        "sql": "Instance"
      }
    },
    "alert": {
      "levels": {
        "info": {
          "above": 0
        }
      },
      "for": 7
    },
    "recommendation": {
      "action": {
        "sql": "concat('Update Claude Code on ', Instance, ' from ', any(Version), ': the fleet runs ', any(Newest))"
      }
    },
    "emit": {
      "log": {}
    }
  }
}
```

`for: 7` at a daily cadence is the seven-day grace. Group only by the instance
identity; version changes must not reset persistence. Evaluate SQL action
aggregates with the threshold reading and retain the latest rendered text for
missing-data recovery. Bind freshness guards to `_time_end` so historical
replay uses the occurrence window. The version tuple
comparison makes `2.10.0` newer than `2.9.9`. Compare prerelease identifiers
after the numeric release components: numeric identifiers compare numerically
and precede text identifiers; an identifier prefix precedes its extension.
A prerelease precedes the corresponding release. Build metadata does not
affect precedence. Preserve the observed version string in recommendation text.

Version fields the packs need as scalars before the rules can read them, all
present in the raw data:

| Field                                  | View                                     | Raw source                                         |
| -------------------------------------- | ---------------------------------------- | -------------------------------------------------- |
| `TelemetrySdkVersion`                  | `@opentelemetry/views/traces`, logs      | `ResourceAttributes['telemetry.sdk.version']`      |
| `ProcessRuntimeName` / `…Version`      | traces, logs, runtime views              | `process.runtime.name` / `process.runtime.version` |
| `OsVersion`                            | `@opentelemetry/views/hosts`, traces     | `os.version`                                       |
| `ContainerImage` / `ContainerImageTag` | `@opentelemetry/views/metrics_gauge` k8s | `container.image.name` / `container.image.tag`     |
| `CollectorVersion`                     | `@otel_collector` views                  | `service.version` on the collector's own resource  |
| `ServerRevision`                       | `@clickhouse/views/queries`              | `system.query_log.revision`                        |
| `AppVersion`                           | Claude Code, Codex                       | already shipped                                    |

Rules that need an external reference and are therefore not in this
catalog: runtime end-of-life (`process.runtime.version` against the EOL
lines), ClickHouse LTS currency, and any "the whole fleet is behind" check.
Each is listed in §7 as `catalog` with "fetched reference" as its need. Not
in the data and out of reach without new collection: the kubelet and
API-server versions, deprecated API usage, and TLS certificate expiry.

## 6. Coverage of infrastructure change

Every change record is an `appears` or `disappears` over the identity that
changed, or a `changes` over a series. The catalog adds the missing ones,
and this section fixes what a change record carries so the investigation
brief in §8 can read them uniformly:

- `subject.type` and the `subject.*` identity, as today.
- `change.of` names the property (`image`, `replicas`, `version`, `os`,
  `cores`, `schema`, `permission_mode`), and `change.from` / `change.to`
  hold the values where the variant has them. For an `appears` over a
  composite identity such as `(workload, image)`, the rule authors `change.of`
  under `change` as a literal value and `change.to` as `{ sql: Image }`.
- Governance changes (a permission mode relaxed, a sandbox disabled, a new
  database principal) record as `change` and additionally classify at
  `warning`, so they appear on the alerts view without pretending to be a
  fault. This is the one place the change tier carries a level above `info`
  (decision 6).

## 7. The catalog

Column key. **Status**: `ships` (exists, default flipped or unchanged as the
Default column says), `retune` (exists, condition or cadence changes as
described), `new`. **Default**: the §2 tiers. **Needs**: view scalars,
runtime work, or collection the rule waits on; blank means writable today.
Cadence is the shipped one unless the row states another.

### 7.1 `@opentelemetry` — services, logs, browser

| Rule                                      | Status | Variant    | Condition                                                                                                                                                                                                                                                                           | Default        | Needs                           |
| ----------------------------------------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `service_error_rate`                      | retune | threshold  | Entry error rate > 5% warning, > 20% critical, ≥ 20 requests; resolves under 3%. Adds the critical level.                                                                                                                                                                           | on · fault     |                                 |
| `operation_error_rate`                    | retune | threshold  | As above per (service, operation); adds `alert.limit: 100`.                                                                                                                                                                                                                         | on · fault     |                                 |
| `dependency_failures`                     | ships  | threshold  | Outbound error rate > 10% per (service, peer), ≥ 20 calls.                                                                                                                                                                                                                          | on · fault     |                                 |
| `fatal_log_records`                       | ships  | threshold  | Any `SeverityLevel ≥ 21` record per service.                                                                                                                                                                                                                                        | on · fault     |                                 |
| `log_error_rate`                          | ships  | threshold  | Error share of `app_logs` > 20% with ≥ 50 rows.                                                                                                                                                                                                                                     | on · fault     |                                 |
| `log_pattern_watchlist`                   | retune | threshold  | Always-bad body patterns. Adds DNS failure (`ENOTFOUND`, `no such host`, `Name or service not known`), connection refused/reset, TLS handshake, deadlock, `EMFILE`.                                                                                                                 | on · fault     |                                 |
| `span_error_watchlist`                    | new    | threshold  | The same list over `StatusMessage` and `exception.type` on error spans, per (service, pattern); the trace-side twin of the log watchlist.                                                                                                                                           | on · fault     | span-event partial as `from`    |
| `web_vitals_poor`                         | retune | threshold  | LCP p75 > 4 s, INP p75 > 500 ms, or CLS p75 > 0.25 per (service, page), ≥ 20 samples: the poor band of the Google thresholds, which the shipped rule (2.5 s / 200 ms / 0.1, the good boundary) misnames. Grafana Faro alerts at the same poor values.                               | on · fault     |                                 |
| `browser_error_rate`                      | new    | threshold  | `browser_errors` per `page_loads` > 10% per (service, page), ≥ 20 loads; `limit: 50`. Replaces the `†` `browser_error_burst` count.                                                                                                                                                 | on · fault     |                                 |
| `consumer_stall`                          | ships  | threshold  | Publishes > 3× receives per destination, ≥ 20 publishes, three runs.                                                                                                                                                                                                                | on · fault     |                                 |
| `instance_outlier`                        | ships  | threshold  | One instance's error rate > 5× its service cohort's median, ≥ 20 requests.                                                                                                                                                                                                          | on · fault     |                                 |
| `version_canary`                          | retune | threshold  | Post-deploy regression by Mann-Whitney and two-proportion z-test; cadence 10 m → 30 m (reads 48 h per service).                                                                                                                                                                     | on · fault     | measure cost first              |
| `traffic_drop`                            | retune | threshold  | Entry throughput < 50% warning / < 25% critical of the same 15 m one day and one week earlier; cadence 15 m, reads three short windows over 8 d.                                                                                                                                    | on · fault     | measure cost first              |
| `service_went_silent`                     | ships  | disappears | No entry spans for three runs; forgotten after 24 h.                                                                                                                                                                                                                                | on · change    |                                 |
| `logging_stopped`                         | new    | disappears | No `app_logs` rows for three runs per service; forgotten after 24 h. Covers services that only log.                                                                                                                                                                                 | on · change    |                                 |
| `correlated_alerts`                       | ships  | threshold  | Two or more rules fired on one `subject.service.name` in 10 m.                                                                                                                                                                                                                      | on · fault     |                                 |
| `alert_storm`                             | retune | threshold  | ≥ 10 distinct instances fired in 5 m (`†` → configured; the default is mechanism-defined).                                                                                                                                                                                          | on · fault     |                                 |
| `alert_flapping`                          | retune | threshold  | An instance transitioning > 5 times in an hour, per (workflow, instance).                                                                                                                                                                                                           | on · recommend | Recommendation composition (§4) |
| `service_error_rate_change`               | ships  | changes    | Entry error rate stepped up per service over 24 h.                                                                                                                                                                                                                                  | on · change    |                                 |
| `service_version_latency_step`            | ships  | changes    | p95 stepped per (service, version).                                                                                                                                                                                                                                                 | on · change    |                                 |
| `service_throughput_spike`                | ships  | changes    | Request count stepped up per service.                                                                                                                                                                                                                                               | on · change    |                                 |
| `log_volume_change`                       | ships  | changes    | Log volume stepped either way per service.                                                                                                                                                                                                                                          | on · change    |                                 |
| `db_latency_change`                       | ships  | changes    | DB call p95 stepped up per (service, DB system).                                                                                                                                                                                                                                    | on · change    |                                 |
| `new_service`                             | ships  | appears    | Service name never seen in 30 d.                                                                                                                                                                                                                                                    | on · change    |                                 |
| `new_service_version`                     | ships  | appears    | (service, version) never seen in 14 d; authors `change.of: version`.                                                                                                                                                                                                                | on · change    |                                 |
| `new_dependency`                          | ships  | appears    | (service, peer) never seen in 14 d.                                                                                                                                                                                                                                                 | on · change    |                                 |
| `new_caller`                              | ships  | appears    | (caller, callee) edge never seen in 14 d.                                                                                                                                                                                                                                           | on · change    |                                 |
| `new_operation`                           | retune | appears    | (service, operation) never seen in 14 d; adds `alert.limit: 200`.                                                                                                                                                                                                                   | on · change    | tracked-set cap (§9)            |
| `new_error_signature`                     | ships  | appears    | Digit-masked status message never seen per service in 7 d.                                                                                                                                                                                                                          | on · change    | tracked-set cap (§9)            |
| `new_log_signature`                       | ships  | appears    | Masked error-log body never seen per service in 7 d.                                                                                                                                                                                                                                | on · change    | tracked-set cap (§9)            |
| `error_signature_regression`              | new    | appears    | An `appears` with `remember: 7d` over a sub-query that also computes `EverSeen = min(Timestamp) < now() - INTERVAL 7 DAY` per (service, signature) over 30 d of error spans; `alert.levels.warning: "EverSeen = 1"` marks a return (Sentry's regression), `info` otherwise. Hourly. | on · change    |                                 |
| `new_status_class`                        | new    | appears    | (service, `ResponseStatusClass`) never seen in 30 d: the first 5xx from a service that only ever returned 2xx/4xx.                                                                                                                                                                  | on · change    |                                 |
| `new_exception_type`                      | new    | appears    | (service, `exception.type`) never seen in 14 d.                                                                                                                                                                                                                                     | on · change    | span-event partial as `from`    |
| `new_browser_error_type`                  | new    | appears    | (service, `ErrorType`) over `browser_errors` never seen in 14 d.                                                                                                                                                                                                                    | on · change    |                                 |
| `new_sdk_language`                        | new    | appears    | (service, `TelemetrySdkLanguage`) never seen: a service re-implemented or a second process claiming its name.                                                                                                                                                                       | on · change    |                                 |
| `service_error_budget`                    | retune | burn_rate  | Availability SLO, objective 99.5% over 7 d; authored levels keep only the fast-burn pair (14.4× at 1 h/5 m critical, 6× at 6 h/30 m warning). `†` → configured.                                                                                                                     | on · fault     | decision §10                    |
| `latency_slo_burn`                        | retune | burn_rate  | 99% of entry requests under 500 ms over 7 d, same fast-burn-only levels. `†` → configured.                                                                                                                                                                                          | off · site     |                                 |
| `entry_latency`                           | retune | threshold  | Entry p95 > 1 s warning / > 5 s critical for three runs. `†` → configured, disabled.                                                                                                                                                                                                | off · site     |                                 |
| `db_call_latency`                         | retune | threshold  | DB p95 > 500 ms per (service, system). `†` → configured, disabled.                                                                                                                                                                                                                  | off · site     |                                 |
| `client_ip_concentration`                 | ships  | threshold  | One client IP > 30% of entry requests. Wrong behind an ingress; stays off with the README's scoping note.                                                                                                                                                                           | off · site     |                                 |
| `kubernetes_warning_logs`                 | retune | extract    | Moves to the k8s folder; cadence 1 m → 5 m, `limit: 200`.                                                                                                                                                                                                                           | on · change    |                                 |
| `weekly_service_report`                   | ships  | steps      | Monday 07:00 per-service availability, p95, requests.                                                                                                                                                                                                                               | on · report    |                                 |
| `n_plus_one_db_calls`                     | new    | extract    | Traces with ≥ 5 near-identical `db_calls` (masked statement) under one entry span whose involved spans sum to > 50 ms (Sentry's detector); one row per (service, operation, statement pattern).                                                                                     | on-demand      |                                 |
| `sequential_fanout`                       | new    | extract    | Traces with ≥ 3 sequential non-overlapping `outbound_calls`, each > 500 ms, where running them in parallel would save > 2 s (Sentry's consecutive-HTTP detector).                                                                                                                   | on-demand      |                                 |
| `retry_storm`                             | new    | extract    | ≥ 5 identical outbound calls to one peer inside one trace.                                                                                                                                                                                                                          | on-demand      |                                 |
| `users_affected_by_errors`                | new    | threshold  | Distinct `BrowserUserId` on error spans per service in 15 m, ≥ 10. Coverage of user ids is ~1% of spans, so a floor, not a count.                                                                                                                                                   | off · site     |                                 |
| `certificate_expiring`, `domain_expiring` | —      | —          | Needs a probe. Uptime vendors default to 7 d before TLS expiry and 14 d before domain expiry (Better Stack).                                                                                                                                                                        | gap            | collection                      |

Recommendations for services, logs and browser:

| Rule                             | Status | Variant   | Condition                                                                                                                                                                           | Default        | Needs                           |
| -------------------------------- | ------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `service_name_missing`           | new    | threshold | Share of spans or logs with empty `service.name` > 1% over 1 h. Action: set `OTEL_SERVICE_NAME` / `service.name` on the emitting resource. Daily.                                   | on · recommend | Recommendation composition (§4) |
| `service_version_missing`        | new    | threshold | A service with ≥ 100 entry spans/day and empty `service.version`. Action: set `service.version`, or `version_canary` and `new_service_version` cannot see this service. Daily.      | on · recommend |                                 |
| `deployment_environment_missing` | new    | threshold | A service with empty `deployment.environment.name`. Action: set it so environments can be filtered. Daily.                                                                          | on · recommend |                                 |
| `span_name_cardinality`          | new    | threshold | > 500 distinct `SpanName` per service per day, with ≥ 50% matching a digit or UUID pattern. Action: use `http.route`; span names carry ids. Daily, `limit: 50`.                     | on · recommend |                                 |
| `attribute_cardinality`          | new    | threshold | A span attribute key with > 100 k distinct values per service per day. Action: drop or hash the attribute. Daily. Reads the attribute map, so the cost is measured before flipping. | on · recommend | measure cost first              |
| `debug_logs_share`               | new    | threshold | `SeverityLevel ≤ 8` share > 20% of a service's logs over 1 h with ≥ 10 k rows. Action: raise the exporter's minimum severity. Hourly.                                               | on · recommend |                                 |
| `log_top_talker`                 | new    | threshold | One service > 50% of all `app_logs` rows over 1 h, ≥ 3 services present, ≥ 100 k rows. Action: sample or rate-limit that service. Hourly.                                           | on · recommend |                                 |
| `sdk_outdated`                   | new    | threshold | `TelemetrySdkVersion` older than the newest for the same language across the fleet for 7 d. Fleet-relative (§5). Daily.                                                             | on · recommend | `TelemetrySdkVersion` scalar    |
| `runtime_eol`                    | —      | —         | `ProcessRuntimeVersion` against the runtime's EOL line needs a fetched reference (decision 2).                                                                                      | catalog        | fetched reference               |
| `long_task_share`                | new    | threshold | > 5 `long_tasks` per page load p75 per (service, page), ≥ 20 loads. External standard (50 ms tasks). Action: split main-thread work. Hourly.                                        | on · recommend |                                 |
| `large_resource`                 | new    | threshold | A `resource_fetches` URL with encoded size p75 > 512 KiB (Sentry's uncompressed-asset bar). Action: compress or split. Daily, `limit: 50`.                                          | on · recommend | `ResourceSize` scalar           |
| `third_party_script_share`       | new    | threshold | Resources from hosts other than the page's host > 60% of load time p75 per page. Daily.                                                                                             | off · site     | `ResourceHost` scalar           |
| `latency_vs_last_week`           | new    | —         | Seasonal deviation (this hour against the same hour last week). Waits on the deviation variant (`detections.md` §9). Listed so it is not re-proposed.                               | catalog        | deviation variant               |

### 7.2 `@opentelemetry` — Kubernetes

Faults and changes. All eighteen shipped rules flip on: each threshold is a
mechanism property (a limit, a phase, a condition flag, a count that is
zero when healthy), which is the kube-prometheus and Dynatrace posture for
the same set.

| Rule                      | Status | Variant    | Condition                                                                                                                                | Default     | Needs                              |
| ------------------------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------- |
| `pod_crash_looping`       | ships  | threshold  | Restart delta > 0 per pod, sustained.                                                                                                    | on · fault  |                                    |
| `container_crash_looping` | ships  | threshold  | `CrashLoopBackOff` active.                                                                                                               | on · fault  |                                    |
| `container_stuck_waiting` | ships  | threshold  | Any waiting reason (`ImagePullBackOff`, `CreateContainerConfigError`, …).                                                                | on · fault  |                                    |
| `container_oom_killed`    | ships  | threshold  | `OOMKilled` active.                                                                                                                      | on · fault  |                                    |
| `pod_stuck_pending`       | ships  | threshold  | Phase Pending across a run.                                                                                                              | on · fault  |                                    |
| `replicas_below_desired`  | ships  | threshold  | Available < desired for a deployment.                                                                                                    | on · fault  |                                    |
| `pod_memory_near_limit`   | ships  | threshold  | Working set > 95% warning / > 99% critical of the pod's limit.                                                                           | on · fault  |                                    |
| `hpa_at_max`              | ships  | threshold  | Current replicas = max.                                                                                                                  | on · fault  |                                    |
| `node_not_ready`          | ships  | threshold  | Ready condition false.                                                                                                                   | on · fault  |                                    |
| `node_pressure`           | ships  | threshold  | Memory, disk or PID pressure condition.                                                                                                  | on · fault  |                                    |
| `service_endpoints_gone`  | ships  | threshold  | Service with zero ready endpoints.                                                                                                       | on · fault  |                                    |
| `pvc_low_space`           | ships  | threshold  | Volume < 10% warning / < 5% critical available.                                                                                          | on · fault  |                                    |
| `quota_near_limit`        | ships  | threshold  | Namespace quota > 90% used.                                                                                                              | on · fault  |                                    |
| `failed_scheduling`       | retune | threshold  | Any `FailedScheduling` event per (namespace, pod) in 5 m. `†` → configured.                                                              | on · fault  |                                    |
| `probe_failures`          | retune | threshold  | ≥ 3 `Unhealthy` events per (namespace, pod) in 5 m. `†` → configured.                                                                    | on · fault  |                                    |
| `node_disk_forecast`      | retune | threshold  | Node filesystem < 15% free and projected full within 4 d from the 6 h slope (the kube-prometheus shape). `†` → configured; cadence 15 m. | on · fault  | measure cost first                 |
| `pvc_forecast`            | new    | threshold  | The same forecast over `k8s.volume.*`: < 15% available and full within 4 d from the 6 h slope.                                           | on · fault  |                                    |
| `pod_evicted`             | ships  | appears    | Eviction event per pod, 24 h memory.                                                                                                     | on · change |                                    |
| `workload_scaled`         | ships  | appears    | Scaling event per (namespace, workload, detail).                                                                                         | on · change |                                    |
| `new_workload`            | ships  | appears    | (namespace, workload, kind) never seen in 14 d.                                                                                          | on · change |                                    |
| `new_node`                | ships  | appears    | Node never seen in 30 d.                                                                                                                 | on · change |                                    |
| `node_left`               | new    | disappears | A node absent for three runs; forgotten after 7 d. `new_node`'s twin.                                                                    | on · change |                                    |
| `new_namespace`           | new    | appears    | Namespace never seen in 30 d.                                                                                                            | on · change |                                    |
| `image_changed`           | new    | appears    | (namespace, workload, container, image:tag) never seen in 14 d; `change.of: image`, `change.to: image`. The deploy marker.               | on · change | `ContainerImage*` scalars          |
| `hpa_bounds_changed`      | new    | appears    | (namespace, HPA, min, max) never seen in 30 d.                                                                                           | on · change |                                    |
| `pod_outlier_in_workload` | ships  | threshold  | One pod > 2× its replicas' median memory.                                                                                                | on · fault  |                                    |
| `kubernetes_warning_logs` | retune | extract    | From §7.1; newest 200 warning-or-higher `k8s_events` rows per 5 m.                                                                       | on · change |                                    |
| `job_failed`              | new    | threshold  | `k8s.job.failed_pods` > 0 or a `BackoffLimitExceeded` event per job.                                                                     | on · fault  | enable `k8s.job.*` in the receiver |
| `daemonset_missing_pods`  | new    | threshold  | Desired scheduled − ready > 0 for a daemonset, three runs.                                                                               | on · fault  | enable `k8s.daemonset.*`           |
| `statefulset_mismatch`    | new    | threshold  | Ready < desired for a statefulset, three runs.                                                                                           | on · fault  | enable `k8s.statefulset.*`         |
| `certificate_expiring`    | —      | —          | Not collected: needs a probe or the API-server certificate metrics.                                                                      | gap         | collection                         |
| `kubelet_version_skew`    | —      | —          | The cluster receiver emits no node or API-server version.                                                                                | gap         | collection                         |

Recommendations. The rightsizing family follows the published recommenders
(Datadog's autoscaling uses p95 + 10% for memory and p90 for CPU over 8 days;
KRR and Goldilocks/VPA use p95–p99 over a week). Requests are per container
in the cluster receiver while usage is per pod in kubeletstats, so the rules
work at pod grain over the sum of container requests; a multi-container
pod's recommendation names the pod.

| Rule                            | Status | Variant   | Condition                                                                                                                                                                     | Default        | Needs                           |
| ------------------------------- | ------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `pod_cpu_request_oversized`     | new    | threshold | Requests ≥ 250 m and p95 usage over 7 d < 30% of requests. Action: lower CPU request to p90 + 20%. `recommendation.impact` = cores freed. Daily, `limit: 100`.                | on · recommend | Recommendation composition (§4) |
| `pod_memory_request_oversized`  | new    | threshold | Requests ≥ 256 MiB and p95 working set over 7 d < 40% of requests. Action: lower memory request to p95 + 10%. Impact = bytes. Daily.                                          | on · recommend |                                 |
| `pod_memory_request_undersized` | new    | threshold | p95 working set over 7 d > 120% of requests (over-committing the node). Action: raise the request. Daily.                                                                     | on · recommend |                                 |
| `container_no_memory_limit`     | new    | threshold | Container with no memory limit in a non-system namespace. Action: set one; OOM protection and `pod_memory_near_limit` depend on it. Daily.                                    | on · recommend |                                 |
| `container_no_requests`         | new    | threshold | Container with neither CPU nor memory request. Action: set requests; scheduling and quota are blind to it. Daily.                                                             | on · recommend |                                 |
| `image_tag_latest`              | new    | threshold | Image tag empty or `latest`. Action: pin a tag; `image_changed` cannot mark deploys otherwise. Daily.                                                                         | on · recommend | `ContainerImage*`               |
| `idle_workload`                 | new    | threshold | Workload with p95 CPU < 5 m and no entry spans over 7 d. Action: scale to zero or remove. Daily.                                                                              | on · recommend |                                 |
| `node_underutilized`            | new    | threshold | Node p95 CPU < 20% and memory < 30% over 7 d, cluster has ≥ 3 nodes. Action: consolidate or downsize the pool. Impact = allocatable cores. Daily.                             | on · recommend |                                 |
| `pvc_oversized`                 | new    | threshold | Volume ≥ 10 GiB using < 10% for 7 d. Action: shrink or reclaim. Impact = bytes. Daily.                                                                                        | on · recommend |                                 |
| `hpa_thrashing`                 | new    | threshold | HPA current replicas changed > 6 times in 1 h. Action: widen the stabilization window. Hourly.                                                                                | on · recommend |                                 |
| `single_replica_deployment`     | new    | threshold | Deployment desired = 1 for 24 h in a non-system namespace. Noisy on dev clusters, so off; gate on `≥ 3 nodes` when on.                                                        | off · site     |                                 |
| `cpu_limit_throttling`          | new    | threshold | Throttled share > 25% over a day while p95 usage < 60% of limit. Action: raise or remove the CPU limit. Needs container throttling metrics, which kubeletstats does not emit. | gap            | collection                      |
| `probes_missing`, `pdb_missing` | —      | —         | Object specs are not collected (`k8sobjects` receiver).                                                                                                                       | gap            | collection                      |

### 7.3 `@opentelemetry` — hosts

| Rule                     | Status | Variant    | Condition                                                                                                                                                                          | Default        | Needs                           |
| ------------------------ | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `host_stopped_reporting` | ships  | disappears | Absent three runs; forgotten after 7 d.                                                                                                                                            | on · fault     |                                 |
| `filesystem_used`        | ships  | threshold  | > 90% used per (host, mount, device); resolves < 85%.                                                                                                                              | on · fault     |                                 |
| `filesystem_inodes`      | ships  | threshold  | > 90% of inodes.                                                                                                                                                                   | on · fault     |                                 |
| `filesystem_filling_up`  | retune | threshold  | From the 6 h slope: full within 24 h warning, within 2 h critical (Netdata's `out_of_disk_space_time` levels), and < 15% free now. `†` → configured; cadence 15 m.                 | on · fault     | measure cost first              |
| `cpu_busy_sustained`     | ships  | threshold  | `CpuBusyShare` > 90% for six runs.                                                                                                                                                 | on · fault     |                                 |
| `load_per_core`          | new    | threshold  | `Load5 / CoresLogical` > 2 for three runs (warning), > 4 (critical).                                                                                                               | on · fault     |                                 |
| `memory_pressure`        | new    | threshold  | Available memory < 10% of total for three runs (Netdata's `ram_available`). Verify the macOS reading (inactive pages) before flipping.                                             | on · fault     | verify on macOS                 |
| `close_wait_growth`      | ships  | threshold  | CLOSE_WAIT ≥ 20 and > 3× the host's 24 h mean.                                                                                                                                     | on · fault     |                                 |
| `network_errors`         | new    | threshold  | `NetErrorsTotalRate` > 0 per (host, device) for six runs.                                                                                                                          | on · fault     |                                 |
| `network_drops`          | new    | threshold  | `NetDroppedTotalRate` > 0 for six runs.                                                                                                                                            | on · fault     |                                 |
| `host_cpu_outlier`       | ships  | threshold  | One host > 2× the fleet median, ≥ 4 hosts.                                                                                                                                         | on · fault     |                                 |
| `host_rebooted`          | ships  | appears    | Boot instant never seen.                                                                                                                                                           | on · change    |                                 |
| `new_host`               | ships  | appears    | Host never seen in 30 d.                                                                                                                                                           | on · change    |                                 |
| `host_resized`           | new    | appears    | (host, `CoresLogical`, `MemTotalBytes`) never seen; `change.of: size`.                                                                                                             | on · change    | `MemTotalBytes` scalar          |
| `os_version_changed`     | new    | appears    | (host, `OsVersion`) never seen; `change.of: os`.                                                                                                                                   | on · change    | `OsVersion` scalar on hosts     |
| `mount_appeared`         | new    | appears    | (host, mountpoint) never seen in 30 d.                                                                                                                                             | on · change    |                                 |
| `mount_disappeared`      | new    | disappears | (host, mountpoint) absent three runs; forgotten after 7 d.                                                                                                                         | on · change    |                                 |
| `process_memory_growth`  | new    | changes    | `ProcRssBytes` per (host, process name) trending up over 24 h, ≥ 512 MiB; `limit: 50`.                                                                                             | on · change    |                                 |
| `runaway_process`        | retune | threshold  | > 4 cores for 15 m per process name. `†` → configured, disabled.                                                                                                                   | off · site     |                                 |
| `fd_usage_high`          | new    | threshold  | `ProcOpenFds` > 8192 per process name. The limit is not collected, so absolute.                                                                                                    | off · site     |                                 |
| `disk_latency`           | new    | threshold  | `operation_time / operations` > 50 ms per device for three runs. SSD and spinning disks differ, so site.                                                                           | off · site     |                                 |
| `clock_skew`             | —      | —          | Not collected by the hostmetrics receiver.                                                                                                                                         | gap            | collection                      |
| `oom_kill`               | —      | —          | Kernel OOM kills are not collected (Netdata reads `/proc/vmstat`; the hostmetrics receiver has no scraper for it).                                                                 | gap            | collection                      |
| `swap_in_use`            | retune | threshold  | Moves from fault to recommendation: swap > 50% of swap capacity, or > 1 GiB where capacity is unbounded, for 30 m. Action: the host is memory-undersized for its workload. Hourly. | on · recommend | Recommendation composition (§4) |
| `host_underutilized`     | new    | threshold  | p95 CPU < 10% and memory < 30% over 7 d, and either ≥ 3 hosts or `CloudProvider` set. Action: downsize. Daily.                                                                     | on · recommend |                                 |
| `uptime_over_180d`       | new    | threshold  | `Uptime` > 180 d. Action: pending kernel and OS updates need a reboot. Daily.                                                                                                      | on · recommend |                                 |

### 7.4 `@otel_collector`

| Rule                          | Status | Variant    | Condition                                                                                                                                                                                                        | Default        | Needs                           |
| ----------------------------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `collector_dropping_data`     | ships  | threshold  | Any refused, receiver-failed, send-failed, enqueue-failed or scraper-errored points, two runs.                                                                                                                   | on · fault     |                                 |
| `collector_queue_pressure`    | ships  | threshold  | Exporter queue peak > 80% of capacity; resolves < 50%.                                                                                                                                                           | on · fault     |                                 |
| `collector_restart_churn`     | retune | threshold  | Uptime reset ≥ 2 times in 1 h per instance. `†` → configured.                                                                                                                                                    | on · fault     |                                 |
| `collector_throughput_change` | ships  | changes    | Accepted throughput stepped down per (collector, signal).                                                                                                                                                        | on · change    |                                 |
| `new_collector`               | ships  | appears    | Instance never seen in 14 d.                                                                                                                                                                                     | on · change    |                                 |
| `collector_gone`              | new    | disappears | Instance absent three runs; forgotten after 7 d.                                                                                                                                                                 | on · change    |                                 |
| `collector_version_changed`   | new    | appears    | (instance, `CollectorVersion`) never seen.                                                                                                                                                                       | on · change    | `CollectorVersion` scalar       |
| `memory_limiter_engaged`      | new    | threshold  | `processor_refused_*` by the memory limiter > 0 over 1 h. Action: raise `memory_limiter.limit_mib` or the collector's memory. Hourly.                                                                            | on · recommend | Recommendation composition (§4) |
| `queue_undersized`            | new    | threshold  | Queue peak > 50% of capacity in ≥ 6 of the last 24 hourly runs. Action: raise `sending_queue.queue_size`. Daily.                                                                                                 | on · recommend |                                 |
| `collector_outdated`          | new    | threshold  | `CollectorVersion` behind the newest in the fleet for 7 d (§5 shape). Daily.                                                                                                                                     | on · recommend | `CollectorVersion` scalar       |
| `receiver_metric_disabled`    | new    | threshold  | A metric family a shipped rule reads has zero rows while its sibling family flows (`k8s.node.condition_*` absent beside `k8s.node.*`; `k8s.job.*`, `k8s.daemonset.*`). Action: enable it in the receiver. Daily. | on · recommend |                                 |

### 7.5 `@docker`

| Rule                          | Status | Variant    | Condition                                                                                                  | Default        | Needs                           |
| ----------------------------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `container_restarting`        | ships  | threshold  | Restart delta > 0, two runs.                                                                               | on · fault     |                                 |
| `container_memory_near_limit` | ships  | threshold  | > 90% of limit; resolves < 80%.                                                                            | on · fault     |                                 |
| `container_cpu_throttled`     | ships  | threshold  | > 25% of periods throttled, three runs.                                                                    | on · fault     |                                 |
| `container_oom`               | new    | threshold  | `container.memory.fails` delta > 0.                                                                        | on · fault     |                                 |
| `container_pids_near_limit`   | new    | threshold  | `PidsUsed / PidsLimit` > 90% where the limit > 0.                                                          | on · fault     |                                 |
| `container_network_errors`    | new    | threshold  | rx/tx errors delta > 0 for three runs.                                                                     | on · fault     |                                 |
| `container_memory_trend`      | ships  | changes    | Memory trending up over 24 h.                                                                              | on · change    |                                 |
| `new_container`               | ships  | appears    | Name never seen in 14 d.                                                                                   | on · change    |                                 |
| `container_gone`              | new    | disappears | Name absent three runs; forgotten after 7 d.                                                               | on · change    |                                 |
| `image_changed`               | new    | appears    | (container, image) never seen; `change.of: image`.                                                         | on · change    | image scalar                    |
| `container_no_memory_limit`   | new    | threshold  | Memory limit equals host memory (unlimited). Action: set `--memory`. Daily.                                | on · recommend | Recommendation composition (§4) |
| `container_cpu_limit_low`     | new    | threshold  | Throttled share > 25% over a day while mean utilization < 50% of the limit. Action: raise `--cpus`. Daily. | on · recommend |                                 |
| `container_pids_unlimited`    | new    | threshold  | `PidsLimit = 0`. Action: set `--pids-limit`. Daily.                                                        | off · site     |                                 |

### 7.6 `@clickhouse`

The cheapest and highest-value addition in the whole catalog is
`server_warnings`: ClickHouse publishes its own advisor as `system.warnings`
(too many parts, memory ratio, `max_open_files`, delay accounting, missing
`max_server_memory_usage`), the view already reads the table, and each row is
a recommendation with the server's own wording.

| Rule                      | Status | Variant    | Condition                                                                                                                                                                 | Default        | Needs                           |
| ------------------------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `disk_free`               | ships  | threshold  | < 15% free warning / < 5% critical per disk.                                                                                                                              | on · fault     |                                 |
| `disk_filling_up`         | new    | threshold  | Full within 7 d from the 24 h slope, and < 30% free now. Daily.                                                                                                           | on · fault     |                                 |
| `stuck_mutations`         | ships  | threshold  | Any mutation stuck on a failing part.                                                                                                                                     | on · fault     |                                 |
| `insert_pressure`         | ships  | threshold  | Delayed or rejected inserts, two runs.                                                                                                                                    | on · fault     |                                 |
| `replica_readonly`        | ships  | threshold  | Any read-only replica.                                                                                                                                                    | on · fault     |                                 |
| `replication_lag`         | retune | threshold  | Max replica delay > 300 s (the `max_replica_delay_for_distributed_queries` default) warning; resolves < 60 s. `†` → configured.                                           | on · fault     |                                 |
| `parts_per_partition`     | retune | threshold  | Active parts per partition > 700 warning / > 900 critical, well under the 1000 delay and 3000 throw defaults. `†` → configured, `limit: 50`.                              | on · fault     |                                 |
| `merge_backlog`           | new    | threshold  | Merges in flight ≥ 16 (the `background_pool_size` default) for three runs, or parts created − merged over 1 h growing for six runs.                                       | on · fault     |                                 |
| `detached_parts`          | new    | threshold  | Any detached part on a table (`system.detached_parts`).                                                                                                                   | on · fault     | `detached_parts` view table     |
| `long_running_query`      | new    | threshold  | A query running > 30 min in `system.processes`, per user; `limit: 20`.                                                                                                    | on · fault     |                                 |
| `query_error_rate`        | ships  | threshold  | Failed queries > 5% per database, ≥ 100 queries.                                                                                                                          | on · fault     |                                 |
| `error_watchlist`         | ships  | threshold  | Any engine-fault error name.                                                                                                                                              | on · fault     |                                 |
| `saturation_watchlist`    | retune | threshold  | ≥ 4 `TOO_MANY_SIMULTANEOUS_QUERIES` / `CANNOT_SCHEDULE_TASK` / `AUTHENTICATION_FAILED` in 5 m. `†` → configured.                                                          | on · fault     |                                 |
| `slow_selects`            | retune | threshold  | SELECT p95 > 2 s per user. `†` → configured, disabled.                                                                                                                    | off · site     |                                 |
| `new_error_name`          | ships  | appears    | Error name never produced in 28 d.                                                                                                                                        | on · change    |                                 |
| `new_db_user`             | ships  | appears    | Principal never seen in 30 d; `warning` (governance, §6).                                                                                                                 | on · change    |                                 |
| `new_table`               | ships  | appears    | (database, table) never seen outside `system`.                                                                                                                            | on · change    |                                 |
| `table_dropped`           | new    | disappears | (database, table) absent three runs; forgotten after 7 d.                                                                                                                 | on · change    |                                 |
| `schema_changed`          | new    | appears    | (database, table, columns hash) never seen; `change.of: schema`. Hourly.                                                                                                  | on · change    | `ColumnsHash` scalar            |
| `server_revision_changed` | new    | appears    | `system.query_log.revision` never seen per host; `change.of: version`.                                                                                                    | on · change    | `ServerRevision` scalar         |
| `replica_count_changed`   | new    | appears    | (table, total replicas) never seen.                                                                                                                                       | on · change    |                                 |
| `server_restarted`        | new    | appears    | Boot instant never seen per host (uptime from `system.asynchronous_metric_log`); the ClickHouse twin of `host_rebooted`.                                                  | on · change    |                                 |
| `settings_changed`        | new    | appears    | (host, hash of `system.settings` rows with `changed = 1`) never seen; `change.of: settings`. Hourly.                                                                      | on · change    | `settings` view table           |
| `ingest_rate_change`      | ships  | changes    | Server-wide insert rows/s stepped down.                                                                                                                                   | on · change    |                                 |
| `server_warnings`         | new    | appears    | A `system.warnings` message never seen in 7 d; the message is the action. Hourly.                                                                                         | on · recommend | Recommendation composition (§4) |
| `tables_without_ttl`      | new    | threshold  | MergeTree table ≥ 10 GiB outside `system` with no TTL in `engine_full`. Action: add a retention TTL. Daily.                                                               | on · recommend | `HasTtl` scalar                 |
| `too_many_partitions`     | new    | threshold  | > 1000 active partitions in one table. Action: coarsen the partition key. Daily.                                                                                          | on · recommend |                                 |
| `tiny_inserts`            | new    | threshold  | > 2 new parts/s into one table (`part_log` `NewPart`) with mean rows per part < 1000 over 1 h. Action: batch, or `async_insert=1`. Impact = parts/s. Hourly.              | on · recommend |                                 |
| `wide_reads`              | new    | threshold  | A query shape (`QueryHash`) with p95 read rows > 50% of its table's rows and ≥ 100 executions/day. Action: prune by the sort key or add a projection. Daily, `limit: 20`. | on · recommend | table row counts in `from`      |
| `server_version_skew`     | new    | threshold  | A host whose `ServerRevision` is behind the newest in the deployment for 7 d (§5 shape). Daily.                                                                           | on · recommend | `ServerRevision` scalar         |

### 7.7 `@claude_code`

This table is the original proposal. The shipped rules are listed in [the pack README](../packages/integrations/claude_code/frames/README.md#detection-rules-detectorsworkflowsjson).

No vendor ships default Claude Code alerts (the published community rules are
three cost thresholds and a cardinality guard), so this pack's defaults are a
differentiator. `AppVersion` rides every event and span; on metrics it needs
`OTEL_METRICS_INCLUDE_VERSION=true`, so version rules read the event streams.

| Rule                                 | Status | Variant    | Condition                                                                                                                  | Default     | Needs                |
| ------------------------------------ | ------ | ---------- | -------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------- |
| `mcp_connection_failing`             | ships  | threshold  | Any failed MCP connection, two runs.                                                                                       | on · fault  |                      |
| `hook_blocking_errors`               | ships  | threshold  | Any blocking hook error.                                                                                                   | on · fault  |                      |
| `hook_failures`                      | new    | threshold  | `NumNonBlockingError` > 0 per hook for three runs.                                                                         | on · fault  |                      |
| `tool_failure_rate`                  | ships  | threshold  | > 30% per tool, ≥ 5 calls; resolves < 20%.                                                                                 | on · fault  |                      |
| `llm_failure_rate`                   | new    | threshold  | `LlmFailureRate` > 20% per model, ≥ 10 requests.                                                                           | on · fault  |                      |
| `rate_limited`                       | ships  | threshold  | Any 429.                                                                                                                   | on · fault  |                      |
| `api_error_burst`                    | retune | threshold  | > 2 API errors in 5 m. `†` → configured.                                                                                   | on · fault  |                      |
| `ttft_regression`                    | retune | threshold  | TTFT p95 > 15 s per model, ≥ 20 requests. `†` → configured (provider-side bar).                                            | on · fault  |                      |
| `context_exhaustion`                 | retune | threshold  | Session input + cache-read tokens > 850 k, `limit: 50`. `†` → configured.                                                  | on · fault  |                      |
| `runaway_loop`                       | new    | threshold  | Same (tool, `ToolInput` hash) ≥ 10 times in one session in 15 m; `critical`, `limit: 20`. The failure that costs the most. | on · fault  |                      |
| `compaction_storm`                   | new    | threshold  | ≥ 5 compactions per session in 1 h; `limit: 20`.                                                                           | on · fault  |                      |
| `internal_errors`                    | new    | threshold  | `internal_error` lifecycle events > 0 per app version in 15 m.                                                             | on · fault  | verify live baseline |
| `retention_sweep_errors`             | new    | threshold  | `SweepErrors` > 0.                                                                                                         | on · fault  |                      |
| `session_cost_outlier`               | ships  | threshold  | Session ≥ $1 at > 10× the cohort median; `limit: 20`.                                                                      | on · fault  |                      |
| `user_cost_outlier`                  | ships  | threshold  | User ≥ $5 in 6 h at > 5× the cohort median.                                                                                | on · fault  |                      |
| `spend_30d_over_budget`              | retune | threshold  | Rolling 30 d spend over a budget. `†` → configured, disabled.                                                              | off · site  |                      |
| `ttft_change`                        | ships  | changes    | TTFT p95 stepped up per model.                                                                                             | on · change |                      |
| `output_rate_change`                 | new    | changes    | `OutputTokensPerSecond` stepped down per model over 24 h: provider degradation with no error.                              | on · change |                      |
| `retry_rate_change`                  | new    | changes    | `RetryRate` stepped up per model.                                                                                          | on · change |                      |
| `cache_write_share_change`           | new    | changes    | `CacheWriteShare` stepped per model family: prompt-prefix instability, visible as cost first.                              | on · change |                      |
| `edit_accept_rate_change`            | new    | changes    | `EditAcceptRate` stepped down per language; the metric is pinned near 1, so a step is real.                                | on · change |                      |
| `fleet_activity_change`              | new    | changes    | Sessions per hour stepped up by entrypoint; automated fleets do not announce themselves.                                   | on · change |                      |
| `new_model_sku`                      | ships  | appears    | Model SKU never seen in 30 d.                                                                                              | on · change |                      |
| `new_app_version`                    | new    | appears    | `AppVersion` never seen in 30 d; `change.of: version`. The fleet's rollout marker.                                         | on · change |                      |
| `new_user`                           | ships  | appears    | User never seen in 30 d.                                                                                                   | on · change |                      |
| `new_tool`                           | ships  | appears    | Tool never seen in 30 d.                                                                                                   | on · change |                      |
| `new_mcp_server`                     | ships  | appears    | MCP server never seen in 30 d.                                                                                             | on · change |                      |
| `new_plugin`                         | new    | appears    | (plugin, marketplace) never seen in 30 d.                                                                                  | on · change |                      |
| `new_hook`                           | new    | appears    | (hook name, event) never registered in 30 d.                                                                               | on · change |                      |
| `new_skill`, `new_agent`             | new    | appears    | Skill or agent name never seen in 30 d.                                                                                    | on · change |                      |
| `permission_mode_bypass`             | new    | appears    | (user, session) entering `bypassPermissions`; `warning` (governance).                                                      | on · change |                      |
| `mcp_server_gone`                    | new    | disappears | A server not connected for 7 d after ≥ 10 sessions; forgotten after 30 d.                                                  | on · change |                      |
| `daily_agent_cost_report`            | ships  | steps      | Daily per-model cost and sessions.                                                                                         | on · report |                      |
| `weekly_usage_report`                | new    | steps      | Weekly per (user, workspace): cost, sessions, tool failures, hook seconds, approval seconds, lines changed.                | on · report |                      |
| `session_stalled`                    | —      | —          | Needs an open-interaction notion the streams lack.                                                                         | catalog     |                      |
| `unsafe_output`, `unsafe_tool_input` | —      | —          | Judged content; no effect operator invokes a model (`detections.md` §9).                                                   | catalog     | judgement variant    |

Recommendations:

| Rule                        | Status | Variant   | Condition                                                                                                                                                                   | Default        | Needs                           |
| --------------------------- | ------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `claude_code_outdated`      | new    | threshold | Per (user, host): `AppVersion` behind the newest seen across the deployment for 7 d (§5 shape). Action: `claude update`. Daily.                                             | on · recommend | Recommendation composition (§4) |
| `mcp_server_unused`         | new    | threshold | Server connected in ≥ 10 sessions over 7 d with 0 tool calls (`tool_executions.McpServerName`). Action: disable it; every connection costs context and startup time. Daily. | on · recommend |                                 |
| `mcp_server_slow_connect`   | new    | threshold | Connection p95 > 10 s over a day. Action: fix or drop the server. Daily.                                                                                                    | on · recommend |                                 |
| `hook_slow`                 | new    | threshold | `HookDurationP95` > 5 s per hook over a day. Action: the hook adds seconds to every matching tool call. Impact = seconds per call. Daily.                                   | on · recommend |                                 |
| `approval_friction`         | new    | threshold | `BlockedSeconds` on waits ≥ 2 s > 10 min per user per day. Action: allowlist the tools behind the waits. Daily.                                                             | on · recommend |                                 |
| `human_rejection_repeat`    | new    | threshold | ≥ 5 human rejections of one tool per day. Action: the tool's instructions or permissions need work. Daily.                                                                  | on · recommend |                                 |
| `tool_roster_bloat`         | new    | threshold | `ToolsCount` p50 > 80 per request, or tool schema bytes > 50 KiB. Action: trim MCP servers. Needs detailed tracing.                                                         | on · recommend |                                 |
| `system_prompt_bloat`       | new    | threshold | `SystemPromptLength` p50 > 100 k characters. Action: trim CLAUDE.md and injected context. Needs detailed tracing.                                                           | on · recommend |                                 |
| `telemetry_coverage`        | new    | threshold | A user with transcripts but no events, or events but no spans, over 7 d. Action: set the telemetry env vars for that user (the README's coverage ladder). Daily.            | on · recommend |                                 |
| `version_include_flags_off` | new    | threshold | `AppVersion` present on events but absent on metrics. Action: set `OTEL_METRICS_INCLUDE_VERSION=true`. Weekly.                                                              | on · recommend |                                 |

### 7.8 `@codex`

This table is the original proposal. The shipped rules are listed in [the pack README](../packages/integrations/codex/frames/README.md#detection-rules-detectorsworkflowsjson).

| Rule                          | Status | Variant   | Condition                                                                                                                          | Default        | Needs                           |
| ----------------------------- | ------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------- |
| `model_request_failures`      | ships  | threshold | > 20%, ≥ 10 requests; resolves < 10%.                                                                                              | on · fault     |                                 |
| `command_failure_rate`        | ships  | threshold | > 50%, ≥ 10 runs.                                                                                                                  | on · fault     |                                 |
| `mcp_call_errors`             | ships  | threshold | > 30% per server, ≥ 5 calls.                                                                                                       | on · fault     |                                 |
| `turn_abort_rate`             | ships  | threshold | > 50% aborted, ≥ 10 turns per hour.                                                                                                | on · fault     |                                 |
| `context_utilization_high`    | new    | threshold | `token_updates` context utilization > 90% per thread; `limit: 20`.                                                                 | on · fault     |                                 |
| `rate_limit_utilization_high` | new    | threshold | Rate-limit utilization > 90% per plan.                                                                                             | on · fault     |                                 |
| `startup_failures`            | new    | threshold | Startup-kind native events with errors > 0 per version.                                                                            | on · fault     |                                 |
| `compaction_storm`            | new    | threshold | ≥ 5 compactions per thread in 1 h; `limit: 20`.                                                                                    | on · fault     |                                 |
| `credit_balance_low`          | new    | threshold | Credit balance below a budget. Site number.                                                                                        | off · site     |                                 |
| `thread_cost_outlier`         | new    | threshold | Estimated thread cost (completed responses priced from `llm_pricing.arrow`) > 10× the cohort median, ≥ $1; `limit: 20`.            | on · fault     | `response_costs` expression     |
| `sandbox_escalations`         | new    | threshold | `codex.sandbox_outcome` escalations > 5 per thread in 1 h.                                                                         | on · fault     | `sandbox_outcomes` stream       |
| `new_mcp_server`, `new_model` | ships  | appears   | 30 d memory.                                                                                                                       | on · change    |                                 |
| `new_app_version`             | new    | appears   | `AppVersion` never seen; `change.of: version`.                                                                                     | on · change    |                                 |
| `sandbox_relaxed`             | new    | appears   | (thread, sandbox mode) entering full access or network on; `warning` (governance).                                                 | on · change    |                                 |
| `approval_policy_never`       | new    | appears   | (thread, approval policy `never`); `warning`.                                                                                      | on · change    |                                 |
| `ttft_change`                 | new    | changes   | `task_events` TTFT p95 stepped up per model.                                                                                       | on · change    |                                 |
| `weekly_usage_report`         | new    | steps     | Weekly per workspace: threads, turns, tokens, aborts, command failures.                                                            | on · report    |                                 |
| `codex_outdated`              | new    | threshold | `AppVersion` behind the fleet's newest for 7 d (§5 shape). Daily.                                                                  | on · recommend | Recommendation composition (§4) |
| `mcp_server_unused`           | new    | threshold | Server present in native conversation-start inventory with MCP call coverage, but no native or transcript MCP calls in 7 d. Daily. | on · recommend |                                 |

### 7.9 `@noemata` self-monitoring

The meta-monitoring set is what makes an empty alerts view mean "healthy"
rather than "the scheduler is dead". Everything here is workload-independent
by construction.

| Rule                                      | Status | Variant    | Condition                                                                                                                                       | Default        | Needs                               |
| ----------------------------------------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------- |
| `ingestion_stopped_{traces,logs,metrics}` | ships  | disappears | No rows for three runs; `critical`.                                                                                                             | on · fault     |                                     |
| `server_api_errors`                       | ships  | threshold  | API error rate > 5%, ≥ 50 requests.                                                                                                             | on · fault     |                                     |
| `workflow_failing`                        | new    | threshold  | `FailureCount` ≥ 3 consecutive runs per `WorkflowRef` over `workflow_runs`; `critical`. The #891 rule that no configuration can substitute for. | on · fault     |                                     |
| `workflow_slow`                           | new    | threshold  | Run p95 `DurationMs` > 30 s per workflow over 1 h. Action: widen `every` or narrow the query. Hourly.                                           | on · recommend | Recommendation composition (§4)     |
| `workflow_noisy`                          | new    | threshold  | > 50 alert transitions per day per workflow over the alerts view. Action: retune or disable. Daily. Generalizes `alert_flapping`.               | on · recommend |                                     |
| `workflow_silent_stream`                  | new    | threshold  | An enabled detection whose evaluation returned zero rows on every run for 7 d. Action: disable it, or fix collection. Daily.                    | on · recommend | `run.evaluated_rows` on run records |
| `frame_render_latency`                    | retune | threshold  | `frame.render` p95 > 2 s per frame, ≥ 20 renders. `†` → configured; the client render budget is ours to set.                                    | on · fault     |                                     |
| `clickhouse_proxy_slow`                   | new    | threshold  | `clickhouse.proxy` p95 > 5 s over 15 m. Action: see `@clickhouse/queries`.                                                                      | on · recommend |                                     |
| `server_log_errors`                       | new    | threshold  | Server log records at `SeverityLevel ≥ 17` per scope > 0 in 5 m, excluding scopes the workflow runs already report.                             | on · fault     | verify live baseline                |
| `api_latency_change`                      | ships  | changes    | API p95 stepped up.                                                                                                                             | on · change    |                                     |
| `new_workspace`                           | ships  | appears    | Workspace never seen.                                                                                                                           | on · change    |                                     |
| `server_version_changed`                  | new    | appears    | `noemata-server` `ServiceVersion` never seen; `change.of: version`.                                                                             | on · change    |                                     |
| `scheduler_overrun`                       | —      | —          | Ticks overrunning their interval and runs waiting on the pool are not metered.                                                                  | gap            | scheduler metrics                   |

## 8. Workflows shaped for a notification or an agent prompt

Connectors are out of scope, so these workflows emit records that are
already the message a connector would send or the context an agent would
read. Each is a `steps` workflow ending in `@expr/emit` with a `handlebars`
body, over the `alerts`, `changes` and `recommendations` views. All are
writable today.

| Workflow                    | Pack                     | Cadence       | Output                                                                                                                                                                                                                                                                                                                                                 | Default     |
| --------------------------- | ------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `alert_brief`               | `@opentelemetry`         | 15 m          | One `noemata.brief` record per alert that fired in the occurrence: the subject, the reading and condition, then what the views know about the subject in the prior 2 h (versions deployed, changes recorded, new signatures, other rules firing, correlated dependencies). The body is a ready-to-send prompt; `brief.for` links the alert's event id. | on · report |
| `daily_changes_digest`      | `@opentelemetry`         | daily 07:00   | One record: counts by `change.kind` and pack, the subjects with the most changes, every version change. Backfills 7 days.                                                                                                                                                                                                                              | on · report |
| `open_alerts_digest`        | `@opentelemetry`         | daily 07:00   | One record per pack listing instances firing at the occurrence, oldest first, with `fired_at`.                                                                                                                                                                                                                                                         | on · report |
| `recommendations_digest`    | `@opentelemetry`         | weekly Monday | One record per pack: open recommendations grouped by action, summed impact per unit.                                                                                                                                                                                                                                                                   | on · report |
| `weekly_rightsizing_report` | `@opentelemetry`         | weekly Monday | Per namespace: requested vs p95 used CPU and memory, the delta as the reclaimable amount.                                                                                                                                                                                                                                                              | on · report |
| `weekly_storage_report`     | `@clickhouse`            | weekly Monday | Per table ≥ 1 GiB: size, growth over the week, parts, TTL presence.                                                                                                                                                                                                                                                                                    | on · report |
| `weekly_usage_report`       | `@claude_code`, `@codex` | weekly        | §7.7 and §7.8.                                                                                                                                                                                                                                                                                                                                         | on · report |
| `escalation_reminder`       | `@opentelemetry`         | 15 m          | An alert instance firing at `critical` for > 1 h with no `resolved`: one reminder record per hour while it holds. The reminder cadence the backlog reserves for `connect`, as records.                                                                                                                                                                 | off · site  |
| `incident_candidate`        | `@opentelemetry`         | 10 m          | `correlated_alerts` extended: when ≥ 2 rules fire on one subject, or ≥ 3 subjects share a `change` in the prior 30 m, emit one record naming the set. The seed of an incident object without an incident model.                                                                                                                                        | on · report |

Two conventions for these records, fixed here so a connector and an agent
read them the same way: `EventName` is `noemata.brief` for per-alert context
and `noemata.report` for periodic summaries (both land on the `extractions`
view until a `reports` view is worth shipping); `report.kind` names the
report and `brief.for` names the alert's `noemata.event.id`.

## 9. Implementation guide

Stack PRs without merging. Each PR must pass `pnpm all`, the unit suite,
the chDB integration suite for runtime PRs, and the quality gates, with its
README, docs and changeset. Implementation is in progress; full-catalog
replay validation remains pending.

### 9.1 Authoring reference

Each rule in §7 uses one of six shapes. The examples below show the JSON in a
pack's `detectors.workflows.json`, using the shipped `service_error_rate` and
`new_service` rules as the base:

**A fault** (on · fault): a `threshold` with `alert.levels`, a `require`
volume guard, hysteresis on `leave`, and the subject mapping.

```json
{
  "workflows": {
    "service_error_rate": {
      "title": "Service error rate over 5%",
      "enabled": true,
      "schedule": {
        "every": "1m",
        "delay": "30s"
      },
      "execute": {
        "threshold": {
          "from": "traces",
          "where": "ServiceName != ''",
          "group_by": "ServiceName",
          "value": "EntryErrorRate",
          "require": "EntryRequestCount >= 20",
          "alert": {
            "levels": {
              "critical": {
                "above": 0.2
              },
              "warning": {
                "enter": {
                  "above": 0.05
                },
                "leave": {
                  "below": 0.03
                }
              }
            }
          },
          "attributes": {
            "subject.type": {
              "literal": "service"
            },
            "subject.service.name": {
              "sql": "ServiceName"
            }
          },
          "emit": {
            "log": {}
          }
        }
      }
    }
  }
}
```

**A change** (on · change): an `appears` or `disappears` with `remember` or
`forget`, and the §6 attributes. `change.of` is a literal; `change.to` reads
the changed column. An `alert.levels.info: "1"` classifies the appearance so
it also lands on the alerts view; a governance change uses `warning`.

```json
{
  "appears": {
    "from": {
      "from": "metrics_gauge",
      "select": [
        { "as": { "Ns": "K8sNamespaceName" } },
        { "as": { "Workload": "K8sWorkloadName" } },
        { "as": { "Container": "K8sContainerName" } },
        { "as": { "Image": "ContainerImage" } },
        { "as": { "_ts": "TimeUnix" } }
      ],
      "where": "MetricName = 'k8s.container.ready' AND ContainerImage != ''"
    },
    "group_by": ["Ns", "Workload", "Container", "Image"],
    "remember": "14d",
    "attributes": {
      "subject.type": { "literal": "workload" },
      "subject.k8s.namespace.name": { "sql": "Ns" },
      "change.of": { "literal": "image" },
      "change.to": { "sql": "Image" }
    }
  }
}
```

**A recommendation** (on · recommend): a `threshold` with `recommend`
(§4.1) instead of `alert`. The fleet guard from decision 4 is the
`require`.

```json
{
  "threshold": {
    "from": {
      "from": "metrics_gauge",
      "select": [
        {
          "as": {
            "Node": "K8sNodeName"
          }
        },
        {
          "as": {
            "CpuShare": "quantile(0.95)(Value)"
          }
        },
        {
          "as": {
            "Nodes": "uniqExact(K8sNodeName) OVER ()"
          }
        }
      ],
      "where": "MetricName = 'k8s.node.cpu.usage'",
      "group_by": "Node",
      "timerange": {
        "transform": {
          "expand": {
            "value": 7,
            "unit": "days"
          }
        }
      }
    },
    "group_by": "Node",
    "value": "any(CpuShare)",
    "require": "any(Nodes) >= 3",
    "attributes": {
      "subject.type": {
        "literal": "node"
      },
      "subject.k8s.node.name": {
        "sql": "Node"
      }
    },
    "alert": {
      "levels": {
        "info": {
          "below": 0.2
        }
      },
      "for": 3
    },
    "recommendation": {
      "action": {
        "sql": "concat('Node ', Node, ' ran under 20% CPU for a week: consolidate or downsize the pool')"
      },
      "impact": {
        "value": "any(AllocatableCores)",
        "unit": "cores"
      }
    },
    "emit": {
      "log": {}
    }
  }
}
```

**A report** (on · report): `steps` ending in `@expr/emit` with a
`handlebars` body and `report.kind`; the shipped `weekly_service_report` is
the base. A brief (§8) is the same shape with `event_name: "noemata.brief"`
and `brief.for` reading the alert's `EventId` from the `alerts` view.

**A site-number rule** (off · site): the template is a `partial` with a
parameter default; the configured workflow names it with `use.ref` and
`enabled: false`, and passes no params, so the default applies and an
overlay enables it in one line.

```json
{
  "workflows": {
    "entry_latency": {
      "title": "Entry p95 over 1 s",
      "enabled": false,
      "schedule": { "every": "5m", "delay": "30s" },
      "use": { "ref": "./workflows.templates.json#/workflow/entry_latency", "params": {} }
    }
  }
}
```

**An on-demand rule** (on-demand): configured with `"schedule": false`;
`noemata workflow run <ref> --from … --to …` executes it over a chosen
window.

Conventions across all six: authored names `snake_case`; every rule
authors `subject.type` and the identity attribute the alerts view's
`Subject*` scalars read (`subject.service.name`, `subject.k8s.namespace.name`,
`subject.host.name`, `subject.session.id`, `subject.user.id`); open
identities carry `alert.limit`/`recommend.limit`; every `from` over a
stream guards the empty identity (`ServiceName != ''`, `HostName != ''`);
`delay` is `30s` at 1 m cadence and `1m` at 5 m and above; `require` names
the volume floor in the rule's own vocabulary.

Enabling and overriding: `enabled` is set in the pack's
`detectors.workflows.json`; a user's `detectors.workflows.overrides.json`
overlays per workflow name (`enabled`, `schedule`, or a
`use` with different `params`), so the pack's default state and the user's
choice never conflict. The integration install re-stamps the base and leaves overlays.

The README convention: each pack's `## Detection rules` table gains two
columns, `Default` (the §2 tier) and `Kind` (fault, change, recommendation,
report), keeps the `†` marker on site-number rules, and records the measured
p95 run duration from PR 2 in the behaviour cell.

### 9.2 The measurement

Finish the `pnpm all` integration install before launching a replay or manual workflow
check. These commands read the installed project frames. Verify the relevant
installed workflow definitions and view expressions match the edited sources;
managed frame metadata may differ. Do not run the integration install concurrently with
measurement startup or treat a stale project snapshot as evidence for a fix.

Replay a fixed historical 24-hour interval against the shared deployment,
with every on rule enabled and journals in an isolated remote file store.
Enumerate every scheduled occurrence, preserving carried state, without
waiting for wall-clock cadence or applying catch-up limits. Write emitted
records to the isolated database and make them visible to subsequent replay
windows. Keep production telemetry read-only. Measure execution duration with
the real clock; use historical time for evaluation windows and record timestamps.
Choose a window containing weekly occurrences or measure those separately.
Label system-table rules as current-snapshot checks when their sources cannot
reconstruct historical state. This measures query cost and stateful evaluation;
it does not establish 24-hour real-time scheduler or ingestion reliability.

The replay source combines raw production logs with only this replay's emitted
records. Keep its native-column exclusions in `PREWHERE` and expand the source
as a subquery at dispatch; verify scan counters through the full replay path.
A standalone inline query does not establish the cost of a stored SQL view.

Verify source coverage across the evaluation window, lookback transforms, and
seed queries. Required retention includes the age of a historical window plus
its lookback. Check actual rows by source and timestamp: a table-wide minimum
can belong to a different retention class, and TTL deletion may lag. Label
truncated history explicitly and cross-check long-lookback query cost over a
recent window. A recent-window probe does not replace the full stateful replay
or its end-to-end p95. Do not change production retention for this measurement.

Query the isolated database with this replay's ID and historical bounds:

```sql
SELECT LogAttributes['noemata.workflow.ref'] AS WorkflowRef,
       count() AS Runs,
       quantileExact(0.95)(toFloat64(LogAttributes['run.duration_ms'])) AS P95Ms,
       countIf(LogAttributes['run.outcome'] != 'completed') AS Failed
FROM {database:Identifier}.otel_logs
WHERE EventName = 'noemata.workflow.run'
  AND LogAttributes['noemata.replay.id'] = {replay_id:String}
  AND Timestamp >= {from:DateTime64(3)} AND Timestamp < {to:DateTime64(3)}
GROUP BY WorkflowRef ORDER BY P95Ms DESC
```

A rule passes when `P95Ms` is under 10% of its cadence in milliseconds and
`Failed` is 0. A rule that fails on duration widens `every` one step (1 m →
5 m → 15 m → 1 h → daily) and is measured again; a rule that fails on outcome
is fixed or moved to on-demand. Record the passing p95 in the README.

### 9.3 The sequence

1. **PR 1 — the recommendation record type** (§4). Files: `record_names.ts`,
   `record_attributes.ts`, `alert_schema.ts`, `detection_schema.ts`,
   `alert_compiler.ts` (`AlertNodeProps.record`), `alert_emit.ts`, the
   four `*_plan.ts` files, `views/recommendations.frame.json`,
   `opentelemetry.ts` install text, the docs and tests in §4.5, a changeset.
   `pnpm all` regenerates the JSON schemas under `.data/schemas`.
2. **PR 2 — the flip.** In every `detectors.workflows.json`, set `enabled`
   per the §7 Default column; add a configured entry for each of the 22 `†`
   templates (`use.ref` plus `params: {}`, `enabled` per the column); apply
   the retunes §7 marks on existing templates (`service_error_rate` critical
   level, `operation_error_rate` limit, `web_vitals_poor` thresholds,
   `version_canary` cadence, `swap_in_use` to `recommend`,
   `service_error_budget` objective and levels, `replication_lag` and
   `parts_per_partition` defaults, `kubernetes_warning_logs` cadence, limit
   and folder); add the `Default` and `Kind` README columns; add "What runs
   by default" to `workflows/index.md` and a sentence to the
   `noemata-overview` skill; update the `opentelemetry.ts` install text
   ("shipped disabled" is no longer true). Gate: §9.2. Changeset: yes
   (user-visible behaviour).
3. **PR 3 — scalars.** The §5 table plus `MemTotalBytes` (hosts, from
   `system.memory.usage` summed over states), `HasTtl` (`@clickhouse/views/catalog`,
   `position(engine_full, ' TTL ') > 0`), `ColumnsHash` (`@clickhouse/views/catalog`,
   `cityHash64(arraySort(groupArray(tuple(name, type))))`
   per table), `ResourceSize` (traces `resource_fetches`,
   `SpanAttributes['http.response_content_length']`), and `response_costs`
   (Codex completed responses priced from `llm_pricing.arrow`), the `settings`
   and `detached_parts` tables on the `@clickhouse` catalog and parts views, and
   the `sandbox_outcomes` stream on the Codex logs view. Update each affected
   README for its new scalar, expression, table, or stream. No rules.
4. **PR 4 — `@noemata` meta rules** (§7.9), first because `workflow_failing`
   and `workflow_slow` are what later PRs are measured with. `run.evaluated_rows`
   on run records (executor, `RUN_ATTRIBUTES`) lands here for
   `workflow_silent_stream`.
5. **PR 5 — `@opentelemetry` services, logs, browser** (§7.1 new rows).
6. **PR 6 — `@opentelemetry` Kubernetes** (§7.2), including enabling
   `k8s.job.*`, `k8s.daemonset.*`, `k8s.statefulset.*` in the collector
   config the integration ships (`otel_collector` integration source), with
   the README's receiver section updated.
7. **PR 7 — `@opentelemetry` hosts and `@otel_collector`** (§7.3, §7.4).
8. **PR 8 — `@docker` and `@clickhouse`** (§7.5, §7.6).
9. **PR 9 — `@claude_code` and `@codex`** (§7.7, §7.8).
10. **PR 10 — briefs and digests** (§8).

Each pack PR (5–9) follows the same checklist: templates and configured
entries per §7 with the §9.1 shapes; every new rule verified once against
the shared deployment (`noemata test` for the frame side, one
manual `noemata workflow run` for the rule, its records visible on the
matching view); the pack README's detection table and stream tables
updated; §9.2 run for the pack's new rules; a changeset.

Deferred with a measured trigger: the tracked-set cap
(`workflows-backlog.md` §2) when any `noemata.seen` state table on the
shared deployment exceeds 50 k rows. Rules that need collection
(`certificate_expiring`, `kubelet_version_skew`, `cpu_limit_throttling`,
`probes_missing`, `clock_skew`, `oom_kill`, `scheduler_overrun`) and rules
that need a fetched reference (`runtime_eol`, ClickHouse LTS currency) stay
listed as gaps in the READMEs and are not scheduled here.

## 10. Decisions taken (2026-09-09)

1. **Recommendations are a fourth record type**, `noemata.recommendation`,
   authored as `recommend` and lowered into the alert machine with a record
   override (§4).
2. **Software currency is fleet-relative only.** No shipped version
   constants; a fetched reference waits on `connect` (§5).
3. **`service_error_budget` ships on** at objective 99.5% over 7 d with the
   fast-burn levels only (14.4× at 1 h/5 m critical, 6× at 6 h/30 m
   warning). The parameter stays overridable.
4. **Fleet-scale recommendations carry a fleet guard**: `node_underutilized`
   and `host_underutilized` require ≥ 3 nodes or hosts, or a cloud provider
   attribute; `single_replica_deployment` stays off.
5. **Open-identity `appears` rules ship enabled** ahead of the tracked-set
   cap; the measured state size is the cap's trigger (§9.3).
6. **Governance changes classify at `warning`**: `new_db_user`,
   `permission_mode_bypass`, `sandbox_relaxed`, `approval_policy_never`.
7. **The cadence budget is accepted**; about 30 evaluations per minute at
   full deployment against a pool of 4, and more is acceptable. Cadences
   widen per rule only where §9.2 says so.

## 11. What the prior art contributes

Surveyed for this pass, beyond the #891 list: Datadog (Watchdog, Insights,
Error Tracking, recommended monitors, Kubernetes autoscaling, Cloud Cost
recommendations, LLM Observability), Dynatrace (Davis defaults, Kubernetes
anomaly detectors, software-lifecycle app, AI Observability), New Relic
(Lookout, Errors Inbox, Kubernetes recommended policy, change tracking),
Grafana (kubernetes-mixin, node-exporter mixin, Asserts SAAFE, SLO burn,
Sift, Adaptive Metrics), Honeycomb, Elastic (ML jobs, log rate analysis),
Splunk (AutoDetect, ITSI); the Kubernetes recommenders (VPA, Goldilocks,
KRR, Kubecost, CAST AI, StormForge, PerfectScale, Robusta, Polaris,
kube-score, Popeye, Pluto, kubent); the cloud advisors (AWS Trusted Advisor
and Compute Optimizer, Google Cloud Recommender, Azure Advisor); database
advisors (pganalyze, Percona PMM, Altinity's ClickHouse rules, Redis Insight,
MySQLTuner, postgresqltuner, gixy); software-currency tools (endoflife.date,
Renovate, Dependabot, `gh`, `update-notifier`, Claude Code's own updater);
LLM observability (Langfuse, Helicone, LangSmith, Arize, Braintrust, Portkey,
Weave, Galileo, Fiddler, WhyLabs, Traceloop); Claude Code community
dashboards (Grafana 25255 and 25052, ColeMurray, aaraujodata, SigNoz,
Coralogix, Honeycomb, Elastic, Last9, Dash0); Codex, Cursor, Copilot, Gemini
CLI and Cline telemetry; and the engineering-analytics products (LinearB,
Swarmia, Jellyfish, DX, Sleuth, GitClear); error tracking (Sentry, Datadog Error
Tracking, Bugsnag, Rollbar, Honeybadger, Google Error Reporting); log analytics
(Coralogix, Loki, Logz.io, Better Stack); RUM (Faro, Vercel, SpeedCurve,
Calibre, DebugBear); uptime (Better Stack, Checkly, Pingdom, Uptime Kuma); and
host monitors (Netdata, Zabbix).

What changed the catalog:

- **Default-on is the norm for mechanism thresholds.** Dynatrace ships
  Kubernetes readiness, restarts, pending pods, OOM kills, job failures,
  evictions and PVC < 3% enabled; kube-prometheus and Splunk AutoDetect ship
  their Kubernetes and host sets enabled; Datadog Watchdog runs with no
  setup. Application thresholds (Dash0's 101 rules, New Relic's Kubernetes
  policy) ship opt-in. §2 follows that line.
- **Rightsizing arithmetic is settled.** Datadog: memory p95 + 10%, CPU p90,
  8 d decaying; VPA: p90 target with p50/p95 bounds, +15% margin, 8 d
  history, ×1.2 after OOM; KRR: p95 CPU, max memory + 15%, 14 d; CAST: p80
  CPU, max memory + 10%. Idle: AWS ≤ 10% CPU on ≥ 4 of 14 days, Azure p95
  CPU < 3%, GCP a 14 d agent-noise floor, Kubecost network bytes over 2/7/30
  d. §7.2 and §7.3 use p95 over 7 d with the same margins.
- **Forecasts use a short slope over a long horizon.** kube-prometheus PV:
  < 15% and `predict_linear` over 6 h to 4 d; node-exporter: 6 h to 24 h;
  Altinity ClickHouse: 1 d to 24 h. The catalog's forecast rules copy these
  windows.
- **ClickHouse advises itself.** `system.warnings` is the server's advisor,
  and Altinity's rules add detached parts, settings-hash changes, version
  changes, restart detection, small inserts (≤ 1000 rows per insert) and a
  disk forecast. All are in §7.6.
- **Change tracking has one schema.** Datadog, New Relic and Komodor
  normalise changes to who / what / when / version or diff / links, and
  overlay them on service charts; Datadog is the only product with an
  automatic verdict (per-version error and latency comparison, and
  crash-loop-to-deploy linkage). `version_canary` plus the §6 `change.of`
  convention cover both.
- **Nobody ships default Claude Code alerts.** Published community rules are
  three cost thresholds (hourly > $50, per-user daily > $50, token rate) and
  a cardinality guard. Weave is the only LLM product with named 429 and
  request-too-large presets; no product detects loops, model deprecation from
  telemetry, or context-window overflow. §7.7 fills exactly those gaps.
- **Every Codex, Cursor and Copilot analytics surface counts accepted
  lines, active seats and spend per user.** Swarmia's idle-seat window is
  user-chosen (14 d example), GitHub exposes `last_activity_at` with no
  cutoff, DX flags < 2 h saved per week. The catalog keeps these as weekly
  report content (§8); the adoption benchmarks (DX Core 4, LinearB tiers,
  Swarmia's Great/Good bands) belong on the Claude Code hub page as product
  decisions and are out of scope for detections.
- **Currency checks share one shape.** (installed version, product) →
  lookup (`latest` dist-tag, GitHub releases, endoflife.date, Node's
  `schedule.json`) with a 24 h cache and a semver diff class. Without a
  fetch, the fleet-relative rule in §5 replaces both, and the whole-fleet
  check waits on `connect`.
- **Sudden-change detectors are the `changes` variant.** Splunk's 5σ
  latency and 3σ request-rate sudden change, New Relic Lookout's last-5-minutes
  vs preceding-hour, Elastic's `low_count` and Datadog's Watchdog hit-rate
  anomaly are step detections over a short series. The seasonal forms
  (Dynatrace's weekly baseline, Asserts' daily and weekly bands, Splunk's
  historical anomaly) wait on the deviation variant and are not in the
  default set.
- **Error tracking has three states worth copying.** Sentry, Datadog Error
  Tracking, Bugsnag, Rollbar, Honeybadger and Google Error Reporting all
  notify on a new issue and on a regression (a resolved signature seen
  again); Sentry adds escalation, with a weekly-recomputed per-issue limit.
  `new_error_signature` covers the first; `error_signature_regression` (§7.1)
  adds the second; escalation is the `changes` variant over a signature's
  count. Google groups by exception type plus the five innermost frames and
  caps notifications at five per hour, a bound the briefs in §8 adopt.
- **Sentry publishes its structural thresholds.** N+1: ≥ 5 repeated DB spans
  summing to > 50 ms; slow DB: ≥ 500 ms seen 100 times; consecutive HTTP:
  ≥ 3 sequential spans > 500 ms each saving > 2 s; large payload > 300 KB;
  uncompressed asset > 512 KB; render-blocking asset > 500 KB at ≥ 33% of
  FCP. The on-demand rules in §7.1 use these numbers.
- **No vendor ships an always-bad log pattern list.** Coralogix, Datadog,
  Loki, Logz.io and Better Stack cluster log bodies (Loki's Drain templates
  are the masked signature `new_log_signature` computes) and let users point
  alerts at strings themselves; Logz.io's per-language exception patterns are
  the closest. `log_pattern_watchlist` and `span_error_watchlist` are a
  differentiator, and their pattern list is the part to keep curated.
- **RUM alerts default to the poor band.** Grafana Faro ships LCP > 4 s,
  INP > 500 ms, CLS > 0.25, FCP > 3 s, TTFB > 1.8 s over 6 h and a
  day-over-day error-count increase; SpeedCurve's default budgets add a 20%
  rate-of-change rule; Calibre marks "at risk" within 10% of a budget. The
  shipped `web_vitals_poor` fired at the good boundary and is retuned to the
  poor one.
- **Uptime defaults are 7 d for TLS and 14 d for domain expiry** (Better
  Stack; Checkly up to 30 d, Pingdom on the day). Both need a probe Noemata
  does not run, so they stay collection gaps.
- **Host defaults agree across Netdata and Zabbix.** Disk > 90% warning and
  > 98% critical, inodes the same, available memory < 10%, swap > 90% of
  > capacity, load per core 1.5–2, CPU > 85% over 10 min, hours-to-full < 8 h
  > warning and < 2 h critical, TCP reset storms at 10× the minute rate, clock
  > not synchronised, OOM kills > 0 in 30 min. §7.3 adopts the hours-to-full
  > levels and the available-memory reading; OOM kills and clock sync are
  > collection gaps.
