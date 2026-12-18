/** Syncs shipped ClickHouse defaults; the documented minimum is maintained independently. */
import fs from 'node:fs';
import path from 'node:path';
import { rootDir } from './check_context.mts';

const PIN_FILE = path.join(rootDir, 'packages/clickhouse-sql/scripts/pin.ts');

interface PinTarget {
  file: string;
  /** Group 1 precedes the pinned value, group 2 is the value, later groups follow it. */
  pattern: RegExp;
  /** The value this target should hold for a pinned `major.minor.patch.build` version. */
  pinFor: (version: string) => string;
}

const TARGETS: PinTarget[] = [
  {
    file: path.join(rootDir, 'packages/clickhouse/src/server/dev-cli/.env'),
    pattern: /^(CLICKHOUSE_IMAGE=clickhouse\/clickhouse-server:)([^\s]+)$/m,
    pinFor: dockerTagFor,
  },
  {
    file: path.join(rootDir, 'packages/clickhouse/src/server/dev-cli/docker-compose.yml'),
    pattern: /^(\s*image:\s*\$\{CLICKHOUSE_IMAGE:-clickhouse\/clickhouse-server:)([^\s}]+)(\})/m,
    pinFor: dockerTagFor,
  },
  {
    file: path.join(rootDir, 'packages/demo/k8s/base/clickhouse.yaml'),
    pattern: /^(\s*image: clickhouse\/clickhouse-server:)([^\s]+)$/m,
    pinFor: dockerTagFor,
  },
  {
    file: path.join(rootDir, 'packages/demo/k8s/base/collector.yaml'),
    pattern: /^(\s*image: clickhouse\/clickhouse-server:)([^\s]+)$/m,
    pinFor: dockerTagFor,
  },
  {
    file: path.join(rootDir, 'packages/demo/k8s/local/patches/profiler-k3d-node.yaml'),
    pattern: /^(\s*image: clickhouse\/clickhouse-server:)([^\s]+)$/m,
    pinFor: dockerTagFor,
  },
  {
    file: path.join(rootDir, 'apps/noemata-cli/src/services/clickhouse/defaults.ts'),
    pattern: /^(export const DEFAULT_CLICKHOUSE_VERSION = ')([^']+)(';)$/m,
    pinFor: (version) => version,
  },
];

/** Extract the value of `export const CLICKHOUSE_VERSION = '...'` from `pin.ts`. */
function readPinnedVersion(): string {
  const src = fs.readFileSync(PIN_FILE, 'utf8');
  const match = /export const CLICKHOUSE_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(src);
  if (!match) {
    throw new Error(`could not find CLICKHOUSE_VERSION in ${PIN_FILE}`);
  }
  return match[1]!;
}

function dockerTagFor(version: string): string {
  return `${version}-alpine`;
}

const check = process.argv.includes('--check');
const version = readPinnedVersion();

const drifts: string[] = [];
for (const { file, pattern, pinFor } of TARGETS) {
  const expected = pinFor(version);
  const src = fs.readFileSync(file, 'utf8');
  const match = pattern.exec(src);
  if (!match) {
    drifts.push(`${path.relative(rootDir, file)}: could not locate the pinned version`);
    continue;
  }
  const found = match[2]!;
  if (found === expected) {
    continue;
  }
  if (check) {
    drifts.push(
      `${path.relative(rootDir, file)}: pin '${found}' does not match '${expected}' from ${path.relative(rootDir, PIN_FILE)}`,
    );
    continue;
  }
  // The replacer receives (match, ...groups, offset, source). Distinguish the
  // trailing group from the offset explicitly — a 2-group pattern's 4th arg is
  // the offset (a number), and coercing that into the replacement stamped e.g.
  // ".../26.8-alpine148" onto files without a trailing group.
  const updated = src.replace(pattern, (...matched) => {
    const before = matched[1] as string;
    // Groups after the pinned value are strings; the offset (a number) marks the end.
    const trailing: string[] = [];
    for (let i = 3; i < matched.length; i++) {
      const arg = matched[i];
      if (typeof arg !== 'string') {
        break;
      }
      trailing.push(arg);
    }
    return `${before}${expected}${trailing.join('')}`;
  });
  fs.writeFileSync(file, updated);
  process.stdout.write(`updated ${path.relative(rootDir, file)}: ${found} → ${expected}\n`);
}

if (drifts.length > 0) {
  for (const line of drifts) {
    process.stderr.write(`${line}\n`);
  }
  process.stderr.write(
    `Run \`pnpm --filter @noemata/dev-cli sync:ch-pins\` (without --check) to rewrite, or bump ` +
      `CLICKHOUSE_VERSION in ${path.relative(rootDir, PIN_FILE)}.\n`,
  );
  process.exit(1);
}
