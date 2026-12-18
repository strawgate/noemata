import { useLayoutEffect, useMemo, useState } from 'react';
import { scheduleFrame } from './schedule_frame.ts';

export interface Dimensions {
  width: number;
  height: number;
}

function readDimensions(el: HTMLElement): Dimensions {
  const rect = el.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

/**
 * A callback ref that stores the attached element in `current`. React calls it
 * with the node on mount and `null` on unmount.
 */
export type MeasuredRef<T> = ((node: T | null) => void) & { current: T | null };

/**
 * Tracks the width and height of a DOM element via `ResizeObserver`.
 *
 * Pass the returned `ref` to the element. Mounts and unmounts update state so
 * the observer tracks the attached node. Read `ref.current` in handlers, and
 * depend on `element` in an effect that attaches to the node, so the effect
 * runs again when a conditional render replaces the node.
 */
export function useDimensions<T extends HTMLElement = HTMLDivElement>() {
  const [element, setElement] = useState<T | null>(null);

  // React requires object refs to have an own `current` property; a class
  // prototype setter triggers a warning.
  const ref = useMemo(() => {
    const attach: MeasuredRef<T> = Object.assign(
      (node: T | null) => {
        attach.current = node;
        setElement(node);
      },
      { current: null },
    );
    return attach;
  }, []);
  const [dimensions, setDimensions] = useState<Dimensions>({ width: 0, height: 0 });

  // Layout effect, not a passive effect: the initial `measure()` must run
  // and commit the real size *before* the browser paints. With a passive
  // `useEffect` the element mounts, paints once at the initial `{0,0}`
  // (consumers render nothing / collapsed while `width === 0`), and only
  // then re-renders at the measured size — a visible content jump on every
  // mount. Measuring synchronously pre-paint removes that zero-size frame.
  useLayoutEffect(() => {
    if (!element) return;

    // `scheduleFrame` (not raw rAF) so a resize still commits in a hidden tab,
    // where `requestAnimationFrame` is paused — otherwise a chart that first
    // measured 0 (layout not ready) would stay collapsed until the tab is shown.
    let cancelFrame: (() => void) | undefined;

    const commit = (next: Dimensions) => {
      setDimensions((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next,
      );
    };

    const measure = () => {
      commit(readDimensions(element));
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;

        const next: Dimensions = {
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        };
        cancelFrame?.();
        cancelFrame = scheduleFrame(() => commit(next));
      });

      ro.observe(element);

      return () => {
        cancelFrame?.();
        ro.disconnect();
      };
    }

    const onResize = () => {
      cancelFrame?.();
      cancelFrame = scheduleFrame(measure);
    };

    window.addEventListener('resize', onResize);
    return () => {
      cancelFrame?.();
      window.removeEventListener('resize', onResize);
    };
  }, [element]);

  return {
    ref,
    element,
    width: dimensions.width,
    height: dimensions.height,
    dimensions,
  };
}
