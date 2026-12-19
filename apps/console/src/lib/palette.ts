import type { HostnameBinding, Scope, Tenant, TenantId, Vertical } from '@substrat-run/contracts';
import type { ViewKey } from '../ConsoleShell';
import type { SubIconName } from '../components';
import { scopeHandle } from './fleet';
import { hasAddress, NAV_SECTIONS, navPath, SUBTABS } from './nav';
import type { Recent } from './recent';

/**
 * What the search palette offers for a query, as pure functions over what the console has already
 * read. The palette draws it and runs it; nothing here reads the network or navigates, so the
 * ranking, the caps and the addresses are tested without a browser.
 *
 * Five kinds of place: the console's pages (every menu entry and every tab inside a view), tenants,
 * apps (verticals), scopes (installations) and hostnames. A query matches on name, slug and id;
 * every word has to be found, in any of a place's fields.
 */

export type PaletteGroup = 'Recent' | 'Pages' | 'Tenants' | 'Apps' | 'Scopes' | 'Domains';

/** Where an item leads: a view, the one record opened in it, or one of its tabs. */
export interface PaletteTarget {
  view: ViewKey;
  detail?: string;
  tab?: string;
}

export interface PaletteItem {
  key: string;
  group: PaletteGroup;
  label: string;
  /** The quieter second part of the row: a slug, an owner, a status. */
  detail: string | null;
  icon: SubIconName;
  /** Rendered monospace: a slug or a hostname reads as an identifier. */
  mono: boolean;
  target: PaletteTarget;
  /** Where a link to it points, so Cmd/Ctrl-click can open it in a new tab. Null when the place has no address. */
  href: string | null;
}

/** What the palette searches. Every list is whatever the console has read; none is fetched here. */
export interface PaletteData {
  tenants: Tenant[];
  scopes: Scope[];
  hostnames: HostnameBinding[];
  apps: Vertical[];
  recents: Recent[];
  /** The directory has been read (even to an empty answer): only then can a recent place be found gone. */
  directoryRead: boolean;
  /** `window.location.search`, kept on a built link so a dev `?actor=` survives a new tab. */
  search: string;
}

export interface PaletteResult {
  items: PaletteItem[];
  /** Matches left out by the per-group cap, so the palette can say there are more. */
  more: { group: PaletteGroup; count: number }[];
}

/** How many of one kind a query shows. A fleet of thousands cannot be a list; the query narrows it. */
export const PER_GROUP = 5;
/** The pages, which are few and all worth seeing: capped higher than an entity kind. */
export const PAGE_CAP = 8;
/** Recent places shown for an empty field. */
export const RECENT_SHOWN = 5;

/** What an empty field offers beside the recent places: where operators most often go. */
export const COMMON_PAGES: ViewKey[] = ['tenants', 'scopes', 'verticals', 'failures', 'services', 'settings'];

const GROUP_ORDER: PaletteGroup[] = ['Recent', 'Pages', 'Tenants', 'Scopes', 'Apps', 'Domains'];

// -- the key ----------------------------------------------------------------

/** Both bindings work on every platform; which one is *shown* is the platform's own. */
export function isPaletteShortcut(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === 'k';
}

/** `⌘K` on Apple platforms, `Ctrl K` elsewhere. Without a `navigator` (a render outside a browser) it is Ctrl. */
export function shortcutLabel(platform?: string): string {
  const p = platform ?? (typeof navigator === 'undefined' ? '' : ((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? ''));
  return /mac|iphone|ipad|ipod/i.test(p) ? '⌘K' : 'Ctrl K';
}

/** A modal dialog is open: a palette opened over it would be inert, so the shortcut leaves it be. */
export function modalIsOpen(doc: { querySelector: (selector: string) => unknown }): boolean {
  return doc.querySelector('wa-dialog[open], dialog[open]') !== null;
}

/**
 * Whether a mouse press inside the palette should be kept from moving focus. Anything that is not
 * itself a field, a button or the assistant's answer (text to select, links to open) would otherwise take focus to the page body, and the keys (Escape,
 * the arrows, typing) are bound to what holds focus, so they would stop working.
 */
export function holdsFocus(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest !== 'function' || el.closest('input, button, sub-assistant') === null;
}

/** Arrow, Home and End movement through `count` rows, stopping at the ends. `null` for a key that does not move. */
export function moveSelection(selected: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return Math.min(selected + 1, count - 1);
    case 'ArrowUp':
      return Math.max(selected - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

// -- matching ---------------------------------------------------------------

/** 0 an exact id, slug or name; 1 a field that starts with the query; 2 a word-for-word substring. */
type Rank = 0 | 1 | 2;

export interface Candidate {
  item: PaletteItem;
  /** Every field a query can hit, lowercased. */
  fields: string[];
}

function rankOf(needle: string, words: string[], fields: string[]): Rank | null {
  const hay = fields.join('\n');
  if (!words.every((w) => hay.includes(w))) return null;
  if (fields.includes(needle)) return 0;
  if (fields.some((f) => f.startsWith(needle))) return 1;
  return 2;
}

function hrefFor(target: PaletteTarget, search: string): string | null {
  // A tab is view state with no URL, and a view `parseNav` does not resolve would open as Tenants.
  if (target.tab || !hasAddress(target.view)) return null;
  return navPath(target.view, target.detail, search).url;
}

function candidate(
  data: Pick<PaletteData, 'search'>,
  item: Omit<PaletteItem, 'href' | 'mono'> & { mono?: boolean },
  fields: (string | null | undefined)[],
): Candidate {
  return {
    item: { mono: false, ...item, href: hrefFor(item.target, data.search) },
    fields: fields.filter((f): f is string => !!f).map((f) => f.toLowerCase()),
  };
}

function pages(data: PaletteData): Candidate[] {
  const out: Candidate[] = [];
  for (const section of NAV_SECTIONS) {
    for (const nav of section.items) {
      out.push(
        candidate(data, { key: `page:${nav.value}`, group: 'Pages', label: nav.label, detail: section.title, icon: nav.icon, target: { view: nav.value } }, [
          nav.label,
          nav.value,
          `${section.title} ${nav.label}`,
        ]),
      );
      for (const tab of SUBTABS[nav.value] ?? []) {
        out.push(
          candidate(
            data,
            { key: `page:${nav.value}:${tab.value}`, group: 'Pages', label: `${nav.label} › ${tab.label}`, detail: section.title, icon: nav.icon, target: { view: nav.value, tab: tab.value } },
            [`${nav.label} ${tab.label}`, `${nav.value} ${tab.value}`],
          ),
        );
      }
    }
  }
  return out;
}

function entities(data: PaletteData): Candidate[] {
  const tenantMap = new Map<TenantId, Tenant>(data.tenants.map((t) => [t.id, t]));
  const out: Candidate[] = [];
  for (const t of data.tenants) {
    out.push(
      candidate(data, { key: `tenant:${t.id}`, group: 'Tenants', label: t.name, detail: t.slug, icon: 'users', target: { view: 'tenants', detail: t.id } }, [t.name, t.slug, t.id]),
    );
  }
  for (const s of data.scopes) {
    const handle = scopeHandle(s, tenantMap);
    out.push(
      candidate(
        data,
        { key: `scope:${s.id}`, group: 'Scopes', label: handle, detail: `${s.name}${s.vertical ? ` · ${s.vertical}` : ''}`, icon: 'layers', mono: true, target: { view: 'scopes', detail: s.id } },
        [handle, s.slug, s.name, s.id, s.vertical, tenantMap.get(s.tenantId)?.name],
      ),
    );
  }
  for (const v of data.apps) {
    out.push(
      candidate(data, { key: `app:${v.slug}`, group: 'Apps', label: v.name, detail: v.slug, icon: 'box', target: { view: 'verticals', detail: v.slug } }, [v.name, v.slug]),
    );
  }
  const scopeById = new Map(data.scopes.map((s) => [s.id, s]));
  for (const h of data.hostnames) {
    // A hostname has no page of its own; the scope it is bound to is where it can be read and changed.
    const scope = scopeById.get(h.scopeId);
    out.push(
      candidate(
        data,
        { key: `host:${h.hostname}`, group: 'Domains', label: h.hostname, detail: scope ? scopeHandle(scope, tenantMap) : h.scopeId, icon: 'globe', mono: true, target: { view: 'scopes', detail: h.scopeId } },
        [h.hostname, scope ? scopeHandle(scope, tenantMap) : null],
      ),
    );
  }
  return out;
}

/** The recent places as rows, leaving out a tenant or scope the directory no longer has. */
function recentItems(data: PaletteData): PaletteItem[] {
  const live = new Set([...data.tenants.map((t) => t.id as string), ...data.scopes.map((s) => s.id as string)]);
  return data.recents
    .filter((r) => r.kind === 'app' || !data.directoryRead || live.has(r.id))
    .slice(0, RECENT_SHOWN)
    .map((r): PaletteItem => {
      const target: PaletteTarget = { view: r.kind === 'tenant' ? 'tenants' : r.kind === 'scope' ? 'scopes' : 'verticals', detail: r.id };
      return {
        key: `recent:${r.kind}:${r.id}`,
        group: 'Recent',
        label: r.name,
        detail: r.kind === 'tenant' ? 'Tenant' : r.kind === 'scope' ? 'Scope' : 'App',
        icon: r.kind === 'tenant' ? 'users' : r.kind === 'scope' ? 'layers' : 'box',
        mono: r.kind !== 'tenant',
        target,
        href: hrefFor(target, data.search),
      };
    });
}

/**
 * Everything a query can hit, built once per change of the data rather than once per keystroke:
 * lowercasing a few thousand scope fields is cheap, doing it on every key is not free.
 */
export interface PaletteIndex {
  candidates: Candidate[];
  recents: PaletteItem[];
}

export function paletteIndex(data: PaletteData): PaletteIndex {
  return { candidates: [...pages(data), ...entities(data)], recents: recentItems(data) };
}

/** What the palette lists for `query`. An empty query is the recent places and the common pages. */
export function searchPalette(query: string, index: PaletteIndex): PaletteResult {
  const needle = query.trim().toLowerCase();
  if (needle === '') {
    const common = index.candidates.filter((c) => c.item.group === 'Pages' && !c.item.target.tab && COMMON_PAGES.includes(c.item.target.view));
    const order = (c: Candidate) => COMMON_PAGES.indexOf(c.item.target.view);
    return { items: [...index.recents, ...common.sort((a, b) => order(a) - order(b)).map((c) => c.item)], more: [] };
  }

  const words = needle.split(/\s+/);
  const hits: { c: Candidate; rank: Rank }[] = [];
  for (const c of index.candidates) {
    const rank = rankOf(needle, words, c.fields);
    if (rank !== null) hits.push({ c, rank });
  }

  // Groups are ordered by their best hit, so a pasted id's group leads; ties keep the fixed order.
  const byGroup = new Map<PaletteGroup, { c: Candidate; rank: Rank }[]>();
  for (const h of hits) {
    const list = byGroup.get(h.c.item.group);
    if (list) list.push(h);
    else byGroup.set(h.c.item.group, [h]);
  }
  const groups = [...byGroup.entries()]
    .map(([group, list]) => ({ group, list: [...list].sort((a, b) => a.rank - b.rank), best: Math.min(...list.map((h) => h.rank)) }))
    .sort((a, b) => a.best - b.best || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));

  const items: PaletteItem[] = [];
  const more: PaletteResult['more'] = [];
  for (const { group, list } of groups) {
    const cap = group === 'Pages' ? PAGE_CAP : PER_GROUP;
    items.push(...list.slice(0, cap).map((h) => h.c.item));
    if (list.length > cap) more.push({ group, count: list.length - cap });
  }
  return { items, more };
}
