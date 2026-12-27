import { describe, expect, it } from 'vitest';
import { currentItem, groupItems, layoutOf, pathOf, placementOf, safeHref, type NavItem } from '../src/app-shell-model.js';

const items: NavItem[] = [
  { id: 'home', label: 'Home', href: '#/' },
  { id: 'items', label: 'Items', href: '#/items', group: 'Work' },
  { id: 'item-new', label: 'New', href: '#/items/new', group: 'Work' },
  { id: 'people', label: 'People', href: '/people', group: 'Admin' },
];
const at = (hash: string, pathname = '/') => ({ pathname, hash });

describe('the shell’s navigation', () => {
  it('puts the navigation where the layout and the view say, and the drawer on a narrow screen whatever the layout', () => {
    expect([placementOf('side', 'desktop'), placementOf('top', 'desktop'), placementOf('side', 'mobile'), placementOf('top', 'mobile')]).toEqual(['sidebar', 'header', 'drawer', 'drawer']);
    expect([layoutOf('top'), layoutOf('side'), layoutOf('bottom'), layoutOf(null)]).toEqual(['top', 'side', 'side', 'side']);
  });

  it('reads the page from the hash first, else the path, without its query', () => {
    expect([pathOf(at('#/items?id=1')), pathOf(at('', '/people/')), pathOf(at('#/', '/people')), pathOf(at(''))]).toEqual(['items', 'people', '', '']);
  });

  it('finds the current item: named, exact, or the longest one the page sits under; none when none fits', () => {
    expect(currentItem(items, at('#/items'))?.id).toBe('items');
    expect(currentItem(items, at('#/items/new'))?.id).toBe('item-new');
    expect(currentItem(items, at('#/items/42?x=1'))?.id).toBe('items');
    expect(currentItem(items, at('', '/people'))?.id).toBe('people');
    expect(currentItem(items, at('#/'))?.id).toBe('home');
    expect(currentItem(items, at('#/nowhere'))).toBeUndefined();
    expect(currentItem(items, at('#/items'), 'people')?.id).toBe('people');
    expect(currentItem(items, at('#/items'), 'gone')).toBeUndefined();
  });

  it('lists items under their groups in the order they first appear', () => {
    expect(groupItems(items).map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([
      [undefined, ['home']],
      ['Work', ['items', 'item-new']],
      ['Admin', ['people']],
    ]);
  });

  it('draws a hash, a path, an http(s), mail or phone address as a link, and nothing else', () => {
    expect(['#/items', '/people', 'items', 'https://example.com/x', '//example.com', 'mailto:a@b.c', 'tel:+4612345'].map(safeHref)).toEqual(['#/items', '/people', 'items', 'https://example.com/x', '//example.com', 'mailto:a@b.c', 'tel:+4612345']);
    expect(['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x'].map(safeHref)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('matches an absolute address on the page’s own origin by its route, and never one on another origin', () => {
    const origin = 'https://app.example';
    const list: NavItem[] = [
      { id: 'app', label: 'App', href: '/app' },
      { id: 'orders', label: 'Orders', href: 'https://app.example/app/orders' },
      { id: 'away', label: 'Away', href: 'https://other.example/app/reports' },
    ];
    expect(currentItem(list, { pathname: '/app/orders', hash: '', origin })?.id).toBe('orders');
    expect(currentItem(list, { pathname: '/app/reports', hash: '', origin })?.id).toBe('app');
    expect(currentItem(list, { pathname: '/app/orders', hash: '' })?.id).toBe('app');
  });

  it('honours an explicitly empty current id', () => {
    const list: NavItem[] = [{ id: '', label: 'Home', href: '#/' }, { id: 'items', label: 'Items', href: '#/items' }];
    expect(currentItem(list, at('#/items'), '')?.id).toBe('');
    expect(currentItem(list, at('#/items'), undefined)?.id).toBe('items');
  });
});
