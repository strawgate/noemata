import { Box } from '@chakra-ui/react';
import {
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import type { ElementFlameGraphInput } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flamegraph_element.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { NumberFormatter } from '@noemata/format/format_utils.ts';
import { formatColorValue } from '../hierarchy/format_color_value.ts';
import { FlameAction, type FlameActionMode } from './flame_action.tsx';
import type { FlameHoverStore } from './flame_hover_store.ts';
import type { FlamePalette } from './flame_paint.ts';
import { FlameTooltip } from './flame_tooltip.tsx';
import {
  ACTION_MIN_WIDTH,
  contains,
  HOVER_OUTLINE_WIDTH,
  ROW_HEIGHT,
  shareOf,
} from './flame_view.ts';

interface FlameHoverLayerProps {
  store: FlameHoverStore;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  tree: FlameTree;
  labelOf: (node: number) => string;
  palette: FlamePalette;
  focus: number;
  formatValue: NumberFormatter;
  formatColor: NumberFormatter | null;
  color: ElementFlameGraphInput['color'];
  details: ElementFlameGraphInput['details'];
  actionMode: FlameActionMode | null;
  onOpenDetails: ElementFlameGraphInput['onOpenDetails'];
  detailsAriaHasPopup: TriggerableAriaHasPopup | undefined;
  onLinkNode: ElementFlameGraphInput['onLinkNode'];
  /** The frame `link` belongs to. */
  linkNode: number | null;
  link: ReactNode | null;
  /** The frame whose menu is open; the tooltip and the action button hide while it is. */
  menuNode: number | null;
  /** The cursor outside the frames: `grab` where a drag pans or scrolls, `grabbing` during one. */
  emptyCursor: 'default' | 'grab' | 'grabbing';
}

/**
 * Everything that follows the pointer: the hovered frame's outline, its action
 * button, and the tooltip. It is the only subscriber to the hover store.
 */
export function FlameHoverLayer({
  store,
  canvasRef,
  tree,
  labelOf,
  palette,
  focus,
  formatValue,
  formatColor,
  color,
  details,
  actionMode,
  onOpenDetails,
  detailsAriaHasPopup,
  onLinkNode,
  linkNode,
  link,
  menuNode,
  emptyCursor,
}: FlameHoverLayerProps) {
  const hover = useSyncExternalStore(store.subscribe, store.getSnapshot);
  // A refresh can shrink the tree under a hover taken before it.
  const hovered = hover !== null && hover.node < tree.size ? hover : null;
  /** The hovered frame when it shows the action button: a row, wide enough to hold it. */
  const actionNode =
    actionMode !== null &&
    hovered !== null &&
    hovered.node < tree.rowCount &&
    hovered.box.width >= ACTION_MIN_WIDTH
      ? hovered.node
      : null;

  // The frame whose link the action button or the menu needs. The last link
  // stays resolved when the pointer leaves, so returning to it is immediate.
  const wantedLink = menuNode !== null && menuNode < tree.rowCount ? menuNode : actionNode;
  useEffect(() => {
    if (wantedLink !== null) {
      onLinkNode?.(wantedLink);
    }
  }, [wantedLink, onLinkNode]);

  // The cursor belongs to the canvas, which the parent renders; setting it here
  // keeps a pointer move from re-rendering the parent.
  const overFrame = hovered !== null;
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas !== null) {
      canvas.style.cursor = overFrame ? 'pointer' : emptyCursor;
    }
  }, [canvasRef, overFrame, emptyCursor]);

  if (hovered === null) {
    return null;
  }
  const { node, box } = hovered;
  const rootTotal = tree.total[tree.root]!;
  const isRow = node < tree.rowCount;
  return (
    <>
      <Box
        position="absolute"
        pointerEvents="none"
        style={{
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
          height: `${ROW_HEIGHT - 1}px`,
          boxShadow: `inset 0 0 0 ${HOVER_OUTLINE_WIDTH}px ${palette.outline}`,
        }}
      />
      {actionMode !== null && actionNode !== null && menuNode === null && (
        <FlameAction
          mode={actionMode}
          box={box}
          fill={palette.paintOf(node).fill}
          ink={palette.paintOf(node).ink}
          outline={palette.outline}
          {...(onOpenDetails !== undefined && { onOpen: () => onOpenDetails(node) })}
          ariaHasPopup={detailsAriaHasPopup}
          link={linkNode === node ? link : null}
        />
      )}
      {menuNode === null && (
        <FlameTooltip
          clientX={hovered.clientX}
          clientY={hovered.clientY}
          label={labelOf(node)}
          color={palette.swatchOf(node)}
          total={`${formatValue(tree.total[node]!)} · ${shareOf(tree.total[node]!, rootTotal)}`}
          self={`${formatValue(tree.self[node]!)} · ${shareOf(tree.self[node]!, rootTotal)}`}
          {...(focus !== tree.root &&
            contains(tree, focus, node) && {
              ofFocus: shareOf(tree.total[node]!, tree.total[focus]!),
            })}
          {...(color !== undefined &&
            isRow && { colorValue: formatColorValue(color.values.raw(node), formatColor) })}
          {...(details !== undefined &&
            isRow && { detail: formatColorValue(details.raw(node), null) })}
        />
      )}
    </>
  );
}
