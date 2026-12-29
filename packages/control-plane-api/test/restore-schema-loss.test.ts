// The governed restore refuses a dump that would leave the scope without its own indexes and triggers, naming them,
// and loads it only when platform staff accept that with a reason, which the restore's admin row records. A held
// backup's restore takes the same word, and a tenant's credential asking for it is refused on both. A file a person
// uploads that names none of the app's schema (every export before objects were carried, every masked one) loads
// with no reason asked, and its answer and admin row name what was not put back.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { moduleObjectsMod } from '@substrat-run/contract-tests';
import { platformActorId, principalId, scopeId, tenantId, type ScopeDump } from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, UPLOADED_FILE_REASON, ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
let app: ReturnType<typeof createControlPlaneApi>;
const secret = 'schema-loss-secret';
const asStaff = async () => ({ [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' });
const asTenant = async () => ({ [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: t }), 'content-type': 'application/json' });
const restore = async (body: unknown, as = asStaff) =>
  app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: await as(), body: JSON.stringify(body) });
/** The backup the held-backup store answers with, in one entry. */
let held: ScopeDump | undefined;
const capturedAt = '2026-12-27T02:00:00.000Z';
const restoreHeld = async (body?: unknown, as = asStaff, of = s) =>
  app.request(`/tenants/${t}/scopes/${of}/backups/${capturedAt}/restore`, {
    method: 'POST',
    headers: await as(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-schema-loss-'));
  host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(moduleObjectsMod);
  const scopeBackups = {
    get: async () => {
      if (!held) return undefined;
      const { tables, ...header } = held;
      return {
        header: { ...header, stores: header.stores ?? [] },
        entries: 1,
        storeEntries: [],
        entry: async () => ({ kind: 'page' as const, tables }),
        storePage: async () => {
          throw new Error('no store pages');
        },
      };
    },
  };
  app = createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())),
    scopeBackups: scopeBackups as unknown as Parameters<typeof createControlPlaneApi>[0]['scopeBackups'],
  });
  await host.admin.createTenant(staff, { id: t, slug: `sl-${t.toLowerCase()}`, name: 'Schema loss' });
  await host.admin.grantEntitlement(staff, t, 'module-objects');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'module-objects' });
  await host.admin.activateScope(staff, t, s);
  await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('mo/insert', { id: 'a', who: 'x', lead: 1 });
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('refuses a dump with no word about its objects, then loads it when a person accepts that, and records why', async () => {
  const dump = await host.admin.exportScope(staff, t, s);
  // A file that says it looked for objects and names none for its tables: no export writes it.
  const old = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
  const refused = await restore(old);
  expect(refused.status).toBe(422);
  expect(JSON.stringify(await refused.json())).toMatch(/does not say which indexes, triggers and views .*mo_ledger.* had; the scope now has the unique index mo_one_lead, the guard trigger mo_no_update, which would be gone; nothing was loaded/);
  expect((await restore({ ...old, acceptSchemaLoss: { reason: ' ' } })).status).toBe(400);
  const accepted = await restore({ ...old, acceptSchemaLoss: { reason: 'the only copy left' } });
  expect(accepted.status).toBe(200);
  const [row] = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope');
  expect(row?.after).toMatchObject({
    acceptSchemaLossAsked: 'the only copy left',
    schemaRecord: { reason: 'the only copy left', lacking: expect.arrayContaining(['unique index mo_one_lead']) },
  });
});

it("refuses a held backup with no word about its objects, and restores it with a person's reason, which its admin row records", async () => {
  // A scope of its own, whole: the test above left `s` without its index.
  const own = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: own, vertical: 'module-objects' });
  await host.admin.activateScope(staff, t, own);
  const dump = await host.admin.exportScope(staff, t, own);
  held = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
  const refused = await restoreHeld(undefined, asStaff, own);
  expect(refused.status).toBe(422);
  expect(JSON.stringify(await refused.json())).toMatch(/does not say which indexes, triggers and views .*mo_ledger.* had; the scope now has the unique index mo_one_lead, the guard trigger mo_no_update, which would be gone; nothing was loaded/);
  expect((await restoreHeld({ acceptSchemaLoss: { reason: '' } }, asStaff, own)).status).toBe(400);
  const accepted = await restoreHeld({ acceptSchemaLoss: { reason: 'the backup too large to download' } }, asStaff, own);
  expect(accepted.status).toBe(200);
  const rows = (await host.admin.auditLog(staff, { scopeId: own })).filter((r) => r.action === 'restoreScope');
  expect(rows.map((r) => r.after)).toContainEqual(
    expect.objectContaining({ schemaRecord: expect.objectContaining({ reason: 'the backup too large to download' }) }),
  );
});

it("refuses a tenant's own word past the guard, on the restore and on a held backup's restore, with nothing loaded", async () => {
  const dump = await host.admin.exportScope(staff, t, s);
  const old = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
  const before = (await host.admin.auditLog(staff, { scopeId: s })).length;
  const refused = await restore({ ...old, acceptSchemaLoss: { reason: 'mine' } }, asTenant);
  expect(refused.status).toBe(403);
  expect(JSON.stringify(await refused.json())).toMatch(/only platform staff/);
  held = old;
  expect((await restoreHeld({ acceptSchemaLoss: { reason: 'mine' } }, asTenant)).status).toBe(403);
  expect((await host.admin.auditLog(staff, { scopeId: s })).length).toBe(before);
});

it('loads an uploaded file that names none of the app\'s schema with no reason asked, and its answer names what was not put back', async () => {
  // A scope of its own, whole: the tests above left `s` without its index.
  const fresh = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: fresh, vertical: 'module-objects' });
  await host.admin.activateScope(staff, t, fresh);
  const dump = await host.admin.exportScope(staff, t, fresh);
  const file = { ...dump, tables: dump.tables.map(({ objects: _o, objectKinds: _k, ...table }) => table) };
  const loaded = await app.request(`/tenants/${t}/scopes/${fresh}/restore`, { method: 'POST', headers: await asTenant(), body: JSON.stringify(file) });
  expect(loaded.status).toBe(200);
  const body = (await loaded.json()) as { schemaRecord?: { reason?: string; lacking?: string[] } };
  expect(body.schemaRecord).toMatchObject({ reason: UPLOADED_FILE_REASON, lacking: expect.arrayContaining(['unique index mo_one_lead']) });
  const [row] = (await host.admin.auditLog(staff, { scopeId: fresh, action: 'restoreScope', order: 'desc', limit: 1 }));
  expect(row?.after).toMatchObject({ schemaRecord: { reason: UPLOADED_FILE_REASON } });
  // A held backup is no upload: the same tables are judged by the guard alone.
  held = file;
  expect((await restoreHeld()).status).toBe(422);
});
