import { Box, Flex, Splitter } from '@chakra-ui/react';
import { LuPanelLeft } from 'react-icons/lu';
import { useLoaderData } from '@tanstack/react-router';
import { useMemo, useRef } from 'react';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { BrowserCommandRegistryProvider } from '../../commands/browser_command_registry_provider.tsx';
import { AuthBootstrapContext } from '../../bootstrap/auth_bootstrap_context.ts';
import { useAuthBootstrap } from '../../bootstrap/use_auth_bootstrap.ts';
import { isWorkspaceWritable } from '../../bootstrap/workspace_writable.ts';
import { DrawerBoundaryContext } from '../elements/drawer/drawer_boundary_context.tsx';
import { DBEngineProvider } from '../../db/db_engine_provider.tsx';
import { WorkspaceProvider } from '../../workspace/workspace_provider.tsx';
import type { WorkspaceInjection } from '../../workspace/workspace_types.ts';
import { CurrentFrameProvider } from '../current_view/current_frame_provider.tsx';
import { RouteTimerangeProvider } from '../current_view/route_timerange_provider.tsx';
import { AgentModelsProvider } from '../agent_panel/agent_models_provider.tsx';
import { AgentAttachmentsProvider } from '../agent_attachments/agent_attachments_provider.tsx';
import { CurrentViewProvider } from '../current_view/current_view_provider.tsx';
import { useDimensions } from '../elements/util/use_dimensions.ts';
import { FileEditorProvider } from '../editor_panel/file_editor_provider.tsx';
import { useCloseFileCommand } from '../editor_panel/use_close_file_command.tsx';
import { NotebookSessionProvider } from '../notebook_panel/notebook_session_provider.tsx';
import { RuntimeRegistryProvider } from '../runtime_registry/runtime_registry_provider.tsx';
import { TimerangeClockProvider } from '../timerange_clock/timerange_clock_provider.tsx';
import { DebugNavigationProvider } from '../debug_panel/debug_navigation.ts';
import { NodeHighlightProvider } from '../../highlight/node_highlight.ts';
import { SidePanel } from '../side_panel/side_panel.tsx';
import {
  SidePanelProvider,
  type SidePanelAvailability,
} from '../side_panel/side_panel_provider.tsx';
import { useAgentPanelCommand } from '../side_panel/use_agent_panel_command.tsx';
import { useDebugPanelCommand } from '../side_panel/use_debug_panel_command.tsx';
import { useEditorPanelCommand } from '../side_panel/use_editor_panel_command.tsx';
import { useFullscreenPanelCommand } from '../side_panel/use_fullscreen_panel_command.tsx';
import { useNotebookPanelCommand } from '../side_panel/use_notebook_panel_command.tsx';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import {
  SIDE_PANEL_MAX_WIDTH,
  SIDE_PANEL_MIN_WIDTH_PX,
  useSidePanelLayout,
} from '../side_panel/use_side_panel_layout.ts';
import { usePanelToggleCommand } from '../side_panel/use_panel_toggle_command.ts';
import { useCacheCommands } from '../../cache/use_cache_commands.tsx';
import { DraftStatusProvider } from '../../draft_status/draft_status_provider.tsx';
import { WorkspaceDraftProvider } from '../../pages/workspace/workspace_draft_provider.tsx';
import { useDraftStatus } from '../../draft_status/use_draft_status.ts';
import { AppCommandProvider } from './app_command_provider.tsx';
import { NavBar } from './nav_bar/nav_bar.tsx';
import { NAV_BAR_TOGGLE_SHORTCUT, useNavBarOpen } from './nav_bar/use_nav_bar_open.ts';
import { TopBar } from './top_bar/top_bar.tsx';

const MAIN_PANEL_ID = 'main';
const SIDE_PANEL_ID = 'side';

function ChromeLayout({ children }: { children: React.ReactNode }) {
  const {
    agent: agentPanel,
    notebook: notebookPanel,
    editor: editorPanel,
    debug: debugPanel,
    visible,
    fullscreen,
    closeAll,
  } = useSidePanelContext();
  // The notebook needs a layer that accepts writes. The editor opens files
  // read-only when no layer accepts writes. The agent panel requires its own
  // `agent` bootstrap because its file tools need a disk.
  const bootstrap = useAuthBootstrap();
  const workspaceWritable = isWorkspaceWritable(bootstrap);
  useAgentPanelCommand();
  useNotebookPanelCommand(workspaceWritable);
  useEditorPanelCommand();
  useDebugPanelCommand();
  useCloseFileCommand();
  useFullscreenPanelCommand();
  const { status: draftStatus } = useDraftStatus();
  const draftCounts = useMemo(
    () =>
      draftStatus === null
        ? null
        : { changes: draftStatus.changes.length, conflicts: draftStatus.conflicts.length },
    [draftStatus],
  );
  const navBar = useNavBarOpen();
  usePanelToggleCommand({
    id: 'nav:toggle',
    label: 'Toggle navigation',
    icon: <LuPanelLeft />,
    shortcut: NAV_BAR_TOGGLE_SHORTCUT,
    handle: navBar,
  });

  const { containerWidth, resizeContainer } = useSidePanelLayout();

  // The 240px floor is a pixel value but the splitter works in viewport
  // percentages, so convert it against the measured content width. Below that
  // the min collapses (never above 60%), and the resting width is floored to it
  // so a persisted percentage can't render the region narrower than 240px.
  const { ref: contentRef, width: contentWidth } = useDimensions<HTMLDivElement>();
  const minWidth =
    contentWidth > 0
      ? Math.min(SIDE_PANEL_MAX_WIDTH, (SIDE_PANEL_MIN_WIDTH_PX / contentWidth) * 100)
      : 0;
  const sideWidth = Math.max(containerWidth, minWidth);

  // Non-scrolling, positioned wrapper around the main panel. Drawers opened in
  // the main region anchor to this (so they stay put while frame content scrolls
  // inside) rather than to the viewport.
  const drawerBoundaryRef = useRef<HTMLDivElement | null>(null);

  // The side region has a persisted width; `SidePanel` splits it between the
  // open panels. Toggling a panel re-splits the same region rather than resizing
  // it, so the main↔side boundary only moves when the user drags it. Full-screen
  // gives the side region the whole content width (main collapses to zero).
  const sizes: [number, number] = fullscreen
    ? [0, 100]
    : visible
      ? [100 - sideWidth, sideWidth]
      : [100, 0];

  return (
    // The rail is a full-height column beside everything else, so expanding it
    // pushes the top bar and content aside rather than covering them.
    <Flex height="100vh" width="100%" bg="bg" color="fg">
      <NavBar />
      <Box flex={1} minW={0} display="flex" flexDirection="column">
        <TopBar
          showAgent={Boolean(bootstrap.agent)}
          showNotebook={workspaceWritable}
          draftCounts={draftCounts}
        />
        {/* `minW={0}` keeps the splitter's content from setting a min-content
            floor that would stop the side region from collapsing. */}
        <Splitter.Root
          ref={contentRef}
          flex={1}
          minW={0}
          minH={0}
          panels={[
            { id: MAIN_PANEL_ID },
            {
              id: SIDE_PANEL_ID,
              collapsible: true,
              collapsedSize: 0,
              minSize: minWidth,
            },
          ]}
          size={sizes}
          onResize={(details) => {
            // A full-screened region owns the width; ignore drags so it isn't
            // persisted as the side region's resting width.
            if (fullscreen) {
              return;
            }
            // Dragging the main↔side divider resizes the side region; when a row
            // is split in two the change is shared evenly between its columns.
            const splitRow =
              (notebookPanel.isOpen && agentPanel.isOpen) ||
              (editorPanel.isOpen && debugPanel.isOpen);
            resizeContainer(details.size[1], splitRow);
          }}
          onCollapse={(details) => {
            if (details.panelId === SIDE_PANEL_ID) {
              closeAll();
            }
          }}
        >
          <Splitter.Panel id={MAIN_PANEL_ID}>
            <Box
              ref={drawerBoundaryRef}
              position="relative"
              height="100%"
              minH={0}
              overflow="hidden"
            >
              <Box height="100%" minH={0} overflowY="auto">
                <DrawerBoundaryContext.Provider value={drawerBoundaryRef}>
                  {children}
                </DrawerBoundaryContext.Provider>
              </Box>
            </Box>
          </Splitter.Panel>

          <Splitter.ResizeTrigger
            id={`${MAIN_PANEL_ID}:${SIDE_PANEL_ID}`}
            display={fullscreen || !visible ? 'none' : undefined}
          />

          {/* The seam against the main region. A drawer opened in that region
              is clipped to it and pinned to its right edge, so the drawer's own
              shadow is cut away there — without this the two surfaces meet with
              no edge at all. On the panel rather than the drawer, so it exists
              exactly when the side region does. */}
          <Splitter.Panel
            id={SIDE_PANEL_ID}
            borderInlineStartWidth="1px"
            borderInlineStartColor="border"
          >
            <SidePanel />
          </Splitter.Panel>
        </Splitter.Root>
      </Box>
    </Flex>
  );
}

/**
 * Every context the frame renderer needs, with none of the surrounding
 * furniture. Split out of {@link Chrome} so a chrome-less host — the
 * `/render/@frames/$` screenshot route — mounts the same providers without the
 * nav bar, top bar and side panel.
 *
 * Both routes supply their authenticated startup response through a shared context.
 */
export function AppProviders({
  bootstrap,
  injection,
  children,
}: {
  bootstrap: AuthContextResponse;
  /** In-memory workspace additions. The render route supplies page overrides; the app supplies `null`. */
  injection: WorkspaceInjection | null;
  children: React.ReactNode;
}) {
  const { deployment } = bootstrap;
  const workspaceWritable = isWorkspaceWritable(bootstrap);
  const agent = Boolean(bootstrap.agent);
  const availability = useMemo<SidePanelAvailability>(
    () => ({ agent, notebook: workspaceWritable }),
    [agent, workspaceWritable],
  );
  return (
    <AuthBootstrapContext value={bootstrap}>
      <BrowserCommandRegistryProvider>
        <RouteTimerangeProvider>
          <AppCommandProvider>
            <CacheCommands />
            <SidePanelProvider availability={availability}>
              <DBEngineProvider deployment={deployment}>
                <WorkspaceProvider injection={injection}>
                  <CurrentViewProvider>
                    <NotebookSessionProvider>
                      <FileEditorProvider>
                        <CurrentFrameProvider>
                          <RuntimeRegistryProvider>
                            {/* App-wide node-id channels: the debug panel highlights /
                            reveals rendered blocks across the frame ↔ side-panel
                            trees, which are siblings below these providers. */}
                            <NodeHighlightProvider>
                              <DebugNavigationProvider>
                                <AgentModelsProvider>
                                  <AgentAttachmentsProvider>
                                    <TimerangeClockProvider>{children}</TimerangeClockProvider>
                                  </AgentAttachmentsProvider>
                                </AgentModelsProvider>
                              </DebugNavigationProvider>
                            </NodeHighlightProvider>
                          </RuntimeRegistryProvider>
                        </CurrentFrameProvider>
                      </FileEditorProvider>
                    </NotebookSessionProvider>
                  </CurrentViewProvider>
                </WorkspaceProvider>
              </DBEngineProvider>
            </SidePanelProvider>
          </AppCommandProvider>
        </RouteTimerangeProvider>
      </BrowserCommandRegistryProvider>
    </AuthBootstrapContext>
  );
}

/** Mounted below `CommandProvider` so the caching commands exist on every page. */
function CacheCommands(): null {
  useCacheCommands();
  return null;
}

export function Chrome({ children }: { children: React.ReactNode }) {
  const bootstrap = useLoaderData({
    from: '/index',
  });
  return (
    <AppProviders bootstrap={bootstrap} injection={null}>
      <DraftStatusProvider enabled={isWorkspaceWritable(bootstrap)}>
        <WorkspaceDraftProvider>
          <ChromeLayout>{children}</ChromeLayout>
        </WorkspaceDraftProvider>
      </DraftStatusProvider>
    </AppProviders>
  );
}
