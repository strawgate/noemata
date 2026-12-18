import { Box, Center, Flex, Spinner, Text, type SystemStyleObject } from '@chakra-ui/react';
import { Link } from '@tanstack/react-router';
import { LuClock, LuHouse, LuSearch } from 'react-icons/lu';
import { ColorModeButton } from '../../../ui/color_mode/color_mode_button.tsx';
import { LogoIcon } from '../../logo/logo_icon.tsx';
import { useCommandContext } from '../../command/use_command_context.ts';
import { UserButton } from '../top_bar/user_button.tsx';
import { useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';
import { useRecentFrames } from '../../../pages/frame_detail/use_recent_frames.ts';
import { FramesSection } from './frames_section.tsx';
import { NavRow } from './nav_row.tsx';
import { NavBarToggleButton } from './nav_bar_toggle_button.tsx';
import { NavSectionLabel } from './nav_section_label.tsx';
import { useCurrentRoutePath } from './use_current_route_path.ts';
import { useFrameNavTree } from './use_frame_nav_tree.ts';
import { useNavBarOpen } from './use_nav_bar_open.ts';

/** Width of the icon column — constant across collapsed/expanded so the logo
 * and avatar never shift position when the rail toggles. */
const ICON_COLUMN_WIDTH = '14';
const EXPANDED_WIDTH = '72';

/** Recents shown in the rail; the full list lives on the frames home page. */
const RAIL_RECENTS = 4;

/** Recently opened frames, as a stand-in until pinning exists. */
function RecentsSection() {
  const { recents } = useRecentFrames();
  const ambient = useAmbientSearch();
  if (recents.length === 0) {
    return null;
  }
  return (
    <>
      <NavSectionLabel>Recent</NavSectionLabel>
      {recents.slice(0, RAIL_RECENTS).map((recent) => (
        <NavRow
          key={recent.frameId}
          icon={<LuClock />}
          label={recent.title}
          target={{ to: `/@frames/${recent.frameId}`, search: ambient }}
        />
      ))}
    </>
  );
}

/**
 * The rail's expanded contents. Split out so it mounts only while the rail is
 * expanded — that is what keeps its subscriptions and lookups from running at
 * all for a user who never expands it.
 */
function NavBarContent() {
  const { open: openCommands } = useCommandContext();
  const { nodes, childrenOf, location, titleOf, iconOf, isNavigable, loading } =
    useFrameNavTree(useCurrentRoutePath());

  return (
    <>
      <RecentsSection />
      <NavSectionLabel>Frames</NavSectionLabel>
      {loading ? (
        <Flex alignItems="center" gap="sm" paddingX="sm" paddingY="xs">
          <Spinner size="xs" />
          <Text color="fg.muted">Loading…</Text>
        </Flex>
      ) : nodes.length === 0 ? (
        <Text color="fg.muted" paddingX="sm" paddingY="xs">
          No frames yet
        </Text>
      ) : (
        <FramesSection
          nodes={nodes}
          childrenOf={childrenOf}
          titleOf={titleOf}
          iconOf={iconOf}
          isNavigable={isNavigable}
          location={location}
        />
      )}
      <NavSectionLabel>Everything else</NavSectionLabel>
      <NavRow
        icon={<LuSearch />}
        label="All frames"
        onClick={() => openCommands()}
        trailing={
          <Text color="fg.subtle" paddingRight="2xs">
            ⌘K
          </Text>
        }
      />
    </>
  );
}

/**
 * One row of the icon column: a fixed-width slot holding the icon (always at
 * the same padding/alignment, collapsed or expanded) plus an inert text label
 * that only renders once expanded. The icon slot's own box never changes size
 * or position between states — only the label's presence toggles.
 */
function RailIconRow({ icon, label }: { icon: React.ReactNode; label?: React.ReactNode }) {
  return (
    <Flex alignItems="center" gap="sm">
      <Center width={ICON_COLUMN_WIDTH} flexShrink={0}>
        {icon}
      </Center>
      {label ? (
        <Text textStyle="label" color="fg.muted" truncate>
          {label}
        </Text>
      ) : null}
    </Flex>
  );
}

/**
 * Hovering or focusing anywhere on the logo link fills the round logo box and
 * swaps the logo for a home glyph, so the link shows where it goes.
 */
const HOME_LINK_STYLES: SystemStyleObject = {
  borderRadius: 'xs',
  _focusVisible: {
    outlineWidth: '2px',
    outlineStyle: 'solid',
    outlineColor: 'colorPalette.focusRing',
    outlineOffset: '1px',
  },
  '& [data-glyph-box]': {
    transition: 'background-color {durations.fast} {easings.ease-out}',
  },
  '&:hover [data-glyph-box], &:focus-visible [data-glyph-box]': { bg: 'bg.muted' },
  '&:active [data-glyph-box]': { bg: 'bg.emphasized' },
  '& [data-glyph=home]': { display: 'none' },
  '&:hover [data-glyph=logo], &:focus-visible [data-glyph=logo]': { display: 'none' },
  '&:hover [data-glyph=home], &:focus-visible [data-glyph=home]': { display: 'flex' },
};

/**
 * The Noemata logo, plus the wordmark while the rail is expanded, as one link
 * to the home page. The logo box matches an sm icon button, so it lines up with
 * the other rail icons.
 */
function RailLogo({ isOpen }: { isOpen: boolean }) {
  return (
    <Flex
      asChild
      alignItems="center"
      gap="sm"
      width="fit-content"
      maxW="full"
      css={HOME_LINK_STYLES}
    >
      <Link to="/" search={{}} aria-label="Home">
        <Center width={ICON_COLUMN_WIDTH} flexShrink={0}>
          <Center data-glyph-box="" boxSize="8" borderRadius="full">
            <Center as="span" data-glyph="logo">
              <LogoIcon size="sm" />
            </Center>
            <Center as="span" data-glyph="home" css={{ '& svg': { boxSize: '4' } }}>
              <LuHouse />
            </Center>
          </Center>
        </Center>
        {isOpen ? (
          <Text
            as="span"
            fontSize="sm"
            fontWeight="semibold"
            color="fg"
            textTransform="uppercase"
            letterSpacing="5px"
            paddingEnd="sm"
          >
            Noemata
          </Text>
        ) : null}
      </Link>
    </Flex>
  );
}

/**
 * The rail's bottom section: color-mode toggle and user avatar. Collapsed,
 * they stack as two separate icon rows (color mode above the avatar).
 * Expanded, the color-mode toggle instead sits at the end of the avatar's row;
 * the avatar and username together are one clickable trigger for the user menu.
 */
function RailAccountSection({ isOpen }: { isOpen: boolean }) {
  if (!isOpen) {
    return (
      <Flex direction="column" gap="sm">
        <RailIconRow icon={<ColorModeButton />} />
        <RailIconRow icon={<UserButton />} />
      </Flex>
    );
  }

  return (
    <Flex alignItems="center">
      <Box flex="1" minW="0">
        <UserButton showLabel iconSlotWidth={ICON_COLUMN_WIDTH} labelGap="-2xs" />
      </Box>
      <Box paddingEnd="sm">
        <ColorModeButton />
      </Box>
    </Flex>
  );
}

/**
 * The app's navigation rail: a full-height column to the left of the top bar
 * and content alike. Collapsed, it is a 56px strip holding the logo (a link to
 * the home page) with the expand button below it at the top, and the
 * color-mode toggle plus user avatar stacked at the bottom. Expanded, the
 * column widens to also show the "Noemata" wordmark beside the logo with the
 * collapse button at the end of that row, the frame tree (recents and the
 * workspace's frame hierarchy) in the middle, and the username beside the
 * avatar with the color-mode toggle moved onto that same row. The logo and
 * avatar keep their position in both states; only the labels, the frame tree,
 * the toggle button, and the color-mode toggle's row move or appear.
 */
export function NavBar() {
  const navBar = useNavBarOpen();
  const { isOpen } = navBar;

  return (
    <Flex
      as="nav"
      aria-label="Frames"
      direction="column"
      flexShrink={0}
      width={isOpen ? EXPANDED_WIDTH : ICON_COLUMN_WIDTH}
      height="100%"
      overflow="hidden"
      backgroundColor="bg"
      borderRightWidth="1px"
      // Same ink as the top bar's bottom border, so the two chrome edges read
      // as one line around the content.
      borderColor="border.emphasized"
    >
      {isOpen ? (
        <Flex alignItems="center" paddingY="sm">
          <Box flex="1" minW="0">
            <RailLogo isOpen />
          </Box>
          <Box paddingEnd="sm">
            <NavBarToggleButton navBar={navBar} />
          </Box>
        </Flex>
      ) : (
        <Flex direction="column" gap="sm" paddingY="sm">
          <RailLogo isOpen={false} />
          <RailIconRow icon={<NavBarToggleButton navBar={navBar} />} />
        </Flex>
      )}

      {isOpen ? (
        // Reserve the scrollbar's track even when it isn't needed, so rows
        // keep their position as the tree grows past the viewport instead of
        // shifting sideways the moment a scrollbar appears.
        <Box
          flex="1"
          minH={0}
          overflowY="auto"
          scrollbarGutter="stable"
          paddingX="sm"
          paddingY="sm"
        >
          <NavBarContent />
        </Box>
      ) : (
        <Box flex="1" />
      )}

      <Box paddingY="sm">
        <RailAccountSection isOpen={isOpen} />
      </Box>
    </Flex>
  );
}
