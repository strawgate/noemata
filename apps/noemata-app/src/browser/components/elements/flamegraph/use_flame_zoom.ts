import { useCallback, useMemo, useState } from 'react';
import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import { deepestContaining, domainOf, pathTo, sameDomain, type FlameDomain } from './flame_view.ts';

/** One zoom: a frame, and the free domain a wheel zoom set inside it. */
interface ZoomView {
  /** The frame the view is inside of; its callers draw faded. */
  focus: number;
  /** A wheel-zoomed domain, or `null` when the view shows `focus` across the full width. */
  free: FlameDomain | null;
}

interface ZoomState extends ZoomView {
  tree: FlameTree;
  /** Labels from the root's child down to `focus`, which a refresh follows. */
  path: string[];
  /** The views before each clicked zoom, most recent last. */
  history: ZoomView[];
  /** Whether the change into this view eases. A wheel zoom moves at once. */
  animate: boolean;
}

/** The zoom of a flame graph and the ways to change it. */
export interface FlameZoom {
  focus: number;
  /** The domain the view settles on. */
  target: FlameDomain;
  /** Whether the change into {@link target} eases. */
  animate: boolean;
  /** Whether the view shows less than the whole tree. */
  zoomed: boolean;
  /** Whether `node` is the frame the last click zoomed into, so clicking it again zooms out. */
  isZoomedInto(node: number): boolean;
  /** Fits `node`'s subtree to the width, remembering the current view. */
  zoomTo(node: number): void;
  /** Returns to the view before the last clicked zoom, or to the root. */
  zoomOut(): void;
  /** Shows `domain` at once, inside the deepest frame that covers it. */
  setDomain(domain: FlameDomain): void;
  reset(): void;
}

/**
 * Zoom state that survives data refreshes. Node indices are row indices, so a
 * refresh renumbers them; the zoom follows the same chain of labels into the
 * new tree, falls back to the deepest frame of that chain it finds, and drops
 * the wheel domain and the history, whose values belong to the old tree.
 */
export function useFlameZoom(tree: FlameTree, labelOf: (node: number) => string): FlameZoom {
  const [state, setState] = useState<ZoomState>(() => initialZoom(tree));
  let current = state;
  if (state.tree !== tree) {
    const focus = followPath(tree, state.path, labelOf);
    current = { ...initialZoom(tree), focus, path: state.path };
    setState(current);
  }

  const pathOf = useCallback(
    (node: number) => pathTo(tree, node).slice(1).map(labelOf),
    [tree, labelOf],
  );

  const zoomTo = useCallback(
    (node: number) => {
      setState((prev) => ({
        tree,
        focus: node,
        free: null,
        path: pathOf(node),
        history: [...prev.history, { focus: prev.focus, free: prev.free }],
        animate: true,
      }));
    },
    [tree, pathOf],
  );

  const zoomOut = useCallback(() => {
    setState((prev) => {
      const previous = prev.history.at(-1) ?? { focus: tree.root, free: null };
      return {
        tree,
        ...previous,
        path: pathOf(previous.focus),
        history: prev.history.slice(0, -1),
        animate: true,
      };
    });
  }, [tree, pathOf]);

  const setDomain = useCallback(
    (domain: FlameDomain) => {
      const whole = sameDomain(domain, domainOf(tree, tree.root));
      const focus = whole ? tree.root : deepestContaining(tree, domain);
      setState((prev) => ({
        tree,
        focus,
        free: whole ? null : domain,
        path: pathOf(focus),
        history: prev.history,
        animate: false,
      }));
    },
    [tree, pathOf],
  );

  const reset = useCallback(() => setState({ ...initialZoom(tree), animate: true }), [tree]);

  const { focus, free, animate } = current;
  return useMemo(
    (): FlameZoom => ({
      focus,
      target: free ?? domainOf(tree, focus),
      animate,
      zoomed: focus !== tree.root || free !== null,
      isZoomedInto: (node) => node === focus && free === null && node !== tree.root,
      zoomTo,
      zoomOut,
      setDomain,
      reset,
    }),
    [tree, focus, free, animate, zoomTo, zoomOut, setDomain, reset],
  );
}

function initialZoom(tree: FlameTree): ZoomState {
  return { tree, focus: tree.root, free: null, path: [], history: [], animate: false };
}

function followPath(tree: FlameTree, path: string[], labelOf: (node: number) => string): number {
  let node = tree.root;
  for (const label of path) {
    let next = -1;
    // Children of `node` are the subtrees that tile its pre-order range.
    for (let p = tree.position[node]! + 1; p < tree.end[node]!; p = tree.end[tree.order[p]!]!) {
      if (labelOf(tree.order[p]!) === label) {
        next = tree.order[p]!;
        break;
      }
    }
    if (next === -1) {
      return node;
    }
    node = next;
  }
  return node;
}
