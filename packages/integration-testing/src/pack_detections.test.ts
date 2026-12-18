import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { QueryFlatGroupByClause } from '@noemata/sql/structured_query.ts';
import type { FrameTree } from '@noemata/frames/shared/store/frame_tree.ts';
import { pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import {
  buildRouteTrie,
  descendantFrameRoutes,
  matchRoute,
} from '@noemata/frames/shared/store/route_trie.ts';
import { parseFrameId } from '@noemata/frames/shared/store/frame_id.ts';
import {
  detectionGroupNames,
  type DetectionThreshold,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  observedFrameAttributes,
  resolveObservedRoute,
} from '@noemata/frames/shared/workflows/detection/observed_route.ts';

type WorkflowExecute = Record<string, unknown>;

/** A pack workflow: it carries its own `execute`, or configures a parameterized template through `use`. */
type ConfiguredWorkflow = {
  enabled: boolean;
  version?: number;
  schedule?: unknown;
} & ({ execute: WorkflowExecute } | { use: { ref: string; params: Record<string, never> } });

interface DetectorFile {
  workflows: Record<string, ConfiguredWorkflow>;
}

interface TemplateFile {
  templates: {
    workflows: Record<string, { partial: { template: { execute: WorkflowExecute } } }>;
  };
}

const PACKS = {
  claude_code: '../../integrations/claude_code/frames',
  codex: '../../integrations/codex/frames',
  docker: '../../integration-docker/frames',
  clickhouse: '../../integrations/clickhouse/frames',
  noemata: '../../integrations/noemata/frames',
  opentelemetry: '../../integrations/opentelemetry/frames',
  hosts: '../../integrations/opentelemetry/frames/hosts',
  k8s: '../../integrations/opentelemetry/frames/k8s',
  otel_collector: '../../integrations/otel_collector/frames',
  vitest: '../../integrations/vitest/frames',
} as const;

const PARAMETERIZED_WORKFLOWS = {
  codex: ['credit_balance_low'],
  claude_code: ['cache_miss_cost', 'context_exhaustion', 'rate_limited', 'spend_over_budget'],
  clickhouse: [
    'merge_backlog_growth',
    'parts_per_partition',
    'replication_lag',
    'saturation_watchlist',
    'slo_insert_success',
    'slo_select_success',
    'slow_selects',
  ],
  noemata: ['frame_render_latency'],
  opentelemetry: [
    'alert_flapping',
    'alert_storm',
    'db_call_latency',
    'entry_latency',
    'latency_slo_burn',
    'service_error_budget',
  ],
  hosts: ['filesystem_filling_up', 'runaway_process'],
  k8s: ['failed_scheduling', 'node_disk_forecast', 'probe_failures'],
  otel_collector: ['collector_restart_churn'],
} as const;

function readDetectors(pack: keyof typeof PACKS): DetectorFile {
  return JSON.parse(
    readFileSync(new URL(`${PACKS[pack]}/detectors.workflows.json`, import.meta.url), 'utf8'),
  ) as DetectorFile;
}

function readTemplates(pack: keyof typeof PACKS): TemplateFile {
  return JSON.parse(
    readFileSync(new URL(`${PACKS[pack]}/workflows.templates.json`, import.meta.url), 'utf8'),
  ) as TemplateFile;
}

/** The names of the workflows in a pack that configure a template. */
function templatedWorkflows(pack: keyof typeof PACKS): string[] {
  return Object.entries(readDetectors(pack).workflows)
    .filter(([, workflow]) => 'use' in workflow)
    .map(([name]) => name);
}

/** The program of every detector in a pack: its own `execute`, or the `execute` of the template it configures. */
function readExecutes(pack: keyof typeof PACKS): Record<string, WorkflowExecute> {
  const workflows = readDetectors(pack).workflows;
  const templates =
    templatedWorkflows(pack).length > 0 ? readTemplates(pack).templates.workflows : {};
  return Object.fromEntries(
    Object.entries(workflows).map(([name, workflow]) => [
      name,
      'execute' in workflow ? workflow.execute : templates[name]!.partial.template.execute,
    ]),
  );
}

const DETECTION_KINDS = [
  'extract',
  'threshold',
  'appears',
  'disappears',
  'value_change',
  'changes',
  'burn_rate',
];

type DetectionFrameFields = {
  observed_route?: string;
  group_by?: QueryFlatGroupByClause;
  resource_attributes?: Record<string, unknown>;
  attributes?: Record<string, { literal?: string }>;
};

/** The detection a workflow program executes. */
function detectionOf(execute: WorkflowExecute): DetectionFrameFields | null {
  const kind = Object.keys(execute).find((key) => DETECTION_KINDS.includes(key));
  return kind === undefined ? null : (execute[kind] as DetectionFrameFields);
}

/** The route each pack directory installs at, below `@frames/`. */
const PACK_MOUNTS = {
  claude_code: '@claude_code',
  codex: '@codex',
  docker: 'docker',
  clickhouse: '@clickhouse',
  noemata: '@noemata',
  opentelemetry: '@opentelemetry',
  hosts: '@opentelemetry/hosts',
  k8s: '@opentelemetry/k8s',
  otel_collector: '@otel_collector',
  vitest: '@vitest',
} as const satisfies Record<keyof typeof PACKS, string>;

/** Whether `route` equals `mount` or starts with a child path of `mount`. */
function isUnder(route: string, mount: string): boolean {
  return route === mount || route.startsWith(`${mount}/`);
}

/** The route tree of every shipped pack, built from the frame files at each pack's mount. */
function shippedRouteTree(): FrameTree {
  const directories = Object.values(PACKS);
  const entries = new Map(
    Object.entries(PACKS)
      .filter(([, directory]) => !directories.some((other) => directory.startsWith(`${other}/`)))
      .flatMap(([pack, directory]) =>
        readdirSync(fileURLToPath(new URL(directory, import.meta.url)), { recursive: true })
          .filter((file) => String(file).endsWith('.frame.json'))
          .map((file) => {
            const path = `@frames/${PACK_MOUNTS[pack as keyof typeof PACKS]}/${String(file)}`;
            return [path, { path, hash: 'h' }] as const;
          }),
      ),
  );
  return { entries, overlays: new Map(), packs: new Map() };
}

/** The frame a pack's detector workflows run on: the nearest frame at or above its mount. */
function templateViewFrame(frameDocumentIds: ReadonlySet<string>, mount: string): string {
  const segments = mount.split('/');
  for (let end = segments.length; end > 0; end--) {
    const frameDocumentId = segments.slice(0, end).join('/');
    if (frameDocumentIds.has(frameDocumentId)) {
      return frameDocumentId;
    }
  }
  throw new Error(`No frame at or above ${mount}.`);
}

describe('shipped pack detections', () => {
  it('reads history through trailing windows that end at the occurrence', () => {
    // `expand` also grows the window past the occurrence end and moves `_time_end` with it.
    const expanding = (node: unknown): boolean =>
      typeof node === 'object' &&
      node !== null &&
      Object.entries(node).some(
        ([key, value]) =>
          (key === 'transform' &&
            typeof value === 'object' &&
            value !== null &&
            'expand' in value) ||
          expanding(value),
      );
    expect(
      Object.keys(PACKS).flatMap((pack) =>
        Object.entries(readExecutes(pack as keyof typeof PACKS)).flatMap(([name, execute]) =>
          expanding(execute) ? [`${pack}/${name}`] : [],
        ),
      ),
    ).toEqual([]);
  });

  it('explicitly opts derived whole-window sources out of initialization batching', () => {
    const actual = Object.entries(PACKS).flatMap(([pack]) => {
      const executes = readExecutes(pack as keyof typeof PACKS) as Record<
        string,
        Record<string, { initialization?: { batch?: false } }>
      >;
      return Object.entries(executes).flatMap(([name, execute]) =>
        Object.values(execute).some((detection) => detection.initialization?.batch === false)
          ? [`${pack}/${name}`]
          : [],
      );
    });
    expect(actual.sort()).toEqual(
      [
        'clickhouse/new_table',
        'clickhouse/table_dropped',
        'clickhouse/schema_changed',
        'clickhouse/replica_count_changed',
        'clickhouse/settings_changed',
        'clickhouse/server_warnings',
        'hosts/host_resized',
        'k8s/hpa_bounds_changed',
        'k8s/obi_node_silent',
        'k8s/workload_scaled',
        'opentelemetry/logging_stopped',
        'opentelemetry/new_caller',
        'opentelemetry/operation_went_silent',
        'opentelemetry/service_went_silent',
      ].sort(),
    );
  });

  it('detects exact configuration changes with value_change and resets their state', () => {
    const migrations = [
      ['clickhouse', 'schema_changed', 'value_change', ['Database', 'Table'], 'ColumnsHash', 2],
      [
        'clickhouse',
        'replica_count_changed',
        'value_change',
        ['Database', 'Table'],
        'ReplicaTotal',
        2,
      ],
      ['clickhouse', 'settings_changed', 'value_change', 'Server', 'SettingsHash', 3],
      [
        'hosts',
        'host_resized',
        'value_change',
        'HostName',
        'tuple(Cores, round(Memory / 1073741824))',
        4,
      ],
      ['hosts', 'os_version_changed', 'value_change', 'HostName', 'OsVersion', 2],
      [
        'k8s',
        'hpa_bounds_changed',
        'value_change',
        ['K8sClusterName', 'K8sNamespaceName', 'K8sHpaName'],
        'tuple(Min, Max)',
        5,
      ],
    ] as const;
    expect(
      migrations.map(([pack, name]) => {
        const execute = readExecutes(pack)[name] as Record<
          string,
          { group_by: string | string[]; value: string }
        >;
        const [kind, detection] = Object.entries(execute)[0]!;
        return [
          name,
          kind,
          detection.group_by,
          detection.value,
          readDetectors(pack).workflows[name]!.version,
        ];
      }),
    ).toEqual(
      migrations.map(([, name, kind, group, value, version]) => [
        name,
        kind,
        group,
        value,
        version,
      ]),
    );
  });

  it('configures five-minute evaluation for the expensive short-cadence fault rules', () => {
    const workflows = readDetectors('opentelemetry').workflows;
    const names = [
      'service_error_rate',
      'dependency_failures',
      'operation_error_rate',
      'fatal_log_records',
    ];
    expect(
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            enabled: workflows[name]!.enabled,
            schedule: workflows[name]!.schedule,
          },
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            enabled: true,
            schedule: { every: '5m', delay: '1m' },
          },
        ]),
      ),
    );
  });

  it('scopes pod request recommendations by cluster, workload, and container', () => {
    const executes = readExecutes('k8s');
    const configured = readDetectors('k8s').workflows;
    const names = [
      'pod_cpu_request_oversized',
      'pod_memory_request_oversized',
      'pod_memory_request_undersized',
    ];
    expect(
      Object.fromEntries(
        names.map((name) => {
          const rule = (executes[name] as { threshold: DetectionThreshold }).threshold;
          return [
            name,
            {
              group: rule.group_by,
              version: configured[name]!.version,
              cluster: rule.attributes?.['subject.k8s.cluster.name'],
              container: rule.attributes?.['subject.k8s.container.name'],
            },
          ];
        }),
      ),
    ).toEqual(
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            group: ['K8sClusterName', 'K8sNamespaceName', 'K8sWorkloadName', 'K8sContainerName'],
            version: 4,
            cluster: { sql: 'K8sClusterName' },
            container: { sql: 'K8sContainerName' },
          },
        ]),
      ),
    );
  });

  it('tracks each Vitest test and module separately in each Vitest project', () => {
    const executes = readExecutes('vitest');
    const configured = readDetectors('vitest').workflows;
    expect(
      Object.fromEntries(
        Object.entries(executes).map(([name, execute]) => [
          name,
          { group: detectionOf(execute)?.group_by, version: configured[name]!.version },
        ]),
      ),
    ).toEqual({
      failing_on_default_branch: { group: ['TestName', 'ProjectLabel'], version: 2 },
      flaky_test: { group: ['TestName', 'ProjectLabel'], version: 2 },
      module_load_errors: { group: ['ModulePath', 'ProjectLabel'], version: 2 },
      import_time_step: { group: ['ModulePath', 'ProjectLabel'], version: 2 },
    });
  });

  it('records the page each shipped detection describes', () => {
    const tree = shippedRouteTree();
    const trie = buildRouteTrie(tree);
    const frameDocumentIds = new Set(
      [...tree.entries.keys()].map((path) => pathToFrameDocumentId(path)),
    );
    const routeShape = (id: string) => id.replace(/\{[^/}]+\}/g, '{}');
    const routeShapes = new Set(
      descendantFrameRoutes(trie, '').map((route) => routeShape(route.id)),
    );
    const observed = Object.entries(PACK_MOUNTS).flatMap(([pack, mount]) => {
      const frameDocumentId = templateViewFrame(frameDocumentIds, mount);
      const view = { frameDocumentId, routes: descendantFrameRoutes(trie, frameDocumentId) };
      return Object.entries(readExecutes(pack as keyof typeof PACKS)).flatMap(([name, execute]) => {
        const detection = detectionOf(execute);
        if (detection === null) {
          return [];
        }
        const groups = detectionGroupNames(detection);
        const frame = resolveObservedRoute(detection, view);
        // Throws when a placeholder names a column the detection does not group by.
        observedFrameAttributes(testInterning.cached, frame, groups);
        const inferred = resolveObservedRoute({ group_by: detection.group_by }, view);
        const route = frame?.routeId ?? null;
        const placeholders = (id: string) =>
          id.split('/').filter((segment) => segment.startsWith('{')).length;
        return [
          {
            pack,
            workflow: `${pack}/${name}`,
            route,
            explicit: detection.observed_route !== undefined,
            // An explicit observed frame may bind more route params than the frame inferred
            // from group_by, such as event columns that identify a pod beneath a cluster.
            refines:
              frame !== null &&
              inferred !== null &&
              placeholders(frame.routeId) > placeholders(inferred.routeId),
            // A concrete page in another pack, such as `@opentelemetry/services/clickhouse`.
            entity: route !== null && !route.includes('{') && !isUnder(route, mount),
            inferred: inferred?.routeId ?? null,
            // Inference returns no page although a route binds only group columns.
            tied:
              inferred === null &&
              view.routes.some((route) => route.params.every((param) => groups.includes(param))),
          },
        ];
      });
    });

    expect(
      observed.filter(({ route, entity }) =>
        entity
          ? matchRoute(trie, parseFrameId(route!)) === null
          : route !== null && !routeShapes.has(routeShape(route)),
      ),
    ).toEqual([]);
    // Group columns named after the route params let the runtime infer the page.
    // `observed_route` is set when inference finds no page, on every tie, or to name
    // a concrete page that represents an entity from another pack.
    expect(
      observed
        .filter(
          ({ explicit, inferred, tied, entity, refines }) =>
            (explicit && inferred !== null && !entity && !refines) || (tied && !explicit),
        )
        .map(({ workflow }) => workflow),
    ).toEqual([]);
    const entityPages: Record<string, Record<string, string[]>> = {};
    for (const { pack, workflow, route, entity } of observed) {
      if (entity) {
        ((entityPages[pack] ??= {})[route!] ??= []).push(workflow.slice(pack.length + 1));
      }
    }
    expect(
      Object.fromEntries(
        Object.entries(entityPages).map(([pack, routes]) => [
          pack,
          Object.fromEntries(
            Object.entries(routes).map(([route, workflows]) => [route, workflows.length]),
          ),
        ]),
      ),
    ).toEqual({
      clickhouse: { '@opentelemetry/services/clickhouse': 52 },
      noemata: {
        '@opentelemetry/services/noemata-server': 11,
        '@opentelemetry/services/noemata-client': 1,
      },
    });
    expect(entityPages.noemata?.['@opentelemetry/services/noemata-client']).toEqual([
      'frame_render_latency',
    ]);
    expect(
      observed
        .filter(({ explicit, entity }) => explicit && !entity)
        .map(({ workflow, route, tied }) => ({ workflow, route, tied })),
    ).toEqual([
      {
        workflow: 'claude_code/runaway_loop',
        route: '@claude_code/sessions/{SessionId}',
        tied: true,
      },
      {
        workflow: 'claude_code/mcp_connection_failing',
        route: '@claude_code/mcp/servers/{Server}',
        tied: false,
      },
      {
        workflow: 'claude_code/new_mcp_server',
        route: '@claude_code/mcp/servers/{Server}',
        tied: false,
      },
      { workflow: 'codex/mcp_server_unused', route: '@codex/mcp/servers/{Server}', tied: false },
      {
        workflow: 'opentelemetry/new_caller',
        route: '@opentelemetry/services/{Callee}',
        tied: false,
      },
      {
        workflow: 'k8s/failed_scheduling',
        route: '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pods/{ObjectName}',
        tied: false,
      },
      {
        workflow: 'k8s/probe_failures',
        route: '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pods/{ObjectName}',
        tied: false,
      },
      {
        workflow: 'k8s/pod_warning_events',
        route: '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pods/{ObjectName}',
        tied: false,
      },
      {
        workflow: 'k8s/workload_warning_events',
        route:
          '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/workloads/{ObjectKind}/{ObjectName}',
        tied: false,
      },
      {
        workflow: 'k8s/node_warning_events',
        route: '@opentelemetry/k8s/{K8sClusterName}/nodes/{ObjectName}',
        tied: false,
      },
      {
        workflow: 'k8s/volume_claim_warning_events',
        route: '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pvcs/{ObjectName}',
        tied: false,
      },
      ...[
        'collector_dropping_data',
        'collector_queue_pressure',
        'new_collector',
        'collector_throughput_change',
        'collector_restart_churn',
        'collector_gone',
        'collector_version_changed',
        'memory_limiter_engaged',
        'queue_undersized',
        'collector_outdated',
      ].map((name) => ({
        workflow: `otel_collector/${name}`,
        route: '@opentelemetry/services/{ServiceName}',
        tied: false,
      })),
    ]);
    const withoutPage: Record<string, string[]> = {};
    for (const { pack, workflow, route } of observed.toSorted((a, b) =>
      a.workflow.localeCompare(b.workflow),
    )) {
      if (route === null) {
        (withoutPage[pack] ??= []).push(workflow.slice(pack.length + 1));
      }
    }
    expect(withoutPage).toEqual({
      claude_code: [
        'context_overhead',
        'llm_failure_rate',
        'new_app_version',
        'new_extension',
        'new_model_sku',
        'spend_over_budget',
      ],
      codex: [
        'codex_outdated',
        'command_failure_rate',
        'credit_balance_low',
        'model_request_failures',
        'new_app_version',
        'new_model',
        'rate_limit_utilization_high',
        'startup_failures',
        'unpriced_model',
      ],
      noemata: ['ingestion_stopped_logs', 'ingestion_stopped_metrics', 'ingestion_stopped_traces'],
      opentelemetry: [
        'alert_flapping',
        'alert_storm',
        'client_ip_concentration',
        'consumer_stall',
        'deployment_environment_missing',
        'n_plus_one_db_calls',
        'retry_storm',
        'sequential_fanout',
        'service_name_missing',
      ],
      otel_collector: ['receiver_metric_disabled'],
      vitest: ['failing_on_default_branch', 'flaky_test', 'import_time_step', 'module_load_errors'],
    });
  });

  it('includes the grouped cluster and workload name in workload subjects', () => {
    const expected = {
      workload_scaled: ['workload', 'K8sNamespaceName', 'K8sWorkloadName'],
      new_workload: ['workload', 'K8sNamespaceName', 'K8sWorkloadName'],
      idle_workload: ['workload', 'K8sNamespaceName', 'K8sWorkloadName'],
    };
    const executes = readExecutes('k8s') as Record<
      string,
      Record<string, { group_by: string[]; attributes: Record<string, unknown> }>
    >;
    const actual = Object.fromEntries(
      Object.keys(expected).map((name) => {
        const detection = Object.values(executes[name]!)[0]!;
        return [
          name,
          {
            attributes: Object.fromEntries(
              Object.entries(detection.attributes).filter(([key]) => key.startsWith('subject.')),
            ),
            group: detection.group_by,
          },
        ];
      }),
    );
    expect(
      Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, value.attributes])),
    ).toEqual(
      Object.fromEntries(
        Object.entries(expected).map(([name, [type, namespace, object]]) => [
          name,
          {
            'subject.type': { literal: type },
            'subject.k8s.cluster.name': { sql: 'K8sClusterName' },
            'subject.k8s.namespace.name': { sql: namespace },
            'subject.name': { sql: object },
          },
        ]),
      ),
    );
    for (const [name, [, namespace, object]] of Object.entries(expected)) {
      expect(actual[name]!.group).toEqual(
        expect.arrayContaining(['K8sClusterName', namespace, object]),
      );
    }
  });

  it('records the resource attributes each grouped detection writes', () => {
    // Rules keyed by an object without its own resource attributes keep `subject.type`.
    const byKeys: Record<string, string[]> = {};
    for (const pack of Object.keys(PACKS) as Array<keyof typeof PACKS>) {
      for (const [name, execute] of Object.entries(readExecutes(pack))) {
        const detection = detectionOf(execute);
        if (detection === null || 'extract' in execute) {
          continue;
        }
        const keys =
          Object.keys(detection.resource_attributes ?? {})
            .sort()
            .join(', ') || 'none';
        const subject = detection.attributes?.['subject.type']?.literal;
        (byKeys[keys] ??= []).push(
          `${pack}/${name}${subject === undefined ? '' : ` (${subject})`}`,
        );
      }
    }
    expect(
      Object.fromEntries(
        Object.entries(byKeys)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([keys, names]) => [keys, names.sort()]),
      ),
    ).toEqual({
      'host.name': [
        'codex/codex_outdated',
        'hosts/close_wait_growth',
        'hosts/cpu_busy_sustained',
        'hosts/cpu_iowait',
        'hosts/cpu_steal',
        'hosts/disk_busy (disk)',
        'hosts/disk_latency (disk)',
        'hosts/disk_queue_depth (disk)',
        'hosts/fd_usage_high (process)',
        'hosts/filesystem_filling_up (filesystem)',
        'hosts/filesystem_inodes (filesystem)',
        'hosts/filesystem_used (filesystem)',
        'hosts/host_cpu_outlier',
        'hosts/host_rebooted',
        'hosts/host_reporting_intermittent',
        'hosts/host_resized',
        'hosts/host_scraper_coverage',
        'hosts/host_stopped_reporting',
        'hosts/host_underutilized',
        'hosts/load_per_core',
        'hosts/major_faults_high',
        'hosts/memory_pressure',
        'hosts/mount_appeared (filesystem)',
        'hosts/mount_disappeared (filesystem)',
        'hosts/network_drops (network_device)',
        'hosts/network_errors (network_device)',
        'hosts/new_host',
        'hosts/os_version_changed',
        'hosts/process_memory_growth (process)',
        'hosts/runaway_process (process)',
        'hosts/swap_in_use',
        'hosts/uptime_over_180d',
        'hosts/watched_process_gone (process)',
        'hosts/zombie_processes',
        'otel_collector/collector_dropping_data (collector)',
        'otel_collector/collector_gone (collector)',
        'otel_collector/collector_outdated (collector)',
        'otel_collector/collector_queue_pressure (collector)',
        'otel_collector/collector_restart_churn (collector)',
        'otel_collector/collector_throughput_change (collector)',
        'otel_collector/collector_version_changed (collector)',
        'otel_collector/memory_limiter_engaged (collector)',
        'otel_collector/new_collector (collector)',
        'otel_collector/queue_undersized (collector)',
      ],
      'k8s.cluster.name': ['k8s/obi_node_silent'],
      'k8s.cluster.name, k8s.container.name, k8s.namespace.name, k8s.pod.name, k8s.pod.uid': [
        'k8s/container_crash_looping',
        'k8s/container_oom_killed',
        'k8s/container_stuck_waiting',
        'k8s/pod_cpu_limit_saturated',
        'k8s/pod_crash_looping',
      ],
      'k8s.cluster.name, k8s.daemonset.name, k8s.daemonset.uid, k8s.namespace.name': [
        'k8s/daemonset_missing_pods',
      ],
      'k8s.cluster.name, k8s.deployment.name, k8s.deployment.uid, k8s.namespace.name': [
        'k8s/replicas_below_desired',
        'k8s/single_replica_deployment',
      ],
      'k8s.cluster.name, k8s.hpa.name, k8s.hpa.uid, k8s.namespace.name': [
        'k8s/hpa_at_max',
        'k8s/hpa_bounds_changed',
        'k8s/hpa_thrashing',
      ],
      'k8s.cluster.name, k8s.job.name, k8s.job.uid, k8s.namespace.name': ['k8s/job_failed'],
      'k8s.cluster.name, k8s.namespace.name': [
        'k8s/container_no_memory_limit (workload)',
        'k8s/container_no_requests (workload)',
        'k8s/idle_workload (workload)',
        'k8s/image_changed (workload)',
        'k8s/image_tag_latest (workload)',
        'k8s/new_namespace',
        'k8s/new_network_peer (workload)',
        'k8s/new_workload (workload)',
        'k8s/pod_cpu_request_oversized (workload)',
        'k8s/pod_cpu_request_undersized (workload)',
        'k8s/pod_memory_request_oversized (workload)',
        'k8s/pod_memory_request_undersized (workload)',
        'k8s/tcp_connection_failures (workload)',
        'k8s/workload_scaled (workload)',
      ],
      'k8s.cluster.name, k8s.namespace.name, k8s.object.kind, k8s.object.name, k8s.object.uid': [
        'k8s/kubernetes_warning_events (kubernetes.resource)',
        'k8s/node_warning_events (kubernetes.resource)',
        'k8s/pod_warning_events (kubernetes.resource)',
        'k8s/volume_claim_warning_events (kubernetes.resource)',
        'k8s/workload_warning_events (kubernetes.resource)',
      ],
      'k8s.cluster.name, k8s.namespace.name, k8s.persistentvolumeclaim.name, k8s.persistentvolumeclaim.uid':
        ['k8s/pvc_not_bound'],
      'k8s.cluster.name, k8s.namespace.name, k8s.pod.name, k8s.pod.uid': [
        'k8s/failed_scheduling',
        'k8s/pod_evicted',
        'k8s/pod_memory_growth',
        'k8s/pod_memory_near_limit',
        'k8s/pod_outlier_in_workload',
        'k8s/pod_stuck_pending',
        'k8s/probe_failures',
        'k8s/pvc_forecast (volume)',
        'k8s/pvc_low_space (volume)',
        'k8s/pvc_oversized (volume)',
        'k8s/volume_inodes_low (volume)',
      ],
      'k8s.cluster.name, k8s.namespace.name, k8s.resourcequota.name, k8s.resourcequota.uid': [
        'k8s/quota_near_limit',
      ],
      'k8s.cluster.name, k8s.namespace.name, k8s.service.name, k8s.service.uid': [
        'k8s/service_endpoints_gone',
      ],
      'k8s.cluster.name, k8s.namespace.name, k8s.statefulset.name, k8s.statefulset.uid': [
        'k8s/statefulset_mismatch',
      ],
      'k8s.cluster.name, k8s.node.name, k8s.node.uid': [
        'k8s/new_node',
        'k8s/node_disk_forecast',
        'k8s/node_left',
        'k8s/node_memory_available_low',
        'k8s/node_not_ready',
        'k8s/node_pods_near_capacity',
        'k8s/node_pressure',
        'k8s/node_requests_near_allocatable',
        'k8s/node_underutilized',
      ],
      none: [
        'claude_code/hook_failures (agent)',
        'claude_code/hook_slow (agent)',
        'claude_code/human_rejection_repeat (agent)',
        'claude_code/llm_failure_rate (agent)',
        'claude_code/mcp_connection_failing (mcp_server)',
        'claude_code/mcp_server_slow_connect (agent)',
        'claude_code/mcp_server_unused (agent)',
        'claude_code/new_app_version (agent)',
        'claude_code/new_extension (agent)',
        'claude_code/new_mcp_server (mcp_server)',
        'claude_code/new_model_sku (model)',
        'claude_code/new_user (user)',
        'claude_code/spend_over_budget (organization)',
        'claude_code/tool_failure_rate (tool)',
        'claude_code/user_cost_outlier (user)',
        'clickhouse/async_insert_failures (table)',
        'clickhouse/connection_saturation (database)',
        'clickhouse/detached_parts (table)',
        'clickhouse/disk_filling_up (disk)',
        'clickhouse/disk_free (disk)',
        'clickhouse/error_watchlist (database)',
        'clickhouse/experimental_settings (database)',
        'clickhouse/failed_part_operations (table)',
        'clickhouse/failing_query_shapes (query)',
        'clickhouse/frequent_mutations (table)',
        'clickhouse/ingest_rate_change (database)',
        'clickhouse/insert_pressure (database)',
        'clickhouse/insert_timeouts (database)',
        'clickhouse/long_running_query (database)',
        'clickhouse/memory_pressure (database)',
        'clickhouse/merge_backlog (database)',
        'clickhouse/merge_backlog_growth (table)',
        'clickhouse/new_db_user (database)',
        'clickhouse/new_error_name (database)',
        'clickhouse/new_table (table)',
        'clickhouse/object_count_limits (database)',
        'clickhouse/optimize_final_usage (table)',
        'clickhouse/parts_per_partition (table)',
        'clickhouse/pending_mutations (table)',
        'clickhouse/query_concurrency_saturation (database)',
        'clickhouse/query_error_rate (database)',
        'clickhouse/replica_count_changed (table)',
        'clickhouse/replica_readonly (table)',
        'clickhouse/replication_lag (table)',
        'clickhouse/saturation_watchlist (database)',
        'clickhouse/schema_changed (table)',
        'clickhouse/server_crashed (database)',
        'clickhouse/server_not_reporting (database)',
        'clickhouse/server_restarted (database)',
        'clickhouse/server_revision_changed (database)',
        'clickhouse/server_version_skew (database)',
        'clickhouse/server_warnings (database)',
        'clickhouse/settings_changed (database)',
        'clickhouse/slo_insert_success (database)',
        'clickhouse/slo_select_success (database)',
        'clickhouse/slow_selects (database)',
        'clickhouse/stuck_mutations (table)',
        'clickhouse/system_log_size (table)',
        'clickhouse/table_dropped (table)',
        'clickhouse/tables_without_ttl (table)',
        'clickhouse/thread_pool_saturation (database)',
        'clickhouse/tiny_inserts (table)',
        'clickhouse/too_many_partitions (table)',
        'clickhouse/too_many_views_on_table (table)',
        'clickhouse/unread_tables (table)',
        'clickhouse/view_failures (table)',
        'clickhouse/wide_reads (query)',
        'codex/command_failure_rate (agent)',
        'codex/credit_balance_low (agent)',
        'codex/mcp_call_errors (mcp_server)',
        'codex/mcp_server_unused (mcp_server)',
        'codex/model_request_failures (agent)',
        'codex/new_app_version (agent)',
        'codex/new_mcp_server (mcp_server)',
        'codex/new_model (model)',
        'codex/rate_limit_utilization_high (agent)',
        'codex/relaxed_permissions (user)',
        'codex/startup_failures (agent)',
        'codex/unpriced_model (model)',
        'docker/container_cpu_limit_low (container)',
        'docker/container_cpu_throttled (container)',
        'docker/container_gone (container)',
        'docker/container_memory_near_limit (container)',
        'docker/container_memory_trend (container)',
        'docker/container_network_errors (container)',
        'docker/container_no_memory_limit (container)',
        'docker/container_oom (container)',
        'docker/container_pids_near_limit (container)',
        'docker/container_pids_unlimited (container)',
        'docker/container_restarting (container)',
        'docker/image_changed (container)',
        'docker/new_container (container)',
        'noemata/frame_render_latency (frame)',
        'noemata/ingestion_stopped_logs (pipeline)',
        'noemata/ingestion_stopped_metrics (pipeline)',
        'noemata/ingestion_stopped_traces (pipeline)',
        'noemata/slo_api_success',
        'noemata/workflow_failing (workflow)',
        'noemata/workflow_failure_rate (scheduler)',
        'noemata/workflow_noisy (workflow)',
        'noemata/workflow_silent_stream (workflow)',
        'noemata/workflow_slow (workflow)',
        'opentelemetry/alert_flapping (rule)',
        'opentelemetry/alert_storm (platform)',
        'opentelemetry/client_ip_concentration (client)',
        'otel_collector/receiver_metric_disabled (collector)',
        'vitest/failing_on_default_branch (test)',
        'vitest/flaky_test (test)',
        'vitest/import_time_step (test_module)',
        'vitest/module_load_errors (test_module)',
      ],
      'service.instance.id, service.name': ['opentelemetry/instance_outlier'],
      'service.name': [
        'noemata/api_latency_change',
        'noemata/clickhouse_proxy_slow',
        'noemata/server_api_errors',
        'noemata/server_log_errors',
        'noemata/server_version_changed',
        'opentelemetry/attribute_cardinality',
        'opentelemetry/browser_error_rate',
        'opentelemetry/client_error_share_step',
        'opentelemetry/consumer_stall (queue)',
        'opentelemetry/correlated_alerts',
        'opentelemetry/db_call_errors',
        'opentelemetry/db_call_latency',
        'opentelemetry/db_latency_change',
        'opentelemetry/debug_logs_share',
        'opentelemetry/dependency_failures',
        'opentelemetry/dependency_latency_step',
        'opentelemetry/deployment_environment_missing',
        'opentelemetry/entry_latency',
        'opentelemetry/exception_event_spike',
        'opentelemetry/fatal_log_records',
        'opentelemetry/instance_churn',
        'opentelemetry/large_resource',
        'opentelemetry/latency_slo_burn',
        'opentelemetry/log_error_rate',
        'opentelemetry/log_pattern_watchlist',
        'opentelemetry/log_top_talker',
        'opentelemetry/log_volume_change',
        'opentelemetry/logging_stopped',
        'opentelemetry/long_task_share',
        'opentelemetry/new_browser_error_type',
        'opentelemetry/new_caller',
        'opentelemetry/new_dependency',
        'opentelemetry/new_error_signature',
        'opentelemetry/new_exception_type',
        'opentelemetry/new_log_signature',
        'opentelemetry/new_operation',
        'opentelemetry/new_sdk_language',
        'opentelemetry/new_service',
        'opentelemetry/new_service_version',
        'opentelemetry/new_status_class',
        'opentelemetry/operation_error_rate',
        'opentelemetry/operation_latency_regression',
        'opentelemetry/operation_went_silent',
        'opentelemetry/sdk_outdated',
        'opentelemetry/service_error_budget',
        'opentelemetry/service_error_rate',
        'opentelemetry/service_error_rate_change',
        'opentelemetry/service_name_missing',
        'opentelemetry/service_throughput_spike',
        'opentelemetry/service_version_latency_step',
        'opentelemetry/service_version_missing',
        'opentelemetry/service_went_silent',
        'opentelemetry/span_error_watchlist',
        'opentelemetry/span_name_cardinality',
        'opentelemetry/third_party_script_share',
        'opentelemetry/traffic_drop',
        'opentelemetry/users_affected_by_errors',
        'opentelemetry/version_canary',
        'opentelemetry/version_error_rate_step',
        'opentelemetry/web_vitals_poor',
      ],
      'session.id': [
        'claude_code/compaction_storm',
        'claude_code/context_exhaustion',
        'claude_code/permission_mode_bypass',
        'claude_code/runaway_loop',
        'claude_code/session_cost_outlier',
        'codex/compaction_storm',
        'codex/context_utilization_high',
        'codex/sandbox_escalations',
        'codex/thread_cost_outlier',
      ],
      'user.id': [
        'claude_code/cache_miss_cost',
        'claude_code/claude_code_outdated',
        'claude_code/context_overhead',
        'claude_code/rate_limited',
        'claude_code/telemetry_coverage',
      ],
    });
  });

  it('keys collector workflows by host, workspace, and service with reset state generations', () => {
    const expected = {
      collector_dropping_data: {
        group: ['HostName', 'CollectorInstance', 'ServiceName'],
        version: 3,
      },
      collector_queue_pressure: {
        group: [
          'HostName',
          'CollectorInstance',
          'ServiceName',
          'ServiceInstanceId',
          'Exporter',
          'QueueSignal',
        ],
        version: 4,
      },
      new_collector: { group: ['HostName', 'CollectorInstance', 'ServiceName'], version: 4 },
      collector_throughput_change: {
        group: ['HostName', 'CollectorInstance', 'ServiceName', 'Signal'],
        version: 3,
      },
      collector_gone: { group: ['HostName', 'CollectorInstance', 'ServiceName'], version: 2 },
      collector_version_changed: {
        group: ['HostName', 'CollectorInstance', 'ServiceName', 'CollectorVersion'],
        version: 3,
      },
      memory_limiter_engaged: {
        group: ['HostName', 'CollectorInstance', 'ServiceName'],
        version: 2,
      },
      queue_undersized: {
        group: ['HostName', 'CollectorInstance', 'ServiceName', 'Exporter', 'QueueSignal'],
        version: 2,
      },
      collector_outdated: { group: ['HostName', 'CollectorInstance', 'ServiceName'], version: 2 },
    };
    const executes = readExecutes('otel_collector') as Record<
      string,
      Record<string, { group_by: string[] }>
    >;
    const workflows = readDetectors('otel_collector').workflows;
    expect(
      Object.fromEntries(
        Object.keys(expected).map((name) => [
          name,
          {
            group: Object.values(executes[name]!)[0]!.group_by,
            version: workflows[name]!.version,
          },
        ]),
      ),
    ).toEqual(expected);
  });

  it('caps admission without truncating threshold evaluations', () => {
    const rules = [
      ['claude_code', 'runaway_loop', 20],
      ['claude_code', 'compaction_storm', 20],
      ['claude_code', 'mcp_server_unused', 20],
      ['claude_code', 'cache_miss_cost', 20],
      ['claude_code', 'context_overhead', 20],
      ['claude_code', 'rate_limited', 20],
      ['claude_code', 'telemetry_coverage', 20],
      ['claude_code', 'claude_code_outdated', 20],
      ['codex', 'context_utilization_high', 20],
      ['codex', 'compaction_storm', 20],
      ['codex', 'thread_cost_outlier', 20],
      ['codex', 'sandbox_escalations', 20],
      ['clickhouse', 'merge_backlog_growth', 50],
      ['clickhouse', 'detached_parts', 50],
      ['clickhouse', 'long_running_query', 20],
      ['clickhouse', 'wide_reads', 20],
      ['clickhouse', 'slow_selects', 20],
      ['opentelemetry', 'long_task_share', 50],
      ['opentelemetry', 'third_party_script_share', 50],
    ] as const;
    const actual = Object.fromEntries(
      rules.map(([pack, name]) => {
        const { threshold } = readExecutes(pack)[name] as { threshold: DetectionThreshold };
        return [
          `${pack}/${name}`,
          {
            evaluation: threshold.limit ?? null,
            admission: threshold.alert?.limit ?? null,
          },
        ];
      }),
    );
    expect(actual).toEqual(
      Object.fromEntries(
        rules.map(([pack, name, limit]) => [
          `${pack}/${name}`,
          { evaluation: null, admission: limit },
        ]),
      ),
    );
  });

  it('configures the complete default catalog with only site-specific rules disabled', () => {
    const summary = Object.fromEntries(
      Object.keys(PACKS).map((pack) => {
        const workflows = readDetectors(pack as keyof typeof PACKS).workflows;
        return [
          pack,
          {
            count: Object.keys(workflows).length,
            disabled: Object.entries(workflows)
              .filter(([, workflow]) => !workflow.enabled)
              .map(([name]) => name)
              .sort(),
          },
        ];
      }),
    );

    expect(summary).toEqual({
      claude_code: { count: 25, disabled: ['spend_over_budget'] },
      clickhouse: {
        count: 52,
        disabled: ['async_insert_failures', 'server_crashed', 'slow_selects', 'view_failures'],
      },
      codex: { count: 17, disabled: ['credit_balance_low'] },
      docker: { count: 13, disabled: ['container_no_memory_limit', 'container_pids_unlimited'] },
      hosts: {
        count: 33,
        disabled: ['fd_usage_high', 'host_cpu_outlier', 'runaway_process', 'watched_process_gone'],
      },
      k8s: { count: 56, disabled: ['single_replica_deployment'] },
      noemata: { count: 15, disabled: [] },
      opentelemetry: {
        count: 63,
        disabled: [
          'client_ip_concentration',
          'db_call_latency',
          'entry_latency',
          'latency_slo_burn',
          'third_party_script_share',
          'users_affected_by_errors',
        ],
      },
      otel_collector: { count: 11, disabled: [] },
      vitest: { count: 4, disabled: [] },
    });
  });

  it('configures every parameterized template with its defaults', () => {
    const configured = Object.fromEntries(
      Object.entries(PARAMETERIZED_WORKFLOWS).map(([pack, names]) => {
        const workflows = readDetectors(pack as keyof typeof PACKS).workflows;
        return [
          pack,
          Object.fromEntries(
            names.map((name) => {
              const workflow = workflows[name];
              return [
                name,
                workflow !== undefined && 'use' in workflow ? workflow.use.params : null,
              ];
            }),
          ),
        ];
      }),
    );

    expect(configured).toEqual(
      Object.fromEntries(
        Object.entries(PARAMETERIZED_WORKFLOWS).map(([pack, names]) => [
          pack,
          Object.fromEntries(names.map((name) => [name, {}])),
        ]),
      ),
    );
  });

  it('configures every shipped template exactly once', () => {
    const configured = Object.fromEntries(
      (Object.keys(PACKS) as Array<keyof typeof PACKS>).map((pack) => [
        pack,
        Object.entries(readDetectors(pack).workflows)
          .flatMap(([name, workflow]) => ('use' in workflow ? [[name, workflow.use.ref]] : []))
          .sort(),
      ]),
    );
    const shipped = Object.fromEntries(
      (Object.keys(PACKS) as Array<keyof typeof PACKS>).map((pack) => [
        pack,
        existsSync(new URL(`${PACKS[pack]}/workflows.templates.json`, import.meta.url))
          ? Object.keys(readTemplates(pack).templates.workflows)
              .map((name) => [name, `./workflows.templates.json#/workflow/${name}`])
              .sort()
          : [],
      ]),
    );
    expect(configured).toEqual(shipped);
    expect(configured.docker).toEqual([]);
  });

  it('configures the self-monitoring rules at their catalog cadences', () => {
    const workflows = readDetectors('noemata').workflows;
    expect(
      Object.fromEntries(
        [
          'workflow_failing',
          'workflow_failure_rate',
          'workflow_slow',
          'workflow_noisy',
          'workflow_silent_stream',
          'clickhouse_proxy_slow',
          'server_log_errors',
          'server_version_changed',
        ].map((name) => [name, workflows[name]]),
      ),
    ).toEqual({
      workflow_failing: {
        version: 2,
        title: 'Failing workflows',
        description:
          'Fires when the latest run fails on three consecutive checks. A check with no run keeps the current state.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '5m', delay: '1m' },
        execute: expect.any(Object),
      },
      workflow_failure_rate: {
        title: 'Workflow failure rate',
        description:
          'Fires when more than 25% of an environment’s workflow runs fail for two five-minute checks with at least 20 runs each. Critical above 50%.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '5m', delay: '1m' },
        execute: expect.any(Object),
      },
      workflow_slow: {
        title: 'Slow workflows',
        description:
          'Fires when a workflow’s run duration p95 exceeds 30 seconds over the last hour.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '1h' },
        execute: expect.any(Object),
      },
      workflow_noisy: {
        title: 'Noisy workflows',
        description: 'Fires when a workflow emits more than 50 alert transitions in one day.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '1d', delay: '5m' },
        execute: expect.any(Object),
      },
      workflow_silent_stream: {
        title: 'Silent workflow streams',
        description:
          'Fires when an enabled scheduled detection workflow evaluates no rows for seven consecutive daily runs.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '1d', delay: '5m' },
        execute: expect.any(Object),
      },
      clickhouse_proxy_slow: {
        title: 'Slow ClickHouse proxy',
        description:
          'Fires when a server’s proxied ClickHouse query p95 in an environment exceeds five seconds over 15 minutes.',
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '15m', delay: '1m' },
        execute: expect.any(Object),
      },
      server_log_errors: {
        title: 'Server error logs',
        description:
          'Fires when a server scope in an environment emits an error-level log in the last minute, excluding workflow and ClickHouse client scopes.',
        guide: { use: { ref: './guides.templates.json#/block/server_log_errors' } },
        enabled: true,
        schedule: { every: '1m', delay: '1m' },
        execute: expect.any(Object),
      },
      server_version_changed: {
        version: 2,
        title: 'Server version change',
        description:
          "Records Noemata server versions first seen in each environment's traces during the last 30 days.",
        guide: expect.any(String),
        enabled: true,
        schedule: { every: '5m' },
        execute: expect.any(Object),
      },
    });
  });

  it('alerts on Kubernetes warning events per object and reason', () => {
    expect(readDetectors('opentelemetry').workflows).not.toHaveProperty(
      'kubernetes_warning_events',
    );
    const k8s = readDetectors('k8s').workflows;
    const observed = Object.fromEntries(
      Object.entries(
        readExecutes('k8s') as Record<string, { threshold?: { observed_route?: string } }>,
      )
        .filter(([name]) => name.endsWith('_warning_events'))
        .map(([name, execute]) => [name, execute.threshold?.observed_route ?? null]),
    );
    expect(observed).toEqual({
      kubernetes_warning_events: null,
      node_warning_events: '@opentelemetry/k8s/{K8sClusterName}/nodes/{ObjectName}',
      pod_warning_events:
        '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pods/{ObjectName}',
      volume_claim_warning_events:
        '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/pvcs/{ObjectName}',
      workload_warning_events:
        '@opentelemetry/k8s/{K8sClusterName}/namespaces/{ObjectNamespace}/workloads/{ObjectKind}/{ObjectName}',
    });
    expect(k8s.pod_warning_events).toMatchObject({
      enabled: true,
      execute: {
        threshold: {
          group_by: [
            'K8sClusterName',
            'ObjectNamespace',
            'ObjectKind',
            'ObjectName',
            'EventReason',
          ],
          alert: { levels: { warning: { above: 0 } } },
        },
      },
    });
  });

  it('applies the catalog threshold and recommendation retunes', () => {
    expect(readTemplates('opentelemetry').templates.workflows).toMatchObject({
      service_error_budget: {
        partial: { parameters: { properties: { objective: { default: 99.5 } } } },
      },
    });
    expect(readExecutes('opentelemetry')).toMatchObject({
      alert_flapping: {
        threshold: {
          alert: { levels: { info: { above: { '@expr/get_context': 'threshold' } } } },
          recommend: {},
        },
      },
      operation_error_rate: { threshold: { alert: { limit: 100 } } },
      service_error_budget: {
        burn_rate: {
          alert: {
            levels: {
              critical: 'burn_long_1 >= 14.4 AND burn_short_1 >= 14.4',
              warning: 'burn_long_2 >= 6 AND burn_short_2 >= 6',
            },
          },
        },
      },
      service_error_rate: { threshold: { alert: { levels: { critical: { above: 0.2 } } } } },
      new_status_class: { appears: { remember: '30d' } },
      web_vitals_poor: {
        threshold: { value: 'greatest(LcpP75 / 4000, InpP75 / 500, ClsP75 / 0.25)' },
      },
    });
    expect(readDetectors('opentelemetry').workflows).toMatchObject({
      new_caller: { schedule: false },
      new_status_class: { schedule: { every: '15m', delay: '1m' } },
      service_error_budget: { schedule: { every: '5m', delay: '1m' } },
      traffic_drop: { schedule: { every: '15m', delay: '1m' } },
      version_canary: { schedule: false },
      weekly_service_report: { schedule: { every: { week: { on: 'monday', at: '07:00' } } } },
    });

    expect(readTemplates('hosts').templates.workflows).toMatchObject({
      filesystem_filling_up: {
        partial: { parameters: { properties: { critical_threshold: { default: 2 } } } },
      },
    });
    expect(readExecutes('hosts')).toMatchObject({
      swap_in_use: {
        threshold: {
          alert: { levels: { info: { above: 0.5 } }, for: '30m' },
          recommend: {},
          value: 'greatest(ifNull(SwapUsedShare, 0), SwapUsedBytes / 2147483648)',
        },
      },
      load_per_core: {
        threshold: {
          alert: {
            levels: { critical: { above: 4 }, warning: { above: 2 } },
            for: 3,
          },
        },
      },
      memory_pressure: {
        threshold: { value: '1 - MemUsedShare', alert: { for: 3 } },
      },
      host_underutilized: {
        threshold: {
          require:
            "isFinite(quantile(0.95)(Cpu)) AND isFinite(quantile(0.95)(Memory)) AND anyIf(CloudProvider, CloudProvider != '') != ''",
          alert: { levels: { info: { below: 1 } } },
          recommend: {},
          value: 'greatest(quantile(0.95)(Cpu) / 0.2, quantile(0.95)(Memory) / 0.3)',
        },
      },
    });
    expect(readExecutes('otel_collector')).toMatchObject({
      collector_gone: { disappears: { forget: '7d' } },
      memory_limiter_engaged: {
        threshold: {
          alert: { levels: { info: { above: 0 } } },
          recommend: {},
        },
      },
      queue_undersized: {
        threshold: {
          alert: { levels: { info: { above: 5 } } },
          recommend: {},
        },
      },
      collector_outdated: { threshold: { alert: { for: 7 } } },
    });
    expect(readDetectors('hosts').workflows).toMatchObject({
      disk_latency: { enabled: true },
      fd_usage_high: { enabled: false },
      runaway_process: { enabled: false },
    });
    expect(readTemplates('clickhouse').templates.workflows).toMatchObject({
      replication_lag: {
        partial: {
          parameters: {
            properties: {
              recovery_threshold: { default: 60 },
              threshold: { default: 300 },
            },
          },
        },
      },
    });
    expect(readTemplates('noemata').templates.workflows).toMatchObject({
      frame_render_latency: {
        partial: { parameters: { properties: { threshold: { default: 2000 } } } },
      },
    });
    expect(readTemplates('k8s').templates.workflows).toMatchObject({
      failed_scheduling: {
        partial: { parameters: { properties: { threshold: { default: 0 } } } },
      },
      probe_failures: {
        partial: { parameters: { properties: { threshold: { default: 2 } } } },
      },
      node_disk_forecast: {
        partial: { parameters: { properties: { warning_threshold: { default: 96 } } } },
      },
    });
    expect(readExecutes('k8s')).toMatchObject({
      node_disk_forecast: {
        threshold: {
          require:
            'any(BytesPerSec) > 0 AND (any(Capacity) - any(UsedNow)) / nullif(any(Capacity), 0) < 0.15',
        },
      },
      kubernetes_warning_events: { threshold: { value: 'max(Warnings)' } },
      pod_cpu_request_oversized: {
        threshold: {
          recommend: {
            attributes: {
              estimated_impact: { sql: 'greatest(any(Request) - any(TargetUsage) * 1.2, 0)' },
              estimated_impact_unit: { literal: 'cores' },
            },
          },
        },
      },
      pod_memory_request_oversized: {
        threshold: {
          recommend: {
            attributes: {
              estimated_impact: { sql: 'greatest(any(Request) - any(Usage) * 1.1, 0)' },
              estimated_impact_unit: { literal: 'bytes' },
            },
          },
        },
      },
      node_underutilized: {
        threshold: {
          recommend: {
            attributes: {
              estimated_impact: { sql: 'any(Cores)' },
              estimated_impact_unit: { literal: 'cores' },
            },
          },
        },
      },
      pvc_oversized: {
        threshold: {
          recommend: {
            attributes: {
              estimated_impact: { sql: 'any(Available)' },
              estimated_impact_unit: { literal: 'bytes' },
            },
          },
        },
      },
    });
    expect(readDetectors('k8s').workflows).toMatchObject({
      idle_workload: { schedule: false },
      node_disk_forecast: { schedule: { every: '15m' } },
      single_replica_deployment: { enabled: false },
    });
  });
});
