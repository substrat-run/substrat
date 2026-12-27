import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SCOPE_DUMP_PAGE_MAX_BYTES, platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { READ_BACK_MAX_ENTRIES, WORKER_SUBREQUESTS } from '../src/r2-backups.js';
import { READ_BACK_STEP_ENTRIES } from '../src/store-move-job.js';
import { STORE_REQUEST_BUDGET } from '../src/store-move.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient, createR2BackupStore } from '../src/index.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * #4698: a copy is read back from the store and compared with what was written before a retirement
 * relies on it. A copy that does not read back is refused with nothing kept and nothing wiped.
 */
describe('a copy is read back before a retirement relies on it (#4698)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-read-back-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** `tamper` changes what the bucket answers for a key once the copy is written; null answers "no such object". */
  async function world(initial?: (key: string, body: string) => string | null, opts: { readBackMaxEntries?: number } = {}) {
    let tamper = initial;
    let reads = 0;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `rb-${t.toLowerCase()}`, name: 'read back' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.archiveScope(staff, t, s);
    const { bucket, objects } = fakeBucket(100);
    const reading = {
      ...bucket,
      get: async (key: string) => {
        reads += 1;
        const held = await bucket.get(key);
        if (!held || !tamper) return held;
        const body = tamper(key, await held.text());
        return body === null ? null : { ...held, text: async () => body };
      },
    };
    const store = createR2BackupStore(reading, opts);
    const wiped: string[] = [];
    const table: ScopeDumpTable = { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT)', columns: ['id'], rows: [['c1']] };
    const vertical = {
      exportScope: async () => [table],
      deleteScope: async () => {
        wiped.push(s);
      },
    } as unknown as VerticalClient;
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': vertical }, scopeBackups: store });
    const reap = (body: object = {}) => api.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const backup = () => api.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth, body: '{}' });
    const copies = () => store.list({ tenantId: t, scopeId: s });
    return { t, s, reap, backup, copies, wiped, objects, reads: () => reads, tamper: (f: typeof tamper) => { tamper = f; } };
  }

  it('a copy that reads back is kept, and the reap goes on to wipe', async () => {
    const w = await world();
    const res = await w.reap();
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await w.copies()).toHaveLength(1);
    expect(w.wiped).toEqual([w.s]);
  });

  it.each([
    ['an entry changed in the store', (key: string, body: string) => (/\/0\.json$/.test(key) ? body.replace('c1', 'c2') : body), 'differs from what was written'],
    ['an entry gone from the store', (key: string, body: string) => (/\/0\.json$/.test(key) ? null : body), 'is not in the store'],
    ['a manifest unlike the one filed', (key: string, body: string) => (key.split('/').length === 4 ? `${body} ` : body), 'its manifest differs'],
  ])('%s: refused, no copy kept, nothing wiped', async (_, tamper, said) => {
    const w = await world(tamper);
    const res = await w.reap();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'copy_unverified', detail: expect.stringContaining(said) });
    expect(await w.copies()).toEqual([]);
    expect(w.wiped).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, w.t, w.s))?.status).toBe('archived');
  });

  it('an entry with no digest (stored before they were) is never accepted on its parse alone', async () => {
    const { bucket, objects } = fakeBucket(100);
    const store = createR2BackupStore(bucket);
    const header = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-12-27T10:00:00.000Z', stores: [] };
    const writer = store.begin({ vertical: null, header, readBack: true });
    await writer.put('stage', 0, { kind: 'page', tables: [{ name: 't', ddl: 'CREATE TABLE t (id TEXT)', columns: ['id'], rows: [['a']] }] });
    for (const o of objects.values()) delete o.customMetadata?.sha256;
    await expect(writer.commit({ stageId: 'stage', entries: 1, tables: 1, storeEntries: [] })).rejects.toThrow('has no digest');
    expect(await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).toEqual([]);
  });

  it('an older good copy of the same scope is untouched when a later one is discarded', async () => {
    const w = await world();
    const first = await w.backup();
    expect(first.status, await first.clone().text()).toBe(201);
    const before = [...w.objects.keys()].sort();
    w.tamper((key, body) => (/\/0\.json$/.test(key) ? body.replace('c1', 'c2') : body));
    const res = await w.reap();
    expect(res.status).toBe(409);
    expect([...w.objects.keys()].sort()).toEqual(before);
    expect(await w.copies()).toHaveLength(1);
  });

  it('a held copy is read back on request, for the reap that would stand it in: whole passes, one with no digests does not', async () => {
    const { bucket, objects } = fakeBucket(100);
    const store = createR2BackupStore(bucket);
    const header = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-12-27T10:00:00.000Z', stores: [] };
    const writer = store.begin({ vertical: null, header });
    await writer.put('stage', 0, { kind: 'page', tables: [{ name: 't', ddl: 'CREATE TABLE t (id TEXT)', columns: ['id'], rows: [['a']] }] });
    await writer.commit({ stageId: 'stage', entries: 1, tables: 1, storeEntries: [] });
    const at = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: header.capturedAt };
    await expect(store.verify!(at)).resolves.toBeUndefined();
    for (const o of objects.values()) delete o.customMetadata?.sha256;
    await expect(store.verify!(at)).rejects.toThrow('has no digest');
  });

  it('the request cap fits a Worker invocation: 3 subrequests an entry (read, put, read-back) and 1,000 kept for the rest', () => {
    // 10,000 subrequests per invocation on the paid plan, R2 counted (developers.cloudflare.com/workers/platform/limits, 2026-12-22).
    expect(WORKER_SUBREQUESTS).toBe(10_000);
    expect(READ_BACK_MAX_ENTRIES).toBe(3_000);
    expect(3 * READ_BACK_MAX_ENTRIES + 1_000).toBeLessThanOrEqual(WORKER_SUBREQUESTS);
    // Why an app that deletes today still does: a request takes a store's pages only up to the budget (past it the copy job takes them),
    // and a scope's own pages are at most its Durable Object's 10 GB in 4 MiB pages. Their sum is under the cap.
    const scopePages = Math.floor((10 * 1024 ** 3) / SCOPE_DUMP_PAGE_MAX_BYTES);
    expect(scopePages).toBe(2_560);
    expect(scopePages + STORE_REQUEST_BUDGET.pages).toBeLessThanOrEqual(READ_BACK_MAX_ENTRIES);
    // A job step reads a few hundred, with none of the writes beside them.
    expect(READ_BACK_STEP_ENTRIES + 1_000).toBeLessThan(WORKER_SUBREQUESTS);
  });

  it('a damaged manifest is a copy that does not read back, not an error of its own', async () => {
    const { bucket, objects } = fakeBucket(100);
    const store = createR2BackupStore(bucket);
    const header = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-12-27T10:00:00.000Z', stores: [] };
    const writer = store.begin({ vertical: null, header });
    await writer.put('stage', 0, { kind: 'page', tables: [{ name: 't', ddl: 'CREATE TABLE t (id TEXT)', columns: ['id'], rows: [['a']] }] });
    await writer.commit({ stageId: 'stage', entries: 1, tables: 1, storeEntries: [] });
    const manifest = [...objects.keys()].find((k) => k.split('/').length === 4)!;
    const at = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: header.capturedAt };
    for (const damaged of ['{"damaged":', '{"format":"paged"}']) {
      objects.get(manifest)!.body = damaged;
      await expect(store.verify!(at)).rejects.toThrow('its manifest cannot be read');
    }
  });

  it('an ordinary backup is not read back: it makes no read of the bucket', async () => {
    const w = await world();
    const res = await w.backup();
    expect(res.status).toBe(201);
    expect(w.reads()).toBe(0);
  });

  it('a copy too large to read back in one step is refused in its own words, not as a mismatch', async () => {
    const w = await world(undefined, { readBackMaxEntries: 0 });
    const res = await w.reap();
    expect(res.status).toBe(409);
    const body = (await res.json()) as { reason: string; detail: string };
    expect(body.reason).toBe('copy_too_large_to_check');
    expect(body.detail).toContain('was not checked');
    expect(body.detail).not.toContain('differs');
    expect(w.wiped).toEqual([]);
  });

  it('backup=false is unchanged: no copy is taken, so none is read back', async () => {
    const w = await world((_, body) => `${body} `);
    const res = await w.reap({ backup: false });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await w.copies()).toEqual([]);
    expect(w.wiped).toEqual([w.s]);
  });
});
