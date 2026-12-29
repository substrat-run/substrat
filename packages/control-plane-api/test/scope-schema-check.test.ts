// The staff check of one scope's indexes and triggers (`scripts/scope-schema`), over the real routes:
// the app that answers is a stand-in holding a journal and a SQLite database of its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { appliedSchemaObjects, compareAppliedSchema, ulid } from '@substrat-run/kernel';
// @ts-expect-error -- a plain script module, without types
import { checkScopeSchema, loadOf, schemaReport } from '../../../scripts/scope-schema/check.mjs';
import { UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const staff = platformActorId.parse(ulid());
const step = (version: string, sql: string) => ({ moduleId: '@test/notes', version, sql });
const TABLE = 'CREATE TABLE notes (id TEXT PRIMARY KEY, owner TEXT);';
const MIGRATIONS = [
  step('0001', `${TABLE} CREATE INDEX notes_owner ON notes (owner); CREATE UNIQUE INDEX notes_one ON notes (owner) WHERE id > 'm';`),
  step('0002', 'CREATE INDEX notes_later ON notes (id, owner);'),
];

describe('the staff check of a scope’s indexes and triggers', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const t = tenantId.parse(ulid());
  /** What the app holds, per test. */
  let journal: { moduleId: string; version: string; appliedAt: string | null }[];
  let scopeDb: DatabaseSync;
  let queries: number;

  const scopeOf = async (migrations: typeof MIGRATIONS | null) => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: 'notes', version: `1.0.${id.toLowerCase()}`, manifestDigest: id, permissionDigest: 'p', deploymentRef: null,
      migrationDigest: await migrationDigestOf({ doClasses: [], migrations: migrations ?? [] }),
      ...(migrations ? { manifestJson: JSON.stringify({ migrations }) } : {}),
    });
    await host.admin.admitVersion(staff, id);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'notes' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, id);
    return s;
  };

  const check = async (s: string, holds: string, applied = MIGRATIONS.map((m) => m.version), appliedAt: (string | null)[] = []) => {
    journal = applied.map((version, i) => ({ moduleId: '@test/notes', version, appliedAt: appliedAt[i] ?? null }));
    scopeDb = new DatabaseSync(':memory:');
    scopeDb.exec(holds);
    queries = 0;
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalVersion: async () =>
        new VerticalClient({
          platformSecret: 'test-secret',
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes('/internal/migrations')) return Response.json(journal);
            queries += 1;
            const rows = scopeDb.prepare((JSON.parse(String(init?.body)) as { sql: string }).sql).all().map((r) => Object.values(r));
            return Response.json({ columns: ['at', 'type', 'name', 'tbl_name', 'sql'], rows, truncated: false });
          },
        }),
    });
    return checkScopeSchema({
      tenant: t,
      scope: s,
      request: async (method: string, path: string, body?: unknown) => {
        const res = await app.request(path, {
          method,
          headers: { 'x-platform-actor': staff, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, body: await res.json() };
      },
      openDatabase: () => {
        const db = new DatabaseSync(':memory:');
        return { exec: (q: string) => db.exec(q), query: (q: string) => db.prepare(q).all(), close: () => db.close() };
      },
      compareAppliedSchema,
      appliedSchemaObjects,
      loadsBefore: '2100-01-01T00:00:00.000Z',
    });
  };

  let scope: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-schema-check-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, name: 'Acme', slug: 'acme' });
    await host.admin.registerVertical(staff, { slug: 'notes', name: 'Notes', source: 'builtin' });
    scope = await scopeOf(MIGRATIONS);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names what an applied migration made and the scope lacks, and prints no SQL', async () => {
    const result = await check(scope, TABLE + MIGRATIONS[1]!.sql);
    expect(result).toMatchObject({
      checked: true, applied: 2, unlisted: 0, expected: 4, different: [], extra: [],
      missing: [{ kind: 'unique index', name: 'notes_one', table: 'notes' }, { kind: 'index', name: 'notes_owner', table: 'notes' }],
    });
    const report = schemaReport(result) as string;
    expect(report).toContain('Missing: 2\n  unique index  notes_one  on notes');
    expect(report).not.toMatch(/create/i);
  });

  it('expects only what the journal says is applied, and counts what the version no longer holds', async () => {
    expect(await check(scope, MIGRATIONS[0]!.sql, ['0001', '0000-gone'])).toMatchObject({ applied: 1, unlisted: 1, missing: [] });
  });

  it('reads past one page of the query route', async () => {
    const more = Array.from({ length: 200 }, (_, i) => `CREATE INDEX own_${i} ON notes (id);`).join('');
    const result = await check(scope, TABLE + more + MIGRATIONS.map((m) => m.sql.replace(TABLE, '')).join(''));
    expect(result).toMatchObject({ missing: [], extra: { length: 200 } });
    expect(queries).toBe(2);
  });

  // The copy an adopt or a rebind makes is no `restoreScope` in the log: its row is the changed route.
  it('foretells what a move to another script removed, from the row the host writes for it', async () => {
    const moved = await scopeOf(MIGRATIONS);
    await host.admin.setScopeServingRef(staff, t, moved, 'script-a');
    const result = await check(moved, TABLE + MIGRATIONS[1]!.sql, ['0001', '0002'], ['2020-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z']);
    expect(result).toMatchObject({ log: { load: { action: 'setScopeServingRef' }, plainBinds: 0 }, missing: { length: 2 }, foretold: { told: true, onlyMissing: [], onlyForetold: [] } });
    expect(schemaReport(result)).toContain('The two answers AGREE.');
  });

  it.each([
    ['a move to another script loses a view', 'setScopeServingRef', 2],
    ['a restore in place keeps it', 'restoreScope', 1],
  ])('foretells that %s', async (_, action, missing) => {
    const steps = [step('0001', `${TABLE} CREATE INDEX notes_owner ON notes (owner); CREATE VIEW seen AS SELECT id FROM notes;`)];
    const s = await scopeOf(steps);
    if (action === 'setScopeServingRef') await host.admin.setScopeServingRef(staff, t, s, 'script-a');
    else await host.restoreScope(staff, t, s, { ...(await host.admin.exportScope(staff, t, s)), tables: [] });
    const result = await check(s, TABLE, ['0001'], ['2020-01-01T00:00:00.000Z']);
    expect(result).toMatchObject({ log: { load: { action } }, foretold: { told: true, missing: { length: missing } } });
  });

  it('foretells nothing where the journal does not date its rows', async () => {
    const moved = await scopeOf(MIGRATIONS);
    await host.admin.setScopeServingRef(staff, t, moved, 'script-a');
    expect(await check(moved, TABLE)).toMatchObject({ checked: true, foretold: { told: false } });
  });

  it.each([
    ['a route that stays', 'setScopeServingRef', { servingRef: 'a' }, { servingRef: 'a' }, null],
    ['a rebind in one write', 'bindScopeVersion', { servingRef: 'a' }, { versionId: 'v', servingRef: 'b' }, 'T2'],
    ['a plain bind', 'bindScopeVersion', null, { versionId: 'v' }, null],
    ['an import, up to when its dump was taken', 'importScope', null, { capturedAt: 'T1' }, 'T1'],
  ])('reads %s', (_, action, before, after, until) => {
    expect(loadOf({ action, at: 'T2', before, after })?.until ?? null).toBe(until);
  });

  it.each([
    ['a version that stores no migrations', async () => scopeOf(null), /no-migration-list/, false],
    ['more SQL than the control plane shows', async () => scopeOf([...MIGRATIONS, step('0003', `CREATE TABLE big (id TEXT); -- ${'x'.repeat(256 * 1024)}`)]), /only part of this version’s 3 migrations/, false],
    ['a journal that names none of its migrations', async () => scopeOf([step('0009', TABLE)]), /names none of this version’s 1 migrations/, false],
    ['a scope that is not there', async () => ulid(), /the scope: 404/, true],
  ])('claims nothing for %s', async (_, make, why, failed) => {
    const result = await check(await make(), TABLE);
    expect(result).toEqual({ checked: false, failed, why: expect.stringMatching(why) });
  });
});
