import { vertical as verticalRow, type EnvVarSpec, type PermissionKey, type PlatformActorId, type RegisterVerticalInput, type Vertical } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
/**
 * PERMISSION KEYS ONLY — no vertical or engine code runs here (#978).
 *
 * The dashboard is the one PRIVILEGED deployment, so it must not be a place a vertical's
 * operations execute; the "M0 embedded path" that made it one is gone. What survives is
 * these engine imports, and they are *data*: a `PERM` object is a frozen map of key strings,
 * read to seed a fresh app's owner-grants below.
 *
 * Kept rather than inlined as literals deliberately, and the guarantee is worth stating
 * narrowly, because it is not the one it looks like. Every key `ownerGrants` names below
 * is a property read off the engine's own map, so a key the engine REMOVES or RE-SPELLS
 * is a build error here; a literal would go on compiling and seed a grant string that
 * matches no permission the engine checks. What the compiler does NOT do is notice a key
 * the engine ADDS: `ownerGrants` enumerates by hand what an owner should hold, and a
 * wider engine surface leaves this file compiling unchanged. Which is right — what an
 * owner is granted is a product decision, not an upstream one — but it means this import
 * answers "is that key still spelled that way", never "is this list still complete".
 *
 * `test/no-embedded-verticals.test.ts` holds the line: it reads this file and refuses an
 * engine import that binds anything but a SCREAMING_SNAKE constant — so `protocolModule`
 * cannot arrive beside `PROTOCOL_PERM`, and this comment cannot quietly stop being true.
 * `engine-invites` is the one engine the dashboard genuinely composes, as a vertical
 * (layer 3); that lives in `src/module.ts` and `src/provision.ts`, not here.
 */
import { PROTOCOL_PERM as PROTO } from '@substrat-run/engine-protocol';

/**
 * The catalog — the verticals a customer can instantiate, and the provisioning
 * specifics the version registry does not carry (the SKU the app loads under, what the
 * owner is granted in a fresh app). Kept free of Cloudflare imports so the availability
 * rules below are unit-testable in node (the worker itself pulls in `cloudflare:workers`).
 */
export interface CatalogEntry {
  name: string;
  entitlements: string[];
  ownerGrants: PermissionKey[];
  /**
   * Is this vertical provisionable on the SHARED control plane (hosted / production)?
   * The plane provisions via a static `VERTICAL_<slug>` binding or a promoted
   * dispatch-namespace version; a vertical with neither returns 501 "no deployment is
   * bound". Defaults to provisionable; set `false` for one that is bundled here (so
   * embedded/standalone can run it) but not yet deployed to the plane — the catalog then
   * hides it in connected mode instead of offering an install that always fails. Flip to
   * true (or drop the flag) once the vertical is deployed + promoted to prod.
   */
  connected?: boolean;
  /**
   * Declared environment for this vertical — placeholder + description per key, so the
   * dashboard can render a real settings form. Populated for STANDALONE apps whose own
   * worker script owns its secrets (e.g. an auth server); a hosted dispatch vertical takes
   * per-tenant config through the connection store instead of per-app worker secrets, so it
   * leaves this empty. Mirrors a vertical's own `moduleManifest.envSpec` / app manifest.
   */
  envSpec?: EnvVarSpec[];
  /** Capabilities this vertical provides (e.g. `oidc-issuer`) — manifest `provides` (#427). */
  provides?: string[];
  /** Capabilities this vertical can consume at install (e.g. `oidc-issuer`) — manifest `requires` (#427). */
  requires?: string[];
}

export const CATALOG: Record<string, CatalogEntry> = {
  protocol: {
    name: 'Documents',
    entitlements: ['protocol'],
    ownerGrants: [PROTO.create, PROTO.read] as PermissionKey[],
    // Nothing on the shared plane serves `protocol`: it ran inside this worker until #978 took the
    // module code out, and no deployment replaced it. So it is not offered, and an install is refused.
    connected: false,
  },
  // Meridian and Manyfold are RETIRED here (#389): their first-party builtin lineages are
  // superseded by the tenant-owned `substrat-9yjbbn/meridian` / `substrat-9yjbbn/manyfold`
  // lineages, pushed through the builder plane and staff-listed like any marketplace
  // vertical — so the marketplace shows exactly one of each. The builtin registry rows
  // persist for their remaining (archived) scopes but are `installsBlocked`. Their modules
  // are no longer bundled here (#978): an app scope runs on its own vertical deployment, so
  // serving an existing scope never needed this worker to carry the code in the first place.
  // Callout and Meridian are also gone from the repo: each builtin row stays for any
  // remaining scope but reads as `installsBlocked` and unlisted (`catalogRows`).
};

/**
 * What one catalog entry reads as in the registry (`catalogRows`). The provisioning specifics ride to the
 * registry (marketplace-publish.md §3), so install reads them from there and not from this map.
 * First-party verticals are PUBLISHED to everyone (`listed`), unless bundled but not yet deployed
 * (`connected: false`), which stays private so it is not offered an install that 501s in connected
 * mode. The declared `envSpec` rides along, so the dashboard renders its config form from the
 * registry, uniformly for builtin and pushed verticals. Capabilities ride too (#427), so
 * install-time binding reads them off the row and a builtin and a pushed vertical resolve alike.
 */
export function builtinRegistration(slug: string, e: CatalogEntry): RegisterVerticalInput {
  return {
    slug,
    name: e.name,
    source: 'builtin',
    entitlements: e.entitlements,
    ownerGrants: e.ownerGrants,
    listed: e.connected !== false,
    ...(e.envSpec ? { envSpec: e.envSpec } : {}),
    ...(e.provides ? { provides: e.provides } : {}),
    ...(e.requires ? { requires: e.requires } : {}),
  };
}

/** A registry row as the catalog reads it. A builtin `CATALOG` names may have no stored row, so no `createdAt`. */
export type CatalogRow = Omit<Vertical, 'createdAt'>;

const catalogRow = verticalRow.omit({ createdAt: true });

/** The install-spec fields a builtin's registration replaces whole, as a re-registration did. */
const SPEC_FIELDS = [
  'envSpec', 'entitlements', 'ownerGrants', 'provides', 'requires', 'connectors', 'provisions', 'sendsEmail', 'lifecycle', 'plugin', 'surfaces',
] as const;

/** A builtin `CATALOG` names, over its stored row if there is one: what a re-registration left behind. */
function builtinRow(slug: string, e: CatalogEntry, stored?: Vertical): CatalogRow {
  const base: Record<string, unknown> = { ...(stored ?? {}) };
  for (const k of SPEC_FIELDS) delete base[k];
  return catalogRow.parse({ ...base, ...builtinRegistration(slug, e), ownerTenant: null });
}

/**
 * The catalog as read (#1343 phase 2): the stored registry rows with `CATALOG` merged in, and
 * nothing written. `CATALOG` is a constant of the deployed code, so the read derives what the
 * bootstrap used to write on every new isolate:
 *
 * - a builtin `CATALOG` names reads as its registration — spec fields and `listed` from the
 *   constant, the stored row's staff-set state (`installsBlocked`, sampling) kept — whether or
 *   not a row was ever stored;
 * - a builtin row `CATALOG` no longer names is retired (#389): blocked and unlisted, the row
 *   kept for its remaining scopes;
 * - every other row is as stored. A stored row of another source keeps a slug `CATALOG` names.
 */
export function catalogRows(stored: readonly Vertical[]): CatalogRow[] {
  const rows: CatalogRow[] = stored.map((v) => {
    if (v.source !== 'builtin') return v;
    const e = CATALOG[v.slug];
    return e ? builtinRow(v.slug, e, v) : { ...v, installsBlocked: true, listed: false };
  });
  for (const [slug, e] of Object.entries(CATALOG)) {
    if (!stored.some((v) => v.slug === slug)) rows.push(builtinRow(slug, e));
  }
  return rows;
}

/**
 * The read half of the catalog, which can only list (#1343, phase 2). Every catalog read is
 * handed this and nothing else, so by its type it cannot register, unlist or block — whether the
 * source is this deployment's own directory or, later, a projection or a tenant's object.
 */
export type CatalogReader = Pick<HostAdmin, 'listVerticals'>;

/** The registry as the catalog reads it: `catalogRows` over what `reader` lists. Writes nothing. */
export async function readCatalog(reader: CatalogReader, staff: PlatformActorId): Promise<CatalogRow[]> {
  return catalogRows(await reader.listVerticals(staff));
}

/**
 * One row of the install catalog — the New-app page groups on these flags: `listed` ⇒ the
 * public **Marketplace** group, `owned` ⇒ the caller's **Your verticals** group (private to
 * their team unless also `listed`). `source` lets the endpoint decide installability
 * (a builtin is always provisionable; a pushed vertical needs a prod-promoted version).
 */
export interface CatalogListing {
  slug: string;
  name: string;
  owned: boolean;
  listed: boolean;
  source: string;
  /**
   * The vertical's declared env-spec, carried to the install form (#426): the New-app
   * page renders these fields so first-run values — an issuer's bootstrap ADMIN_*, an
   * app's API keys — flow IN with provisioning instead of the instance arriving live
   * but unconfigured. Same spec the Env tab renders after install.
   */
  envSpec?: EnvVarSpec[];
  /**
   * Declared capabilities (#427, marketplace-publish.md §4). `provides` marks a vertical
   * whose instances can be BOUND by others (an `oidc-issuer` shows up in the Identity
   * picker; the vertical itself gets no Identity section — an issuer doesn't delegate to
   * another issuer). `requires` marks a vertical that can consume one at install.
   */
  provides?: string[];
  requires?: string[];
  /** D-84: the newest push declared a plugin (`vertical.plugin`), so the catalog asks the preflight for its host. */
  plugin?: boolean;
}

/**
 * The verticals to advertise for a caller — REGISTRY-DRIVEN (marketplace-publish.md §3), no
 * hardcoded gate: a vertical shows if it's PUBLISHED (`listed`) or OWNED by the caller's tenant
 * (private to your team). So a pushed → promoted → published vertical appears with no dashboard
 * change. `verticals` is the registry listing; the result is what the endpoint returns
 * (minus `installable`, which needs channel reads the worker does).
 */
export function availableCatalog(
  verticals: readonly CatalogRow[],
  opts: { tenantId: string | null },
): CatalogListing[] {
  const owned = (v: Pick<CatalogRow, 'ownerTenant'>) => opts.tenantId !== null && v.ownerTenant === opts.tenantId;
  return verticals
    // Install-blocked verticals are offered to NOBODY, owner included — the catalog is
    // the offer side of the kill-switch; the control plane's instances route is the gate.
    .filter((v) => !v.installsBlocked)
    .filter((v) => v.listed || owned(v))
    .map((v) => ({
      slug: v.slug,
      name: v.name,
      owned: owned(v),
      listed: v.listed,
      source: v.source,
      ...(v.envSpec?.length ? { envSpec: v.envSpec } : {}),
      ...(v.provides?.length ? { provides: v.provides } : {}),
      ...(v.requires?.length ? { requires: v.requires } : {}),
      ...(v.plugin ? { plugin: true } : {}),
    }));
}

/**
 * The slugs whose instances can serve as `oidc-issuer` providers (#427): every registered
 * vertical that DECLARES the capability, plus the literal `auth-server` — the pre-declaration
 * provider (registry rows pushed before `provides` existed carry no capability, and its
 * app rows must keep resolving as issuers).
 */
export function oidcIssuerProviderSlugs(
  verticals: ReadonlyArray<Pick<Vertical, 'slug' | 'provides'>>,
  remote?: ReadonlyArray<{ slug: string; provides?: string[] }>,
): Set<string> {
  const slugs = new Set(['auth-server']);
  for (const v of verticals) if (v.provides?.includes('oidc-issuer')) slugs.add(v.slug);
  for (const v of remote ?? []) if (v.provides?.includes('oidc-issuer')) slugs.add(v.slug);
  return slugs;
}
