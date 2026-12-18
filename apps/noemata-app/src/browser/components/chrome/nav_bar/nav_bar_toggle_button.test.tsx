// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { NavBarToggleButton } from './nav_bar_toggle_button.tsx';

afterEach(cleanup);

/** Renders the button for a rail state, clicks it, and reads its label and calls. */
function clickToggle(isOpen: boolean) {
  const calls: string[] = [];
  render(
    <ChakraProvider value={defaultSystem}>
      <NavBarToggleButton
        navBar={{ isOpen, open: () => calls.push('open'), close: () => calls.push('close') }}
      />
    </ChakraProvider>,
  );
  const button = screen.getByRole('button');
  fireEvent.click(button);
  return { label: button.getAttribute('aria-label'), calls };
}

describe('NavBarToggleButton', () => {
  it('expands a collapsed rail', () => {
    expect(clickToggle(false)).toEqual({ label: 'Expand navigation', calls: ['open'] });
  });

  it('collapses an expanded rail', () => {
    expect(clickToggle(true)).toEqual({ label: 'Collapse navigation', calls: ['close'] });
  });
});
