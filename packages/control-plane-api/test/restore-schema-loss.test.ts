// The governed restore refuses a dump that would leave the scope without its own indexes and triggers, naming them,
// and loads it only when a person accepts that with a reason, which the restore's admin row records.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { moduleObjectsMod } from '@substrat-run/contract-tests';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
let app: ReturnType<typeof createControlPlaneApi>;
const restore = (body: unknown) =>
  app.request(`/tenants/${t}/scopes/${s}/restore`, {
    method: 'POST',
    headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-schema-loss-'));
  host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(moduleObjectsMod);
  app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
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
  // A dump written before objects were carried.
  const old = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
  const refused = await restore(old);
  expect(refused.status).toBe(422);
  expect(JSON.stringify(await refused.json())).toMatch(/does not say which indexes, triggers and views .*mo_ledger.* had; nothing was loaded/);
  expect((await restore({ ...old, acceptSchemaLoss: { reason: ' ' } })).status).toBe(400);
  const accepted = await restore({ ...old, acceptSchemaLoss: { reason: 'the only copy left' } });
  expect(accepted.status).toBe(200);
  const [row] = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope');
  expect(row?.after).toMatchObject({
    acceptSchemaLossAsked: 'the only copy left',
    schemaRecord: { reason: 'the only copy left', lacking: expect.arrayContaining(['unique index mo_one_lead']) },
  });
});
