import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeBackup, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  createR2BackupStore,
  DELETED_SCOPE_BACKUP_TTL_MS,
  DEV_ACTOR_HEADER,
  pruneEndedScopeBackups,
  removeScopeEndingBackups,
  UNSAFE_devPlatformActorAuth,
  wholeCopySinceArchive,
  type VerticalClient,
} from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * K-84: no backup of a deleted app is kept for good. Every door that ends a scope gives the copies it
 * has an end, 30 days on, and touches no other scope's.
 */
describe('the backups of a deleted app end 30 days after the delete (K-84)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** What the bucket refuses to write; each test starts with nothing refused. */
  let refuses: (key: string) => boolean = () => false;
  /** Whether a custom domain's object can be removed, and the ones that were. */
  let edgeDown = false;
  const removedAtEdge: string[] = [];
  const { bucket } = fakeBucket(2, { failOn: (key) => refuses(key) });
  const store = createR2BackupStore(bucket);
  const data = new Map<string, ScopeDumpTable[]>();
  /** Runs once a copy has been read, before it is stored. */
  let onRead: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-deleted-backups-'));
    host = new SqliteScopeHost({ dir });
    const vertical = {
      exportScope: async (s: string) => {
        const tables = data.get(s) ?? [];
        await onRead();
        return tables;
      },
      deleteScope: async ({ scopeId: s }: { scopeId: string }) => void data.delete(s),
    } as unknown as VerticalClient;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': vertical },
      scopeBackups: store,
      provisionHostname: {
        create: async () => ({ customHostnameId: 'unused', status: 'verifying', validationRecords: [] }),
        check: async () => ({ customHostnameId: 'unused', status: 'verifying', validationRecords: [] }),
        remove: async (id) => {
          if (edgeDown) throw new Error('edge unavailable');
          removedAtEdge.push(id);
        },
      },
    });
    await host.admin.registerVertical(staff, { slug: 'demo-vert', name: 'Demo', source: 'builtin' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    refuses = () => false;
    edgeDown = false;
    onRead = async () => undefined;
  });

  const call = (path: string, method: string, body?: object) =>
    app.request(path, { method, headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) });
  const list = (t: TenantId, s: ScopeId) => store.list({ tenantId: t, scopeId: s });
  const team = async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
    return t;
  };
  const install = async (t: TenantId, as: Partial<Parameters<SqliteScopeHost['provisionScope']>[1]> = {}) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert', ...as });
    await host.admin.activateScope(staff, t, s);
    data.set(s, [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['hello']] }]);
    return s;
  };
  /** A backup a person takes: it has no end. */
  const backUp = async (t: TenantId, s: ScopeId) => {
    const res = await call(`/tenants/${t}/scopes/${s}/backups`, 'POST');
    expect(res.status).toBe(201);
    return (await res.json()) as ScopeBackup;
  };
  const expectEnded = (copies: ScopeBackup[], count: number) => {
    expect(copies).toHaveLength(count);
    for (const copy of copies) {
      expect(Math.abs(Date.parse(copy.expiresAt!) - Date.now() - DELETED_SCOPE_BACKUP_TTL_MS)).toBeLessThan(60_000);
    }
  };

  it("stamps a copy with the scope's erasure epoch, read before its first page, and a later erasure leaves it out of the count", async () => {
    const t = await team();
    const s = await install(t);
    await host.admin.archiveScope(staff, t, s);
    const archived = await host.admin.getScopeRecord(staff, t, s);
    const at0 = await host.admin.scopeErasureEpoch(staff, t, s);
    // An erasure that lands while the copy is being read: the copy keeps the epoch from before it.
    onRead = async () => void (await host.admin.bumpScopeErasureEpoch(staff, t, s));
    const copy = await backUp(t, s);
    onRead = async () => undefined;
    expect(copy.erasureEpoch).toBe(at0);
    expect((await list(t, s))[0]!.erasureEpoch).toBe(at0);
    const counted = (epoch: number) => wholeCopySinceArchive(store, t, archived!, undefined, false, undefined, epoch);
    // The copy is whole and after the archive, yet an erasure came after the epoch it carries.
    expect(await counted(at0 + 1)).toBeNull();
    expect((await counted(at0))?.capturedAt).toBe(copy.capturedAt);
    // A copy taken after the erasure carries the new epoch and counts at it.
    const later = await backUp(t, s);
    expect(later.erasureEpoch).toBe(at0 + 1);
    expect((await counted(at0 + 1))?.capturedAt).toBe(later.capturedAt);
    expect(await counted(at0 + 2)).toBeNull();
  });

  it("a reap on the copy job reuses a copy taken since the archive only while no erasure has come after it", async () => {
    const t = await team();
    const kept = await install(t);
    const stale = await install(t);
    for (const s of [kept, stale]) {
      await host.admin.archiveScope(staff, t, s);
      await backUp(t, s);
    }
    await host.admin.bumpScopeErasureEpoch(staff, t, stale);
    for (const s of [kept, stale]) {
      expect((await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { copyAs: 'job' })).status).toBe(200);
    }
    // The copy that nothing came after is the reap's own backup; the one an erasure outdated is not, so a new one was taken.
    expect(await list(t, kept)).toHaveLength(1);
    const copies = await list(t, stale);
    expect(copies).toHaveLength(2);
    expect(copies.map((b) => b.erasureEpoch).sort()).toEqual([0, 1]);
  });

  it('keeps them for 30 days', () => expect(DELETED_SCOPE_BACKUP_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000));

  const forkOf = (source: ScopeId) => ({ forkedFrom: source, forkedAt: new Date().toISOString() });
  /** Each door: which scope it ends, how, and how many copies that scope then has (a reap adds its own). */
  const doors: { door: string; copies: number; end: (t: TenantId, source: ScopeId) => Promise<{ s: ScopeId; run: () => Promise<Response> }> }[] = [
    {
      door: "an install's reap, its own copy included",
      copies: 2,
      end: async (t) => {
        const s = await install(t);
        return { s, run: async () => {
          await host.admin.archiveScope(staff, t, s);
          return call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: true });
        } };
      },
    },
    {
      door: "a fork's delete",
      copies: 1,
      end: async (t, source) => {
        const s = await install(t, forkOf(source));
        return { s, run: async () => call(`/tenants/${t}/scopes/${s}`, 'DELETE') };
      },
    },
    {
      door: "a preview's delete",
      copies: 1,
      end: async (t, source) => {
        await host.admin.registerVertical(staff, { slug: 'own-app', name: 'Own app', source: 'cli', ownerTenant: t });
        const s = await install(t, { ...forkOf(source), vertical: 'own-app', kind: 'preview', slug: 'own-app--pr-7' });
        return { s, run: async () => call('/verticals/own-app/previews/pr-7', 'DELETE') };
      },
    },
  ];
  it.each(doors)('$door ends its copies, and no copy of another install', async ({ copies, end }) => {
    const t = await team();
    const other = await install(t);
    await backUp(t, other);
    const { s, run } = await end(t, other);
    await backUp(t, s);
    const res = await run();
    expect(res.status, await res.clone().text()).toBe(200);
    expectEnded(await list(t, s), copies);
    expect((await list(t, other)).map((b) => b.expiresAt)).toEqual([undefined]);

    // At the end the pass deletes them, and the other install's copy is still whole.
    await pruneEndedScopeBackups(bucket, { now: () => new Date(Date.now() + DELETED_SCOPE_BACKUP_TTL_MS + 60_000) });
    expect(await list(t, s)).toEqual([]);
    const [kept] = await list(t, other);
    expect((await (await store.get(kept!))!.entry(0)).tables.find((x) => x.name === 'notes')!.rows).toEqual([['hello']]);
  });

  it("a tenant's reap ends the copies of every scope it had, and no other tenant's", async () => {
    const [t, neighbour] = [await team(), await team()];
    const scopes = [await install(t), await install(t)];
    const other = await install(neighbour);
    for (const s of scopes) await backUp(t, s);
    await backUp(neighbour, other);
    await host.admin.setTenantStatus(staff, t, 'deleting');
    expect((await call(`/tenants/${t}/reap`, 'POST')).status).toBe(200);
    for (const s of scopes) expectEnded(await list(t, s), 1);
    expect((await list(neighbour, other)).map((b) => b.expiresAt)).toEqual([undefined]);
  });

  it("a tenant's reap releases the names, then ends the copies, and a try that stops at either is finished by the next", async () => {
    const t = await team();
    const s = await install(t);
    await backUp(t, s);
    const hostname = `shop-${s.toLowerCase()}.example.com`;
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: false });
    await host.admin.setHostnameIssuance(staff, hostname, { status: 'active', customHostnameId: `cf-${s}`, validationRecords: [] });
    await host.admin.setTenantStatus(staff, t, 'deleting');
    const state = async () => ({
      names: (await host.admin.listHostnames(staff, { tenantId: t })).length,
      ended: (await list(t, s)).filter((b) => b.expiresAt).length,
      scope: (await host.admin.getScopeRecord(staff, t, s))?.status,
    });
    const reap = async () => (await call(`/tenants/${t}/reap`, 'POST')).status;

    edgeDown = true;
    expect(await reap()).toBe(502);
    expect(await state()).toEqual({ names: 1, ended: 0, scope: 'archived' });

    edgeDown = false;
    refuses = (key) => key.startsWith('scopes/');
    expect(await reap()).toBeGreaterThanOrEqual(500);
    expect(await state()).toEqual({ names: 0, ended: 0, scope: 'archived' });

    refuses = () => false;
    expect(await reap()).toBe(200);
    expect(await state()).toEqual({ names: 0, ended: 1, scope: 'reaped' });
    expectEnded(await list(t, s), 1);
    expect(removedAtEdge).toEqual([`cf-${s}`]);
  });

  it('a delete that took effect says so when the second pass over its copies fails', async () => {
    const t = await team();
    const s = await install(t, forkOf(await install(t)));
    await backUp(t, s);
    let markers = 0;
    refuses = (key) => key.startsWith('scope-backup-expiry/') && ++markers > 1;
    const res = await call(`/tenants/${t}/scopes/${s}`, 'DELETE');
    expect(res.status).toBe(502);
    expect(await res.text()).toContain(`scope ${s} was deleted`);
    expect(await host.admin.getScopeRecord(staff, t, s)).toBeUndefined();
  });

  it('an archive that asks for its copy first takes it while the app serves, and a copy it cannot take leaves the app serving', async () => {
    const t = await team();
    const s = await install(t);
    refuses = () => true;
    const refused = await call(`/tenants/${t}/scopes/${s}/archive`, 'POST', { backup: true });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('active');
    expect(await list(t, s)).toHaveLength(0);
    refuses = () => false;
    expect((await call(`/tenants/${t}/scopes/${s}/archive`, 'POST', { backup: true })).status).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('archived');
    expect(await list(t, s)).toHaveLength(1);
  });

  it('an archive whose body is not JSON is refused, and the scope is left serving', async () => {
    const t = await team();
    const s = await install(t);
    const res = await app.request(`/tenants/${t}/scopes/${s}/archive`, { method: 'POST', headers: auth, body: '{"backup":tru' });
    expect(res.status).toBe(400);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('active');
  });

  it.each([['no body', undefined], ['an empty body', ''], ['an empty object', '{}']])('an archive with %s is a plain archive: no copy asked, none taken', async (_case, body) => {
    const t = await team();
    const s = await install(t);
    const res = await app.request(`/tenants/${t}/scopes/${s}/archive`, { method: 'POST', headers: auth, ...(body === undefined ? {} : { body }) });
    expect(res.status).toBe(200);
    expect(await list(t, s)).toHaveLength(0);
  });

  it.each([['null', 'null'], ['an array', '[]'], ['a non-boolean', '{"backup":"yes"}']])(
    'an archive whose body is %s is an archive as it always was, not an error',
    async (_case, body) => {
      const t = await team();
      const s = await install(t);
      const res = await app.request(`/tenants/${t}/scopes/${s}/archive`, { method: 'POST', headers: auth, body });
      expect(res.status).toBe(200);
      expect(await list(t, s)).toHaveLength(0);
    },
  );

  it('a reap whose ends cannot be filed is not finished, and asking again ends every copy', async () => {
    const t = await team();
    const s = await install(t);
    await backUp(t, s);
    await host.admin.archiveScope(staff, t, s);
    refuses = (key) => key.startsWith('scope-backup-expiry/');
    expect((await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: true })).status).toBeGreaterThanOrEqual(500);
    // Its data is wiped, and it is still there to be asked for again.
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('archived');
    refuses = () => false;
    expect((await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: false })).status).toBe(200);
    expectEnded(await list(t, s), 2);
  });

  it('a reap refused before its wipe leaves the copies without an end', async () => {
    const t = await team();
    const s = await install(t);
    await backUp(t, s);
    await host.admin.archiveScope(staff, t, s);
    refuses = (key) => key.startsWith('scopes/');
    expect((await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: true })).status).toBe(502);
    expect((await list(t, s)).map((b) => b.expiresAt)).toEqual([undefined]);
  });

  it('a backup still being taken while its app is deleted ends too, and a deleted app takes no new one', async () => {
    const t = await team();
    const s = await install(t);
    onRead = async () => {
      onRead = async () => undefined;
      await host.admin.archiveScope(staff, t, s);
      expect((await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: false })).status).toBe(200);
    };
    await backUp(t, s);
    expectEnded(await list(t, s), 1);
    expect((await call(`/tenants/${t}/scopes/${s}/backups`, 'POST')).status).toBe(409);
  });

  it('a backup stored between the first ends and the scope going is ended too', async () => {
    const t = await team();
    const s = await install(t);
    // The scope is still there when this backup looks, so only the delete can end it.
    await removeScopeEndingBackups(store, t, s, async () => {
      expect((await backUp(t, s)).expiresAt).toBeUndefined();
      expect((await list(t, s)).map((b) => b.expiresAt)).toEqual([undefined]);
    });
    expectEnded(await list(t, s), 1);
  });

  it.each(['reaped', 'gone'])('a backup that outran its delete and could not be ended is ended by the retry (scope %s)', async (left) => {
    const t = await team();
    const s = await install(t, left === 'gone' ? forkOf(await install(t)) : {});
    onRead = async () => {
      onRead = async () => undefined;
      if (left === 'reaped') await host.admin.archiveScope(staff, t, s);
      const res = left === 'reaped' ? await call(`/tenants/${t}/scopes/${s}/reap`, 'POST', { backup: false }) : await call(`/tenants/${t}/scopes/${s}`, 'DELETE');
      expect(res.status).toBe(200);
      refuses = (key) => key.startsWith('scope-backup-expiry/');
    };
    expect((await call(`/tenants/${t}/scopes/${s}/backups`, 'POST')).status).toBeGreaterThanOrEqual(500);
    refuses = () => false;
    expect((await call(`/tenants/${t}/scopes/${s}/backups`, 'POST')).status).toBe(left === 'reaped' ? 409 : 404);
    expectEnded(await list(t, s), 1);
    await pruneEndedScopeBackups(bucket, { now: () => new Date(Date.now() + DELETED_SCOPE_BACKUP_TTL_MS + 60_000) });
    expect(await list(t, s)).toEqual([]);
  });
});
