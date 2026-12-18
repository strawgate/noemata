import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Keys } from '@noemata/std-types/keys.ts';
import type { BlockAccordion } from '@noemata/frames-schema/blocks/nodes/blocks/accordion/accordion_schema.ts';
import { blockAccordionSchema } from '@noemata/frames-schema/blocks/nodes/blocks/accordion/accordion_schema.ts';
import type { BlockBadge } from '@noemata/frames-schema/blocks/nodes/blocks/badge/badge_schema.ts';
import { blockBadgeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/badge/badge_schema.ts';
import type { BlockBanner } from '@noemata/frames-schema/blocks/nodes/blocks/banner/banner_schema.ts';
import { blockBannerSchema } from '@noemata/frames-schema/blocks/nodes/blocks/banner/banner_schema.ts';
import type { BlockBox } from '@noemata/frames-schema/blocks/nodes/blocks/box/box_schema.ts';
import { blockBoxSchema } from '@noemata/frames-schema/blocks/nodes/blocks/box/box_schema.ts';
import type { BlockButton } from '@noemata/frames-schema/blocks/nodes/blocks/button/button_schema.ts';
import { blockButtonSchema } from '@noemata/frames-schema/blocks/nodes/blocks/button/button_schema.ts';
import type { BlockCheckbox } from '@noemata/frames-schema/blocks/nodes/blocks/checkbox/checkbox_schema.ts';
import { blockCheckboxSchema } from '@noemata/frames-schema/blocks/nodes/blocks/checkbox/checkbox_schema.ts';
import type { BlockCode } from '@noemata/frames-schema/blocks/nodes/blocks/code/code_schema.ts';
import { blockCodeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/code/code_schema.ts';
import type { BlockCrosshair } from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import { blockCrosshairSchema } from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import type { BlockDrawer } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { blockDrawerSchema } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import type { BlockGrid } from '@noemata/frames-schema/blocks/nodes/blocks/grid/grid_schema.ts';
import { blockGridSchema } from '@noemata/frames-schema/blocks/nodes/blocks/grid/grid_schema.ts';
import type { BlockIcon } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { blockIconSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { BlockLayers } from '@noemata/frames-schema/blocks/nodes/blocks/layers/layers_schema.ts';
import { blockLayersSchema } from '@noemata/frames-schema/blocks/nodes/blocks/layers/layers_schema.ts';
import type { BlockLazy } from '@noemata/frames-schema/blocks/nodes/blocks/lazy/lazy_schema.ts';
import { blockLazySchema } from '@noemata/frames-schema/blocks/nodes/blocks/lazy/lazy_schema.ts';
import type { BlockLink } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { blockLinkSchema } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type { BlockMd } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import { blockMdSchema } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import type { BlockPage } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import { blockPageSchema } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import type { BlockPanel } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_schema.ts';
import { blockPanelSchema } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_schema.ts';
import type { BlockProgress } from '@noemata/frames-schema/blocks/nodes/blocks/progress/progress_schema.ts';
import { blockProgressSchema } from '@noemata/frames-schema/blocks/nodes/blocks/progress/progress_schema.ts';
import type { BlockRedirect } from '@noemata/frames-schema/blocks/nodes/blocks/redirect/redirect_schema.ts';
import { blockRedirectSchema } from '@noemata/frames-schema/blocks/nodes/blocks/redirect/redirect_schema.ts';
import type { BlockSidebar } from '@noemata/frames-schema/blocks/nodes/blocks/sidebar/sidebar_schema.ts';
import { blockSidebarSchema } from '@noemata/frames-schema/blocks/nodes/blocks/sidebar/sidebar_schema.ts';
import type { BlockStack } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import { blockStackSchema } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import type { BlockSwitch } from '@noemata/frames-schema/blocks/nodes/blocks/switch/switch_schema.ts';
import { blockSwitchSchema } from '@noemata/frames-schema/blocks/nodes/blocks/switch/switch_schema.ts';
import type { BlockSteps } from '@noemata/frames-schema/blocks/nodes/blocks/steps/steps_schema.ts';
import { blockStepsSchema } from '@noemata/frames-schema/blocks/nodes/blocks/steps/steps_schema.ts';
import type { BlockTabs } from '@noemata/frames-schema/blocks/nodes/blocks/tabs/tabs_schema.ts';
import { blockTabsSchema } from '@noemata/frames-schema/blocks/nodes/blocks/tabs/tabs_schema.ts';
import type { BlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { BlockTooltip } from '@noemata/frames-schema/blocks/nodes/blocks/tooltip/tooltip_schema.ts';
import { blockTooltipSchema } from '@noemata/frames-schema/blocks/nodes/blocks/tooltip/tooltip_schema.ts';
import { blockTextSchema } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { BlockOption } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import { blockOptionSchema } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type { BlockFacet } from '@noemata/frames-schema/blocks/nodes/blocks/facet/facet_schema.ts';
import { blockFacetSchema } from '@noemata/frames-schema/blocks/nodes/blocks/facet/facet_schema.ts';
import type { BlockFilterBar } from '@noemata/frames-schema/blocks/nodes/blocks/filter_bar/filter_bar_schema.ts';
import { blockFilterBarSchema } from '@noemata/frames-schema/blocks/nodes/blocks/filter_bar/filter_bar_schema.ts';
import {
  blockPaginationSchema,
  type BlockPagination,
} from '@noemata/frames-schema/blocks/nodes/blocks/pagination/pagination_schema.ts';
import {
  blockTimerangeSchema,
  type BlockTimerange,
} from '@noemata/frames-schema/blocks/nodes/blocks/timerange/timerange_schema.ts';
import {
  blockSearchSchema,
  type BlockSearch,
} from '@noemata/frames-schema/blocks/nodes/blocks/search/search_schema.ts';
import {
  blockTableSchema,
  type BlockTable,
} from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import {
  blockGraphSchema,
  type BlockGraph,
} from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import {
  blockTreemapSchema,
  type BlockTreemap,
} from '@noemata/frames-schema/blocks/nodes/blocks/treemap/treemap_schema.ts';
import {
  blockWaffleSchema,
  type BlockWaffle,
} from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';
import {
  blockArcSchema,
  type BlockArc,
} from '@noemata/frames-schema/blocks/nodes/blocks/arc/arc_schema.ts';
import type { BlockStat } from '@noemata/frames-schema/blocks/nodes/blocks/stat/stat_schema.ts';
import { blockStatSchema } from '@noemata/frames-schema/blocks/nodes/blocks/stat/stat_schema.ts';
import type { BlockSession } from '@noemata/frames-schema/blocks/nodes/blocks/session/session_schema.ts';
import { blockSessionSchema } from '@noemata/frames-schema/blocks/nodes/blocks/session/session_schema.ts';
import {
  blockKVSchema,
  type BlockKV,
} from '@noemata/frames-schema/blocks/nodes/blocks/kv/kv_schema.ts';
import { blocksDocument } from '../../../schema_documents.ts';
import { registerBlockSchema } from './block_schema_ref.ts';
import { blockWaterfallSchema, type BlockWaterfall } from './waterfall/waterfall_schema.ts';
import { blockFlameGraphSchema, type BlockFlameGraph } from './flamegraph/flamegraph_schema.ts';
import { blockTimelineSchema, type BlockTimeline } from './timeline/timeline_schema.ts';
import type { BlockWorkflows } from './workflows/workflows_schema.ts';
import { blockWorkflowsSchema } from './workflows/workflows_schema.ts';
import type { BlockFromBlockJSON } from './from_block_json/from_block_json_schema.ts';
import { blockFromBlockJSONSchema } from './from_block_json/from_block_json_schema.ts';
import { blockCycleSchema, type BlockCycle } from './cycle/cycle_schema.ts';
import { blockQueryBarSchema, type BlockQueryBar } from './query_bar/query_bar_schema.ts';
import { blockFieldFilterSchema } from './field_filter/field_filter_schema.ts';
import type { BlockFieldFilter } from './field_filter/field_filter_schema.ts';
import { blockForeachSchema } from './foreach/foreach_schema.ts';
import type { BlockForeach } from './foreach/foreach_schema.ts';
import { blockPlotSchema } from './plot/plot_schema.ts';
import type { BlockPlot } from './plot/plot_schema.ts';
import { blockOutletSchema, type BlockOutlet } from './outlet/outlet_schema.ts';
import { blockRowSchema } from './row/row_schema.ts';
import type { BlockRow } from './row/row_schema.ts';
import { blockFragmentSchema } from './fragment/fragment_schema.ts';
import type { BlockFragment } from './fragment/fragment_schema.ts';
import { blockContextSchema } from './context/context_schema.ts';
import type { BlockContext } from './context/context_schema.ts';
import { blockColumnSchema } from './column/column_schema.ts';
import type { BlockColumn } from './column/column_schema.ts';
import { blockCaseSchema } from './case/case_schema.ts';
import type { BlockCase } from './case/case_schema.ts';
import {
  blockUseLazySchema,
  blockUseSchema,
  type BlockUse,
  type BlockUseLazy,
} from './use/use_schema.ts';
import {
  blockFilterContextSchema,
  type BlockFilterContext,
} from './filter_context/filter_context_schema.ts';
import { blockFrameSchema, type BlockFrame } from './frame/frame_schema.ts';
import { blockFormSchema, type BlockForm } from './form/form_schema.ts';

/**
 * Union of all known block types. Extend this as new block types
 * are added.
 */
export type Block =
  | BlockAccordion
  | BlockBadge
  | BlockBanner
  | BlockBox
  | BlockButton
  | BlockCase
  | BlockCheckbox
  | BlockCode
  | BlockForm
  | BlockColumn
  | BlockContext
  | BlockCrosshair
  | BlockDrawer
  | BlockFragment
  | BlockGrid
  | BlockIcon
  | BlockLink
  | BlockMd
  | BlockPage
  | BlockPanel
  | BlockPlot
  | BlockProgress
  | BlockRedirect
  | BlockRow
  | BlockSidebar
  | BlockStack
  | BlockSteps
  | BlockSwitch
  | BlockTabs
  | BlockText
  | BlockTooltip
  | BlockForeach
  | BlockOption
  | BlockFacet
  | BlockFieldFilter
  | BlockFilterBar
  | BlockPagination
  | BlockTimerange
  | BlockSearch
  | BlockQueryBar
  | BlockCycle
  | BlockTable
  | BlockWaterfall
  | BlockFlameGraph
  | BlockTimeline
  | BlockGraph
  | BlockTreemap
  | BlockWaffle
  | BlockArc
  | BlockStat
  | BlockKV
  | BlockSession
  | BlockWorkflows
  | BlockFromBlockJSON
  | BlockLayers
  | BlockLazy
  | BlockUse
  | BlockUseLazy
  | BlockFilterContext
  | BlockFrame
  | BlockOutlet;

export type BlockId = Keys<Block>;

export const blockSchema: Definition<Block> = ts.exact<Block>()(
  blocksDocument.def(
    'Block',
    ts.lazy(() =>
      ts.taggedUnion([
        blockAccordionSchema,
        blockBadgeSchema,
        blockBannerSchema,
        blockBoxSchema,
        blockButtonSchema,
        blockCaseSchema,
        blockCheckboxSchema,
        blockCodeSchema,
        blockFormSchema,
        blockColumnSchema,
        blockContextSchema,
        blockCrosshairSchema,
        blockDrawerSchema,
        blockFragmentSchema,
        blockGridSchema,
        blockIconSchema,
        blockLinkSchema,
        blockMdSchema,
        blockPageSchema,
        blockPanelSchema,
        blockPlotSchema,
        blockProgressSchema,
        blockRedirectSchema,
        blockRowSchema,
        blockSidebarSchema,
        blockStackSchema,
        blockStepsSchema,
        blockSwitchSchema,
        blockOutletSchema,
        blockTabsSchema,
        blockTextSchema,
        blockTooltipSchema,
        blockForeachSchema,
        blockOptionSchema,
        blockFacetSchema,
        blockFieldFilterSchema,
        blockFilterBarSchema,
        blockPaginationSchema,
        blockTimerangeSchema,
        blockSearchSchema,
        blockQueryBarSchema,
        blockCycleSchema,
        blockTableSchema,
        blockWaterfallSchema,
        blockFlameGraphSchema,
        blockTimelineSchema,
        blockGraphSchema,
        blockTreemapSchema,
        blockWaffleSchema,
        blockArcSchema,
        blockStatSchema,
        blockKVSchema,
        blockSessionSchema,
        blockWorkflowsSchema,
        blockFromBlockJSONSchema,
        blockLayersSchema,
        blockLazySchema,
        blockUseSchema,
        blockUseLazySchema,
        blockFilterContextSchema,
        blockFrameSchema,
      ]),
    ),
  ),
);
registerBlockSchema(blockSchema);
