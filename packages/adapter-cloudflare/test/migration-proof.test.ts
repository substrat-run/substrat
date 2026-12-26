/**
 * What a wake reads when nothing has changed (`src/migration-proof.ts`): a scope that last passed its
 * migration pass with nothing to apply and nothing to repair leaves a stamp, and the next wake of the same
 * script over the same journal reads neither the whole journal nor the whole catalogue. Everything else
 * runs the pass exactly as before, so these cases move one thing at a time and read what the wake read.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { searchMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { purgeDueHost } from './worker.js';
import { countRowsWritten, useStorage } from './rows-written.js';
import { MIGRATION_PROOF_KEY, MIGRATION_PROOF_MAX_AGE_MS, proofHolds, type MigrationProofStamp } from '../src/migration-proof.js';

const host = purgeDueHost(env.PURGE_DUE_SCOPE);
let ns: DurableObjectNamespace = env.PURGE_DUE_SCOPE;
const scopeDo = (s: ScopeId) => ns.get(ns.idFromName(s));
const KEYS = ['box:read', 'box:write', 'box:archive', 'box:trash', 'box:delete', 'due:write', 'due:read'].map((k) => permissionKey.parse(k));

interface Calls {
  migrate(): Promise<unknown>;
}
/** A new instance over the scope's storage, as a wake builds one: what it read, by statement. */
async function wake(s: ScopeId, version: string | null = 'v1'): Promise<{ journalRows: number; catalogueRead: boolean }> {
  await runInDurableObject(scopeDo(s), (_i, state) => {
    useStorage(state.storage);
  });
  const rows = countRowsWritten();
  rows.takeReads();
  await runInDurableObject(scopeDo(s), async (instance, state) => {
    const Scope = (instance as object).constructor as new (state: DurableObjectState, env: unknown) => Calls;
    await new Scope(state, version ? { ...env, SUBSTRAT_VERSION_ID: version } : { ...env, SUBSTRAT_VERSION_ID: undefined }).migrate();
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
  afterEach(() => {
    ns = env.PURGE_DUE_SCOPE;
  });

  it('a standing stamp skips both, and leaves it as it was', async () => {
    const s = await stamped();
    const before = await stampOf(s);
    expect(await wake(s)).toEqual({ journalRows: 0, catalogueRead: false });
    expect(await stampOf(s)).toEqual(before);
  });

  it('stops holding at exactly an hour', () => {
    const stamp: MigrationProofStamp = { v: 1, fp: 'x', head: 1, at: 1000 };
    expect(proofHolds(stamp, 1000 + MIGRATION_PROOF_MAX_AGE_MS - 1, 'x', 1)).toBe(true);
    expect(proofHolds(stamp, 1000 + MIGRATION_PROOF_MAX_AGE_MS, 'x', 1)).toBe(false);
  });

  it.each([
    ['a different registered set (the digest)', (st: MigrationProofStamp) => ({ ...st, fp: 'another' })],
    ['a journal that moved (a row since the stamp)', (st: MigrationProofStamp) => ({ ...st, head: st.head - 1 })],
    ['a stamp an hour old', (st: MigrationProofStamp) => ({ ...st, at: st.at - MIGRATION_PROOF_MAX_AGE_MS - 1 })],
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

  /** The first derived trigger on the box table, dropped; what the next wake that repairs puts back. */
  const lose = (s: ScopeId) =>
    runInDurableObject(scopeDo(s), (_i, st) => {
      const t = st.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'trash_boxes' LIMIT 1`).toArray()[0] as { name: string };
      st.storage.sql.exec(`DROP TRIGGER "${t.name}"`);
      return t.name;
    });
  const has = (s: ScopeId, trigger: string) =>
    runInDurableObject(scopeDo(s), (_i, st) => st.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?`, trigger).toArray().length > 0);

  it('a rollback to another version, and forward again, each run the pass and repair what they need', async () => {
    const s = await stamped();
    const first = await lose(s);
    await wake(s, 'v0'); // rolled back: another version, so another digest
    expect(await has(s, first), 'repaired on the rollback').toBe(true);
    const second = await lose(s);
    await wake(s, 'v1'); // forward again
    expect(await has(s, second), 'repaired going forward').toBe(true);
    const third = await lose(s);
    expect(await wake(s, 'v1'), 'the same version over the same journal skips').toEqual({ journalRows: 0, catalogueRead: false });
    expect(await has(s, third)).toBe(false);
  });

  it('an older script that woke in between leaves a footprint, and the next wake of this one repairs what that script left', async () => {
    const s = await stamped();
    const trigger = await lose(s); // what the older script's plans would have dropped
    await runInDurableObject(scopeDo(s), (_i, st) => {
      // the older script's wake: its own version id, no journal row, no stamp of its own
      st.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('reconcile_asked_for', 'v0')`);
    });
    expect((await wake(s)).catalogueRead, 'the same version, journal and a young stamp, but another script woke since').toBe(true);
    expect(await has(s, trigger)).toBe(true);
    expect(await wake(s), 'and with its own footprint back the stamp holds').toEqual({ journalRows: 0, catalogueRead: false });
  });

  it('a search index lost since the stamp is found by name on the next wake, inside the hour', async () => {
    ns = env.SEARCH_PROOF_SCOPE;
    const searchHost = new CloudflareScopeHost({ scope: ns, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    searchHost.registerModule(searchMod);
    const s = scopeId.parse(ulid());
    await searchHost.provisionScopeLocal({
      tenantId: tenantId.parse(ulid()),
      scopeId: s,
      owner: principalId.parse(ulid()),
      roles: [{ key: 'boxer', permissions: [permissionKey.parse('search:use')], source: 'vertical' }],
      ownerRoleKey: 'boxer',
    });
    await wake(s);
    expect(await stampOf(s)).not.toBeNull();
    const exists = () =>
      runInDurableObject(scopeDo(s), (_i, st) => st.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE name = '_substrat_search_test_search_searchcustomer'`).toArray().length > 0);
    await runInDurableObject(scopeDo(s), (_i, st) => {
      st.storage.sql.exec(`DROP TABLE _substrat_search_test_search_searchcustomer`);
    });
    expect(await exists()).toBe(false);
    expect((await wake(s)).catalogueRead).toBe(true);
    expect(await exists()).toBe(true);
  });

  it('a stamp copied from another object never holds: the whole pass runs and repairs', async () => {
    // The same script, the same journal head, an hour not yet gone: only the storage it was written in differs.
    const source = await stamped();
    const target = await stamped();
    const lost = await lose(target);
    const foreign = await stampOf(source);
    await setStamp(target, () => foreign);
    expect(await wake(target), 'the pass runs').toMatchObject({ catalogueRead: true });
    expect(await has(target, lost), 'and puts back what the copy lacked').toBe(true);
  });

  it('a script with no version id trusts no stamp and writes none', async () => {
    const s = await stamped();
    expect((await wake(s, null)).catalogueRead).toBe(true);
    await setStamp(s, () => null);
    await wake(s, null);
    expect(await stampOf(s)).toBeNull();
  });

  it('a journal row another script added (a push that migrated and then failed) runs the pass, which repairs', async () => {
    const s = await stamped();
    const before = (await stampOf(s))!;
    await runInDurableObject(scopeDo(s), (_i, st) => {
      st.storage.sql.exec(`INSERT INTO _substrat_migrations (module_id, version, applied_at, sql_digest) VALUES ('@elsewhere', '9', ?, 'legacy')`, new Date().toISOString());
    });
    const trigger = await lose(s);
    const read = await wake(s);
    expect(read.catalogueRead).toBe(true);
    expect(await has(s, trigger)).toBe(true);
    expect((await stampOf(s))!.head, 'stamped again over the longer journal').toBe(before.head + 1);
  });

  it('repairs a derived object lost since the stamp once the stamp is an hour old, and not before', async () => {
    const s = await stamped();
    const trigger = await runInDurableObject(scopeDo(s), (_i, st) => {
      const t = st.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'trash_boxes' LIMIT 1`).toArray()[0] as { name: string };
      st.storage.sql.exec(`DROP TRIGGER "${t.name}"`);
      return t.name;
    });
    const has = () =>
      runInDurableObject(scopeDo(s), (_i, st) => st.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?`, trigger).toArray().length > 0);
    await wake(s);
    expect(await has(), 'inside the hour the stamp stands, which is the bound').toBe(false);
    await setStamp(s, (st) => ({ ...st, at: st.at - MIGRATION_PROOF_MAX_AGE_MS - 1 }));
    await wake(s);
    expect(await has()).toBe(true);
  });
});
