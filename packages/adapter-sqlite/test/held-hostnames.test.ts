// A platform address an archived app keeps, on the one-database host.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { heldHostnamesContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

heldHostnamesContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-held-hostnames-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    setArchivedAt: async (scope, at) => {
      const db = new Database(join(dir, '_directory.sqlite'));
      try {
        db.prepare('UPDATE scopes SET archived_at = ? WHERE scope_id = ?').run(at, scope);
      } finally {
        db.close();
      }
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
