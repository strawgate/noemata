import type { Format } from '@noemata/format/format.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { ColorChannelKind } from '@noemata/frames/shared/blocks/nodes/blocks/color_scale/color_channel_kind.ts';
import type { FlameGraphOrientation } from '@noemata/frames-schema/blocks/nodes/blocks/flamegraph/flamegraph_schema.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Column } from '@noemata/table/column.ts';
import type { FlameTree } from './flame_tree.ts';

/** How the `color` readings resolve to fills. */
export interface FlameGraphColorChannel {
  /** Whether the readings ramp or are assigned individually. */
  kind: ColorChannelKind;
  /** Authored `scales.color`, resolved against the frame-shared assignment. */
  scale?: ResolvedHierarchyColorScale;
  /** Formats the tooltip reading and the threshold-bin legend labels. */
  format?: Format;
}

/**
 * Input for `@element/flamegraph`. The per-row channels are the source table's
 * columns, read one cell at a time by node: node `i < tree.rowCount` is row `i`.
 * Only a search decodes a whole column, `labels`.
 */
export interface ElementFlameGraphInput {
  tree: FlameTree;
  labels: Column;
  /** The `detail` column, when authored. */
  details?: Column;
  /**
   * The `color` column, when authored, with how it resolves. `readings` holds
   * the distinct readings of a categorical channel, or the lowest and highest
   * of a numeric one, which is all the scale reads of the column.
   */
  color?: {
    values: Column;
    readings: readonly unknown[];
    channel: FlameGraphColorChannel;
  };
  valueFormat?: Format;
  orientation: FlameGraphOrientation;
  /**
   * Present when `node_trigger` has a triggerable (`click` or `peek`): opens it
   * with the frame's row in scope.
   */
  onOpenDetails?: (node: number) => void;
  detailsAriaHasPopup?: TriggerableAriaHasPopup;
  /**
   * Present when `node_trigger` has a link (`link` or `peek`): asks for the
   * link of one frame. Only one frame's link is resolved at a time, so a
   * profile of any size costs one link. `children.link` carries it.
   */
  onLinkNode?: (node: number) => void;
  /** The frame `children.link` belongs to, or `null` when no link is resolved. */
  linkNode: number | null;
  children?: {
    /** The opened frame's triggerable surface, such as a drawer. */
    detail: Node | null;
    /** The `@element/link` anchor of {@link ElementFlameGraphInput.linkNode}. */
    link: Node | null;
    /** The empty state, present exactly when the result has no nodes. */
    empty?: ElementEmpty;
  };
}

export type ElementFlameGraph = {
  '@element/flamegraph': ElementFlameGraphInput;
};
