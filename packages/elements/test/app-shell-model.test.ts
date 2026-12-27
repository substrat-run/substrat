import { describe, expect, it } from 'vitest';
import { currentItem, groupItems, layoutOf, pathOf, placementOf, type NavItem } from '../src/app-shell-model.js';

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
});
