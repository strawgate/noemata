import { expect, it } from 'vitest';
import yaml from 'yaml';
import { type K8sObject, readObject } from './manifests.ts';

interface CollectorConfig {
  receivers: Record<string, unknown>;
  service: { pipelines: Record<string, { receivers: string[] }> };
}

it('assigns ClickHouse scraping to one pipeline in one collector without overlapping rollouts', async () => {
  const sources = [
    ['base/collector.yaml', 'otel-collector-config'],
    ['base/agent.yaml', 'otel-agent-config'],
    ['base/cluster-collector.yaml', 'otel-k8s-cluster-config'],
    ['gke/noemata/demo-collector.yaml', 'noemata-demo-collector'],
    ['base/profiler.yaml', 'otel-profiler-config'],
  ];
  const owners = await Promise.all(
    sources.map(async ([file, name]) => {
      const cm = await readObject<K8sObject & { data: { 'config.yaml': string } }>(
        file!,
        'ConfigMap',
        name!,
      );
      const config = yaml.parse(cm.data['config.yaml']) as CollectorConfig;
      return {
        name,
        receiver: config.receivers['prometheus/clickhouse'] ?? null,
        pipelines: Object.entries(config.service.pipelines)
          .filter(([, pipeline]) => pipeline.receivers.includes('prometheus/clickhouse'))
          .map(([pipeline]) => pipeline),
      };
    }),
  );
  expect(owners).toEqual([
    {
      name: 'otel-collector-config',
      receiver: {
        config: {
          scrape_configs: [
            {
              job_name: 'clickhouse',
              scrape_interval: '30s',
              static_configs: [{ targets: ['${env:CLICKHOUSE_PROMETHEUS_TARGET}'] }],
              metrics_path: '/metrics',
            },
          ],
        },
      },
      pipelines: ['metrics/clickhouse'],
    },
    { name: 'otel-agent-config', receiver: null, pipelines: [] },
    { name: 'otel-k8s-cluster-config', receiver: null, pipelines: [] },
    { name: 'noemata-demo-collector', receiver: null, pipelines: [] },
    { name: 'otel-profiler-config', receiver: null, pipelines: [] },
  ]);
  const deployment = await readObject<
    K8sObject & {
      spec: {
        replicas: number;
        strategy: { type: string };
        template: {
          spec: {
            containers: Array<{ name: string; env: Array<{ name: string; value: string }> }>;
          };
        };
      };
    }
  >('base/collector.yaml', 'Deployment', 'otel-collector');
  expect({ replicas: deployment.spec.replicas, strategy: deployment.spec.strategy }).toEqual({
    replicas: 1,
    strategy: { type: 'Recreate' },
  });
  expect(
    deployment.spec.template.spec.containers.find(
      (container) => container.name === 'otel-collector',
    )?.env,
  ).toContainEqual({
    name: 'CLICKHOUSE_PROMETHEUS_TARGET',
    value: 'clickhouse-metrics:9363',
  });
});

it('keeps the metrics service separate from the demo NodePort service', async () => {
  const service = await readObject<K8sObject & { spec: unknown }>(
    'base/clickhouse.yaml',
    'Service',
    'clickhouse-metrics',
  );
  expect(service.spec).toEqual({
    type: 'ClusterIP',
    ports: [{ port: 9363, targetPort: 'metrics', name: 'metrics' }],
    selector: { app: 'clickhouse' },
  });
});
