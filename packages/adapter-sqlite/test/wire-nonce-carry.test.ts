/**
 * #5385 on the SQLite host: a scope whose nonce store predates the ledger has its live rows carried
 * into it when the host opens the scope, so a nonce spent under the old store is refused under the
 * new one. The old tables are left as they were, for a version from before the ledger.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { WIRE_NONCE_LEDGER, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-wire-nonce-carry-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const nonce = (c: string) => `${c.repeat(21)}A`;

it('carries the live rows of a store from before the ledger, with no gap, and leaves its tables', async () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const now = Math.floor(Date.now() / 1000);
  let host = new SqliteScopeHost({ dir });
  await host.admin.createTenant(staff, { id: t, slug: `carry-${t.slice(-8).toLowerCase()}`, name: 'Carry' });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'wire-nonce' });
  expect(await host.claimWireNonceLocal(t, s, nonce('a'), now + 600)).toBe(true);
  await host.close();

  // The scope as the store before the ledger left it: a live nonce, an expired one and their count.
  const db = new Database(join(dir, `${t}__${s}.sqlite`));
  db.exec(`
    CREATE TABLE _substrat_wire_nonces (nonce TEXT PRIMARY KEY, until_s INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX _substrat_wire_nonces_until ON _substrat_wire_nonces (until_s);
    CREATE TABLE _substrat_wire_nonce_count (slot TEXT PRIMARY KEY, live INTEGER NOT NULL) WITHOUT ROWID;
    INSERT INTO _substrat_wire_nonce_count VALUES ('live', 2);
  `);
  db.prepare('INSERT INTO _substrat_wire_nonces VALUES (?, ?), (?, ?)').run(nonce('b'), now + 600, nonce('c'), now - 600);
  db.close();

  host = new SqliteScopeHost({ dir });
  try {
    // Spent under either store, refused now; a fresh nonce is admitted.
    expect(await host.claimWireNonceLocal(t, s, nonce('b'), now + 600)).toBe(false);
    expect(await host.claimWireNonceLocal(t, s, nonce('a'), now + 600)).toBe(false);
    expect(await host.claimWireNonceLocal(t, s, nonce('d'), now + 600)).toBe(true);
  } finally {
    await host.close();
  }
  const after = new Database(join(dir, `${t}__${s}.sqlite`), { readonly: true });
  const names = (after.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '_substrat_wire_%' ESCAPE '\\' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
  // The expired row was not carried: a claim of it is refused as late before any table is read.
  const carried = (after.prepare(`SELECT nonce FROM ${WIRE_NONCE_LEDGER} ORDER BY nonce`).all() as { nonce: string }[]).map((r) => r.nonce);
  after.close();
  expect(names).toEqual(['_substrat_wire_nonce_count', WIRE_NONCE_LEDGER, '_substrat_wire_nonces']);
  expect(carried).toEqual([nonce('a'), nonce('b'), nonce('d')]);
});
