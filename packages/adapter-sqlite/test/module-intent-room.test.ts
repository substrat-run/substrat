import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { listMod } from '@substrat-run/contract-tests';
import { CONNECTOR_DISPATCH_REQUESTED_BY, MODULE_INTENT_ROOM_PARAMS, MODULE_INTENT_ROOM_SQL } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * The module intents' room, as both hosts count it: a routed connector delivery is told apart by more
 * than its requester, so a row under the routing's requester with any other kind takes a module place,
 * and no module may take the routing's name as its id, which is what would let it write that requester.
 */
it('counts a module place for every row but a routed connector delivery or a sweeper report, and refuses the routing\'s name as a module id', async () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, requested_by TEXT NOT NULL, status TEXT NOT NULL)`);
  const add = db.prepare(`INSERT INTO _substrat_platform_requests (id, kind, requested_by, status) VALUES (?, ?, ?, ?)`);
  const rows: [string, string, string][] = [
    ['provision-sibling', '{"principal":"p"}', 'pending'],
    // A module's own connector request: its requester is not the routing's.
    ['connector:scrive', '{"system":"@acme/mod"}', 'pending'],
    // The routing's requester with another kind: not a routed delivery.
    ['provision-sibling', CONNECTOR_DISPATCH_REQUESTED_BY, 'pending'],
    // Routed deliveries, a sweeper report, and a settled row: none counted.
    ['connector:scrive', CONNECTOR_DISPATCH_REQUESTED_BY, 'pending'],
    ['connector:fortnox', CONNECTOR_DISPATCH_REQUESTED_BY, 'pending'],
    ['sweep-runs', '{"system":"sweeper"}', 'pending'],
    ['provision-sibling', '{"principal":"p"}', 'done'],
  ];
  rows.forEach(([kind, by, status], i) => add.run(`r${i}`, kind, by, status));
  expect((db.prepare(MODULE_INTENT_ROOM_SQL).get(...MODULE_INTENT_ROOM_PARAMS) as { c: number }).c).toBe(3);
  db.close();

  const dir = mkdtempSync(join(tmpdir(), 'substrat-room-'));
  const host = new SqliteScopeHost({ dir });
  try {
    const forged = { ...listMod, manifest: { ...listMod.manifest, id: 'connector-dispatch' } } as typeof listMod;
    expect(() => host.registerModule(forged)).toThrow(/module id 'connector-dispatch' is reserved/);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
