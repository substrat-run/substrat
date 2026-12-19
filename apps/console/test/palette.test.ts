import { describe, expect, it } from 'vitest';
import type { HostnameBinding, Scope, Tenant, Vertical } from '@substrat-run/contracts';
import { NAV_SECTIONS, SUBTABS, VIEWS } from '../src/lib/nav';
import { COMMON_PAGES, PAGE_CAP, PER_GROUP, holdsFocus, isPaletteShortcut, modalIsOpen, moveSelection, paletteIndex, searchPalette, shortcutLabel } from '../src/lib/palette';
import type { PaletteData } from '../src/lib/palette';

const tenant = (n: number, slug: string, name: string): Tenant => ({ id: `01TENANT${String(n).padStart(18, '0')}`, slug, name, status: 'active' }) as unknown as Tenant;
const acme = tenant(1, 'acme', 'Acme Industries');
const meridian = tenant(2, 'meridian', 'Meridian Care');
const scope = (n: number, t: Tenant, slug: string, name: string, vertical: string | null): Scope =>
  ({ id: `01SCOPE${String(n).padStart(19, '0')}`, tenantId: t.id, slug, name, vertical, status: 'active' }) as unknown as Scope;
const crm = scope(1, acme, 'crm', 'Customer desk', 'todo');
const hostname = (h: string, s: Scope): HostnameBinding => ({ hostname: h, tenantId: s.tenantId, scopeId: s.id }) as unknown as HostnameBinding;
const app = (slug: string, name: string): Vertical => ({ slug, name, source: 'builtin' }) as unknown as Vertical;

const base: PaletteData = {
  tenants: [acme, meridian],
  scopes: [crm, scope(2, meridian, 'ward', 'Ward board', 'ticket0')],
  hostnames: [hostname('desk.acme.example', crm)],
  apps: [app('todo', 'Todo'), app('ticket0', 'Support desk')],
  recents: [],
  directoryRead: true,
  search: '',
};
const find = (q: string, data: PaletteData = base) => searchPalette(q, paletteIndex(data));
const labels = (q: string, data?: PaletteData) => find(q, data).items.map((i) => i.label);

describe('what the palette finds', () => {
  it('lists every menu entry and every tab as a page, from the menu data itself', () => {
    const pages = find('', { ...base, tenants: [], scopes: [] }).items;
    expect(pages.map((p) => p.target.view)).toEqual(COMMON_PAGES);
    expect(find(' ').items).toHaveLength(pages.length); // whitespace is an empty query
    for (const nav of NAV_SECTIONS.flatMap((s) => s.items)) {
      expect(find(nav.label).items.some((i) => i.group === 'Pages' && i.target.view === nav.value && !i.target.tab)).toBe(true);
    }
    expect(labels('settings recovery')).toEqual(['Settings › Recovery']);
    expect(find('settings recovery').items[0]!.target).toEqual({ view: 'settings', tab: 'recovery' });
    expect(Object.keys(SUBTABS).sort()).toEqual(['permissions', 'settings', 'verticals']);
  });

  it('finds a tenant, an app, a scope and a hostname by name, slug or id', () => {
    expect(labels('acme').slice(0, 3)).toEqual(['Acme Industries', 'acme/crm', 'desk.acme.example']);
    expect(find('meridian').items.find((i) => i.group === 'Tenants')!.target).toEqual({ view: 'tenants', detail: meridian.id });
    expect(find('ticket0').items.find((i) => i.group === 'Apps')!.target).toEqual({ view: 'verticals', detail: 'ticket0' });
    expect(find('customer desk').items[0]!.target).toEqual({ view: 'scopes', detail: crm.id });
    // A hostname opens the scope it is bound to: it has no page of its own.
    expect(find('desk.acme.example').items.find((i) => i.group === 'Domains')!.target).toEqual({ view: 'scopes', detail: crm.id });
  });

  it('answers a pasted id with that place first, however the id is cased', () => {
    const r = find(` ${crm.id.toLowerCase()} `);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ group: 'Scopes', label: 'acme/crm' });
    expect(find(acme.id).items[0]).toMatchObject({ group: 'Tenants', label: 'Acme Industries' });
  });

  it('ranks a scope whose slug is the query above scopes that only start with it', () => {
    const rivals = Array.from({ length: PER_GROUP }, (_, n) => scope(10 + n, acme, `x${n}`, `crm rival ${n}`, null));
    const r = find('crm', { ...base, scopes: [...rivals, crm] });
    expect(r.items.filter((i) => i.group === 'Scopes')[0]!.target.detail).toBe(crm.id);
  });

  it('needs every word, in any field of one place', () => {
    expect(labels('acme todo')).toEqual(['acme/crm']);
    expect(labels('acme ward')).toEqual([]);
  });

  it('ranks an exact slug above a prefix above a substring, and the group with the best hit leads', () => {
    const data = { ...base, tenants: [tenant(3, 'acmeco', 'Other'), acme, tenant(4, 'xacme', 'Third')] };
    expect(find('acme', data).items.filter((i) => i.group === 'Tenants').map((i) => i.detail)).toEqual(['acme', 'acmeco', 'xacme']);
    // `desk` starts a hostname and is only inside a scope's and an app's name: Domains lead, then the fixed order.
    expect(find('desk').items.map((i) => i.group)).toEqual(['Domains', 'Scopes', 'Apps']);
  });

  it('caps each kind, says how many were left out, and never fetches to find them', () => {
    const many = Array.from({ length: 30 }, (_, n) => tenant(100 + n, `t${n}`, `Team ${n}`));
    const r = find('team', { ...base, tenants: many });
    expect(r.items.filter((i) => i.group === 'Tenants')).toHaveLength(PER_GROUP);
    expect(r.more).toEqual([{ group: 'Tenants', count: 30 - PER_GROUP }]);
    const wide = find('a');
    expect(wide.items.filter((i) => i.group === 'Pages').length).toBeLessThanOrEqual(PAGE_CAP);
  });
});

describe('the empty field', () => {
  it('offers recent places first, then the common pages, and drops a place the directory no longer has', () => {
    const data: PaletteData = {
      ...base,
      recents: [
        { kind: 'tenant', id: acme.id, name: 'Acme Industries' },
        { kind: 'tenant', id: 'gone', name: 'Deleted' },
        { kind: 'app', id: 'todo', name: 'Todo' },
      ],
    };
    const items = find('', data).items;
    expect(items.filter((i) => i.group === 'Recent').map((i) => i.label)).toEqual(['Acme Industries', 'Todo']);
    expect(items.filter((i) => i.group === 'Pages').map((i) => i.target.view)).toEqual(COMMON_PAGES);
  });

  it('keeps recents while the directory is still unread, rather than emptying the list', () => {
    const items = find('', { ...base, tenants: [], scopes: [], directoryRead: false, recents: [{ kind: 'scope', id: crm.id, name: 'acme/crm' }] }).items;
    expect(items[0]).toMatchObject({ group: 'Recent', label: 'acme/crm' });
  });

  it('drops a recent place from a directory that was read and is empty', () => {
    const items = find('', { ...base, tenants: [], scopes: [], recents: [{ kind: 'scope', id: crm.id, name: 'acme/crm' }] }).items;
    expect(items.some((i) => i.group === 'Recent')).toBe(false);
  });
});

describe('addresses', () => {
  it('give a place with a URL a link that keeps the search, and a place without one none', () => {
    const data = { ...base, search: '?actor=01DEV' };
    expect(find('acme', data).items.find((i) => i.group === 'Tenants')!.href).toBe(`/tenants/${acme.id}?actor=01DEV`);
    // A tab is view state; Issues and Sweeps are not in what `parseNav` resolves, so a link would open Tenants.
    expect(find('settings recovery').items[0]!.href).toBeNull();
    expect(find('issues').items[0]!.href).toBeNull();
    expect(find('sweeps').items[0]!.href).toBeNull();
    expect(find('failures').items[0]!.href).toBe('/failures');
    expect(VIEWS).not.toContain('issues');
  });
});

describe('the keys', () => {
  it('takes both Cmd+K and Ctrl+K, and nothing that merely contains a K', () => {
    const e = (over: object) => ({ key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...over });
    expect(isPaletteShortcut(e({ metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(e({ ctrlKey: true, key: 'K' }))).toBe(true);
    expect(isPaletteShortcut(e({}))).toBe(false);
    expect(isPaletteShortcut(e({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isPaletteShortcut(e({ ctrlKey: true, key: 'l' }))).toBe(false);
    expect(isPaletteShortcut(e({ ctrlKey: true, isComposing: true }))).toBe(false);
  });

  it('leaves the shortcut alone while a modal dialog is open', () => {
    expect(modalIsOpen({ querySelector: (sel) => (sel.includes('wa-dialog[open]') ? {} : null) })).toBe(true);
    expect(modalIsOpen({ querySelector: () => null })).toBe(false);
  });

  it('keeps focus in the field unless the press is on a field or a button', () => {
    const inside = (selector: string) => ({ closest: (s: string) => (s.split(', ').includes(selector) ? {} : null) });
    expect(holdsFocus(inside('div'))).toBe(true);
    expect(holdsFocus(inside('button'))).toBe(false);
    expect(holdsFocus(inside('input'))).toBe(false);
    expect(holdsFocus(null)).toBe(true);
  });

  it('shows the key the platform has', () => {
    expect(shortcutLabel('MacIntel')).toBe('⌘K');
    expect(shortcutLabel('iPhone')).toBe('⌘K');
    expect(shortcutLabel('Win32')).toBe('Ctrl K');
    expect(shortcutLabel('Linux x86_64')).toBe('Ctrl K');
  });

  it('moves through the rows and stops at the ends', () => {
    expect(moveSelection(0, 3, 'ArrowDown')).toBe(1);
    expect(moveSelection(2, 3, 'ArrowDown')).toBe(2);
    expect(moveSelection(0, 3, 'ArrowUp')).toBe(0);
    expect(moveSelection(1, 3, 'End')).toBe(2);
    expect(moveSelection(2, 3, 'Home')).toBe(0);
    expect(moveSelection(0, 0, 'ArrowDown')).toBeNull();
    expect(moveSelection(0, 3, 'a')).toBeNull();
  });
});
