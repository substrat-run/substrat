import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeBackup, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient, createR2BackupStore, type ScopeBackupStore } from '../src/index.js';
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

  /** One live scope with one name, a backup store whose commit runs `onCommit`, and a vertical recording its wipe. */
  async function world(opts: { status?: 'active' | 'archived'; onCommit?: (s: ScopeId) => Promise<void>; failCopy?: boolean } = {}) {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `rp-${t.toLowerCase()}`, name: 'retire plan' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, s);
    const hostname = `rp-${s.toLowerCase()}.example.com`;
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    if (opts.status === 'archived') await host.admin.archiveScope(staff, t, s);
    const order: string[] = [];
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
      },
    } as unknown as VerticalClient;
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': vertical }, scopeBackups: store });
    const post = (path: string, body: unknown) => api.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const plan = async () => ((await (await api.request(`/tenants/${t}/scopes/${s}/retire-plan`, { headers: auth })).json()) as { plan: string; hostnames: unknown[] });
    return { t, s, hostname, order, post, plan };
  }

  it('the reap takes the copy with the names bound, then releases exactly them, then wipes', async () => {
    const w = await world({ status: 'archived' });
    const confirmed = await w.plan();
    expect(confirmed.hostnames).toEqual([{ scopeId: w.s, hostname: w.hostname }]);
    const res = await w.post('reap', { plan: confirmed.plan, releaseNames: true });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(w.order).toEqual(['copy:1 name(s) bound', 'wipe:0 name(s) bound']);
    expect(await statusOf(w.t, w.s)).toBe('reaped');
  });

  it('a name bound after the confirmation refuses the reap before any copy', async () => {
    const w = await world({ status: 'archived' });
    const confirmed = await w.plan();
    await host.admin.bindHostname(staff, { hostname: `late-${w.s.toLowerCase()}.example.com`, tenantId: w.t, scopeId: w.s, surface: 'app', region: null, canonical: false });
    const res = await w.post('reap', { plan: confirmed.plan, releaseNames: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'plan_changed' });
    expect(w.order).toEqual([]);
    expect(await bound(w.t, w.s)).toHaveLength(2);
    expect(await statusOf(w.t, w.s)).toBe('archived');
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
    const res = await w.post('reap', { plan: confirmed.plan, releaseNames: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'plan_changed' });
    expect(w.order).toEqual(['copy:1 name(s) bound']);
    expect(await bound(w.t, w.s)).toHaveLength(2);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('a copy that fails leaves every name bound', async () => {
    const w = await world({ status: 'archived', failCopy: true });
    const res = await w.post('reap', { plan: (await w.plan()).plan, releaseNames: true });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it.each([
    ['without the plan', { releaseNames: true }],
    ['with backup:false', { releaseNames: true, backup: false }],
  ])('releaseNames %s is refused, with nothing done', async (_, body) => {
    const w = await world({ status: 'archived' });
    const res = await w.post('reap', { ...body, ...('backup' in body ? { plan: (await w.plan()).plan } : {}) });
    expect(res.status).toBe(400);
    expect(await bound(w.t, w.s)).toEqual([w.hostname]);
    expect(await statusOf(w.t, w.s)).toBe('archived');
  });

  it('an archive refuses a changed plan; an unchanged one archives and answers the plan the reap is then held to', async () => {
    const w = await world();
    const stale = await w.plan();
    await host.admin.suspendScope(staff, w.t, w.s);
    const refused = await w.post('archive', { backup: true, plan: stale.plan });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'plan_changed' });
    expect(w.order).toEqual([]);
    expect(await statusOf(w.t, w.s)).toBe('suspended');

    const archived = await w.post('archive', { backup: true, plan: (await w.plan()).plan });
    expect(archived.status, await archived.clone().text()).toBe(200);
    const { status, plan } = (await archived.json()) as { status: string; plan: string };
    expect(status).toBe('archived');
    const reaped = await w.post('reap', { plan, releaseNames: true });
    expect(reaped.status, await reaped.clone().text()).toBe(200);
    expect(await bound(w.t, w.s)).toEqual([]);
  });
});
