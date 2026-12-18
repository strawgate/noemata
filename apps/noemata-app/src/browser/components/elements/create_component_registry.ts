import type { Keys } from '@noemata/std-types/keys.ts';
import { Registry } from '@noemata/frames/shared/blocks/runtime/registry.ts';
import type { FactoryLoader } from '@noemata/frames/shared/blocks/runtime/registry.ts';
import type { Component } from '@noemata/frames/browser/components/component.ts';
import type { Element } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { CoreComponentKey } from './core_components.ts';

type ElementType = Keys<Element>;

/**
 * A component loader that returns any `Component` variant. The generic
 * `Component` type is contravariant in its props, so specific component
 * types (e.g. `Component<ElementTextInput>`) are not directly assignable
 * to `Component`. We use this alias to accept any component function.
 */
type AnyComponent = Component<any>;

type ComponentLoaders = Record<ElementType, FactoryLoader<AnyComponent> | CoreComponent>;

/** Marks an element type whose component sits in the core module, `core_components.ts`. */
interface CoreComponent {
  core: CoreComponentKey;
}

function core(key: CoreComponentKey): CoreComponent {
  return { core: key };
}

const componentLoaders: ComponentLoaders = {
  '@element/accordion': core('@element/accordion'),
  '@element/badge': core('@element/badge'),
  '@element/box': core('@element/box'),
  '@element/button': core('@element/button'),
  '@element/checkbox': core('@element/checkbox'),
  '@element/drawer': core('@element/drawer'),
  '@element/facet': core('@element/facet'),
  '@element/fragment': core('@element/fragment'),
  '@element/grid': core('@element/grid'),
  '@element/grid_item': core('@element/grid_item'),
  '@element/icon': core('@element/icon'),
  '@element/inspectable': core('@element/inspectable'),
  '@element/layers': core('@element/layers'),
  '@element/lazy': core('@element/lazy'),
  '@element/link': core('@element/link'),
  '@element/option': core('@element/option'),
  '@element/page': core('@element/page'),
  '@element/pagination': core('@element/pagination'),
  '@element/panel': core('@element/panel'),
  '@element/progress': core('@element/progress'),
  '@element/redirect': core('@element/redirect'),
  '@element/sidebar': core('@element/sidebar'),
  '@element/stack': core('@element/stack'),
  '@element/switch': core('@element/switch'),
  '@element/steps': core('@element/steps'),
  '@element/tabs': core('@element/tabs'),
  '@element/text': core('@element/text'),
  '@element/tooltip': core('@element/tooltip'),
  '@element/skeleton': core('@element/skeleton'),
  '@element/empty': core('@element/empty'),
  '@element/code': async () => {
    const { CodeComponent } = await import('./code/code_component.tsx');
    return () => CodeComponent;
  },
  '@element/crosshair': async () => {
    const { CrosshairComponent } = await import('./crosshair/crosshair_component.tsx');
    return () => CrosshairComponent;
  },
  '@element/md': async () => {
    const { MdComponent } = await import('./md/md_component.tsx');
    return () => MdComponent;
  },
  '@element/plot': async () => {
    const { PlotComponent } = await import('./plot/plot_component.tsx');
    return () => PlotComponent;
  },
  '@element/form': async () => {
    const { FormComponent } = await import('./form/form_component.tsx');
    return () => FormComponent;
  },
  '@element/timerange': async () => {
    const { TimerangeComponent } = await import('./timerange/timerange_component.tsx');
    return () => TimerangeComponent;
  },
  '@element/search': async () => {
    const { SearchComponent } = await import('./search/search_component.tsx');
    return () => SearchComponent;
  },
  '@element/filter_bar': async () => {
    const { FilterBarComponent } = await import('./filter_bar/filter_bar_component.tsx');
    return () => FilterBarComponent;
  },
  '@element/table': async () => {
    const { TableComponent } = await import('./table/table_component.tsx');
    return () => TableComponent;
  },
  '@element/column_selector': async () => {
    const { ColumnSelectorComponent } = await import('./table/column_selector_component.tsx');
    return () => ColumnSelectorComponent;
  },
  '@element/flamegraph': async () => {
    const { FlameGraphComponent } = await import('./flamegraph/flamegraph_component.tsx');
    return () => FlameGraphComponent;
  },
  '@element/waterfall': async () => {
    const { WaterfallComponent } = await import('./waterfall/waterfall_component.tsx');
    return () => WaterfallComponent;
  },
  '@element/timeline': async () => {
    const { TimelineComponent } = await import('./timeline/timeline_component.tsx');
    return () => TimelineComponent;
  },
  '@element/graph': async () => {
    const { GraphComponent } = await import('./graph/graph_component.tsx');
    return () => GraphComponent;
  },
  '@element/waffle': async () => {
    const { WaffleComponent } = await import('./waffle/waffle_component.tsx');
    return () => WaffleComponent;
  },
  '@element/treemap': async () => {
    const { TreemapComponent } = await import('./treemap/treemap_component.tsx');
    return () => TreemapComponent;
  },
  '@element/arc': async () => {
    const { ArcComponent } = await import('./arc/arc_component.tsx');
    return () => ArcComponent;
  },
  '@element/stat': async () => {
    const { StatComponent } = await import('./stat/stat_component.tsx');
    return () => StatComponent;
  },
  '@element/kv': async () => {
    const { KvComponent } = await import('./kv/kv_component.tsx');
    return () => KvComponent;
  },
  '@element/session': async () => {
    const { SessionComponent } = await import('./session/session_component.tsx');
    return () => SessionComponent;
  },
};

/**
 * Create a component `Registry` with all known element types registered.
 *
 * The `ComponentLoaders` type enforces that every element type in the
 * `Element` union has a registered loader — adding a new element type
 * without a loader causes a compile error.
 */
export function createComponentRegistry(): Registry<AnyComponent> {
  const registry = new Registry<AnyComponent>();
  const coreTypes: CoreComponentKey[] = [];

  for (const [type, loader] of Object.entries(componentLoaders) as [
    ElementType,
    ComponentLoaders[ElementType],
  ][]) {
    if ('core' in loader) {
      coreTypes.push(loader.core);
    } else {
      registry.register(type, loader);
    }
  }
  // The core components share one module, so the bundler emits one chunk for
  // them. Loading any of them loads and fulfills all of them.
  registry.registerGroup(
    coreTypes,
    async () => (await import('./core_components.ts')).coreComponents,
  );

  return registry;
}
