import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import {
  makeTestContributeContext,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { requireDefinition } from '@noemata/integration-sdk/testing';

import type * as SDKModule from '@noemata/integration-sdk';

vi.mock('@noemata/integration-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SDKModule>();
  return {
    ...actual,
    which: vi.fn(),
    getBinaryVersion: vi.fn(),
    pathExists: vi.fn(),
  };
});

import {
  type IntegrationContext,
  getBinaryVersion,
  pathExists,
  which,
} from '@noemata/integration-sdk';
import type { OTTLStatement } from './redact_content.ts';
import type { ClaudeCodeSettings } from './settings.ts';

import definition from './index.ts';
import { CLAUDE_IDENTITY_KEYS } from './claude_identity.ts';

/** The statement text, whether it was emitted as a string or a YAML scalar. */
function statementText(statement: OTTLStatement): string {
  return typeof statement === 'string' ? statement : statement.value;
}

const claudeCodeIntegration = requireDefinition(definition);

describe.each<IntegrationContext['platform']>(['darwin', 'linux', 'win32'])(
  'claudeCodeIntegration (%s)',
  (platform) => {
    let handle: TestContributeContextHandle<ClaudeCodeSettings>;

    beforeEach(() => {
      handle = makeTestContributeContext({ platform });
      // Default: no Claude Desktop bundle on disk. Desktop-specific tests
      // override this. Without it, detect() would consult the real
      // filesystem of whatever host runs the suite.
      (pathExists as Mock).mockResolvedValue(false);
    });

    afterEach(() => {
      handle.cleanup();
      vi.clearAllMocks();
    });

    describe('detect', () => {
      it('returns available: false when the claude binary is not in PATH', async () => {
        (which as Mock).mockResolvedValue(undefined);

        const result = await claudeCodeIntegration.probe(handle.ctx);

        expect(result).toEqual({ available: false });
        expect(which).toHaveBeenCalledWith('claude');
      });

      it('returns available: true with meta pointing at HOME when the binary is present', async () => {
        (which as Mock).mockResolvedValue('/usr/local/bin/claude');
        (getBinaryVersion as Mock).mockResolvedValue('2.4.1');

        const result = await claudeCodeIntegration.probe(handle.ctx);

        expect(result.available).toBe(true);
        expect(result.meta).toEqual({
          binaryPath: '/usr/local/bin/claude',
          version: '2.4.1',
          settingsPath: path.join(handle.ctx.home, '.claude', 'settings.json'),
        });
        expect(result.detail).toContain('/usr/local/bin/claude');
        expect(result.detail).toContain('v2.4.1');
      });

      it('omits the version from detail when getBinaryVersion fails', async () => {
        (which as Mock).mockResolvedValue('/opt/homebrew/bin/claude');
        (getBinaryVersion as Mock).mockResolvedValue(undefined);

        const result = await claudeCodeIntegration.probe(handle.ctx);

        expect(result.available).toBe(true);
        expect(result.detail).toBe('binary at /opt/homebrew/bin/claude');
        expect(result.meta?.version).toBeUndefined();
      });

      it('detects the desktop app when the CLI binary is absent (macOS only)', async () => {
        (which as Mock).mockResolvedValue(undefined);
        (pathExists as Mock).mockImplementation(
          async (p: string) => p === '/Applications/Claude.app',
        );

        const result = await claudeCodeIntegration.probe(handle.ctx);

        if (platform === 'darwin') {
          expect(result.available).toBe(true);
          expect(result.meta?.desktopAppPath).toBe('/Applications/Claude.app');
          expect(result.meta?.binaryPath).toBeUndefined();
          expect(result.detail).toContain('desktop app');
        } else {
          // The desktop bundle only exists on macOS; elsewhere it is ignored.
          expect(result).toEqual({ available: false });
        }
      });
    });

    describe('contribute', () => {
      async function detectionFor(version: string | undefined = '2.4.1') {
        (which as Mock).mockResolvedValue('/usr/local/bin/claude');
        (getBinaryVersion as Mock).mockResolvedValue(version);
        return claudeCodeIntegration.probe(handle.ctx);
      }

      describe('user identity stamping', () => {
        /** Write the account state Claude Code keeps at `~/.claude.json`. */
        function writeIdentityFile(contents: unknown): void {
          fs.writeFileSync(
            path.join(handle.ctx.home, '.claude.json'),
            JSON.stringify(contents),
            'utf8',
          );
        }

        /** The transcript pipeline's statements, in emission order. */
        async function transcriptStatements(): Promise<string[]> {
          const detection = await detectionFor();
          const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
          const transform = contribution.collector?.processors![
            'transform/claude_code_transcript'
          ] as {
            log_statements: { statements: OTTLStatement[] }[];
          };
          return transform.log_statements[0].statements.map(statementText);
        }

        it('stamps the four identity keys the native OTLP records already use', async () => {
          writeIdentityFile({
            userID: 'anon-install-id',
            oauthAccount: {
              accountUuid: 'acct-uuid',
              emailAddress: 'someone@example.com',
              organizationUuid: 'org-uuid',
            },
          });

          const statements = await transcriptStatements();
          // Identity statements use the same keys and values as native OTLP.
          expect(statements.filter((line) => /"(user\.|organization\.)/.test(line))).toEqual([
            'set(log.attributes["user.id"], "anon-install-id")',
            'set(log.attributes["user.account_uuid"], "acct-uuid")',
            'set(log.attributes["user.email"], "someone@example.com")',
            'set(log.attributes["organization.id"], "org-uuid")',
          ]);
          // Identity statements follow the transcript field renames.
          expect(
            statements.indexOf('set(log.attributes["user.id"], "anon-install-id")'),
          ).toBeGreaterThan(statements.indexOf('delete_key(log.attributes, "sessionId")'));
        });

        it('stamps nothing when the identity file is absent', async () => {
          // No identity file is present in the test home.
          const statements = await transcriptStatements();
          expect(statements.filter((line) => /"(user\.|organization\.)/.test(line))).toEqual([]);
        });

        it('stamps only user.id when the user is not OAuth-authenticated', async () => {
          // API-key authentication provides `userID` but no `oauthAccount` fields.
          writeIdentityFile({ userID: 'anon-install-id' });

          const statements = await transcriptStatements();
          expect(statements.filter((line) => /"(user\.|organization\.)/.test(line))).toEqual([
            'set(log.attributes["user.id"], "anon-install-id")',
          ]);
        });

        it.each([
          ['unparseable', '{ not json'],
          // These valid JSON values do not contain identity fields.
          ['null', 'null'],
          ['an array', '[]'],
          ['a bare string', '"hello"'],
        ])(
          'ignores an identity file that is %s instead of failing the contribution',
          async (_, body) => {
            fs.writeFileSync(path.join(handle.ctx.home, '.claude.json'), body, 'utf8');

            const statements = await transcriptStatements();
            expect(statements.filter((line) => /"(user\.|organization\.)/.test(line))).toEqual([]);
          },
        );

        it('drops a value with control characters and escapes a quoted one', async () => {
          // A raw newline breaks the OTTL config. Omit identity values with
          // control characters.
          writeIdentityFile({
            userID: 'a\nb',
            oauthAccount: { emailAddress: 'x"y@example.com' },
          });

          const statements = await transcriptStatements();
          expect(statements.filter((line) => /"(user\.|organization\.)/.test(line))).toEqual([
            'set(log.attributes["user.email"], "x\\"y@example.com")',
          ]);
        });

        it('keeps the identity keys through the redaction allowlist', async () => {
          handle.cleanup();
          handle = makeTestContributeContext({
            platform,
            settings: { redact_content: true },
          });
          writeIdentityFile({
            userID: 'anon-install-id',
            oauthAccount: { emailAddress: 'someone@example.com' },
          });

          const statements = await transcriptStatements();
          // Identity keys are declared separately in the stamping and
          // redaction code. Check that every stamped key appears in the allowlist.
          const keepKeys = statements.find((line) => line.startsWith('keep_keys('))!;
          expect(CLAUDE_IDENTITY_KEYS.filter((key) => !keepKeys.includes(`"${key}"`))).toEqual([]);
          expect(
            statements.indexOf('set(log.attributes["user.id"], "anon-install-id")'),
          ).toBeLessThan(statements.indexOf(keepKeys));
        });
      });

      it('contributes Claude Code files when detection was unavailable', async () => {
        const contribution = await claudeCodeIntegration.contribute(
          { available: false },
          handle.ctx,
        );
        expect(contribution.collector?.receivers).toHaveProperty('file_log/claude_code');
        expect(contribution.fileEdits?.[0].path).toBe(
          path.join(handle.ctx.home, '.claude', 'settings.json'),
        );
      });

      it('emits the filelog receiver with an env-templated include glob', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const receiver = contribution.collector?.receivers?.['file_log/claude_code'] as {
          include: string[];
          start_at: string;
          max_log_size: string;
          force_flush_period: string;
          operators: unknown[];
        };
        expect(receiver).toMatchObject({
          include: ['${env:HOME}/.claude/projects/*/*.jsonl'],
          start_at: 'end',
          max_log_size: '4MiB',
          force_flush_period: '0s',
        });
        expect(receiver.operators).toHaveLength(2);
      });

      it('wires the filelog receiver + transcript transform into the logs pipeline', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        expect(contribution.collector?.pipelines).toEqual({
          logs: {
            receivers: ['file_log/claude_code'],
            processors: ['transform/claude_code_transcript'],
          },
        });
      });

      it('normalizes transcript records into the events vocabulary', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transform = contribution.collector?.processors?.[
          'transform/claude_code_transcript'
        ] as {
          error_mode: string;
          log_statements: { context: string; statements: string[] }[];
        };
        expect(transform.error_mode).toBe('ignore');
        expect(transform.log_statements[0].context).toBe('log');
        const joined = transform.log_statements[0].statements.join('\n');
        // Shared-key renames fold the camelCase JSONL fields into the
        // events' names; each rename deletes its source key.
        expect(joined).toContain('set(log.attributes["session.id"], log.attributes["sessionId"])');
        expect(joined).toContain('delete_key(log.attributes, "sessionId")');
        expect(joined).toContain('set(log.attributes["request_id"], log.attributes["requestId"])');
        expect(joined).toContain('set(log.attributes["prompt.id"], log.attributes["promptId"])');
        expect(joined).toContain('set(log.attributes["app.version"], log.attributes["version"])');
        expect(joined).toContain(
          'set(log.attributes["app.entrypoint"], log.attributes["entrypoint"])',
        );
        expect(joined).toContain('set(log.attributes["tool_use_id"], log.attributes["toolUseID"])');
        // The model is lifted out of the nested message blob.
        expect(joined).toContain(
          'set(log.attributes["model"], log.attributes["message"]["model"])',
        );
        // EventName + a real scope discriminate the transcript stream.
        expect(joined).toContain(
          'set(log.event_name, Concat(["transcript.", log.attributes["type"]]',
        );
        expect(joined).toContain(
          'set(instrumentation_scope.name, "com.anthropic.claude_code.transcript")',
        );
      });

      it('lifts event.name onto the LogRecord event_name for native events', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transform = contribution.collector?.processors?.['transform/claude_code'] as {
          log_statements: { context: string; statements: string[] }[];
        };
        const logGroup = transform.log_statements.find((group) => group.context === 'log');
        expect(logGroup?.statements[0]).toBe(
          'set(log.event_name, log.attributes["event.name"]) where instrumentation_scope.name == "com.anthropic.claude_code.events" and log.attributes["event.name"] != nil',
        );
      });

      it('aliases each entity identity onto one canonical key, keeping the source', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transform = contribution.collector?.processors?.['transform/claude_code'] as {
          log_statements: { context: string; statements: string[] }[];
          trace_statements: { context: string; statements: string[] }[];
        };
        const logs = transform.log_statements.find((g) => g.context === 'log')?.statements ?? [];
        const spans =
          transform.trace_statements.find((g) => g.context === 'span')?.statements ?? [];

        // Event and span records use different sub-agent keys; both map to
        // `agent.name`.
        expect(logs).toContain(
          'set(log.attributes["agent.name"], log.attributes["agent_type"]) where instrumentation_scope.name == "com.anthropic.claude_code.events" and log.attributes["agent_type"] != nil',
        );
        expect(spans).toContain(
          'set(span.attributes["agent.name"], span.attributes["subagent_type"]) where resource.attributes["service.name"] == "claude-code" and span.attributes["subagent_type"] != nil',
        );
        expect(logs).toContain(
          'set(log.attributes["mcp_server.name"], log.attributes["server_name"]) where instrumentation_scope.name == "com.anthropic.claude_code.events" and log.attributes["server_name"] != nil',
        );

        // Native telemetry retains its original vendor keys.
        expect([...logs, ...spans].some((s) => s.startsWith('delete_key'))).toBe(false);
      });

      it('applies span aliases after rewriting the service name', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transform = contribution.collector?.processors?.['transform/claude_code'] as {
          trace_statements: { context: string; statements: string[] }[];
        };
        // Resource statements rewrite the desktop service name before the
        // span alias guard runs.
        expect(transform.trace_statements[0].context).toBe('resource');
        expect(transform.trace_statements[1].context).toBe('span');
      });

      it('proposes a settings.json edit that inserts all required env vars when the file is absent', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        // The frame-validation hook is the CLI's own edit, appended by the host.
        expect(contribution.fileEdits).toHaveLength(1);
        const edit = contribution.fileEdits![0];
        expect(edit.path).toBe(path.join(handle.ctx.home, '.claude', 'settings.json'));

        const computed = await edit.compute(null);
        const parsed = JSON.parse(computed!);
        expect(parsed.env).toMatchObject({
          CLAUDE_CODE_ENABLE_TELEMETRY: '1',
          OTEL_METRICS_EXPORTER: 'otlp',
          OTEL_LOGS_EXPORTER: 'otlp',
          OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
          OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
          OTEL_METRIC_EXPORT_INTERVAL: '10000',
          // Unconditional metric-dimension + trace-propagation flags.
          OTEL_METRICS_INCLUDE_VERSION: '1',
          OTEL_METRICS_INCLUDE_ENTRYPOINT: '1',
          OTEL_METRICS_INCLUDE_REPOSITORY: '1',
          CLAUDE_CODE_PROPAGATE_TRACEPARENT: '1',
        });
        // Commands Claude Code runs inherit the settings env.
        expect(parsed.env).not.toHaveProperty('OTEL_SERVICE_NAME');
      });

      it('leaves a settings.json that is not strict JSON untouched (no clobber)', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        // A hand-broken / comment-bearing file must not be overwritten with only
        // our env patch (Claude Code parses settings as strict JSON).
        const commented = '{\n  // point telemetry elsewhere\n  "env": { "FOO": "bar" }\n}';
        expect(await contribution.fileEdits![0].compute(commented)).toBeNull();
      });

      it('enables the content gates by default (redact_content unset)', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // v2.4.1 supports traces, so tool-content (span-event only) is on too.
        expect(parsed.env).toMatchObject({
          OTEL_LOG_USER_PROMPTS: '1',
          OTEL_LOG_TOOL_DETAILS: '1',
          OTEL_LOG_TOOL_CONTENT: '1',
        });
      });

      it('closes the metadata-free content gates at the source when redact_content is true', async () => {
        handle = makeTestContributeContext({
          platform,
          settings: { redact_content: true },
        });
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // `'0'` rather than an absent key: an absent key falls back to the
        // ambient environment, where a shell export would re-open the gate.
        expect(parsed.env.OTEL_LOG_USER_PROMPTS).toBe('0');
        expect(parsed.env.OTEL_LOG_TOOL_CONTENT).toBe('0');
        // Tri-state upstream (unset follows OTEL_LOG_USER_PROMPTS), and raw
        // bodies can be written straight to disk — both have to be pinned here
        // because no collector transform can reach them.
        expect(parsed.env.OTEL_LOG_ASSISTANT_RESPONSES).toBe('0');
        expect(parsed.env.OTEL_LOG_RAW_API_BODIES).toBe('0');
        // Tool details stay ON: the gate carries the custom skill / subagent /
        // MCP / plugin names redaction keeps, and its content attributes are
        // stripped by the collector instead.
        expect(parsed.env.OTEL_LOG_TOOL_DETAILS).toBe('1');
        // The metadata-only flags are unaffected by redaction.
        expect(parsed.env.OTEL_METRICS_INCLUDE_VERSION).toBe('1');
        expect(parsed.env.CLAUDE_CODE_PROPAGATE_TRACEPARENT).toBe('1');
      });

      it('allowlists both streams in the collector when redact_content is true', async () => {
        handle = makeTestContributeContext({
          platform,
          settings: { redact_content: true },
        });
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transcript = contribution.collector?.processors![
          'transform/claude_code_transcript'
        ] as {
          error_mode: string;
          log_statements: { statements: OTTLStatement[] }[];
        };
        const transcriptStatements = transcript.log_statements[0].statements.map(statementText);
        expect(transcriptStatements).toContain('set(log.body, "")');
        expect(transcriptStatements.some((line) => line.startsWith('keep_keys('))).toBe(true);
        // Token accounting is lifted out of `message` before the allowlist
        // drops the blob it lives in.
        expect(transcriptStatements).toContain(
          'set(log.attributes["usage.input_tokens"], log.attributes["message"]["usage"]["input_tokens"])',
        );

        const shared = contribution.collector?.processors!['transform/claude_code'] as {
          error_mode: string;
          log_statements: { context: string; statements: OTTLStatement[] }[];
          trace_statements: { context: string; statements: OTTLStatement[] }[];
        };
        // An errored statement must not let a record through with its content:
        // dropping the batch is the acceptable failure, storing content is not.
        expect(transcript.error_mode).toBe('propagate');
        expect(shared.error_mode).toBe('propagate');

        // Every statement on the SHARED pipelines is scope- or service-guarded,
        // or it would allowlist co-tenant telemetry against Claude Code's
        // vocabulary and strip it to nothing.
        const logKeep = shared.log_statements
          .find((block) => block.context === 'log')!
          .statements.map(statementText)
          .filter((line) => line.startsWith('keep_keys('));
        expect(logKeep).toHaveLength(1);
        expect(logKeep[0]).toContain(
          'where instrumentation_scope.name == "com.anthropic.claude_code.events"',
        );
        for (const context of ['span', 'spanevent']) {
          const block = shared.trace_statements.find((entry) => entry.context === context)!;
          const keep = block.statements
            .map(statementText)
            .filter((line) => line.startsWith('keep_keys('));
          expect(keep).toHaveLength(1);
          expect(keep[0]).toContain('where resource.attributes["service.name"] == "claude-code"');
        }
        // Free text outside the attribute map, so the allowlist cannot reach it.
        expect(
          shared.trace_statements
            .find((entry) => entry.context === 'span')!
            .statements.map(statementText),
        ).toContain(
          'set(span.status.message, "") where resource.attributes["service.name"] == "claude-code"',
        );
      });

      it('leaves both streams untouched when redact_content is unset', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const emitted = JSON.stringify(contribution.collector?.processors);
        expect(emitted).not.toContain('keep_keys');
        expect(emitted).not.toContain('set(log.body, "")');
      });

      it('omits OTEL_LOG_TOOL_CONTENT when traces are unsupported (content not redacted)', async () => {
        const detection = await detectionFor('2.0.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // Prompt + tool-detail ride on event logs, so they stay on…
        expect(parsed.env.OTEL_LOG_USER_PROMPTS).toBe('1');
        expect(parsed.env.OTEL_LOG_TOOL_DETAILS).toBe('1');
        // …but tool-content is span-event only, so it's omitted without traces.
        expect(parsed.env.OTEL_LOG_TOOL_CONTENT).toBeUndefined();
      });

      it('leaves env vars it does not set alone rather than deleting them', async () => {
        // Traces unsupported means "not ours to manage", not "must be off":
        // the integration install keeps no record of which values it wrote, so deleting these
        // would silently destroy a setting the user made themselves.
        const detection = await detectionFor('2.0.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const current = JSON.stringify({
          env: {
            OTEL_TRACES_EXPORTER: 'console',
            CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
            OTEL_LOG_TOOL_CONTENT: '1',
          },
        });
        const parsed = JSON.parse((await contribution.fileEdits![0].compute(current))!);

        expect(parsed.env.OTEL_TRACES_EXPORTER).toBe('console');
        expect(parsed.env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBe('1');
        expect(parsed.env.OTEL_LOG_TOOL_CONTENT).toBe('1');
      });

      it('rewrites gates already on disk when redact_content is true', async () => {
        handle = makeTestContributeContext({
          platform,
          settings: { redact_content: true },
        });
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const current = JSON.stringify({
          env: {
            OTEL_LOG_USER_PROMPTS: '1',
            OTEL_LOG_TOOL_DETAILS: '1',
            OTEL_LOG_TOOL_CONTENT: '1',
            ENABLE_BETA_TRACING_DETAILED: '1',
            BETA_TRACING_ENDPOINT: 'http://localhost:4318',
            MY_OTHER_VAR: 'preserved',
          },
        });
        const parsed = JSON.parse((await contribution.fileEdits![0].compute(current))!);

        // Detailed tracing stays armed under redaction — it is what produces
        // the hook spans and the prompt/tool hashes, and the content it adds is
        // stripped by the collector allowlist.
        expect(parsed.env.ENABLE_BETA_TRACING_DETAILED).toBe('1');
        expect(parsed.env.BETA_TRACING_ENDPOINT).toBe('http://localhost:4318');
        expect(parsed.env.OTEL_LOG_USER_PROMPTS).toBe('0');
        expect(parsed.env.OTEL_LOG_TOOL_DETAILS).toBe('1');
        expect(parsed.env.OTEL_LOG_TOOL_CONTENT).toBe('0');
        expect(parsed.env.MY_OTHER_VAR).toBe('preserved');
      });

      it('honors a custom OTLP target from the contribute context', async () => {
        handle = makeTestContributeContext({
          platform,
          otlp: {
            endpoint: 'http://collector.internal:9999',
            protocol: 'grpc',
          },
        });

        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const edit = contribution.fileEdits![0];
        const computed = await edit.compute(null);
        const parsed = JSON.parse(computed!);

        expect(parsed.env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://collector.internal:9999');
        expect(parsed.env.OTEL_EXPORTER_OTLP_PROTOCOL).toBe('grpc');
      });

      it('preserves unrelated keys and unrelated env vars during merge', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const edit = contribution.fileEdits![0];

        const current = JSON.stringify({
          theme: 'dark',
          env: {
            MY_OTHER_VAR: 'preserved',
            OTEL_SERVICE_NAME: 'my-claude',
            OTEL_METRICS_EXPORTER: 'none',
          },
        });
        const computed = await edit.compute(current);
        const parsed = JSON.parse(computed!);

        expect(parsed.theme).toBe('dark');
        expect(parsed.env.MY_OTHER_VAR).toBe('preserved');
        expect(parsed.env.OTEL_SERVICE_NAME).toBe('my-claude');
        // noemata's values override existing stale ones
        expect(parsed.env.OTEL_METRICS_EXPORTER).toBe('otlp');
      });

      it('removes the OTEL_SERVICE_NAME value earlier versions wrote', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const current = JSON.stringify({
          env: { MY_OTHER_VAR: 'preserved', OTEL_SERVICE_NAME: 'claude-code' },
        });
        const parsed = JSON.parse((await contribution.fileEdits![0].compute(current))!);

        expect(parsed.env.MY_OTHER_VAR).toBe('preserved');
        expect(parsed.env).not.toHaveProperty('OTEL_SERVICE_NAME');
      });

      it('is idempotent when the file already contains exactly the desired env block', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const edit = contribution.fileEdits![0];

        const initial = await edit.compute(null);
        const secondPass = await edit.compute(initial);
        expect(secondPass).toBe(initial);
      });

      it('normalizes the desktop service name via a transform on the base pipelines', async () => {
        const detection = await detectionFor();
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);

        const transform = contribution.collector?.processors?.['transform/claude_code'] as {
          metric_statements: { context: string; statements: string[] }[];
        };
        expect(transform.metric_statements[0].context).toBe('resource');
        const stmts = transform.metric_statements[0].statements;
        expect(stmts.join('\n')).toContain(
          'set(resource.attributes["service.name"], "claude-code") where resource.attributes["service.name"] == "claude-code-desktop"',
        );
        // The desktop app version is relocated off service.version before the
        // rename, so the unified service isn't left reporting the app version.
        expect(stmts.join('\n')).toContain(
          'set(resource.attributes["claude.app.version"], resource.attributes["service.version"])',
        );
        expect(stmts.join('\n')).toContain('delete_key(resource.attributes, "service.version")');
        // The rename must be the last statement (all statements match on the
        // original service.name).
        expect(stmts[stmts.length - 1]).toContain(
          'set(resource.attributes["service.name"], "claude-code")',
        );
        expect(contribution.collector?.basePipelineProcessors).toEqual({
          metrics: ['transform/claude_code'],
          logs: ['transform/claude_code'],
          traces: ['transform/claude_code'],
        });
      });

      it('enables traces (beta flag + OTEL_TRACES_EXPORTER) for version >= 2.1', async () => {
        const detection = await detectionFor('2.1.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const edit = contribution.fileEdits![0];
        const computed = await edit.compute(null);
        const parsed = JSON.parse(computed!);
        expect(parsed.env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBe('1');
        expect(parsed.env.OTEL_TRACES_EXPORTER).toBe('otlp');
      });

      it('omits the trace env vars for version < 2.1', async () => {
        const detection = await detectionFor('2.0.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const edit = contribution.fileEdits![0];
        const computed = await edit.compute(null);
        const parsed = JSON.parse(computed!);
        expect(parsed.env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBeUndefined();
        expect(parsed.env.OTEL_TRACES_EXPORTER).toBeUndefined();
        expect(parsed.env.ENABLE_BETA_TRACING_DETAILED).toBeUndefined();
        expect(parsed.env.BETA_TRACING_ENDPOINT).toBeUndefined();
      });

      it('enables detailed tracing against the collector for version >= 2.1', async () => {
        const detection = await detectionFor('2.1.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // The flag is inert without the endpoint, so both must be present.
        expect(parsed.env.ENABLE_BETA_TRACING_DETAILED).toBe('1');
        expect(parsed.env.BETA_TRACING_ENDPOINT).toBe('http://localhost:4318');
      });

      it('strips a trailing slash off the detailed-tracing endpoint', async () => {
        handle = makeTestContributeContext({
          platform,
          otlp: { endpoint: 'https://collector.example.com/', protocol: 'http/protobuf' },
        });
        const detection = await detectionFor('2.1.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // Claude Code appends `/v1/traces` and `/v1/logs` verbatim.
        expect(parsed.env.BETA_TRACING_ENDPOINT).toBe('https://collector.example.com');
      });

      it('keeps detailed tracing armed when redact_content is true', async () => {
        handle = makeTestContributeContext({
          platform,
          settings: { redact_content: true },
        });
        const detection = await detectionFor('2.1.0');
        const contribution = await claudeCodeIntegration.contribute(detection, handle.ctx);
        const computed = await contribution.fileEdits![0].compute(null);
        const parsed = JSON.parse(computed!);
        // Detailed tracing is what emits the hook spans and the prompt/tool
        // hashes; the content riding along with them (`tools`,
        // `hook_definitions`) is dropped by the collector allowlist. Both vars
        // are required — the flag alone is inert — and they reroute logs and
        // traces, so the endpoint has to keep pointing at the same collector.
        expect(parsed.env.ENABLE_BETA_TRACING_DETAILED).toBe('1');
        expect(parsed.env.BETA_TRACING_ENDPOINT).toBe('http://localhost:4318');
        expect(parsed.env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBe('1');
        expect(parsed.env.OTEL_TRACES_EXPORTER).toBe('otlp');
      });
    });
  },
);
