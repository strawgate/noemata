import { describe, expect, it } from 'vitest';
import { computeCodexOtelConfigEdit, renderCodexOtelSection } from './codex_otel_config.ts';

const HTTP = { endpoint: 'http://127.0.0.1:4318', protocol: 'http/protobuf' } as const;

describe('renderCodexOtelSection', () => {
  it('renders prompt-enabled OTLP/HTTP log and metric exporters', () => {
    expect(renderCodexOtelSection(HTTP, false)).toBe(
      [
        '[otel]',
        '# Managed by `noemata compose up` — points Codex telemetry at the local collector.',
        'log_user_prompt = true',
        '',
        '[otel.exporter.otlp-http]',
        'endpoint = "http://127.0.0.1:4318/v1/logs"',
        'protocol = "binary"',
        '',
        '[otel.metrics_exporter.otlp-http]',
        'endpoint = "http://127.0.0.1:4318/v1/metrics"',
        'protocol = "binary"',
        '',
      ].join('\n'),
    );
  });

  it('disables prompt text at the source under redaction', () => {
    expect(renderCodexOtelSection(HTTP, true)).toContain('log_user_prompt = false');
  });

  it('uses the bare endpoint for OTLP/gRPC', () => {
    const rendered = renderCodexOtelSection(
      { endpoint: 'http://collector:4317/', protocol: 'grpc' },
      false,
    );
    expect(rendered).toContain('[otel.exporter.otlp-grpc]');
    expect(rendered).toContain('[otel.metrics_exporter.otlp-grpc]');
    expect(rendered).toContain('endpoint = "http://collector:4317"');
  });
});

describe('computeCodexOtelConfigEdit', () => {
  it('preserves unrelated config while replacing every existing otel table', () => {
    const current = [
      'model = "gpt-5.5"',
      '',
      '[otel]',
      'log_user_prompt = true',
      '',
      '[otel.exporter.otlp-grpc]',
      'endpoint = "http://old:4317"',
      '',
      '[mcp_servers.docs]',
      'command = "docs-mcp"',
    ].join('\n');

    const result = computeCodexOtelConfigEdit(current, HTTP, false);
    expect(result).toContain('model = "gpt-5.5"');
    expect(result).toContain('[mcp_servers.docs]\ncommand = "docs-mcp"');
    expect(result).not.toContain('http://old:4317');
    expect(result).toContain('http://127.0.0.1:4318/v1/logs');
  });

  it('is idempotent', () => {
    const once = computeCodexOtelConfigEdit('model = "gpt-5.5"\n', HTTP, false);
    expect(computeCodexOtelConfigEdit(once, HTTP, false)).toBe(once);
  });

  it('does not consume similarly named non-otel tables', () => {
    const result = computeCodexOtelConfigEdit('[otelcol]\nendpoint = "keep"\n', HTTP, false);
    expect(result).toContain('[otelcol]\nendpoint = "keep"');
  });
});
