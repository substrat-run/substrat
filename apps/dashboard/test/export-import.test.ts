import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MASKED_DUMP_MARKER, MASKED_RESTORE_REFUSAL, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type ScopeStoreRunner } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MODULES, provisionDashboard, type DashboardNode } from '../src/index.js';
import { exportAppData, restoreAppData, listAppSnapshots } from '../src/provision.js';
import { walkAll } from '../src/walk-all.js';

/**
 * The Export & import card's backend, embedded mode (preview-and-snapshots.md §8):
 * the check-then-effect helpers the worker's `/export` and `/restore` routes call.
 * Authorization runs in the caller's own dashboard scope (`dashboard/export-app-data`
 * gates on dashboard:provision-app, `dashboard/restore-app-data` on the owner's and
 * admin's dashboard:restore-app-data, #2573); the effect is the
 * platform's exportScope/restoreScope. Connected mode routes the same calls through
 * the tenant-narrowed control plane — that seam is covered by authority.test.ts.
 */
describe('Dashboard export & import — dump out, dump in, safety copy', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let staff = platformActorId.parse(ulid());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-export-import-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    staff = platformActorId.parse(ulid());
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const makeTeamWithApp = async (): Promise<{ node: DashboardNode; appScope: ReturnType<typeof scopeId.parse> }> => {
    const node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug: 'acme',
      name: 'Acme',
    });
    const appScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: node.tenantId, scopeId: appScope, vertical: 'callout' });
    await host.admin.activateScope(staff, node.tenantId, appScope);
    return { node, appScope };
  };

  it('exports the app as a full dump — embedded mode has no trust boundary to mask behind', async () => {
    const { node, appScope } = await makeTeamWithApp();
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    expect(dump.masked).toBe(false);
    expect(dump.tenantId).toBe(node.tenantId);
    expect(dump.scopeId).toBe(appScope);
    // The `_substrat_*` spine travels with the dump — a restore must carry the
    // event/migration state, not just the vertical's tables.
    expect(dump.tables.some((t) => t.name.startsWith('_substrat_'))).toBe(true);
  });

  it('exports and restores a non-empty embedded scope store with the app dump', async () => {
    const { node, appScope } = await makeTeamWithApp();
    await host.close();
    let storeRows = [['saved']];
    let staged: string[][] = [];
    const runner: ScopeStoreRunner = {
      driver: 'counter',
      async start() {},
      async stop() {},
      async invoke(_address, request) {
        if (request.operation === 'substrat.export-page') return { result: { tables: [{
          name: 'held', ddl: 'CREATE TABLE held (id TEXT)', columns: ['id'], rows: storeRows,
        }], next: null, revision: JSON.stringify(storeRows) } };
        if (request.operation === 'substrat.stage-page') {
          const tables = Reflect.get(request.input ?? {}, 'tables') as { rows: string[][] }[];
          staged = tables[0]!.rows;
          return { result: { staged: true } };
        }
        if (request.operation === 'substrat.commit-stage') {
          storeRows = staged;
          return { result: { tables: 1 } };
        }
        return { result: { bytes: storeRows.length } };
      },
    };
    host = new SqliteScopeHost({ dir, scopeStores: { runners: [{ binding: 'GRAPH', runner }] } });
    for (const module of MODULES) host.registerModule(module);

    const dump = await exportAppData(host, { node, appScopeId: appScope });
    expect(dump.stores).toEqual([{ binding: 'GRAPH', driver: 'counter', tables: [{
      name: 'held', ddl: 'CREATE TABLE held (id TEXT)', columns: ['id'], rows: [['saved']],
    }] }]);
    storeRows = [['changed']];
    await restoreAppData(host, { node, appScopeId: appScope, tables: dump.tables, stores: dump.stores });
    expect(storeRows).toEqual([['saved']]);
    expect((await exportAppData(host, { node, appScopeId: appScope })).stores).toEqual(dump.stores);
  });

  it('restore replaces the data wholesale — after forking a TTL’d safety copy', async () => {
    const { node, appScope } = await makeTeamWithApp();
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    // A local-world shape: the pulled spine plus a table of the uploader's own.
    const tables = [
      ...dump.tables,
      {
        name: 'imported_notes',
        ddl: 'CREATE TABLE imported_notes (id TEXT PRIMARY KEY, body TEXT)',
        columns: ['id', 'body'],
        objects: [],
        rows: [['n1', 'hello from local dev']],
      },
    ];

    const result = await restoreAppData(host, { node, appScopeId: appScope, tables });
    expect(result.restored).toBe(appScope);
    expect(result.tables).toBe(tables.length);

    // The scope now serves the uploaded data…
    const q = await host.admin.queryScope(staff, node.tenantId, appScope, {
      sql: 'SELECT body FROM imported_notes',
    });
    expect(q.rows).toEqual([['hello from local dev']]);

    // …and the pre-restore state survives as the named safety copy, with a TTL.
    const copies = await listAppSnapshots(host, { node, appScopeId: appScope });
    expect(copies).toHaveLength(1);
    expect(copies[0]!.id).toBe(result.safetyCopyId);
    expect(copies[0]!.forkedFrom).toBe(appScope);
    expect(copies[0]!.expiresAt).not.toBeNull();
    // The trail's restore row names that copy, the one to back out to.
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope });
    expect(events.find((e) => e.kind === 'data-restored')?.detail).toContain(result.safetyCopyId);
  });

  it.each(['carries the mark', 'only says so'])('refuses a masked export that %s over the app, before the safety copy', async (how) => {
    const { node, appScope } = await makeTeamWithApp();
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    const file = how === 'only says so' ? { tables: dump.tables, masked: true } : { tables: [...dump.tables, MASKED_DUMP_MARKER] };
    await expect(restoreAppData(host, { node, appScopeId: appScope, ...file })).rejects.toThrow(MASKED_RESTORE_REFUSAL);
    expect(await listAppSnapshots(host, { node, appScopeId: appScope })).toEqual([]);
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope });
    expect(events.map((e) => e.kind)).not.toContain('data-restored');
  });

  it("an upload naming its real source re-points exactly; with no provenance it falls back (#1869)", async () => {
    // A world captured from ANOTHER scope: its scope-level grant names that scope, and a
    // pre-#1856 entity grant typed exactly `scope` rides along.
    const { node, appScope } = await makeTeamWithApp();
    const source = scopeId.parse(ulid());
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    const planted = (tables: typeof dump.tables) =>
      tables.map((t) =>
        t.name !== '_substrat_tuples'
          ? t
          : {
              ...t,
              rows: [
                ...t.rows,
                t.columns.map((c) => ({ subject: 'principal:ann', relation: 'role:admin', object: `scope:${source}` })[c] ?? null),
                t.columns.map((c) => ({ subject: 'principal:bob', relation: 'granted:x:read', object: 'scope:e-1' })[c] ?? null),
              ],
            },
      );
    const objectOf = async (subject: string) => {
      const q = await host.admin.queryScope(staff, node.tenantId, appScope, {
        sql: `SELECT object FROM _substrat_tuples WHERE subject = '${subject}'`,
      });
      return q.rows.map((r) => r[0]);
    };

    await restoreAppData(host, { node, appScopeId: appScope, tables: planted(dump.tables), sourceScopeId: source });
    expect(await objectOf('principal:ann')).toEqual([`scope:${appScope}`]);
    expect(await objectOf('principal:bob')).toEqual(['scope:e-1']);

    // Twin: the same upload with no provenance falls back, as before, and moves `scope:e-1` too.
    await restoreAppData(host, { node, appScopeId: appScope, tables: planted(dump.tables) });
    expect(await objectOf('principal:ann')).toEqual([`scope:${appScope}`]);
    expect(await objectOf('principal:bob')).toEqual([`scope:${appScope}`]);
  });

  it('an upload the load would refuse for its schema is refused before the safety copy, saying what to do', async () => {
    const { node, appScope } = await makeTeamWithApp();
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    // A file that says it looked for indexes, triggers and views and still names none for a table: no
    // export writes that, so it is judged as it is, and refused.
    const mixed = dump.tables.map(({ objects: _, ...table }) => table);
    await expect(restoreAppData(host, { node, appScopeId: appScope, tables: mixed })).rejects.toThrow(
      / had\. The app was not changed\. Ask support, who can load it with a written reason\.$/,
    );
    expect(await listAppSnapshots(host, { node, appScopeId: appScope })).toHaveLength(0);
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    expect((await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope })).some((e) => e.kind === 'data-restored')).toBe(false);
  });

  it('a file that names none of the app\'s schema, as every export before it, loads and names what was not put back', async () => {
    const { node, appScope } = await makeTeamWithApp();
    const dump = await exportAppData(host, { node, appScopeId: appScope });
    const old = dump.tables.map(({ objects: _o, objectKinds: _k, ...table }) => table);
    const out = await restoreAppData(host, { node, appScopeId: appScope, tables: old });
    // Each named as the person reads it, a unique index as unique.
    const held = dump.tables.flatMap((t) => (t.objects ?? []).map((o) => `${/^\s*create\s+unique\s/i.test(o.ddl) ? 'unique ' : ''}${o.type} ${o.name}`));
    expect(held.length).toBeGreaterThan(0);
    expect(out.notPutBack).toEqual(held);
    expect(await listAppSnapshots(host, { node, appScopeId: appScope })).toHaveLength(1);
  });

  it('a caller with no role in the team can neither export nor restore, and a refused restore forks nothing', async () => {
    const { node, appScope } = await makeTeamWithApp();
    const stranger: DashboardNode = { ...node, principal: principalId.parse(ulid()) };

    await expect(exportAppData(host, { node: stranger, appScopeId: appScope })).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      restoreAppData(host, { node: stranger, appScopeId: appScope, tables: [] }),
    ).rejects.toThrow(/permission denied/);
    // The refusal came before the safety fork — nothing was created.
    expect(await listAppSnapshots(host, { node, appScopeId: appScope })).toHaveLength(0);
  });
});
