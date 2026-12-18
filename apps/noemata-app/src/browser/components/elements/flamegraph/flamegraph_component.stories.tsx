import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from '../testing/element_story.tsx';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { settleQuery } from '../testing/settle_query.ts';
import { TransitionHarness } from '../testing/transition_harness.tsx';
import { serviceProfile, wideProfile, type FlameFixtureRow } from './flamegraph_fixtures.ts';

const meta = preview.meta({
  title: '@element/flamegraph',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

function frame(children: ReactNode) {
  return (
    <Box w="100vw" h="100vh" p="lg">
      <Box w="100%" h="100%" display="flex" flexDirection="column">
        {children}
      </Box>
    </Box>
  );
}

const SERVICES = serviceProfile();

/** The channels every story binds, over the fixture's columns. */
function flamegraph(rows: FlameFixtureRow[], props: Record<string, unknown> = {}): Block {
  return {
    '@block/flamegraph': {
      title: 'CPU time',
      from: { '@expr/data_table': rows },
      node_id: 'node_id',
      parent_id: 'parent_id',
      label: 'label',
      value: 'value',
      self: 'self',
      detail: 'detail',
      color: 'frame_type',
      scales: {
        color: { range: { palette: 'profile_frame_type' } },
        value: { format: 'duration' },
      },
      ...props,
    },
  } as Block;
}

export const Default = meta.story({
  name: 'Default (frame types, icicle)',
  render: () => frame(<ElementStory block={flamegraph(SERVICES)} />),
});

export const Flame = meta.story({
  name: 'Flame orientation',
  render: () => frame(<ElementStory block={flamegraph(SERVICES, { orientation: 'flame' })} />),
});

export const WarmPalette = meta.story({
  name: 'Default palette (no color column)',
  render: () =>
    frame(
      <ElementStory
        block={{
          '@block/flamegraph': {
            title: 'CPU time',
            from: { '@expr/data_table': SERVICES },
            node_id: 'node_id',
            parent_id: 'parent_id',
            label: 'label',
            value: 'value',
            scales: { value: { format: 'duration' } },
          },
        }}
      />,
    ),
});

const WIDE = wideProfile();

export const LargeProfile = meta.story({
  name: `Large profile (${WIDE.length.toLocaleString()} nodes)`,
  render: () => frame(<ElementStory block={flamegraph(WIDE, { title: 'Fleet CPU' })} />),
});

export const Search = meta.story({
  name: 'Search',
  render: () => frame(<ElementStory block={flamegraph(SERVICES)} />),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('searchbox', { name: 'Search frames' });
    await userEvent.type(input, 'tcp_|SSL');
    await waitFor(() => expect(canvas.getByText(/frames · /)).toBeTruthy());
  },
});

export const OpenDetails = meta.story({
  name: 'Open details in a drawer',
  render: () =>
    frame(
      <ElementStory
        block={flamegraph(SERVICES, {
          as: 'selected',
          node_trigger: {
            click: {
              '@block/drawer': {
                title: { '@expr/handlebars': '{{label}}' },
                size: 'sm',
                '@block/kv': {
                  from: 'selected',
                  columns: [
                    { title: 'Total', value: 'value', format: 'duration' },
                    { title: 'Self', value: 'self', format: 'duration' },
                    { title: 'Frame type', value: 'frame_type' },
                    { title: 'Location', value: 'detail' },
                  ],
                },
              },
            },
          },
        })}
      />,
    ),
});

export const Links = meta.story({
  name: 'Links (peek)',
  render: () =>
    frame(
      <ElementStory
        block={flamegraph(SERVICES, {
          as: 'selected',
          node_trigger: {
            peek: {
              link: {
                to: {
                  url: { '@expr/handlebars': 'https://github.com/search?type=code&q={{label}}' },
                  label: { '@expr/handlebars': 'Search code for {{label}}' },
                },
              },
              click: {
                '@block/drawer': {
                  title: { '@expr/handlebars': '{{label}}' },
                  size: 'sm',
                  '@block/kv': {
                    from: 'selected',
                    columns: [
                      { title: 'Total', value: 'value', format: 'duration' },
                      { title: 'Location', value: 'detail' },
                    ],
                  },
                },
              },
            },
          },
        })}
      />,
    ),
});

/** Re-samples the profile every two seconds, as a live panel refreshes. */
function useRefreshingProfile(): FlameFixtureRow[] {
  const [seed, setSeed] = useState(7);
  useEffect(() => {
    const id = window.setInterval(() => setSeed((s) => s + 1), 2000);
    return () => window.clearInterval(id);
  }, []);
  return useMemo(() => serviceProfile(20_000, seed), [seed]);
}

export const RefreshKeepsZoom = meta.story({
  name: 'Refresh keeps the zoom (2s tick)',
  render: () => {
    const Inner = () => <ElementStory block={flamegraph(useRefreshingProfile())} />;
    return frame(<Inner />);
  },
});

export const EmptyState = meta.story({
  name: 'Empty state',
  render: () => frame(<ElementStory block={flamegraph([])} />),
});

/** Stable block factory for the transition harness; the query carries the refetch nonce. */
function transitionBlock(query: string): Block {
  return flamegraph([], { from: { '@expr/query': query } });
}

const TRANSITION_ROWS = serviceProfile(2_000);

function transitionTable(variant: 'data' | 'empty'): Table {
  const rows = variant === 'empty' ? [] : TRANSITION_ROWS;
  return Table.fromArrays({
    node_id: rows.map((row) => row.node_id),
    parent_id: rows.map((row) => row.parent_id),
    label: rows.map((row) => row.label),
    value: rows.map((row) => row.value),
    self: rows.map((row) => row.self),
    detail: rows.map((row) => row.detail),
    frame_type: rows.map((row) => row.frame_type),
  });
}

export const Transitions = meta.story({
  name: 'Transitions (loading → resolved → refetch → error)',
  render: () => (
    <TransitionHarness
      frameId="flamegraph-transitions"
      makeBlock={transitionBlock}
      makeTable={transitionTable}
      height="360px"
    />
  ),
  play: async ({ canvasElement, step }) => {
    const canvas = within(canvasElement);
    await step('first load shows a skeleton', async () => {
      await canvas.findByTestId('block-skeleton');
    });
    await step('resolves to a flame graph', async () => {
      await settleQuery(canvas, 'Resolve');
      await canvas.findByRole('img', { name: /Flame graph of/ });
    });
    await step('refetch holds the flame graph under a loading overlay', async () => {
      await userEvent.click(canvas.getByRole('button', { name: 'Refetch' }));
      await canvas.findByTestId('block-loading-overlay');
      expect(canvas.getByRole('img', { name: /Flame graph of/ })).toBeTruthy();
    });
    await step('refetch failure holds the flame graph under an error overlay', async () => {
      await settleQuery(canvas, 'Reject');
      await canvas.findByRole('alert');
      expect(canvas.getByRole('img', { name: /Flame graph of/ })).toBeTruthy();
    });
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  render: () => (
    <Box p="lg">
      <HeightMatrix render={() => <ElementStory block={flamegraph(serviceProfile(4_000))} />} />
    </Box>
  ),
});
