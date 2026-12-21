/**
 * K-68 step 3f, part B2: a tenant's creation and its removal are decided in the REGISTRY, intent first
 * (rfc/tenant-scale.md §7.3), behind `DIRECTORY_TENANT_CLAIMS` (unset or `copy`: off; `registry`: on).
 *
 * Off, the directory (`ControlPlaneDO`) judges a new tenant's id and slug on its own copy, as it always
 * has, and the dual-write (3b) copies the claims to the registry afterwards, as a difference 3d reports
 * rather than a decision.
 *
 * On:
 *
 * - **Create.** The registry decides, so the registry is asked first. It leases the tenant's id and its
 *   slug (`claimIn`, one transaction each): the lease is the intent, held where the decision is. The
 *   directory then writes the tenant's row, in the same exclusive unit as its own checks, and the
 *   registry confirms both claims. A slug or id the registry refuses refuses the create, and no row is
 *   written. A row the directory cannot write (its own copy still holds the slug) releases what was leased;
 *   a create of the same id that wrote its row first keeps the id, and this one releases only its own
 *   slug, since both leased under the tenant's one claim id. A crash between the row and the confirm leaves a lease
 *   that lapses on its own (`TENANT_CLAIM_LEASE_MS`); the next create of the same id, or the dual-write's
 *   crossing for the row, confirms it, and until then the copy's own check still refuses the slug.
 * - **Remove (reap).** The registry decides the tenant is gone before the directory empties its rows: it
 *   tombstones the id, so it is never claimed again, and releases the slug, in one transaction
 *   (`retireTenantIn`). The directory's reap follows. A reap that then fails here (a cut-over tenant still
 *   handing back, say) leaves the tenant `deleting`, and the reap pass asks again; the registry's half
 *   answers the same the second time. A tombstoned id is no hindrance to a tenant still deleting: nothing
 *   but a create reads a tenant's id claim.
 *
 * The claims are made under the ids the dual-write's crossings use for the same row
 * (`tenantIdCrossingOf`, `tenantSlugCrossingOf`), so a crossing the dual-write later records for the row
 * finds its claim already made and confirmed (a repeated claim with the same id is the same claim), and
 * the release a reap records for the row releases the claim this made. Either works without the other:
 * with the dual-write off, this is the only writer of a tenant's claims.
 *
 * What does not change: the directory's copy keeps its `tenants_slug` unique index and the row a reaped
 * tenant leaves, so a reaped tenant's slug, which the registry frees, is still refused on the copy until
 * the copy is dropped (step C2). And the pure SQLite host keeps one database (rfc §11): none of this
 * runs there.
 */
import { substratError } from '@substrat-run/contracts';
import {
  claimIn,
  readClaimIn,
  releaseClaimIn,
  type ClaimInput,
  type ClaimOutcome,
  type ConfirmInput,
  type ConfirmOutcome,
  type ReleaseInput,
  type SwitchSql,
} from '@substrat-run/kernel';
import { tenantIdCrossingOf, tenantSlugCrossingOf } from './directory-mirror-claims.js';

export type TenantClaimsMode = 'copy' | 'registry';

/** How long a create's lease on its id and slug lasts: the kernel's default for a crossing, two calls of host code. */
export const TENANT_CLAIM_LEASE_MS = 5 * 60 * 1000;

/** `DIRECTORY_TENANT_CLAIMS`: `registry` turns it on; unset, empty or `copy` leave it off. Anything else is a typo, refused. */
export function parseTenantClaims(value: unknown): TenantClaimsMode {
  if (value === undefined || value === null || value === '' || value === 'copy' || value === 'off') return 'copy';
  if (value === 'registry') return 'registry';
  throw new Error(`DIRECTORY_TENANT_CLAIMS must be 'copy' or 'registry', not ${JSON.stringify(value)}`);
}

/** What the registry answers for a tenant's removal (`retireTenantIn`). */
export interface TenantRetired {
  /** `tombstoned` now, `already` a tombstone, or `held` by another tenant (a difference: nothing is changed). */
  id: 'tombstoned' | 'already' | 'held';
  /** `released` now, `absent` (no claim of this tenant's), or `held` by another tenant (left alone). */
  slug: 'released' | 'absent' | 'held';
}

/** The registry, as the directory reaches it for a tenant's claims (an RPC stub in production). */
export interface TenantClaimsPort {
  claim(input: ClaimInput): Promise<ClaimOutcome>;
  confirmClaim(input: ConfirmInput): Promise<ConfirmOutcome>;
  releaseClaim(input: ReleaseInput): Promise<{ released: boolean }>;
  retireTenant(input: { tenantId: string; slug: string }): Promise<TenantRetired>;
  /** Whether the registry has removed the tenant: its id claim is a tombstone. */
  tenantRetired(tenantId: string): Promise<boolean>;
}

/** The registry keys a tenant holds, under the ids the dual-write's crossings use (header). */
export function tenantClaimKeys(tenantId: string, slug: string) {
  return {
    id: { namespace: 'tenant-id', key: tenantId, claimId: tenantIdCrossingOf(tenantId) },
    slug: { namespace: 'tenant-slug', key: slug, claimId: tenantSlugCrossingOf(tenantId) },
  } as const;
}

const conflict = (message: string) => substratError('conflict', message);

/**
 * Lease the tenant's id and slug in the registry, the id first. A refusal releases whatever this call
 * leased and throws `conflict`; the text never names the tenant that holds the key (#2556).
 */
export async function leaseTenantKeys(port: TenantClaimsPort, input: { tenantId: string; slug: string; leaseMs: number }): Promise<void> {
  const keys = tenantClaimKeys(input.tenantId, input.slug);
  const id = await port.claim({ ...keys.id, holder: input.tenantId, jurisdiction: 'global', leaseMs: input.leaseMs });
  if (!id.ok) {
    throw conflict(id.reason === 'tombstone'
      ? `tenant id '${input.tenantId}' belonged to a removed tenant and is never reused`
      : `tenant id '${input.tenantId}' is already taken`);
  }
  const slug = await port.claim({ ...keys.slug, holder: input.tenantId, leaseMs: input.leaseMs });
  if (!slug.ok) {
    await port.releaseClaim(keys.id).catch(() => undefined); // lapses with its lease if this fails too
    throw conflict(`tenant slug '${input.slug}' is already taken (slugs are unique)`);
  }
}

/** Release what `leaseTenantKeys` leased, for a create the directory did not make. Best effort: a lease lapses on its own. */
export async function releaseTenantKeys(port: TenantClaimsPort, input: { tenantId: string; slug: string }): Promise<void> {
  const keys = tenantClaimKeys(input.tenantId, input.slug);
  await Promise.all([port.releaseClaim(keys.slug), port.releaseClaim(keys.id)].map((p) => p.catch(() => undefined)));
}

/**
 * Turn both leases permanent, once the directory holds the row. A refusal (the lease ran out and
 * another tenant took the key meanwhile, or the confirm could not be asked) is not the create's
 * failure: the row is written. It is answered, for the caller to log, and 3d's comparison reports it.
 *
 * The id is confirmed first, and it decides: an id the registry has removed (a tombstone, which a confirm
 * answers `superseded` and a claim `tombstone`) or that another holds stops the whole confirm. The slug is
 * then neither confirmed nor leased again, and a lease of it this tenant holds is released, so a removed
 * tenant never holds a slug the registry freed (`retired`).
 */
export async function confirmTenantKeys(
  port: TenantClaimsPort,
  input: { tenantId: string; slug: string },
): Promise<{ confirmed: boolean; refusals: string[]; retired: boolean }> {
  const keys = tenantClaimKeys(input.tenantId, input.slug);
  const refusals: string[] = [];
  const confirmOne = async (key: (typeof keys)['id'] | (typeof keys)['slug']): Promise<{ ok: boolean; reason?: string }> => {
    let outcome: { ok: boolean; reason?: string } = await port.confirmClaim(key).catch((err: unknown) => ({ ok: false, reason: String(err) }));
    if (!outcome.ok && (outcome.reason === 'expired' || outcome.reason === 'missing')) {
      // The lease ran out before the confirm (a slow row, or a crash before it, whose lease was then
      // superseded by nobody and removed): lease it again under the same id and confirm. A key another
      // tenant took meanwhile is refused here, and stays refused; a tombstone is refused as one.
      const again = await port.claim({ ...key, holder: input.tenantId, ...(key.namespace === 'tenant-id' ? { jurisdiction: 'global' } : {}), leaseMs: 60_000 })
        .catch(() => null);
      if (again?.ok) outcome = await port.confirmClaim(key).catch((err: unknown) => ({ ok: false, reason: String(err) }));
      else if (again) outcome = { ok: false, reason: again.reason };
    }
    return outcome;
  };
  const id = await confirmOne(keys.id);
  if (!id.ok) {
    refusals.push(`${keys.id.namespace}: ${id.reason}`);
    // The registry's own answer that the id is not this tenant's (removed, or another's): its slug lease
    // goes too. A confirm that could not be asked (an error) releases nothing and is answered as a refusal.
    const notOurs = id.reason === 'superseded' || id.reason === 'tombstone' || id.reason === 'held';
    if (notOurs) await port.releaseClaim(keys.slug).catch(() => undefined);
    return { confirmed: false, refusals, retired: notOurs };
  }
  const slug = await confirmOne(keys.slug);
  if (!slug.ok) refusals.push(`${keys.slug.namespace}: ${slug.reason}`);
  return { confirmed: refusals.length === 0, refusals, retired: false };
}

/**
 * The registry's half of a tenant's removal, in the registry's transaction: tombstone the id (made a
 * tombstone if it was never claimed, so it is never claimed after either) and release the slug. Only
 * this tenant's claims are touched, whatever id they were made under: a tenant filled by the dual-write
 * holds them under its crossing's ids, one created here under the same. Another tenant's claim of
 * either key is a difference, left alone and answered `held`.
 */
export function retireTenantIn(sql: SwitchSql, input: { tenantId: string; slug: string; nowMs: number }): TenantRetired {
  const keys = tenantClaimKeys(input.tenantId, input.slug);
  let id: TenantRetired['id'];
  const heldId = readClaimIn(sql, 'tenant-id', input.tenantId);
  if (heldId === null) {
    claimIn(sql, { ...keys.id, holder: input.tenantId, jurisdiction: 'global', leaseMs: 0, nowMs: input.nowMs });
    releaseClaimIn(sql, { ...keys.id, tombstone: true });
    id = 'tombstoned';
  } else if (heldId.holder !== input.tenantId) {
    id = 'held';
  } else if (heldId.state === 'tombstone') {
    id = 'already';
  } else {
    releaseClaimIn(sql, { namespace: 'tenant-id', key: input.tenantId, claimId: heldId.claimId, tombstone: true });
    id = 'tombstoned';
  }
  let slug: TenantRetired['slug'];
  const heldSlug = readClaimIn(sql, 'tenant-slug', input.slug);
  if (heldSlug === null || heldSlug.state === 'tombstone') slug = 'absent';
  else if (heldSlug.holder !== input.tenantId) slug = 'held';
  else {
    releaseClaimIn(sql, { namespace: 'tenant-slug', key: input.slug, claimId: heldSlug.claimId });
    slug = 'released';
  }
  return { id, slug };
}
