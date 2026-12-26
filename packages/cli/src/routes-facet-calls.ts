/**
 * The calls to the platform an app's routes cannot make from their facet (scope-facets.md §9).
 *
 * A routes facet has no network and no `CONTROL_PLANE_URL`: its env holds the door handle and the live
 * handle, and nothing else. The helpers `@substrat-run/vertical-host` offers for the platform's relay
 * (`listBindings`, `mailInAddress`, `mountSourceUpload` and the rest) each make one `fetch` to a route of
 * the platform's, so in a routes facet they fail at the first request. This reads the bundle `substrat push`
 * packs as the facet, and refuses the build naming the helper instead.
 *
 * What is read is the route paths the helpers write, and a path is a string literal every build keeps,
 * which a minifier does not rename. A helper the routes never reach is shaken out of the bundle, so its
 * path is not there. A path written whole is what is seen: one an app assembles at run time is not, and
 * the helper itself then says so when it runs (it throws a clear error where it has no platform address).
 *
 * Each entry leaves the list when its call has a way in a routes facet.
 */
import { SOURCE_ITEM_PRESIGN_PATH, SOURCE_ITEM_PROCESS_PATH, SOURCE_UPLOAD_RELAY_PREFIX } from '@substrat-run/contracts';

import { CannotRun } from './changeset.js';

/** A routes facet refused for a call it cannot make: a build refusal, told apart so a pre-flight can pass others on. */
export class RoutesFacetCallsRefused extends CannotRun {}

export interface RoutesFacetCall {
  /** The platform route the helper writes. */
  readonly path: string;
  /** The exports of `@substrat-run/vertical-host` that write it. */
  readonly helpers: readonly string[];
  /** What to do instead. */
  readonly use: string;
}

/** The routes' own way to a call: the door hands it to the platform, as the routes' door calls do. */
const viaDoor = (call: string) => `In routes that run in their facet, ask it through the routes' door instead: ${call}.`;

const NOT_YET = 'There is no way yet for routes that run in their facet. Remove the call, or run the app without substrat.entry.routesFacet.';

export const ROUTES_FACET_CALLS: readonly RoutesFacetCall[] = [
  { path: '/internal/connections/bindings', helpers: ['listBindings', 'listOwnConnections'], use: viaDoor('door.platform.listBindings(c) or door.platform.listOwnConnections(c)') },
  { path: '/internal/connections/sync', helpers: ['syncConnections'], use: viaDoor('door.platform.syncConnections(c, { provider })') },
  { path: '/internal/connections/checkout', helpers: ['requestCheckout'], use: viaDoor('door.platform.requestCheckout(c, order)') },
  { path: '/internal/connections/connect-links/list', helpers: ['listConnectLinks'], use: viaDoor('door.platform.listConnectLinks(c, { linkIds })') },
  {
    path: '/internal/mail-in/address',
    helpers: ['mailInAddress'],
    use: 'Ask for, rotate or give up the address in an operation with requestMailInAddressChange. Read the address back through the routes\' door with door.platform.mailInAddress(c).',
  },
  { path: SOURCE_ITEM_PRESIGN_PATH, helpers: ['presignSourceItem', 'mountSourceItemOpen'], use: NOT_YET },
  { path: SOURCE_ITEM_PROCESS_PATH, helpers: ['processSourceItem'], use: NOT_YET },
  { path: SOURCE_UPLOAD_RELAY_PREFIX, helpers: ['uploadSourceItem', 'mountSourceUpload'], use: NOT_YET },
  {
    path: '/internal/connections/bind-entity',
    helpers: ['bindConnectionOnEntity'],
    use: 'Write the request in an operation instead: requestConnectionBind({ connectionId, entity }) from @substrat-run/kernel.',
  },
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Each path whole: a path that ends in `/` is a prefix, any other is not followed by more of a path. */
const PATTERNS = ROUTES_FACET_CALLS.map((call) => [call, new RegExp(escape(call.path) + (call.path.endsWith('/') ? '' : '(?![\\w/-])'))] as const);

/** The calls a routes facet bundle's text writes, in the table's order. */
export function routesFacetCallsIn(bundle: string): RoutesFacetCall[] {
  return PATTERNS.filter(([, pattern]) => pattern.test(bundle)).map(([call]) => call);
}

/** A source file of the app that went into the facet, as the build read it. */
export interface RoutesFacetSource {
  readonly file: string;
  readonly text: string;
}

/** Where the app's own code names a helper: `file:line` of its first mention, or null when no file of the app does. */
function whereNamed(helpers: readonly string[], own: readonly RoutesFacetSource[]): string | null {
  for (const { file, text } of own) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (helpers.some((h) => new RegExp(`\\b${h}\\b`).test(lines[i]!))) return `${file}:${i + 1}`;
    }
  }
  return null;
}

/**
 * Why a routes facet bundle is refused, or null when it writes none of them. `own` is the app's own
 * source files that went into the bundle: the helper is named with the file and line that mentions it
 * where one does, and without where it is reached through a package the app imports.
 */
export function routesFacetCallsRefusal(bundle: string, own: readonly RoutesFacetSource[] = []): string | null {
  const found = routesFacetCallsIn(bundle);
  if (found.length === 0) return null;
  const lines = found
    .map((c) => {
      const at = whereNamed(c.helpers, own);
      return `  - ${c.helpers.join(' or ')}${at !== null ? ` (${at})` : ''}: ${c.use}`;
    })
    .join('\n');
  return (
    "substrat.entry.routesFacet: the app's routes call the platform's relay, and a routes facet has no network and no CONTROL_PLANE_URL, " +
    `so the call would fail at the first request:\n${lines}\n` +
    '  Remedy: take the call out of the routes (or out of the modules they import), then push again.'
  );
}
