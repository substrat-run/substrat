/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a move follows its source round by round, and takes the
 * frozen load instead when it cannot: a store whose unique key reads a generated column, decided before the first
 * page; or once, after `FACET_MOVE_MAX_WINDOWS` rounds that each caught up with a source written again.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SCOPE_COPY_LEASE_MS, ulid } from '@substrat-run/kernel';
import { copyAndSeal, FACET_MOVE_CALL_HOLD_MAX_MS, FACET_MOVE_MAX_WINDOWS, FacetMovePaused, FacetMoveWindowOverrun, type FacetMoveCopyProgress, type FacetMoveSide } from '../src/scope-facet-move.js';
import { CAPTURE_REFUSALS } from '@substrat-run/contracts';
import { unwrapReply } from '../src/do-reply.js';
import { OUTBOX_PRUNE_ALARM_KEY } from '../src/outbox-prune-alarm.js';
import { SCOPE_SERVED_KEY } from '../src/scope-do.js';
import { RECONCILE_ASK_KEY, RECONCILE_ASKED_KEY } from '../src/reconcile-on-wake.js';
import { bound } from './move-sides.js';
import { HOLD_END_SLACK_MS } from '../src/call-door.js';
import { e, eventually, existingScope, invoke, movedScope, objectOnly, owner, routed, side } from './move-fixture.js';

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

/**
 * Runs `stub`'s alarm once, and returns when it has. Armed ahead, so nothing else runs it: one armed for now
 * fires by itself, and the test's reads would race it.
 */
const runAlarm = async (stub: DurableObjectStub) => {
  await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  expect(await runDurableObjectAlarm(stub)).toBe(true);
};
/** The object form's daily outbox prune, due now: an alarm job that records when it ran (`ranAt`). Run it with `runAlarm`. */
const pruneDue = (s: string) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), async (_i, state) => {
    await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: Date.now() - 1 });
  });
/** When the prune last ran, and the alarm the object holds. */
const pruneSeen = (s: string) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), async (_i, state) => ({
    ranAt: (await state.storage.get<{ ranAt?: number }>(OUTBOX_PRUNE_ALARM_KEY))?.ranAt ?? null,
    alarm: await state.storage.getAlarm(),
  }));

it('defers the source alarm due inside the window, and seals without copying again', async () => {
  const { t, s } = await existingScope();
  const holdMs = 5_000;
  const from = bound(side(e.OBJECT_SCOPE, s));
  const marker = from.loadMarker.bind(from);
  let window: { ranAt: number | null; alarm: number | null; asked: number } | undefined;
  // The caught-up check runs under the hold: the source's alarm comes due there.
  from.loadMarker = async () => {
    if (!window) {
      const asked = Date.now();
      await pruneDue(s);
      await runAlarm(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)));
      window = { ...(await pruneSeen(s)), asked };
    }
    return marker();
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: holdMs });
  expect(sealed).toMatchObject({ attempt: 1 });
  expect(sealed.frozen).toBeUndefined();
  // It ran nothing, and comes back when the hold ends at the latest.
  expect(window?.ranAt).toBeNull();
  expect(window?.alarm).toBeGreaterThan(window!.asked);
  expect(window?.alarm).toBeLessThanOrEqual(window!.asked + holdMs + HOLD_END_SLACK_MS);
});

it('runs the alarm a hold deferred exactly once after the hold ends', async () => {
  const { s } = await existingScope();
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const source = side(e.OBJECT_SCOPE, s);
  expect(await source.holdCalls!('h', 5_000)).toEqual({ held: true });
  await pruneDue(s);
  await runAlarm(stub);
  expect((await pruneSeen(s)).ranAt).toBeNull();
  await source.releaseCalls!('h');
  await runDurableObjectAlarm(stub);
  const ran = (await pruneSeen(s)).ranAt;
  expect(ran).not.toBeNull();
  // Due again only tomorrow: a second alarm does not run it again.
  await runAlarm(stub);
  expect((await pruneSeen(s)).ranAt).toBe(ran);
});

it("keeps a facet's due wake for the hold's end while a rollback holds the supervisor's calls", async () => {
  const { s } = await movedScope();
  const supervisor = e.SCOPE.get(e.SCOPE.idFromName(s));
  const seen = () =>
    runInDurableObject(supervisor, async (_i, state) => ({
      want: (state.storage.sql.exec(`SELECT value FROM _substrat_supervisor WHERE key = 'want_at'`).toArray()[0]?.value as string | undefined) ?? null,
      alarm: await state.storage.getAlarm(),
    }));
  const due = () =>
    runInDurableObject(supervisor, async (_i, state) => {
      state.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES ('want_at', ?)`, String(Date.now() - 1));
      // Armed ahead, so only `runDurableObjectAlarm` runs it: one armed for now fires by itself, and the test's
      // reads would race it.
      await state.storage.setAlarm(Date.now() + 60_000);
    });
  const asked = Date.now();
  expect(await side(e.SCOPE, s).holdCalls!('h', 5_000)).toEqual({ held: true });
  // The hold's end counts from when the supervisor took it, which is no later than its answer.
  const held5s = Date.now() + 5_000;
  await due();
  await runDurableObjectAlarm(supervisor);
  const held = await seen();
  expect(Number(held.want)).toBeGreaterThan(asked + HOLD_END_SLACK_MS);
  expect(Number(held.want)).toBeLessThanOrEqual(held5s + HOLD_END_SLACK_MS);
  expect(held.alarm).toBeLessThanOrEqual(Number(held.want));
  // Released, a wake due is taken and the facet's alarm forwarded, as before any hold.
  await side(e.SCOPE, s).releaseCalls!('h');
  await due();
  const planted = (await seen()).want;
  await runDurableObjectAlarm(supervisor);
  expect((await seen()).want).not.toBe(planted);
});

it('keeps a followed capture from idling out through a long load, its log asked at every step', async () => {
  const { t, s } = await existingScope();
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const to = bound(side(e.SCOPE, s));
  const step = to.loadStagedStep.bind(to);
  let steps = 0;
  // Every step of the rows takes most of a lease, and the source takes a write meanwhile: a capture asked nothing
  // since the pages would idle out at the second.
  to.loadStagedStep = async (...args) => {
    const out = await step(...args);
    // The rows' steps only: a write after the final round is one the seal refuses, as it should.
    if (out.refused !== false || out.rowsIn || out.done) return out;
    steps++;
    await runInDurableObject(source, (instance, state) => {
      state.storage.sql.exec('UPDATE _substrat_capture SET touched_at = touched_at - ?', Math.ceil(SCOPE_COPY_LEASE_MS * 0.6));
      (instance as unknown as { captureIdleAt: unknown }).captureIdleAt = undefined;
    });
    await invoke(routed, t, s, 'facets/touch', { noteId: `s${steps}` });
    return out;
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised', loadPieceRows: 1 });
  expect(steps).toBeGreaterThan(3);
  expect(sealed).toMatchObject({ attempt: 1 });
  expect(sealed.frozen).toBeUndefined();
});

it('runs an alarm job at the later of its due time and the hold\'s end: one due after the hold keeps its own time, never earlier, never lost', async () => {
  const { s } = await existingScope();
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const source = side(e.OBJECT_SCOPE, s);
  const dueAt = Date.now() + 60_000;
  await runInDurableObject(stub, (_i, state) => state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: dueAt }));
  expect(await source.holdCalls!('h', 5_000)).toEqual({ held: true });
  // An alarm for something else fires under the hold: it comes back at the hold's end, earlier than the prune.
  await runAlarm(stub);
  const deferred = await pruneSeen(s);
  expect(deferred.ranAt).toBeNull();
  expect(deferred.alarm).toBeLessThan(dueAt);
  await source.releaseCalls!('h');
  // At the hold's end the prune is not due yet: it does not run, and the alarm is armed for its time again.
  await runDurableObjectAlarm(stub);
  expect(await pruneSeen(s)).toEqual({ ranAt: null, alarm: dueAt });
});

it('counts the rows once, on both sides at one revision before the hold, and nothing in the window', async () => {
  const { t, s } = await existingScope();
  const seen: string[] = [];
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  from.exportDumpChanges = async (copyId, seq, opts) => {
    const reply = await changes(copyId, seq, opts);
    if (opts?.counts) seen.push(`counts at ${reply.failure ? 'failure' : reply.value.revision}`);
    return reply;
  };
  const hold = from.holdCalls!.bind(from);
  from.holdCalls = async (id, ms) => {
    seen.push('hold');
    return hold(id, ms);
  };
  const check = from.moveCheck.bind(from);
  from.moveCheck = async (opts) => {
    const reply = await check(opts);
    seen.push(`source check ${opts?.counts === false ? 'facts' : 'counted'}`);
    return reply;
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: 5_000 });
  expect(sealed).toMatchObject({ attempt: 1 });
  const revision = unwrapReply(await side(e.SCOPE, s).moveCheck()).revision;
  // The first check is the attempt's own, before the pages; the counts come before the hold, the window's check after.
  expect(seen).toEqual(['source check counted', 'source check counted', expect.stringMatching(/^counts at /), 'hold', 'source check facts']);
  expect(revision).not.toBeUndefined();
});

it('refuses a load whose counts differ from its source at the same revision, the source whole', async () => {
  const { t, s } = await existingScope();
  const to = bound(side(e.SCOPE, s));
  const check = to.moveCheck.bind(to);
  // The load's own count read wrong by one row: a fault of the copy, never a reason to copy again.
  to.moveCheck = async (opts) => {
    const reply = await check(opts);
    if (reply.failure || opts?.counts === false) return reply;
    return { value: { ...reply.value, tables: reply.value.tables.map((x) => (x.name === 'fixture_notes' && x.rows > 0 ? { ...x, rows: x.rows + 1 } : x)) } };
  };
  await expect(copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised' })).rejects.toThrow(
    /the load does not match its source at revision \S+ \(fixture_notes 2→3\)/,
  );
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).carriedAwayTo).toBeNull();
});

it("carries an AUTOINCREMENT table's counter, so ids the source used and deleted are not handed out again", async () => {
  const { t, s } = await existingScope();
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  await runInDurableObject(source, (_i, state) => {
    state.storage.sql.exec('CREATE TABLE fx_seq (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
    state.storage.sql.exec("INSERT INTO fx_seq (v) VALUES ('a'), ('b'), ('c')");
    state.storage.sql.exec('DELETE FROM fx_seq WHERE id = 3');
  });
  // During the rounds, one more id is used and deleted: the counter moves with no row to carry it.
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  let used = false;
  from.exportDumpChanges = async (copyId, seq, opts) => {
    if (opts?.follow && opts.maxBytes !== 0 && !used) {
      used = true;
      await runInDurableObject(source, (_i, state) => {
        state.storage.sql.exec("INSERT INTO fx_seq (v) VALUES ('d')");
        state.storage.sql.exec('DELETE FROM fx_seq WHERE id = 4');
      });
    }
    return changes(copyId, seq, opts);
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised' });
  expect(sealed).toMatchObject({ attempt: 1 });
  expect(used).toBe(true);
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck({ counts: false })).sequences).toEqual([{ name: 'fx_seq', seq: 4 }]);
});

it("carries an AUTOINCREMENT table's counter on the frozen load too, into the facet and back by a rollback", async () => {
  const { t, s } = await existingScope();
  // A unique key on a generated column: neither side can be followed round by round, so both loads are frozen.
  await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec('CREATE TABLE fx_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, g INTEGER GENERATED ALWAYS AS (n * 2) STORED)');
    state.storage.sql.exec('CREATE UNIQUE INDEX fx_gen_g ON fx_gen (g)');
    state.storage.sql.exec('CREATE TABLE fx_seq (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
    state.storage.sql.exec("INSERT INTO fx_seq (v) VALUES ('a'), ('b'), ('c')");
    state.storage.sql.exec('DELETE FROM fx_seq WHERE id = 3');
  });
  const counter = [{ name: 'fx_seq', seq: 3 }];
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).sequences).toEqual(counter);
  const objectForm = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
    claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
  };
  const claimed = await objectForm.claimScopeTransition(ulid(), 'object');
  if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: claimed.fence });
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).sequences).toEqual(counter);
});

it("holds the platform's served note made after the work state is taken, and the facet that then serves the scope answers it", async () => {
  const { t, s } = await existingScope();
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const servedNote = () => runInDurableObject(source, (_i, state) => state.storage.kv.get<string>(SCOPE_SERVED_KEY) ?? null);
  await runInDurableObject(source, (_i, state) => void state.storage.kv.delete(SCOPE_SERVED_KEY));
  // A provision, seat or reconcile notes the scope just after the move took its work state, inside the hold.
  const to = bound(side(e.SCOPE, s));
  const take = to.takeScopeWorkState.bind(to);
  let noted: Promise<{ noted: boolean }> | undefined;
  to.takeScopeWorkState = async (...args) => {
    const taken = await take(...args);
    noted ??= routed.noteServedLocal(t, s);
    return taken;
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised', holdCallsMs: 5_000 });
  expect(sealed).toMatchObject({ attempt: 1 });
  // Waited out at the door, then made where the scope is served: the facet, which refuses it.
  expect(await noted).toEqual({ noted: false });
  // Nothing written into the source the move had already taken the work state of.
  expect(await servedNote()).toBeNull();
});

it.each([
  // One more round, which counts before the hold as a fresh run does.
  ['caught up', (p: FacetMoveCopyProgress) => p.caughtUp === true, ['source check counted', expect.stringMatching(/^counts at /), 'hold', 'source check facts']],
  // No round left to count in: the window's check counts, under the hold.
  ['loaded', (p: FacetMoveCopyProgress) => p.loaded !== undefined, ['hold', 'source check counted']],
] as const)('compares the counts in a run that continues a copy paused %s by a run that recorded no count', async (_at, pauseAt, expected) => {
  const { t, s } = await existingScope();
  let progress: FacetMoveCopyProgress | undefined;
  const paused = await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
    onProgress: async (p) => {
      progress = p;
    },
    keepCopying: () => !(progress && pauseAt(progress)),
  }).then(() => expect.unreachable('sealed'), (err: unknown) => (err instanceof FacetMovePaused ? err.progress : Promise.reject(err)));
  // The pausing run recorded its count; progress written before that field was kept says nothing of it.
  expect(paused.counted).toBe(true);
  const older = { ...paused };
  delete older.counted;
  // What the continuing run asks of the source: counts at a round's revision, the hold, and the check.
  const seen: string[] = [];
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  from.exportDumpChanges = async (copyId, seq, opts) => {
    const reply = await changes(copyId, seq, opts);
    if (opts?.counts) seen.push(`counts at ${reply.failure ? 'failure' : reply.value.revision}`);
    return reply;
  };
  const hold = from.holdCalls!.bind(from);
  from.holdCalls = async (id, ms) => (seen.push('hold'), hold(id, ms));
  const check = from.moveCheck.bind(from);
  from.moveCheck = async (opts) => {
    const reply = await check(opts);
    seen.push(`source check ${opts?.counts === false ? 'facts' : 'counted'}`);
    return reply;
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: 5_000, resume: older });
  expect(sealed).toMatchObject({ attempt: 1 });
  // The run's own first check, then where it compared the counts.
  expect(seen).toEqual(['source check counted', ...expected]);
});

it('counts again in a copy started over, though the copy it continued had counted', async () => {
  const { t, s } = await existingScope();
  let progress: FacetMoveCopyProgress | undefined;
  const paused = await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
    onProgress: async (p) => {
      progress = p;
    },
    keepCopying: () => progress?.caughtUp !== true,
  }).then(() => expect.unreachable('sealed'), (err: unknown) => (err instanceof FacetMovePaused ? err.progress : Promise.reject(err)));
  expect(paused.counted).toBe(true);
  // The continuing run's first attempt meets a write just before its seal, so it copies again from the start.
  const seen: string[] = [];
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  from.exportDumpChanges = async (copyId, seq, opts) => {
    const reply = await changes(copyId, seq, opts);
    if (opts?.counts) seen.push('counts');
    return reply;
  };
  const wipe = from.wipeCarried.bind(from);
  let written = false;
  from.wipeCarried = async (...args) => {
    if (!written) {
      written = true;
      await invoke(routed, t, s, 'facets/touch', { noteId: 'late' });
    }
    return wipe(...args);
  };
  let attempt = 0;
  const sealed = await copyAndSeal({
    scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised', resume: paused,
    beforeAttempt: async () => {
      seen.push(`attempt ${++attempt}`);
    },
  });
  expect(sealed).toMatchObject({ attempt: 2 });
  // The first attempt trusts the count of the copy it continues; the copy started over counts its own.
  expect(seen).toEqual(['attempt 1', 'attempt 2', 'counts']);
});

it.each([
  // Under the hold, before the window's last look at the source: one more round carries the ask.
  ['in the hold', 1],
  // After the window's check, just before the seal: the fenced seal is refused, and the copy starts again once.
  ['just before the seal', 2],
] as const)('lets a live socket opened %s on an object freshly woken on a new version cost at most one more attempt, never a loop', async (when, attempts) => {
  const { t, s } = await existingScope();
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  // As after a deploy: the object last asked about another version, and its isolate is new, so its next
  // migration pass is its first. Written on the storage's own handle, which moves no write revision.
  await runInDurableObject(source, (_i, state) => {
    state.storage.sql.exec('UPDATE _substrat_meta SET value = ? WHERE key = ?', 'an-older-version', RECONCILE_ASKED_KEY);
  });
  // A page opens the live socket at that moment in every attempt, on an isolate whose pass has not run. Its
  // handshake is a request, not a call, so the door does not hold it, and admitting it runs the pass: the
  // first such pass on the new version writes the reconcile ask (through the scope's own writes).
  const asked: unknown[] = [];
  const sockets: WebSocket[] = [];
  const openSocket = async () => {
    await runInDurableObject(source, (instance) => {
      (instance as unknown as { migrationPromise?: unknown }).migrationPromise = undefined;
    });
    const response = await objectOnly.liveReads.subscribe({
      tenantId: t, scopeId: s, principal: owner,
      request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
    });
    response.webSocket!.accept();
    sockets.push(response.webSocket!);
    asked.push(await runInDurableObject(source, (_i, state) => state.storage.sql.exec('SELECT value FROM _substrat_meta WHERE key = ?', RECONCILE_ASK_KEY).one().value));
  };
  const from = bound(side(e.OBJECT_SCOPE, s));
  const to = bound(side(e.SCOPE, s));
  if (when === 'in the hold') {
    const hold = from.holdCalls!.bind(from);
    from.holdCalls = async (id, ms) => {
      const held = await hold(id, ms);
      await openSocket();
      return held;
    };
  } else {
    const take = to.takeScopeWorkState.bind(to);
    to.takeScopeWorkState = async (...args) => {
      await openSocket();
      return take(...args);
    };
  }
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: 5_000 });
  for (const ws of sockets) ws.close(1000);
  expect(sealed).toMatchObject({ attempt: attempts });
  // One socket an attempt, and one ask in all: the next attempt's pass finds the version asked and writes nothing.
  expect(sockets).toHaveLength(attempts);
  expect(new Set(asked).size).toBe(1);
});

it('stops the move after two copies whose last steps outlast the hold, with both numbers, and the source whole', async () => {
  const { t, s } = await existingScope();
  const holdMs = 50;
  const from = bound(side(e.OBJECT_SCOPE, s));
  const to = bound(side(e.SCOPE, s));
  // In every attempt a write is sent once the calls are held, and the last steps take three times the hold's bound:
  // the hold ends, the write goes in, and it lands before the seal. Decided by order, not by how fast the runner is:
  // the source's door holds for the longest it admits and the test ends the hold itself at the last step (the take),
  // as the bound would, once three bounds have passed, so no slow step before it can let the write in first.
  const hold = from.holdCalls!.bind(from);
  const release = from.releaseCalls!.bind(from);
  const writes: Promise<unknown>[] = [];
  let held: { id: string; at: number } | undefined;
  from.holdCalls = async (id, _ms) => {
    const out = await hold(id, FACET_MOVE_CALL_HOLD_MAX_MS);
    held = { id, at: Date.now() };
    writes.push(invoke(routed, t, s, 'facets/touch', { noteId: `held-${writes.length}` }));
    return out;
  };
  const take = to.takeScopeWorkState.bind(to);
  to.takeScopeWorkState = async (...args) => {
    expect(held).toBeDefined();
    while (Date.now() < held!.at + 3 * holdMs) await new Promise((r) => setTimeout(r, 5));
    expect(await release(held!.id)).toEqual({ released: true });
    await writes[writes.length - 1];
    return take(...args);
  };
  let attempts = 0;
  const stopped = await copyAndSeal({
    scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: holdMs,
    beforeAttempt: async () => void attempts++,
  }).then(() => expect.unreachable('sealed'), (err: unknown) => err);
  await Promise.all(writes);
  expect(stopped).toBeInstanceOf(FacetMoveWindowOverrun);
  const overrun = stopped as FacetMoveWindowOverrun;
  expect([attempts, overrun.boundMs]).toEqual([2, holdMs]);
  expect(overrun.tookMs).toBeGreaterThanOrEqual(3 * holdMs);
  expect(overrun.message).toContain(`the last step took ${overrun.tookMs} ms, longer than the ${holdMs} ms the app's calls may be held`);
  // Never sealed, so the source serves on, with every write in it.
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).carriedAwayTo).toBeNull();
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows).toBe(2 + attempts);
});

it('carries its overrun count across a pause, so the second overrun in the try stops the move in the run that continues it', async () => {
  const { t, s } = await existingScope();
  // Decided by order, not by how fast the runner is: the source's door holds the calls for the longest it admits, so
  // nothing lets the held write in by time, and the test opens the door itself at the load's last step (the take),
  // where the window is meant to run long. The move judges that write against its own bound of 1 ms, by then passed:
  // an overrun, and only there.
  const holdMs = 1;
  const from = bound(side(e.OBJECT_SCOPE, s));
  const to = bound(side(e.SCOPE, s));
  const hold = from.holdCalls!.bind(from);
  const release = from.releaseCalls!.bind(from);
  const writes: Promise<unknown>[] = [];
  let held: { id: string; at: number } | undefined;
  from.holdCalls = async (id, _ms) => {
    const out = await hold(id, FACET_MOVE_CALL_HOLD_MAX_MS);
    held = { id, at: Date.now() };
    writes.push(invoke(routed, t, s, 'facets/touch', { noteId: `held-${writes.length}` }));
    return out;
  };
  const take = to.takeScopeWorkState.bind(to);
  let takes = 0;
  to.takeScopeWorkState = async (...args) => {
    takes++;
    // The hold ends here, as its bound would end it: the held write lands before the seal, and the move's clock is
    // past the bound it judges by.
    expect(held).toBeDefined();
    expect(await release(held!.id)).toEqual({ released: true });
    await writes[writes.length - 1];
    while (Date.now() <= held!.at + holdMs) await new Promise((r) => setTimeout(r, 1));
    return take(...args);
  };
  // The first attempt overruns; the copy again pauses at its first boundary, before any hold.
  let attempts = 0;
  const paused = await copyAndSeal({
    scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: holdMs,
    beforeAttempt: async () => void attempts++, keepCopying: () => attempts < 2,
  }).then(() => expect.unreachable('sealed'), (err: unknown) => err);
  expect(paused).toBeInstanceOf(FacetMovePaused);
  expect([takes, (paused as FacetMovePaused).progress.overruns]).toEqual([1, 1]);
  // Continued, its next overrun is the try's second: the move stops there, never a third window.
  const stopped = await copyAndSeal({
    scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: holdMs, resume: (paused as FacetMovePaused).progress,
  }).then(() => expect.unreachable('sealed'), (err: unknown) => err);
  await Promise.all(writes);
  expect(stopped).toBeInstanceOf(FacetMoveWindowOverrun);
  expect(takes).toBe(2);
  expect(await routed.scopeClassLocal(s)).toBe('object');
});

it('counts the rows only at the drained round\'s revision: a row written just before the count costs one more round, never a fault', async () => {
  const { t, s } = await existingScope();
  const from = bound(side(e.OBJECT_SCOPE, s));
  const changes = from.exportDumpChanges.bind(from);
  let written = false;
  from.exportDumpChanges = async (copyId, seq, opts) => {
    // The first ask for the counts: a new row lands after the drained round and before the count reads it.
    if (opts?.counts === true && !written) {
      written = true;
      await invoke(routed, t, s, 'facets/touch', { noteId: 'between' });
    }
    return changes(copyId, seq, opts);
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised' });
  expect([written, sealed.attempt]).toEqual([true, 1]);
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows).toBe(3);
});

it('copies again as before when a write the hold did not hold lands before its bound, however often', async () => {
  const { t, s } = await existingScope();
  const source = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const to = bound(side(e.SCOPE, s));
  // In two attempts, just before the seal and well inside the bound, a write reaches the source past its door:
  // two ordinary copies again, where two windows its hold did not cover would have stopped the move.
  const take = to.takeScopeWorkState.bind(to);
  let written = 0;
  to.takeScopeWorkState = async (...args) => {
    if (written < 2) {
      const id = `past-the-door-${++written}`;
      await runInDurableObject(source, (instance) => {
        (instance as unknown as { sql: { exec(q: string, ...a: unknown[]): unknown } }).sql.exec('INSERT INTO fixture_notes (id, n) VALUES (?, 1)', id);
      });
    }
    return take(...args);
  };
  const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised', holdCallsMs: 5_000 });
  expect(sealed).toMatchObject({ attempt: 3 });
  expect(unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows).toBe(4);
});
