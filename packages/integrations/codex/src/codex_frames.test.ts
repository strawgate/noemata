import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

const FRAMES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'frames');

async function readJson(relativePath: string): Promise<JsonObject> {
  const parsed = JSON.parse(
    await fsp.readFile(path.join(FRAMES_DIR, relativePath), 'utf-8'),
  ) as unknown;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${relativePath} must contain a JSON object`);
  }
  return parsed as JsonObject;
}

function objectAt(value: JsonObject, ...keys: string[]): JsonObject {
  let current: JsonValue = value;
  for (const key of keys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      throw new Error(`${keys.join('.')} does not resolve to an object`);
    }
    current = current[key];
  }
  if (current === null || typeof current !== 'object' || Array.isArray(current)) {
    throw new Error(`${keys.join('.')} does not resolve to an object`);
  }
  return current;
}

function blockUseRefs(value: JsonValue): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(blockUseRefs);
  }
  if (value === null || typeof value !== 'object') {
    return [];
  }

  const refs: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === '@block/use') {
      if (typeof child === 'string') {
        refs.push(child);
      } else if (
        child !== null &&
        typeof child === 'object' &&
        !Array.isArray(child) &&
        typeof child.ref === 'string'
      ) {
        refs.push(child.ref);
      }
    }
    refs.push(...blockUseRefs(child));
  }
  return refs;
}

async function jsonFiles(directory: string): Promise<string[]> {
  const entries = await fsp.readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return jsonFiles(entryPath);
      }
      return entry.isFile() && entry.name.endsWith('.json') ? [entryPath] : [];
    }),
  );
  return paths.flat();
}

function previousPeriodShiftCount(value: JsonValue): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((count, child) => count + previousPeriodShiftCount(child), 0);
  }
  if (value === null || typeof value !== 'object') {
    return 0;
  }
  return (
    Number(value.shift === 'previous_period') +
    Object.values(value).reduce<number>(
      (count, child) => count + previousPeriodShiftCount(child),
      0,
    )
  );
}

describe('Codex frame composition', () => {
  it('owns shared expressions and parameterized blocks in one template file', async () => {
    const shared = await readJson('codex.templates.json');

    expect(Object.keys(objectAt(shared, 'templates', 'expressions')).sort()).toEqual([
      'cache_misses',
      'compaction_costs',
      'conversation_requests',
      'explained_turns',
      'previous_period',
      'priced_responses',
      'request_sequence',
      'response_costs',
      'thread_basics',
      'thread_metadata',
      'thread_repositories',
      'thread_title',
      'thread_usage',
      'turns',
      'visible_thread_titles',
    ]);
    expect(Object.keys(objectAt(shared, 'templates', 'blocks')).sort()).toEqual([
      'metric_entity_kpis',
      'thread_kind_badge',
      'thread_peek',
      'threads_table',
    ]);

    const files = await jsonFiles(FRAMES_DIR);
    const definitions = await Promise.all(
      files.map(async (file) => JSON.parse(await fsp.readFile(file, 'utf-8')) as JsonValue),
    );
    expect(
      definitions.reduce<number>((count, value) => count + previousPeriodShiftCount(value), 0),
    ).toBe(1);
  });

  it.each([
    {
      file: 'overview.templates.json',
      sections: ['rail', 'kpis', 'cost_change', 'charts', 'recent_threads'],
    },
    {
      file: 'cost.templates.json',
      sections: [
        'costs',
        'users_and_repositories',
        'expensive_turns',
        'cache_misses',
        'kpis',
        'charts',
        'breakdowns',
      ],
    },
    {
      file: 'work.templates.json',
      sections: ['kpis', 'navigation', 'charts', 'breakdowns', 'recent_threads'],
    },
    {
      file: 'extensibility.templates.json',
      sections: ['kpis', 'navigation', 'charts', 'inventories'],
    },
    { file: 'reliability.templates.json', sections: ['kpis', 'charts', 'failures'] },
  ])('composes tabs/$file from reusable sections', async ({ file, sections }) => {
    const definition = await readJson(path.join('tabs', file));
    const blocks = objectAt(definition, 'templates', 'blocks');

    expect(Object.keys(blocks).sort()).toEqual(['body', ...sections].sort());
    expect(blockUseRefs(objectAt(blocks, 'body'))).toEqual(
      sections.map((section) => `#/block/${section}`),
    );
  });

  it.each([['tools/{ToolName}/index.page.json'], ['mcp/servers/{McpServerName}/index.page.json']])(
    'reuses the parameterized detail KPI grid in %s',
    async (file) => {
      const definition = await readJson(file);

      expect(blockUseRefs(definition)).toContain(
        '@frames/@codex/codex.templates.json#/block/metric_entity_kpis',
      );
    },
  );
});
