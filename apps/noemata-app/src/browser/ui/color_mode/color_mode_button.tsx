import { IconButton, type IconButtonProps } from '../icon_button.tsx';
import { Tooltip } from '../tooltip.tsx';
import { COLOR_MODE_PREFERENCE_LABELS } from './color_mode_constants.ts';
import { ColorModeIcon } from './color_mode_icon.tsx';
import { useColorMode } from './use_color_mode.ts';

interface ColorModeButtonProps extends Omit<IconButtonProps, 'aria-label'> {}

/** Cycles the theme through Automatic, Light, and Dark, showing the current one. */
export function ColorModeButton(props: ColorModeButtonProps) {
  const { preference, cyclePreference } = useColorMode();
  const name = COLOR_MODE_PREFERENCE_LABELS[preference];
  return (
    <Tooltip
      content={name}
      openDelay={200}
      showArrow
      // Stays open on click, so it shows the theme just picked.
      closeOnClick={false}
      closeOnPointerDown={false}
    >
      <IconButton
        onClick={cyclePreference}
        aria-label={`Theme: ${name}`}
        layerStyle="barButton"
        {...props}
      >
        <ColorModeIcon />
      </IconButton>
    </Tooltip>
  );
}
