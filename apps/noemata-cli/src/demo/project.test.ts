import { describe, expect, it } from 'vitest';
import { chooseAgentIntegrations } from './agent_integrations.ts';
import { demoDeploymentName, demoProjectConfig } from './project.ts';

it('points the project at the published ClickHouse ports and writes nothing outside it', () => {
  const config = demoProjectConfig(
    { shop: 18087, clickhouse: { http: 18130, native: 19007 } },
    null,
    'self-signed',
    'noemata_demo_0a1b2c3d',
  );
  expect(config.deployment).toEqual({ name: 'noemata_demo_0a1b2c3d' });
  expect(config.db).toEqual({
    clickhouse: {
      external: {
        hosts: 'http://localhost:18130',
        native_port: 19007,
        default_database: 'default',
      },
    },
  });
  expect(config.fs).toEqual({ local: {} });
  expect(config.app).toEqual({ local: { port: 'auto', tls: 'self-signed' } });
  expect(config.collect).toEqual({
    collector: { binary: {} },
    schema: { noemata: { default_retention: '7d' } },
    signals: { profiles: true },
  });
  expect(config.integrations?.external_edits).toBe(false);
  expect(Object.keys(config.integrations?.installed ?? {}).sort()).toEqual([
    'clickhouse',
    'hostmetrics',
    'noemata',
    'opentelemetry',
    'otel_collector',
  ]);
});

it('points a remote demo at its own database and records the ClickHouse settings', () => {
  const remote = {
    hosts: 'https://abc.eu-west-1.aws.clickhouse.cloud:8443',
    nativePort: 9440,
    prometheus: 'https://api.clickhouse.cloud/v1/organizations/o/services/s/prometheus',
    compatibility: '26.6',
  };
  const config = demoProjectConfig(
    { shop: 18080, clickhouse: null },
    remote,
    'none',
    'noemata_demo_0a1b2c3d',
  );
  expect(config.db).toEqual({
    clickhouse: {
      external: {
        hosts: remote.hosts,
        native_port: 9440,
        default_database: 'noemata_demo_0a1b2c3d',
      },
    },
  });
  expect(config.integrations?.installed?.clickhouse).toEqual({
    prometheus: { endpoint: remote.prometheus, basic_auth: true },
    compatibility: '26.6',
  });
  expect(
    demoProjectConfig(
      { shop: 18080, clickhouse: null },
      { ...remote, prometheus: null, compatibility: null },
      'none',
      'noemata_demo_0a1b2c3d',
    ).integrations?.installed?.clickhouse,
  ).toEqual({ prometheus: false });
});

it('adds the chosen agent integrations and leaves the external-edits decision open', () => {
  const config = demoProjectConfig(
    { shop: 18080, clickhouse: { http: 18123, native: 19000 } },
    null,
    'mkcert',
    'noemata_demo_0a1b2c3d',
    ['claude_code', 'codex'],
  );
  expect(config.integrations?.external_edits).toBeUndefined();
  expect(Object.keys(config.integrations?.installed ?? {})).toContain('claude_code');
  expect(Object.keys(config.integrations?.installed ?? {})).toContain('codex');
});

it('generates a different valid ClickHouse database name for each demo project', () => {
  const names = [demoDeploymentName(), demoDeploymentName()];
  expect(names[0]).toMatch(/^noemata_demo_[0-9a-f]{8}$/);
  expect(names[1]).not.toBe(names[0]);
});

describe('chooseAgentIntegrations', () => {
  const detected = [
    { id: 'claude_code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
  ];

  it('installs every detected agent for --agents and none for --no-agents', async () => {
    expect(await chooseAgentIntegrations('all', detected)).toEqual(['claude_code', 'codex']);
    expect(await chooseAgentIntegrations('none', detected)).toEqual([]);
  });

  it('asks nothing when no agent is detected', async () => {
    expect(await chooseAgentIntegrations('ask', [])).toEqual([]);
  });
});
