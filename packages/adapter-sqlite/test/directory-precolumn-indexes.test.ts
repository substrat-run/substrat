import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '../src/index.js';

/**
 * A directory whose table predates a column that one of the bootstrap's indexes names, and that has
 * no copy of that index yet. `applyDirectorySchema` runs the bootstrap before `ensureDirectoryColumns`
 * adds the column, so `CREATE … IF NOT EXISTS` meets an index it has not got and a column that is not
 * there. The Durable Object directory hit this twice (the sweep-runs index, #3395; the live-connection
 * index, #3993). Staged by building a directory with this code and putting the older table back.
 */
describe('a self-host directory whose table predates the column its index names', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-directory-precolumn-'));
    file = join(dir, '_directory.sqlite');
    await new SqliteScopeHost({ dir }).close();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Puts the legacy shape back on a closed directory file. */
  const stage = (statements: string[]) => {
    const db = new Database(file);
    try {
      for (const s of statements) db.exec(s);
    } finally {
      db.close();
    }
  };
  /** What a reopened host left on disk: the table's DDL, the index's, and the rows. */
  const read = (table: string, index: string, rows: string) => {
    const db = new Database(file, { readonly: true });
    try {
      return {
        table: (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql,
        index: (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(index) as { sql: string } | undefined)?.sql,
        rows: db.prepare(rows).all(),
      };
    } finally {
      db.close();
    }
  };

  it('_substrat_connections without owner_scope_id, release_digest or the live index: opens, gains them, keeps its row', async () => {
    stage([
      'DROP INDEX _substrat_connections_live_account',
      'ALTER TABLE _substrat_connections DROP COLUMN owner_scope_id',
      'ALTER TABLE _substrat_connections DROP COLUMN release_digest',
      `INSERT INTO _substrat_connections (id, tenant_id, vertical, provider, label, status, scopes, created_by, created_at)
       VALUES ('01JPRECOLUMNCONNAAAAAAAAAA', '01JPRECOLUMNTENANTAAAAAAAA', 'acme-crm', 'planima', 'planima', 'active', '[]', 'staff', '2026-01-01T00:00:00.000Z')`,
    ]);
    await new SqliteScopeHost({ dir }).close();
    const seen = read('_substrat_connections', '_substrat_connections_live_account', 'SELECT id, owner_scope_id, release_digest FROM _substrat_connections');
    expect(seen.table).toMatch(/owner_scope_id/);
    expect(seen.index).toContain("COALESCE(owner_scope_id, '')");
    expect(seen.rows).toEqual([{ id: '01JPRECOLUMNCONNAAAAAAAAAA', owner_scope_id: null, release_digest: null }]);
  });

  it('_substrat_sweep_runs without request_id or its dedupe index: opens, gains both, keeps its row', async () => {
    // The table as it stood before #1262: no request_id, event_type, observed_at or platform_requests.
    stage([
      'DROP TABLE _substrat_sweep_runs',
      `CREATE TABLE _substrat_sweep_runs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, unit TEXT NOT NULL, outcome TEXT NOT NULL,
        tenant_id TEXT, scope_id TEXT, vertical TEXT, version TEXT, operation TEXT,
        connection_id TEXT, error TEXT, elapsed_ms INTEGER, at TEXT NOT NULL)`,
      `INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, at) VALUES ('01JPRECOLUMNROWAAAAAAAAAAA', 'connector', 'conn-1', 'ok', '2099-01-01T00:00:00.000Z')`,
    ]);
    await new SqliteScopeHost({ dir }).close();
    const seen = read('_substrat_sweep_runs', '_substrat_sweep_runs_intent', 'SELECT id FROM _substrat_sweep_runs');
    expect(seen.table).toMatch(/request_id/);
    expect(seen.index).toMatch(/\(request_id, kind, unit\)/);
    expect(seen.rows).toEqual([{ id: '01JPRECOLUMNROWAAAAAAAAAAA' }]);
  });
});
