import { useBreakpointValue } from '@chakra-ui/react';
import { useLocation } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useSidePanelHandle } from '../../side_panel/use_side_panel_handle.ts';
import type { PanelOpenState } from '../../side_panel/side_panel_types.ts';
import type { Shortcut } from '../../command/command_types.ts';
import { routePathOf } from './use_current_route_path.ts';

const STORAGE_KEY = 'noemata:nav-bar:state';

/** Toggles the rail. ⌘B belongs to the debug panel, so the rail takes the neighbouring ⌘\\. */
export const NAV_BAR_TOGGLE_SHORTCUT: Shortcut = { key: '\\', meta: true };

/**
 * The rail's expanded/collapsed state, persisted per browser and shared across
 * tabs and hook instances — `NavBarToggleButton` toggles it, and the rail
 * reads it to size itself. It is the same persisted open/closed
 * handle the side panels use, so the rail starts collapsed and follows the
 * same storage convention.
 *
 * Visiting the home page on a wide viewport auto-expands it: home offers only
 * its recents, so the rail beside it is what makes the workspace reachable
 * from there. This only fires once per arrival — the button still toggles it
 * normally afterward, including on home itself, without this effect
 * immediately reopening a manual close.
 */
export function useNavBarOpen(): PanelOpenState {
  const stored = useSidePanelHandle(STORAGE_KEY);
  const atHome = useAtHome();
  const wideEnough = useNavBarWideEnough();
  const { open } = stored;

  const autoOpenedFor = useRef<boolean | null>(null);
  useEffect(() => {
    const shouldAutoOpen = atHome && wideEnough;
    if (shouldAutoOpen && autoOpenedFor.current !== shouldAutoOpen) {
      open();
    }
    autoOpenedFor.current = shouldAutoOpen;
  }, [atHome, wideEnough, open]);

  return stored;
}

/** Whether the route under the app chrome addresses no frame. */
function useAtHome(): boolean {
  return useLocation({ select: (location) => routePathOf(location.pathname) === null });
}

/** Whether the viewport is wide enough for home to auto-expand the rail. */
function useNavBarWideEnough(): boolean {
  // `ssr: false` evaluates the query on first render — the app is client-only,
  // and deferring it would flash a collapsed rail on home.
  const wideEnough = useBreakpointValue({ base: false, md: true }, { ssr: false });
  return wideEnough === true;
}
