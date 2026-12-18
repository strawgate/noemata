import { Box, chakra, Icon } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuArrowUpRight, LuPanelRight } from 'react-icons/lu';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { peekClickHandler, STRETCHED_LINK_CSS } from '../util/stretched_link.ts';
import { HOVER_OUTLINE_WIDTH, ROW_HEIGHT } from './flame_view.ts';

/** The button is a square as tall as a frame. */
const ACTION_SIZE = ROW_HEIGHT - 1;

/** What the action button does, from the arms of `node_trigger`. */
export type FlameActionMode = 'click' | 'link' | 'peek';

interface FlameActionProps {
  mode: FlameActionMode;
  /** The hovered frame's box on the canvas, in CSS pixels. */
  box: { left: number; top: number; width: number };
  /** The frame's fill and label colour, so the button reads as part of the frame. */
  fill: string;
  ink: string;
  /** The hover outline's colour; the button's border lies on the frame's outline. */
  outline: string;
  /** Opens the triggerable; present for `click` and `peek`. */
  onOpen?: () => void;
  ariaHasPopup?: TriggerableAriaHasPopup;
  /** The frame's resolved `@element/link`, or `null` while it resolves. */
  link: ReactNode | null;
}

/**
 * The button at the right end of the hovered frame. `click` is a button that
 * opens the triggerable. `link` is an anchor with native link behaviour.
 * `peek` is an anchor whose unmodified click opens the triggerable instead.
 */
export function FlameAction({
  mode,
  box,
  fill,
  ink,
  outline,
  onOpen,
  ariaHasPopup,
  link,
}: FlameActionProps) {
  const style = {
    left: `${box.left + box.width - ACTION_SIZE}px`,
    top: `${box.top}px`,
    width: `${ACTION_SIZE}px`,
    height: `${ACTION_SIZE}px`,
    background: fill,
    color: ink,
    boxShadow: `inset 0 0 0 ${HOVER_OUTLINE_WIDTH}px ${outline}`,
  };
  const shared = {
    position: 'absolute',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 'none',
    border: 'none',
    cursor: 'pointer',
    // A tint of the label colour over the frame's fill.
    _after: {
      content: '""',
      position: 'absolute',
      inset: '0',
      bg: 'currentColor',
      opacity: 0,
      pointerEvents: 'none',
    },
    _hover: { _after: { opacity: 0.15 } },
    _focusVisible: { outline: '1px solid', outlineColor: 'colorPalette.focusRing' },
  } as const;

  if (mode === 'click') {
    return (
      <chakra.button
        type="button"
        aria-label="Open details"
        title="Open details"
        aria-haspopup={ariaHasPopup}
        {...shared}
        style={style}
        onClick={(event) => {
          event.stopPropagation();
          onOpen?.();
        }}
      >
        <Icon boxSize="3">
          <LuPanelRight />
        </Icon>
      </chakra.button>
    );
  }

  const openPeek = mode === 'peek' && onOpen !== undefined ? peekClickHandler(onOpen) : null;
  return (
    <Box
      {...shared}
      css={STRETCHED_LINK_CSS}
      style={style}
      aria-haspopup={mode === 'peek' ? ariaHasPopup : undefined}
      onClick={(event) => {
        event.stopPropagation();
        openPeek?.(event);
      }}
      // The anchor keeps the browser's menu, with "Open in new tab" and "Copy link".
      onContextMenu={(event) => event.stopPropagation()}
    >
      <Icon boxSize="3">
        <LuArrowUpRight />
      </Icon>
      {link !== null && <LinkOverlay>{link}</LinkOverlay>}
    </Box>
  );
}
