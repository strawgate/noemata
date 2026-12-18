import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  KNOWN_CONTENT_KEYS,
  type OTTLStatement,
  redactedEventLogStatements,
  redactedSpanEventStatements,
  redactedSpanStatements,
  redactedTranscriptStatements,
} from './redact_content.ts';

const FRAMES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'frames');

/** Every `LogAttributes['x']` / `SpanAttributes['x']` key the pack reads. */
function attributeKeysReadByPack(dir: string): string[] {
  const keys = new Set<string>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'samples') {
        attributeKeysReadByPack(full).forEach((key) => keys.add(key));
      }
      continue;
    }
    if (!entry.name.endsWith('.json')) {
      continue;
    }
    for (const match of fs
      .readFileSync(full, 'utf8')
      .matchAll(/(?:Log|Span)Attributes\['([^']+)'\]/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys];
}

/** The statement text, whether it was emitted as a string or a YAML scalar. */
function text(statement: OTTLStatement): string {
  return typeof statement === 'string' ? statement : statement.value;
}

/**
 * The statements are generated as OTTL strings, so the thing worth asserting is
 * what the allowlist actually admits. Each case reads the key list back out of
 * the emitted statement and tests membership — the same decision `keep_keys`
 * makes in the collector.
 */
function keptKeys(statement: string, keys: string[]): string[] {
  const list = /keep_keys\((?:log|span|spanevent)\.attributes, \[(.+?)\]\)/.exec(statement)?.[1];
  if (!list) {
    throw new Error(`no keep_keys in: ${statement}`);
  }
  const allowed = new Set([...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]));
  return keys.filter((key) => allowed.has(key));
}

function keepStatement(statements: OTTLStatement[]): string {
  return statements.map(text).find((line) => line.startsWith('keep_keys('))!;
}

describe('redact_content', () => {
  describe('transcript stream', () => {
    const statements = redactedTranscriptStatements();

    it('keeps structure and drops every content field', () => {
      const kept = keptKeys(keepStatement(statements), [
        // structure, identity and accounting
        'type',
        'uuid',
        'parentUuid',
        'session.id',
        'session_id',
        'vcs.repository.name',
        'vcs.repository.url.full',
        'cwd',
        'gitBranch',
        'model',
        'role',
        'stop_reason',
        'message.id',
        'usage.input_tokens',
        'attributionSkill',
        'attributionMcpServer',
        'isSidechain',
        'permissionMode',
        'log.file.name',
        'durationMs',
        // structure the message graph and retry/compaction state need
        'logicalParentUuid',
        'isCompactSummary',
        'isApiErrorMessage',
        'attempt',
        'maxRetries',
        'retryInMs',
        'status_code',
        'slug',
        // content
        'message',
        'toolUseResult',
        'attachment',
        'content',
        'aiTitle',
        'customTitle',
        'title',
        'lastPrompt',
        'hookAdditionalContext',
        'hookInfos',
        'hookErrors',
        'classifierMetaLines',
        'compactMetadata',
        'snapshot',
        'backup',
        'path',
        'trackingPath',
      ]);

      expect(kept).toEqual([
        'type',
        'uuid',
        'parentUuid',
        'session.id',
        'session_id',
        'vcs.repository.name',
        'cwd',
        'gitBranch',
        'model',
        'role',
        'stop_reason',
        'message.id',
        'usage.input_tokens',
        'attributionSkill',
        'attributionMcpServer',
        'isSidechain',
        'permissionMode',
        'log.file.name',
        'durationMs',
        'logicalParentUuid',
        'isCompactSummary',
        'isApiErrorMessage',
        'attempt',
        'maxRetries',
        'retryInMs',
        'status_code',
        'slug',
      ]);
    });

    it('drops a field it has never seen', () => {
      // The point of the allowlist: the next Claude Code release can add
      // whatever it likes to the JSONL and none of it is stored.
      expect(keptKeys(keepStatement(statements), ['someFutureContentField'])).toEqual([]);
    });

    it('clears the raw JSONL body', () => {
      expect(statements.map(text)).toContain('set(log.body, "")');
    });

    it('lifts message metadata before the allowlist drops the blob', () => {
      const lines = statements.map(text);
      const keep = lines.indexOf(keepStatement(statements));
      const lift = lines.indexOf(
        'set(log.attributes["usage.input_tokens"], log.attributes["message"]["usage"]["input_tokens"])',
      );
      expect(lift).toBeGreaterThanOrEqual(0);
      expect(lift).toBeLessThan(keep);
    });
  });

  describe('native OTLP stream', () => {
    it('keeps names, ids and accounting but no prompt, response or tool content', () => {
      const kept = keptKeys(keepStatement(redactedEventLogStatements('scope.name')), [
        'skill.name',
        'agent.name',
        'agent_type',
        'mcp_server.name',
        'server_name',
        'plugin.name',
        'mcp_tool.name',
        'tool_name',
        'tool_use_id',
        'message.uuid',
        'model',
        'cost_usd',
        'duration_ms',
        'input_tokens',
        'prompt_length',
        'response_length',
        'system_prompt_hash',
        'status_code',
        'source',
        'user.email',
        'organization.id',
        'event.name',
        'prompt',
        'response',
        'system_prompt',
        'tool',
        'tool_parameters',
        'tool_input',
        'error',
        'hook_definitions',
      ]);

      expect(kept).toEqual([
        'skill.name',
        'agent.name',
        'agent_type',
        'mcp_server.name',
        'server_name',
        'plugin.name',
        'mcp_tool.name',
        'tool_name',
        'tool_use_id',
        'message.uuid',
        'model',
        'cost_usd',
        'duration_ms',
        'input_tokens',
        'prompt_length',
        'response_length',
        'system_prompt_hash',
        'status_code',
        'source',
        'user.email',
        'organization.id',
        'event.name',
      ]);
    });

    it('lifts MCP names and hashes the tool input before the allowlist runs', () => {
      const statements = redactedEventLogStatements('scope.name').map(text);
      const keep = statements.findIndex((line) => line.startsWith('keep_keys('));
      for (const key of ['mcp_server.name', 'mcp_tool.name', 'tool_input_hash']) {
        const lift = statements.findIndex((line) =>
          line.startsWith(`set(log.attributes["${key}"]`),
        );
        expect(lift, key).toBeGreaterThanOrEqual(0);
        expect(lift, key).toBeLessThan(keep);
      }
      expect(keptKeys(statements[keep]!, ['tool_input_hash', 'tool_input'])).toEqual([
        'tool_input_hash',
      ]);
    });

    it('scope-guards every statement so co-tenant telemetry is untouched', () => {
      for (const statement of redactedEventLogStatements('scope.name')) {
        expect(text(statement)).toContain('instrumentation_scope.name == "scope.name"');
      }
    });

    it('keeps span structure but no prompt, context or tool input', () => {
      const kept = keptKeys(keepStatement(redactedSpanStatements('claude-code')), [
        'span.type',
        'tool_name',
        'skill_name',
        'skill.name',
        'mcp_tool.name',
        'subagent_type',
        'agent_id',
        'gen_ai.tool.call.id',
        'llm_request.context',
        'ttft_ms',
        'tools_count',
        'system_prompt_hash',
        'status_code',
        'response.has_tool_call',
        'user_prompt',
        'new_context',
        'system_reminders',
        'system_prompt_preview',
        'user_system_prompt',
        'tools',
        'response.model_output',
        'tool_input',
        'full_command',
        'file_path',
        'hook_definitions',
      ]);

      expect(kept).toEqual([
        'span.type',
        'tool_name',
        'skill_name',
        'skill.name',
        'mcp_tool.name',
        'subagent_type',
        'agent_id',
        'gen_ai.tool.call.id',
        'llm_request.context',
        'ttft_ms',
        'tools_count',
        'system_prompt_hash',
        'status_code',
        'response.has_tool_call',
      ]);
    });

    it('clears the free-text span status message', () => {
      // Status messages are not covered by the attribute allowlist.
      expect(redactedSpanStatements('claude-code').map(text)).toContain(
        'set(span.status.message, "") where resource.attributes["service.name"] == "claude-code"',
      );
    });

    it('service-guards the span and span-event statements', () => {
      for (const statement of [
        ...redactedSpanStatements('claude-code'),
        ...redactedSpanEventStatements('claude-code'),
      ]) {
        expect(text(statement)).toContain(
          'where resource.attributes["service.name"] == "claude-code"',
        );
      }
    });

    it('splits the gen_ai namespace the way semconv defines it', () => {
      // Keep selected semantic-convention metadata keys and omit message fields.
      expect(
        keptKeys(keepStatement(redactedSpanStatements('claude-code')), [
          'gen_ai.request.model',
          'gen_ai.usage.input_tokens',
          'gen_ai.tool.name',
          'gen_ai.input.messages',
          'gen_ai.output.messages',
          'gen_ai.system_instructions',
          'gen_ai.prompt',
          'gen_ai.completion',
        ]),
      ).toEqual(['gen_ai.request.model', 'gen_ai.usage.input_tokens', 'gen_ai.tool.name']);
    });

    it('admits only exact allowlisted keys', () => {
      // A `*_tokens` shape would store `auth_tokens` on the strength of the
      // suffix alone.
      expect(
        keptKeys(keepStatement(redactedSpanStatements('claude-code')), [
          'auth_tokens',
          'access_tokens',
          'user.prompt_text',
          'evil_tool_name_prompt',
        ]),
      ).toEqual([]);
    });
  });

  describe('drift against the pack', () => {
    it('keeps the event attributes that turn, cache-miss, and compaction costs read', () => {
      const kept = keepStatement(redactedEventLogStatements('scope.name'));
      const required = [
        'agent_id',
        'cache_creation_1h_tokens',
        'cache_creation_5m_tokens',
        'cache_creation_tokens',
        'cache_miss_cause',
        'cache_outcome',
        'cache_read_tokens',
        'cost_usd',
        'duration_ms',
        'event.sequence',
        'prompt.id',
        'query_source',
        'trigger',
      ];

      expect(required.filter((key) => !kept.includes(`"${key}"`))).toEqual([]);
    });

    it('classifies every attribute the pack reads as either kept or content', () => {
      const allowlisted = new Set<string>();
      for (const statements of [
        redactedEventLogStatements('scope.name'),
        redactedSpanStatements('claude-code'),
        redactedSpanEventStatements('claude-code'),
        redactedTranscriptStatements(),
      ]) {
        const list = /keep_keys\((?:log|span|spanevent)\.attributes, \[(.+?)\]\)/.exec(
          keepStatement(statements),
        )![1];
        for (const match of list.matchAll(/"([^"]+)"/g)) {
          allowlisted.add(match[1]);
        }
      }
      const classified = new Set([...allowlisted, ...KNOWN_CONTENT_KEYS]);
      const unclassified = attributeKeysReadByPack(FRAMES_DIR)
        .filter((key) => !classified.has(key))
        .sort();

      expect(
        unclassified,
        'The pack reads attributes redaction has never classified. Decide for each: a ' +
          "dimension (name, id, enum, counter, boolean, hash, length) goes on the stream's " +
          'KEPT_* list; anything carrying user or model text goes on KNOWN_CONTENT_KEYS. ' +
          'See README.md → Maintaining the redaction allowlist.',
      ).toEqual([]);
    });
  });
});
