import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, wholeCopySinceArchive, type VerticalClient } from '../src/index.js';
import { heldVersion } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * A load that will owe an erasure moves the scope's erasure epoch BEFORE it loads, so a copy read earlier stops counting
 * and a refused move stops the restore with nothing loaded. A deployment that serves between its load and the erasures
 * (an older one) moves it again once they are done, and when they are not, owes them in the directory instead.
 */
describe('a restore moves the erasure epoch around a load that owes erasures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'restore-epoch-door-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const world = async (deployment: (epoch: () => Promise<number>) => Partial<VerticalClient>, erased: boolean) => {
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const slug = `epoch-${ulid().toLowerCase()}`;
    const versionId = ulid();
    await host.admin.createTenant(staff, { id: t, slug: `co-${t.toLowerCase()}`, name: 'Epoch' });
    await host.admin.registerVertical(staff, { slug, name: 'Epoch', source: 'cli', ownerTenant: t });
    await host.admin.publishVersion(staff, await heldVersion({
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-${versionId.toLowerCase()}`,
    }));
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    await host.admin.activateScope(staff, t, s);
    const dump = await host.admin.exportScope(staff, t, s);
    const who = ulid();
    if (erased) await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(who));
    const epoch = () => host.admin.scopeErasureEpoch(staff, t, s);
    const door = { ...NO_SERVICE_ACCOUNTS, loadMarker: async () => ({ loadStamp: null, revision: null }), ...deployment(epoch) } as unknown as VerticalClient;
    const api = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalVersion: async (v: string, id: string) => (v === slug && id === versionId ? door : undefined),
      resolveVerticalRef: async () => door,
    });
    const restore = () => api.request(`/tenants/${t}/scopes/${s}/restore`, {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, body: JSON.stringify(dump),
    });
    return { host, staff, t, s, who, epoch, restore };
  };

  it('moves it once, before the load, for a deployment that holds reads until it has erased again', async () => {
    const seen: number[] = [];
    const w = await world((epoch) => ({
      restoreScope: async (_t: string, _s: string, tables: unknown[], opts?: { owedErasures?: readonly string[] }) => {
        seen.push(await epoch());
        return { tables: tables.length, erasuresOwed: opts?.owedErasures?.length ?? 0 };
      },
    }), true);
    const before = await w.epoch();
    expect((await w.restore()).status).toBe(200);
    // Once for the control plane's own copy of the scope, once for the deployment's: each before its load.
    expect(seen).toEqual([before + 2]);
    expect(await w.epoch()).toBe(before + 2);
    await w.host.close();
  });

  it('moves it again once the erasures are done on a deployment that served in between, and owes them when they are not', async () => {
    let failing = false;
    const seen: number[] = [];
    // A copy read in the window, as `takeBackup` stamps it: with the epoch the scope is at then.
    const windowCopies: { capturedAt: string; erasureEpoch: number }[] = [];
    const w = await world((epoch) => ({
      restoreScope: async (_t: string, _s: string, tables: unknown[]) => ({ tables: tables.length }),
      redactSubject: async () => {
        seen.push(await epoch());
        if (!failing) windowCopies.push({ capturedAt: '2999-01-01T00:00:00.000Z', erasureEpoch: await epoch() });
        if (failing) throw new Error('refused');
        return { events: 1, intents: 0, jobRuns: 0, idempotencyResults: 0, vertical: { verticalRows: [], hookRows: [] } } as never;
      },
    }), true);
    const before = await w.epoch();
    expect((await w.restore()).status).toBe(200);
    expect(seen).toEqual([before + 2]);
    expect(await w.epoch()).toBe(before + 3);
    // The copy read in the window carries an epoch the scope has left, so it does not count; one read after does.
    const store = (copies: typeof windowCopies) => ({ list: async () => copies as never, get: async () => ({ entries: 0 }) as never });
    const archived = { id: w.s, archivedAt: '2000-01-01T00:00:00.000Z', verticalVersionId: null };
    expect(await wholeCopySinceArchive(store(windowCopies), w.t, archived, undefined, false, undefined, await w.epoch())).toBeNull();
    const after = [...windowCopies, { capturedAt: '2999-01-02T00:00:00.000Z', erasureEpoch: await w.epoch() }];
    expect((await wholeCopySinceArchive(store(after), w.t, archived, undefined, false, undefined, await w.epoch()))?.capturedAt).toBe('2999-01-02T00:00:00.000Z');

    // Not done: no second move; the subject is owed in the directory, which the retention reap refuses on.
    failing = true;
    expect((await w.restore()).status).toBe(200);
    expect(await w.epoch()).toBe(before + 5);
    expect((await w.host.admin.owedErasures!(w.staff, w.t)).erasures).toMatchObject([{ scopeId: w.s, subjectId: w.who }]);
    await w.host.close();
  });

  it('refuses the restore before anything loads when the move is refused, and moves nothing when no erasure is owed', async () => {
    let loads = 0;
    const w = await world(() => ({ restoreScope: async (_t: string, _s: string, tables: unknown[]) => (loads++, { tables: tables.length, erasuresOwed: 0 }) }), true);
    const directory = (w.host as unknown as { directory: { exec(sql: string): void } }).directory;
    directory.exec("CREATE TRIGGER stop_bump BEFORE UPDATE OF erasure_epoch ON scopes BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    const res = await w.restore();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(loads).toBe(0);
    directory.exec('DROP TRIGGER stop_bump');
    await w.host.close();

    const clean = await world(() => ({ restoreScope: async (_t: string, _s: string, tables: unknown[]) => ({ tables: tables.length, erasuresOwed: 0 }) }), false);
    const before = await clean.epoch();
    expect((await clean.restore()).status).toBe(200);
    expect(await clean.epoch()).toBe(before);
    await clean.host.close();
  });
});
