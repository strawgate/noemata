import { describe, expect, it } from 'vitest';
import {
  dictionary,
  fixedSizeBinary,
  int8,
  int16,
  int32,
  int64,
  uint8,
  uint16,
  uint32,
  uint64,
} from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { buildFlameTree, type FlameColumn, type FlameTree } from './flame_tree.ts';
import { FlameGraphDataError } from './flamegraph_errors.ts';

interface NodeRow {
  id: unknown;
  parent: unknown;
  value: unknown;
  self?: unknown;
}

const NAMES = { node_id: 'node_id', parent_id: 'parent_id', value: 'value' };

/** Cells of mixed types, which a typed Arrow column cannot hold. */
function cells(values: unknown[]): FlameColumn {
  return { length: values.length, raw: (row) => values[row] ?? null };
}

function build(rows: NodeRow[], withSelf = false): FlameTree {
  return buildFlameTree(
    {
      ids: cells(rows.map((row) => row.id)),
      parentIds: cells(rows.map((row) => row.parent)),
      values: cells(rows.map((row) => row.value)),
      ...(withSelf && { selves: cells(rows.map((row) => row.self)) }),
    },
    withSelf ? { ...NAMES, self: 'self' } : NAMES,
  );
}

interface SerializedNode {
  node: string;
  start: number;
  total: number;
  self: number;
  children?: SerializedNode[];
}

/** The tree as nested nodes in pre-order, named by row (`root` for the synthetic root). */
function serialize(tree: FlameTree): SerializedNode {
  const visit = (node: number): SerializedNode => {
    const children: SerializedNode[] = [];
    for (let p = tree.position[node]! + 1; p < tree.end[node]!; p = tree.end[tree.order[p]!]!) {
      children.push(visit(tree.order[p]!));
    }
    return {
      node: tree.syntheticRoot && node === tree.root ? 'root' : `row ${node}`,
      start: tree.start[node]!,
      total: tree.total[node]!,
      self: tree.self[node]!,
      ...(children.length > 0 && { children }),
    };
  };
  return visit(tree.root);
}

/** Each depth's nodes from left to right. */
function levels(tree: FlameTree): number[][] {
  const result: number[][] = [];
  for (let depth = 0; depth <= tree.maxDepth; depth++) {
    result.push([
      ...tree.levelNodes.subarray(tree.levelOffsets[depth], tree.levelOffsets[depth + 1]),
    ]);
  }
  return result;
}

describe('buildFlameTree', () => {
  it('lays a single-root tree out with the heaviest callee first', () => {
    const tree = build([
      { id: 'main', parent: null, value: 10 },
      { id: 'parse', parent: 'main', value: 3 },
      { id: 'render', parent: 'main', value: 6 },
      { id: 'layout', parent: 'render', value: 4 },
    ]);
    expect(tree.syntheticRoot).toBe(false);
    expect(tree.maxDepth).toBe(2);
    expect(serialize(tree)).toEqual({
      node: 'row 0',
      start: 0,
      total: 10,
      self: 1,
      children: [
        {
          node: 'row 2',
          start: 0,
          total: 6,
          self: 2,
          children: [{ node: 'row 3', start: 0, total: 4, self: 4 }],
        },
        { node: 'row 1', start: 6, total: 3, self: 3 },
      ],
    });
    expect(levels(tree)).toEqual([[0], [2, 1], [3]]);
  });

  it('puts several roots under a synthetic root that sums them', () => {
    const tree = build([
      { id: 1, parent: null, value: 2 },
      { id: 2, parent: null, value: 5 },
    ]);
    expect(tree.syntheticRoot).toBe(true);
    expect(tree.size).toBe(3);
    expect(serialize(tree)).toEqual({
      node: 'root',
      start: 0,
      total: 7,
      self: 0,
      children: [
        { node: 'row 1', start: 0, total: 5, self: 5 },
        { node: 'row 0', start: 5, total: 2, self: 2 },
      ],
    });
  });

  it('reads an authored self instead of deriving it', () => {
    const tree = build(
      [
        { id: 'a', parent: null, value: 10, self: 1 },
        { id: 'b', parent: 'a', value: 4, self: 4 },
      ],
      true,
    );
    expect([...tree.self]).toEqual([1, 4]);
  });

  it('matches 64-bit ids and reads 64-bit values as numbers', () => {
    const tree = build([
      { id: 9007199254740993n, parent: null, value: 12n },
      { id: 9007199254740995n, parent: 9007199254740993n, value: 7n },
    ]);
    expect([...tree.parent]).toEqual([-1, 0]);
    expect([...tree.total]).toEqual([12, 7]);
  });

  describe('matches binary ids by their bytes', () => {
    // ClickHouse sends UUID, IPv6, FixedString(N), Int128, UInt128, Int256 and
    // UInt256 as Arrow FixedSizeBinary; each `raw` call returns a new Uint8Array.
    const bytes = (width: number, seed: number) =>
      Uint8Array.from({ length: width }, (_, i) => (seed * 31 + i * 7) % 256);

    it.each([
      { name: 'UUID, IPv6, FixedString(16), Int128 and UInt128', width: 16 },
      { name: 'Int256 and UInt256', width: 32 },
      { name: 'FixedString(4)', width: 4 },
      { name: 'FixedString(5000), keyed in several calls', width: 5000 },
    ])('$name', ({ width }) => {
      const table = Table.fromArrays(
        {
          ids: [bytes(width, 1), bytes(width, 2), bytes(width, 3)],
          parents: [null, bytes(width, 1), bytes(width, 2)],
          values: [3, 2, 1],
        },
        { types: { ids: fixedSizeBinary(width), parents: fixedSizeBinary(width) } },
      );
      const ids = table.getChild('ids');
      const parents = table.getChild('parents');
      expect(ids.raw(0)).not.toBe(parents.raw(1));
      const tree = buildFlameTree(
        { ids, parentIds: parents, values: table.getChild('values') },
        NAMES,
      );
      expect([...tree.parent]).toEqual([-1, 0, 1]);
    });

    it('LowCardinality(FixedString(4)), read through a dictionary', () => {
      const table = Table.fromArrays(
        {
          ids: [bytes(4, 1), bytes(4, 2)],
          parents: [null, bytes(4, 1)],
          values: [3, 2],
        },
        {
          types: {
            ids: dictionary(fixedSizeBinary(4)),
            parents: dictionary(fixedSizeBinary(4)),
          },
        },
      );
      const tree = buildFlameTree(
        {
          ids: table.getChild('ids'),
          parentIds: table.getChild('parents'),
          values: table.getChild('values'),
        },
        NAMES,
      );
      expect([...tree.parent]).toEqual([-1, 0]);
    });

    it('rejects a repeated binary id, naming it in hex', () => {
      expect(() =>
        build([
          { id: Uint8Array.of(0xab, 0x01), parent: null, value: 3 },
          { id: Uint8Array.of(0xab, 0x01), parent: null, value: 1 },
        ]),
      ).toThrow('node_id (node_id) at row 1 repeats row 0: ab01');
    });

    it('does not match a binary id to a string of the same text', () => {
      // The bytes of 'ab'; a key built from the bytes as text would collide.
      expect(() =>
        build([
          { id: 'ab', parent: null, value: 3 },
          { id: 'c', parent: Uint8Array.of(0x61, 0x62), value: 1 },
        ]),
      ).toThrow('parent_id (parent_id) at row 1 names no row: 6162.');
    });
  });

  describe('matches ids across integer widths', () => {
    const WIDE = { Int64: int64(), UInt64: uint64() };
    const NARROW = {
      Int32: int32(),
      UInt32: uint32(),
      Int16: int16(),
      UInt16: uint16(),
      Int8: int8(),
      UInt8: uint8(),
    };
    const signed = (name: string) => !name.startsWith('U');
    const pairings = Object.entries(WIDE).flatMap(([wide, wideType]) =>
      Object.entries(NARROW).flatMap(([narrow, narrowType]) => [
        { ids: [wide, wideType], parents: [narrow, narrowType] } as const,
        { ids: [narrow, narrowType], parents: [wide, wideType] } as const,
      ]),
    );

    it.each(pairings)('node_id $ids.0 with parent_id $parents.0', ({ ids, parents }) => {
      // A negative id when both columns are signed.
      const root = signed(ids[0]) && signed(parents[0]) ? -1 : 1;
      // A 64-bit column is built from, and reads back as, bigint.
      const asCell = (name: string, value: number | null) =>
        value === null ? null : name in WIDE ? BigInt(value) : value;
      const table = Table.fromArrays(
        {
          ids: [root, 2, 3].map((value) => asCell(ids[0], value)),
          parents: [null, root, 2].map((value) => asCell(parents[0], value)),
          values: [3, 2, 1],
        },
        { types: { ids: ids[1], parents: parents[1] } },
      );
      const tree = buildFlameTree(
        {
          ids: table.getChild('ids'),
          parentIds: table.getChild('parents'),
          values: table.getChild('values'),
        },
        NAMES,
      );
      expect([...tree.parent]).toEqual([-1, 0, 1]);
    });

    it('keeps 64-bit ids above 2^53 exact', () => {
      // 2^53 + 1 and 2^53 + 2 read as one number; as keys they must not collide.
      const table = Table.fromArrays(
        {
          ids: [9007199254740993n, 9007199254740994n, 1n],
          parents: [null, 9007199254740993n, 9007199254740994n],
          values: [3, 2, 1],
        },
        { types: { ids: uint64(), parents: int64() } },
      );
      const tree = buildFlameTree(
        {
          ids: table.getChild('ids'),
          parentIds: table.getChild('parents'),
          values: table.getChild('values'),
        },
        NAMES,
      );
      expect([...tree.parent]).toEqual([-1, 0, 1]);
    });

    it('does not match a string id to a numeric parent_id', () => {
      expect(() =>
        build([
          { id: '1', parent: null, value: 3 },
          { id: '2', parent: 1, value: 1 },
        ]),
      ).toThrow('parent_id (parent_id) at row 1 names no row: 1.');
    });
  });

  it('builds an empty result as a synthetic root of zero', () => {
    const tree = build([]);
    expect({ size: tree.size, total: tree.total[tree.root] }).toEqual({ size: 1, total: 0 });
  });

  it('keeps deep stacks off the call stack', () => {
    const depth = 50_000;
    const rows: NodeRow[] = Array.from({ length: depth }, (_, i) => ({
      id: i,
      parent: i === 0 ? null : i - 1,
      value: depth - i,
    }));
    const tree = build(rows);
    expect({ maxDepth: tree.maxDepth, rootEnd: tree.end[tree.root] }).toEqual({
      maxDepth: depth - 1,
      rootEnd: depth,
    });
  });

  it.each([
    {
      name: 'a repeated id',
      rows: [
        { id: 'a', parent: null, value: 1 },
        { id: 'a', parent: null, value: 1 },
      ],
      message: '@block/flamegraph: node_id (node_id) at row 1 repeats row 0: a',
    },
    {
      name: 'an unknown parent',
      rows: [{ id: 'a', parent: 'gone', value: 1 }],
      message:
        '@block/flamegraph: parent_id (parent_id) at row 0 names no row: gone. ' +
        'Trim nodes by their own value so that every kept node keeps its caller.',
    },
    {
      name: 'a parent cycle',
      rows: [
        { id: 'root', parent: null, value: 3 },
        { id: 'a', parent: 'b', value: 1 },
        { id: 'b', parent: 'a', value: 1 },
      ],
      message: '@block/flamegraph: parent_id (parent_id) at row 1 is part of a parent cycle',
    },
    {
      name: 'a negative value',
      rows: [{ id: 'a', parent: null, value: -1 }],
      message: '@block/flamegraph: value (value) at row 0 is not a non-negative number: -1',
    },
  ])('rejects $name', ({ rows, message }) => {
    let error: unknown;
    try {
      build(rows);
    } catch (caught) {
      error = caught;
    }
    expect(FlameGraphDataError.is(error) && error.message).toBe(message);
  });
});
