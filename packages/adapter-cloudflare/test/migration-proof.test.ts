/**
 * What a wake reads when nothing has changed (`src/migration-proof.ts`): a scope that last passed its
 * migration pass with nothing to apply and nothing to repair leaves a stamp, and the next wake of the same
 * script over the same journal reads neither the whole journal nor the whole catalogue. Everything else
 * runs the pass exactly as before, so these cases move one thing at a time and read what the wake read.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { purgeDueHost } from './worker.js';
import { countRowsWritten, useStorage } from './rows-written.js';
import { MIGRATION_PROOF_KEY, MIGRATION_PROOF_MAX_AGE_MS, type MigrationProofStamp } from '../src/migration-proof.js';

const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
const KEYS = ['box:read', 'box:write', 'box:archive', 'box:trash', 'box:delete', 'due:write', 'due:read'].map((k) => permissionKey.parse(k));

interface Calls {
  migrate(): Promise<unknown>;
}
/** A new instance over the scope's storage, as a wake builds one: what it read, by statement. */
async function wake(s: ScopeId): Promise<{ journalRows: number; catalogueRead: boolean }> {
  await runInDurableObject(scopeDo(s), (_i, state) => {
    useStorage(state.storage);
  });
  const rows = countRowsWritten();
  rows.takeReads();
  await runInDurableObject(scopeDo(s), async (instance, state) => {
    const Scope = (instance as object).constructor as new (state: DurableObjectState, env: unknown) => Calls;
    await new Scope(state, env).migrate();
  });
  const reads = rows.takeReads();
  let journalRows = 0;
  let catalogueRead = false;
  for (const [key, r] of Object.entries(reads)) {
    if (/FROM _substrat_migrations\b/.test(key) && /sql_digest FROM/.test(key)) journalRows += r.rows;
    if (/FROM main\.sqlite_master/.test(key)) catalogueRead = true;
  }
  return { journalRows, catalogueRead };
}

const stampOf = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, st) => {
    const row = st.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, MIGRATION_PROOF_KEY).toArray()[0] as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as MigrationProofStamp) : null;
  });
const setStamp = (s: ScopeId, change: (stamp: MigrationProofStamp) => MigrationProofStamp | null) =>
  runInDurableObject(scopeDo(s), (_i, st) => {
    const row = st.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, MIGRATION_PROOF_KEY).toArray()[0] as { value: string };
    const next = change(JSON.parse(row.value) as MigrationProofStamp);
    if (next === null) st.storage.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, MIGRATION_PROOF_KEY);
    else st.storage.sql.exec(`UPDATE _substrat_meta SET value = ? WHERE key = ?`, JSON.stringify(next), MIGRATION_PROOF_KEY);
  });

/** A provisioned scope whose first wake has stamped it. */
async function stamped(): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenantId.parse(ulid()),
    scopeId: s,
    owner: principalId.parse(ulid()),
    roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }],
    ownerRoleKey: 'boxer',
  });
  expect(await wake(s), 'the first wake is the whole pass').toMatchObject({ catalogueRead: true });
  expect(await stampOf(s)).not.toBeNull();
  return s;
}

describe('a wake with nothing to migrate reads neither the journal nor the catalogue', () => {
  it('a standing stamp skips both, and leaves it as it was', async () => {
    const s = await stamped();
    const before = await stampOf(s);
    expect(await wake(s)).toEqual({ journalRows: 0, catalogueRead: false });
    expect(await stampOf(s)).toEqual(before);
  });

  it.each([
    ['a different registered set (the digest)', (st: MigrationProofStamp) => ({ ...st, fp: 'another' })],
    ['a journal that moved (a row since the stamp)', (st: MigrationProofStamp) => ({ ...st, head: st.head - 1 })],
    ['a stamp a day old', (st: MigrationProofStamp) => ({ ...st, at: st.at - MIGRATION_PROOF_MAX_AGE_MS - 1 })],
    ['a stamp from another format', (st: MigrationProofStamp) => ({ ...st, v: 0 })],
    ['no stamp', () => null],
  ])('runs the whole pass over %s, and stamps again', async (_name, change) => {
    const s = await stamped();
    const good = (await stampOf(s))!;
    await setStamp(s, change);
    const read = await wake(s);
    expect(read.catalogueRead).toBe(true);
    expect(read.journalRows).toBeGreaterThan(100);
    expect(await stampOf(s)).toMatchObject({ fp: good.fp, head: good.head });
  });

  it('repairs a derived object lost since the stamp once the stamp is a day old, and not before', async () => {
    const s = await stamped();
    const trigger = await runInDurableObject(scopeDo(s), (_i, st) => {
      const t = st.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'trash_boxes' LIMIT 1`).toArray()[0] as { name: string };
      st.storage.sql.exec(`DROP TRIGGER "${t.name}"`);
      return t.name;
    });
    const has = () =>
      runInDurableObject(scopeDo(s), (_i, st) => st.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?`, trigger).toArray().length > 0);
    await wake(s);
    expect(await has(), 'inside the day the stamp stands, which is the bound').toBe(false);
    await setStamp(s, (st) => ({ ...st, at: st.at - MIGRATION_PROOF_MAX_AGE_MS - 1 }));
    await wake(s);
    expect(await has()).toBe(true);
  });
});
