import { expect, it } from 'vitest';
import { type K8sObject, readCollectorConfig, readManifest, readObject } from './manifests.ts';

interface Container {
  name: string;
  image: string;
  args: string[];
  command?: string[];
  env?: { name: string; value?: string }[];
  volumeMounts?: { name: string; mountPath: string; mountPropagation?: string }[];
}

interface PodSpec {
  containers: Container[];
  initContainers?: Container[];
  tolerations?: unknown[];
  volumes?: { name: string; hostPath?: { path: string; type: string } }[];
}

type Workload = K8sObject & { spec: { template: { spec: PodSpec } } };

/** A kustomization file, which has no `metadata`. */
type Kustomization = K8sObject & { patches: { path: string }[] };

interface StatementBlock {
  statements: string[];
}

interface CollectorConfig {
  receivers: Record<string, Record<string, unknown>>;
  processors: Record<
    string,
    { profile_statements?: StatementBlock[]; log_statements?: StatementBlock[] }
  >;
  exporters: Record<string, { endpoint?: string }>;
  service: {
    pipelines: Record<string, { receivers: string[]; processors: string[]; exporters: string[] }>;
  };
}

const PROFILES_ARGS = [
  '--config=/etc/otelcol/config.yaml',
  '--feature-gates=+service.profilesSupport',
];

async function container(relativePath: string, kind: string, name: string): Promise<Container> {
  const workload = await readObject<Workload>(relativePath, kind, name);
  return workload.spec.template.spec.containers.find((candidate) => candidate.name === name)!;
}

/** Returns the attribute each `set(service.name, <attribute>)` statement reads, in order. */
function serviceNameSources(blocks: StatementBlock[] | undefined): (string | undefined)[] {
  return (blocks ?? [])
    .flatMap((block) => block.statements)
    .map(
      (statement) => /^set\([^,]+, (?:resource\.)?attributes\["([^"]+)"\]\)/.exec(statement)?.[1],
    );
}

/** Returns the tag of an image such as `otel/opentelemetry-collector-contrib:0.166.0`. */
function tag(image: string): string {
  return image.slice(image.lastIndexOf(':') + 1);
}

it('runs the profiler and the central collector on one release with profiles enabled', async () => {
  const [profiler, central] = await Promise.all([
    container('base/profiler.yaml', 'DaemonSet', 'otel-profiler'),
    container('base/collector.yaml', 'Deployment', 'otel-collector'),
  ]);

  expect(tag(profiler.image)).toBe(tag(central.image));
  expect({ profiler: profiler.args, central: central.args }).toEqual({
    profiler: PROFILES_ARGS,
    central: PROFILES_ARGS,
  });
});

it('sends profiles from the profiler through the central collector to ClickHouse', async () => {
  const [profiler, central] = await Promise.all([
    readCollectorConfig<CollectorConfig>('base/profiler.yaml', 'otel-profiler-config'),
    readCollectorConfig<CollectorConfig>('base/collector.yaml', 'otel-collector-config'),
  ]);

  expect({
    profiler: profiler.service.pipelines,
    profilerEndpoint: profiler.exporters['otlp_grpc']?.endpoint,
    central: central.service.pipelines['profiles'],
  }).toEqual({
    profiler: {
      profiles: {
        receivers: ['profiling'],
        processors: ['resource_detection/node', 'k8s_attributes', 'transform/service_name'],
        exporters: ['otlp_grpc'],
      },
    },
    profilerEndpoint: 'collector:4317',
    central: {
      receivers: ['otlp'],
      processors: ['transform/cluster_identity'],
      exporters: ['clickhouse'],
    },
  });
});

it('uses the agent service-name sources before the executable name', async () => {
  const [profiler, agent] = await Promise.all([
    readCollectorConfig<CollectorConfig>('base/profiler.yaml', 'otel-profiler-config'),
    readCollectorConfig<CollectorConfig>('base/agent.yaml', 'otel-agent-config'),
  ]);

  expect(
    serviceNameSources(profiler.processors['transform/service_name']?.profile_statements),
  ).toEqual([
    ...serviceNameSources(agent.processors['transform/container_service_name']?.log_statements),
    'process.executable.name',
  ]);
});

async function kustomization(relativePath: string): Promise<Kustomization> {
  const [object] = await readManifest(relativePath);
  return object as Kustomization;
}

/** Returns the value of the environment variable `name` in `container`. */
function env(container: Container | undefined, name: string): string | undefined {
  return container?.env?.find((entry) => entry.name === name)?.value;
}

it('runs the profiler in both overlays with k3d node setup only in the local overlay', async () => {
  const [base, config, local, localKustomization, gke, gkeKustomization, clickhouse] =
    await Promise.all([
      readObject<Workload>('base/profiler.yaml', 'DaemonSet', 'otel-profiler'),
      readCollectorConfig<CollectorConfig>('base/profiler.yaml', 'otel-profiler-config'),
      readObject<Workload>('local/patches/profiler-k3d-node.yaml', 'DaemonSet', 'otel-profiler'),
      kustomization('local/kustomization.yaml'),
      readObject<Workload>(
        'gke/platform/patches/profiler-toleration.yaml',
        'DaemonSet',
        'otel-profiler',
      ),
      kustomization('gke/platform/kustomization.yaml'),
      readObject<Workload>('base/clickhouse.yaml', 'StatefulSet', 'clickhouse'),
    ]);
  const basePod = base.spec.template.spec;
  const localPod = local.spec.template.spec;
  const mountTracefs = localPod.initContainers?.find(({ name }) => name === 'mount-tracefs');

  expect({
    receiver: config.receivers['profiling'],
    baseMode: env(basePod.containers[0], 'PID_NAMESPACE_TRANSLATION_MODE'),
    localMode: env(localPod.containers[0], 'PID_NAMESPACE_TRANSLATION_MODE'),
    baseTolerations: basePod.tolerations,
    gkeTolerates: gke.spec.template.spec.tolerations?.length,
    tracefs: basePod.volumes?.find(({ name }) => name === 'tracefs')?.hostPath,
    initMounts: mountTracefs?.volumeMounts,
    // The local demo pulls the ClickHouse image for ClickHouse and the collector's table wait.
    initImage: mountTracefs?.image === clickhouse.spec.template.spec.containers[0]?.image,
    localPatches: localKustomization.patches
      .map(({ path }) => path)
      .filter((path) => path.includes('profiler')),
    gkePatches: gkeKustomization.patches
      .map(({ path }) => path)
      .filter((path) => path.includes('profiler')),
  }).toEqual({
    receiver: { pid_namespace_translation_mode: '${env:PID_NAMESPACE_TRANSLATION_MODE}' },
    baseMode: 'none',
    localMode: 'auto',
    baseTolerations: undefined,
    gkeTolerates: 1,
    tracefs: { path: '/sys/kernel/tracing', type: 'Directory' },
    initMounts: [
      {
        name: 'tracefs',
        mountPath: '/host/sys/kernel/tracing',
        mountPropagation: 'Bidirectional',
      },
    ],
    initImage: true,
    localPatches: ['patches/profiler-resources.yaml', 'patches/profiler-k3d-node.yaml'],
    gkePatches: ['patches/profiler-toleration.yaml'],
  });
});
