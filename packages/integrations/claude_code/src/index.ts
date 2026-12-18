import os from 'node:os';
import path from 'node:path';
import {
  type ContributeContext,
  defineIntegration,
  getBinaryVersion,
  type IntegrationContext,
  isJSONObject,
  mergeJSONSettings,
  pathExists,
  type ProbeResult,
  quotedString,
  which,
} from '@noemata/integration-sdk';
import type { ClaudeCodeSettings } from './settings.ts';
import {
  redactedEventLogStatements,
  redactedSpanEventStatements,
  redactedSpanStatements,
  redactedTranscriptStatements,
} from './redact_content.ts';
import { claudeIdentityStatements, readClaudeIdentity } from './claude_identity.ts';
import { claudeManagedSources } from './claude_managed_settings.ts';

/** Service name the Claude Desktop app stamps on its native OTLP telemetry. */
const DESKTOP_SERVICE_NAME = 'claude-code-desktop';
/** Service name used for every Claude Code signal. */
const CANONICAL_SERVICE_NAME = 'claude-code';
/** Scope Claude Code stamps on its native OTLP event logs. */
const EVENTS_SCOPE_NAME = 'com.anthropic.claude_code.events';
/**
 * Scope assigned to transcript records read by the filelog receiver.
 */
const TRANSCRIPT_SCOPE_NAME = 'com.anthropic.claude_code.transcript';

/**
 * Rewrites Claude Desktop resource attributes in this order: set
 * `claude.surface`, move the app version to `claude.app.version`, remove
 * `service.version`, and set `service.name` to `claude-code`. Each statement
 * matches the original service name. Set `service.name` last.
 * Applied to metrics, logs, and traces.
 */
const SERVICE_NAME_REWRITE_STATEMENTS = [
  `set(resource.attributes["claude.surface"], "desktop") where resource.attributes["service.name"] == "${DESKTOP_SERVICE_NAME}"`,
  `set(resource.attributes["claude.app.version"], resource.attributes["service.version"]) where resource.attributes["service.name"] == "${DESKTOP_SERVICE_NAME}"`,
  `delete_key(resource.attributes, "service.version") where resource.attributes["service.name"] == "${DESKTOP_SERVICE_NAME}"`,
  `set(resource.attributes["service.name"], "${CANONICAL_SERVICE_NAME}") where resource.attributes["service.name"] == "${DESKTOP_SERVICE_NAME}"`,
];

/**
 * Copies the native `event.name` attribute to the LogRecord's `event_name` field.
 */
const EVENT_NAME_LIFT_STATEMENTS = [
  `set(log.event_name, log.attributes["event.name"]) where instrumentation_scope.name == "${EVENTS_SCOPE_NAME}" and log.attributes["event.name"] != nil`,
];

/**
 * Maps alternate Claude Code identity attributes to shared keys across events,
 * spans and metrics. Live records use the same values under these alternate
 * names. The aliases are added to native telemetry; source attributes remain.
 */
const IDENTITY_ALIASES: ReadonlyArray<[from: string, to: string]> = [
  ['agent_type', 'agent.name'],
  ['subagent_type', 'agent.name'],
  ['server_name', 'mcp_server.name'],
  ['skill_name', 'skill.name'],
];

/**
 * Adds identity aliases to Claude Code records in the shared logs pipeline.
 * The scope guard leaves other tenants' log records unchanged.
 */
const IDENTITY_ALIAS_LOG_STATEMENTS = IDENTITY_ALIASES.map(
  ([from, to]) =>
    `set(log.attributes["${to}"], log.attributes["${from}"]) where instrumentation_scope.name == "${EVENTS_SCOPE_NAME}" and log.attributes["${from}"] != nil`,
);

/**
 * Adds identity aliases to spans whose resource has the rewritten service
 * name. Resource statements rewrite desktop's service name before the span
 * statements run. The span guard then matches desktop records.
 */
const IDENTITY_ALIAS_SPAN_STATEMENTS = IDENTITY_ALIASES.map(
  ([from, to]) =>
    `set(span.attributes["${to}"], span.attributes["${from}"]) where resource.attributes["service.name"] == "${CANONICAL_SERVICE_NAME}" and span.attributes["${from}"] != nil`,
);

/**
 * Renames transcript JSONL fields that share concepts with native Claude Code
 * attributes. Transcript-only fields retain their JSONL names.
 */
const TRANSCRIPT_KEY_RENAMES: ReadonlyArray<[from: string, to: string]> = [
  ['sessionId', 'session.id'],
  ['requestId', 'request_id'],
  ['promptId', 'prompt.id'],
  ['version', 'app.version'],
  ['entrypoint', 'app.entrypoint'],
  ['toolUseID', 'tool_use_id'],
  ['retryAttempt', 'attempt'],
  ['apiErrorStatus', 'status_code'],
];

/**
 * Normalizes records in the dedicated `logs/claude_code` pipeline. OTTL `set`
 * and `delete_key` ignore missing values. The statements need no presence guards.
 */
const TRANSCRIPT_NORMALIZE_STATEMENTS = [
  ...TRANSCRIPT_KEY_RENAMES.flatMap(([from, to]) => [
    `set(log.attributes["${to}"], log.attributes["${from}"])`,
    `delete_key(log.attributes, "${from}")`,
  ]),
  // Copies the model from nested `message` data to the top-level `model` key.
  'set(log.attributes["model"], log.attributes["message"]["model"])',
  `set(log.event_name, Concat(["transcript.", log.attributes["type"]], "")) where log.attributes["type"] != nil`,
  `set(instrumentation_scope.name, "${TRANSCRIPT_SCOPE_NAME}")`,
];

interface ClaudeCodeMeta {
  binaryPath?: string;
  version?: string;
  settingsPath: string;
  desktopAppPath?: string;
}

export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<ClaudeCodeMeta>> {
    const [binaryPath, desktopAppPath] = await Promise.all([
      which('claude'),
      detectClaudeDesktop(ctx),
    ]);
    if (!binaryPath && !desktopAppPath) {
      return { available: false };
    }
    const version = binaryPath ? await getBinaryVersion('claude') : undefined;
    const detail = [
      binaryPath ? `binary at ${binaryPath}${version ? ` v${version}` : ''}` : undefined,
      desktopAppPath ? `desktop app at ${desktopAppPath}` : undefined,
    ]
      .filter(Boolean)
      .join(', ');
    return {
      available: true,
      detail,
      meta: {
        binaryPath,
        version,
        settingsPath: path.join(ctx.home, '.claude', 'settings.json'),
        desktopAppPath,
      },
    };
  },

  async contribute(probe, ctx: ContributeContext<ClaudeCodeSettings>) {
    const meta: ClaudeCodeMeta = probe.meta ?? {
      settingsPath: path.join(ctx.home, '.claude', 'settings.json'),
    };
    // The native OTLP stream is metadata-only by default. We open the content
    // gates so the dashboards can show prompt + tool detail. `redact_content`
    // guarantees no conversation content is stored — enforced in the collector
    // (see `redact_content.ts`), because Claude Code's own gates cannot
    // separate tool *names* from tool *inputs*. Default is false → gates on.
    const redactContent = ctx.settings.redact_content ?? false;

    // Always propose the edit. If the current file already has exactly these
    // values the compute function will return content equal to the current
    // and the apply step will filter it as a no-op.
    const envPatch: Record<string, string> = {
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_PROTOCOL: ctx.otlp.protocol,
      OTEL_EXPORTER_OTLP_ENDPOINT: ctx.otlp.endpoint,
      OTEL_METRIC_EXPORT_INTERVAL: '10000',
      // Add the CLI version, launch surface, and Git repository to metrics (all
      // off by default upstream) so dashboards can segment by them.
      OTEL_METRICS_INCLUDE_VERSION: '1',
      OTEL_METRICS_INCLUDE_ENTRYPOINT: '1',
      OTEL_METRICS_INCLUDE_REPOSITORY: '1',
      // Propagate the model-request traceparent through a custom
      // ANTHROPIC_BASE_URL proxy. No-op when Claude Code talks to the API
      // directly, so it's safe to always set.
      CLAUDE_CODE_PROPAGATE_TRACEPARENT: '1',
    };

    // The beta flag turns on Claude Code's OTel trace SDK; without
    // OTEL_TRACES_EXPORTER set, the SDK initialises but no exporter is wired.
    // Set both together. The desktop app always embeds a recent (>= 2.1)
    // Claude Code, so enable traces whenever it is present even if no CLI
    // binary was found to version-check.
    const tracesSupported =
      Boolean(meta.desktopAppPath) || (!!meta.version && isAtLeast(meta.version, 2, 1));
    if (tracesSupported) {
      envPatch.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA = '1';
      envPatch.OTEL_TRACES_EXPORTER = 'otlp';
    }

    // Tool details stay on even under redaction: this gate carries the custom
    // skill, subagent, MCP server and plugin *names* as well as the tool input,
    // and redaction keeps the names. The collector strips what it must.
    envPatch.OTEL_LOG_TOOL_DETAILS = '1';

    // Prompts are the one gate that costs no metadata when closed — the
    // hashes, lengths and counts are emitted either way — so redaction closes
    // it at the source rather than shipping ~100 MiB/day of prompt and
    // response text only for the collector to drop it. `'0'` rather than a
    // deleted key: an absent key falls back to the ambient environment, where
    // a shell export would quietly re-open the gate, and Claude Code reads
    // only `1`/`true`/`yes`/`on` as on. The install omits any variable it
    // doesn't manage, since it keeps no record of which values it wrote and
    // cannot tell its own leftovers from a deliberate setting. The one
    // exception is `OTEL_SERVICE_NAME` (see `withoutInheritedServiceName`).
    envPatch.OTEL_LOG_USER_PROMPTS = redactContent ? '0' : '1';
    if (redactContent) {
      // Upstream this one is tri-state and falls back to OTEL_LOG_USER_PROMPTS
      // when unset, so redaction would already hold — but only until something
      // else sets it. Pin it.
      envPatch.OTEL_LOG_ASSISTANT_RESPONSES = '0';
      // Raw API bodies can be routed to a directory (`file:<dir>`) instead of
      // the telemetry stream, which no collector transform can reach. The
      // source is the only place this one can be closed.
      envPatch.OTEL_LOG_RAW_API_BODIES = '0';
    }

    if (tracesSupported) {
      // Tool input/output content is emitted as span events, so this gate is
      // meaningful only when traces are exported.
      envPatch.OTEL_LOG_TOOL_CONTENT = redactContent ? '0' : '1';
      // Detailed tracing (the `claude_code.hook` span, system-prompt/tool
      // definition events, and the prompt/response content on interaction,
      // llm_request and tool spans). BOTH vars are required — the flag alone
      // is inert — and enabling them REROUTES logs and traces: Claude Code
      // then exports both signals only to `${BETA_TRACING_ENDPOINT}/v1/…` as
      // OTLP http/json, ignoring OTEL_{LOGS,TRACES}_EXPORTER and
      // OTEL_EXPORTER_OTLP_ENDPOINT. Pointing it at the same collector keeps
      // the stream whole; metrics are unaffected and still follow the OTEL_*
      // vars above. The exporters append the signal path, so the base URL must
      // not carry a trailing slash.
      //
      // On under redaction as well: it is what produces the hook spans and the
      // system-prompt/tool hashes, and the content it adds (`tools`,
      // `hook_definitions`) is stripped by the collector allowlist. The
      // reroute keeps that stream pointed at the same transform.
      envPatch.ENABLE_BETA_TRACING_DETAILED = '1';
      envPatch.BETA_TRACING_ENDPOINT = ctx.otlp.endpoint.replace(/\/+$/, '');
    }

    const identity = await readClaudeIdentity(
      ctx.home,
      claudeManagedSources(ctx.platform, currentUsername()),
      ctx.logger,
    );

    return {
      collector: {
        receivers: {
          'file_log/claude_code': {
            // The collector expands `${env:HOME}` at startup so the committed
            // YAML stays portable across developer machines. Detection still
            // verifies the binary on the local host, but the path is emitted
            // as a template rather than the absolute path baked in.
            //
            // That makes this path late-bound while the identity stamped on the
            // transcript pipeline is read from `ctx.home` when the collector config
            // is written. The two assume one user: a collector started under a
            // different HOME would tail that account's transcripts and stamp this
            // one's identity on them. `noemata compose up` writes the config and spawns the collector in the same
            // process, so they only diverge if the collector is run separately
            // under another account.
            include: ['${env:HOME}/.claude/projects/*/*.jsonl'],
            start_at: 'end',
            // Tool results can exceed filelog's 1 MiB default. Keep a bounded
            // limit with headroom over the largest records observed in practice.
            max_log_size: '4MiB',
            // A JSONL record is complete only after its newline. Flushing an
            // actively written final line would feed partial JSON to the parser.
            force_flush_period: '0s',
            // Tag every entry with a stable service.name on the resource so it
            // lands in ClickHouse's ServiceName column. Without this the column
            // is empty and the log is hard to segment from other log sources.
            resource: {
              'service.name': 'claude-code',
            },
            operators: [
              { type: 'json_parser' },
              {
                // Not every Claude Code transcript entry carries a `timestamp`
                // (summary records, snapshot entries, etc.). Guard the parser
                // with `if` so the missing-field case is skipped silently
                // instead of surfacing as `Failed to process entry` errors.
                type: 'time_parser',
                if: 'attributes?.timestamp != nil',
                parse_from: 'attributes.timestamp',
                layout_type: 'gotime',
                layout: quotedString('2006-01-02T15:04:05.000Z'),
              },
            ],
          },
        },
        pipelines: {
          logs: {
            receivers: ['file_log/claude_code'],
            processors: ['transform/claude_code_transcript'],
          },
        },
        // The desktop app pushes native OTLP under `claude-code-desktop` on the
        // shared `otlp` receiver (which this integration doesn't own), so
        // normalize the service name with a transform spliced into the base
        // metrics/logs/traces pipelines rather than the filelog one.
        processors: {
          'transform/claude_code': {
            // Without redaction these statements only normalize, and they run on
            // the SHARED base pipelines — so a statement error must NOT drop
            // co-tenant telemetry batched alongside them. `ignore` lets data
            // through un-normalized AND logs the error (unlike `silent`), so a
            // real failure is still visible in collector logs.
            //
            // Under redaction the trade reverses: `ignore` would let a record
            // whose allowlist statement errored reach the exporter with its
            // content intact, which is the one outcome redaction must not have.
            // `propagate` drops the batch instead — losing co-tenant telemetry is
            // the acceptable failure, storing content is not.
            error_mode: redactContent ? 'propagate' : 'ignore',
            metric_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
            ],
            log_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
              {
                context: 'log',
                // Redaction runs last: it allowlists what the statements above
                // have finished shaping, including the aliases they just added.
                statements: [
                  ...EVENT_NAME_LIFT_STATEMENTS,
                  ...IDENTITY_ALIAS_LOG_STATEMENTS,
                  ...(redactContent ? redactedEventLogStatements(EVENTS_SCOPE_NAME) : []),
                ],
              },
            ],
            // Resource first: the span statements read the *rewritten*
            // `service.name`, so desktop spans are guarded in too.
            trace_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
              {
                context: 'span',
                statements: [
                  ...IDENTITY_ALIAS_SPAN_STATEMENTS,
                  ...(redactContent ? redactedSpanStatements(CANONICAL_SERVICE_NAME) : []),
                ],
              },
              ...(redactContent
                ? [
                    {
                      context: 'spanevent',
                      statements: redactedSpanEventStatements(CANONICAL_SERVICE_NAME),
                    },
                  ]
                : []),
            ],
          },
          'transform/claude_code_transcript': {
            // Dedicated to the filelog pipeline (transcript records only), so the
            // only batch `propagate` can drop is Claude Code's own — the right
            // trade once an allowlist here is what keeps content out of the
            // database. Without redaction there is nothing to fail closed for,
            // and `ignore` keeps un-normalized records flowing while still
            // logging the error.
            error_mode: redactContent ? 'propagate' : 'ignore',
            log_statements: [
              {
                context: 'log',
                statements: [
                  ...TRANSCRIPT_NORMALIZE_STATEMENTS,
                  ...claudeIdentityStatements(identity),
                  ...(redactContent ? redactedTranscriptStatements() : []),
                ],
              },
            ],
          },
        },
        basePipelineProcessors: {
          metrics: ['transform/claude_code'],
          logs: ['transform/claude_code'],
          traces: ['transform/claude_code'],
        },
      },
      fileEdits: [
        {
          path: meta.settingsPath,
          description: 'Point Claude Code native OTLP telemetry at noemata',
          compute: (current) =>
            mergeJSONSettings(current, (base) => ({
              ...base,
              env: { ...withoutInheritedServiceName(base.env), ...envPatch },
            })),
        },
      ],
    };
  },
});

/**
 * Removes the earlier integration's `claude-code` value from settings `env`.
 * Claude Code adds those settings to every command's environment, while
 * Claude Code reports `service.name = claude-code` without the variable. Other
 * `OTEL_SERVICE_NAME` values remain user settings.
 */
function withoutInheritedServiceName(env: unknown): Record<string, unknown> {
  if (!isJSONObject(env)) {
    return {};
  }
  const { OTEL_SERVICE_NAME: serviceName, ...rest } = env;
  return serviceName === CANONICAL_SERVICE_NAME ? rest : env;
}

function isAtLeast(version: string, major: number, minor: number): boolean {
  const [maj, min] = version.split('.').map(Number);
  if (Number.isNaN(maj) || Number.isNaN(min)) return false;
  return maj > major || (maj === major && min >= minor);
}

/** The OS account name, or `''` when the system reports none. */
function currentUsername(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}

/**
 * Returns the Claude Desktop app path when the app is installed on macOS.
 */
async function detectClaudeDesktop(ctx: IntegrationContext): Promise<string | undefined> {
  if (ctx.platform !== 'darwin') {
    return undefined;
  }
  const candidates = [
    '/Applications/Claude.app',
    path.join(ctx.home, 'Applications', 'Claude.app'),
  ];
  const present = await Promise.all(candidates.map((candidate) => pathExists(candidate)));
  const index = present.findIndex(Boolean);
  return index === -1 ? undefined : candidates[index];
}
