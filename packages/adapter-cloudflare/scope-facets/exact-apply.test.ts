/**
 * Track B (scope-facets.md §6): rounds of a capture's changes applied to a load in pieces before it closes
 * (`applyLoadedChanges`), for a source that keeps taking writes. The load keeps its rows' rowids, which the
 * capture names them by, and each round is applied exactly: no conflict resolution, a row equal on a unique key
 * deleted before the row that takes the key goes in, a table without a rowid replaced whole. The rounds form a
 * chain kept with the load.
 *
 * The source is an object form with two tables of its own besides the fixture's (created in its store, so the
 * dump and the capture carry them as any module table): `fx_keys`, a rowid table with a second unique key, and
 * `fx_pairs`, WITHOUT ROWID. The oracle is the whole content of every one of the three tables, rowids included.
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
const TABLES = ['fixture_notes', 'fx_keys', 'fx_pairs'];

/** Every row of the three tables, each led by its rowid where it has one, read through a capture's pages. */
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
 * capture's changes and applies it; `close` runs the load to its end.
 */
async function loadedForRounds(opts: { maxBytes?: number } = {}) {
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
  );
  const from = source(s);
  const to = target(s);
  const sourceNow = unwrapReply(await from.moveCheck());
  unwrapReply(await to.fixScopeTypeReply(sourceNow.scopeType, s));
  unwrapReply(await to.fixScopeParentReply(sourceNow.parentScope ?? undefined, s));
  const expect_: LoadMarker = await to.loadMarker();
  const copyId = ulid();
  const stageId = ulid();
  let seq = 0;
  let cursor: string | null = null;
  do {
    const page: ScopeDumpPage = unwrapReply(await from.exportDumpPage(cursor, { stamp: true, capture: copyId }));
    unwrapReply(await to.stageDumpPage(stageId, seq++, page.tables));
    cursor = page.next;
  } while (cursor !== null);
  const loadOpts = { sourceScopeId: s, exact: true, markCopy: false, provisionedFor: t, expect: expect_, keepRowids: true };
  // The first step opens the load, the second puts every row in (one piece holds them all).
  for (let step = 0; step < 2; step++) expect((await to.loadStagedStep(stageId, s, loadOpts)).refused).toBe(false);
  let batch = 1;
  let revision: string | null = null;
  const pageOpts = opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {};
  return {
    t, s, from, to, stageId,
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
