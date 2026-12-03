// @vitest-environment jsdom
/**
 * The user menu's dividers: the one above sign-out stands only when something sits between it
 * and the header's, or the two draw as one double line.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
