/**
 * Applies `codex.redact_content` to Codex telemetry in the collector.
 * Exact-key allowlists retain approved metadata and drop content, so an
 * attribute or payload field from a later Codex release is dropped until it is
 * listed here.
 */

import type yaml from 'yaml';
import { quotedString } from '@noemata/integration-sdk';

/** An OTTL statement is either a plain string or a pinned YAML scalar. */
export type OTTLStatement = string | yaml.Scalar<string>;

/** Identity attributes retained on native events, spans, and transcripts. */
const SHARED_KEYS = [
  'conversation.id',
  'organization.id',
  'session.id',
  'user.account_id',
  'user.email',
  'user.id',
];

/** Approved native event and span attributes beyond the shared keys. */
const KEPT_NATIVE_KEYS = [
  'agent_name',
  'app.version',
  'approval_policy',
  'attempt',
  'auth.connection_reused',
  'auth.mode',
  'auth_mode',
  'cache_write_token_count',
  'cached_token_count',
  'call_id',
  'decision',
  'duration_ms',
  'endpoint',
  'event.kind',
  'event.name',
  'event.timestamp',
  'http.response.status_code',
  'input_token_count',
  'mcp_server',
  'mcp_server_origin',
  'mcp_servers',
  'model',
  'model_reasoning_effort',
  'originator',
  'outcome',
  'output_token_count',
  'output_truncated',
  'prompt_length',
  'provider_name',
  'reasoning_effort',
  'reasoning_summary',
  'reasoning_token_count',
  'sandbox_policy',
  'service_tier',
  'skill.invocation_type',
  'skill.name',
  'skill.scope',
  'slug',
  'source',
  'startup.phase',
  'startup.status',
  'success',
  'terminal.type',
  'tool_name',
  'tool_namespace',
  'tool_result_seq',
  'tool_token_count',
  'ttft_ms',
  'turn.id',
];

/** Approved top-level transcript attributes beyond the shared keys. */
const KEPT_TRANSCRIPT_KEYS = [
  'id',
  'log.file.name',
  'ordinal',
  'payload',
  'timestamp',
  'type',
  'updated_at',
];

/** Approved fields of a transcript record's `payload`. */
const KEPT_PAYLOAD_KEYS = [
  'approval_policy',
  'approvals_reviewer',
  'call_id',
  'cli_version',
  'collaboration_mode',
  'completed_at',
  'completed_at_ms',
  'context_window',
  'cwd',
  'duration_ms',
  'effort',
  'forked_from_id',
  'git',
  'id',
  'info',
  'internal_chat_message_metadata_passthrough',
  'item',
  'model',
  'model_context_window',
  'model_provider',
  'name',
  'namespace',
  'originator',
  'parent_thread_id',
  'personality',
  'phase',
  'rate_limits',
  'reason',
  'response_id',
  'role',
  'root_turn_id',
  'sandbox_policy',
  'session_id',
  'source',
  'started_at',
  'started_at_ms',
  'status',
  'thread_id',
  'thread_source',
  'thread_token_usage',
  'time_to_first_token_ms',
  'turn_id',
  'turn_token_usage',
  'type',
  'usage',
  'window_number',
];

/**
 * Approved fields of the objects inside `payload`. Each listed object also
 * holds content or a credential-bearing field in some record type, such as
 * `item.command`, `collaboration_mode.settings`, and `git.repository_url`.
 */
const KEPT_NESTED_PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
  collaboration_mode: ['mode'],
  git: ['branch', 'commit_hash'],
  info: ['last_token_usage', 'model_context_window', 'total_token_usage'],
  internal_chat_message_metadata_passthrough: ['content_item_kinds', 'turn_id'],
  item: [
    'cwd',
    'duration',
    'durationMs',
    'exit_code',
    'id',
    'kind',
    'phase',
    'readOnlyHint',
    'server',
    'source',
    'status',
    'tool',
    'type',
  ],
  rate_limits: [
    'credits',
    'limit_id',
    'plan_type',
    'primary',
    'rate_limit_reached_type',
    'secondary',
  ],
  sandbox_policy: ['network_access', 'type'],
  usage: [
    'cache_write_input_tokens',
    'cached_input_tokens',
    'input_tokens',
    'output_tokens',
    'reasoning_output_tokens',
    'total_tokens',
  ],
};

/**
 * Attributes and payload fields the pack reads that hold content. The tests
 * require every field the pack reads to appear in an allowlist or here.
 */
export const KNOWN_CONTENT_KEYS = [
  'arguments',
  'content',
  'dynamic_tools',
  'error.message',
  'git.repository_url',
  'input',
  'item.action',
  'item.changes',
  'item.command',
  'output',
  'output.content',
  'summary',
  'thread_name',
];

const PAYLOAD = 'log.attributes["payload"]';

/** Builds a quoted `keep_keys` statement for the map at an OTTL path. */
function keepKeys(target: string, keys: readonly string[], guard: string | null) {
  const list = [...keys]
    .sort()
    .map((key) => `"${key}"`)
    .join(', ');
  const statement = `keep_keys(${target}, [${list}])`;
  return quotedString(guard ? `${statement} where ${guard}` : statement);
}

/** Applies the allowlist to native log records of `serviceName` and clears their bodies. */
export function redactedNativeLogStatements(serviceName: string): OTTLStatement[] {
  const guard = `resource.attributes["service.name"] == "${serviceName}"`;
  return [
    keepKeys('log.attributes', [...SHARED_KEYS, ...KEPT_NATIVE_KEYS], guard),
    `set(log.body, "") where ${guard}`,
  ];
}

/** Applies the allowlist to spans of `serviceName` and clears their status messages. */
export function redactedSpanStatements(serviceName: string): OTTLStatement[] {
  const guard = `resource.attributes["service.name"] == "${serviceName}"`;
  return [
    keepKeys('span.attributes', [...SHARED_KEYS, ...KEPT_NATIVE_KEYS], guard),
    `set(span.status.message, "") where ${guard}`,
  ];
}

/** Applies the allowlist to span events of `serviceName`. */
export function redactedSpanEventStatements(serviceName: string): OTTLStatement[] {
  return [
    keepKeys(
      'spanevent.attributes',
      [...SHARED_KEYS, ...KEPT_NATIVE_KEYS],
      `resource.attributes["service.name"] == "${serviceName}"`,
    ),
  ];
}

/**
 * Applies the allowlists to rollout and session-index records and clears the
 * raw JSONL line. A `payload` or nested value that is not an object where one
 * is expected is removed, because `keep_keys` cannot filter it.
 */
export function redactedTranscriptStatements(): OTTLStatement[] {
  return [
    keepKeys('log.attributes', [...SHARED_KEYS, ...KEPT_TRANSCRIPT_KEYS], null),
    `delete_key(log.attributes, "payload") where not IsMap(${PAYLOAD})`,
    keepKeys(PAYLOAD, KEPT_PAYLOAD_KEYS, `IsMap(${PAYLOAD})`),
    // `source` is a string for a primary thread and an object for a sub-agent.
    `delete_key(${PAYLOAD}, "source") where IsMap(${PAYLOAD}) and IsMap(${PAYLOAD}["source"])`,
    ...Object.entries(KEPT_NESTED_PAYLOAD_KEYS).flatMap(([field, keys]) => [
      `delete_key(${PAYLOAD}, "${field}") where IsMap(${PAYLOAD}) and not IsMap(${PAYLOAD}["${field}"])`,
      keepKeys(
        `${PAYLOAD}["${field}"]`,
        keys,
        `IsMap(${PAYLOAD}) and IsMap(${PAYLOAD}["${field}"])`,
      ),
    ]),
    'set(log.body, "")',
  ];
}
