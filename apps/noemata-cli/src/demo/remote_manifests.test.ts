import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { type K8sObject, parseManifest, readManifest } from '@noemata/demo/manifests.ts';
import { demoPackagePaths } from './package_dir.ts';
import {
  exporterEndpoint,
  remotePlatformManifest,
  remoteShopManifest,
  type RemoteClickHouseTarget,
} from './remote_manifests.ts';

const TARGET: RemoteClickHouseTarget = {
  host: 'abc.eu-west-1.aws.clickhouse.cloud',
  nativePort: 9440,
  secure: true,
  database: 'noemata_demo_0a1b2c3d',
  auth: { username: 'default', password: 'secret' },
};

type Container = { name: string; env?: { name: string }[]; envFrom?: unknown[] };
type PodSpec = { containers: Container[]; initContainers?: Container[] };

const pkg = demoPackagePaths();

/** The base ClickHouse, collector and profiler objects in the namespace the platform overlay sets. */
async function platform(): Promise<string> {
  const objects = (
    await Promise.all(
      ['base/clickhouse.yaml', 'base/collector.yaml', 'base/profiler.yaml'].map(readManifest),
    )
  ).flat();
  return objects
    .map((object) =>
      stringify({ ...object, metadata: { ...object.metadata, namespace: 'otel-demo' } }),
    )
    .join('---\n');
}

function find(objects: K8sObject[], kind: string, name: string): K8sObject {
  return objects.find((object) => object.kind === kind && object.metadata.name === name)!;
}

function podSpec(object: K8sObject): PodSpec {
  return (object as unknown as { spec: { template: { spec: PodSpec } } }).spec.template.spec;
}

function collectorConfig(object: K8sObject, key: string) {
  return parse((object as unknown as { data: Record<string, string> }).data[key]!) as {
    receivers: Record<string, unknown>;
    processors: Record<string, unknown>;
    exporters: { clickhouse: Record<string, unknown> };
    service: { pipelines: Record<string, { receivers: string[] }> };
  };
}

describe('remotePlatformManifest', async () => {
  const objects = parseManifest(remotePlatformManifest(await platform(), TARGET));

  it('removes the in-cluster ClickHouse and adds the credentials Secret', () => {
    const names = objects.map((object) => `${object.kind}/${object.metadata.name}`);
    expect(names.filter((name) => name.includes('clickhouse'))).toEqual([
      'Secret/clickhouse-credentials',
    ]);
    expect(find(objects, 'Secret', 'clickhouse-credentials')).toMatchObject({
      metadata: { namespace: 'otel-demo' },
      stringData: { CLICKHOUSE_USERNAME: 'default', CLICKHOUSE_PASSWORD: 'secret' },
    });
  });

  it('keeps the profiler, which sends profiles to the central collector', async () => {
    const profiler = (await readManifest('base/profiler.yaml'))
      .filter(({ kind }) => kind === 'DaemonSet' || kind === 'ConfigMap')
      .map((object) => ({ ...object, metadata: { ...object.metadata, namespace: 'otel-demo' } }));
    expect(profiler.map(({ kind, metadata }) => find(objects, kind, metadata.name))).toEqual(
      profiler,
    );
  });

  it('points the collector at the remote ClickHouse and drops its in-cluster scrape', () => {
    const config = collectorConfig(
      find(objects, 'ConfigMap', 'otel-collector-config'),
      'config.yaml',
    );
    expect(config.exporters.clickhouse).toMatchObject({
      endpoint: 'tcp://abc.eu-west-1.aws.clickhouse.cloud:9440?compress=lz4&secure=true',
      database: 'noemata_demo_0a1b2c3d',
      username: '${env:CLICKHOUSE_USERNAME}',
      password: '${env:CLICKHOUSE_PASSWORD}',
    });
    expect(Object.keys(config.receivers)).not.toContain('prometheus/clickhouse');
    expect(Object.keys(config.processors)).not.toContain('resource/clickhouse');
    expect(Object.keys(config.service.pipelines).sort()).toEqual([
      'logs',
      'metrics',
      'profiles',
      'traces',
    ]);

    const pod = podSpec(find(objects, 'Deployment', 'otel-collector'));
    expect(pod.initContainers).toBeUndefined();
    expect(pod.containers[0]!.env?.map((entry) => entry.name)).not.toContain(
      'CLICKHOUSE_PROMETHEUS_TARGET',
    );
    expect(pod.containers[0]!.envFrom).toEqual([{ secretRef: { name: 'clickhouse-credentials' } }]);
  });
});

describe('remoteShopManifest', () => {
  it('points the shop collector at the remote ClickHouse with the Secret', () => {
    const objects = parseManifest(
      remoteShopManifest(readFileSync(pkg.shopManifest('slim'), 'utf8'), TARGET),
    );
    const config = collectorConfig(find(objects, 'ConfigMap', 'otel-collector-agent'), 'relay');
    expect(config.exporters.clickhouse).toMatchObject({
      endpoint: exporterEndpoint(TARGET),
      database: TARGET.database,
      username: '${env:CLICKHOUSE_USERNAME}',
    });
    const pod = podSpec(find(objects, 'DaemonSet', 'otel-collector-agent'));
    expect(pod.containers.map((container) => container.envFrom)).toEqual([
      [{ secretRef: { name: 'clickhouse-credentials' } }],
    ]);
    expect(find(objects, 'Secret', 'clickhouse-credentials')).toBeDefined();
  });
});

it('connects without TLS to a plain-text native port', () => {
  expect(exporterEndpoint({ ...TARGET, nativePort: 9000, secure: false })).toBe(
    'tcp://abc.eu-west-1.aws.clickhouse.cloud:9000?compress=lz4',
  );
});
