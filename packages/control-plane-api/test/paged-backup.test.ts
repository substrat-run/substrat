import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  dataSubjectId,
  MASKED_BACKUP_REFUSAL,
  MASKED_DUMP_MARKER,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeBackup,
  type ScopeDumpTable,
  type PermissionKey,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  createR2BackupStore,
  mintTenantToken,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * A scope backup of any size (#2839). The backup moves out of the deployment a page at a time,
 * as a paged copy does (#2450), each page and each batch of writes caught meanwhile stored as one
 * sealed entry under a manifest written last; its restore stages the entries back at the
 * deployment, which loads the stage. A deployment here serves two pages and one change batch, so
 * every kind of entry is written and read.
 */
describe('paged scope backups (#2839)', () => {
  const TENANT_SECRET = 'paged-backup-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const subject = dataSubjectId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;

  const OUTBOX = {
    name: '_substrat_outbox',
    ddl: 'CREATE TABLE _substrat_outbox (id TEXT, subject_id TEXT, pii_class TEXT, payload TEXT)',
    columns: ['id', 'subject_id', 'pii_class', 'payload'],
  };
  const customers: ScopeDumpTable = {
    name: 'customers',
    ddl: 'CREATE TABLE customers (id TEXT)',
    columns: ['id'],
    objects: [],
    rows: [['c1']],
  };
  const pageSecret = JSON.stringify({ secret: 'page-personal-data' });
  const changeSecret = JSON.stringify({ secret: 'change-personal-data' });

  /** What the deployment was asked to stage, discard, load and wipe. */
  type Calls = { staged: { kind: string; seq: number; stageId: string; tables: ScopeDumpTable[] }[]; discarded: string[]; restored: unknown[]; wiped: string[] };
  /** A seat in role 'member', for a person, in the second page when `seats` is set. */
  const seat: ScopeDumpTable = {
    name: '_substrat_tuples',
    ddl: 'CREATE TABLE _substrat_tuples (subject TEXT, relation TEXT, object TEXT, revoked_at TEXT, expires_at TEXT)',
    columns: ['subject', 'relation', 'object', 'revoked_at', 'expires_at'],
    rows: [['principal:alice', 'role:member', 'scope', null, null]],
  };
  const deployment = (calls: Calls, seats = false, marked = false) => ({
    exportScopePage: async (_s: ScopeId, cursor: string | null, opts: { capture?: string }) => cursor === null
      ? { tables: [customers], next: 'p1', loadStamp: null, revision: 'r0', ...(opts.capture ? { captured: true } : {}) }
      : {
        tables: [{ ...OUTBOX, rows: [['e1', subject, 'direct', pageSecret]], rowids: [1] }, ...(seats ? [seat] : []), ...(marked ? [MASKED_DUMP_MARKER] : [])],
        next: null,
        loadStamp: null,
        revision: 'r0',
      },
    exportScopeChanges: async () => ({
      tables: [{ ...OUTBOX, rows: [['e2', subject, 'direct', changeSecret]], rowids: [2], deleted: [] }],
      final: true,
      revision: 'r1',
    }),
    endScopeCapture: async () => undefined,
    stageScopePage: async (_s: ScopeId, stageId: string, seq: number, tables: ScopeDumpTable[]) => {
      calls.staged.push({ kind: 'page', seq, stageId, tables });
      return { staged: true };
    },
    stageScopeChanges: async (_s: ScopeId, stageId: string, seq: number, tables: ScopeDumpTable[]) => {
      calls.staged.push({ kind: 'changes', seq, stageId, tables });
      return { staged: true };
    },
    discardStagedScope: async (_s: ScopeId, stageId: string) => {
      calls.discarded.push(stageId);
    },
    restoreScope: async (_t: string, _s: string, tables: unknown) => {
      calls.restored.push(tables);
      return { tables: 2 };
    },
    deleteScope: async (input: { scopeId: string }) => {
      calls.wiped.push(input.scopeId);
    },
  }) as unknown as VerticalClient;

  const world = (opts: { client?: VerticalClient; failOn?: (key: string) => boolean; seats?: boolean; marked?: boolean } = {}) => {
    const calls: Calls = { staged: [], discarded: [], restored: [], wiped: [] };
    const { bucket, objects } = fakeBucket(100, opts);
    const store = createR2BackupStore(bucket);
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, staff),
      verticals: { 'demo-vert': opts.client ?? deployment(calls, opts.seats, opts.marked) },
      scopeBackups: store,
    });
    return { app, calls, objects, store, bucket };
  };

  const install = async (tenant = t): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tenant, s);
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-paged-backup-'));
    // A SecretBox, so a backup can be sealed per subject (#37).
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(staff, { id: t, slug: 'paged-co', name: 'Paged Co' });
    await host.admin.createTenant(staff, { id: other, slug: 'other-co', name: 'Other Co' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('never publishes a backup when a whole-export deployment fails reading a table', async () => {
    const client = new VerticalClient({
      platformSecret: 'test',
      fetch: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/internal/export-page') return Response.json({ detail: 'unsupported' }, { status: 501 });
        expect(path).toBe('/internal/export');
        return Response.json({ error: 'access to _cf_KV.key is prohibited: SQLITE_AUTH' }, { status: 400 });
      },
    });
    const { app, store, objects } = world({ client });
    const s = await install();
    const res = await app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: asStaff });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('SQLITE_AUTH');
    expect(await store.list({ tenantId: t, scopeId: s })).toEqual([]);
    expect(objects.size).toBe(0);
  });

  it('stores every page and change batch as a sealed entry, and restores them through the deployment\'s stage', async () => {
    const { app, calls, objects } = world();
    const s = await install();
    const taken = await app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: asStaff });
    expect(taken.status).toBe(201);
    const backup = (await taken.json()) as ScopeBackup;
    expect(backup).toMatchObject({ scopeId: s, tables: 2 });

    // A manifest and three entries: two pages, then the batch the capture caught.
    const entries = [...objects.values()].filter((o) => o.key.split('/').length === 6);
    expect(entries.map((o) => (JSON.parse(o.body) as { kind: string }).kind).sort()).toEqual(['changes', 'page', 'page']);
    // Sealed in a change batch exactly as in a page (#37): no classified payload is at rest in plaintext.
    const atRest = [...objects.values()].map((o) => o.body).join('\n');
    expect(atRest).not.toContain('page-personal-data');
    expect(atRest).not.toContain('change-personal-data');
    expect(entries.every((o) => o.body.includes('__sealed') || !o.body.includes('_substrat_outbox'))).toBe(true);

    // Too large to answer whole, so the GET names the restore that loads it.
    const whole = await app.request(`/tenants/${t}/scopes/${s}/backups/${backup.capturedAt}`, { headers: asStaff });
    expect(whole.status).toBe(413);

    const restored = await app.request(`/tenants/${t}/scopes/${s}/backups/${backup.capturedAt}/restore`, { method: 'POST', headers: asStaff });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ restored: s, tables: 2 });
    // Staged in order under one stage, opened again, and the deployment loaded that stage.
    const stage = calls.staged.at(-1)!.stageId;
    const back = calls.staged.filter((x) => x.stageId === stage);
    expect(back.map((x) => [x.kind, x.seq])).toEqual([['page', 0], ['page', 1], ['changes', 2]]);
    expect(JSON.stringify(back)).toContain('page-personal-data');
    expect(JSON.stringify(back)).toContain('change-personal-data');
    expect(calls.restored).toEqual([{ stageId: stage }]);
    // The same audited restore `POST …/restore` writes.
    const log = await host.admin.auditLog(staff, { tenantId: t, limit: 50 });
    expect(log.find((e) => e.action === 'restoreScope' && e.scopeId === s)?.after).toMatchObject({ loadedFrom: 'held-backup', masked: false });
  });

  it('stages empty cells as NULL only on a reason, counting them over pages and change batches', async () => {
    const { app, calls, objects } = world();
    const s = await install();
    const { capturedAt } = (await (await app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: asStaff })).json()) as ScopeBackup;
    for (const o of objects.values()) {
      const entry = JSON.parse(o.body) as { kind?: string; tables: ScopeDumpTable[] };
      const logos = { name: 'logos', ddl: 'CREATE TABLE logos (id TEXT, logo BLOB)', columns: ['id', 'logo'], objects: [], objectKinds: ['index', 'trigger', 'view'] };
      if (entry.kind === 'page' && entry.tables[0]!.name === 'customers') entry.tables.push({ ...logos, rows: [['a', {}], ['b', 'text']], rowids: [1, 2] } as ScopeDumpTable);
      if (entry.kind === 'changes') entry.tables.push({ ...logos, rows: [['c', {}]], rowids: [3], deleted: [] } as ScopeDumpTable);
      if (entry.kind) o.body = JSON.stringify(entry);
    }
    const restore = (body: object) =>
      app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asStaff, body: JSON.stringify(body) });

    const refused = await restore({});
    expect(refused.status).toBe(409);
    expect(await refused.text()).toMatch(/column \\"logo\\" \(1\).*acceptEmptyCells/);
    expect(calls.restored).toEqual([]);

    const accepted = await restore({ acceptEmptyCells: { reason: 'the only copy left' } });
    expect(accepted.status).toBe(200);
    const emptyCells = [{ table: 'logos', column: 'logo', cells: 2 }];
    expect(await accepted.json()).toMatchObject({ emptyCells });
    const staged = calls.staged.flatMap((x) => x.tables.filter((d) => d.name === 'logos').map((d) => d.rows));
    expect(staged).toEqual([[['a', null], ['b', 'text']], [['c', null]]]);
    const [row] = (await host.admin.auditLog(staff, { scopeId: s })).filter((e) => e.action === 'restoreScope');
    expect(row?.after).toMatchObject({ acceptEmptyCellsAsked: 'the only copy left', emptyCells });
  });

  it('serves and restores a backup stored whole before #2839 as the dump it is', async () => {
    const { app, calls, bucket } = world();
    const s = await install();
    const capturedAt = '2026-07-01T00:00:00.000Z';
    await bucket.put(`scopes/${t}/${s}/${capturedAt}.json`, JSON.stringify({ tenantId: t, scopeId: s, capturedAt, tables: [customers], stores: [] }));

    const whole = await app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}`, { headers: asStaff });
    expect(whole.status).toBe(200);
    expect(await whole.json()).toMatchObject({ scopeId: s, tables: [customers] });

    const restored = await app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asStaff });
    expect(restored.status).toBe(200);
    // Loaded whole, as an uploaded dump is: nothing staged.
    expect(calls.staged).toEqual([]);
    expect(calls.restored).toEqual([[customers]]);
  });

  it.each(['in parts', 'stored whole'])('refuses a backup of a masked copy, %s, over a live app before anything is staged', async (shape) => {
    const { app, calls, bucket } = world({ marked: true });
    const source = await install();
    let capturedAt = '2026-07-02T00:00:00.000Z';
    if (shape === 'in parts') {
      const taken = await app.request(`/tenants/${t}/scopes/${source}/backups`, { method: 'POST', headers: asStaff });
      ({ capturedAt } = (await taken.json()) as ScopeBackup);
    } else {
      const dump = { tenantId: t, scopeId: source, capturedAt, tables: [customers, MASKED_DUMP_MARKER], stores: [] };
      await bucket.put(`scopes/${t}/${source}/${capturedAt}.json`, JSON.stringify(dump));
    }
    calls.staged.length = 0;
    const live = await install();
    const restore = (into: ScopeId) => app.request(`/tenants/${t}/scopes/${into}/backups/${capturedAt}/restore`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ sourceScopeId: source }),
    });
    const refused = await restore(live);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { detail: string }).detail).toBe(MASKED_BACKUP_REFUSAL);
    expect([calls.staged, calls.restored]).toEqual([[], []]);
    // Into a copy it loads.
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: copy, vertical: 'demo-vert', forkedFrom: source });
    await host.admin.activateScope(staff, t, copy);
    expect((await restore(copy)).status).toBe(200);
  });

  it('restores another scope’s backup that holds dead seats, which only the mark would stop', async () => {
    const { app, bucket } = world();
    const source = await install();
    const capturedAt = '2026-07-03T00:00:00.000Z';
    const dead = { ...seat, rows: [['[masked]', 'role:member', 'scope', null, null]] };
    await bucket.put(`scopes/${t}/${source}/${capturedAt}.json`, JSON.stringify({ tenantId: t, scopeId: source, capturedAt, tables: [customers, dead], stores: [] }));
    const res = await app.request(`/tenants/${t}/scopes/${await install()}/backups/${capturedAt}/restore`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ sourceScopeId: source }),
    });
    expect(res.status).toBe(200);
  });

  it('puts a live app’s own backup back reading each entry once', async () => {
    const { app, bucket } = world();
    const s = await install();
    const taken = await app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: asStaff });
    const { capturedAt } = (await taken.json()) as ScopeBackup;
    const get = vi.spyOn(bucket, 'get');
    const restored = await app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asStaff });
    expect(restored.status).toBe(200);
    const entries = get.mock.calls.map(([key]) => key).filter((key) => key.split('/').length === 6);
    expect(entries).toHaveLength(3);
    expect(new Set(entries).size).toBe(3);
  });

  it.each([
    ['the manifest', (key: string) => key.split('/').length === 4],
    // The second entry, so the first has landed and must be discarded with the copy.
    ['an entry after the first', (key: string) => key.endsWith('/1.json')],
  ])('refuses the reap when %s does not land, and leaves no backup and no entries behind', async (_, failOn) => {
    const { app, calls, objects, store } = world({ failOn });
    const s = await install();
    await host.admin.archiveScope(staff, t, s);

    const reap = await app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: asStaff, body: JSON.stringify({ backup: true }) });
    expect(reap.status).toBe(502);
    expect(((await reap.json()) as { error: string }).error).toMatch(/the scope was NOT reaped/);
    expect(calls.wiped).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, t, s))!.status).toBe('archived');
    expect(await store.list({ tenantId: t, scopeId: s })).toEqual([]);
    expect(objects.size).toBe(0);
  });

  it('judges the roles a backup in entries seats before anything is replaced, as `POST …/restore` does (#2555)', async () => {
    // A tenant whose role 'member' is now held by a system principal: a person's seat in it, with
    // no definition beside it, cannot be told from a person's, so the load is refused.
    const roled = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: roled, slug: 'roled-co', name: 'Roled Co' });
    await host.admin.defineRole(staff, roled, { key: 'member', permissions: ['pb:run' as PermissionKey], source: 'vertical', holder: 'system' });
    const { app, calls } = world({ seats: true });
    const s = await install(roled);
    const taken = await app.request(`/tenants/${roled}/scopes/${s}/backups`, { method: 'POST', headers: asStaff });
    const { capturedAt } = (await taken.json()) as ScopeBackup;

    const restored = await app.request(`/tenants/${roled}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asStaff });
    // Answered as `POST …/restore` answers the host's refusal: a 422 naming it.
    expect(restored.status).toBe(422);
    expect(((await restored.json()) as { detail: string }).detail).toMatch(/restore refused: the dump seats role 'member'/);
    // The deployment loaded nothing, and the stage it was handed is gone.
    expect(calls.restored).toEqual([]);
    expect(calls.discarded).toContain(calls.staged.at(-1)!.stageId);
  });

  it("refuses a caller on the backup restore that `POST …/restore` refuses, and the tenant's own credential", async () => {
    const { app, calls, bucket } = world();
    const s = await install();
    const capturedAt = '2026-07-02T00:00:00.000Z';
    const dump = { tenantId: t, scopeId: s, capturedAt, tables: [customers], stores: [] };
    await bucket.put(`scopes/${t}/${s}/${capturedAt}.json`, JSON.stringify(dump));
    // Another tenant's credential, for this tenant's scope.
    const asOther = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: other }), 'content-type': 'application/json' };

    const upload = await app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: asOther, body: JSON.stringify(dump) });
    const held = await app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asOther });
    expect(upload.status).toBe(403);
    expect(held.status).toBe(upload.status);
    // Staff-only, as every backup route is: the tenant's own credential, which `POST …/restore` admits, is refused.
    const asOwn = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: t }), 'content-type': 'application/json' };
    expect((await app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: asOwn })).status).toBe(403);
    expect(calls.restored).toEqual([]);
  });
});
