import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { scopeId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { STAGE_IDLE_MS } from '../src/scope-do.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * A restore whose caller stopped part-way leaves its stage at the scope. A new restore may replace
 * that stage once it has taken no part for `STAGE_IDLE_MS`; a stage still taking parts is refused,
 * and whatever the stopped one sends later names a stage that is gone. The quiet time is set by
 * moving the stage's own record of its last part back, never by waiting.
 */
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

/** `rows` of the notes table, as one page's fragment. */
const page = (rows: string[][]): ScopeDumpTable => ({ name: 'si_notes', ddl: 'CREATE TABLE si_notes (id TEXT, body TEXT)', columns: ['id', 'body'], objects: [], rows });
const rowsFor = (tag: string, from: number, n: number) => Array.from({ length: n }, (_, i) => [`${tag}${from + i}`, `${tag} body ${from + i}`]);

const TOUCHED = 'substrat:stage-touched';
const FENCE = 'substrat:stage-fence';

describe('a stage that has taken no part for a while may be replaced by a new load', () => {
  let host: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    host = new CloudflareScopeHost({ scope: env.PC_V1_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox });
  });

  const object = (sid: ScopeId) => env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid));
  /** The stage's record of its last part, moved back by `ms`; or removed, as a build before the rule left none. */
  const quiet = (sid: ScopeId, ms: number | 'unrecorded') =>
    runInDurableObject(object(sid), (_, state) => {
      const kv = state.storage.kv;
      const held = kv.get<{ stageId: string; at: number }>(TOUCHED);
      if (!held) throw new Error('the stage recorded no part');
      if (ms === 'unrecorded') kv.delete(TOUCHED);
      else kv.put(TOUCHED, { ...held, at: held.at - ms });
    });
  const stage = (sid: ScopeId, stageId: string, seq: number, rows: string[][]) => host.stageScopePageLocal(sid, stageId, seq, [page(rows)]);
  const commit = (sid: ScopeId, stageId: string) => host.restoreStagedScopeLocal(sid, stageId, { sourceScopeId: sid });
  const ids = async (sid: ScopeId) =>
    ((await host.exportScopeLocal(sid)).find((t) => t.name === 'si_notes')?.rows ?? []).map((r) => String(r[0])).sort();
  const seeded = async (): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await host.restoreScopeLocal(sid, [page(rowsFor('old', 0, 2))], { sourceScopeId: sid });
    return sid;
  };

  it('a restore stopped after three parts holds the stage only until it has been quiet; then a new one replaces it, and the stopped one mixes nothing in', async () => {
    const sid = await seeded();
    const dead = ulid();
    for (let seq = 0; seq < 3; seq++) await stage(sid, dead, seq, rowsFor('dead', seq * 5, 5));
    const next = ulid();
    // Just stopped: still refused, saying how long it has been quiet and from when it may go.
    await expect(stage(sid, next, 0, rowsFor('new', 0, 5))).rejects.toThrow(
      /a different staged load is in progress; retry after its copy finishes; it last took a part \d+ s ago; a new load may replace it from \d{4}-/,
    );
    await quiet(sid, STAGE_IDLE_MS + 1_000);
    expect(await stage(sid, next, 0, rowsFor('new', 0, 5))).toEqual({ staged: true });
    // The stopped restore, arriving late: its next part, its commit and its discard name a stage that is gone.
    await expect(stage(sid, dead, 3, rowsFor('dead', 15, 5))).rejects.toThrow(/not here any more/);
    // The host refuses it; asked directly, the scope loads nothing (its load turns the stage's own refusal into `changed`).
    await expect(commit(sid, dead)).rejects.toThrow(/nothing was loaded|not here any more/);
    await expect(runInDurableObject(object(sid), async (instance) => (instance as unknown as { commitStagedDumpChecked(id: string, dest: ScopeId, o: object): Promise<unknown> }).commitStagedDumpChecked(dead, sid, { sourceScopeId: sid }))).resolves.toEqual({ refused: 'changed' });
    expect(await runInDurableObject(object(sid), async (instance) => (instance as unknown as { discardStagedDump(id: string): { discarded: boolean } }).discardStagedDump(dead))).toEqual({ discarded: false });
    // Until then the scope kept serving what it held.
    expect(await ids(sid)).toEqual(['old0', 'old1']);
    expect(await stage(sid, next, 1, rowsFor('new', 5, 5))).toEqual({ staged: true });
    await commit(sid, next);
    expect(await ids(sid)).toEqual(rowsFor('new', 0, 10).map((r) => r[0]!).sort());
  });

  it('two restores at once: the second is refused while the first takes parts, and starts once the first has loaded', async () => {
    const sid = await seeded();
    const first = ulid();
    const second = ulid();
    await stage(sid, first, 0, rowsFor('a', 0, 3));
    await expect(stage(sid, second, 0, rowsFor('b', 0, 3))).rejects.toThrow(/in progress/);
    await stage(sid, first, 1, rowsFor('a', 3, 3));
    // A part a moment ago keeps it live, however old the stage is.
    await expect(stage(sid, second, 0, rowsFor('b', 0, 3))).rejects.toThrow(/in progress/);
    await commit(sid, first);
    expect(await stage(sid, second, 0, rowsFor('b', 0, 3))).toEqual({ staged: true });
    await commit(sid, second);
    expect(await ids(sid)).toEqual(['b0', 'b1', 'b2']);
  });

  it('a stage with no record of its last part (staged before the rule) keeps the age-out', async () => {
    const sid = await seeded();
    const before = ulid();
    await stage(sid, before, 0, rowsFor('a', 0, 3));
    await quiet(sid, 'unrecorded');
    const refusal = stage(sid, ulid(), 0, rowsFor('b', 0, 3));
    await expect(refusal).rejects.toThrow(/in progress; retry after its copy finishes; a new load may replace it from/);
    await expect(refusal).rejects.not.toThrow(/last took a part/);
    // The stage it holds is the one it held.
    expect(await stage(sid, before, 1, rowsFor('a', 3, 3))).toEqual({ staged: true });
  });

  it('a stage a scope class move opened under its token keeps the rule moves have, however quiet', async () => {
    const sid = await seeded();
    const moved = ulid();
    await stage(sid, moved, 0, rowsFor('m', 0, 3));
    await runInDurableObject(object(sid), (_, state) => state.storage.kv.put(FENCE, { stageId: moved, fence: 1 }));
    await quiet(sid, STAGE_IDLE_MS * 10);
    await expect(stage(sid, ulid(), 0, rowsFor('b', 0, 3))).rejects.toThrow(/in progress/);
  });

  it('the replaced stage\'s rows go in the same step that takes the new first part: a first part that fails keeps the old stage whole, and a stop after it leaves only the new', async () => {
    /** Which stage the scope holds, and the ids of every row staged under it. */
    const held = (sid: ScopeId) =>
      runInDurableObject(object(sid), (_, state) => {
        const sql = state.storage.sql;
        const head = sql.exec(`SELECT name FROM sqlite_master WHERE name = '_substrat_stage'`).toArray().length
          ? (sql.exec(`SELECT stage_id FROM _substrat_stage`).toArray()[0] as { stage_id: string } | undefined)?.stage_id ?? null
          : null;
        const tables = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '_substrat_stage_rows_*'`).toArray() as { name: string }[];
        const rows = tables.flatMap(({ name }) => sql.exec(`SELECT c0 FROM "${name}"`).toArray().map((r) => String((r as { c0: unknown }).c0)));
        return { head, rows: rows.sort() };
      });
    const sid = await seeded();
    const dead = ulid();
    await stage(sid, dead, 0, rowsFor('dead', 0, 2));
    await stage(sid, dead, 1, rowsFor('dead', 2, 2));
    await quiet(sid, STAGE_IDLE_MS + 1000);
    // A first part that is refused after the old stage was dropped: the whole step rolls back.
    const next = ulid();
    await expect(host.stageScopePageLocal(sid, next, 0, [{ ...page(rowsFor('new', 0, 2)), rowids: [1] }])).rejects.toThrow(/rowids/);
    expect(await held(sid)).toEqual({ head: dead, rows: ['dead0', 'dead1', 'dead2', 'dead3'] });
    // It is still replaceable (the failed step recorded no part), and the next first part replaces it.
    await stage(sid, next, 0, rowsFor('new', 0, 2));
    await runInDurableObject(object(sid), (_, state) => state.abort('restart')).catch(() => undefined);
    expect(await held(sid)).toEqual({ head: next, rows: ['new0', 'new1'] });
    // The replaced stage's discard, arriving now, finds nothing of its own and leaves the new stage alone.
    expect(await runInDurableObject(object(sid), async (instance) => (instance as unknown as { discardStagedDump(id: string): { discarded: boolean } }).discardStagedDump(dead))).toEqual({ discarded: false });
    await stage(sid, next, 1, rowsFor('new', 2, 1));
    await commit(sid, next);
    expect(await ids(sid)).toEqual(['new0', 'new1', 'new2']);
  });
});
