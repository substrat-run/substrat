// The governed restore refuses a copy with cells that hold no value, naming each column, and loads them as NULL only
// when platform staff accept that with a reason, which the answer and the admin row give back with the columns.
// `paged-backup.test.ts` has the same for a backup stored in parts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { dumpValuesMod } from '@substrat-run/contract-tests';
import { jsonDump, platformActorId, principalId, scopeId, tenantId, type ScopeDump } from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, UNSAFE_devPlatformActorAuth, mintTenantToken, tenantTokenAuth } from '../src/index.js';
import { mustHoldValue } from '../src/empty-cells.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const TENANT_SECRET = 'restore-empty-cells-tenant-secret';
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const capturedAt = '2026-12-27T02:00:00.000Z';
let dir: string;
let host: SqliteScopeHost;
let app: ReturnType<typeof createControlPlaneApi>;
let dump: ScopeDump;
/** The backup the held-backup store answers with, in one entry. */
let held: ScopeDump;

const post = (path: string, body: unknown, headers: Record<string, string> = { [DEV_ACTOR_HEADER]: staff }) =>
  app.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
/** The dump with `value` in `column` of every row of `table`. */
const withCell = (table: string, column: string, value: unknown): ScopeDump => ({
  ...dump,
  tables: dump.tables.map((d) => (d.name === table ? { ...d, rows: d.rows.map((row) => row.map((cell, i) => (d.columns[i] === column ? value : cell))) } : d)),
});
const bodies = async () => {
  const [items] = (await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('val/read', undefined)) as { body: string; free: string }[][];
  return items!.map((row) => row.body);
};
const restores = async () => (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope').map((r) => r.after);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-empty-cells-'));
  host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(dumpValuesMod);
  const scopeBackups = {
    get: async () => {
      const { tables, ...header } = held;
      return { header: { ...header, stores: header.stores ?? [] }, entries: 1, storeEntries: [], entry: async () => ({ kind: 'page' as const, tables }) };
    },
  };
  app = createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(TENANT_SECRET, staff),
    scopeBackups: scopeBackups as unknown as Parameters<typeof createControlPlaneApi>[0]['scopeBackups'],
  });
  await host.admin.createTenant(staff, { id: t, slug: 'empty-cells', name: 'Empty cells' });
  await host.admin.grantEntitlement(staff, t, 'dump-values');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'dump-values' });
  await host.admin.activateScope(staff, t, s);
  await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('val/fill', undefined);
  dump = await host.admin.exportScope(staff, t, s);
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it.each(['restore', `backups/${capturedAt}/restore`])('POST %s refuses empty cells by column, then loads them as NULL on a reason it records', async (path) => {
  await host.restoreScope(staff, t, s, dump);
  const before = await bodies();
  held = withCell('val_items', 'body', {});
  const send = (more: object = {}) => post(path, path === 'restore' ? { ...jsonDump(held), ...more } : more);

  const refused = await send();
  expect(refused.status).toBe(409);
  expect(await refused.text()).toMatch(/table \\"val_items\\", column \\"body\\" \(9\).*Nothing was loaded.*acceptEmptyCells/);
  expect((await send({ acceptEmptyCells: { reason: ' ' } })).status).toBe(400);
  expect(await bodies()).toEqual(before);

  const reason = `the only copy left, by ${path}`;
  const accepted = await send({ acceptEmptyCells: { reason } });
  expect(accepted.status).toBe(200);
  const emptyCells = [{ table: 'val_items', column: 'body', cells: 9 }];
  expect(await accepted.json()).toMatchObject({ restored: s, emptyCells });
  expect(await bodies()).toEqual(before.map(() => 'null::NULL'));
  expect(await restores()).toContainEqual(expect.objectContaining({ acceptEmptyCellsAsked: reason, emptyCells }));
});

it('accepting empty cells lets nothing else through: a key, a value no column holds, or a tenant credential', async () => {
  await host.restoreScope(staff, t, s, dump);
  const before = await bodies();
  const accept = { acceptEmptyCells: { reason: 'the only copy left' } };
  const key = await post('restore', { ...jsonDump(withCell('val_keyed', 'k', {})), ...accept });
  expect(key.status).toBe(409);
  expect(await key.text()).toMatch(/must hold one.*table \\"val_keyed\\", column \\"k\\" \(5\)/);
  const unknown = await post('restore', { ...jsonDump(withCell('val_items', 'body', { $bytes: '!' })), ...accept });
  expect(unknown.status).toBe(422);
  expect(await unknown.text()).toMatch(/holds a value no database column can hold/);
  const asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: t }) };
  held = withCell('val_items', 'body', {});
  const theirs = await post('restore', { ...jsonDump(held), ...accept }, asTenant);
  expect(theirs.status).toBe(403);
  expect(await theirs.text()).toMatch(/only platform staff.*acceptEmptyCells/);
  expect((await post(`backups/${capturedAt}/restore`, accept, asTenant)).status).toBe(403);
  expect(await bodies()).toEqual(before);
});

it.each<[string, string, boolean]>([
  ['CREATE TABLE a (id TEXT PRIMARY KEY, body BLOB)', 'body', false],
  ['CREATE TABLE a (id TEXT PRIMARY KEY, body BLOB)', 'ID', true],
  ['CREATE TABLE a (n INTEGER NOT NULL, body BLOB not  null DEFAULT (x\'00\'))', 'body', true],
  ['CREATE TABLE a (n INTEGER NOT NULL, body BLOB DEFAULT NULL)', 'body', false],
  ['CREATE TABLE a (body BLOB CHECK (body IS NOT NULL OR 1), n INTEGER)', 'body', false],
  ['CREATE TABLE a (body BLOB, /* , */ n INTEGER NOT NULL -- body\n)', 'body', false],
  ['CREATE TABLE a (x INTEGER, "the, body" BLOB NOT NULL)', 'the, body', true],
  ['CREATE TABLE a (org TEXT, body BLOB, CONSTRAINT pk PRIMARY KEY (org, body)) WITHOUT ROWID', 'body', true],
  ['CREATE TABLE a (org TEXT, body BLOB, UNIQUE (body), PRIMARY KEY (org))', 'body', false],
])('%s: must "%s" hold a value? %s', (ddl, column, must) => {
  expect(mustHoldValue(ddl, column)).toBe(must);
});
