// @vitest-environment jsdom
/**
 * The user menu's dividers: the one above sign-out stands only when something sits between it
 * and the header's, or the two draw as one double line.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Session } from '../src/session.js';
import type { SubUserMenu } from '../src/user-menu.js';

beforeAll(async () => {
  await import('../src/user-menu.js');
});

afterEach(() => {
  document.body.replaceChildren();
});

const ADA: Session = { principal: 'p1', display: 'Ada', email: 'ada@example.com' };

describe('<sub-user-menu> dividers', () => {
  it('draws one divider with nothing between header and sign-out, and two once the host slots an item', async () => {
    const menu = document.createElement('sub-user-menu') as SubUserMenu;
    Object.assign(menu, { sessionUrl: '', session: ADA, hideSwitchUser: true });
    document.body.append(menu);
    await menu.updateComplete;
    const dividers = () => menu.shadowRoot!.querySelectorAll('wa-divider').length;
    expect(dividers()).toBe(1);

    const item = document.createElement('wa-dropdown-item');
    item.textContent = 'Settings';
    menu.append(item);
    await new Promise((resolve) => setTimeout(resolve));
    await menu.updateComplete;
    expect(dividers()).toBe(2);
  });
});

describe('<sub-user-menu> for someone signed in with no seat (#4640)', () => {
  it('names them, keeps switch-user and sign-out, and draws none of the vertical’s member items', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ status: 'no-access', principal: null, display: 'Ann', email: 'ann@x.se' }) }));
    const menu = document.createElement('sub-user-menu') as SubUserMenu;
    menu.sessionUrl = '/api/me-no-access';
    const item = document.createElement('wa-dropdown-item');
    item.textContent = 'Settings';
    menu.append(item);
    document.body.append(menu);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await menu.updateComplete;
    }
    const root = menu.shadowRoot!;
    expect(root.querySelector('.name')?.textContent).toBe('Ann');
    expect([...root.querySelectorAll('[data-builtin]')].map((e) => (e as HTMLElement).dataset.builtin)).toEqual(['switch-user', 'sign-out']);
    expect(root.querySelector('slot:not([name])')).toBeNull();
    vi.unstubAllGlobals();
  });
});
