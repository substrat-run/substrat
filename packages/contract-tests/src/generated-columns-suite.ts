/**
 * Contract suite for a table with generated columns across an export, a restore and a copy. A dump
 * carries the columns a table stores; a column its own DDL generates (VIRTUAL or STORED) is computed
 * again from the others when the rows go back, so a restored table holds the same values, its index
 * over a generated column finds them, and its CHECK that reads one still holds. A dump taken before
 * this rule, which names the generated columns, loads the same way with their values set aside.
 * The fixture is `generatedColumnsMod`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type ScopeDump } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { generatedColumnsMod } from './generated-columns.js';

export function generatedColumnsContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`a table with generated columns across export, restore and copy: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const anyone = principalId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(generatedColumnsMod);
      await host.admin.createTenant(staff, { id: t, slug: `gc-${t.toLowerCase()}`, name: 'Generated columns' });
      await host.admin.grantEntitlement(staff, t, 'generated-columns');
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const ROWS = [
      { id: 'a', qty: 2, price: 5, total: 10, label: 'A' },
      { id: 'b', qty: 3, price: 5, total: 15, label: 'B' },
    ];

    /** A scope holding two items, and its dump as `edit` leaves it. */
    const seeded = async (edit: (dump: ScopeDump) => ScopeDump = (d) => d) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'generated-columns' });
      await host.admin.activateScope(staff, t, s);
      const stub = await host.getScope(anyone, t, s);
      await stub.invoke('gen/put', { id: 'a', qty: 2, price: 5 });
      await stub.invoke('gen/put', { id: 'b', qty: 3, price: 5 });
      return { s, stub, dump: edit(await host.admin.exportScope(staff, t, s)) };
    };

    /** A dump written before dumps left generated columns out: they are named, with values that are wrong. */
    const oldStyle = (dump: ScopeDump): ScopeDump => ({
      ...dump,
      tables: dump.tables.map((table) =>
        table.name === 'gen_items'
          ? { ...table, columns: [...table.columns, 'total', 'label'], rows: table.rows.map((row) => [...row, -1, 'stale']) }
          : table,
      ),
    });

    const holdsAsBefore = async (stub: Awaited<ReturnType<typeof seeded>>['stub']) => {
      await expect(stub.invoke('gen/read', undefined)).resolves.toEqual(ROWS);
      // The index over the virtual column finds the recomputed value, and the CHECK that reads it holds.
      await expect(stub.invoke('gen/by-total', { total: 15 })).resolves.toEqual([{ id: 'b' }]);
      await expect(stub.invoke('gen/put', { id: 'c', qty: -1, price: 5 })).rejects.toThrow(/CHECK constraint failed/);
    };

    it('exports the stored columns only, and a restore in place and a copy compute the generated ones again', async () => {
      const { s, stub, dump } = await seeded();
      const items = dump.tables.find((table) => table.name === 'gen_items')!;
      expect(items.columns).toEqual(['id', 'qty', 'price']);
      await host.restoreScope(staff, t, s, dump);
      await holdsAsBefore(stub);
      const copy = scopeId.parse(ulid());
      await host.importScope(staff, { tenantId: t, scopeId: copy }, dump);
      await host.admin.activateScope(staff, t, copy);
      await holdsAsBefore(await host.getScope(anyone, t, copy));
    });

    // The rule is `assertReplayableDump`'s, the same for any table; this fixture is only at hand.
    it('refuses a dump holding a value no column can hold, changing nothing; the same cell as bytes comes back as bytes', async () => {
      const { s, stub, dump } = await seeded();
      const holding = (cell: unknown): ScopeDump => ({
        ...dump,
        tables: dump.tables.map((table) => (table.name === 'gen_items' ? { ...table, rows: [[cell, 2, 5]] } : table)),
      });
      await expect(host.restoreScope(staff, t, s, holding({}))).rejects.toThrow(/table "gen_items", column "id" holds a value no database column can hold/);
      await holdsAsBefore(stub);
      await host.restoreScope(staff, t, s, holding(new Uint8Array([0, 255, 7])));
      const back = (await host.admin.exportScope(staff, t, s)).tables.find((table) => table.name === 'gen_items')!.rows;
      expect(back.map(([id, ...rest]) => [Array.from(new Uint8Array(id as ArrayBuffer)), ...rest])).toEqual([[[0, 255, 7], 2, 5]]);
    });

    it('restores and copies a dump that names the generated columns, taking their values from the table', async () => {
      const { s, stub, dump } = await seeded(oldStyle);
      await host.restoreScope(staff, t, s, dump);
      await holdsAsBefore(stub);
      const copy = scopeId.parse(ulid());
      await host.importScope(staff, { tenantId: t, scopeId: copy }, dump);
      await host.admin.activateScope(staff, t, copy);
      await holdsAsBefore(await host.getScope(anyone, t, copy));
    });
  });
}
