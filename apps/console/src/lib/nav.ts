import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { ViewKey } from '../ConsoleShell';
import type { SubIconName } from '../components';
import { SCOPE_PARAMS } from './scope-list';

/**
 * Navigation lives in the URL path — `/scopes`, `/verticals`, and one drilled-in
 * identifier (`/scopes/<id>`, `/tenants/<id>`, `/verticals/<slug>`) — so a refresh or
 * a shared link lands where you were, not back on the start page. Clean paths, not
 * `?view=` query params (the control-plane worker serves the SPA with
 * `not_found_handling: single-page-application`, so a deep path resolves on refresh).
 * The `actor` search param is left untouched (App's `useDevActor` owns it). The Scopes page
 * keeps its filters there too (`scope-list.ts`); no other view encodes its own state, yet.
 *
 * Detail identifier per view: id for tenant and scope, slug for vertical, and for
 * failures a reference or `row/<id>` (`failure-row.ts`; the staff failure mail links there).
 *
 * Parsing and building are pure functions of the URL so they can be tested without a
 * DOM; App holds the two-line `window`/`history` wrappers around them.
 */
export const VIEWS: ViewKey[] = [
  'tenants',
  'scopes',
  'domains',
  'regions',
  'verticals',
  'observability',
  'meters',
  'admin-log',
  'permissions',
  'members',
  'failures',
  'builder-turns',
  'connections',
  'settings',
  'services',
];

/**
 * The sidebar, as data. The shell draws it and the search palette (`palette.ts`) lists the same
 * pages, so a view added here is both in the menu and findable; neither keeps its own copy. The
 * `Record` below is exhaustive on purpose: a new `ViewKey` with no menu entry fails to compile.
 */
export interface NavItem {
  value: ViewKey;
  label: string;
  icon: SubIconName;
}
export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Fleet',
    items: [
      { value: 'tenants', label: 'Tenants', icon: 'users' },
      { value: 'scopes', label: 'Scopes', icon: 'layers' },
      { value: 'domains', label: 'Domains', icon: 'globe' },
      { value: 'regions', label: 'Regions', icon: 'layers' },
      { value: 'verticals', label: 'Apps', icon: 'box' },
      { value: 'observability', label: 'Observability', icon: 'pulse' },
      { value: 'meters', label: 'Meters', icon: 'gauge' },
      { value: 'admin-log', label: 'Admin log', icon: 'scroll' },
      { value: 'permissions', label: 'Permissions', icon: 'cog' },
    ],
  },
  {
    // What the platform could NOT do (#559) — a separate stratum from Fleet's
    // state-of-the-world, so a red day is one click, not a filter recipe.
    title: 'Operations',
    items: [
      { value: 'failures', label: 'Failures', icon: 'alert' },
      // Failures grouped by fingerprint into counted defects (#1233).
      { value: 'issues', label: 'Issues', icon: 'layers' },
      // The fleet's sweep record (#1232) — the staff twin of the dashboard's per-app strips.
      { value: 'sweeps', label: 'Sweeps', icon: 'bell' },
      // Every builder-studio turn, every team — the ones that went wrong first.
      { value: 'builder-turns', label: 'Builder turns', icon: 'scroll' },
    ],
  },
  {
    // Is the platform healthy right now (#1690) — the pull half of fleet health.
    title: 'Health',
    items: [
      // Every tenant's connections with their derived health, one page.
      { value: 'connections', label: 'Connections', icon: 'pulse' },
      // The fleet-wide overview (#1690 §2), each tile linking back to its detail.
      { value: 'services', label: 'Services', icon: 'grid' },
    ],
  },
  {
    title: 'Console',
    items: [
      { value: 'members', label: 'Members', icon: 'users' },
      { value: 'settings', label: 'Settings', icon: 'sliders' },
    ],
  },
];

/**
 * The tabs inside the two views that have them. A tab is view state, not a URL, so a page
 * reached through one has no address of its own (the palette cannot open it in a new tab).
 * The views draw their `Tabs` from these lists, and the palette offers each one as a page.
 */
export interface SubTab {
  value: string;
  label: string;
}
export const SUBTABS: Partial<Record<ViewKey, SubTab[]>> = {
  permissions: [
    { value: 'review', label: 'Needs review' },
    // One Roles tab with a source filter, not a structurally separate "operator roles" — a
    // reviewer wants code-declared roles next to the operator-made ones.
    { value: 'roles', label: 'Roles' },
    { value: 'grants', label: 'Capability grants' },
  ],
  settings: [
    { value: 'about', label: 'About' },
    { value: 'recovery', label: 'Recovery' },
  ],
};

/** Whether a view has an address a link can carry: `parseNav` resolves exactly `VIEWS`. */
export const hasAddress = (view: ViewKey): boolean => VIEWS.includes(view);

export interface Nav {
  view: ViewKey;
  tenant?: TenantId;
  scope?: ScopeId;
  vertical?: string;
  failure?: string;
}

export function parseNav(pathname: string, search: string): Nav {
  const segments = pathname.split('/').filter(Boolean);
  const first = segments[0];
  // Back-compat: an old `?view=` link (or a bare `/`) still resolves; navPath
  // then normalizes it to the path form on the next reflect.
  const legacy = new URLSearchParams(search).get('view');
  const candidate = first ?? legacy ?? undefined;
  const view = candidate && (VIEWS as string[]).includes(candidate) ? (candidate as ViewKey) : 'tenants';
  // Everything after the view is the identifier, not just the next segment: a
  // tenant-owned vertical's slug is `<tenantSlug>/<name>` (#417), so it carries a slash
  // of its own. Reading only `segments[1]` resolved `/verticals/acme/crm` to the slug
  // `acme`, which matches no vertical — so the deep link silently fell back to the list.
  // Decoding per segment means an encoded link (`/verticals/acme%2Fcrm`) lands on the
  // same slug as the plain one.
  const detail = segments.slice(1).map(decodeURIComponent).join('/') || undefined;
  const nav: Nav = { view };
  if (detail) {
    if (view === 'tenants') nav.tenant = detail as TenantId;
    else if (view === 'scopes') nav.scope = detail as ScopeId;
    else if (view === 'verticals') nav.vertical = detail;
    else if (view === 'failures') nav.failure = detail;
  }
  return nav;
}

/** The path+search a view/detail pair should occupy, given the current search string. */
export function navPath(view: ViewKey, detail: string | undefined, search: string): { path: string; url: string } {
  // Each segment encoded separately: a slug's own `/` stays a path separator (parseNav
  // rejoins it), while anything else in an id is escaped rather than reshaping the path.
  const path = `/${[view, ...(detail ? detail.split('/') : [])].map(encodeURIComponent).join('/')}`;
  // Preserve the search so the dev `?actor=` override survives — but drop a legacy
  // `?view=` once we've read it into the path, so a back-compat link normalizes fully
  // to `/scopes` rather than lingering as `/scopes?view=scopes`.
  const p = new URLSearchParams(search);
  p.delete('view');
  // The Scopes page's filters belong to it and the scopes opened from it, and to no other view.
  if (view !== 'scopes') for (const key of SCOPE_PARAMS) p.delete(key);
  const q = p.toString();
  return { path, url: `${path}${q ? `?${q}` : ''}` };
}
