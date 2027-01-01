import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeBackup, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError, FORK_DELETE_COPY_DAYS, type RetirePlan, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient, createR2BackupStore, type ScopeBackupStore } from '../src/index.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * #4696: a retirement is held to the plan the person confirmed. The archive and the reap compare it with
 * the directory before anything, and the reap again once every copy is whole; with `releaseNames` the reap
 * releases the plan's names itself, after that copy, never before.
 */
describe('a retirement is held to its confirmed plan (#4696)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-retire-plan-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const bound = async (t: TenantId, s: ScopeId) => (await host.admin.listHostnames(staff, { tenantId: t, scopeId: s })).map((h) => h.hostname);
  const statusOf = async (t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.status;

  /** One live scope with one name, a backup store whose commit runs `onCommit`, and a vertical recording its wipe. `fork`: a fork of another scope. */
  async function world(opts: { status?: 'active' | 'archived'; onCommit?: (s: ScopeId) => Promise<void>; failCopy?: boolean; failWipes?: number; fork?: boolean } = {}) {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `rp-${t.toLowerCase()}`, name: 'retire plan' });
    const s = scopeId.parse(ulid());
    const parent = scopeId.parse(ulid());
    if (opts.fork) await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: 'demo-vert' });
    await host.provisionScope(staff, {
      tenantId: t, scopeId: s, vertical: 'demo-vert',
      ...(opts.fork ? { forkedFrom: parent, forkedAt: new Date().toISOString() } : {}),
    });
    await host.admin.activateScope(staff, t, s);
    const hostname = `rp-${s.toLowerCase()}.example.com`;
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    if (opts.status === 'archived') await host.admin.archiveScope(staff, t, s);
    const order: string[] = [];
    let wipesLeftToFail = opts.failWipes ?? 0;
    const { bucket } = fakeBucket(100, opts.failCopy ? { failOn: () => true } : {});
    const r2 = createR2BackupStore(bucket);
    const store: ScopeBackupStore = {
      ...r2,
      begin: (input) => {
        const writer = r2.begin(input);
        return {
          ...writer,
          commit: async (at) => {
            const backup: ScopeBackup = await writer.commit(at);
            order.push(`copy:${(await bound(t, s)).length} name(s) bound`);
            await opts.onCommit?.(s);
            return backup;
          },
        };
      },
    };
    const table: ScopeDumpTable = { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT)', columns: ['id'], rows: [['c1']] };
    const vertical = {
      exportScope: async () => [table],
      deleteScope: async () => {
        order.push(`wipe:${(await bound(t, s)).length} name(s) bound`);
        if (wipesLeftToFail > 0) {
          wipesLeftToFail -= 1;
          throw new Error('the storage did not answer');
        }
      },
    } as unknown as VerticalClient;
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': vertical }, scopeBackups: store });
    const post = (path: string, body: unknown) => api.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const plan = async () => (await (await api.request(`/tenants/${t}/scopes/${s}/retire-plan`, { headers: auth })).json()) as RetirePlan;
    const del = (body?: unknown) =>
      api.request(`/tenants/${t}/scopes/${s}`, { method: 'DELETE', headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const delCopied = (body: unknown) => post('delete', body);
    return { t, s, hostname, order, post, plan, del, delCopied, store };
  }

  it('the reap takes the copy with the names bound, then releases exactly them, then wipes', async () => {
    const w = await world({ status: 'archived' });
    const confirmed = await w.plan();
    expect(confirmed.hostnames).toEqual([{ scopeId: w.s, hostname: w.hostname }]);
    const res = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(w.order).toEqual(['copy:1 name(s) bound', 'wipe:0 name(s) bound']);
    expect(await statusOf(w.t, w.s)).toBe('reaped');
  });

  it('a name bound after the confirmation refuses the reap before any copy', async () => {
    const w = await world({ status: 'archived' });
    const confirmed = await w.plan();
    await host.admin.bindHostname(staff, { hostname: `late-${w.s.toLowerCase()}.example.com`, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });
    const res = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(res.status).toBe(409);
    const late = `late-${w.s.toLowerCase()}.example.com was bound to ${w.s}`;
    expect(await res.json()).toMatchObject({ reason: 'plan_changed', changes: [late], detail: expect.stringContaining(late) });
    expect(w.order).toEqual([]);
    expect(await bound(w.t, w.s)).toHaveLength(2);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('a scope suspended and unsuspended after the confirmation refuses the archive (#5537)', async () => {
    const w = await world();
    const confirmed = await w.plan();
    await host.admin.suspendScope(staff, w.t, w.s);
    await host.admin.unsuspendScope(staff, w.t, w.s);
    const res = await w.post('archive', { plan: confirmed });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'plan_changed', changes: [`${w.s} is active again, after its status changed`] });
    expect(await statusOf(w.t, w.s)).toBe('active');
  });

  it('an address kept by an archive is not called released, nor bound when an unarchive brings it back', async () => {
    const w = await world();
    await host.admin.setHostnameStatus(staff, w.hostname, 'active');
    const released = `two-${w.s.toLowerCase()}.example.com`;
    await host.admin.bindHostname(staff, { hostname: released, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });
    const live = await w.plan();
    // The archive is stamped a millisecond after the name at the least: the two are told apart by when.
    for (const at = Date.now(); Date.now() === at; );
    // Another operator archives first, and releases the name the archive does not keep.
    await host.admin.archiveScope(staff, w.t, w.s);
    await host.admin.unbindHostname(staff, released);
    const archive = await w.post('archive', { plan: live });
    expect(archive.status).toBe(409);
    expect(await archive.json()).toMatchObject({
      changes: [`${w.s} is archived, was active`, `${w.hostname} no longer serves ${w.s}, and is kept for its team`, `${released} was released from ${w.s}`],
    });

    const archived = await w.plan();
    expect(archived.hostnames).toEqual([]);
    await host.admin.unarchiveScope(staff, w.t, w.s);
    const reap = await w.post('reap', { plan: archived, releaseNames: true });
    expect(reap.status).toBe(409);
    expect(await reap.json()).toMatchObject({
      changes: [`${w.s} is active, was archived`, `${w.hostname} is back on ${w.s}, which kept it while archived`],
    });
    expect(w.order).toEqual([]);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
  });

  it('a change made while the copy is taken refuses the reap after it: names kept, nothing wiped', async () => {
    const w = await world({
      status: 'archived',
      onCommit: async (s) => {
        // Another operator, while this copy is written.
        const t = (await host.admin.getScopeRecord(staff, w.t, s))!.tenantId;
        await host.admin.bindHostname(staff, { hostname: `meanwhile-${s.toLowerCase()}.example.com`, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: false });
      },
    });
    const confirmed = await w.plan();
    const res = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'plan_changed' });
    expect(w.order).toEqual(['copy:1 name(s) bound']);
    expect(await bound(w.t, w.s)).toHaveLength(2);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('a copy that fails leaves every name bound', async () => {
    const w = await world({ status: 'archived', failCopy: true });
    const res = await w.post('reap', { plan: await w.plan(), releaseNames: true });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it.each([
    ['without the plan', { releaseNames: true }],
    ['with backup:false', { releaseNames: true, backup: false }],
  ])('releaseNames %s is refused, with nothing done', async (_, body) => {
    const w = await world({ status: 'archived' });
    const res = await w.post('reap', { ...body, ...('backup' in body ? { plan: await w.plan() } : {}) });
    expect(res.status).toBe(400);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('an archive refuses a changed plan; an unchanged one archives and answers the plan the reap is then held to', async () => {
    const w = await world();
    const stale = await w.plan();
    await host.admin.suspendScope(staff, w.t, w.s);
    const refused = await w.post('archive', { backup: true, plan: stale });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'plan_changed', changes: [`${w.s} is suspended, was active`] });
    expect(w.order).toEqual([]);
    expect(await statusOf(w.t, w.s)).toBe('suspended');

    const archived = await w.post('archive', { backup: true, plan: await w.plan() });
    expect(archived.status, await archived.clone().text()).toBe(200);
    const { status, plan } = (await archived.json()) as { status: string; plan: RetirePlan };
    expect(status).toBe('archived');
    const reaped = await w.post('reap', { plan, releaseNames: true });
    expect(reaped.status, await reaped.clone().text()).toBe(200);
    expect(await bound(w.t, w.s)).toEqual([]);
  });

  it('names released and then a failed wipe leave the app archived, unnamed and copied; the same request run again finishes it', async () => {
    const w = await world({ status: 'archived', failWipes: 1 });
    const confirmed = await w.plan();
    const failed = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(await failed.json()).toMatchObject({
      reason: 'wipe_unfinished',
      detail: expect.stringContaining('archived and its names are released'),
    });
    expect(await bound(w.t, w.s)).toEqual([]);
    expect(await statusOf(w.t, w.s)).toBe('archived');
    // The plan now differs from the confirmed one only by the names this reap released: that is not a change to refuse.
    expect((await w.plan()).plan).not.toBe(confirmed.plan);
    const again = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(again.status, await again.clone().text()).toBe(200);
    expect(await statusOf(w.t, w.s)).toBe('reaped');
    expect(w.order).toEqual(['copy:1 name(s) bound', 'wipe:0 name(s) bound', 'copy:0 name(s) bound', 'wipe:0 name(s) bound']);
  });

  it('a plan whose digest is not its contents is refused, with nothing done', async () => {
    const w = await world({ status: 'archived' });
    const shown = await w.plan();
    const res = await w.post('reap', { plan: { ...shown, hostnames: [] }, releaseNames: true });
    expect(res.status).toBe(400);
    expect(w.order).toEqual([]);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
  });

  it('a name bound while the names are released is refused at its own unbind: it stays bound, the confirmed ones go, nothing is wiped', async () => {
    const w = await world({ status: 'archived' });
    const confirmed = await w.plan();
    const late = `late-${w.s.toLowerCase()}.example.com`;
    const real = host.admin.unbindHostname.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'unbindHostname').mockImplementation(async (...args) => {
      await real(...args);
      // Another operator, between the second check and the next name's release.
      if (!(await bound(w.t, w.s)).includes(late)) {
        await host.admin.bindHostname(staff, { hostname: late, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });
      }
    });
    try {
      const res = await w.post('reap', { plan: confirmed, releaseNames: true });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        reason: 'plan_changed',
        changes: [`${late} was bound to ${w.s} after the plan was confirmed`],
        detail: expect.stringContaining('nothing was wiped'),
      });
    } finally {
      spy.mockRestore();
    }
    expect(await bound(w.t, w.s)).toEqual([late]);
    expect(w.order).toEqual(['copy:1 name(s) bound']);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('a release that stops part-way says some names may be gone; the same request run again finishes it', async () => {
    const w = await world({ status: 'archived' });
    await host.admin.bindHostname(staff, { hostname: `two-${w.s.toLowerCase()}.example.com`, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });
    const confirmed = await w.plan();
    const real = host.admin.unbindHostname.bind(host.admin);
    let calls = 0;
    const spy = vi.spyOn(host.admin, 'unbindHostname').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new ControlPlaneError(502, 'the edge did not answer');
      return real(...args);
    });
    try {
      const res = await w.post('reap', { plan: confirmed, releaseNames: true });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ reason: 'names_not_released', detail: expect.stringContaining('some of its names may already be released') });
    } finally {
      spy.mockRestore();
    }
    expect(await bound(w.t, w.s)).toHaveLength(1);
    expect(w.order).toEqual(['copy:2 name(s) bound']);
    const again = await w.post('reap', { plan: confirmed, releaseNames: true });
    expect(again.status, await again.clone().text()).toBe(200);
    expect(await bound(w.t, w.s)).toEqual([]);
    expect(await statusOf(w.t, w.s)).toBe('reaped');
  });

  // #5537: a fork's delete takes what an archive takes, a confirmed plan and a copy first.
  it('a fork’s delete on the copy route takes it with the names bound, then releases them, wipes and removes the row', async () => {
    const w = await world({ fork: true });
    const confirmed = await w.plan();
    const from = Date.now();
    const res = await w.delCopied({ plan: confirmed });
    const to = Date.now();
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ deleted: w.s, backup: { scopeId: w.s } });
    expect(w.order).toEqual(['copy:1 name(s) bound', 'wipe:0 name(s) bound']);
    expect(await statusOf(w.t, w.s)).toBeUndefined();
    // The copy is ended as long from the delete as people are told.
    const [copy] = await w.store.list({ tenantId: w.t, scopeId: w.s });
    const endedAt = Date.parse(copy!.expiresAt!) - FORK_DELETE_COPY_DAYS * 86_400_000;
    expect(endedAt).toBeGreaterThanOrEqual(from);
    expect(endedAt).toBeLessThanOrEqual(to);
  });

  it('a fork’s plain DELETE takes no copy, as before', async () => {
    const w = await world({ fork: true });
    expect((await w.del()).status).toBe(200);
    expect(w.order).toEqual(['wipe:0 name(s) bound']);
    expect(await statusOf(w.t, w.s)).toBeUndefined();
  });

  type World = Awaited<ReturnType<typeof world>>;
  const late = (w: { t: TenantId; s: ScopeId }) =>
    host.admin.bindHostname(staff, { hostname: `late-${w.s.toLowerCase()}.example.com`, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });

  it.each<[string, Parameters<typeof world>[0], (w: World) => Promise<RetirePlan | undefined>, string]>([
    ['whose copy fails', { failCopy: true }, async () => undefined, 'backup_failed'],
    ['whose plan moved', {}, async (w) => { const p = await w.plan(); await late(w); return p; }, 'plan_changed'],
    [
      'archived with its stores fenced by an earlier try',
      { status: 'archived' },
      async (w) => { await host.admin.markScopeStoresFenced(staff, w.t, w.s); return undefined; },
      'delete_started',
    ],
  ])('a fork’s delete %s is refused with its data, row and names kept', async (_, opts, before, reason) => {
    const w = await world({ ...opts, fork: true });
    const confirmed = await before(w);
    const was = await statusOf(w.t, w.s);
    const res = await w.delCopied(confirmed ? { plan: confirmed } : {});
    expect(res.status).toBeGreaterThanOrEqual(400);
    const answer = (await res.json()) as { reason: string; copyRefused?: true };
    expect(answer.reason).toBe(reason);
    // Marked only where the copy is what refused, so nothing else offers to delete without one.
    expect(answer.copyRefused).toBe(reason === 'plan_changed' ? undefined : true);
    expect(w.order).not.toContain('wipe:0 name(s) bound');
    expect(await statusOf(w.t, w.s)).toBe(was);
    expect(await bound(w.t, w.s)).toContain(w.hostname);
  });

  it('a name bound while a fork’s copy is taken refuses the delete after it', async () => {
    const w: World = await world({ fork: true, onCommit: async () => { await late(w); } });
    const res = await w.delCopied({ plan: await w.plan() });
    expect(res.status).toBe(409);
    expect(w.order).toEqual(['copy:1 name(s) bound']);
    expect(await bound(w.t, w.s)).toHaveLength(2);
  });

  it('after a refused copy, deleting without one takes none and keeps the reason in the audit entry', async () => {
    const w = await world({ fork: true, failCopy: true });
    expect((await w.delCopied({ plan: await w.plan() })).status).toBeGreaterThanOrEqual(500);
    const res = await w.delCopied({ plan: await w.plan(), withoutCopy: { reason: '  it will not copy  ' } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).not.toHaveProperty('backup');
    expect(w.order).toEqual(['wipe:0 name(s) bound']);
    const [entry] = await host.admin.auditLog(staff, { scopeId: w.s, action: 'deleteSnapshot' });
    expect(entry!.after).toMatchObject({ withoutCopy: { reason: 'it will not copy' } });
  });

  it.each<[string, boolean, unknown, number]>([
    ['with a key the route does not take', true, { backup: false }, 400],
    ['with a blank reason', true, { withoutCopy: { reason: '   ' } }, 400],
    ['of a scope that is not a fork', false, { withoutCopy: { reason: 'x' } }, 409],
  ])('a delete without a copy %s is refused, with nothing done', async (_, fork, body, status) => {
    const w = await world({ fork });
    expect((await w.delCopied(body)).status).toBe(status);
    expect(w.order).toEqual([]);
    expect(await statusOf(w.t, w.s)).toBe('active');
  });
});
