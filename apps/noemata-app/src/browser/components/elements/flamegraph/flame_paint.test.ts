import { describe, expect, it } from 'vitest';
import { uint64 } from '@uwdata/flechette';
import { buildFlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import { Table } from '@noemata/table/table.ts';
import { buildFlamePalette } from './flame_paint.ts';

const nodes = Table.fromArrays({
  node_id: [0, 1, 2],
  parent_id: [null, null, 0],
  value: [5, 3, 2],
  frame_type: ['kernel', null, 'jvm'],
  reading: [2, 5, 9],
});
const tree = buildFlameTree(
  {
    ids: nodes.getChild('node_id'),
    parentIds: nodes.getChild('parent_id'),
    values: nodes.getChild('value'),
  },
  { node_id: 'node_id', parent_id: 'parent_id', value: 'value' },
);
const LABELS = ['main', 'gc', 'main'];
const labelOf = (node: number) => LABELS[node] ?? 'all';

/** Theme tokens resolve to their names, so assertions read which token was used. */
const resolve = (color: string) => color;

describe('buildFlamePalette', () => {
  it('gives each label a stable warm colour and the synthetic root a neutral one', () => {
    const palette = buildFlamePalette({
      tree,
      labelOf,
      color: undefined,
      colorMode: 'light',
      resolve,
    });
    expect({
      sameLabelSameFill: palette.paintOf(0).fill === palette.paintOf(2).fill,
      warm: palette.paintOf(1).fill.startsWith('hsl('),
      root: palette.paintOf(tree.root).fill,
      legend: palette.legend,
    }).toEqual({
      sameLabelSameFill: true,
      warm: true,
      root: 'var(--chakra-colors-bg-emphasized)',
      legend: [],
    });
  });

  it('colours by the color channel and keys only the values present', () => {
    const palette = buildFlamePalette({
      tree,
      labelOf,
      color: {
        values: nodes.getChild('frame_type'),
        readings: ['kernel', 'jvm'],
        channel: {
          kind: 'categorical',
          scale: {
            domain: ['kernel', 'native', 'jvm'],
            range: ['#0000ff', '#00ff00', '#ff0000'],
          },
        },
      },
      colorMode: 'light',
      resolve,
    });
    expect({
      fills: [0, 1, 2].map((node) => palette.paintOf(node).fill),
      legend: palette.legend.map((entry) => entry.label),
    }).toEqual({
      fills: ['#0000ff', 'var(--chakra-colors-bg-emphasized)', '#ff0000'],
      legend: ['kernel', 'jvm'],
    });
  });

  it('ramps over a 64-bit integer column, as ClickHouse returns a sum', () => {
    const big = Table.fromArrays({ reading: [2n, 5n, 9n] }, { types: { reading: uint64() } });
    const fills = (values: Table, readings: readonly unknown[]) => {
      const palette = buildFlamePalette({
        tree,
        labelOf,
        color: { values: values.getChild('reading'), readings, channel: { kind: 'numeric' } },
        colorMode: 'light',
        resolve,
      });
      return [0, 1, 2].map((node) => palette.paintOf(node).fill);
    };
    expect(fills(big, [2n, 9n])).toEqual(fills(nodes, [2, 9]));
  });
});
