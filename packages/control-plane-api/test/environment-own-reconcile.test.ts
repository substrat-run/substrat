import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { createControlPlaneApi, DEV_ACTOR_HEADER, reconcileEnvironmentOwnScope, relayConnectionUpsert, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * D-83, #3530 step 6: a hosted scope seals to the keys a reconcile projects into it, so the scope of a
 * named environment given connections of its own is reconciled once its own connection is stored, and
 * is handed that connection's key in place of the tenant's. Held against a real directory, whose
 * `connectionReach` decides which scope may take it; nothing else is reconciled.
 */
describe("a named environment's scope is reconciled when its own connection is stored (#3530 step 6)", () => {
  const SLUG = 'meridian';
  const ENV = 'sandbox';
  let dir: string;
  let host: SqliteScopeHost;
  const actor = platformActorId.parse(ulid());
  const principal = principalId.parse(ulid());
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;
  /** What each reconcile or environment seat the deployment was asked for carried, and which it was. */
  let reconciled: (Parameters<VerticalClient['reconcileInstance']>[0] & { route: 'reconcile' | 'seat'; peerCap?: unknown })[];
  /** What the relay told the caller it stored, as the control plane's `onUpserted` hears it. */
  let upserted: { tenantId: TenantId; ownerScopeId: ScopeId | null }[];

  /** A deployment with no owner of record; `answers` is what its seat says beside `owner: null`. */
  const deployment = (answers: Record<string, unknown> = { sealingKeys: 1, peerCapped: true }) =>
    ({
      reconcileInstance: async (input: Parameters<VerticalClient['reconcileInstance']>[0]) => {
        reconciled.push({ route: 'reconcile', ...input });
        return { owner: null, ...answers };
      },
      seatEnvironment: async (input: Parameters<VerticalClient['seatEnvironment']>[0]) => {
        reconciled.push({ route: 'seat', ...input });
        return { owner: null, ...answers };
      },
      // The install's peers, which bound the environment's (D-83): none here.
      peerGrantsStatus: async () => [],
    }) as unknown as VerticalClient;
  const deps = (answers?: Record<string, unknown>) => ({
    admin: host.admin,
    actor,
    deploymentFor: async () => ({ client: deployment(answers), via: 'bound-version' as const }),
  });

  /** Store a Scrive account through the relay as the control plane wires it: an environment's alone. */
  const store = (s: ScopeId, own: boolean) =>
    relayConnectionUpsert(
      host,
      actor,
      {
        tenantId: t, scopeId: s, provider: 'scrive', label: 'Scrive', secret: { clientId: own ? 'env' : 'prod' },
        grants: [], createdBy: principal, ...(own ? { owner: 'scope' } : {}),
      },
      {
        scopeOwned: {
          proven: true,
          scopeOwnable: () => false,
          environmentOwnable: (p) => p === 'scrive',
          readLandings: async () => {
            throw new Error('Scrive declares no landing');
          },
        },
        onUpserted: ({ tenantId: tenant, ownerScopeId }) => void upserted.push({ tenantId: tenant, ownerScopeId }),
      },
    );

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-environment-own-reconcile-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
    reconciled = [];
    upserted = [];
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    env = scopeId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: 'nordljus', name: 'Nordljus' });
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Meridian', source: 'builtin' });
    // An install as one is provisioned today, and a named environment over a pinned preview forked from it.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    for (const s of [install, env]) await host.admin.activateScope(actor, t, s);
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, 'own-connections');
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("hands the environment's scope its own connection's key, and nothing else is reconciled", async () => {
    const tenants = await store(install, false);
    const own = await store(env, true);
    expect(upserted).toEqual([{ tenantId: t, ownerScopeId: null }, { tenantId: t, ownerScopeId: env }]);

    // The tenant's connection is production's: installs take its key as they did.
    expect(await reconcileEnvironmentOwnScope(deps(), upserted[0]!)).toEqual({ outcome: 'skipped', reason: 'tenant-connection' });
    expect(reconciled).toEqual([]);

    expect(await reconcileEnvironmentOwnScope(deps(), upserted[1]!)).toMatchObject({ outcome: 'reconciled', scopeId: env });
    expect(reconciled).toHaveLength(1);
    // Its peers no further than the install holds them, which is none.
    expect(reconciled[0]).toMatchObject({ route: 'seat', tenantId: t, scopeId: env, peerCap: {} });
    // Its own account's key, in place of the tenant's, and never production's.
    expect((reconciled[0]!.connectionKeys ?? []).map((k) => k.connectionId)).toEqual([own.connectionId]);
    expect(tenants.connectionId).not.toBe(own.connectionId);
  });

  it('is no reconcile when the deployment seated the scope without projecting its keys', async () => {
    await store(env, true);
    await expect(reconcileEnvironmentOwnScope(deps({ peerCapped: true }), upserted[0]!)).rejects.toThrow(/predate an environment's own sealing keys/);
  });

  /** The repair by hand says it too, for the environment's scope alone: an install's missing owner record stays refused. */
  it("the provision route names an environment's scope as one, and never an install's", async () => {
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { [SLUG]: deployment() } });
    for (const s of [install, env]) {
      const res = await api.request(`/tenants/${t}/scopes/${s}/provision`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: actor } });
      expect(res.status).toBe(200);
    }
    expect(reconciled.map((r) => [r.scopeId, r.route])).toEqual([[install, 'reconcile'], [env, 'seat']]);
  });

  it('reconciles no scope that may not use its own connection: an install, or an environment taken back', async () => {
    await store(env, true);
    // An install's scope never holds a connection of this kind; were one named, it is reconciled as before.
    expect(await reconcileEnvironmentOwnScope(deps(), { tenantId: t, ownerScopeId: install })).toEqual({ outcome: 'skipped', reason: 'install' });
    // A scope of another tenant is no scope of this one.
    expect(await reconcileEnvironmentOwnScope(deps(), { tenantId: tenantId.parse(ulid()), ownerScopeId: env })).toEqual({
      outcome: 'skipped',
      reason: 'unknown-scope',
    });
    // Taken back to no effects: its connection stays, and nothing is handed to its scope.
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, 'none');
    expect(await reconcileEnvironmentOwnScope(deps(), { tenantId: t, ownerScopeId: env })).toEqual({ outcome: 'skipped', reason: 'not-own' });
    expect(reconciled).toEqual([]);
  });
});
