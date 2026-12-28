// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { SubIcons } from '../src/components/icons';
import { AppearanceMenu } from '../src/wa/AppearanceMenu';

it('on System the button shows the look in use, and moves with the system', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let changed = () => {};
  const media = { matches: true, addEventListener: (_: string, l: () => void) => (changed = l), removeEventListener: () => {} };
  window.matchMedia = () => media as unknown as MediaQueryList;

  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<AppearanceMenu />));
  const button = () => host.querySelector('[slot="trigger"] [title]')!;
  // The parser rewrites the markup, so compare against the same markup parsed.
  const drawn = (d: string) => Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), { innerHTML: d }).innerHTML;

  expect(button().querySelector('svg')!.innerHTML).toBe(drawn(SubIcons.moon));
  expect(button().getAttribute('title')).toBe('Change appearance (System, dark now)');

  act(() => {
    media.matches = false;
    changed();
  });
  expect(button().querySelector('svg')!.innerHTML).toBe(drawn(SubIcons.sun));
  act(() => root.unmount());
});
