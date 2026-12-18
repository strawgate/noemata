import { expect, it } from 'vitest';
import { readCollectorConfig } from './manifests.ts';

interface K8sAttributes {
  extract: { metadata: string[]; labels: unknown[] };
  pod_association: unknown[];
}

async function k8sAttributes(relativePath: string, configMapName: string): Promise<K8sAttributes> {
  const config = await readCollectorConfig(relativePath, configMapName);
  return config.processors['k8s_attributes'] as K8sAttributes;
}

it('extracts the same identity on the node agent and the central collector', async () => {
  const [agentAttributes, centralAttributes] = await Promise.all([
    k8sAttributes('base/agent.yaml', 'otel-agent-config'),
    k8sAttributes('base/collector.yaml', 'otel-collector-config'),
  ]);

  expect(centralAttributes.extract).toEqual(agentAttributes.extract);
  expect(centralAttributes.pod_association).toEqual(agentAttributes.pod_association);
});

it('extracts the node agent identity and the container name on the profiler', async () => {
  const [agentAttributes, profilerAttributes] = await Promise.all([
    k8sAttributes('base/agent.yaml', 'otel-agent-config'),
    k8sAttributes('base/profiler.yaml', 'otel-profiler-config'),
  ]);

  expect(profilerAttributes.extract).toEqual({
    ...agentAttributes.extract,
    metadata: [...agentAttributes.extract.metadata, 'k8s.container.name'],
  });
  expect(profilerAttributes.pod_association).toEqual([
    { sources: [{ from: 'resource_attribute', name: 'container.id' }] },
  ]);
});
