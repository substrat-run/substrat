/**
 * Contract suite for a module's own indexes and triggers across a restore (#2820). A restore drops
 * every module table and replays it from the dump; the migrations that made the table's indexes and
 * triggers are journaled, so they never run again. The dump carries them, and a restore puts back
 * the ones that hold invariants: here a partial unique index and an append-only trigger, judged by
 * what they refuse afterwards. A trigger that writes, planted in the dump, refuses a restore unless a
 * person says so, and is then left out and named in the restore's admin row. A fork, a copy for
 * trying, loads past it and names it in its answer and admin row. The fixture is `moduleObjectsMod`.
 *
 * `audited`: the host's restore row records what its load did with them. A host whose scope has a
 * vertical and a control plane does not: the scope is loaded again in its deployment after the row
 * is written, so the host's own copy would say nothing true there, and the row records nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type ScopeDump } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { moduleObjectsMod } from './module-objects.js';

export function moduleObjectsContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  { audited }: { audited: boolean },
): void {
  const audit = (record: unknown) => (audited ? record : undefined);
  describe(`a module's own indexes and triggers across a restore (#2820): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const anyone = principalId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(moduleObjectsMod);
      await host.admin.createTenant(staff, { id: t, slug: `mo-${t.toLowerCase()}`, name: 'Module objects' });
      await host.admin.grantEntitlement(staff, t, 'module-objects');
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    /** A scope holding one lead, restored in place from its own dump as `edit` leaves it. */
    const restored = async (edit: (dump: ScopeDump) => ScopeDump = (d) => d, refusedFirst?: RegExp) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'module-objects' });
      await host.admin.activateScope(staff, t, s);
      const stub = await host.getScope(anyone, t, s);
      await stub.invoke('mo/insert', { id: 'a', who: 'x', lead: 1 });
      const dump = edit(await host.admin.exportScope(staff, t, s));
      if (refusedFirst) await expect(host.restoreScope(staff, t, s, dump)).rejects.toThrow(refusedFirst);
      await host.restoreScope(staff, t, s, dump, refusedFirst ? { acceptSchemaLoss: { reason: 'a load past the guard' } } : undefined);
      const [entry] = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope');
      return { stub, moduleObjects: (entry?.after as { moduleObjects?: unknown }).moduleObjects };
    };

    // A trigger that refuses AND writes counts as one that writes: a load cannot put it back.
    const COUNTS = {
      type: 'trigger' as const,
      name: 'mo_count',
      ddl: "CREATE TRIGGER mo_count AFTER INSERT ON mo_ledger BEGIN SELECT RAISE(ABORT, 'too many') WHERE NEW.lead > 5; UPDATE mo_counter SET n = n + 1; END",
    };
    const withCounts = (dump: ScopeDump): ScopeDump => ({
      ...dump,
      tables: dump.tables.map((table) => (table.name === 'mo_ledger' ? { ...table, objects: [...table.objects!, COUNTS] } : table)),
    });

    it('refuses a dump naming a trigger it cannot put back, and with a person’s word puts back the rest and names the one it left out', async () => {
      const { stub, moduleObjects } = await restored(
        withCounts,
        /load refused: it names trigger mo_count, which a load cannot put back; nothing was loaded/,
      );
      await expect(stub.invoke('mo/insert', { id: 'b', who: 'x', lead: 1 })).rejects.toThrow(/UNIQUE constraint failed/);
      await expect(stub.invoke('mo/demote', { id: 'a' })).rejects.toThrow(/append-only/);
      // The counting trigger was not put back: an insert the index admits leaves the count alone.
      await stub.invoke('mo/insert', { id: 'c', who: 'x', lead: 0 });
      expect(await stub.invoke('mo/count', undefined)).toBe(0);
      // Counted over the whole dump: on a host that migrates every kit module into a scope, other
      // tables carry their own indexes too.
      expect(moduleObjects).toEqual(audit({ carried: expect.any(Number), skipped: ['mo_count'] }));
    });

    it('a fork, a copy for trying, loads past a trigger it cannot put back, and its answer and admin row name it', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'module-objects' });
      await host.admin.activateScope(staff, t, s);
      await (await host.getScope(anyone, t, s)).invoke('mo/insert', { id: 'a', who: 'x', lead: 1 });
      const fork = scopeId.parse(ulid());
      const answer = await host.importScope(staff, { tenantId: t, scopeId: fork, vertical: 'module-objects' }, withCounts(await host.admin.exportScope(staff, t, s)));
      expect(answer).toMatchObject({ skippedObjects: ['mo_count'] });
      const copy = await host.getScope(anyone, t, fork);
      // The guards came along; the counting trigger did not.
      await expect(copy.invoke('mo/insert', { id: 'b', who: 'x', lead: 1 })).rejects.toThrow(/UNIQUE constraint failed/);
      await copy.invoke('mo/insert', { id: 'c', who: 'x', lead: 0 });
      expect(await copy.invoke('mo/count', undefined)).toBe(0);
      const [row] = (await host.admin.auditLog(staff, { scopeId: fork })).filter((r) => r.action === 'importScope');
      expect(row?.after).toMatchObject({ skippedObjects: ['mo_count'] });
    });

    it("refuses a dump whose own rows break its unique index, and the scope keeps its rows and its index", async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'module-objects' });
      await host.admin.activateScope(staff, t, s);
      const stub = await host.getScope(anyone, t, s);
      await stub.invoke('mo/insert', { id: 'a', who: 'x', lead: 1 });
      const dump = await host.admin.exportScope(staff, t, s);
      const broken = {
        ...dump,
        tables: dump.tables.map((table) => (table.name === 'mo_ledger' ? { ...table, rows: [...table.rows, ['b', 'x', 1]] } : table)),
      };
      await expect(host.restoreScope(staff, t, s, broken)).rejects.toThrow(/could not be put back over the dump's own rows/);
      // The load rolled back whole: `b` never landed, and the index still refuses a second lead.
      await stub.invoke('mo/insert', { id: 'b', who: 'y', lead: 0 });
      await expect(stub.invoke('mo/insert', { id: 'c', who: 'x', lead: 1 })).rejects.toThrow(/UNIQUE constraint failed/);
    });

    it('refuses a dump written before objects were carried, and loads it when a person accepts that, recording what the scope held and the dump did not', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'module-objects' });
      await host.admin.activateScope(staff, t, s);
      const stub = await host.getScope(anyone, t, s);
      await stub.invoke('mo/insert', { id: 'a', who: 'x', lead: 1 });
      const dump = await host.admin.exportScope(staff, t, s);
      const old = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
      await expect(host.restoreScope(staff, t, s, old)).rejects.toThrow(
        /load refused: the dump does not say which indexes, triggers and views .* had; the scope now has .*unique index mo_one_lead.*, which would be gone; nothing was loaded/,
      );
      // Refused before the drops: the scope keeps its index.
      await expect(stub.invoke('mo/insert', { id: 'b', who: 'x', lead: 1 })).rejects.toThrow(/UNIQUE constraint failed/);
      await host.restoreScope(staff, t, s, old, { acceptSchemaLoss: { reason: 'the only copy left' } });
      await stub.invoke('mo/insert', { id: 'b', who: 'x', lead: 1 });
      const [entry] = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope');
      expect(entry?.after).toMatchObject(
        audited
          ? {
              moduleObjects: { carried: 'not carried', skipped: [] },
              schemaRecord: {
                reason: 'the only copy left',
                unknown: expect.arrayContaining(['mo_ledger']),
                skipped: [],
                lacking: expect.arrayContaining(['unique index mo_one_lead', 'guard trigger mo_no_update']),
              },
            }
          : {},
      );
      // A scope another deployment serves: what is gone is judged by what that one holds, not by this store.
      const servingObjects = [
        { type: 'table', name: 'mo_ledger', tbl_name: 'mo_ledger', sql: 'CREATE TABLE mo_ledger (id TEXT)' },
        { type: 'index', name: 'mo_served_only', tbl_name: 'mo_ledger', sql: 'CREATE INDEX mo_served_only ON mo_ledger (id)' },
      ];
      await expect(host.restoreScope(staff, t, s, old, { servingObjects })).rejects.toThrow(/ had; the scope now has the index mo_served_only, which would be gone; nothing was loaded/);
      await host.restoreScope(staff, t, s, old, { servingObjects, acceptSchemaLoss: { reason: 'served elsewhere' } });
      const served = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope').map((r) => r.after);
      if (audited) expect(served).toContainEqual(expect.objectContaining({ schemaRecord: expect.objectContaining({ reason: 'served elsewhere', lacking: ['index mo_served_only'] }) }));
    });
  });
}
