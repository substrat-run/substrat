// @vitest-environment jsdom
/**
 * The shell's words: every one replaceable, layered on Web Awesome's translation registry (the
 * shell's own `labels`, then the registered language, then English). Its own file because a
 * registered translation is page-wide and would leak into the other suites.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubAppShell } from '../src/app-shell.js';

let shellModule: typeof import('../src/app-shell.js');

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  shellModule = await import('../src/app-shell.js');
});

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('lang');
});

async function shell(props: Partial<SubAppShell> = {}) {
  const el = document.createElement('sub-app-shell') as SubAppShell;
  Object.assign(el, { items: [{ id: 'a', label: 'A', href: '#/a' }], ...props });
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** What the shell says in its own shadow root, outside the slotted `<sub-user-menu>`, whose words are its own. */
function spoken(el: SubAppShell): string {
  const root = el.shadowRoot!;
  const out = [root.querySelector('[slot=skip-to-content]')!.textContent, root.querySelector('.sr-only')!.textContent];
  for (const nav of root.querySelectorAll('nav')) out.push(nav.getAttribute('aria-label') ?? '');
  return out.join(' | ');
}

describe('<sub-app-shell> labels', () => {
  it('says its English by default, and its own labels replace each word', async () => {
    expect(spoken(await shell())).toBe('Skip to content | Open menu | Main');
    const own = { skipToContent: '«skip»', openMenu: '«open»', navigation: '«nav»' };
    expect(spoken(await shell({ labels: own }))).toBe('«skip» | «open» | «nav»');
  });

  it('uses the words registered for the language it is in, and English for the rest', async () => {
    shellModule.registerAppShellLabels('sv', { skipToContent: 'Hoppa till innehållet', openMenu: 'Öppna menyn' });
    document.documentElement.setAttribute('lang', 'sv');
    expect(spoken(await shell())).toBe('Hoppa till innehållet | Öppna menyn | Main');
  });
});
