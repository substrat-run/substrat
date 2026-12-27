import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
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
  async function world(tamper?: (key: string, body: string) => string | null) {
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
        const held = await bucket.get(key);
        if (!held || !tamper) return held;
        const body = tamper(key, await held.text());
        return body === null ? null : { ...held, text: async () => body };
      },
    };
    const store = createR2BackupStore(reading);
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
    const copies = () => store.list({ tenantId: t, scopeId: s });
    return { t, s, reap, copies, wiped, objects };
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

  it('an entry stored before digests were written is still read back, by whether it parses', async () => {
    const w = await world((key, body) => (/\/0\.json$/.test(key) ? '{not json' : body));
    const res = await w.reap();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'copy_unverified' });
  });

  it('backup=false is unchanged: no copy is taken, so none is read back', async () => {
    const w = await world((_, body) => `${body} `);
    const res = await w.reap({ backup: false });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await w.copies()).toEqual([]);
    expect(w.wiped).toEqual([w.s]);
  });
});
