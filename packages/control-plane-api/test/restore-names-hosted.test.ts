// A restore into a scope its own deployment serves: the refusal, the admin row and the answer name what the
// DEPLOYMENT holds that the load does not put back. This host's copy of such a scope is a placeholder, and an app
// on an older build answers no record of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, UPLOADED_FILE_REASON, ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const NOTES = 'CREATE TABLE notes (id TEXT, lead INTEGER)';
const ONE_LEAD = 'CREATE UNIQUE INDEX notes_one_lead ON notes (lead)';
let dir: string;
let host: SqliteScopeHost;
let app: ReturnType<typeof createControlPlaneApi>;
/** The deployment's own store, on a build that answers no schema record. */
let serving: Database.Database;
/** Whether that build puts back the objects a dump names, and whether it answers the read-only query. */
let replays = true;
let answersQuery = true;

const deployment = new VerticalClient({
  platformSecret: 'secret',
  fetch: (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/internal/query' && answersQuery) {
      const stmt = serving.prepare((JSON.parse(String(init!.body)) as { sql: string }).sql);
      return Response.json({ columns: stmt.columns().map((c) => c.name), rows: stmt.raw().all(), truncated: false });
    }
    if (path === '/internal/restore') {
      const { tables } = JSON.parse(String(init!.body)) as { tables: ScopeDumpTable[] };
      serving.exec('DROP TABLE notes');
      for (const table of tables) {
        serving.exec(table.ddl);
        if (replays) for (const o of table.objects ?? []) serving.exec(o.ddl);
      }
      return Response.json({ tables: tables.length });
    }
    return new Response('no such route in this build', { status: 404 });
  }) as unknown as typeof fetch,
});

const restore = async (table: Partial<ScopeDumpTable>, more: object = {}) =>
  app.request(`/tenants/${t}/scopes/${s}/restore`, {
    method: 'POST',
    headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
    body: JSON.stringify({
      tenantId: t, scopeId: s, capturedAt: '2026-12-27T02:00:00.000Z', ...more,
      tables: [{ name: 'notes', ddl: NOTES, columns: ['id', 'lead'], rows: [], ...table }],
    }),
  });
const lastRow = async () => (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope').at(-1)?.after;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-names-hosted-'));
  host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVertical: async () => deployment });
  await host.admin.createTenant(staff, { id: t, slug: `nh-${t.toLowerCase()}`, name: 'Names hosted' });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'notes' });
  await host.admin.activateScope(staff, t, s);
});
beforeEach(() => {
  serving = new Database(':memory:');
  serving.exec(`${NOTES}; ${ONE_LEAD}`);
  [replays, answersQuery] = [true, true];
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('names the index the deployment holds in the refusal, and in the admin row and the answer once it is accepted', async () => {
  // It says it looked for objects and names none for its table, so it is no plain uploaded file.
  const silent = { objectKinds: ['index', 'trigger', 'view'] as const } as unknown as Partial<ScopeDumpTable>;
  const refused = await restore(silent);
  expect(refused.status).toBe(422);
  expect(JSON.stringify(await refused.json())).toContain('the scope now has the unique index notes_one_lead, which would be gone; nothing was loaded');
  const loaded = await restore(silent, { acceptSchemaLoss: { reason: 'the only copy left' } });
  expect(loaded.status).toBe(200);
  const record = { reason: 'the only copy left', lacking: ['unique index notes_one_lead'] };
  expect(await loaded.json()).toMatchObject({ schemaRecord: record });
  expect(await lastRow()).toMatchObject({ schemaRecord: record });
});

it('says what a build that puts no objects back has lost, though the file names them', async () => {
  replays = false;
  const loaded = await restore({ objects: [{ type: 'index', name: 'notes_one_lead', ddl: ONE_LEAD }], objectKinds: ['index', 'trigger', 'view'] });
  expect(loaded.status).toBe(200);
  expect(await loaded.json()).toMatchObject({ schemaRecord: { lacking: ['unique index notes_one_lead'] } });
});

it('answers no record for a whole load, and none where the deployment cannot be read, which stops no restore', async () => {
  const whole = await restore({ objects: [{ type: 'index', name: 'notes_one_lead', ddl: ONE_LEAD }], objectKinds: ['index', 'trigger', 'view'] });
  expect(whole.status).toBe(200);
  expect(await whole.json()).not.toHaveProperty('schemaRecord');
  answersQuery = false;
  const unread = await restore({});
  expect(unread.status).toBe(200);
  expect(await unread.json()).not.toHaveProperty('schemaRecord');
  expect(await lastRow()).toMatchObject({ schemaRecord: { reason: UPLOADED_FILE_REASON } });
});
