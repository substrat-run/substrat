/**
 * What `<sub-app-shell>` decides, with no DOM: which navigation item is the current page, how the
 * items group, and where the navigation sits (a sidebar, the header, or the drawer a narrow
 * screen opens). Imports nothing, so a host that draws its own frame can use it.
 */

/** One place the navigation leads to. */
export interface NavItem {
  /** Names the item in `current` and in the `sub-navigate` event. */
  id: string;
  label: string;
  /** Where it goes: `#/items` for a hash router, `/items` for a path. */
  href: string;
  /** Items with the same group are listed together under its heading. */
  group?: string;
}

/**
 * A link's destination, or `undefined` when it is not one the shell will draw: a hash, a path or an
 * http(s) address. `javascript:`, `data:` and the like would run on a click, so those items render
 * without a `href`.
 */
export function safeHref(href: string): string | undefined {
  try {
    const { protocol } = new URL(href, 'https://base.invalid/');
    return protocol === 'http:' || protocol === 'https:' ? href : undefined;
  } catch {
    return undefined;
  }
}

/** `side`: a sidebar on a wide screen. `top`: the items in the header. Both collapse into a drawer on a narrow one. */
export type ShellLayout = 'side' | 'top';

/** Which of Web Awesome's two views the page is in. */
export type ShellView = 'desktop' | 'mobile';

/** Where the navigation is drawn. */
export type NavPlacement = 'sidebar' | 'header' | 'drawer';

export const SHELL_LAYOUTS: readonly ShellLayout[] = ['side', 'top'];

/** An attribute's value as a layout: anything but `top` is the sidebar. */
export const layoutOf = (value: string | null | undefined): ShellLayout => (value === 'top' ? 'top' : 'side');

/** A narrow screen has one place for the navigation, the drawer; a wide one has the layout's own. */
export function placementOf(layout: ShellLayout, view: ShellView): NavPlacement {
  if (view === 'mobile') return 'drawer';
  return layout === 'top' ? 'header' : 'sidebar';
}

/** The part of a location that names a page: `#/items?id=1` and `/items?id=1` are `items`. */
export function pathOf(location: { pathname: string; hash: string }): string {
  // A hash that starts `#/` is a hash router's route, `#/` alone its home; any other hash is an anchor.
  const raw = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname;
  return raw.split(/[?#]/)[0]!.replace(/^\/+|\/+$/g, '');
}

/** Where the page is. `origin` lets an item's absolute address on the same site match it. */
export interface ShellLocation {
  pathname: string;
  hash: string;
  origin?: string;
}

const trimPath = (raw: string): string => raw.split(/[?#]/)[0]!.replace(/^\/+|\/+$/g, '');

/**
 * An item's own path, read the same way: `#/items`, `/items/` and `items` are all `items`. An
 * absolute address counts only on the page's own origin (then it is read as its route); on another
 * origin, or with no origin known, it names no page here, so `undefined`.
 */
function hrefPath(href: string, origin: string | undefined): string | undefined {
  if (/^([a-z][a-z0-9+.-]*:)?\/\//i.test(href)) {
    try {
      const url = new URL(href, origin ?? 'https://base.invalid/');
      if (origin === undefined || url.origin !== origin) return undefined;
      return trimPath(url.hash.startsWith('#/') ? url.hash.slice(1) : url.pathname);
    } catch {
      return undefined;
    }
  }
  return trimPath(href.replace(/^#/, ''));
}

/**
 * The item that is the current page: the one named by `current` (an empty id included), else the
 * one whose path is the location's, else the longest whose path the location sits under
 * (`items/42` is in `items`). Items with an empty path match the empty location only. `undefined`
 * when none fits.
 */
export function currentItem(items: readonly NavItem[], location: ShellLocation, current?: string | null): NavItem | undefined {
  if (current != null) return items.find((item) => item.id === current);
  const here = pathOf(location);
  const paths = items.map((item) => [item, hrefPath(item.href, location.origin)] as const);
  const exact = paths.find(([, path]) => path === here);
  if (exact) return exact[0];
  let best: { item: NavItem; length: number } | undefined;
  for (const [item, path] of paths) {
    if (path !== undefined && path !== '' && here.startsWith(`${path}/`) && (!best || path.length > best.length)) best = { item, length: path.length };
  }
  return best?.item;
}

/** The items under their group headings, in the order the groups and items first appear. */
export function groupItems(items: readonly NavItem[]): Array<{ group: string | undefined; items: NavItem[] }> {
  const out: Array<{ group: string | undefined; items: NavItem[] }> = [];
  for (const item of items) {
    const into = out.find((entry) => entry.group === item.group);
    if (into) into.items.push(item);
    else out.push({ group: item.group, items: [item] });
  }
  return out;
}

/** Every word the shell shows or announces. */
export interface AppShellLabels {
  /** The navigation landmark's name. */
  navigation: string;
  /** The button that opens the navigation on a narrow screen. */
  openMenu: string;
  /** The button that closes it again. */
  closeMenu: string;
  /** The link that jumps past the header to the page. */
  skipToContent: string;
}

/** The shell's English words: the last fallback, and a start for a translation. */
export const APP_SHELL_LABELS: Readonly<AppShellLabels> = {
  navigation: 'Main',
  openMenu: 'Open menu',
  closeMenu: 'Close menu',
  skipToContent: 'Skip to content',
};
