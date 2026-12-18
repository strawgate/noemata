import {
  BLOCK_ACTION,
  BLOCK_CONTEXT,
  BLOCK_FRAGMENT,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Reducer } from '../runtime/reducer.ts';
import { Registry } from '../runtime/registry.ts';
import type { CoreBlockKey } from './core_block_reducers.ts';

/** Extracts all `@block/...` keys from the Block union. */
type BlockTypeKeys<T> = T extends Record<infer K, unknown> ? K & `@block/${string}` : never;

type BlockKeys =
  BlockTypeKeys<Block> | typeof BLOCK_CONTEXT | typeof BLOCK_FRAGMENT | typeof BLOCK_ACTION;

/** Registered block types that frame files cannot name. */
export const INTERNAL_BLOCK_TYPES: ReadonlySet<string> = new Set([BLOCK_ACTION]);

function registerBlock(
  registry: Registry<Reducer>,
  type: BlockKeys,
  loader: () => Promise<{ default: Reducer }>,
) {
  registry.register(type, async () => {
    const mod = await loader();
    return () => mod.default;
  });
}

/** Marks a block type whose reducer sits in the core module, `core_block_reducers.ts`. */
interface CoreBlock {
  core: CoreBlockKey;
}

function core(key: CoreBlockKey): CoreBlock {
  return { core: key };
}

const blockLoaders: Record<BlockKeys, (() => Promise<{ default: Reducer }>) | CoreBlock> = {
  [BLOCK_CONTEXT]: core(BLOCK_CONTEXT),
  [BLOCK_FRAGMENT]: core(BLOCK_FRAGMENT),
  [BLOCK_ACTION]: () => import('../nodes/blocks/action/action_block.ts'),
  '@block/accordion': core('@block/accordion'),
  '@block/box': core('@block/box'),
  '@block/button': core('@block/button'),
  '@block/case': core('@block/case'),
  '@block/checkbox': core('@block/checkbox'),
  '@block/column': core('@block/column'),
  '@block/cycle': core('@block/cycle'),
  '@block/facet': core('@block/facet'),
  '@block/field_filter': core('@block/field_filter'),
  '@block/filter_context': core('@block/filter_context'),
  '@block/foreach': core('@block/foreach'),
  '@block/form': () => import('../nodes/blocks/form/form_reducer.ts'),
  '@block/grid': core('@block/grid'),
  '@block/layers': core('@block/layers'),
  '@block/lazy': core('@block/lazy'),
  '@block/link': core('@block/link'),
  '@block/option': core('@block/option'),
  '@block/page': core('@block/page'),
  '@block/pagination': core('@block/pagination'),
  '@block/panel': core('@block/panel'),
  '@block/progress': core('@block/progress'),
  '@block/redirect': core('@block/redirect'),
  '@block/query_bar': core('@block/query_bar'),
  '@block/row': core('@block/row'),
  '@block/sidebar': core('@block/sidebar'),
  '@block/steps': core('@block/steps'),
  '@block/switch': core('@block/switch'),
  '@block/outlet': () => import('../nodes/blocks/outlet/outlet_reducer.ts'),
  '@block/tabs': core('@block/tabs'),
  '@block/text': core('@block/text'),
  '@block/tooltip': core('@block/tooltip'),
  '@block/use': core('@block/use'),
  '@block/use_lazy': core('@block/use_lazy'),
  '@block/badge': core('@block/badge'),
  // Trivial layout reducer and the delegation target of @block/column /
  // @block/row — kept in the core chunk so a column never suspends mid-render
  // waiting for a separate stack chunk to load.
  '@block/stack': core('@block/stack'),
  '@block/crosshair': () => import('../nodes/blocks/crosshair/crosshair_reducer.ts'),
  '@block/code': () => import('../nodes/blocks/code/code_reducer.ts'),
  '@block/banner': () => import('../nodes/blocks/banner/banner_reducer.ts'),
  '@block/icon': () => import('../nodes/blocks/icon/icon_reducer.ts'),
  '@block/md': () => import('../nodes/blocks/md/md_reducer.ts'),
  '@block/plot': () => import('../nodes/blocks/plot/plot_reducer.ts'),
  '@block/timerange': () => import('../nodes/blocks/timerange/timerange_reducer.ts'),
  '@block/search': () => import('../nodes/blocks/search/search_reducer.ts'),
  '@block/filter_bar': () => import('../nodes/blocks/filter_bar/filter_bar_reducer.ts'),
  '@block/drawer': () => import('../nodes/blocks/drawer/drawer_reducer.ts'),
  '@block/table': () => import('../nodes/blocks/table/table_reducer.ts'),
  '@block/waterfall': () => import('../nodes/blocks/waterfall/waterfall_reducer.ts'),
  '@block/flamegraph': () => import('../nodes/blocks/flamegraph/flamegraph_reducer.ts'),
  '@block/timeline': () => import('../nodes/blocks/timeline/timeline_reducer.ts'),
  '@block/graph': () => import('../nodes/blocks/graph/graph_reducer.ts'),
  '@block/treemap': () => import('../nodes/blocks/treemap/treemap_reducer.ts'),
  '@block/waffle': () => import('../nodes/blocks/waffle/waffle_reducer.ts'),
  '@block/arc': () => import('../nodes/blocks/arc/arc_reducer.ts'),
  '@block/stat': () => import('../nodes/blocks/stat/stat_reducer.ts'),
  '@block/kv': () => import('../nodes/blocks/kv/kv_reducer.ts'),
  '@block/session': () => import('../nodes/blocks/session/session_reducer.ts'),
  '@block/workflows': () => import('../nodes/blocks/workflows/workflows_reducer.ts'),
  '@block/from_block_json': () =>
    import('../nodes/blocks/from_block_json/from_block_json_reducer.ts'),
  '@block/frame': () => import('../nodes/blocks/frame/frame_reducer.ts'),
};

/**
 * Creates a `Registry<Reducer>` with loaders for all known block types.
 * Registration is type-safe: every key in the `Block` union must be
 * registered here.
 */
export function createBlockRegistry(): Registry<Reducer> {
  const registry = new Registry<Reducer>();

  const coreTypes: CoreBlockKey[] = [];
  for (const [key, loader] of Object.entries(blockLoaders)) {
    if ('core' in loader) {
      coreTypes.push(loader.core);
    } else {
      registerBlock(registry, key as BlockKeys, loader);
    }
  }
  // The core reducers share one module, so the bundler emits one chunk for
  // them. Loading any of them loads and fulfills all of them.
  registry.registerGroup(
    coreTypes,
    async () => (await import('./core_block_reducers.ts')).coreBlockReducers,
  );

  return registry;
}
