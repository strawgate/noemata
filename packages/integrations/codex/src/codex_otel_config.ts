import type { OTLPTarget } from '@noemata/integration-sdk';

const OTEL_HEADER = /^\s*\[{1,2}\s*otel\s*(?:[.\]])/;
const ANY_HEADER = /^\s*\[/;

/**
 * Renders Codex's OpenTelemetry configuration for the collector target.
 * OTLP/HTTP uses per-signal paths; OTLP/gRPC uses the base endpoint.
 * `redactContent` disables prompt text at the source.
 */
export function renderCodexOtelSection(otlp: OTLPTarget, redactContent: boolean): string {
  const lines = [
    '[otel]',
    '# Managed by `noemata compose up` — points Codex telemetry at the local collector.',
    `log_user_prompt = ${!redactContent}`,
    '',
  ];

  if (otlp.protocol === 'grpc') {
    const endpoint = trimTrailingSlash(otlp.endpoint);
    lines.push(
      '[otel.exporter.otlp-grpc]',
      `endpoint = "${endpoint}"`,
      '',
      '[otel.metrics_exporter.otlp-grpc]',
      `endpoint = "${endpoint}"`,
    );
  } else {
    const endpoint = trimTrailingSlash(otlp.endpoint);
    lines.push(
      '[otel.exporter.otlp-http]',
      `endpoint = "${endpoint}/v1/logs"`,
      'protocol = "binary"',
      '',
      '[otel.metrics_exporter.otlp-http]',
      `endpoint = "${endpoint}/v1/metrics"`,
      'protocol = "binary"',
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Replace only Codex's `[otel]` table and its subtables, preserving every
 * unrelated byte of the user's TOML before appending the managed section.
 */
export function computeCodexOtelConfigEdit(
  current: string | null,
  otlp: OTLPTarget,
  redactContent: boolean,
): string {
  const section = renderCodexOtelSection(otlp, redactContent);
  const preserved = stripOtelTables(current ?? '');
  if (preserved.trim() === '') {
    return section;
  }
  return `${preserved.replace(/\s+$/, '')}\n\n${section}`;
}

function stripOtelTables(content: string): string {
  const kept: string[] = [];
  let inOtel = false;

  for (const line of content.split('\n')) {
    if (OTEL_HEADER.test(line)) {
      inOtel = true;
      continue;
    }
    if (ANY_HEADER.test(line)) {
      inOtel = false;
    }
    if (!inOtel) {
      kept.push(line);
    }
  }

  return kept.join('\n');
}

function trimTrailingSlash(endpoint: string): string {
  return endpoint.replace(/\/+$/, '');
}
