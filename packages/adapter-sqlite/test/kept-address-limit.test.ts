// #5796: how many addresses a team's archived apps keep, on the one-database host.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { keptAddressLimitContractSuite } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

keptAddressLimitContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-kept-addresses-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    exec: async (statements) => {
      const db = new Database(join(dir, '_directory.sqlite'));
      try {
        db.transaction(() => {
          for (const [sql, params] of statements) db.prepare(sql).run(...params);
        })();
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
