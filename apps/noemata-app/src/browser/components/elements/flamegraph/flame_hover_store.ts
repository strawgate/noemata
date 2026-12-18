/** The frame under the pointer. */
export interface FlameHover {
  node: number;
  clientX: number;
  clientY: number;
  /** The hovered frame's box on the canvas, in CSS pixels. */
  box: { left: number; top: number; width: number };
}

/**
 * The hovered frame, kept outside React state. The flame graph writes it from
 * its pointer, wheel and scroll handlers, and only the hover layer subscribes,
 * so a pointer move re-renders the outline and tooltip and not the toolbar,
 * legend and menu around them.
 */
export class FlameHoverStore {
  #hover: FlameHover | null = null;
  readonly #listeners = new Set<() => void>();

  /** For `useSyncExternalStore`, which needs a bound function. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** For `useSyncExternalStore`, which needs a bound function. */
  readonly getSnapshot = (): FlameHover | null => this.#hover;

  set(hover: FlameHover | null): void {
    if (hover === null && this.#hover === null) {
      return;
    }
    this.#hover = hover;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
