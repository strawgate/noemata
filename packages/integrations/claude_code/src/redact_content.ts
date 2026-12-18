/**
 * Applies `claude_code.redact_content` to Claude Code telemetry in the
 * collector. Exact-key allowlists retain approved metadata and drop content;
 * new attributes remain excluded until they are classified. The source gates
 * that also remove useful metadata are handled in `claude_code.ts`.
 *
 * Redaction is enforceable only when the project manages the collector.
 * `redactionUnenforceableWarning` reports the external-collector case.
 */

import type yaml from 'yaml';
import { quotedString } from '@noemata/integration-sdk';

/** Identity, host, and harness attributes retained on every stream. */
const SHARED_IDENTITY_KEYS = [
  'app.entrypoint',
  'app.version',
  'claude.app.version',
  'claude.deployment_mode',
  'claude.surface',
  'eval.case_id',
  'eval.effort',
  'eval.harness',
  'eval.model',
  'eval.question_id',
  'eval.run_id',
  'eval.surface',
  'eval.thinking',
  'host.arch',
  'host.name',
  'organization.id',
  'os.type',
  'os.version',
  'process.owner',
  'service.name',
  'service.version',
  'session.id',
  'session_id',
  'terminal.type',
  'user.account_id',
  'user.account_uuid',
  'user.email',
  'user.id',
  'vcs.owner.name',
  'vcs.repository.name',
];

/** Approved native event attributes beyond the shared identity keys. */
const KEPT_EVENT_KEYS = [
  'action',
  'agent.name',
  'agent_id',
  'agent.source',
  'agent_path_count',
  'agent_type',
  'artifacts_deleted',
  'attempt',
  'auth_method',
  'cache_creation_1h_tokens',
  'cache_creation_5m_tokens',
  'cache_creation_tokens',
  'cache_miss_cause',
  'cache_outcome',
  'cache_read_tokens',
  'category',
  'client_request_id',
  'command_name',
  'command_path_count',
  'command_source',
  'cost_usd',
  'cost_usd_micros',
  'decision',
  'decision_source',
  'decision_type',
  'duration_ms',
  'effort',
  'enabled_via',
  'error_category',
  'error_code',
  'error_count',
  'error_type',
  'event.name',
  'event.sequence',
  'event.timestamp',
  'files_past_cutoff',
  'files_retained_fresh',
  'final_model',
  'from_mode',
  'has_hooks',
  'has_mcp',
  'hook_event',
  'hook_matcher',
  'hook_name',
  'hook_source',
  'hook_type',
  'host_owned_mcp',
  'input_tokens',
  'install.trigger',
  'invocation_trigger',
  'is_async',
  'is_built_in',
  'is_plugin',
  'managed_only',
  'marketplace.is_official',
  'marketplace.name',
  'mcp_server.name',
  'mcp_server_name',
  'mcp_server_scope',
  'mcp_tool.name',
  'mcp_tool_name',
  'mention_type',
  'message.uuid',
  'mode',
  'model',
  'model_swapped',
  'num_blocking',
  'num_cancelled',
  'num_hooks',
  'num_non_blocking_error',
  'num_success',
  'output_tokens',
  'period_days',
  'plugin.name',
  'plugin.scope',
  'plugin.version',
  'plugin_id_hash',
  'post_tokens',
  'pre_tokens',
  'precompute_reuse',
  'prompt.id',
  'prompt_length',
  'query_source',
  'request_id',
  'response_length',
  'result',
  'safe_mode',
  'server_fallback_hop',
  'server_name',
  'server_scope',
  'session_files_deleted',
  'skill.kind',
  'skill.name',
  'skill.source',
  'skill_name',
  'skill_path_count',
  'source',
  'speed',
  'status',
  'status_code',
  'stop_reason',
  'subagent_type',
  'success',
  'system_prompt_hash',
  'system_prompt_length',
  'system_prompt_truncated',
  'to_mode',
  'tool_hash',
  'tool_input_hash',
  'tool_input_size_bytes',
  'tool_name',
  'tool_result_size_bytes',
  'tool_source',
  'tool_truncated',
  'tool_use_id',
  'total_attempts',
  'total_duration_ms',
  'total_retry_duration_ms',
  'total_tokens',
  'total_tool_uses',
  'transcripts_deleted',
  'transport_type',
  'trigger',
  'used_default',
];

/**
 * Span and span-event attributes kept beyond the shared identity keys. Excluded
 * by omission are `user_prompt`, `new_context`, `system_reminders`,
 * `system_prompt_preview`, `user_system_prompt`, `tools`,
 * `response.model_output`, `tool_input`, `hook_definitions` and the tool-input
 * echoes `full_command` / `file_path`.
 */
const KEPT_SPAN_KEYS = [
  'agent.name',
  'agent_id',
  'agent_type',
  'attempt',
  'cache_creation_tokens',
  'cache_read_tokens',
  'client_request_id',
  'content_original_length',
  'content_truncated',
  'decision',
  'duration_ms',
  'gen_ai.agent.id',
  'gen_ai.agent.name',
  'gen_ai.conversation.id',
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.request.attempt',
  'gen_ai.request.choice.count',
  'gen_ai.request.max_tokens',
  'gen_ai.request.model',
  'gen_ai.request.seed',
  'gen_ai.request.temperature',
  'gen_ai.request.top_p',
  'gen_ai.response.finish_reasons',
  'gen_ai.response.id',
  'gen_ai.response.model',
  'gen_ai.system',
  'gen_ai.tool.call.id',
  'gen_ai.tool.name',
  'gen_ai.tool.type',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
  'hook_event',
  'hook_name',
  'input_tokens',
  'interaction.duration_ms',
  'interaction.sequence',
  'llm_request.context',
  'mcp_server.name',
  'mcp_server_name',
  'mcp_tool.name',
  'mcp_tool_name',
  'model',
  'new_context_message_count',
  'new_context_original_length',
  'new_context_truncated',
  'num_blocking',
  'num_cancelled',
  'num_hooks',
  'num_non_blocking_error',
  'num_success',
  'output_tokens',
  'parent_agent_id',
  'plugin.name',
  'query_source',
  'request_id',
  'response.has_tool_call',
  'response.model_output_original_length',
  'response.model_output_truncated',
  'skill.name',
  'skill_name',
  'source',
  'span.type',
  'speed',
  'status_code',
  'stop_reason',
  'subagent_type',
  'success',
  'system_prompt_hash',
  'system_prompt_length',
  'system_reminders_count',
  'system_reminders_original_length',
  'system_reminders_truncated',
  'tool_name',
  'tool_use_id',
  'tools_count',
  'ttft_ms',
  'user_prompt_length',
  'user_system_prompt_original_length',
  'user_system_prompt_truncated',
];

/** Approved transcript attributes beyond the shared identity keys. */
const KEPT_TRANSCRIPT_KEYS = [
  'attempt',
  'attributionMcpServer',
  'attributionMcpTool',
  'attributionSkill',
  'bridgeSessionId',
  'cwd',
  'durationMs',
  'effort',
  'frameUrl',
  'gitBranch',
  'hasOutput',
  'hookCount',
  'interruptedByShutdown',
  'isAbortedMidStream',
  'isApiErrorMessage',
  'isCompactSummary',
  'isMeta',
  'isSidechain',
  'isSnapshotUpdate',
  'isVisibleInTranscriptOnly',
  'lastSequenceNum',
  'leafUuid',
  'level',
  'log.file.name',
  'logicalParentUuid',
  'maxRetries',
  'message.id',
  'messageCount',
  'messageId',
  'mode',
  'model',
  'operation',
  'origin',
  'ownerAccountUuid',
  'ownerOrganizationUuid',
  'parentUuid',
  'permissionMode',
  'prNumber',
  'prRepository',
  'prUrl',
  'preventedContinuation',
  'prompt.id',
  'promptSource',
  'request_id',
  'retryInMs',
  'role',
  'slug',
  'snapshotMessageId',
  'source',
  'sourceToolAssistantUUID',
  'sourceToolUseID',
  'status_code',
  'stopReason',
  'stop_reason',
  'subtype',
  'timestamp',
  'toolDenialKind',
  'tool_use_id',
  'type',
  'usage.cache_creation_input_tokens',
  'usage.cache_read_input_tokens',
  'usage.input_tokens',
  'usage.output_tokens',
  'userType',
  'uuid',
];

/** Content attributes excluded by the collector allowlists. Tests verify that
 * every recognized attribute appears in an allowlist or in this list.
 */
export const KNOWN_CONTENT_KEYS = [
  'aiTitle',
  'attachment',
  'backup',
  'bash_command',
  'classifierMetaLines',
  'compactMetadata',
  'content',
  'customTitle',
  'diff',
  'error',
  'file_path',
  'full_command',
  'hookAdditionalContext',
  'hookErrors',
  'hookInfos',
  'hook_definitions',
  'lastPrompt',
  'message',
  'new_context',
  'output',
  'path',
  'prompt',
  'response',
  'response.model_output',
  'snapshot',
  'system_prompt',
  'system_prompt_preview',
  'system_reminders',
  'title',
  'tool',
  'toolUseResult',
  'tool_input',
  'tool_parameters',
  'tools',
  'trackingPath',
  'user_prompt',
  'user_system_prompt',
];

/** Fields of the `tool_parameters` JSON string copied to attributes before the allowlist runs. */
const TOOL_PARAMETER_LIFTS: ReadonlyArray<[to: string, field: string]> = [
  ['mcp_server.name', 'mcp_server_name'],
  ['mcp_tool.name', 'mcp_tool_name'],
];

/**
 * Copies one string field out of `tool_parameters`. The value is matched as
 * text because `ParseJSON` fails on a truncated string, and a failed statement
 * drops the batch under redaction.
 */
function toolParameterLift(to: string, field: string, scope: string): OTTLStatement {
  const pattern = JSON.stringify(`"${field}"\\s*:\\s*"(?P<name>[^"]+)"`);
  const source = 'log.attributes["tool_parameters"]';
  return quotedString(
    `set(log.attributes["${to}"], ExtractPatterns(${source}, ${pattern})["name"]) ` +
      `where ${scope} and IsString(${source}) and IsMatch(${source}, ${pattern})`,
  );
}

/** Message metadata copied to top-level attributes before the allowlist runs. */
const TRANSCRIPT_MESSAGE_LIFTS: ReadonlyArray<[to: string, from: readonly string[]]> = [
  ['role', ['message', 'role']],
  ['stop_reason', ['message', 'stop_reason']],
  ['message.id', ['message', 'id']],
  ['usage.input_tokens', ['message', 'usage', 'input_tokens']],
  ['usage.output_tokens', ['message', 'usage', 'output_tokens']],
  ['usage.cache_read_input_tokens', ['message', 'usage', 'cache_read_input_tokens']],
  ['usage.cache_creation_input_tokens', ['message', 'usage', 'cache_creation_input_tokens']],
];

/**
 * Builds a quoted `keep_keys` statement from exact names to exclude unreviewed
 * attributes of records in the given OTTL context.
 */
function keepKeys(
  context: 'log' | 'span' | 'spanevent',
  keys: readonly string[],
  guard: string | null,
): yaml.Scalar<string> {
  const list = [...new Set([...SHARED_IDENTITY_KEYS, ...keys])]
    .sort()
    .map((key) => `"${key}"`)
    .join(', ');
  const statement = `keep_keys(${context}.attributes, [${list}])`;
  return quotedString(guard ? `${statement} ${guard}` : statement);
}

/** An OTTL statement is either a plain string or a pinned YAML scalar. */
export type OTTLStatement = string | yaml.Scalar<string>;

/**
 * Builds transcript log statements that lift message metadata and clear the
 * raw JSONL body.
 */
export function redactedTranscriptStatements(): OTTLStatement[] {
  return [
    ...TRANSCRIPT_MESSAGE_LIFTS.map(
      ([to, from]) =>
        `set(log.attributes["${to}"], log.attributes${from.map((segment) => `["${segment}"]`).join('')})`,
    ),
    keepKeys('log', KEPT_TRANSCRIPT_KEYS, null),
    // The raw JSONL line, which holds every field the allowlist just dropped.
    'set(log.body, "")',
  ];
}

/**
 * Builds allowlist statements scoped to Claude Code events in the shared log
 * pipeline.
 */
export function redactedEventLogStatements(scopeName: string): OTTLStatement[] {
  const scope = `instrumentation_scope.name == "${scopeName}"`;
  const guard = `where ${scope}`;
  return [
    ...TOOL_PARAMETER_LIFTS.map(([to, field]) => toolParameterLift(to, field, scope)),
    // The session ID is part of the hashed text, so equal inputs have equal
    // hashes only within one session.
    `set(log.attributes["tool_input_hash"], SHA256(Concat([log.attributes["session.id"], log.attributes["tool_input"]], ":"))) ${guard} and log.attributes["tool_input"] != nil`,
    keepKeys('log', KEPT_EVENT_KEYS, guard),
    // Today the body is just the event name (`EventName` carries it), but a
    // release that starts putting a payload there must not slip through.
    `set(log.body, "") ${guard}`,
  ];
}

/** Applies the span allowlist to records with `serviceName` and clears status messages. */
export function redactedSpanStatements(serviceName: string): OTTLStatement[] {
  const guard = `where resource.attributes["service.name"] == "${serviceName}"`;
  return [keepKeys('span', KEPT_SPAN_KEYS, guard), `set(span.status.message, "") ${guard}`];
}

/** Applies the span attribute allowlist to records with `serviceName`. */
export function redactedSpanEventStatements(serviceName: string): OTTLStatement[] {
  return [
    keepKeys(
      'spanevent',
      KEPT_SPAN_KEYS,
      `where resource.attributes["service.name"] == "${serviceName}"`,
    ),
  ];
}
