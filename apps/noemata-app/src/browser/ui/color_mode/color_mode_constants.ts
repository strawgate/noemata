export type ColorMode = 'light' | 'dark';

/** The theme the user picks: a fixed color mode, or `system` to follow the OS. */
export type ColorModePreference = ColorMode | 'system';

/** The order the theme switcher cycles through. */
export const COLOR_MODE_PREFERENCES: readonly ColorModePreference[] = ['system', 'light', 'dark'];

export const COLOR_MODE_PREFERENCE_LABELS: Record<ColorModePreference, string> = {
  system: 'Automatic',
  light: 'Light',
  dark: 'Dark',
};
