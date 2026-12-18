import { LuPanelLeftClose, LuPanelLeftOpen } from 'react-icons/lu';
import { IconButton } from '../../../ui/icon_button.tsx';
import { ICON_BUTTON_GLYPH_VAR } from '../../../ui/icon_button_glyph.ts';
import { Tooltip } from '../../../ui/tooltip.tsx';
import type { PanelOpenState } from '../../side_panel/side_panel_types.ts';
import { formatShortcut } from '../../command/shortcut_utils.ts';
import { NAV_BAR_TOGGLE_SHORTCUT } from './use_nav_bar_open.ts';

/**
 * Expands or collapses the navigation rail. The expanded rail shows it at the
 * end of its logo row, and the collapsed rail below the logo.
 */
export function NavBarToggleButton({ navBar }: { navBar: PanelOpenState }) {
  const { isOpen, open, close } = navBar;
  const label = isOpen ? 'Collapse navigation' : 'Expand navigation';
  return (
    <Tooltip
      content={`${label} (${formatShortcut(NAV_BAR_TOGGLE_SHORTCUT)})`}
      openDelay={200}
      showArrow
      positioning={{ placement: 'right' }}
    >
      <IconButton
        onClick={isOpen ? close : open}
        aria-label={label}
        layerStyle="barButton"
        // One step below the sm glyph, so the panel icon reads lighter than the logo.
        css={{ [ICON_BUTTON_GLYPH_VAR]: 'sizes.3.5' }}
      >
        {isOpen ? <LuPanelLeftClose /> : <LuPanelLeftOpen />}
      </IconButton>
    </Tooltip>
  );
}
