// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { ColorModeButton } from './color_mode_button.tsx';
import { ColorModeProvider } from './color_mode_provider.tsx';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** Clicks the switcher `clicks` times and reads its label after each step. */
function cycleLabels(clicks: number): string[] {
  render(
    <ChakraProvider value={defaultSystem}>
      <ColorModeProvider>
        <ColorModeButton />
      </ColorModeProvider>
    </ChakraProvider>,
  );
  const labels = [screen.getByRole('button').getAttribute('aria-label') ?? ''];
  for (let i = 0; i < clicks; i++) {
    act(() => {
      fireEvent.click(screen.getByRole('button'));
    });
    labels.push(screen.getByRole('button').getAttribute('aria-label') ?? '');
  }
  return labels;
}

describe('ColorModeButton', () => {
  it('cycles from the dark default through Automatic and Light back to Dark', () => {
    expect(cycleLabels(3)).toEqual([
      'Theme: Dark',
      'Theme: Automatic',
      'Theme: Light',
      'Theme: Dark',
    ]);
  });
});
