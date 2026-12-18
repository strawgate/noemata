import { describe, expect, it } from 'vitest';
import { buildFlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import { Table } from '@noemata/table/table.ts';
import { fitLabel } from './flame_draw.ts';
import {
  compileSearch,
  deepestContaining,
  depthAt,
  easeStandard,
  formatPercent,
  nodeAt,
  panDomain,
  pathTo,
  ROW_HEIGHT,
  rowTop,
  searchTree,
  zoomDomain,
} from './flame_view.ts';

/**
 * Rows 0–4: `main` (10) calls `render` (6) and `parse` (3); `render` calls
 * `parse` (4), a recursion-like repeat of the label.
 */
const LABELS = ['main', 'parse', 'render', 'parse', 'idle'];
const nodes = Table.fromArrays({
  node_id: [0, 1, 2, 3, 4],
  parent_id: [null, 0, 0, 2, null],
  value: [10, 3, 6, 4, 0],
});
const tree = buildFlameTree(
  {
    ids: nodes.getChild('node_id'),
    parentIds: nodes.getChild('parent_id'),
    values: nodes.getChild('value'),
  },
  { node_id: 'node_id', parent_id: 'parent_id', value: 'value' },
);
const labelOf = (node: number) => (node < LABELS.length ? LABELS[node]! : 'all');

describe('nodeAt', () => {
  it.each([
    { depth: 1, v: 0, node: 0 },
    { depth: 2, v: 5.9, node: 2 },
    { depth: 2, v: 6, node: 1 },
    { depth: 2, v: 9.5, node: -1 },
    { depth: 3, v: 3.9, node: 3 },
    { depth: 3, v: 4, node: -1 },
  ])('finds node $node at value $v on depth $depth', ({ depth, v, node }) => {
    expect(nodeAt(tree, depth, v)).toBe(node);
  });
});

describe('rows', () => {
  it('stacks icicle rows down from the top and flame rows up from the bottom', () => {
    const box = 200;
    expect({
      icicle: [rowTop(0, 'icicle', box), rowTop(2, 'icicle', box)],
      flame: [rowTop(0, 'flame', box), rowTop(2, 'flame', box)],
    }).toEqual({
      icicle: [0, 2 * ROW_HEIGHT],
      flame: [box - ROW_HEIGHT, box - 3 * ROW_HEIGHT],
    });
  });

  it('maps a content offset back to the depth drawn there', () => {
    const box = 200;
    expect({
      icicle: depthAt(ROW_HEIGHT * 1.5, tree, 'icicle', box),
      flame: depthAt(box - ROW_HEIGHT * 0.5, tree, 'flame', box),
      outside: depthAt(ROW_HEIGHT * 10, tree, 'icicle', box),
    }).toEqual({ icicle: 1, flame: 0, outside: -1 });
  });
});

describe('search', () => {
  it('counts a match nested under another match once in the matched value', () => {
    const result = searchTree(tree, labelOf, compileSearch('parse')!);
    expect({ count: result.count, value: result.value, matched: [...result.matches] }).toEqual({
      count: 2,
      value: 7,
      matched: [0, 1, 0, 1, 0, 0],
    });
    const nested = searchTree(tree, labelOf, compileSearch('render|parse')!);
    expect({ count: nested.count, value: nested.value }).toEqual({ count: 3, value: 9 });
  });

  it('falls back to a substring for an invalid expression and ignores a blank query', () => {
    expect({
      invalid: compileSearch('operator()(')!('Foo::operator()(int)'),
      caseless: compileSearch('PARSE')!('parse'),
      blank: compileSearch('   '),
    }).toEqual({ invalid: true, caseless: true, blank: null });
  });
});

describe('labels and numbers', () => {
  it('truncates a label to whole glyphs with an ellipsis', () => {
    expect([
      fitLabel('runtime.mallocgc', 200, 7),
      fitLabel('runtime.mallocgc', 70, 7),
      fitLabel('runtime.mallocgc', 10, 7),
    ]).toEqual(['runtime.mallocgc', 'runtime.m…', '']);
  });

  it('formats shares with more precision below ten percent', () => {
    expect([0, 0.00001, 0.0123, 0.456, 1].map(formatPercent)).toEqual([
      '0%',
      '<0.01%',
      '1.23%',
      '45.6%',
      '100.0%',
    ]);
  });

  it('eases from 0 to 1 without overshooting', () => {
    const samples = [0, 0.25, 0.5, 0.75, 1].map(easeStandard);
    expect(samples[0]).toBe(0);
    expect(samples[4]).toBe(1);
    expect(samples.every((value, i) => i === 0 || value > samples[i - 1]!)).toBe(true);
  });

  it('lists the path from the root', () => {
    expect(pathTo(tree, 3).map(labelOf)).toEqual(['all', 'main', 'render', 'parse']);
  });
});

describe('free zoom', () => {
  // The synthetic root spans 0–10: `main` 0–10, `render` 0–6, `parse` 6–9.
  it('scales around the pointer and stays inside the root', () => {
    expect({
      in: zoomDomain(tree, { x0: 0, x1: 10 }, 5, 0.5),
      atEdge: zoomDomain(tree, { x0: 0, x1: 10 }, 0, 0.5),
      outPastRoot: zoomDomain(tree, { x0: 2, x1: 4 }, 3, 100),
      outAgainstEdge: zoomDomain(tree, { x0: 7, x1: 9 }, 8, 2),
    }).toEqual({
      in: { x0: 2.5, x1: 7.5 },
      atEdge: { x0: 0, x1: 5 },
      outPastRoot: { x0: 0, x1: 10 },
      outAgainstEdge: { x0: 6, x1: 10 },
    });
  });

  it('pans within the root', () => {
    expect([
      panDomain(tree, { x0: 2, x1: 4 }, 3),
      panDomain(tree, { x0: 2, x1: 4 }, -5),
      panDomain(tree, { x0: 2, x1: 4 }, 10),
    ]).toEqual([
      { x0: 5, x1: 7 },
      { x0: 0, x1: 2 },
      { x0: 8, x1: 10 },
    ]);
  });

  it('finds the deepest frame that covers a domain', () => {
    expect({
      insideRender: labelOf(deepestContaining(tree, { x0: 1, x1: 3 })),
      insideNestedParse: labelOf(deepestContaining(tree, { x0: 0.5, x1: 3.5 })),
      acrossCallees: labelOf(deepestContaining(tree, { x0: 5, x1: 7 })),
      whole: labelOf(deepestContaining(tree, { x0: 0, x1: 10 })),
    }).toEqual({
      insideRender: 'parse',
      insideNestedParse: 'parse',
      acrossCallees: 'main',
      whole: 'main',
    });
  });
});
