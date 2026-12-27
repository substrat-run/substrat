// @vitest-environment jsdom
/**
 * `<sub-app-shell>` in a DOM: the landmarks, the current item, where the navigation is on a wide
 * and a narrow screen, and the way in and out of the drawer. `wa-page` reads its width from a
 * ResizeObserver jsdom does not have, so the narrow view is set by the attribute it reflects.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NavItem } from '../src/app-shell-model.js';
import type { SubAppShell } from '../src/app-shell.js';

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  await import('../src/app-shell.js');
});

afterEach(() => {
  document.body.replaceChildren();
  location.hash = '';
});

const ITEMS: NavItem[] = [
  { id: 'items', label: 'Items', href: '#/items' },
  { id: 'people', label: 'People', href: '#/people', group: 'Admin' },
];

async function shell(props: Partial<SubAppShell> = {}): Promise<SubAppShell> {
  const el = document.createElement('sub-app-shell') as SubAppShell;
  Object.assign(el, { items: ITEMS, brand: 'Orders', ...props });
  el.append(Object.assign(document.createElement('p'), { textContent: 'The page' }));
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** Make the page narrow or wide as `wa-page` would, and wait for the shell to follow. */
async function inView(el: SubAppShell, view: 'mobile' | 'desktop'): Promise<void> {
  el.shadowRoot!.querySelector('wa-page')!.setAttribute('view', view);
  await new Promise((resolve) => setTimeout(resolve));
  await el.updateComplete;
}

const navs = (el: SubAppShell) => [...el.shadowRoot!.querySelectorAll('nav')];

describe('<sub-app-shell>', () => {
  it('draws a header, one named navigation and a main, with the current item marked', async () => {
    location.hash = '#/people';
    const el = await shell();
    const root = el.shadowRoot!;
    expect(root.querySelectorAll('header')).toHaveLength(1);
    expect(root.querySelectorAll('main')).toHaveLength(1);
    expect(root.querySelector('main slot')).not.toBeNull();
    expect(navs(el).map((n) => [n.className, n.getAttribute('aria-label')])).toEqual([['side', 'Main']]);
    expect([...root.querySelectorAll('nav a')].map((a) => [a.textContent, a.getAttribute('aria-current')])).toEqual([['Items', null], ['People', 'page']]);
    expect(root.querySelector('p.group')?.textContent).toBe('Admin');
    expect(root.querySelector('ul[aria-labelledby]')).not.toBeNull();
    expect(root.querySelector('.brand')?.textContent).toBe('Orders');
    expect(root.querySelector('sub-user-menu')).not.toBeNull();
  });

  it('follows the page’s view again after it is detached and attached', async () => {
    const el = await shell();
    el.remove();
    document.body.append(el);
    await inView(el, 'mobile');
    expect(navs(el).map((n) => n.className)).toEqual(['drawer']);
  });

  it('draws an item whose href would run script without a link', async () => {
    const el = await shell({ items: [{ id: 'a', label: 'Fine', href: '#/a' }, { id: 'b', label: 'Bad', href: 'javascript:alert(1)' }] });
    const link = (id: string) => el.shadowRoot!.querySelector(`nav a[data-item=${id}]`)!;
    expect(link('a').getAttribute('href')).toBe('#/a');
    expect(link('b').hasAttribute('href')).toBe(false);
  });

  it('follows the page when the location changes, and an explicit current wins', async () => {
    const el = await shell();
    location.hash = '#/items';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('nav a[aria-current]')?.textContent).toBe('Items');
    el.current = 'people';
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('nav a[aria-current]')?.textContent).toBe('People');
  });

  it('puts the navigation in the header for layout top, and in the drawer on a narrow screen whatever the layout', async () => {
    const el = await shell({ layout: 'top' });
    expect(navs(el).map((n) => [n.className, n.closest('header') !== null])).toEqual([['top', true]]);
    await inView(el, 'mobile');
    expect(navs(el).map((n) => [n.className, n.closest('header') !== null, n.closest('[slot=navigation]') !== null])).toEqual([['drawer', false, true]]);
    await inView(el, 'desktop');
    expect(navs(el).map((n) => n.className)).toEqual(['top']);
  });

  it('says in the menu button whether the drawer is open, and announces the choice of an item', async () => {
    const el = await shell();
    await inView(el, 'mobile');
    const button = () => el.shadowRoot!.querySelector('button[slot=navigation-toggle]')!;
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(button().textContent).toContain('Open menu');
    const chosen: string[] = [];
    el.addEventListener('sub-navigate', (e) => chosen.push((e as CustomEvent<{ item: NavItem }>).detail.item.id));
    (el.shadowRoot!.querySelector('nav a[data-item=people]') as HTMLElement).click();
    expect(chosen).toEqual(['people']);
  });

  it('closes the drawer on a choice and puts focus on the page, and a skip link lands on the page without touching the hash', async () => {
    const el = await shell();
    await inView(el, 'mobile');
    // No Web Awesome control is registered here, so `wa-page` is a plain element: give it the two things the shell reads.
    const page = el.shadowRoot!.querySelector('wa-page') as unknown as { navOpen: boolean; hideNavigation(): void };
    const hide = (page.hideNavigation = vi.fn());
    page.navOpen = true;
    (el.shadowRoot!.querySelector('nav a[data-item=items]') as HTMLElement).click();
    expect(hide).toHaveBeenCalledOnce();
    page.navOpen = false;
    el.shadowRoot!.querySelector('wa-page')!.dispatchEvent(new Event('wa-after-hide'));
    expect(el.shadowRoot!.activeElement).toBe(el.shadowRoot!.querySelector('main'));

    location.hash = '#/items';
    (el.shadowRoot!.querySelector('main') as HTMLElement).blur();
    const skip = el.shadowRoot!.querySelector('[slot=skip-to-content]') as HTMLElement;
    const click = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true });
    Object.defineProperty(click, 'composedPath', { value: () => [(() => { const a = document.createElement('a'); a.setAttribute('part', 'skip-to-content'); return a; })(), skip, el.shadowRoot!.querySelector('wa-page')] });
    el.shadowRoot!.querySelector('wa-page')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(location.hash).toBe('#/items');
    expect(el.shadowRoot!.activeElement).toBe(el.shadowRoot!.querySelector('main'));
  });
});
