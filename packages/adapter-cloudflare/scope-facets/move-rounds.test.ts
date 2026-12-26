/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a move follows its source round by round, and takes the
 * frozen load instead when it cannot: a store whose unique key reads a generated column, decided before the first
 * page; or once, after `FACET_MOVE_MAX_WINDOWS` rounds that each caught up with a source written again.
 */
import { runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SCOPE_COPY_LEASE_MS } from '@substrat-run/kernel';
import { copyAndSeal, FACET_MOVE_MAX_WINDOWS, FacetMovePaused, type FacetMoveCopyProgress, type FacetMoveSide } from '../src/scope-facet-move.js';
import { CAPTURE_REFUSALS } from '@substrat-run/contracts';
import { unwrapReply } from '../src/do-reply.js';
import { bound } from './move-sides.js';
import { e, eventually, existingScope, invoke, routed, side } from './move-fixture.js';

/** The source's store gains `fx_gen`, whose unique key is on its generated column `g`, with two rows. */
const withGeneratedKey = (s: string) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec('CREATE TABLE fx_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, g INTEGER GENERATED ALWAYS AS (n * 2) STORED)');
    state.storage.sql.exec('CREATE UNIQUE INDEX fx_gen_g ON fx_gen (g)');
    state.storage.sql.exec("INSERT INTO fx_gen (id, n) VALUES ('A', 1), ('B', 2)");
  });

/** The side, counting the rounds of changes it is asked to apply. */
const countingRounds = (to: FacetMoveSide) => {
  const counted = bound(to);
  const rounds = { n: 0 };
  const apply = counted.applyLoadedChanges.bind(counted);
  counted.applyLoadedChanges = (...args) => {
    rounds.n++;
    return apply(...args);
  };
  return { side: counted, rounds };
};

it('moves a source whose unique key reads a generated column by the frozen load, decided before the first page', async () => {
  const { t, s } = await existingScope();
  await withGeneratedKey(s);
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).roundsRefused).toBe(
    'table fx_gen has a generated column, and its unique index fx_gen_g is keyed on a generated column',
  );
  const to = countingRounds(side(e.SCOPE, s));
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: to.side, toClass: 'supervised' });
  expect(sealed).toMatchObject({ attempt: 1, frozen: expect.stringMatching(/^the source cannot be followed round by round: table fx_gen/) });
  expect(to.rounds.n).toBe(0);
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fx_gen')?.rows).toBe(2);
});

it(`falls back to the frozen load once, after ${FACET_MOVE_MAX_WINDOWS} rounds that each caught up with a source written again`, async () => {
  const { t, s } = await existingScope();
  // Every time the copy asks whether the source is still where its last round ended, a write has just landed.
  const from = bound(side(e.OBJECT_SCOPE, s));
  const marker = from.loadMarker.bind(from);
  let writes = 0;
  from.loadMarker = async () => {
    if (writes < FACET_MOVE_MAX_WINDOWS) {
      writes++;
      await invoke(routed, t, s, 'facets/touch', { noteId: `w${writes}` });
    }
    return marker();
  };
  const to = countingRounds(side(e.SCOPE, s));
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: to.side, toClass: 'supervised' });
  expect(sealed).toMatchObject({
    attempt: 2,
    frozen: `the source was written after every one of ${FACET_MOVE_MAX_WINDOWS} rounds that caught up with it`,
  });
  // One round a window, all in the first attempt: the frozen one applies none.
  expect(to.rounds.n).toBe(FACET_MOVE_MAX_WINDOWS);
  expect(writes).toBe(FACET_MOVE_MAX_WINDOWS);
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows).toBe(2 + FACET_MOVE_MAX_WINDOWS);
});

it('ends a followed capture whose log outgrows its bound, its log and triggers with it, and moves by the frozen load', async () => {
  const { t, s } = await existingScope();
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  let atBound: { refused: string; capture: unknown[] } | undefined;
  from.exportDumpChanges = async (copyId, seq, opts) => {
    // Before the first round: more rows written than the bound lets the log hold.
    if (opts?.follow && !atBound) for (const noteId of ['x1', 'x2', 'x3']) await invoke(routed, t, s, 'facets/touch', { noteId });
    const reply = await changes(copyId, seq, opts);
    if (opts?.follow && !atBound) {
      atBound = {
        refused: await Promise.resolve(reply).then(unwrapReply).then(() => '', (err: Error) => err.message),
        capture: await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
          state.storage.sql.exec(`SELECT type, name FROM sqlite_master WHERE name GLOB '_substrat_capture*' OR sql LIKE '%_substrat_capture_changes%'`).toArray(),
        ),
      };
    }
    return reply;
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised', followMaxRows: 3 });
  expect(atBound).toEqual({ refused: expect.stringContaining(CAPTURE_REFUSALS.followBound), capture: [] });
  expect(sealed).toMatchObject({ attempt: 2, frozen: "the source's capture logged more rows than a move follows" });
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows).toBe(5);
});

it('ends the capture of a move that stopped mid-rounds once it idles out, its log and triggers with it', async () => {
  const { t, s } = await existingScope();
  let progress: FacetMoveCopyProgress | undefined;
  // The run stops after its first round and nothing continues it.
  await expect(
    copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
      onProgress: async (p) => {
        progress = p;
      },
      keepCopying: () => (progress?.rounds ?? 0) === 0,
    }),
  ).rejects.toBeInstanceOf(FacetMovePaused);
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const capture = () =>
    runInDurableObject(source, (_i, state) =>
      state.storage.sql.exec(`SELECT type, name FROM sqlite_master WHERE name GLOB '_substrat_capture*' OR sql LIKE '%_substrat_capture_changes%'`).toArray(),
    );
  expect((await capture()).length).toBeGreaterThan(0);
  // A lease without a word from the copier: the capture's last ask, set back, and its clock read again.
  await runInDurableObject(source, (instance, state) => {
    state.storage.sql.exec('UPDATE _substrat_capture SET touched_at = touched_at - ?', SCOPE_COPY_LEASE_MS + 1);
    (instance as unknown as { captureIdleAt: unknown }).captureIdleAt = undefined;
  });
  await invoke(routed, t, s, 'facets/touch', { noteId: 'after' });
  await eventually(async () => expect(await capture()).toEqual([]));
});

it('takes no round from a source that does not follow its capture, and moves it by the frozen load', async () => {
  const { t, s } = await existingScope();
  // A source deployed before rounds: it answers a batch asked with `follow` as any other, without `followed`.
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  from.exportDumpChanges = async (copyId, seq, opts) => {
    const reply = await changes(copyId, seq, opts);
    if (reply.failure) return reply;
    const older = { ...reply.value };
    delete older.followed;
    return { value: older };
  };
  const to = countingRounds(side(e.SCOPE, s));
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: to.side, toClass: 'supervised' });
  expect(sealed).toMatchObject({ attempt: 2, frozen: 'the source does not follow a capture (it was deployed before rounds)' });
  expect(to.rounds.n).toBe(0);
});
