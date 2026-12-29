import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { unreachablePlatformScopeStores, type PlatformScopeStores, type VerticalClient } from '@substrat-run/control-plane-api';
import { MCP_RESOURCES_CONFIG_PREFIX, platformActorId, scopeId, tenantId, type StoreDriverRegistration } from '@substrat-run/contracts';
import { owedForTheMarkAlone, ulid } from '@substrat-run/kernel';
import { reapExpiredSnapshot, reapRetainedScope, RetentionErasureOwed, RetentionNeedsCopy } from '../src/worker.js';

/**
 * The sweep's reap of an expired snapshot (#2285): it unroutes the fork before it wipes the fork's
 * stores, and a reap it cannot finish is refused before the unroute, so the fork stays routed.
 */
describe('the sweep unroutes an expired snapshot before its wipe, and only then (#2285)', () => {
  const staff = platformActorId.parse(ulid());
  const graph: StoreDriverRegistration = {
    driver: 'graph',
    isolationBasis: { kind: 'writtenInRepo' },
    dumpPageMaxBytes: 900_000,
  };

  /** An instant the sweep has passed: what an expired fork's `expiresAt` reads (#3314). */
  const lapsed = () => new Date(Date.now() - 60_000).toISOString();

  /**
   * Make a scope's expiry read as passed WITHOUT the write that arms its tenant's alarm. Provisioning
   * a fork with a passed `expiresAt` hands a due `snapshot` row to the tenant's due-work object, whose
   * alarm then runs the real reap on its own, racing the reap under test and still mid-RPC when the
   * file ends (an unhandled `EnvironmentTeardownError`, run 51440825541). The suite calls the reap
   * itself, so the expiry is set in the directory's row and nothing else is armed.
   */
  const lapseExpiry = async (t: string, scope: string) => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(stub, async (_o, state) => {
      state.storage.sql.exec('UPDATE scopes SET expires_at = ? WHERE tenant_id = ? AND scope_id = ?', lapsed(), t, scope);
    });
  };

  /** A routed, expired fork of a source bound to a version that declares one store. */
  const routedFork = async (host: CloudflareScopeHost) => {
    const t = tenantId.parse(ulid());
    const slug = `sweep-${t.slice(-8).toLowerCase()}`;
    await host.admin.createTenant(staff, { id: t, slug, name: 'Sweep Co' });
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version,
      verticalSlug: slug,
      version: '1.0.0',
      manifestDigest: `m-${version}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: `${slug}-v1`,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
      }),
    });
    await host.admin.admitVersion(staff, version);
    const source = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: source, vertical: slug });
    const fork = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: t, scopeId: fork, vertical: slug, forkedFrom: source, forkedAt: new Date().toISOString(),
    });
    await lapseExpiry(t, fork);
    await host.admin.activateScope(staff, t, fork);
    await host.admin.bindScopeVersion(staff, t, fork, version);
    const hostname = `fork-${fork.slice(-8).toLowerCase()}.example`;
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: fork, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, hostname, 'active');
    expect((await host.admin.resolveHostname(hostname))?.scopeId).toBe(fork);
    return { t, fork, hostname };
  };

  /** The store caller: records whether the fork's hostname still resolved when `wipe` ran. */
  const witness = (host: CloudflareScopeHost, hostname: () => string) => {
    const seen: string[] = [];
    const stores: PlatformScopeStores = {
      ...unreachablePlatformScopeStores(),
      fenceStores: async () => {
        seen.push((await host.admin.resolveHostname(hostname()))?.scopeId ?? 'unrouted');
      },
    };
    return { stores, seen };
  };

  /** The backup store (K-84): which scope's copies were given an end, and what the directory said of it then. */
  const endsOf = (host: CloudflareScopeHost) => {
    const ended: { scopeId: string; status: string | undefined }[] = [];
    const backups = {
      endAll: async (at: { tenantId: string; scopeId: string }) => {
        const row = await host.admin.getScopeRecord(staff, tenantId.parse(at.tenantId), scopeId.parse(at.scopeId));
        ended.push({ scopeId: at.scopeId, status: row?.status });
      },
      list: async () => [],
      get: async () => null,
    };
    return { backups, ended };
  };

  it('a retention reap fences the stores of an archived scope, and the scope ends reaped (D-71)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    // The router serves only an active scope, so nothing routes to it from here.
    expect(await host.admin.resolveHostname(hostname)).toBeUndefined();
    const { stores, seen } = witness(host, () => hostname);
    const { backups, ended } = endsOf(host);
    await reapRetainedScope({ host, stores, drivers: [graph], backups }, t, scope);
    expect(seen).toEqual(['unrouted']);
    // Before the scope is marked, and once more after, for a backup still being taken.
    expect(ended).toEqual([{ scopeId: scope, status: 'archived' }, { scopeId: scope, status: 'reaped' }]);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('reaped');
  });

  it('a retention reap waits while an erasure is owed at the scope, touching nothing, and goes ahead once it is done', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    const subject = ulid();
    await host.admin.holdOwedErasure!(staff, t, scope, subject, null);
    const { stores, seen } = witness(host, () => hostname);
    const { backups, ended } = endsOf(host);
    const refused = await reapRetainedScope({ host, stores, drivers: [graph], backups }, t, scope).then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(RetentionErasureOwed);
    // Names the scope and the count, never the person.
    expect((refused as Error).message).toMatch(new RegExp(`scope ${scope} is past its retention but 1 subject erasure is still owed`));
    expect((refused as Error).message).not.toContain(subject);
    // Nothing fenced, no copy given an end, not marked: the scope is as it was.
    expect([seen, ended, await host.admin.scopeStoresFencedAt(staff, t, scope)]).toEqual([[], [], null]);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('archived');
    // Once the erasure is done, the next try reaps it.
    await host.admin.recordOwedErasure!(staff, t, scope, subject, { outcome: 'done' });
    await reapRetainedScope({ host, stores, drivers: [graph], backups }, t, scope);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('reaped');
  });

  // The reap is what clears or names the records such a row waits for.
  it('a retention reap goes ahead where an erasure is owed for nothing but the sign-in mark', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    const subject = ulid();
    await host.admin.holdOwedErasure!(staff, t, scope, subject, null);
    const reason = "502: the sign-in records are not marked erased yet in 'old' (no-answer)";
    expect(owedForTheMarkAlone(reason)).toBe(true);
    await host.admin.recordOwedErasure!(staff, t, scope, subject, { outcome: 'owed', reason, actors: null });
    const { stores } = witness(host, () => hostname);
    await reapRetainedScope({ host, stores, drivers: [graph], backups: endsOf(host).backups }, t, scope);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('reaped');
  });

  it('a retention reap of an app waits for a whole copy taken since its archive, and takes none itself', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `keep-${t.slice(-8).toLowerCase()}`, name: 'Keep Co' });
    const app = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: app });
    await host.admin.activateScope(staff, t, app);
    await host.admin.archiveScope(staff, t, app);
    const archivedAt = (await host.admin.getScopeRecord(staff, t, app))!.archivedAt!;
    let copies: { capturedAt: string; erasureEpoch?: number }[] = [];
    const taken: string[] = [];
    const backups = {
      endAll: async () => undefined,
      list: async () => copies,
      get: async () => ({ entries: 0 }) as never,
      begin: () => { taken.push('begin'); throw new Error('a retention reap takes no copy'); },
    };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];

    await expect(reapRetainedScope(deps, t, app)).rejects.toThrow(/no whole copy has been taken since it was archived and since the last erasure in it, so it was NOT reaped/);
    copies = [{ capturedAt: new Date(Date.parse(archivedAt) - 1000).toISOString(), erasureEpoch: 0 }];
    await expect(reapRetainedScope(deps, t, app)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('archived');
    expect(taken).toEqual([]);

    // No store at all is a refusal of its own: a window is not the approval a skipped copy needs.
    const unstored = reapRetainedScope({ ...deps, backups: undefined }, t, app);
    await expect(unstored).rejects.toMatchObject({ reason: 'no_store', message: expect.stringMatching(/no backup store.*NOT reaped.*backup=false/) });
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('archived');

    // A copy after the archive counts only at the epoch the scope is at now: one without the field, or from another epoch, does not.
    const after = new Date(Date.parse(archivedAt) + 1000).toISOString();
    for (const copy of [{ capturedAt: after }, { capturedAt: after, erasureEpoch: 1 }]) {
      copies = [copy];
      await expect(reapRetainedScope(deps, t, app), JSON.stringify(copy)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    }
    copies = [{ capturedAt: after, erasureEpoch: 0 }];
    await reapRetainedScope(deps, t, app);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('reaped');
  });

  it('a retention reap stops when an erasure lands after its copy check, before anything is wiped', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `race-${t.slice(-8).toLowerCase()}`, name: 'Race Co' });
    const app = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: app });
    await host.admin.activateScope(staff, t, app);
    await host.admin.archiveScope(staff, t, app);
    const archivedAt = (await host.admin.getScopeRecord(staff, t, app))!.archivedAt!;
    let bump = true;
    const backups = {
      endAll: async () => undefined,
      // The copy is read once the epoch has been; an erasure lands then.
      list: async () => {
        if (bump) { bump = false; await host.admin.bumpScopeErasureEpoch(staff, t, app); }
        return [{ capturedAt: new Date(Date.parse(archivedAt) + 1000).toISOString(), erasureEpoch: 0 }];
      },
      get: async () => ({ entries: 0 }) as never,
    };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];
    await expect(reapRetainedScope(deps, t, app)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('archived');
  });

  it('an erasure at a parent after the copy check stops the family before any child is reaped', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `fam-${t.slice(-8).toLowerCase()}`, name: 'Family Co' });
    const parent = scopeId.parse(ulid());
    const child = scopeId.parse(ulid());
    for (const s of [parent, child]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s });
      await host.admin.activateScope(staff, t, s);
    }
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET parent_scope_id = ?, scope_type = 'child' WHERE scope_id = ?", parent, child);
    });
    await host.admin.archiveScope(staff, t, parent);
    let bump = true;
    const backups = {
      endAll: async () => undefined,
      // The last scope checked is the parent; an erasure lands at it once its copy has been read.
      list: async (at: { scopeId: string }) => {
        if (at.scopeId === parent && bump) { bump = false; await host.admin.bumpScopeErasureEpoch(staff, t, parent); }
        return [{ capturedAt: '9999-01-01T00:00:00.000Z', erasureEpoch: 0 }];
      },
      get: async () => ({ entries: 0 }) as never,
    };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];
    await expect(reapRetainedScope(deps, t, parent)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    expect((await host.admin.getScopeRecord(staff, t, child))?.status).not.toBe('reaped');
  });

  it('a copy with an end of its own is not the whole copy a retention reap needs, unless an earlier try of the reap marked the scope', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `end-${t.slice(-8).toLowerCase()}`, name: 'End Co' });
    const app = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: app });
    await host.admin.activateScope(staff, t, app);
    await host.admin.archiveScope(staff, t, app);
    const ended = [{ erasureEpoch: 0, capturedAt: new Date(Date.now() + 1000).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() }];
    const backups = { endAll: async () => undefined, list: async () => ended, get: async () => ({ entries: 0 }) as never };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];
    // Taken after the archive, but ended by an earlier reap that failed before its wipe: the copy would be deleted a day on.
    await expect(reapRetainedScope(deps, t, app)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('archived');
    // An earlier try that marked the scope ended its copies first, and may have wiped the rest: that copy stands.
    await host.admin.markScopeStoresFenced(staff, t, app);
    await reapRetainedScope(deps, t, app);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('reaped');
  });

  it('a copy the backup window would delete before the reap\'s 30 days are out is not the copy a retention reap needs', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `win-${t.slice(-8).toLowerCase()}`, name: 'Window Co' });
    const app = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: app });
    await host.admin.activateScope(staff, t, app);
    await host.admin.archiveScope(staff, t, app);
    const backups = { endAll: async () => undefined, list: async () => [{ capturedAt: new Date(Date.now() + 1000).toISOString(), erasureEpoch: 0 }], get: async () => ({ entries: 0 }) as never };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];
    // The age prune deletes it at 10 days, so the 30 days a reap gives it would not be had.
    // With the window under the reap's 30 days no copy can count, and staff are told that reason in those words.
    const short = reapRetainedScope({ ...deps, scopeBackupDays: 10 } as never, t, app);
    await expect(short).rejects.toBeInstanceOf(RetentionNeedsCopy);
    await expect(short).rejects.toThrow(/copies are kept 10 days \(SCOPE_BACKUP_RETENTION_DAYS\) and 30 are needed.*until that setting is 30 or more, or unset/);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('archived');
    await reapRetainedScope({ ...deps, scopeBackupDays: 31 } as never, t, app);
    expect((await host.admin.getScopeRecord(staff, t, app))?.status).toBe('reaped');
  });

  it('a retention reap of an app and its child checks every copy first, so the child is not reaped while the parent waits', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `fam-${t.slice(-8).toLowerCase()}`, name: 'Family Co' });
    const parent = scopeId.parse(ulid());
    const child = scopeId.parse(ulid());
    for (const s of [parent, child]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s });
      await host.admin.activateScope(staff, t, s);
    }
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET parent_scope_id = ?, scope_type = 'child' WHERE scope_id = ?", parent, child);
    });
    await host.admin.archiveScope(staff, t, parent);
    const held = new Set<string>([child]);
    const backups = {
      endAll: async () => undefined,
      list: async (at: { scopeId: string }) => (held.has(at.scopeId) ? [{ capturedAt: '9999-01-01T00:00:00.000Z', erasureEpoch: 0 }] : []),
      get: async () => ({ entries: 0 }) as never,
    };
    const deps = { host, stores: unreachablePlatformScopeStores(), drivers: [graph], backups } as unknown as Parameters<typeof reapRetainedScope>[0];
    await expect(reapRetainedScope(deps, t, parent)).rejects.toBeInstanceOf(RetentionNeedsCopy);
    expect((await host.admin.getScopeRecord(staff, t, child))?.status).toBe('archived');
    held.add(parent);
    await reapRetainedScope(deps, t, parent);
    expect((await host.admin.getScopeRecord(staff, t, child))?.status).toBe('reaped');
    expect((await host.admin.getScopeRecord(staff, t, parent))?.status).toBe('reaped');
  });

  it('a retention reap marks the scope before its fence, and one whose fence fails cannot be unarchived (D-71)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    const stores: PlatformScopeStores = {
      ...unreachablePlatformScopeStores(),
      fenceStores: async () => {
        expect(await host.admin.scopeStoresFencedAt(staff, t, scope)).not.toBeNull();
        throw new Error('the fence could not run');
      },
    };
    await expect(reapRetainedScope({ host, stores, drivers: [graph] }, t, scope)).rejects.toThrow(/fence could not run/);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('archived');
    await expect(host.admin.unarchiveScope(staff, t, scope)).rejects.toThrow(/new scope/);
  });

  it('the tenant sweep reap of a scope whose tenant was un-deleted after the archive fences nothing, and the scope stays (D-71)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.setTenantStatus(staff, t, 'deleting');
    // The tenant sweep archived the scope, then an operator un-deleted the tenant before its reap.
    await host.admin.archiveScope(staff, t, scope);
    await host.admin.setTenantStatus(staff, t, 'active');
    const { stores, seen } = witness(host, () => hostname);
    await expect(reapRetainedScope({ host, stores, drivers: [graph] }, t, scope, { whileTenantDeleting: true })).rejects.toThrow(/no longer deleting/);
    expect(seen).toEqual([]);
    expect(await host.admin.scopeStoresFencedAt(staff, t, scope)).toBeNull();
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('archived');
  });

  // #3261, D-72: a managed tenant's scope takes its client and place at its manager's auth-servers with it.
  it("a retention reap removes the scope's managed sign-in before it reaps, and a failure leaves the scope archived", async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    const { stores, seen } = witness(host, () => hostname);
    const failing = async (_t: unknown, _s: unknown, commit: () => Promise<void>) => {
      await commit();
      throw new Error("the manager's auth-server is unreachable");
    };
    await expect(reapRetainedScope({ host, stores, drivers: [graph], removeManagedSignIn: failing }, t, scope)).rejects.toThrow(/unreachable/);
    // Nothing wiped: the store fence never ran. The reap is committed (marked), so no unarchive
    // can land under the half-done removal, and the next pass finishes it.
    expect(seen).toEqual([]);
    expect(await host.admin.scopeStoresFencedAt(staff, t, scope)).not.toBeNull();
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('archived');

    const order: string[] = [];
    const ordered: PlatformScopeStores = { ...stores, fenceStores: async () => void order.push('fence') };
    await reapRetainedScope({ host, stores: ordered, drivers: [graph], removeManagedSignIn: async (_t, _s, commit) => { await commit(); order.push('sign-in'); } }, t, scope);
    expect(order).toEqual(['sign-in', 'fence']);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('reaped');
  });

  it("a retention reap deletes the scope's studio workspace last, and keeps that of one restored since (D-94)", async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `ws-${t.toLowerCase()}`, name: 'Workspace Co' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: null });
    await host.admin.activateScope(staff, t, s);
    await host.admin.admitStudioBuilder!(staff, { tenantId: t, scopeId: s, vertical: 'shop', versionId: 'v1', issuer: 'https://login.example.test', sub: 'person-1' });
    const removed: string[] = [];
    let building = false;
    const deps = {
      host, stores: unreachablePlatformScopeStores(), drivers: [],
      // A whole copy since the archive stands (nothing ever ran in it, so an empty one is the whole).
      backups: { endAll: async () => undefined, list: async () => [{ capturedAt: '9999-01-01T00:00:00.000Z', erasureEpoch: 0 }] as never, get: async () => ({ entries: 0 }) as never },
      sourceBuilds: {
        scopeWorkspace: {
          assertIdle: async () => { if (building) throw new Error('a build is running'); },
          remove: async (_t: string, scope: string) => { removed.push(scope); },
        },
      },
    };
    await expect(reapRetainedScope(deps, t, s)).rejects.toThrow(/not archived/);
    expect(removed).toEqual([]);
    await host.admin.archiveScope(staff, t, s);
    building = true;
    await expect(reapRetainedScope(deps, t, s)).rejects.toThrow(/a build is running/);
    // Refused before the claim and the mark, so the scope is whole.
    expect(await host.admin.scopeStoresFencedAt(staff, t, s)).toBeNull();
    building = false;
    await reapRetainedScope(deps, t, s);
    expect(removed).toEqual([s]);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('reaped');
  });

  it('a retention reap of a scope unarchived since the sweep chose it keeps its managed sign-in', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    await host.admin.unarchiveScope(staff, t, scope);
    const { stores } = witness(host, () => hostname);
    const removed: string[] = [];
    // No store to fence, so the commit the removal is handed is what refuses it, before any issuer is asked.
    await expect(
      reapRetainedScope({ host, stores, drivers: [], removeManagedSignIn: async (_t, s, commit) => { await commit(); removed.push(s); } }, t, scope),
    ).rejects.toThrow(/not archived/);
    expect(removed).toEqual([]);
  });

  it('a retention reap that finds the scope unarchived since the sweep chose it fences nothing (D-71)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    await host.admin.unarchiveScope(staff, t, scope);
    const { stores, seen } = witness(host, () => hostname);
    await expect(reapRetainedScope({ host, stores, drivers: [graph] }, t, scope)).rejects.toThrow(/not archived/);
    expect(seen).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('active');
  });

  it('a scope archived after the retention cutoff is refused at the durable fence', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    const { stores, seen } = witness(host, () => hostname);

    await expect(reapRetainedScope({ host, stores, drivers: [graph] }, t, scope, { archivedBy: lapsed() }))
      .rejects.toThrow(/has not passed its archive retention/);
    expect(seen).toEqual([]);
    expect(await host.admin.scopeStoresFencedAt(staff, t, scope)).toBeNull();
  });

  it('a retention reap refused by a copy move in flight fences nothing, since a fence cannot be undone (D-71)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    await host.admin.archiveScope(staff, t, scope);
    await host.admin.recordScopeScriptCopy(staff, t, scope, `copy-${scope.toLowerCase()}`, ulid(), { role: 'destination' });
    const { stores, seen } = witness(host, () => hostname);
    await expect(reapRetainedScope({ host, stores, drivers: [graph], resolveRef: async () => undefined }, t, scope)).rejects.toMatchObject({ status: 412 });
    expect(seen).toEqual([]);
    expect((await host.admin.listHostnames(staff, { tenantId: t, scopeId: scope })).map((h) => h.hostname)).toEqual([hostname]);
  });

  it('a retention reap releases the names and the custom domain at Cloudflare; one that cannot is finished by the retry', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: scope, hostname } = await routedFork(host);
    const custom = `custom-${hostname}`;
    await host.admin.bindHostname(staff, { hostname: custom, tenantId: t, scopeId: scope, surface: 'app', region: null, canonical: false });
    await host.admin.setHostnameIssuance(staff, custom, { status: 'active', customHostnameId: 'cf-1', validationRecords: [] });
    await host.admin.archiveScope(staff, t, scope);
    const { stores } = witness(host, () => hostname);
    const removed: string[] = [];
    let down = true;
    const provisioner = { remove: async (id: string) => { if (down) throw new Error('cloudflare is down'); removed.push(id); } };
    const { backups, ended } = endsOf(host);
    const deps = { host, stores, drivers: [graph], provisioner, backups };
    const bound = async () => await host.admin.listHostnames(staff, { tenantId: t, scopeId: scope });

    await expect(reapRetainedScope(deps, t, scope)).rejects.toThrow(/could not be released: cloudflare is down/);
    // Not reaped, and the row that names the object is kept: the retry has something to finish.
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('archived');
    expect((await bound()).find((h) => h.hostname === custom)?.customHostnameId).toBe('cf-1');
    // The backups end after the names go, so this try ended none (K-84).
    expect(ended).toEqual([]);

    down = false;
    await reapRetainedScope(deps, t, scope);
    expect(removed).toEqual(['cf-1']);
    expect(ended.map((e) => e.status)).toEqual(['archived', 'reaped']);
    expect(await bound()).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, t, scope))?.status).toBe('reaped');
  });

  it('the wipe sees no route, and the fork is gone after', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork, hostname } = await routedFork(host);
    const { stores, seen } = witness(host, () => hostname);
    const { backups, ended } = endsOf(host);
    // K-84: a bucket that cannot be written keeps the row, so the next pass finds the fork again.
    const down = { endAll: async () => { throw new Error('bucket unavailable'); }, list: async () => [], get: async () => null };
    await expect(reapExpiredSnapshot({ host, stores, issuerClient: async () => undefined, drivers: [graph], backups: down }, t, fork)).rejects.toThrow(/bucket unavailable/);
    await reapExpiredSnapshot({ host, stores, issuerClient: async () => undefined, drivers: [graph], backups }, t, fork);
    expect(seen).toEqual(['unrouted', 'unrouted']);
    expect(ended).toEqual([{ scopeId: fork, status: expect.any(String) }, { scopeId: fork, status: undefined }]);
    expect(await host.admin.resolveHostname(hostname)).toBeUndefined();
    expect(await host.admin.getScopeRecord(staff, t, fork)).toBeUndefined();
  });

  it('an unroute that fails keeps an expired preview signing in: its clients and MCP registration go only after (#1704)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork: source } = await routedFork(host);
    const record = (await host.admin.getScopeRecord(staff, t, source))!;
    if (!(await host.admin.listVerticals(staff)).some((v) => v.slug === 'auth-server')) {
      await host.admin.registerVertical(staff, { slug: 'auth-server', name: 'Auth', source: 'builtin', ownerTenant: null, provides: ['oidc-issuer'] });
    }
    const issuer = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: issuer, vertical: 'auth-server' });
    await host.admin.activateScope(staff, t, issuer);
    const pr = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: t, scopeId: pr, vertical: record.vertical!, kind: 'preview', slug: `${record.vertical}--pr-3`,
      forkedFrom: source, forkedAt: new Date().toISOString(),
    });
    await lapseExpiry(t, pr);
    await host.admin.activateScope(staff, t, pr);
    const hostname = `pr-${pr.slice(-8).toLowerCase()}.example`;
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: pr, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, hostname, 'active');
    const retired: string[] = [];
    const cleared: string[] = [];
    const issuerClient = async () => ({
      retirePreviewClients: async ({ previewScopeId }: { previewScopeId: string }) => {
        retired.push(previewScopeId);
        return { deleted: [] };
      },
      configureInstance: async ({ entries }: { entries: Array<{ key: string; value: string }> }) => {
        cleared.push(...entries.filter((e) => e.value === '').map((e) => e.key));
      },
    }) as unknown as VerticalClient;
    const failingUnbind = new Proxy(host.admin, {
      get: (target, key, receiver) => key === 'unbindHostname'
        ? async () => { throw new Error('unbind failed'); }
        : Reflect.get(target, key, receiver),
    });
    const { stores } = witness(host, () => hostname);
    const failed = await reapExpiredSnapshot({
      host: { admin: failingUnbind, deleteSnapshot: (a, tt, s) => host.deleteSnapshot(a, tt, s) },
      stores, issuerClient, drivers: [],
    }, t, pr).then(() => undefined, (e: unknown) => e);
    expect(failed).toBeInstanceOf(Error);
    expect(retired).toEqual([]);
    expect(cleared).toEqual([]);
    expect((await host.admin.resolveHostname(hostname))?.scopeId).toBe(pr);
    // The twin: once the unroute succeeds, the clients and the registration go, and so does the preview.
    await reapExpiredSnapshot({ host, stores, issuerClient, drivers: [] }, t, pr);
    expect(retired).toEqual([pr]);
    expect(cleared).toEqual([`${MCP_RESOURCES_CONFIG_PREFIX}${pr}`]);
    expect(await host.admin.resolveHostname(hostname)).toBeUndefined();
  });

  it('a fork pinned after the sweep listed it is refused before the unroute, and keeps its route and its pin (#3314)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork, hostname } = await routedFork(host);
    // The sweep listed it expired; staff pin it before the reap gets to it.
    await host.admin.setScopeExpiresAt(staff, t, fork, null);
    const { stores, seen } = witness(host, () => hostname);
    const refused = await reapExpiredSnapshot({ host, stores, issuerClient: async () => undefined, drivers: [graph] }, t, fork)
      .then(() => undefined, (e: unknown) => e as { status?: number; message?: string });
    expect(refused?.status).toBe(412);
    expect(refused?.message).toMatch(/no longer due/);
    expect(seen).toEqual([]);
    expect((await host.admin.resolveHostname(hostname))?.scopeId).toBe(fork);
    expect((await host.admin.getScopeRecord(staff, t, fork))?.expiresAt).toBeNull();
  });

  it('a reap refused by a copy move in flight keeps the fork routed, and wipes nothing', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const { t, fork, hostname } = await routedFork(host);
    await host.admin.recordScopeScriptCopy(staff, t, fork, `copy-${fork.toLowerCase()}`, ulid(), { role: 'destination' });
    const { stores, seen } = witness(host, () => hostname);
    const refused = await reapExpiredSnapshot({
      host, stores, issuerClient: async () => undefined, drivers: [graph], resolveRef: async () => undefined,
    }, t, fork).then(() => undefined, (e: unknown) => e as { status?: number });
    expect(refused?.status).toBe(412);
    expect(seen).toEqual([]);
    expect((await host.admin.resolveHostname(hostname))?.scopeId).toBe(fork);
  });
});
