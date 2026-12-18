import {
  Box,
  Button,
  chakra,
  Flex,
  HStack,
  Icon,
  Input,
  Menu,
  Switch,
  Text,
} from '@chakra-ui/react';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LuSearch, LuZoomOut } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementFlameGraph } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flamegraph_element.ts';
import type { FlameTree } from '@noemata/frames/shared/blocks/nodes/blocks/flamegraph/flame_tree.ts';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { TypeaheadInput } from '../../typeahead/typeahead_input.tsx';
import { AnchoredMenu } from '../table/table_menus.tsx';
import { BODY_SIZING } from '../util/body_sizing.ts';
import { LegendStrip } from '../util/legend_strip.tsx';
import { createCssColorResolver } from '../util/resolve_css_color.ts';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { STRETCHED_LINK_CSS } from '../util/stretched_link.ts';
import { scheduleFrame } from '../util/schedule_frame.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { drawFlameGraph, LABEL_FONT_SIZE, LABEL_FONT_WEIGHT } from './flame_draw.ts';
import type { FlameActionMode } from './flame_action.tsx';
import { FlameHoverLayer } from './flame_hover_layer.tsx';
import { FlameHoverStore, type FlameHover } from './flame_hover_store.ts';
import { buildFlamePalette, type FlamePalette } from './flame_paint.ts';
import {
  compileSearch,
  contentHeight,
  depthAt,
  domainOf,
  easeStandard,
  lerpDomain,
  nodeAt,
  panDomain,
  ROW_HEIGHT,
  rowTop,
  sameDomain,
  searchTree,
  shareOf,
  zoomDomain,
  type FlameDomain,
} from './flame_view.ts';
import { useFlameDrag } from './use_flame_drag.ts';
import { useFlameZoom } from './use_flame_zoom.ts';

const DEFAULT_VALUE_FORMAT: Format = { number: { compact: true, decimals: 2 } };
const SYNTHETIC_ROOT_LABEL = 'all';
const NULL_LABEL = '(unknown)';
/** Duration of the zoom, matching the treemap's. */
const ZOOM_MS = 450;
/** Rows of callers kept in view above a zoomed frame that had scrolled out. */
const CONTEXT_ROWS = 2;
/** Zoom per pixel of wheel travel: one 100px notch of a mouse wheel scales the width by about 0.74. */
const WHEEL_ZOOM_RATE = 0.003;
/** Pixels per wheel `deltaMode` unit: pixels, lines, pages. */
const WHEEL_LINE_PX = 16;

interface MenuState {
  node: number;
  anchor: DOMRect;
}

export const FlameGraphComponent: ComponentElement<ElementFlameGraph> = (props) => {
  const { tree, labels, details, color, valueFormat, orientation, children } = props;
  const { onOpenDetails, detailsAriaHasPopup, onLinkNode, linkNode } = props;
  const actionMode = flameActionMode(onOpenDetails !== undefined, onLinkNode !== undefined);
  const { colorMode } = useColorMode();
  const { ref: scrollRef, element: scroller, width, height } = useDimensions<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const labelOf = useCallback(
    (node: number) => labelText(tree, node, (row) => labels.raw(row)),
    [tree, labels],
  );

  const zoom = useFlameZoom(tree, labelOf);
  const { focus } = zoom;
  const [clickToZoom, setClickToZoom] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [hoverStore] = useState(() => new FlameHoverStore());
  const [menu, setMenu] = useState<MenuState | null>(null);

  const search = useMemo(() => {
    const test = compileSearch(deferredQuery);
    if (test === null) {
      return null;
    }
    // A search reads every label, so the first one decodes the column once
    // (`toArray` keeps the result on the column); drawing decodes only the
    // labels it shows.
    const decoded = labels.toArray();
    return searchTree(tree, (node) => labelText(tree, node, (row) => decoded[row]), test);
  }, [tree, labels, deferredQuery]);

  const [palette, setPalette] = useState<FlamePalette | null>(null);
  const [labelFont, setLabelFont] = useState<LabelFont | null>(null);
  // Resolving theme references and the label font reads the computed style of
  // the mounted chart, so both are read after layout, once per data or theme
  // change rather than once per draw.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (container === null) {
      return;
    }
    setLabelFont(measureLabelFont(canvasRef.current));
    setPalette(
      buildFlamePalette({
        tree,
        labelOf,
        color,
        colorMode,
        resolve: createCssColorResolver(container),
      }),
    );
  }, [tree, labelOf, color, colorMode, scrollRef]);

  const formatValue = useMemo(
    () => getFormatter(valueFormat ?? DEFAULT_VALUE_FORMAT),
    [valueFormat],
  );
  const formatColor = useMemo(
    () => (color?.channel.format ? getFormatter(color.channel.format) : null),
    [color],
  );

  const boxHeight = Math.max(contentHeight(tree), orientation === 'flame' ? height : 0);
  const domainRef = useRef<FlameDomain>(domainOf(tree, tree.root));
  /** Stops the running zoom animation; `null` while none runs. */
  const cancelZoom = useRef<(() => void) | null>(null);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const scroller = scrollRef.current;
    const ctx = canvas?.getContext('2d');
    if (
      !canvas ||
      !scroller ||
      !ctx ||
      palette === null ||
      labelFont === null ||
      width <= 0 ||
      height <= 0
    ) {
      return;
    }
    const cssWidth = scroller.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFlameGraph({
      ctx,
      width: cssWidth,
      height,
      tree,
      domain: domainRef.current,
      focus,
      orientation,
      boxHeight,
      scrollTop: scroller.scrollTop,
      labelOf,
      palette,
      matches: search?.matches ?? null,
      font: labelFont.font,
      glyphWidth: labelFont.glyphWidth,
    });
  }, [
    scrollRef,
    palette,
    labelFont,
    width,
    height,
    tree,
    focus,
    orientation,
    boxHeight,
    labelOf,
    search,
  ]);

  const requestDraw = useRequestDraw(draw);
  useLayoutEffect(() => {
    if (cancelZoom.current === null) {
      draw();
    }
  }, [draw]);
  const drawZoomFrame = useEffectEvent(draw);

  // Zoom: ease the domain from what is on screen to the view's target. A wheel
  // zoom has already drawn its target and moves without easing.
  const { target, animate } = zoom;
  const { x0, x1 } = target;
  useEffect(() => {
    const to = { x0, x1 };
    const from = domainRef.current;
    if (!animate || prefersReducedMotion() || sameDomain(from, to)) {
      domainRef.current = to;
      requestDraw();
      return;
    }
    const startedAt = performance.now();
    let cancel: (() => void) | null = null;
    const stop = () => {
      cancel?.();
      cancelZoom.current = null;
    };
    const tick = () => {
      const t = Math.min(1, (performance.now() - startedAt) / ZOOM_MS);
      domainRef.current = lerpDomain(from, to, easeStandard(t));
      drawZoomFrame();
      cancel = t < 1 ? scheduleFrame(tick) : null;
      if (cancel === null) {
        cancelZoom.current = null;
      }
    };
    cancelZoom.current = stop;
    cancel = scheduleFrame(tick);
    return () => {
      stop();
      domainRef.current = to;
    };
  }, [tree, x0, x1, animate, requestDraw]);

  useScrollFocusIntoView(scrollRef, tree, animate ? focus : null, orientation, boxHeight, height);
  useStartAtRoot(scrollRef, scroller, orientation, boxHeight);

  const hitTest = useCallback(
    (clientX: number, clientY: number): number => {
      const canvas = canvasRef.current;
      const scroller = scrollRef.current;
      if (!canvas || !scroller) {
        return -1;
      }
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top + scroller.scrollTop;
      const depth = depthAt(y, tree, orientation, boxHeight);
      if (depth === -1 || x < 0 || x >= rect.width) {
        return -1;
      }
      const domain = domainRef.current;
      const v = domain.x0 + (x / rect.width) * (domain.x1 - domain.x0);
      return nodeAt(tree, depth, v);
    },
    [scrollRef, tree, orientation, boxHeight],
  );

  /** The hover at a pointer position, with the frame's box under the current domain. */
  const hoverAt = useCallback(
    (clientX: number, clientY: number): FlameHover | null => {
      const node = hitTest(clientX, clientY);
      const scroller = scrollRef.current;
      if (node === -1 || !scroller) {
        return null;
      }
      const domain = domainRef.current;
      const cssWidth = scroller.clientWidth;
      const scale = cssWidth / (domain.x1 - domain.x0);
      const left = Math.max(0, (tree.start[node]! - domain.x0) * scale);
      const right = Math.min(cssWidth, (tree.start[node]! + tree.total[node]! - domain.x0) * scale);
      return {
        node,
        clientX,
        clientY,
        box: {
          left,
          top: rowTop(tree.depth[node]!, orientation, boxHeight) - scroller.scrollTop,
          width: Math.max(0, right - left - 1),
        },
      };
    },
    [hitTest, scrollRef, tree, orientation, boxHeight],
  );

  // Dragging outside the frames pans a zoomed view horizontally and scrolls
  // the rows vertically.
  const {
    dragging,
    onPointerDown: handlePointerDown,
    onPointerMove: dragMove,
    onPointerUp: dragEnd,
    consumeClick,
  } = useFlameDrag({
    canStart: useCallback(
      (clientX: number, clientY: number) => hitTest(clientX, clientY) === -1,
      [hitTest],
    ),
    onStart: useCallback(() => {
      hoverStore.set(null);
      canvasRef.current?.focus({ preventScroll: true });
    }, [hoverStore]),
    onMove: useCallback(
      (dx: number, dy: number) => {
        const canvas = canvasRef.current;
        const scroller = scrollRef.current;
        if (!canvas || !scroller) {
          return;
        }
        scroller.scrollTop -= dy;
        if (!zoom.zoomed || dx === 0) {
          return;
        }
        const domain = domainRef.current;
        const perPixel = (domain.x1 - domain.x0) / canvas.getBoundingClientRect().width;
        const next = panDomain(tree, domain, -dx * perPixel);
        cancelZoom.current?.();
        domainRef.current = next;
        requestDraw();
        zoom.setDomain(next);
      },
      [scrollRef, zoom, tree, requestDraw],
    ),
  });
  const pannable = zoom.zoomed || boxHeight > height;

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (dragMove(event)) {
        return;
      }
      if (cancelZoom.current === null) {
        hoverStore.set(hoverAt(event.clientX, event.clientY));
      }
    },
    [dragMove, hoverAt],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      dragEnd(event);
      hoverStore.set(hoverAt(event.clientX, event.clientY));
    },
    [dragEnd, hoverAt],
  );

  // Cmd or Ctrl with the wheel (and a trackpad pinch, which arrives as Ctrl)
  // zooms around the pointer; a horizontal swipe pans a zoomed view. React
  // registers wheel listeners as passive, so this one is added by hand.
  const handleWheel = useEffectEvent((event: WheelEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? height : 1;
    const domain = domainRef.current;
    const rect = canvas.getBoundingClientRect();
    const perPixel = (domain.x1 - domain.x0) / rect.width;
    let next: FlameDomain;
    if (event.metaKey || event.ctrlKey) {
      const at = domain.x0 + (event.clientX - rect.left) * perPixel;
      next = zoomDomain(tree, domain, at, Math.exp(event.deltaY * unit * WHEEL_ZOOM_RATE));
    } else if (zoom.zoomed && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      next = panDomain(tree, domain, event.deltaX * unit * perPixel);
    } else {
      return;
    }
    event.preventDefault();
    cancelZoom.current?.();
    domainRef.current = next;
    requestDraw();
    hoverStore.set(hoverAt(event.clientX, event.clientY));
    zoom.setDomain(next);
  });
  // Keyed on the element: the empty state unmounts the scroll box, and the box
  // mounted when nodes return needs its own listener.
  useEffect(() => {
    if (!scroller) {
      return;
    }
    const listener = (event: WheelEvent) => handleWheel(event);
    scroller.addEventListener('wheel', listener, { passive: false });
    return () => scroller.removeEventListener('wheel', listener);
  }, [scroller]);

  /** Zooms into `node`, or back out when the last click zoomed into it. */
  const toggleZoom = useCallback(
    (node: number) => {
      hoverStore.set(null);
      if (zoom.isZoomedInto(node)) {
        zoom.zoomOut();
      } else if (node !== focus || zoom.zoomed) {
        zoom.zoomTo(node);
      }
    },
    [zoom, focus],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent) => {
      if (consumeClick()) {
        return;
      }
      const node = hitTest(event.clientX, event.clientY);
      if (node === -1) {
        return;
      }
      if (clickToZoom) {
        toggleZoom(node);
      } else {
        setMenu({ node, anchor: new DOMRect(event.clientX, event.clientY, 0, 0) });
      }
    },
    [consumeClick, hitTest, clickToZoom, toggleZoom],
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      const node = hitTest(event.clientX, event.clientY);
      if (node === -1) {
        return;
      }
      event.preventDefault();
      setMenu({ node, anchor: new DOMRect(event.clientX, event.clientY, 0, 0) });
    },
    [hitTest],
  );

  const handleMenuSelect = useCallback(
    (value: string) => {
      if (menu === null) {
        return;
      }
      if (value === 'zoom') {
        toggleZoom(menu.node);
      } else if (value === 'details') {
        onOpenDetails?.(menu.node);
      } else if (value === 'copy') {
        void navigator.clipboard?.writeText(labelOf(menu.node));
      }
    },
    [menu, toggleZoom, onOpenDetails, labelOf],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      if (query !== '') {
        setQuery('');
      } else if (zoom.zoomed) {
        hoverStore.set(null);
        zoom.reset();
      }
    },
    [query, zoom],
  );

  if (children?.empty) {
    return (
      <Flex direction="column" w="100%" h="100%">
        <Box {...BODY_SIZING.flamegraph}>{children.empty}</Box>
      </Flex>
    );
  }

  const rootTotal = tree.total[tree.root]!;
  return (
    <Flex direction="column" w="100%" h="100%" gap="sm" onKeyDown={handleKeyDown}>
      <HStack gap="sm" flexShrink={0}>
        <Box flex="1" minW="0" maxW="96">
          <TypeaheadInput
            size="xs"
            startElement={
              <Icon size="sm" color="fg.muted">
                <LuSearch />
              </Icon>
            }
            endElement={
              search !== null && (
                <Text textStyle="caption" color="fg.muted" whiteSpace="nowrap" aria-live="polite">
                  {search.count === 0
                    ? 'No matches'
                    : `${search.count.toLocaleString()} ${search.count === 1 ? 'frame' : 'frames'} · ${shareOf(search.value, rootTotal)}`}
                </Text>
              )
            }
          >
            <Input
              type="search"
              placeholder="Search frames"
              aria-label="Search frames"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              variant="flushed"
              border="none"
              flex={1}
              height="full"
              paddingX="none"
              fontSize="xs"
            />
          </TypeaheadInput>
        </Box>
        <Box flex="1" />
        {zoom.zoomed && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              hoverStore.set(null);
              zoom.reset();
            }}
          >
            <LuZoomOut />
            Reset zoom
          </Button>
        )}
        <Switch.Root
          size="sm"
          checked={clickToZoom}
          onCheckedChange={(details) => setClickToZoom(details.checked)}
          title="When off, a click opens the frame's menu"
        >
          <Switch.HiddenInput />
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          <Switch.Label fontSize="xs" color="fg.muted">
            Click to zoom
          </Switch.Label>
        </Switch.Root>
      </HStack>
      <Box
        ref={scrollRef}
        {...BODY_SIZING.flamegraph}
        position="relative"
        overflowY="auto"
        overflowX="hidden"
        onScroll={() => {
          hoverStore.set(null);
          requestDraw();
        }}
      >
        <Box
          position="sticky"
          top="0"
          style={{ height: `${height}px` }}
          // On the wrapper rather than the canvas, so the pointer stays on the
          // frame while it is over the frame's action button.
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={dragEnd}
          onPointerLeave={() => hoverStore.set(null)}
          onClick={handleClick}
          onContextMenu={handleContextMenu}
        >
          <chakra.canvas
            ref={canvasRef}
            role="img"
            aria-label={`Flame graph of ${tree.size.toLocaleString()} frames`}
            // Focusable so a click on a frame takes focus, and Escape then resets the zoom.
            tabIndex={0}
            outline="none"
            _focusVisible={{
              outline: '1px solid',
              outlineColor: 'colorPalette.focusRing',
              outlineOffset: '-1px',
            }}
            style={{
              display: 'block',
              width: '100%',
              height: `${height}px`,
            }}
          />
          {palette !== null && (
            <FlameHoverLayer
              store={hoverStore}
              canvasRef={canvasRef}
              tree={tree}
              labelOf={labelOf}
              palette={palette}
              focus={focus}
              formatValue={formatValue}
              formatColor={formatColor}
              color={color}
              details={details}
              actionMode={actionMode}
              onOpenDetails={onOpenDetails}
              detailsAriaHasPopup={detailsAriaHasPopup}
              onLinkNode={onLinkNode}
              linkNode={linkNode}
              link={children?.link ?? null}
              menuNode={menu?.node ?? null}
              emptyCursor={dragging ? 'grabbing' : pannable ? 'grab' : 'default'}
            />
          )}
        </Box>
        <Box style={{ height: `${Math.max(0, boxHeight - height)}px` }} />
      </Box>
      {palette !== null && palette.legend.length > 0 && (
        <Box flexShrink={0}>
          <LegendStrip entries={palette.legend} />
        </Box>
      )}
      <AnchoredMenu
        anchor={menu?.anchor ?? null}
        onClose={() => setMenu(null)}
        onSelect={handleMenuSelect}
      >
        <Menu.Item value="zoom">
          {menu !== null && zoom.isZoomedInto(menu.node) ? 'Zoom out' : 'Zoom to frame'}
        </Menu.Item>
        {onOpenDetails !== undefined && menu !== null && menu.node < tree.rowCount && (
          <Menu.Item value="details">Open details</Menu.Item>
        )}
        {menu !== null && linkNode === menu.node && children?.link && (
          <Menu.Item value="link" position="relative" css={STRETCHED_LINK_CSS}>
            Open link
            <LinkOverlay>{children.link}</LinkOverlay>
          </Menu.Item>
        )}
        <Menu.Item value="copy">Copy name</Menu.Item>
      </AnchoredMenu>
      {/* The opened frame's triggerable surface, such as a drawer; it portals itself. */}
      <div hidden>{children?.detail}</div>
    </Flex>
  );
};

/** Coalesces redraw requests from scrolling into one per animation frame. */
function useRequestDraw(draw: () => void): () => void {
  const drawRef = useRef(draw);
  useLayoutEffect(() => {
    drawRef.current = draw;
  }, [draw]);
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => pending.current?.(), []);
  return useCallback(() => {
    if (pending.current !== null) {
      return;
    }
    pending.current = scheduleFrame(() => {
      pending.current = null;
      drawRef.current();
    });
  }, []);
}

/**
 * Scrolls a frame zoomed into by a click that sits outside the visible rows
 * back into view, with a little context. `focus` is `null` for a wheel zoom,
 * which leaves the scroll position alone.
 */
function useScrollFocusIntoView(
  scrollRef: { current: HTMLDivElement | null },
  tree: FlameTree,
  focus: number | null,
  orientation: 'icicle' | 'flame',
  boxHeight: number,
  height: number,
) {
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || height <= 0 || focus === null) {
      return;
    }
    const top = rowTop(tree.depth[focus]!, orientation, boxHeight);
    if (top >= scroller.scrollTop && top + ROW_HEIGHT <= scroller.scrollTop + height) {
      return;
    }
    const context = CONTEXT_ROWS * ROW_HEIGHT;
    scroller.scrollTop =
      orientation === 'icicle' ? top - context : top + ROW_HEIGHT + context - height;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus moves the scroll position; resizing leaves it to the user
  }, [focus, tree]);
}

/**
 * A flame graph opens scrolled to its root row at the bottom, once for each
 * scroll box mounted, so a graph that returns from its empty state opens
 * there too.
 */
function useStartAtRoot(
  scrollRef: { current: HTMLDivElement | null },
  mounted: HTMLDivElement | null,
  orientation: 'icicle' | 'flame',
  boxHeight: number,
) {
  const placed = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (orientation !== 'flame' || !scroller || placed.current === mounted || boxHeight <= 0) {
      return;
    }
    placed.current = mounted;
    scroller.scrollTop = scroller.scrollHeight;
  }, [scrollRef, mounted, orientation, boxHeight]);
}

function flameActionMode(hasTriggerable: boolean, hasLink: boolean): FlameActionMode | null {
  if (hasLink) {
    return hasTriggerable ? 'peek' : 'link';
  }
  return hasTriggerable ? 'click' : null;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The label font and the advance of one of its glyphs; labels are monospaced. */
interface LabelFont {
  font: string;
  glyphWidth: number;
}

function measureLabelFont(canvas: HTMLCanvasElement | null): LabelFont | null {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) {
    return null;
  }
  const font = `${LABEL_FONT_WEIGHT} ${LABEL_FONT_SIZE}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.font = font;
  return { font, glyphWidth: ctx.measureText('0').width };
}

/** A node's label text: `all` for the synthetic root, `(unknown)` for a null cell. */
function labelText(tree: FlameTree, node: number, cell: (row: number) => unknown): string {
  if (tree.syntheticRoot && node === tree.root) {
    return SYNTHETIC_ROOT_LABEL;
  }
  const label = cell(node);
  return label === null || label === undefined ? NULL_LABEL : String(label);
}
