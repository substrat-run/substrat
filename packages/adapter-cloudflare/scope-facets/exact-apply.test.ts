/**
 * Track B (scope-facets.md §6): rounds of a capture's changes applied to a load in pieces before it closes
 * (`applyLoadedChanges`), for a source that keeps taking writes. The load keeps its rows' rowids, which the
 * capture names them by, and each round is applied exactly: no conflict resolution, a row equal on a unique key
 * deleted before the row that takes the key goes in, a table without a rowid replaced whole. The rounds form a
 * chain kept with the load.
 *
 * The source is an object form with two tables of its own besides the fixture's (created in its store, so the
 * dump and the capture carry them as any module table): `fx_keys`, a rowid table with a second unique key, and
 * `fx_pairs`, WITHOUT ROWID, and `fx_part`, whose key is unique only among its active rows; one test adds `fx_parent` and `fx_child`, whose rows go with their parent's. The
 * oracle is the whole content of every one of those tables, rowids included.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeDumpChange, type ScopeDumpPage, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type LoadMarker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply, type DoReply } from '../src/do-reply.js';
import type { FacetMoveSide } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const host = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

type Round = { seq: number; fromRevision: string | null; toRevision: string | null };
type Target = FacetMoveSide & {
  applyLoadedChanges(stageId: string, round: Round, tables: ScopeDumpChange[]): Promise<DoReply<{ applied: boolean }>>;
};
const source = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as FacetMoveSide;
const target = (s: ScopeId) => e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as Target;
/** A write in the source's own store, as module code writes: the capture's triggers log it. */
const write = (s: ScopeId, ...statements: string[]) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    for (const sql of statements) state.storage.sql.exec(sql);
  });
const TABLES = ['fixture_notes', 'fx_keys', 'fx_pairs', 'fx_part', 'fx_parent', 'fx_child', 'fx_fuzz'];

/** Every row of those tables, each led by its rowid where it has one, read through a capture's pages. */
async function contentOf(side: FacetMoveSide): Promise<Record<string, unknown[][]>> {
  const copyId = ulid();
  const out: Record<string, unknown[][]> = Object.fromEntries(TABLES.map((n) => [n, []]));
  let cursor: string | null = null;
  try {
    do {
      const page: ScopeDumpPage = unwrapReply(await side.exportDumpPage(cursor, { capture: copyId }));
      for (const t of page.tables) {
        if (!TABLES.includes(t.name)) continue;
        out[t.name]!.push(...t.rows.map((row, n) => (t.rowids ? [t.rowids[n], ...row] : row)));
      }
      cursor = page.next;
    } while (cursor !== null);
  } finally {
    await side.endDumpCapture(copyId);
  }
  for (const rows of Object.values(out)) rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return out;
}

/**
 * A source scope with notes and both tables, its pages staged in the facet under a capture, and the load run
 * past its rows (its foreign keys being checked next): ready for rounds. `next` takes the next round of the
 * capture's changes and applies it; `close` runs the load to its end. `steps: 1` stops the load once it is open,
 * before its rows are in. `noRevision` stages the pages without the revision they were read at. `cascade` adds a
 * parent table and a child table whose rows are deleted with their parent; `fuzz` adds `fx_fuzz`, a table with a
 * unique key of every kind. `objectTarget` loads into an object form of its own instead of the facet, so a test
 * can read its store.
 */
async function loadedForRounds(opts: { maxBytes?: number; steps?: number; cascade?: true; noRevision?: true; fuzz?: true; objectTarget?: true } = {}) {
  const t: TenantId = tenantId.parse(ulid());
  const s: ScopeId = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  await write(
    s,
    'CREATE TABLE fx_keys (id TEXT PRIMARY KEY, k TEXT NOT NULL UNIQUE, v INTEGER)',
    // A row gone before the copy leaves a gap in the rowids, which a load that did not keep them would close.
    "INSERT INTO fx_keys (id, k, v) VALUES ('a', 'ka', 1), ('g', 'kg', 0), ('b', 'kb', 2), ('c', 'kc', 3)",
    "DELETE FROM fx_keys WHERE id = 'g'",
    'CREATE TABLE fx_pairs (x TEXT NOT NULL, y TEXT NOT NULL, PRIMARY KEY (x, y)) WITHOUT ROWID',
    "INSERT INTO fx_pairs (x, y) VALUES ('p', '1'), ('p', '2')",
    'CREATE TABLE fx_part (id TEXT PRIMARY KEY, k TEXT NOT NULL, active INTEGER NOT NULL, v INTEGER)',
    'CREATE UNIQUE INDEX fx_part_k ON fx_part (k) WHERE active = 1',
    // Equal on the key, and both legal: only the first is in the index.
    "INSERT INTO fx_part (id, k, active, v) VALUES ('A', 'x', 1, 0), ('B', 'x', 0, 0)",
  );
  if (opts.cascade)
    await write(
      s,
      'CREATE TABLE fx_parent (id TEXT PRIMARY KEY, v INTEGER)',
      'CREATE TABLE fx_child (id TEXT PRIMARY KEY, parent TEXT NOT NULL REFERENCES fx_parent (id) ON DELETE CASCADE)',
      "INSERT INTO fx_parent (id, v) VALUES ('m', 1), ('n', 2)",
      "INSERT INTO fx_child (id, parent) VALUES ('m1', 'm'), ('m2', 'm'), ('n1', 'n')",
    );
  if (opts.fuzz)
    await write(
      s,
      // Unique keys: a plain nullable column, a NOCASE column, a composite nullable pair, a partial index on a plain
      // column and an index on an expression.
      'CREATE TABLE fx_fuzz (id TEXT PRIMARY KEY, a TEXT UNIQUE, b TEXT COLLATE NOCASE UNIQUE, c INTEGER, d TEXT, active INTEGER NOT NULL, j TEXT, UNIQUE (c, d))',
      'CREATE UNIQUE INDEX fx_fuzz_d ON fx_fuzz (d) WHERE active = 1',
      'CREATE UNIQUE INDEX fx_fuzz_j ON fx_fuzz (lower(j))',
      // Eight rows, every key distinct; an even row active, so its d is in the partial index.
      `INSERT INTO fx_fuzz (id, a, b, c, d, active, j) VALUES ${Array.from({ length: 8 }, (_, n) => `('i${n}', 'a${n}', 'b${n}', ${n % 3}, 'd${n}', ${(n + 1) % 2}, 'j${n}')`).join(', ')}`,
    );
  const from = source(s);
  const objectTarget = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(`${s}:target`));
  const to = opts.objectTarget ? (objectTarget as unknown as Target) : target(s);
  const sourceNow = unwrapReply(await from.moveCheck());
  unwrapReply(await to.fixScopeTypeReply(sourceNow.scopeType, s));
  unwrapReply(await to.fixScopeParentReply(sourceNow.parentScope ?? undefined, s));
  const expect_: LoadMarker = await to.loadMarker();
  const copyId = ulid();
  const stageId = ulid();
  let seq = 0;
  let cursor: string | null = null;
  let revision: string | null = null;
  do {
    const page: ScopeDumpPage = unwrapReply(await from.exportDumpPage(cursor, { stamp: true, capture: copyId }));
    unwrapReply(await to.stageDumpPage(stageId, seq++, page.tables, opts.noRevision ? {} : { revision: page.revision }));
    revision = page.revision;
    cursor = page.next;
  } while (cursor !== null);
  const loadOpts = { sourceScopeId: s, exact: true, markCopy: false, provisionedFor: t, expect: expect_, keepRowids: true };
  // The first step opens the load, the second puts every row in (one piece holds them all).
  for (let step = 0; step < (opts.steps ?? 2); step++) expect((await to.loadStagedStep(stageId, s, loadOpts)).refused).toBe(false);
  let batch = 1;
  const pageOpts = opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {};
  return {
    t, s, from, to, stageId, objectTarget,
    /** The capture's next batch, applied as the next round; whether the capture is drained. */
    async next(): Promise<boolean> {
      const changes = unwrapReply(await from.exportDumpChanges(copyId, batch++, pageOpts));
      const applied = unwrapReply(await to.applyLoadedChanges(stageId, { seq, fromRevision: revision, toRevision: changes.revision }, changes.tables));
      expect(applied).toEqual({ applied: true });
      seq++;
      revision = changes.revision;
      return changes.final;
    },
    /** The round numbers the chain is at, for a test that sends one out of turn. */
    chain: () => ({ seq, revision }),
    /** One more step of the load, which must not refuse; whether it closed it. */
    async step(): Promise<boolean> {
      const out = await to.loadStagedStep(stageId, s, loadOpts);
      expect(out.refused).toBe(false);
      return 'done' in out && out.done === true;
    },
    /** One more step of the load, as it answers. */
    rawStep: () => to.loadStagedStep(stageId, s, loadOpts),
    async close(): Promise<void> {
      for (let step = 0; step < 50; step++) {
        const out = await to.loadStagedStep(stageId, s, loadOpts);
        expect(out.refused).toBe(false);
        if ('done' in out && out.done) return;
      }
      throw new Error('the load did not close in 50 steps');
    },
  };
}

it('follows steady writes round by round, and the loaded rows equal the source, rowids included', async () => {
  // One logged row a round, so each round's writes leave the log unemptied, and the capture open, until the last.
  const load = await loadedForRounds({ maxBytes: 1 });
  const writes = [
    ["INSERT INTO fixture_notes (id, n) VALUES ('c', 1)", "UPDATE fx_keys SET v = 10 WHERE id = 'a'"],
    ["DELETE FROM fixture_notes WHERE id = 'a'", "INSERT INTO fx_keys (id, k, v) VALUES ('d', 'kd', 4)"],
    // A key moves from one row to another: the row giving it up is changed first, in the same round.
    ["UPDATE fx_keys SET k = 'kx' WHERE id = 'c'", "UPDATE fx_keys SET k = 'kc' WHERE id = 'd'", "UPDATE fixture_notes SET n = n + 5"],
  ];
  for (const round of writes) {
    await write(load.s, ...round);
    expect(await load.next()).toBe(false);
  }
  for (let final = false; !final; ) final = await load.next();
  await load.close();
  expect(await contentOf(load.to)).toEqual(await contentOf(load.from));
});

it('swaps a unique key between two rows split across rounds, with no row lost and none doubled', async () => {
  // One logged row a round, so the swap's two rows arrive in different rounds.
  const load = await loadedForRounds({ maxBytes: 1 });
  await write(load.s, "UPDATE fx_keys SET k = 'tmp' WHERE id = 'a'", "UPDATE fx_keys SET k = 'ka' WHERE id = 'b'", "UPDATE fx_keys SET k = 'kb' WHERE id = 'a'");
  let rounds = 0;
  for (let final = false; !final; rounds++) final = await load.next();
  expect(rounds).toBe(2);
  await load.close();
  expect(await contentOf(load.to)).toEqual(await contentOf(load.from));
});

it('replaces a table without a rowid whole, and deletes a row by its rowid', async () => {
  const load = await loadedForRounds();
  await write(load.s, "DELETE FROM fx_pairs WHERE y = '1'", "INSERT INTO fx_pairs (x, y) VALUES ('q', '3')", "DELETE FROM fx_keys WHERE id = 'b'");
  expect(await load.next()).toBe(true);
  await load.close();
  const loaded = await contentOf(load.to);
  expect(loaded).toEqual(await contentOf(load.from));
  expect(loaded.fx_pairs).toEqual([['p', '2'], ['q', '3']]);
});

it('takes a round asked again as applied already, and refuses one after a missing round or from another revision', async () => {
  const load = await loadedForRounds({ maxBytes: 1 });
  await write(load.s, "UPDATE fx_keys SET v = 7 WHERE id = 'a'", "UPDATE fx_keys SET v = 8 WHERE id = 'b'");
  expect(await load.next()).toBe(false);
  const { seq, revision } = load.chain();
  // The round just applied, sent again after its answer was lost: nothing changes.
  expect(unwrapReply(await load.to.applyLoadedChanges(load.stageId, { seq: seq - 1, fromRevision: revision, toRevision: revision }, []))).toEqual({ applied: false });
  // One round further than the chain: the round between them is missing.
  await expect(
    load.to.applyLoadedChanges(load.stageId, { seq: seq + 1, fromRevision: revision, toRevision: revision }, []).then(unwrapReply),
  ).rejects.toThrow(`round ${seq + 1} arrived before round ${seq}`);
  // The next round, from another revision than the chain ended at.
  await expect(
    load.to.applyLoadedChanges(load.stageId, { seq, fromRevision: `${revision ?? ''}x`, toRevision: revision }, []).then(unwrapReply),
  ).rejects.toThrow(`round ${seq} starts from another revision than round ${seq - 1} ended at`);
  expect(await load.next()).toBe(true);
  await load.close();
  expect(await contentOf(load.to)).toEqual(await contentOf(load.from));
  // A closed load takes no round: its rows answer for themselves from here.
  const after = load.chain();
  await expect(
    load.to.applyLoadedChanges(load.stageId, { seq: after.seq, fromRevision: after.revision, toRevision: after.revision }, []).then(unwrapReply),
  ).rejects.toThrow('the staged load is not here any more');
});

it('deletes the row the target holds under a rowid that another row takes in the source', async () => {
  const load = await loadedForRounds({ maxBytes: 1 });
  // A change to the table without a rowid is logged after fx_keys's, so each round serves fx_keys's row and
  // leaves the capture open.
  await write(load.s, "INSERT INTO fx_keys (id, k, v) VALUES ('d', 'kd', 4)", "INSERT INTO fx_pairs (x, y) VALUES ('r', '1')");
  expect(await load.next()).toBe(false);
  // The newest row goes and another takes its rowid, with a key of its own.
  await write(load.s, "DELETE FROM fx_keys WHERE id = 'd'", "INSERT INTO fx_keys (id, k, v) VALUES ('e', 'ke', 5)", "INSERT INTO fx_pairs (x, y) VALUES ('r', '2')");
  for (let final = false; !final; ) final = await load.next();
  await load.close();
  const loaded = await contentOf(load.to);
  expect(loaded).toEqual(await contentOf(load.from));
  expect(loaded.fx_keys!.map((row) => row[1])).toEqual(['a', 'b', 'c', 'e']);
});

it('changes a parent row in a round without taking its children with it', async () => {
  const load = await loadedForRounds({ cascade: true });
  // Applied as a delete and an insert, the parent's change would delete its children were foreign keys on.
  await write(load.s, "UPDATE fx_parent SET v = 10 WHERE id = 'm'");
  expect(await load.next()).toBe(true);
  await load.close();
  const loaded = await contentOf(load.to);
  expect(loaded).toEqual(await contentOf(load.from));
  expect(loaded.fx_child!.map((row) => row[1])).toEqual(['m1', 'm2', 'n1']);
});

it('refuses a round while the load is still putting its rows in', async () => {
  const load = await loadedForRounds({ steps: 1 });
  const { seq, revision } = load.chain();
  await expect(
    load.to.applyLoadedChanges(load.stageId, { seq, fromRevision: revision, toRevision: revision }, []).then(unwrapReply),
  ).rejects.toThrow("this load's rows are not all in yet");
});

it('keeps a row equal on a partial unique key when the changed row is outside that index', async () => {
  const load = await loadedForRounds();
  // B is outside the index, so it conflicts with nothing; A, inside it and unchanged, is never logged again.
  await write(load.s, "UPDATE fx_part SET v = 1 WHERE id = 'B'");
  expect(await load.next()).toBe(true);
  await load.close();
  const loaded = await contentOf(load.to);
  expect(loaded).toEqual(await contentOf(load.from));
  expect(loaded.fx_part!.map((row) => row[1])).toEqual(['A', 'B']);
});

it.each([
  ['from another revision than the stage ended at', {}, "than the stage's last page or change batch ended at"],
  ['on a stage that kept no revision', { noRevision: true as const }, 'this stage kept no revision'],
])('refuses a first round %s', async (_, opts, refusal) => {
  const load = await loadedForRounds(opts);
  const { seq } = load.chain();
  await expect(
    load.to.applyLoadedChanges(load.stageId, { seq, fromRevision: 'not-a-revision', toRevision: 'not-a-revision' }, []).then(unwrapReply),
  ).rejects.toThrow(refusal);
});

it('checks the foreign keys again from the first table after a round', async () => {
  const load = await loadedForRounds({ cascade: true });
  // Every table's foreign keys checked: the next step would close the load.
  for (let step = 0; step < 2; step++) expect(await load.step()).toBe(false);
  // A child naming no parent, written in the source with its foreign keys off, comes in a round.
  await write(load.s, 'PRAGMA foreign_keys = OFF', "INSERT INTO fx_child (id, parent) VALUES ('o1', 'gone')");
  expect(await load.next()).toBe(true);
  await expect(() => load.rawStep()).rejects.toThrow('a row of table "fx_child" names a row of "fx_parent" the dump does not hold');
});

/** A seeded generator of numbers in [0, 1) (mulberry32), so a red seed replays. */
function seeded(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random writes on `fx_fuzz` over small domains, so keys collide, swap and move; one refused by a key is skipped. */
function fuzzWrites(rand: () => number, n: number): string[] {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const lit = (v: string | number | null) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`);
  const domains: Record<string, readonly (string | number | null)[]> = {
    a: ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', null],
    b: ['b0', 'B0', 'b1', 'B1', 'b2', 'b3', 'b4', 'b8', null],
    c: [0, 1, 2, 3, null],
    d: ['d0', 'd1', 'd2', 'd3', 'd8', null],
    active: [0, 1],
    j: ['j0', 'J0', 'j1', 'J1', 'j2', 'j8', null],
  };
  const id = () => `'i${Math.floor(rand() * 10)}'`;
  const or = () => (rand() < 0.3 ? 'OR REPLACE ' : '');
  return Array.from({ length: n }, () => {
    const kind = rand();
    if (kind < 0.25) {
      const cols = Object.keys(domains);
      return `INSERT ${or()}INTO fx_fuzz (id, ${cols.join(', ')}) VALUES (${id()}, ${cols.map((c) => lit(pick(domains[c]!))).join(', ')})`;
    }
    if (kind < 0.85) {
      const col = pick(Object.keys(domains));
      return `UPDATE ${or()}fx_fuzz SET ${col} = ${lit(pick(domains[col]!))} WHERE id = ${id()}`;
    }
    return `DELETE FROM fx_fuzz WHERE id = ${id()}`;
  });
}

// Each seed: eight rounds of random writes, each followed by one round of one row, then the rest drained one row a
// round. The rounds stay below the capture's cut (`CAPTURE_CUT_BATCH`), from which it follows no new writes. Of the
// first 40 seeds, 12, 18, 22 and 28 go red when a round deletes no row equal on a unique key, and 5 when the
// incoming row is not held to a partial index's WHERE; they are kept for that.
it.each([1, 2, 3, 5, 12, 18, 22, 28])('follows random writes on every kind of unique key round by round (seed %i)', async (seed) => {
  const load = await loadedForRounds({ maxBytes: 1, fuzz: true });
  const rand = seeded(seed);
  for (let round = 0; round < 8; round++) {
    const statements = fuzzWrites(rand, 4);
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(load.s)), (_i, state) => {
      for (const sql of statements) {
        try {
          state.storage.sql.exec(sql);
        } catch {
          // Refused by a key: the source holds nothing of it, and neither must the load.
        }
      }
      // Three rows logged every round, so a round of one row never drains the capture before the writes end.
      state.storage.sql.exec('UPDATE fx_keys SET v = v + 1');
    });
    expect(await load.next()).toBe(false);
  }
  for (let final = false; !final; ) final = await load.next();
  await load.close();
  expect(await contentOf(load.to)).toEqual(await contentOf(load.from));
});

it('leaves foreign keys on for the calls after a round', async () => {
  const load = await loadedForRounds({ objectTarget: true, cascade: true });
  const foreignKeys = () =>
    runInDurableObject(load.objectTarget, (_i, state) => Number((state.storage.sql.exec('PRAGMA foreign_keys').one() as { foreign_keys: number }).foreign_keys));
  // On again in a call of its own, which nothing has written in yet: a load's piece leaves them off today.
  await runInDurableObject(load.objectTarget, (_i, state) => void state.storage.sql.exec('PRAGMA foreign_keys = ON'));
  expect(await foreignKeys()).toBe(1);
  await write(load.s, "UPDATE fx_parent SET v = 10 WHERE id = 'm'");
  expect(await load.next()).toBe(true);
  expect(await foreignKeys()).toBe(1);
});
