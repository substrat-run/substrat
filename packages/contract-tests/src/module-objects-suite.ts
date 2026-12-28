/**
 * Contract suite for a module's own indexes and triggers across a restore (#2820). A restore drops
 * every module table and replays it from the dump; the migrations that made the table's indexes and
 * triggers are journaled, so they never run again. The dump carries them, and a restore puts back
 * the ones that hold invariants: here a partial unique index and an append-only trigger, judged by
 * what they refuse afterwards. A trigger that writes, planted in the dump, is left out, and the
 * restore's admin row names it. The fixture is `moduleObjectsMod`.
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

    const COUNTS = {
      type: 'trigger' as const,
      name: 'mo_count',
      ddl: 'CREATE TRIGGER mo_count AFTER INSERT ON mo_ledger BEGIN UPDATE mo_counter SET n = n + 1; END',
    };

    it('refuses a dump naming a trigger it cannot put back, and with a person’s word puts back the rest and names the one it left out', async () => {
      const { stub, moduleObjects } = await restored(
        (dump) => ({
          ...dump,
          tables: dump.tables.map((table) => (table.name === 'mo_ledger' ? { ...table, objects: [...table.objects!, COUNTS] } : table)),
        }),
        /load refused: it names mo_count, which a load cannot put back; nothing was loaded/,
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
        /load refused: the dump does not say which indexes, triggers and views .* had; nothing was loaded/,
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
    });
  });
}
