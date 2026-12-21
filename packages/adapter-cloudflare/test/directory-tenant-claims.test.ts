import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { durableTenantClaims, registryStub } from '../src/directory-objects.js';
import { tenantIdCrossingOf, tenantSlugCrossingOf } from '../src/directory-mirror-claims.js';
import { confirmTenantKeys, leaseTenantKeys, parseTenantClaims, tenantClaimKeys } from '../src/directory-tenant-claims.js';

/**
 * K-68 step 3f, part B2: with `DIRECTORY_TENANT_CLAIMS=registry`, a tenant's id and slug are decided in the
 * registry before the directory writes its row, and its removal is decided there before the directory
 * empties it. Off, nothing here asks the registry.
 */
const NOW = '2026-12-21T00:00:00.000Z';
const registry = () => registryStub(env.DIRECTORY_REGISTRY);

/**
 * A directory of its own (its environment is its own copy). The plain one runs no dual-write, so every
 * claim seen is B2's; `mirrored` is the one with the dual-write on, its own sends stopped until settled.
 */
const directoryWith = async (mode: string | undefined, mirrored = false) => {
  const ns = (mirrored ? env.MIRROR_CONTROL_PLANE : env.CONTROL_PLANE) as typeof env.MIRROR_CONTROL_PLANE;
  const directory = ns.get(ns.idFromName(`tenant-claims-${ulid()}`));
  await runInDurableObject(directory, (cp) => {
    if (mirrored) Reflect.set((cp as unknown as { directoryMirror: { kick(): void } }).directoryMirror, 'kick', () => undefined);
    if (mode !== undefined) setMode(cp, mode);
  });
  return directory;
};
/** The switch, for this directory alone: its `env` replaced by a copy carrying it. */
const setMode = (cp: unknown, mode: string) => {
  const holder = cp as { env: object };
  holder.env = { ...holder.env, DIRECTORY_TENANT_CLAIMS: mode };
};
const fresh = () => {
  const t = ulid();
  return { t, slug: `c-${t.toLowerCase()}` };
};

describe('a tenant’s creation and removal, decided in the registry (K-68 3f, B2)', () => {
  it('reads the switch, and refuses a value it does not know', () => {
    expect([undefined, '', 'copy', 'off'].map(parseTenantClaims)).toEqual(['copy', 'copy', 'copy', 'copy']);
    expect(parseTenantClaims('registry')).toBe('registry');
    expect(() => parseTenantClaims('regsitry')).toThrow(/DIRECTORY_TENANT_CLAIMS/);
  });

  it('off: the copy decides and the registry is not asked', async () => {
    const directory = await directoryWith(undefined);
    const { t, slug } = fresh();
    expect(await directory.createTenant(t, slug, 'Off', NOW)).toMatchObject({ id: t, slug });
    expect(await registry().readClaim('tenant-id', t)).toBeNull();
    expect(await registry().readClaim('tenant-slug', slug)).toBeNull();
  });

  it('on: leases id and slug first, writes the row, confirms both under the dual-write’s ids, and a retry confirms what a crash left leased', async () => {
    const directory = await directoryWith('registry', true);
    const { t, slug } = fresh();
    expect(await directory.createTenant(t, slug, 'On', NOW)).toMatchObject({ id: t, slug, status: 'active' });
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ holder: t, state: 'confirmed', claimId: tenantIdCrossingOf(t), jurisdiction: 'global' });
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ holder: t, state: 'confirmed', claimId: tenantSlugCrossingOf(t) });

    // A crash between the row and the confirm: the claims lapsed. The same create again creates nothing and confirms them.
    for (const [namespace, key, claimId] of [['tenant-id', t, tenantIdCrossingOf(t)], ['tenant-slug', slug, tenantSlugCrossingOf(t)]] as const) {
      await registry().releaseClaim({ namespace, key, claimId });
    }
    expect(await directory.createTenant(t, slug, 'On', NOW)).toBeNull();
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ holder: t, state: 'confirmed' });

    // The dual-write's crossing for the same row finds its claim already made, under its own id.
    await directory.settleDirectoryMirror();
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ holder: t, state: 'confirmed', claimId: tenantSlugCrossingOf(t) });
  });

  it('on: a slug or id the registry refuses refuses the create, writes no row, and leaves nothing leased', async () => {
    const directory = await directoryWith('registry');
    const other = ulid();
    const { t, slug } = fresh();
    // Held in the registry by a tenant this copy does not know of (another directory's, or one only the registry has).
    await registry().claim({ namespace: 'tenant-slug', key: slug, claimId: ulid(), holder: other, leaseMs: 60_000 });
    await expect(() => directory.createTenant(t, slug, 'Refused', NOW)).rejects.toThrow(/already taken/);
    expect(await directory.getTenant(t)).toBeFalsy();
    expect(await registry().readClaim('tenant-id', t)).toBeNull();
    // A removed tenant's id is never reused.
    const gone = fresh();
    await registry().claim({ namespace: 'tenant-id', key: gone.t, claimId: 'old', holder: gone.t, leaseMs: 60_000 });
    await registry().releaseClaim({ namespace: 'tenant-id', key: gone.t, claimId: 'old', tombstone: true });
    await expect(() => directory.createTenant(gone.t, gone.slug, 'Reused', NOW)).rejects.toThrow(/never reused/);
    expect(await registry().readClaim('tenant-slug', gone.slug)).toBeNull();
  });

  it('on: the copy’s own slug refusal still holds, and releases nothing another create holds', async () => {
    const directory = await directoryWith('registry');
    const first = fresh();
    await directory.createTenant(first.t, first.slug, 'First', NOW);
    await expect(() => directory.createTenant(ulid(), first.slug, 'Second', NOW)).rejects.toThrow(/already taken/);
    expect(await registry().readClaim('tenant-slug', first.slug)).toMatchObject({ holder: first.t, state: 'confirmed' });
  });

  it('on: two creates of one id with different slugs, interleaved across the registry call, leave only the winner’s slug held', async () => {
    const directory = await directoryWith('registry');
    const t = ulid();
    const [a, b] = [`a-${t.toLowerCase()}`, `b-${t.toLowerCase()}`];
    // Both start before either has its lease back: the input gate opens across the registry call.
    await runInDurableObject(directory, (cp) =>
      Promise.allSettled([cp.createTenant(t, a, 'A', NOW), cp.createTenant(t, b, 'B', NOW)]),
    );
    const row = await directory.getTenant(t);
    const lost = row?.slug === a ? b : a;
    expect(await registry().readClaim('tenant-slug', row!.slug)).toMatchObject({ holder: t, state: 'confirmed' });
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ holder: t, state: 'confirmed' });
    expect(await registry().readClaim('tenant-slug', lost)).toBeNull();
  });

  it('on: a reap tombstones the id and releases the slug in the registry before the rows are emptied', async () => {
    const directory = await directoryWith('registry');
    const { t, slug } = fresh();
    await directory.createTenant(t, slug, 'Reaped', NOW);
    // Not deleting yet: refused here, and the registry is not asked.
    await expect(() => directory.reapTenant(t)).rejects.toThrow(/not deleting/);
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ state: 'confirmed' });

    await directory.setTenantStatus(t, 'deleting');
    expect(await directory.reapTenant(t)).toBe('deleting');
    expect(await directory.getTenant(t)).toMatchObject({ status: 'reaped' });
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ holder: t, state: 'tombstone' });
    expect(await registry().readClaim('tenant-slug', slug)).toBeNull();
    // Answered the same a second time (the reap pass asking again after a reap refused here).
    expect(await registry().retireTenantClaims({ tenantId: t, slug })).toEqual({ id: 'already', slug: 'absent' });
    // A retried create of the removed tenant creates nothing and takes back nothing the registry freed.
    expect(await directory.createTenant(t, slug, 'Reaped', NOW)).toBeNull();
    expect(await registry().readClaim('tenant-slug', slug)).toBeNull();
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ state: 'tombstone' });
  });

  it('on: a tenant the registry removed cannot be un-deleted, whether the reap here was refused after or is still waiting on the registry', async () => {
    const directory = await directoryWith('registry');
    const { t, slug } = fresh();
    await directory.createTenant(t, slug, 'Retired', NOW);
    await directory.setTenantStatus(t, 'deleting');
    // The registry's half committed and the reap here was then refused (a cut-over tenant not handed back yet).
    await registry().retireTenantClaims({ tenantId: t, slug });
    await expect(() => directory.setTenantStatus(t, 'active')).rejects.toThrow(/cannot be un-deleted/);
    expect(await directory.getTenant(t)).toMatchObject({ status: 'deleting' });

    // An un-delete started while a reap waits on the registry is refused, and the reap ends it.
    const other = fresh();
    await directory.createTenant(other.t, other.slug, 'Racing', NOW);
    await directory.setTenantStatus(other.t, 'deleting');
    const [reaped, undeleted] = await runInDurableObject(directory, (cp) =>
      Promise.allSettled([cp.reapTenant(other.t), cp.setTenantStatus(other.t, 'active')]),
    );
    expect(reaped).toMatchObject({ status: 'fulfilled' });
    expect(undeleted).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(/cannot be un-deleted/) }) });
    expect(await directory.getTenant(other.t)).toMatchObject({ status: 'reaped' });
  });

  it('on: a tenant created before the switch, with no claims, is tombstoned at its reap', async () => {
    const directory = await directoryWith(undefined);
    const { t, slug } = fresh();
    await directory.createTenant(t, slug, 'Older', NOW);
    await directory.setTenantStatus(t, 'deleting');
    await runInDurableObject(directory, (cp) => setMode(cp, 'registry'));
    await directory.reapTenant(t);
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ holder: t, state: 'tombstone' });
  });

  it('on: an id another holds refuses the create; a lapsed slug another took is not taken back by a retry', async () => {
    const directory = await directoryWith('registry');
    const taken = fresh();
    await registry().claim({ namespace: 'tenant-id', key: taken.t, claimId: ulid(), holder: 'someone-else', jurisdiction: 'global', leaseMs: 60_000 });
    await expect(() => directory.createTenant(taken.t, taken.slug, 'Taken', NOW)).rejects.toThrow(/already taken/);
    expect(await directory.getTenant(taken.t)).toBeFalsy();
    expect(await registry().readClaim('tenant-slug', taken.slug)).toBeNull();

    // A live tenant whose slug lease lapsed and another tenant took it: the retry confirms the id and leaves the slug alone.
    const { t, slug } = fresh();
    await directory.createTenant(t, slug, 'Live', NOW);
    await registry().releaseClaim({ namespace: 'tenant-slug', key: slug, claimId: tenantSlugCrossingOf(t) });
    const other = ulid();
    await registry().claim({ namespace: 'tenant-slug', key: slug, claimId: ulid(), holder: other, leaseMs: 60_000 });
    expect(await directory.createTenant(t, slug, 'Live', NOW)).toBeNull();
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ holder: other });
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ holder: t, state: 'confirmed' });
  });

  it('on: a retry of a deleting tenant re-confirms its lapsed claims, unless the registry has removed it', async () => {
    const directory = await directoryWith('registry');
    const kept = fresh();
    await directory.createTenant(kept.t, kept.slug, 'Kept', NOW);
    await directory.setTenantStatus(kept.t, 'deleting');
    for (const [namespace, key, claimId] of [['tenant-id', kept.t, tenantIdCrossingOf(kept.t)], ['tenant-slug', kept.slug, tenantSlugCrossingOf(kept.t)]] as const) {
      await registry().releaseClaim({ namespace, key, claimId });
    }
    expect(await directory.createTenant(kept.t, kept.slug, 'Kept', NOW)).toBeNull();
    expect(await registry().readClaim('tenant-slug', kept.slug)).toMatchObject({ holder: kept.t, state: 'confirmed' });
    // Not removed in the registry, so it can still be un-deleted, and finds its claims held.
    await directory.setTenantStatus(kept.t, 'active');
    expect(await directory.getTenant(kept.t)).toMatchObject({ status: 'active' });

    // The registry's half committed and the reap here was refused: a retry takes back nothing.
    const gone = fresh();
    await directory.createTenant(gone.t, gone.slug, 'Gone', NOW);
    await directory.setTenantStatus(gone.t, 'deleting');
    await registry().retireTenantClaims({ tenantId: gone.t, slug: gone.slug });
    expect(await directory.createTenant(gone.t, gone.slug, 'Gone', NOW)).toBeNull();
    expect(await registry().readClaim('tenant-slug', gone.slug)).toBeNull();
    expect(await registry().readClaim('tenant-id', gone.t)).toMatchObject({ state: 'tombstone' });
  });

  it('a tombstone on the id stops the confirm: the slug is neither confirmed nor leased again, and a lease of it is released', async () => {
    const port = durableTenantClaims(env)!;
    const { t, slug } = fresh();
    await leaseTenantKeys(port, { tenantId: t, slug, leaseMs: 60_000 });
    // The tenant was removed while its create waited (the registry tombstones the id under the lease's own id).
    await registry().releaseClaim({ ...tenantClaimKeys(t, slug).id, tombstone: true });
    expect(await confirmTenantKeys(port, { tenantId: t, slug })).toEqual({ confirmed: false, refusals: ['tenant-id: superseded'], retired: true });
    expect(await registry().readClaim('tenant-slug', slug)).toBeNull();

    // A tombstone whose lease had already lapsed (the confirm answers `missing`, the re-claim `tombstone`): the same.
    const late = fresh();
    await registry().claim({ namespace: 'tenant-id', key: late.t, claimId: 'removed', holder: late.t, jurisdiction: 'global', leaseMs: 60_000 });
    await registry().releaseClaim({ namespace: 'tenant-id', key: late.t, claimId: 'removed', tombstone: true });
    await registry().claim({ ...tenantClaimKeys(late.t, late.slug).slug, holder: late.t, leaseMs: 60_000 });
    const answered = await confirmTenantKeys(port, { tenantId: late.t, slug: late.slug });
    expect(answered).toMatchObject({ confirmed: false, retired: true });
    expect(await registry().readClaim('tenant-slug', late.slug)).toBeNull();
  });

  it('on: a reap leaves a slug another tenant holds alone, and a removed tenant’s id and slug are not given back by another create', async () => {
    const directory = await directoryWith('registry');
    const { t, slug } = fresh();
    await directory.createTenant(t, slug, 'Reaped', NOW);
    await registry().releaseClaim({ namespace: 'tenant-slug', key: slug, claimId: tenantSlugCrossingOf(t) });
    const other = ulid();
    await registry().claim({ namespace: 'tenant-slug', key: slug, claimId: ulid(), holder: other, leaseMs: 60_000 });
    await directory.setTenantStatus(t, 'deleting');
    await directory.reapTenant(t);
    expect(await registry().readClaim('tenant-slug', slug)).toMatchObject({ holder: other });
    expect(await registry().readClaim('tenant-id', t)).toMatchObject({ state: 'tombstone' });

    // Recreated in another directory (or after this one's row is gone): the id is never reused.
    const elsewhere = await directoryWith('registry');
    await expect(() => elsewhere.createTenant(t, `n-${slug}`, 'Again', NOW)).rejects.toThrow(/never reused/);
    // A new tenant asking for a freed slug: this copy keeps the reaped row, and its slug, until the copy is dropped (C2).
    const freed = fresh();
    await directory.createTenant(freed.t, freed.slug, 'Freed', NOW);
    await directory.setTenantStatus(freed.t, 'deleting');
    await directory.reapTenant(freed.t);
    await expect(() => directory.createTenant(ulid(), freed.slug, 'New', NOW)).rejects.toThrow(/already taken/);
    expect(await registry().readClaim('tenant-slug', freed.slug)).toBeNull();
  });
});
