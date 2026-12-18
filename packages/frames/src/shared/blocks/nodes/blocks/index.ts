import type { ValuesType } from 'utility-types';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import type { Keys } from '@noemata/std-types/keys.ts';
import type { ELEMENT_FRAGMENT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { ElementAccordion } from '@noemata/frames/shared/blocks/nodes/blocks/accordion/accordion_element.ts';
import type { ElementBadge } from '@noemata/frames/shared/blocks/nodes/blocks/badge/badge_element.ts';
import type { ElementBox } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import type { ElementButton } from '@noemata/frames/shared/blocks/nodes/blocks/button/button_element.ts';
import type { BlockAction } from '@noemata/frames/shared/blocks/nodes/blocks/action/action_block.ts';
import type { ElementCheckbox } from '@noemata/frames/shared/blocks/nodes/blocks/checkbox/checkbox_element.ts';
import type { ElementForm } from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import type { ElementCode } from '@noemata/frames/shared/blocks/nodes/blocks/code/code_element.ts';
import type { ElementCrosshair } from '@noemata/frames/shared/blocks/nodes/blocks/crosshair/crosshair_element.ts';
import type { ElementDrawer } from '@noemata/frames/shared/blocks/nodes/blocks/drawer/drawer_element.ts';
import type {
  ElementGrid,
  ElementGridItem,
} from '@noemata/frames/shared/blocks/nodes/blocks/grid/grid_element.ts';
import type { ElementIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import type { ElementLayers } from '@noemata/frames/shared/blocks/nodes/blocks/layers/layers_element.ts';
import type { ElementLazy } from '@noemata/frames/shared/blocks/nodes/blocks/lazy/lazy_element.ts';
import type { ElementLink } from '@noemata/frames/shared/blocks/nodes/blocks/link/link_element.ts';
import type { ElementMd } from '@noemata/frames/shared/blocks/nodes/blocks/md/md_element.ts';
import type { ElementPage } from '@noemata/frames/shared/blocks/nodes/blocks/page/page_element.ts';
import type { ElementPanel } from '@noemata/frames/shared/blocks/nodes/blocks/panel/panel_element.ts';
import type { ElementProgress } from '@noemata/frames/shared/blocks/nodes/blocks/progress/progress_element.ts';
import type { ElementRedirect } from '@noemata/frames/shared/blocks/nodes/blocks/redirect/redirect_element.ts';
import type { ElementSidebar } from '@noemata/frames/shared/blocks/nodes/blocks/sidebar/sidebar_element.ts';
import type { ElementStack } from '@noemata/frames/shared/blocks/nodes/blocks/stack/stack_element.ts';
import type { ElementSwitch } from '@noemata/frames/shared/blocks/nodes/blocks/switch/switch_element.ts';
import type { ElementSteps } from '@noemata/frames/shared/blocks/nodes/blocks/steps/steps_element.ts';
import type { ElementTabs } from '@noemata/frames/shared/blocks/nodes/blocks/tabs/tabs_element.ts';
import type { ElementText } from '@noemata/frames/shared/blocks/nodes/blocks/text/text_element.ts';
import type { ElementTooltip } from '@noemata/frames/shared/blocks/nodes/blocks/tooltip/tooltip_element.ts';
import type { ElementSkeleton } from '@noemata/frames/shared/blocks/nodes/blocks/skeleton/skeleton_schema.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { ElementPlot } from '@noemata/frames/shared/blocks/nodes/blocks/plot/element_plot.ts';
import type { ElementOption } from '@noemata/frames/shared/blocks/nodes/blocks/option/option_element.ts';
import type { ElementFacet } from '@noemata/frames/shared/blocks/nodes/blocks/facet/facet_element.ts';
import type { ElementFilterBar } from '@noemata/frames/shared/blocks/nodes/blocks/filter_bar/filter_bar_element.ts';
import { type ElementPagination } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_element.ts';
import { type ElementTimerange } from '@noemata/frames/shared/blocks/nodes/blocks/timerange/timerange_element.ts';
import { type ElementSearch } from '@noemata/frames/shared/blocks/nodes/blocks/search/search_element.ts';
import {
  type ElementColumnSelector,
  type ElementTable,
} from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import type { ElementWaterfall } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { ElementFlameGraph } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flamegraph_element.ts';
import type { ElementTimeline } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { type ElementGraph } from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import { type ElementTreemap } from '@noemata/frames/shared/blocks/nodes/blocks/treemap/treemap_element.ts';
import { type ElementWaffle } from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import { type ElementArc } from '@noemata/frames/shared/blocks/nodes/blocks/arc/arc_element.ts';
import type { ElementStat } from '@noemata/frames/shared/blocks/nodes/blocks/stat/stat_element.ts';
import type { ElementSession } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_element.ts';
import { type ElementKV } from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_element.ts';
import type { ElementInspectable } from '@noemata/frames/shared/blocks/nodes/blocks/inspectable/inspectable.ts';
import { type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';

export type Element =
  | ElementAccordion
  | ElementBadge
  | ElementBox
  | ElementButton
  | ElementDrawer
  | ElementCheckbox
  | ElementForm
  | ElementCode
  | ElementCrosshair
  | ElementGrid
  | ElementGridItem
  | ElementIcon
  | ElementLink
  | ElementMd
  | ElementPage
  | ElementPanel
  | ElementPlot
  | ElementProgress
  | ElementRedirect
  | ElementSidebar
  | ElementStack
  | ElementSteps
  | ElementSwitch
  | ElementTabs
  | ElementText
  | ElementTooltip
  | ElementSkeleton
  | ElementEmpty
  | ElementOption
  | ElementFacet
  | ElementFragment
  | ElementPagination
  | ElementTimerange
  | ElementSearch
  | ElementFilterBar
  | ElementTable
  | ElementColumnSelector
  | ElementWaterfall
  | ElementFlameGraph
  | ElementTimeline
  | ElementGraph
  | ElementTreemap
  | ElementWaffle
  | ElementArc
  | ElementStat
  | ElementKV
  | ElementSession
  | ElementLayers
  | ElementLazy
  | ElementInspectable;
export type ElementId = Keys<Element>;

/**
 * Internal fragment element. Groups children without producing a
 * visible UI node. Used by `@block/fragment` and `@block/foreach`.
 */
export type ElementFragmentInput = {
  children: NodeChildren | null;
  /**
   * Set when `children` is a record of list items by item key. The snapshot
   * then holds the items as an array in the record's order, and each item's
   * node follows its key.
   */
  keyed?: true;
};

export type ElementFragment = {
  [K in typeof ELEMENT_FRAGMENT]: ElementFragmentInput;
};

/** A block or element, or the internal action block an activator mounts. */
export type Node = Block | Element | BlockAction;

/**
 * A single child node — either a block or an element.
 */
type ChildEntry = Block | Element;

/**
 * Concrete children for element input types.
 * A single child, an array, or a keyed record.
 * Restricts to registered Block/Element types.
 */
export type NodeChildren = ChildEntry | ChildEntry[] | Record<string, ChildEntry>;

export function element<T extends ElementId>(
  type: T,
  props: ValuesType<ExtractVariant<Element, T>>,
): ExtractVariant<Element, T>;
export function element<T extends Element>(element: T): T;
export function element(
  ...args: [type: ElementId, props: ValuesType<Element>] | [type: Element]
): Element {
  if (args.length === 1) {
    return args[0];
  }

  const [type, props] = args;

  return { [type]: props } as Element;
}
