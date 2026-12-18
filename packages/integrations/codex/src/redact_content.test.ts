import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  KNOWN_CONTENT_KEYS,
  type OTTLStatement,
  redactedNativeLogStatements,
  redactedSpanEventStatements,
  redactedSpanStatements,
  redactedTranscriptStatements,
} from './redact_content.ts';

const FRAMES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'frames');
const PAYLOAD = 'log.attributes["payload"]';

function text(statement: OTTLStatement): string {
  return typeof statement === 'string' ? statement : statement.value;
}

/** The keys each `keep_keys` statement admits, by the OTTL path of its map. */
function keptKeys(statements: OTTLStatement[]): Record<string, string[]> {
  return Object.fromEntries(
    statements.map(text).flatMap((statement) => {
      const match = /^keep_keys\((.+?), \[(.+?)\]\)/.exec(statement);
      return match
        ? [[match[1]!, [...match[2]!.matchAll(/"([^"]+)"/g)].map((key) => key[1]!)]]
        : [];
    }),
  );
}

/** The text of every JSON file of the pack. */
function packText(dir: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return packText(full);
      }
      return entry.name.endsWith('.json') ? fs.readFileSync(full, 'utf8') : '';
    })
    .join('\n');
}

describe('Codex redact_content', () => {
  it('keeps names and accounting of native events and drops their content', () => {
    const kept = keptKeys(redactedNativeLogStatements('codex'))['log.attributes'];

    expect(kept).toEqual(
      expect.arrayContaining(['tool_name', 'mcp_server', 'input_token_count', 'prompt_length']),
    );
    for (const key of ['prompt', 'arguments', 'output', 'error.message', 'future_field']) {
      expect(kept).not.toContain(key);
    }
  });

  it('drops payload content and the content fields of nested objects', () => {
    const kept = keptKeys(redactedTranscriptStatements());

    expect(kept['log.attributes']).not.toContain('thread_name');
    for (const key of ['content', 'arguments', 'output', 'input', 'summary', 'base_instructions']) {
      expect(kept[PAYLOAD]).not.toContain(key);
    }
    expect(kept[`${PAYLOAD}["git"]`]).toEqual(['branch', 'commit_hash']);
    expect(kept[`${PAYLOAD}["collaboration_mode"]`]).toEqual(['mode']);
    for (const key of ['command', 'changes', 'arguments', 'result', 'stdout']) {
      expect(kept[`${PAYLOAD}["item"]`]).not.toContain(key);
    }
  });

  it('clears bodies and limits shared pipelines to Codex records', () => {
    expect(redactedTranscriptStatements().map(text)).toContain('set(log.body, "")');
    for (const statement of [
      ...redactedNativeLogStatements('codex'),
      ...redactedSpanStatements('codex'),
      ...redactedSpanEventStatements('codex'),
    ]) {
      expect(text(statement)).toContain('where resource.attributes["service.name"] == "codex"');
    }
  });

  it('classifies every field the pack reads as kept or content', () => {
    const transcript = keptKeys(redactedTranscriptStatements());
    const known = new Set([
      ...KNOWN_CONTENT_KEYS,
      ...keptKeys(redactedNativeLogStatements('codex'))['log.attributes']!,
      ...transcript['log.attributes']!,
      ...transcript[PAYLOAD]!,
      ...Object.entries(transcript).flatMap(([target, keys]) => {
        const field = /\["payload"\]\["(.+)"\]$/.exec(target)?.[1];
        return field ? keys.map((key) => `${field}.${key}`) : [];
      }),
    ]);
    const pack = packText(FRAMES_DIR);
    const read = new Set([
      ...[...pack.matchAll(/LogAttributes\['([^']+)'\]/g)].map((match) => match[1]!),
      ...[...pack.matchAll(/JSON\w+\(Payload, '([^']+)'(?:, '([^']+)')?/g)].flatMap((match) =>
        // `'Array(String)'` is a type argument, not a path segment.
        match[2] && !match[2].includes('(') ? [match[1]!, `${match[1]}.${match[2]}`] : [match[1]!],
      ),
    ]);

    expect([...read].filter((key) => !known.has(key)).sort()).toEqual([]);
  });
});
