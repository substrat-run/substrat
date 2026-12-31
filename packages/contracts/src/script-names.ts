/**
 * The Cloudflare script names the PLATFORM's own workers deploy under, and the rule that a
 * vertical's scripts never take one (#1923).
 *
 * Workers Logs are account-wide and name a line's writer only by script (`$metadata.service`),
 * and a dispatch-namespace script logs into the same store as a top-level worker. So a vertical
 * whose script were named `substrat-router` would write lines a reader cannot tell from the
 * router's. The field-coverage tally trusts the router's lines as provenance, so the names have
 * to be the platform's alone: a slug that would deploy under one is refused when it is
 * registered and again when it is deployed, from this one list.
 *
 * `test/script-names.test.ts` holds the list to every `apps/*` wrangler config, a second one beside the first included, and the shared
 * issuer's, so a new platform worker cannot ship without its name being reserved here.
 */

/** The router's scripts: the provenance a field-coverage report is joined to. */
export const ROUTER_SCRIPT_NAMES: readonly string[] = ['substrat-router', 'substrat-router-test'];

/** Every platform worker's script name, test environments included. */
export const PLATFORM_SCRIPT_NAMES: ReadonlySet<string> = new Set([
  ...ROUTER_SCRIPT_NAMES,
  'substrat-auth-server',
  'substrat-builder',
  'substrat-builder-test',
  'substrat-control-plane',
  'substrat-control-plane-test',
  'substrat-dashboard',
  'substrat-dashboard-test',
  'substrat-docs',
  'substrat-outside-connector-egress',
  'substrat-outside-connector-egress-test',
  'substrat-social-relay',
  'substrat-social-relay-test',
  'substrat-vertical-egress',
  'substrat-vertical-egress-test',
]);

/** The jurisdictional serving scripts a vertical's stem may grow (K-30): `<stem>-eu`, `<stem>-us`. */
const JURISDICTION_SUFFIXES = ['eu', 'us'] as const;

/**
 * A vertical slug as a script-name stem: lowercased, anything outside `[a-z0-9_-]` (the `/` of
 * `<tenant>/<name>`) flattened to `-`, and no leading or trailing `-`. The stable serving script
 * is exactly this; a per-version script is this plus `-<ulid>`.
 */
export function verticalScriptStem(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * The name space scope-store scripts are uploaded into (RFC scope-stores §10.7, L20). Store
 * scripts share the dispatch namespace with every vertical's scripts, so no vertical script may
 * be named inside it: {@link platformScriptCollision} refuses a slug whose stem is the bare
 * prefix or starts with it, which covers its stable, jurisdictional and per-version scripts.
 */
export const SCOPE_STORE_SCRIPT_PREFIX = 'substrat-store-';

/**
 * The name space first-party connector scripts are deployed into (docs/rfc/connector-scripts.md):
 * `substrat-connector-<provider>`, in the same dispatch namespace as every vertical's scripts. Held
 * like {@link SCOPE_STORE_SCRIPT_PREFIX}: {@link platformScriptCollision} refuses a slug whose stem
 * falls inside it, so the router can never be pointed at a vertical through a connector's name.
 */
export const CONNECTOR_SCRIPT_PREFIX = 'substrat-connector-';

/** The script a first-party connector is deployed as. A provider slug is already script-safe. */
export function connectorScriptName(provider: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(provider)) throw new Error(`not a first-party provider: '${provider}'`);
  return `${CONNECTOR_SCRIPT_PREFIX}${provider}`;
}

/** A store driver id (L20). No `-` and no `_`, which is what keeps {@link scopeStoreScriptName} injective. */
export const STORE_DRIVER_ID = /^[a-z0-9]+$/;

/** The registry id grammar `verticalSlug` parses (ids.ts), repeated so this file imports nothing. */
const VERTICAL_SLUG = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * The script a scope-store driver is uploaded as, for one vertical (#2210).
 *
 * Stable across releases and across the vertical's own pushes: a new release of the driver
 * replaces this script in place, and the objects stay where `scopeStoreObjectName` addresses
 * them, since that carries no version either.
 *
 * Injective over (driver, vertical) (L20): `substrat-store-<driver>-<vertical>`, with the `/` of a
 * `<tenant>/<name>` slug written as `_`. A slug never contains `_` and a driver never contains `-`,
 * so the driver ends at the first `-` after the prefix and the rest maps back to exactly one slug.
 * A vertical's own stem flattens `/` to `-`, which is not injective; this name does not reuse it.
 * Anything outside those two grammars is refused rather than flattened.
 */
export function scopeStoreScriptName(vertical: string, driver: string): string {
  if (!STORE_DRIVER_ID.test(driver)) {
    throw new Error(`not a scope-store driver id: '${driver}' (expected [a-z0-9]+)`);
  }
  if (!VERTICAL_SLUG.test(vertical)) {
    throw new Error(`not an app slug: '${vertical}'`);
  }
  return `${SCOPE_STORE_SCRIPT_PREFIX}${driver}-${vertical.replace('/', '_')}`;
}

/**
 * The vertical segment of the platform's canary script and objects (D-63, #2300). It starts with
 * `-`, which no vertical slug does, so no vertical's store script or store object is named with it.
 */
export const SCOPE_STORE_CANARY = '-canary';

/**
 * The script a driver's release is canaried in before any vertical runs it (D-63, #2300): the
 * platform's own, `substrat-store-<driver>--canary`. {@link scopeStoreScriptName} cannot produce it,
 * because the part after the driver would be a slug starting with `-`.
 */
export function scopeStoreCanaryScriptName(driver: string): string {
  if (!STORE_DRIVER_ID.test(driver)) {
    throw new Error(`not a scope-store driver id: '${driver}' (expected [a-z0-9]+)`);
  }
  return `${SCOPE_STORE_SCRIPT_PREFIX}${driver}-${SCOPE_STORE_CANARY}`;
}

/**
 * D-70, part 3: the script a driver's release is canaried in under the supervised store entry, beside
 * {@link scopeStoreCanaryScriptName}, while the control plane's loaded-isolate switch is on:
 * `substrat-store-<driver>--canary-loaded`. Like the canary's, its part after the driver starts with
 * `-`, which no app's encoded slug does, so no app's store script is named with it.
 */
export function scopeStoreLoadedCanaryScriptName(driver: string): string {
  return `${scopeStoreCanaryScriptName(driver)}-loaded`;
}

/**
 * The platform script name a vertical with this slug would deploy under, or `null`. Checks the
 * stable script and its jurisdictional variants. A per-version script ends in a 26-character
 * ULID, which no platform name does. A stem inside the scope-store or the connector-script name
 * space is returned as itself: every script the slug could deploy under would fall in it.
 */
export function platformScriptCollision(slug: string): string | null {
  const stem = verticalScriptStem(slug);
  if (`${stem}-`.startsWith(SCOPE_STORE_SCRIPT_PREFIX) || `${stem}-`.startsWith(CONNECTOR_SCRIPT_PREFIX)) return stem;
  for (const name of [stem, ...JURISDICTION_SUFFIXES.map((j) => `${stem}-${j}`)]) {
    if (PLATFORM_SCRIPT_NAMES.has(name)) return name;
  }
  return null;
}

/**
 * A slug's script family, as a test on another stem: the names its scripts are matched by in the
 * logs (`service-family.ts` in control-plane-api), `<stem>`, `<stem>-<ulid>`, `<stem>-eu|us` and
 * `<stem>-<ulid>-eu|us`. The `_m<N>` and `_e<id>` scripts carry a `_`, which no stem does, so they
 * belong to one stem alone and add nothing here.
 */
function inScriptFamily(stem: string, other: string): boolean {
  if (other === stem) return true;
  if (!other.startsWith(`${stem}-`)) return false;
  return /^(-[0-9a-hjkmnp-tv-z]{26})?(-(eu|us))?$/.test(other.slice(stem.length));
}

/**
 * Whether two different slugs could deploy under, or be read back from, the same script name.
 * `verticalScriptStem` is not injective (`a-b/c` and `a/b-c` are both `a-b-c`), and every name a
 * slug's scripts take hangs off its stem, so two slugs are kept apart when neither stem is in the
 * other's family. Registration refuses a slug that overlaps any slug the registry holds or has held,
 * judged in the transaction that inserts it, so each script name belongs to one slug for good.
 */
export function scriptFamiliesOverlap(a: string, b: string): boolean {
  if (a === b) return false;
  const sa = verticalScriptStem(a);
  const sb = verticalScriptStem(b);
  return inScriptFamily(sa, sb) || inScriptFamily(sb, sa);
}

/**
 * The refusal for {@link scriptFamiliesOverlap}. It names only the slug asked for: whose app holds
 * the name, and whether it still exists, is another team's business.
 */
export function scriptNameTakenRefusal(slug: string): string {
  return `app slug '${slug}' is not available: a script name it would deploy under is taken; choose another name`;
}

/** The refusal a registration or a deploy gives for {@link platformScriptCollision}. */
export function platformScriptRefusal(slug: string, collision: string): string {
  return `app slug '${slug}' would deploy under '${collision}', a script name the platform's own workers use`;
}
