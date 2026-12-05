import type { EnvVarSpec, PermissionKey, PlatformActorId, RegisterVerticalInput, Vertical } from '@substrat-run/contracts';
import type { HostAdmin, ScopeHost } from '@substrat-run/kernel';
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
  },
  // Meridian and Manyfold are RETIRED here (#389): their first-party builtin lineages are
  // superseded by the tenant-owned `substrat-9yjbbn/meridian` / `substrat-9yjbbn/manyfold`
  // lineages, pushed through the builder plane and staff-listed like any marketplace
  // vertical — so the marketplace shows exactly one of each. The builtin registry rows
  // persist for their remaining (archived) scopes but are `installsBlocked`. Their modules
  // are no longer bundled here (#978): an app scope runs on its own vertical deployment, so
  // serving an existing scope never needed this worker to carry the code in the first place.
  // Callout is retired the same way: the demo is gone from the repo, and its builtin row
  // stays for any remaining scope but is `installsBlocked` and unlisted by `ensureCatalog`.
};

/**
 * What `ensureCatalog` registers for one catalog entry. The provisioning specifics ride to the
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

/** One retirement write `ensureCatalog` applies to a registry row (`retirementWrites`). */
export type RetirementWrite = { slug: string; installsBlocked: true } | { slug: string; listed: false };

/**
 * The retirements a registry listing still needs (#389). A builtin row that has dropped out of
 * `CATALOG` (Meridian, Manyfold) persists for its remaining scopes, but the seed loop never touches
 * it again, so a stale row kept offering an install the control plane refuses. Removal from
 * `CATALOG` IS the retirement signal: block and unlist the row to match. Each write is listed only
 * while the row still needs it, so the audited admin actions fire once rather than on every read.
 * A pushed row and a builtin still in `CATALOG` need none. Pure: it decides, `ensureCatalog` writes.
 */
export function retirementWrites(rows: readonly Vertical[]): RetirementWrite[] {
  return rows.flatMap((v): RetirementWrite[] => {
    if (v.source !== 'builtin' || v.slug in CATALOG) return [];
    return [
      ...(v.installsBlocked ? [] : [{ slug: v.slug, installsBlocked: true } as const]),
      ...(v.listed ? [{ slug: v.slug, listed: false } as const] : []),
    ];
  });
}

/** Seed the registry from the catalog (idempotent), then retire the builtins it no longer names.
 *  The local bootstrap: the one catalog path that writes. */
export async function ensureCatalog(host: ScopeHost, staff: PlatformActorId): Promise<void> {
  for (const [slug, e] of Object.entries(CATALOG)) {
    await host.admin.registerVertical(staff, builtinRegistration(slug, e));
  }
  for (const w of retirementWrites(await host.admin.listVerticals(staff))) {
    if ('installsBlocked' in w) await host.admin.setVerticalInstallsBlocked(staff, w.slug, true);
    else await host.admin.setVerticalListed(staff, w.slug, false);
  }
}

/**
 * The read half of the catalog, which can only list (#1343, phase 2). A source that serves the
 * catalog from somewhere other than this deployment's own directory, a projection or a tenant's
 * object, is handed this and nothing else, so by its type it cannot register, unlist or block.
 */
export type CatalogReader = Pick<HostAdmin, 'listVerticals'>;

/**
 * The install catalog for a caller, read and never seeded: `availableCatalog` over what `reader`
 * lists. Unlike the worker's readers it runs no `ensureCatalog` first, so it answers with what the
 * source holds. A builtin the source never registered is absent, and a retired builtin row the
 * source never retired is offered as it is stored: this read makes no claim for either.
 */
export async function catalogListing(
  reader: CatalogReader,
  staff: PlatformActorId,
  opts: { tenantId: string | null },
): Promise<CatalogListing[]> {
  return availableCatalog(await reader.listVerticals(staff), opts);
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
}

/**
 * The verticals to advertise for a caller — REGISTRY-DRIVEN (marketplace-publish.md §3), no
 * hardcoded gate: a vertical shows if it's PUBLISHED (`listed`) or OWNED by the caller's tenant
 * (private to your team). So a pushed → promoted → published vertical appears with no dashboard
 * change. `verticals` is the registry listing; the result is what the endpoint returns
 * (minus `installable`, which needs channel reads the worker does).
 */
export function availableCatalog(
  verticals: readonly Vertical[],
  opts: { tenantId: string | null },
): CatalogListing[] {
  const owned = (v: Vertical) => opts.tenantId !== null && v.ownerTenant === opts.tenantId;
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
