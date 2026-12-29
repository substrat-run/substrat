/**
 * Contract suite for a scope holding a text index whose content table is gone.
 *
 * An app's own migration may create an FTS table with `content='<table>'`: an index whose rows
 * are read from that table. Drop or rename the table and keep the index, and every read of the
 * index fails with `no such table: main.<table>`. The platform's walks over a scope's tables —
 * the listing, the export, a backup's or a copy's pages, a copy's estimate — used to stop there
 * as a whole. What this suite holds both hosts to:
 *
 * - the listing answers, naming the index as unreadable, and counts every other table;
 * - the export, a snapshot (a copy) and an in-place restore from that export all work, every
 *   other table copied in full, the index left out and named, and logged once;
 * - a table whose rows really cannot be read still fails the export: nothing else is forgiven.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeCopyEstimate, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import type { RawScopeAccess } from './entity-state-migration-suite.js';
import { rebuildMod } from './entity-state-module.js';

/** What an app's migration left: an index over `app_src`, and then `app_src` dropped. */
const STRANDED_INDEX = [
  `CREATE TABLE app_src (title TEXT)`,
  `INSERT INTO app_src VALUES ('alpha')`,
  `CREATE VIRTUAL TABLE app_idx USING fts5(title, content='app_src')`,
  `INSERT INTO app_idx(app_idx) VALUES('rebuild')`,
  `DROP TABLE app_src`,
];

export function unreadableIndexContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  raw: Pick<RawScopeAccess, 'sql'>,
  /** The host's estimate of a copy, where it has one (#3232). */
  estimate?: (tenant: TenantId, scope: ScopeId) => Promise<ScopeCopyEstimate>,
): void {
  describe(`a scope whose own text index outlived its content table: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const keeper = principalId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(rebuildMod);
      await host.admin.createTenant(staff, { id: t, slug: `unreadable-${t.toLowerCase()}`, name: 'Unreadable' });
      await host.admin.grantEntitlement(staff, t, 'rebuild');
      await host.admin.defineRole(staff, t, { key: 'rb-keeper', permissions: [permissionKey.parse('rb:use')], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: keeper, roleKey: 'rb-keeper', node: { tenantId: t, scopeId: null } });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    /** A scope holding one row in `rb_notes`, after `statements` ran on its own handle. */
    const scopeWith = async (statements: string[]) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'rebuild-vertical' });
      await host.admin.activateScope(staff, t, s);
      await (await host.getScope(keeper, t, s)).invoke('rb/add', { entityType: 'rbnote', id: ulid(), title: 'kept' });
      for (const statement of statements) await raw.sql(t, s, statement);
      return s;
    };
    const appTables = (names: string[]) => names.filter((n) => !n.startsWith('_substrat_') && /^(app_|rb_notes$)/.test(n)).sort();

    it('lists, exports, copies and restores it, every other table in full, the index named and logged once', async () => {
      const s = await scopeWith(STRANDED_INDEX);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const listed = await host.admin.listScopeTables(staff, t, s);
        expect(listed.find((x) => x.name === 'app_idx')).toMatchObject({ unreadable: expect.stringMatching(/no such table: main\.app_src/) });
        expect(listed.find((x) => x.name === 'rb_notes')).toMatchObject({ rowCount: 1 });

        if (estimate) expect((await estimate(t, s)).tables.map((x) => x.name)).not.toContain('app_idx');

        const dump = await host.admin.exportScope(staff, t, s);
        expect(appTables(dump.tables.map((x) => x.name))).toEqual(['rb_notes']);
        expect(dump.tables.find((x) => x.name === 'rb_notes')!.rows).toHaveLength(1);
        expect(dump.unreadableIndexes).toEqual([
          { name: 'app_idx', contentTable: 'app_src', error: expect.stringMatching(/no such table: main\.app_src/) },
        ]);

        const copy = await host.snapshotScope(staff, t, s);
        expect(appTables((await host.admin.listScopeTables(staff, t, copy)).map((x) => x.name))).toEqual(['rb_notes']);

        // In place, over the store that still holds the index.
        await host.restoreScope(staff, t, s, dump);
        const restored = await host.admin.listScopeTables(staff, t, s);
        expect(appTables(restored.map((x) => x.name))).toEqual(['rb_notes']);
        expect(restored.find((x) => x.name === 'rb_notes')).toMatchObject({ rowCount: 1 });

        // The copy and the restore say what they left out, so nobody reads either as whole.
        const loads = await host.admin.auditLog(staff, { action: ['importScope', 'restoreScope'] });
        const named = loads.filter((row) => (row.after as { unreadableIndexes?: string[] } | null)?.unreadableIndexes?.[0] === 'app_idx');
        expect(named.map((row) => row.action).sort()).toEqual(['importScope', 'restoreScope']);

        const lines = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("'app_idx'"));
        expect(lines).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    }, 30_000);

    it('leaves a real table out of no walk: one named like an index shadow stays, with its rows', async () => {
      const s = await scopeWith([`CREATE TABLE app_idx_content (n TEXT)`, `INSERT INTO app_idx_content VALUES ('mine')`, ...STRANDED_INDEX]);
      const dump = await host.admin.exportScope(staff, t, s);
      expect(appTables(dump.tables.map((x) => x.name))).toEqual(['app_idx_content', 'rb_notes']);
      expect(dump.tables.find((x) => x.name === 'app_idx_content')!.rows).toEqual([['mine']]);
      const copy = await host.snapshotScope(staff, t, s);
      expect(appTables((await host.admin.listScopeTables(staff, t, copy)).map((x) => x.name))).toEqual(['app_idx_content', 'rb_notes']);
    }, 30_000);

    it('still fails the export of an index whose content table is there but cannot be read through it', async () => {
      // The table is held, so this is not a leftover: a column the index reads was dropped from it.
      const s = await scopeWith([
        `CREATE TABLE app_src2 (title TEXT, body TEXT)`,
        `CREATE VIRTUAL TABLE app_idx2 USING fts5(title, content='app_src2')`,
        `ALTER TABLE app_src2 DROP COLUMN title`,
      ]);
      await expect(host.admin.exportScope(staff, t, s)).rejects.toThrow(/no such column/);
    }, 30_000);
  });
}
