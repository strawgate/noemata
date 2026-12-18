import { LuMoon, LuSun, LuSunMoon } from 'react-icons/lu';
import { useColorMode } from './use_color_mode.ts';

/** The icon of the picked theme; `LuSunMoon` marks the automatic one, which follows the OS. */
export function ColorModeIcon() {
  const { preference } = useColorMode();
  switch (preference) {
    case 'system':
      return <LuSunMoon />;
    case 'dark':
      return <LuMoon />;
    case 'light':
      return <LuSun />;
  }
}
