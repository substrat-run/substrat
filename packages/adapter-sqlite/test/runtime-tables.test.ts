import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';
import { readDirectoryFile } from './directory-file.js';

/**
 * #3499 on the pure host: a file replicated by Litestream (and a celld object) holds
 * `_litestream_seq`. No walk lists, reads, dumps, loads or drops it. The connection is made to
 * refuse it as celld does, so a walk that reaches it throws.
 */
const claimed: ScopeDumpTable = {
  name: '_litestream_seq',
  ddl: 'CREATE TABLE _litestream_seq (id INTEGER)',
  columns: ['id'],
  rows: [[2]],
};

/** Plant the table, and refuse every statement naming it until the returned lift is called. */
const plant = (db: Database.Database) => {
  db.exec('CREATE TABLE _litestream_seq (id INTEGER); INSERT INTO _litestream_seq VALUES (1)');
  const { prepare, exec } = db;
  const refuse = (source: string) => {
    if (/_litestream_/i.test(source)) throw new Error('not authorized');
  };
  db.prepare = ((source: string) => (refuse(source), prepare.call(db, source))) as typeof db.prepare;
  db.exec = ((source: string) => (refuse(source), exec.call(db, source))) as typeof db.exec;
  return () => Object.assign(db, { prepare, exec });
};

describe("a runtime's own tables are left alone by every walk (#3499)", () => {
  it('a scope and the directory: not listed, read, dumped, loaded or dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-runtime-tables-'));
    const host = new SqliteScopeHost({ dir });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'tenant-a', name: 'Tenant A' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s });
      await host.admin.activateScope(staff, t, s);
      const inner = host as unknown as {
        runtime(t: string, s: string): { db: Database.Database };
        directory: Database.Database;
      };
      const scopeDb = inner.runtime(t, s).db;
      const liftScope = plant(scopeDb);
      const liftDirectory = plant(inner.directory);

      expect((await host.admin.listScopeTables(staff, t, s)).map((x) => x.name)).not.toContain('_litestream_seq');
      await expect(host.admin.readScopeTable(staff, t, s, { table: '_litestream_seq', limit: 1, offset: 0 })).rejects.toThrow(
        /unknown table/,
      );
      const dump = await host.admin.exportScope(staff, t, s);
      expect(dump.tables.map((x) => x.name)).not.toContain('_litestream_seq');
      // A dump naming one (an export from before this rule) loads without it.
      await host.restoreScope(staff, t, s, { ...dump, tables: [...dump.tables, claimed] });

      const directory = await host.admin.exportDirectory(staff);
      expect(directory.tables.map((x) => x.name)).not.toContain('_litestream_seq');
      await host.admin.restoreDirectory(staff, directory);
      await expect(
        host.admin.restoreDirectory(staff, { ...directory, tables: [...directory.tables, claimed] }),
      ).rejects.toThrow(/does not build: _litestream_seq\b/);

      liftScope();
      liftDirectory();
      expect(scopeDb.prepare('SELECT id FROM _litestream_seq').all()).toEqual([{ id: 1 }]);
      expect(readDirectoryFile(dir).find((x) => x.name === '_litestream_seq')?.rows).toEqual([[1]]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
