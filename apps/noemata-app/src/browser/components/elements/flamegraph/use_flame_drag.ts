import { useCallback, useRef, useState } from 'react';

/** Pointer travel, in CSS pixels, after which a press counts as a drag and not a click. */
const DRAG_THRESHOLD_PX = 3;

interface FlameDragOptions {
  /** Whether a press at the position may start a drag: the flame graph allows it outside frames. */
  canStart: (clientX: number, clientY: number) => boolean;
  /** Called on drag start, before the first move. */
  onStart: () => void;
  /** Called with the pointer's movement since the previous call, in CSS pixels. */
  onMove: (dx: number, dy: number) => void;
}

interface FlameDrag {
  /** Whether a drag is in progress. */
  dragging: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  /** Handles the move and returns `true` while a drag consumes it. */
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => boolean;
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  /** Returns `true` once for the click that ends a drag, which should not act as a click. */
  consumeClick: () => boolean;
}

interface DragState {
  pointerId: number;
  x: number;
  y: number;
  travel: number;
}

/**
 * Tracks a mouse drag with the primary button. Touch and pen keep the scroll
 * box's native scrolling.
 */
export function useFlameDrag({ canStart, onStart, onMove }: FlameDragOptions): FlameDrag {
  const [dragging, setDragging] = useState(false);
  const state = useRef<DragState | null>(null);
  const suppressClick = useRef(false);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (
        event.pointerType !== 'mouse' ||
        event.button !== 0 ||
        !canStart(event.clientX, event.clientY)
      ) {
        return;
      }
      // Keeps the press from selecting text on the page while it drags.
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      state.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, travel: 0 };
      suppressClick.current = false;
      setDragging(true);
      onStart();
    },
    [canStart, onStart],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = state.current;
      if (drag === null || drag.pointerId !== event.pointerId) {
        return false;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.travel += Math.abs(dx) + Math.abs(dy);
      onMove(dx, dy);
      return true;
    },
    [onMove],
  );

  const onPointerUp = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const drag = state.current;
    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }
    state.current = null;
    suppressClick.current = drag.travel > DRAG_THRESHOLD_PX;
    setDragging(false);
  }, []);

  const consumeClick = useCallback(() => {
    const suppress = suppressClick.current;
    suppressClick.current = false;
    return suppress;
  }, []);

  return { dragging, onPointerDown, onPointerMove, onPointerUp, consumeClick };
}
