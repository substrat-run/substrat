/** An uploaded file that names none of the app's objects, loaded after a later migration made indexes it does not know of: the next migration pass keeps what that migration made. */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moduleManifest, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { uploadedFileAccept, ulid, undeclaredOperations, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';
const V1 = [{ version: '0001', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);' }, { version: '0002', sql: 'CREATE INDEX notes_id2 ON notes (id, body);' }];
const VIEW = { version: '0003', sql: 'CREATE VIEW v_notes AS SELECT id FROM notes;' };
const LATER = { version: '0004', sql: 'CREATE INDEX notes_body ON notes (body); CREATE UNIQUE INDEX notes_u ON notes (body, id);' };
const mod = (migrations: typeof V1) => ({
  manifest: moduleManifest.parse({ id: '@test/up', version: '1.0.0', kernelContract: '^0.0.1', permissions: [], events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'up' }),
  migrations, ...undeclaredOperations('a test module', { 'up/x': (() => 1) as OperationHandler<never, unknown> }),
});
const close: (() => unknown)[] = [];
afterEach(async () => { for (const c of close.splice(0).reverse()) await c(); });
for (const [name, first, then] of [['later indexes', V1, [...V1, LATER]], ['a view made by the migrations', [...V1, VIEW], [...V1, VIEW, LATER]]] as const) {
  it(`an old file after a later migration, then the pass: ${name}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-later-')); close.push(() => rmSync(dir, { recursive: true, force: true }));
    const staff = platformActorId.parse(ulid()); const t = tenantId.parse(ulid()); const s = scopeId.parse(ulid());
    let host = new SqliteScopeHost({ dir }); host.registerModule(mod([...first]));
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' }); await host.admin.grantEntitlement(staff, t, 'up');
    await host.provisionScope(staff, { tenantId: t, scopeId: s }); await host.admin.activateScope(staff, t, s); await host.migrateScope(t, s);
    const names = async () => (await host.admin.queryScope(staff, t, s, { sql: "SELECT name FROM sqlite_master WHERE name GLOB '*notes*' AND type <> 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name" })).rows.map((r) => r[0]);
    const d = await host.admin.exportScope(staff, t, s);
    const old = { ...d, tables: d.tables.map(({ objects: _o, objectKinds: _k, ...x }) => x) };
    await host.close(); host = new SqliteScopeHost({ dir }); host.registerModule(mod([...then])); close.push(() => host.close());
    await host.migrateScope(t, s);
    expect(await names()).toEqual(expect.arrayContaining(['notes_body', 'notes_u']));
    await expect(host.restoreScope(staff, t, s, old)).rejects.toThrow(/does not say which/);
    await host.restoreScope(staff, t, s, old, { acceptSchemaLoss: uploadedFileAccept(old.tables)! });
    await host.migrateScope(t, s);
    expect(await names()).toEqual(['notes_body', 'notes_u']);
  });
}
