import { useTheme } from 'next-themes';
import {
  COLOR_MODE_PREFERENCES,
  type ColorMode,
  type ColorModePreference,
} from './color_mode_constants.ts';

export interface UseColorModeReturn {
  /** The color mode in effect, with `system` resolved against the OS setting. */
  colorMode: ColorMode;
  /** The theme the user picked. */
  preference: ColorModePreference;
  /** Moves to the next preference in {@link COLOR_MODE_PREFERENCES}. */
  cyclePreference: () => void;
}

function isColorModePreference(value: string | undefined): value is ColorModePreference {
  return COLOR_MODE_PREFERENCES.some((preference) => preference === value);
}

export function useColorMode(): UseColorModeReturn {
  const { theme, resolvedTheme, setTheme, forcedTheme } = useTheme();
  const colorMode = (forcedTheme || resolvedTheme) as ColorMode;
  // `theme` is undefined only before `next-themes` reads storage; the resolved
  // mode stands in until then.
  const preference = isColorModePreference(theme) ? theme : colorMode;
  const index = COLOR_MODE_PREFERENCES.indexOf(preference);
  const nextPreference =
    COLOR_MODE_PREFERENCES[(index + 1) % COLOR_MODE_PREFERENCES.length] ?? 'system';
  return {
    colorMode,
    preference,
    cyclePreference: () => setTheme(nextPreference),
  };
}
