/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a move follows its source round by round, and takes the
 * frozen load instead when it cannot: a store whose unique key reads a generated column, decided before the first
 * page; or once, after `FACET_MOVE_MAX_WINDOWS` rounds that each caught up with a source written again.
 */
import { runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { copyAndSeal, FACET_MOVE_MAX_WINDOWS, type FacetMoveSide } from '../src/scope-facet-move.js';
import { unwrapReply } from '../src/do-reply.js';
import { bound } from './move-sides.js';
import { e, existingScope, invoke, routed, side } from './move-fixture.js';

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
