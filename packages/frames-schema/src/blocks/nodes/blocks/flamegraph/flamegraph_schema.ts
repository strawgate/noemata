import { ts } from '@noemata/tinyschema';
import {
  expressibleDataTableSchema,
  expressibleNumberSchema,
  expressibleQueryValueExpressionTextSchema,
  type ExpressibleDataTable,
  type ExpressibleNumber,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  vizEmptySchema,
  type VizEmpty,
} from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { hierarchyScalesSchema, type HierarchyScales } from '../hierarchy/hierarchy_scales.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import { expressibleRowTriggerSchema, type ExpressibleRowTrigger } from '../../row_trigger.ts';
import { asSchema, type As } from '../with_as.ts';

/**
 * The named outputs `@block/flamegraph` can publish into its subtree via `as`.
 *
 * - `selected`: a one-row `Table` for the frame whose `node_trigger` triggerable
 *   was opened. The output is null until a triggerable opens. A bare-string `as`
 *   binds this output.
 */
const FLAMEGRAPH_OUTPUTS = ['selected'] as const;
export type FlameGraphOutput = (typeof FLAMEGRAPH_OUTPUTS)[number];

/** The output a bare-string `as` publishes: the opened frame. */
export const FLAMEGRAPH_PRIMARY_OUTPUT: FlameGraphOutput = 'selected';

/**
 * Which way the stacks grow. `icicle` draws the root at the top with callees
 * below it; `flame` draws the root at the bottom with callees above it.
 */
export const FLAMEGRAPH_ORIENTATIONS = ['icicle', 'flame'] as const;
export type FlameGraphOrientation = (typeof FLAMEGRAPH_ORIENTATIONS)[number];

/** Props for `@block/flamegraph`. */
export interface BlockFlameGraphProps extends VizProps {
  /**
   * Table with one row per folded node. Fold stacks and trim small nodes in the
   * query before passing the rows to the block.
   */
  from: ExpressibleDataTable;
  /** Column that identifies a node. Unique within the result. */
  node_id: ExpressibleQueryValueExpressionText;
  /**
   * Column that holds the `node_id` of the node's caller. A root has `null`. When
   * the result has one root, it is the graph's root; several roots sit under a
   * synthetic `all` root.
   */
  parent_id: ExpressibleQueryValueExpressionText;
  /** Column with the frame's display label, such as a function name. */
  label: ExpressibleQueryValueExpressionText;
  /**
   * Numeric column with the node's total (inclusive) value, already scaled by
   * the query. A node's value must be at least the sum of its children's.
   */
  value: ExpressibleQueryValueExpressionText;
  /**
   * Numeric column with the node's self (exclusive) value. When omitted, the
   * block subtracts the children's values from the node's total. The result
   * includes descendants trimmed by the query.
   */
  self?: ExpressibleQueryValueExpressionText;
  /**
   * Column driving the frame fill through `scales.color`, such as the frame
   * type. When omitted, each label gets a stable warm colour.
   */
  color?: ExpressibleQueryValueExpressionText;
  /** Column with a secondary line for the tooltip, such as `file:line`. */
  detail?: ExpressibleQueryValueExpressionText;
  /** Defaults to `icicle`. */
  orientation?: FlameGraphOrientation;
  /**
   * Most nodes the block draws, a positive integer (default 500,000). The query
   * returns at most one row more, and the block fails above the limit instead
   * of drawing a tree the limit cut. Above the default, loading blocks the page
   * for about a second per million nodes; trim nodes by value in the query.
   */
  limit?: ExpressibleNumber;
  /**
   * `color`: the fill scale, as for `@block/treemap`. Use
   * `range: { palette: "profile_frame_type" }` for OTel frame types. `value`:
   * the format of values in the tooltip and the search summary.
   */
  scales?: HierarchyScales;
  /**
   * Action shown at the right end of the hovered frame and in its menu. `click`
   * opens a triggerable with the frame's row fields in scope. `link` makes the
   * action an anchor resolved against that row. `peek` supports both actions.
   * See {@link ExpressibleRowTrigger}.
   */
  node_trigger?: ExpressibleRowTrigger;
  /** Publish named outputs into this block's subtree. See {@link As}. */
  as?: As<FlameGraphOutput>;
  /** Authored empty state, shown when the result has no nodes. */
  empty?: VizEmpty;
}

export type BlockFlameGraphInput = BlockFlameGraphProps;

const blockFlameGraphInputSchema = ts.exact<BlockFlameGraphInput>()(
  blocksDocument.def(
    'BlockFlameGraphInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            node_id: expressibleQueryValueExpressionTextSchema,
            parent_id: expressibleQueryValueExpressionTextSchema,
            label: expressibleQueryValueExpressionTextSchema,
            value: expressibleQueryValueExpressionTextSchema,
            self: expressibleQueryValueExpressionTextSchema,
            color: expressibleQueryValueExpressionTextSchema,
            detail: expressibleQueryValueExpressionTextSchema,
            orientation: ts.string([...FLAMEGRAPH_ORIENTATIONS]),
            limit: expressibleNumberSchema,
            scales: hierarchyScalesSchema,
            node_trigger: ts.lazy(() => expressibleRowTriggerSchema),
            as: asSchema(FLAMEGRAPH_OUTPUTS),
            empty: ts.lazy(() => vizEmptySchema),
          },
          { required: ['from', 'node_id', 'parent_id', 'label', 'value'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockFlameGraph = {
  '@block/flamegraph': BlockFlameGraphInput;
};

export const blockFlameGraphSchema = ts.exact<BlockFlameGraph>()(
  blocksDocument.def(
    'BlockFlameGraph',
    ts.robject({
      '@block/flamegraph': blockFlameGraphInputSchema,
    }),
  ),
);
