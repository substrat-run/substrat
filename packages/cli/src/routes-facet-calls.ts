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

export interface RoutesFacetCall {
  /** The platform route the helper writes. */
  readonly path: string;
  /** The exports of `@substrat-run/vertical-host` that write it. */
  readonly helpers: string;
  /** What to do instead. */
  readonly use: string;
}

const NOT_YET = 'There is no way yet for routes that run in their facet. Remove the call, or run the app without substrat.entry.routesFacet.';

export const ROUTES_FACET_CALLS: readonly RoutesFacetCall[] = [
  { path: '/internal/connections/bindings', helpers: 'listBindings or listOwnConnections', use: NOT_YET },
  { path: '/internal/connections/sync', helpers: 'syncConnections', use: NOT_YET },
  { path: '/internal/connections/checkout', helpers: 'requestCheckout', use: NOT_YET },
  { path: '/internal/connections/connect-links/list', helpers: 'listConnectLinks', use: NOT_YET },
  {
    path: '/internal/mail-in/address',
    helpers: 'mailInAddress',
    use: 'Ask for, rotate or give up the address in an operation with requestMailInAddressChange. Reading the address back has no way yet for routes that run in their facet.',
  },
  { path: SOURCE_ITEM_PRESIGN_PATH, helpers: 'presignSourceItem or mountSourceItemOpen', use: NOT_YET },
  { path: SOURCE_ITEM_PROCESS_PATH, helpers: 'processSourceItem', use: NOT_YET },
  { path: SOURCE_UPLOAD_RELAY_PREFIX, helpers: 'uploadSourceItem or mountSourceUpload', use: NOT_YET },
  {
    path: '/internal/connections/bind-entity',
    helpers: 'bindConnectionOnEntity',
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

/** Why a routes facet bundle is refused, or null when it writes none of them. */
export function routesFacetCallsRefusal(bundle: string): string | null {
  const found = routesFacetCallsIn(bundle);
  if (found.length === 0) return null;
  const lines = found.map((c) => `  - ${c.helpers}: ${c.use}`).join('\n');
  return (
    "substrat.entry.routesFacet: the app's routes call the platform's relay, and a routes facet has no network and no CONTROL_PLANE_URL, " +
    `so the call would fail at the first request:\n${lines}\n` +
    '  Remedy: take the call out of the routes (or out of the modules they import), then push again.'
  );
}
