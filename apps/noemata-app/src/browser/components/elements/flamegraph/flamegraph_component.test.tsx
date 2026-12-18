// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, type RenderResult } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementFlameGraphInput } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flamegraph_element.ts';
import { buildFlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import { Table } from '@noemata/table/table.ts';
import { FlameGraphComponent } from './flamegraph_component.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const nodes = Table.fromArrays({
  node_id: [0, 1, 2],
  parent_id: [null, 0, 0],
  label: ['main', 'parse', 'render'],
  value: [4, 1, 2],
});
const tree = buildFlameTree(
  {
    ids: nodes.getChild('node_id'),
    parentIds: nodes.getChild('parent_id'),
    values: nodes.getChild('value'),
  },
  { node_id: 'node_id', parent_id: 'parent_id', value: 'value' },
);

const EMPTY = <span>No nodes</span>;

function flameGraph(props: Partial<ComponentProps<ElementFlameGraphInput>> = {}) {
  return (
    <ChakraProvider value={system}>
      <FlameGraphComponent
        tree={tree}
        labels={nodes.getChild('label')}
        orientation="icicle"
        linkNode={null}
        {...props}
      />
    </ChakraProvider>
  );
}

/** The scroll box that holds the canvas, found anew after each render. */
function scroller(view: RenderResult): HTMLElement {
  const canvas = view.container.querySelector('canvas');
  if (canvas === null || canvas.parentElement?.parentElement == null) {
    throw new Error('flame graph canvas not rendered');
  }
  return canvas.parentElement.parentElement;
}

/** Dispatches a Ctrl-wheel on the scroll box; true when the block handled it. */
function ctrlWheel(target: HTMLElement): boolean {
  const event = new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true });
  // happy-dom's `WheelEvent` ignores the modifier keys of its init dictionary.
  Object.defineProperty(event, 'ctrlKey', { value: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe('FlameGraphComponent wheel zoom', () => {
  it('keeps handling the wheel after the data goes empty and returns', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 100),
    );
    const view = render(flameGraph());
    expect(ctrlWheel(scroller(view))).toBe(true);

    // Refetch → empty result: the empty state replaces the scroll box.
    view.rerender(flameGraph({ children: { detail: null, link: null, empty: EMPTY } }));
    expect(view.container.querySelector('canvas')).toBeNull();

    // Refetch → resolve: a new scroll box mounts.
    view.rerender(flameGraph());
    expect(ctrlWheel(scroller(view))).toBe(true);
  });
});

describe('FlameGraphComponent flame orientation', () => {
  it('opens at the root row again after the data goes empty and returns', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    const view = render(flameGraph({ orientation: 'flame' }));
    expect(scroller(view).scrollTop).toBe(500);

    view.rerender(
      flameGraph({ orientation: 'flame', children: { detail: null, link: null, empty: EMPTY } }),
    );
    view.rerender(flameGraph({ orientation: 'flame' }));
    expect(scroller(view).scrollTop).toBe(500);
  });
});

/** The element that receives the flame graph's pointer events: the canvas's wrapper. */
function pointerTarget(view: RenderResult): HTMLElement {
  return view.container.querySelector('canvas')!.parentElement!;
}

function pointer(target: HTMLElement, type: string, clientX: number, clientY: number) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

function click(target: HTMLElement, clientX: number, clientY: number) {
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { clientX, clientY, bubbles: true }));
  });
}

/**
 * In a 400×100 canvas, the second row holds `parse` over x 0–100 and `render`
 * over x 100–300, and nothing to their right.
 */
const ON_FRAME = [150, 25] as const;
const OFF_FRAMES = [350, 25] as const;

describe('FlameGraphComponent pointer', () => {
  function renderSized() {
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 100),
    );
    return render(flameGraph());
  }

  it('opens the frame menu on a click by default', () => {
    const view = renderSized();
    click(pointerTarget(view), ...ON_FRAME);
    expect(document.body.textContent).toContain('Zoom to frame');
  });

  it('shows a grab cursor outside the frames of a zoomed view and grabbing while dragging', () => {
    const view = renderSized();
    const canvas = view.container.querySelector('canvas')!;
    const target = pointerTarget(view);
    ctrlWheel(scroller(view));
    pointer(target, 'pointermove', ...OFF_FRAMES);
    expect(canvas.style.cursor).toBe('grab');

    pointer(target, 'pointerdown', ...OFF_FRAMES);
    expect(canvas.style.cursor).toBe('grabbing');
    pointer(target, 'pointermove', 360, 25);
    pointer(target, 'pointerup', 360, 25);
    expect(canvas.style.cursor).toBe('grab');
  });

  it('does not treat the click that ends a drag as a click on a frame', () => {
    const view = renderSized();
    const target = pointerTarget(view);
    pointer(target, 'pointerdown', ...OFF_FRAMES);
    pointer(target, 'pointermove', ...ON_FRAME);
    pointer(target, 'pointerup', ...ON_FRAME);
    click(target, ...ON_FRAME);
    expect(document.body.textContent).not.toContain('Zoom to frame');

    click(target, ...ON_FRAME);
    expect(document.body.textContent).toContain('Zoom to frame');
  });
});
