import { describe, expect, test } from 'vitest';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import { compileOverView, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { buildView, tableBinding } from '../../../../testing/view_fixtures.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import type { FlameColumn, FlameTree } from './flame_tree.ts';
import type { ElementFlameGraphInput } from './flamegraph_element.ts';
import { FlameGraphDataError } from './flamegraph_errors.ts';

const NODES = [
  { node: 1, parent: null, fn: 'main', cpu: 10, kind: 'native', loc: 'main.c:3' },
  { node: 2, parent: 1, fn: 'parse', cpu: 3, kind: 'native', loc: 'parse.c:9' },
  { node: 3, parent: 1, fn: 'write', cpu: 6, kind: 'kernel', loc: null },
];

/** Base props over {@link NODES}; extra props are layered on per test. */
const flamegraph = (extra: Record<string, unknown> = {}, rows: unknown[] = NODES) => ({
  '@block/flamegraph': {
    from: { '@expr/data_table': rows },
    node_id: 'node',
    parent_id: 'parent',
    label: 'fn',
    value: 'cpu',
    ...extra,
  },
});

/** The element's per-node channels, read through the tree's pre-order. */
function serializeElement(props: Record<string, unknown>) {
  const tree = props.tree as FlameTree;
  const labels = props.labels as FlameColumn;
  const details = props.details as FlameColumn | undefined;
  return [...tree.order].map((node) => ({
    label: labels.raw(node),
    depth: tree.depth[node],
    total: tree.total[node],
    self: tree.self[node],
    ...(details !== undefined && { detail: details.raw(node) }),
  }));
}

const detailOf = (root: SnapshotNode): SnapshotNode | null => {
  const children = (root.props!.children ?? {}) as { detail?: SnapshotNode | null };
  return children.detail ?? null;
};

describe('@block/flamegraph', () => {
  test('lays the rows out as a tree with the heaviest callee first', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, flamegraph({ detail: 'loc' }));

    const root = snapshot.root!;
    expect(root.type).toBe('@element/flamegraph');
    expect(root.props!.orientation).toBe('icicle');
    expect(serializeElement(root.props!)).toEqual([
      { label: 'main', depth: 0, total: 10, self: 1, detail: 'main.c:3' },
      { label: 'write', depth: 1, total: 6, self: 6, detail: null },
      { label: 'parse', depth: 1, total: 3, self: 3, detail: 'parse.c:9' },
    ]);
    expect(root.props!.onOpenDetails).toBeUndefined();
    expect(root.props!.onLinkNode).toBeUndefined();
    expect(root.props!.linkNode).toBeNull();

    engine.dispose();
  });

  test('resolves a palette range for the color channel', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      flamegraph({
        color: 'kind',
        orientation: 'flame',
        scales: {
          color: { range: { palette: 'profile_frame_type' }, domain: ['kernel', 'native'] },
        },
      }),
    );

    const props = snapshot.root!.props!;
    expect(props.orientation).toBe('flame');
    const color = props.color as NonNullable<ElementFlameGraphInput['color']>;
    expect([0, 1, 2].map((row) => color.values.raw(row))).toEqual(['native', 'native', 'kernel']);
    expect(color.readings).toEqual(['kernel', 'native']);
    expect(color.channel).toEqual({
      kind: 'categorical',
      scale: {
        domain: ['kernel', 'native'],
        range: [
          'var(--chakra-colors-chart-profile_frame_type-kernel)',
          'var(--chakra-colors-chart-profile_frame_type-native)',
        ],
      },
    });

    engine.dispose();
  });

  test('ramps a numeric color channel over its extent', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, flamegraph({ color: 'cpu' }));

    const color = snapshot.root!.props!.color as NonNullable<ElementFlameGraphInput['color']>;
    expect({ kind: color.channel.kind, readings: color.readings.map(Number) }).toEqual({
      kind: 'numeric',
      readings: [3, 10],
    });

    engine.dispose();
  });

  test('renders the empty state for a result without rows', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, flamegraph({}, []));

    const children = snapshot.root!.props!.children as { empty?: SnapshotNode };
    expect(children.empty?.type).toBe('@element/empty');

    engine.dispose();
  });

  test('fails the block on rows that do not form a tree', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      flamegraph({}, [{ node: 1, parent: 7, fn: 'orphan', cpu: 1 }]),
    );

    expect(snapshot.errorCount).toBe(1);
    const cause = snapshot.root!.error!.cause;
    expect(FlameGraphDataError.is(cause) && cause.message).toBe(
      '@block/flamegraph: parent_id (parent) at row 0 names no row: 7. ' +
        'Trim nodes by their own value so that every kept node keeps its caller.',
    );

    engine.dispose();
  });

  test('opening a frame renders its row in the click surface and publishes it', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      flamegraph({
        as: 'selected',
        node_trigger: {
          click: {
            '@block/drawer': {
              title: 'Frame',
              '@block/kv': {
                from: 'selected',
                chrome: false,
                columns: [
                  { value: 'fn', title: 'Function' },
                  { value: 'cpu', title: 'CPU' },
                ],
              },
            },
          },
        },
      }),
    );

    const props = snapshot.root!.props!;
    expect(props.detailsAriaHasPopup).toBe('dialog');
    expect(props.onLinkNode).toBeUndefined();
    const tree = props.tree as FlameTree;
    const onOpenDetails = props.onOpenDetails as (node: number) => void;
    onOpenDetails(tree.order[1]!);
    await engine.waitUntilSettled();

    const detail = detailOf(unwrapBoundary(engine.buildSnapshot().root!));
    const body = unwrapBoundary(
      (detail!.props as { children: { body: SnapshotNode } }).children.body,
    );
    expect(body.type).toBe('@element/kv');
    const values = Object.values(
      (body.props as { children: { values: Record<string, SnapshotNode> } }).children.values,
    ).map((value) => (value.props as { text?: string }).text);
    expect(values).toEqual(['write', '6']);

    engine.dispose();
  });

  test('resolves the link of one frame at a time', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      flamegraph({
        node_trigger: {
          link: { to: { '@expr/handlebars': 'https://code.example/{{fn}}' } },
        },
      }),
    );

    const linkOf = (root: SnapshotNode) => {
      const props = root.props!;
      const link = (props.children as { link: SnapshotNode | null }).link;
      return { node: props.linkNode, type: link?.type, to: link?.props!.to };
    };
    // The first row's link resolves before any pointer asks for one.
    expect(linkOf(snapshot.root!)).toEqual({
      node: 0,
      type: '@element/link',
      to: { url: 'https://code.example/main' },
    });
    expect(snapshot.root!.props!.onOpenDetails).toBeUndefined();

    const onLinkNode = snapshot.root!.props!.onLinkNode as (node: number) => void;
    onLinkNode(2);
    await engine.waitUntilSettled();
    expect(linkOf(unwrapBoundary(engine.buildSnapshot().root!))).toEqual({
      node: 2,
      type: '@element/link',
      to: { url: 'https://code.example/write' },
    });

    engine.dispose();
  });

  test('a peek gives frames both a link and an activation', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      flamegraph({
        node_trigger: {
          peek: {
            link: { to: { '@expr/handlebars': 'https://code.example/{{fn}}' } },
            click: { '@block/drawer': { title: 'Frame', '@block/text': 'detail' } },
          },
        },
      }),
    );

    const props = snapshot.root!.props!;
    expect({
      opens: typeof props.onOpenDetails,
      links: typeof props.onLinkNode,
      linkNode: props.linkNode,
    }).toEqual({ opens: 'function', links: 'function', linkNode: 0 });

    engine.dispose();
  });

  describe('node limit', () => {
    const WINDOW = /WHERE Timestamp >= fromUnixTimestamp64Milli/;

    /** A root with `rows - 1` callees, as the database returns it. */
    const star = (rows: number) =>
      Table.fromArrays({
        node: Array.from({ length: rows }, (_, row) => row),
        parent: Array.from({ length: rows }, (_, row) => (row === 0 ? null : 0)),
        fn: Array.from({ length: rows }, (_, row) => `fn${row % 7}`),
        cpu: Array.from({ length: rows }, (_, row) => (row === 0 ? rows : 1)),
      });

    /**
     * Renders a flame graph over a view with a `profile_nodes` table, extended
     * by `extend`, and records each statement sent with its options.
     */
    async function renderOverDatabase(
      props: Record<string, unknown>,
      rows: number,
      extend: Record<string, unknown> = {},
    ) {
      const sent: { sql: string; timeout: unknown }[] = [];
      const view = buildView({
        tables: {
          profile_nodes: tableBinding({
            timestamp: 'Timestamp',
            scalars: {
              Timestamp: 'Timestamp',
              node: 'node',
              parent: 'parent',
              fn: 'fn',
              cpu: 'cpu',
            },
          }),
        },
      });
      const db = createMockFrameRuntime({
        view,
        compileViewQuery: compileOverView(view),
        engine: {
          query: async (query, options) => {
            sent.push({
              sql: toFragmentObject(query).sql.replace(/\s+/g, ' '),
              timeout: options?.timeout,
            });
            return star(rows);
          },
        },
      });
      const engine = await createTestEngine(undefined, undefined, undefined, db);
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
            ...extend,
          },
          ...flamegraph(props),
        },
      });
      engine.dispose();
      return { sent, root: unwrapBoundary(snapshot.root!) };
    }

    test('puts the limit on the query the block constructs over a view table', async () => {
      const { sent, root } = await renderOverDatabase({ from: 'profile_nodes', color: 'fn' }, 3);
      // One statement: the colour readings group the loaded rows in memory.
      expect(sent).toHaveLength(1);
      expect(sent[0]!.sql).toMatch(/SELECT \* FROM profile_nodes LIMIT 500001\)$/);
      expect(sent[0]!.sql).toMatch(WINDOW);
      expect((root.props!.tree as FlameTree).rowCount).toBe(3);
    });

    test('wraps an authored query, keeping its ORDER BY, LIMIT, and SETTINGS inside', async () => {
      const authored =
        'SELECT node, parent, fn, cpu FROM profile_nodes ORDER BY cpu DESC LIMIT 10 SETTINGS max_threads = 1';
      const { sent } = await renderOverDatabase({ from: { '@expr/query': authored } }, 3);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.sql).toContain(`SELECT * FROM (${authored}) LIMIT 500001`);
      expect(sent[0]!.sql).toMatch(WINDOW);
    });

    test("moves an authored query's execution options to the statement around it", async () => {
      const { sent } = await renderOverDatabase(
        {
          from: {
            '@expr/query': {
              from: 'profile_nodes',
              select: ['node', 'parent', 'fn', 'cpu'],
              timeout: { ms: 100, on_timeout: 'reject' },
            },
          },
        },
        3,
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]!.sql).toMatch(/\) LIMIT 500001$/);
      expect(sent[0]!.timeout).toEqual({ ms: 100, onTimeout: 'reject' });
    });

    test('limits a context entry in memory, so the blocks that share it read one result', async () => {
      const fold = 'SELECT node, parent, fn, cpu FROM profile_nodes GROUP BY node, parent, fn, cpu';
      const { sent, root } = await renderOverDatabase({ from: 'nodes' }, 3, {
        nodes: { '@expr/query': fold },
      });
      expect(sent.map(({ sql }) => sql.includes('LIMIT'))).toEqual([false]);
      expect((root.props!.tree as FlameTree).rowCount).toBe(3);
    });

    test('draws exactly 500,000 nodes', async () => {
      const { root } = await renderOverDatabase({ from: 'profile_nodes' }, 500_000);
      expect(root.type).toBe('@element/flamegraph');
      expect((root.props!.tree as FlameTree).rowCount).toBe(500_000);
    });

    test('fails on more than 500,000 nodes instead of drawing a cut tree', async () => {
      const { root } = await renderOverDatabase({ from: 'profile_nodes' }, 500_001);
      expect(root.props).toBeNull();
      expect(root.error?.summary).toBe(
        "@block/flamegraph: the query returned more than 500,000 nodes, the block's `limit`. " +
          'Trim nodes by their value in the query, such as keeping nodes of at least 0.1% of the total.',
      );
    });

    test('takes an authored limit into the query and the check', async () => {
      const within = await renderOverDatabase({ from: 'profile_nodes', limit: 3 }, 3);
      expect(within.sent[0]!.sql).toMatch(/SELECT \* FROM profile_nodes LIMIT 4\)$/);
      expect((within.root.props!.tree as FlameTree).rowCount).toBe(3);

      const over = await renderOverDatabase({ from: 'profile_nodes', limit: 3 }, 4);
      expect(over.root.error?.summary).toMatch(/more than 3 nodes, the block's `limit`/);
    });

    test('rejects a limit that is not a positive integer', async () => {
      const { sent, root } = await renderOverDatabase({ from: 'profile_nodes', limit: 0.5 }, 3);
      expect(sent).toHaveLength(0);
      expect(root.error?.summary).toBe('@block/flamegraph: limit must be a positive integer: 0.5');
    });
  });
});
