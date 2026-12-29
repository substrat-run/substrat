/**
 * Contract suite: a copied scope keeps its schema. Every path that writes a scope's database other than
 * its migrations — a restore in place, a fork from a dump, a snapshot — drops or creates the tables and
 * carries the migration journal, so a migration that made an index, a trigger or a view never runs
 * again there. Whatever such a path leaves out is gone for good, and an index gone only shows as a
 * full scan. So each path is held to the schema itself: every table, index, trigger and view in
 * `sqlite_master` after it is the one the source had. The fixture is `schemaCarryMod`, whose first
 * migration makes its table and each kind of object in one step.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SCOPE_QUERY_ROW_MAX, platformActorId, principalId, scopeId, tenantId, type PlatformActorId, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { schemaCarryLaterMod, schemaCarryMod } from './schema-carry.js';

/** A load's working tables come and go with it; SQLite's and a runtime's own are not the scope's. */
const SCHEMA_QUERY = `SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'
    AND name NOT GLOB '_substrat_stage*' AND name NOT GLOB '_substrat_capture*'
  ORDER BY type, name`;

/** A host's own paths besides the contract's three, each copying the scope it is handed and naming where the copy is. */
export type SchemaCarryPaths = readonly (readonly [string, (host: ScopeHost, staff: PlatformActorId, tenant: TenantId, s: ScopeId) => Promise<ScopeId>])[];

export function schemaCarryContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  extraPaths: SchemaCarryPaths = [],
  /** The host migrates a module registered after its scopes exist (the pure host), so the app's next migration can run after a restore. */
  { lateModules = false }: { lateModules?: boolean } = {},
): void {
  describe(`a copied scope keeps its tables, indexes, triggers and views: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const anyone = principalId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(schemaCarryMod);
      await host.admin.createTenant(staff, { id: t, slug: `sc-${t.toLowerCase()}`, name: 'Schema carry' });
      await host.admin.grantEntitlement(staff, t, 'schema-carry');
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    /** The schema as rows, the SQL with its whitespace folded (a load replays comment-blanked DDL). */
    const schemaOf = async (tenant: TenantId, s: ScopeId): Promise<string[]> => {
      // Read in pages: a host that migrates every module it knows into each scope holds more than one read's rows.
      const rows: unknown[][] = [];
      for (let page: unknown[][] = []; rows.length === 0 || page.length === SCOPE_QUERY_ROW_MAX; ) {
        page = (await host.admin.queryScope(staff, tenant, s, { sql: `${SCHEMA_QUERY} LIMIT ${SCOPE_QUERY_ROW_MAX} OFFSET ${rows.length}` })).rows;
        rows.push(...page);
        if (page.length === 0) break;
      }
      return rows.map(([type, name, table, sql]) => `${type} ${name} on ${table}: ${String(sql ?? '').replace(/\s+/g, ' ').trim()}`);
    };

    /** A scope with two rows, and its schema. */
    const source = async (): Promise<{ s: ScopeId; before: string[] }> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'schema-carry' });
      await host.admin.activateScope(staff, t, s);
      const stub = await host.getScope(anyone, t, s);
      await stub.invoke('sc/insert', { id: 'a', kind: 'k', code: 'A', size: 5 });
      await stub.invoke('sc/insert', { id: 'b', kind: 'k', code: 'B', size: 50 });
      const before = await schemaOf(t, s);
      // The fixture's own objects are there to lose: one of each kind, and three views.
      expect(before.filter((r) => / sc_/.test(r.split(' on ')[0]!)).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual([
        'index sc_items_big',
        'index sc_items_code',
        'index sc_items_kind',
        'table sc_items',
        'table sc_kinds',
        'trigger sc_items_no_delete',
        'view sc_big',
        'view sc_big_labelled',
        'view sc_labelled',
      ]);
      return { s, before };
    };

    const paths: (readonly [string, (s: ScopeId) => Promise<ScopeId>])[] = [
      [
        'a restore in place from its own dump',
        async (s: ScopeId) => {
          await host.restoreScope(staff, t, s, await host.admin.exportScope(staff, t, s));
          return s;
        },
      ],
      [
        'a fork from a dump into a new scope',
        async (s: ScopeId) => {
          const fork = scopeId.parse(ulid());
          await host.importScope(staff, { tenantId: t, scopeId: fork, vertical: 'schema-carry' }, await host.admin.exportScope(staff, t, s));
          return fork;
        },
      ],
      ['a snapshot', async (s: ScopeId) => host.snapshotScope(staff, t, s)],
      ...extraPaths.map(([name, path]) => [name, (s: ScopeId) => path(host, staff, t, s)] as const),
    ];
    it.each(paths)('%s', async (_path, copy) => {
      const { s, before } = await source();
      const dest = await copy(s);
      expect(await schemaOf(t, dest)).toEqual(before);
    });

    /** The source's own dump, as `edit` leaves its tables. */
    const dumpOf = async (s: ScopeId, edit: (tables: ScopeDumpTable[]) => ScopeDumpTable[]) => {
      const dump = await host.admin.exportScope(staff, t, s);
      return { ...dump, tables: edit(dump.tables) };
    };
    const withoutViews = (x: ScopeDumpTable): ScopeDumpTable => (x.objects ? { ...x, objects: x.objects.filter((o) => o.type !== 'view') } : x);

    it("refuses a dump written before views were carried, naming the views the app's migrations make; with a person's word it loads and leaves no view behind", async () => {
      const { s } = await source();
      // As an export from before views: no word that it looked for them, and no sc_kinds either.
      const old = await dumpOf(s, (tables) => tables.filter((x) => x.name !== 'sc_kinds').map(({ objectKinds: _, ...x }) => withoutViews(x)));
      await expect(host.restoreScope(staff, t, s, old)).rejects.toThrow(
        /the dump does not say whether it holds the views (.*, )?sc_big, sc_labelled, sc_big_labelled, which the app's migrations make; the scope now has (.*, )?the table sc_kinds, the view sc_big, the view sc_big_labelled, the view sc_labelled, which would be gone; nothing was loaded/,
      );
      expect((await schemaOf(t, s)).filter((r) => r.startsWith('view sc_'))).toHaveLength(3);
      await host.restoreScope(staff, t, s, old, { acceptSchemaLoss: { reason: 'a dump from before views' } });
      // Every view went before the tables: none is left reading the table the load did not bring.
      expect((await schemaOf(t, s)).filter((r) => r.startsWith('view '))).toEqual([]);
    });

    it('refuses a dump whose view reads a table the load does not bring, and the scope keeps its tables and views', async () => {
      const { s, before } = await source();
      const partial = await dumpOf(s, (tables) => tables.filter((x) => x.name !== 'sc_kinds'));
      await expect(host.restoreScope(staff, t, s, partial)).rejects.toThrow(/the view "sc_(big_)?labelled" could not be put back over the tables the load holds/);
      expect(await schemaOf(t, s)).toEqual(before);
      // With a person's reason it loads: the views that cannot be read are left out, and its admin row names them.
      const reason = 'the source had lost sc_kinds';
      await host.restoreScope(staff, t, s, partial, { acceptSchemaLoss: { reason } });
      expect((await schemaOf(t, s)).filter((r) => r.startsWith('view sc_')).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual(['view sc_big']);
      const rows = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope');
      expect(rows.at(-1)?.after).toMatchObject({ schemaRecord: { reason, skipped: expect.arrayContaining(['sc_labelled', 'sc_big_labelled']) } });
    });

    // Provisioned, migrated, its own dump taken and restored into it moments later, then the app's next migration.
    it.runIf(lateModules)("keeps a restored scope's objects when the app's next migration runs after the restore", async () => {
      const { s, before } = await source();
      await host.restoreScope(staff, t, s, await host.admin.exportScope(staff, t, s));
      host.registerModule(schemaCarryLaterMod);
      await (await host.getScope(anyone, t, s)).invoke('sc-later/insert', { id: 'x', item: 'a' });
      const after = await schemaOf(t, s);
      expect(after.filter((r) => !/ sc_later/.test(r.split(' on ')[0]!) && !/_substrat_migrations|_substrat_meta/.test(r))).toEqual(
        before.filter((r) => !/_substrat_migrations|_substrat_meta/.test(r)),
      );
      expect(after.filter((r) => / sc_later/.test(r.split(' on ')[0]!)).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual([
        'index sc_later_item',
        'table sc_later',
      ]);
    });
  });
}
