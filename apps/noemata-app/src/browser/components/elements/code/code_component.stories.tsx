import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/code',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

const TS_SAMPLE = `import { Engine } from '@noemata/frames';

export async function run() {
  const engine = new Engine({ /* ... */ });
  return engine.render({ '@block/text': 'hi' });
}`;

const SQL_SAMPLE = `SELECT
  SessionId,
  sum(TotalCost) AS Cost
FROM otel_metrics_sum
WHERE ServiceName = 'claude-code'
GROUP BY SessionId
ORDER BY Cost DESC
LIMIT 10;`;

const PY_SAMPLE = `def fib(n: int) -> int:
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a`;

const JSON_SAMPLE = `{
  "session": { "id": "abc-123", "model": "claude-opus-4-7" },
  "cost": 0.42,
  "tokens": { "input": 1024, "output": 312, "cacheRead": 8192 }
}`;

export const Default = meta.story({
  name: 'Default (TypeScript)',
  render: () => (
    <ElementStory block={{ '@block/code': { code: TS_SAMPLE, language: 'typescript' } }} />
  ),
});

export const Plaintext = meta.story({
  name: 'Plaintext (string shorthand)',
  render: () => (
    <ElementStory block={{ '@block/code': 'just some plain text — no highlighting' }} />
  ),
});

export const Sql = meta.story({
  name: 'SQL',
  render: () => <ElementStory block={{ '@block/code': { code: SQL_SAMPLE, language: 'sql' } }} />,
});

export const Python = meta.story({
  name: 'Python',
  render: () => <ElementStory block={{ '@block/code': { code: PY_SAMPLE, language: 'python' } }} />,
});

export const Json = meta.story({
  name: 'JSON',
  render: () => <ElementStory block={{ '@block/code': { code: JSON_SAMPLE, language: 'json' } }} />,
});

export const UnknownLanguage = meta.story({
  name: 'Unknown language (no highlight)',
  render: () => (
    <ElementStory
      block={{ '@block/code': { code: 'fn main() { println!("hi"); }', language: 'no-such-lang' } }}
    />
  ),
});

export const LongLineOverflow = meta.story({
  name: 'Long line (horizontal scroll)',
  render: () => (
    <ElementStory
      block={{
        '@block/code': {
          code: `const veryLong = ${'"x".repeat(200)'.padEnd(180, ' ')} + 'end of an intentionally extremely long line that should trigger horizontal scrolling inside the pre element';`,
          language: 'typescript',
        },
      }}
    />
  ),
});

export const WithExpression = meta.story({
  name: 'With expression',
  render: () => (
    <ElementStory
      block={{
        '@block/code': {
          code: { '@expr/literal': 'echo "hello from an expression"' },
          language: { '@expr/literal': 'bash' },
        },
      }}
    />
  ),
});

export const SQLPreview = meta.story({
  name: 'SQL preview (wrap, line numbers, max lines, copy)',
  render: () => (
    <ElementStory
      block={{
        '@block/code': {
          code: Array.from(
            { length: 20 },
            (_, i) =>
              `SELECT ServiceName, count() AS spans_${i}, quantile(0.95)(Duration) AS p95 FROM otel_traces WHERE Timestamp > now() - INTERVAL 1 HOUR GROUP BY ServiceName`,
          ).join('\n'),
          language: 'sql',
          wrap: true,
          line_numbers: true,
          max_lines: 12,
          copy: true,
        },
      }}
    />
  ),
});

const LONG_ENTRY = {
  title:
    'Checkout API errors in the EU region that page the payments on-call rotation when the 5xx ratio of /api/checkout/session and /api/checkout/confirm stays above the threshold',
  schedule: { every: '5m' },
  use: {
    ref: '@frames/@claude_code/workflows.templates.json#/workflow/rate_limited',
    params: {
      threshold: 2,
      services: ['checkout', 'payments', 'cart', 'frontend', 'currency', 'shipping'],
      query:
        "SELECT ServiceName, countIf(StatusCode = 'Error') / count() AS ratio FROM otel_traces WHERE Timestamp > now() - INTERVAL 5 MINUTE GROUP BY ServiceName",
    },
  },
  enabled: true,
};

export const WrappedJson = meta.story({
  name: 'Wrapped JSON (hanging indent, max lines, copy)',
  render: () => (
    <ElementStory
      block={{
        '@block/code': {
          code: JSON.stringify(LONG_ENTRY, null, 2),
          language: 'json',
          wrap: true,
          max_lines: 24,
          copy: true,
        },
      }}
    />
  ),
});
