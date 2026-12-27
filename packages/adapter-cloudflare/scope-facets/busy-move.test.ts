/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6, "A busy scope"): a scope written so often
 * that a write lands between every copy's final batch and its seal. A try that has copied again holds
 * the calls at the source's door from its last page to its seal, for a bound the source keeps itself,
 * so such a scope seals; a seal that outlasts the bound gives up as before, the source whole.
 *
 * Writes go through the app's route (`routed`), which is how a person's write reaches a scope in an
 * app that runs both classes, and every assertion counts each write once where the scope is served.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import {
  copyAndSeal,
  FACET_MOVE_CALL_HOLD_MAX_MS,
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_RESTARTS,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
  FacetMoveWindowOverrun,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';
import { bound, crashPoints, evictedAfter } from './move-sides.js';
import { unwrapReply } from '../src/do-reply.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const hostOver = (scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope, permissions, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The app that runs both classes: every call goes where the record says, through the object's door. */
const routed = hostOver(e.OBJECT_SCOPE, e.SCOPE);
/** A caller still addressing the object form, as a route read before the move would. */
const objectOnly = hostOver(e.OBJECT_SCOPE);
/** A caller addressing the supervisor class directly. */
const facetOnly = hostOver(e.SCOPE);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
const touch = (t: TenantId, s: ScopeId, noteId: string) => invoke(routed, t, s, 'facets/touch', { noteId });
/** The notes and the sum of their touches, where `h` reads the scope: an update moves the sum, never the count. */
const notes = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => [await invoke(h, t, s, 'facets/count', {}), await invoke(h, t, s, 'facets/sum', {})];
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const objectForm = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const setClass = (s: ScopeId) =>
  (objectForm(s) as unknown as { setScopeClassHere(to: 'supervised'): Promise<unknown> }).setScopeClassHere('supervised');

/**
 * An object-form scope with two notes, each touched once. `frozen`: its store also holds a table whose unique key is
 * on a generated column, so a move cannot follow it round by round and takes the frozen load (`roundsRefused`).
 */
async function existingScope(mode: Mode = 'rounds') {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await touch(t, s, noteId);
  if (mode === 'frozen') {
    await runInDurableObject(objectForm(s), (_i, state) => {
      state.storage.sql.exec('CREATE TABLE fx_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, g INTEGER GENERATED ALWAYS AS (n * 2) STORED)');
      state.storage.sql.exec('CREATE UNIQUE INDEX fx_gen_g ON fx_gen (g)');
    });
  }
  return { t, s };
}
/**
 * A move following its source round by round holds the calls through its window from its first attempt; the frozen
 * load holds them only from a try's first copy again. Each case that turns on which attempt holds runs both ways.
 */
type Mode = 'rounds' | 'frozen';
const MODES: Mode[] = ['rounds', 'frozen'];

/**
 * The source as a move reads it, with a person writing through the route just before every seal. Decided
 * by order, never by a time: in an attempt that holds nothing the write is awaited, so it has landed when
 * the seal is tried; in one that holds the calls it waits at the door, which the move opens after the seal.
 */
function writtenBeforeEverySeal(t: TenantId, s: ScopeId) {
  const from = side(e.OBJECT_SCOPE, s);
  const writes: Promise<unknown>[] = [];
  let holding = false;
  const busy: FacetMoveSide = {
    ...bound(from),
    async holdCalls(id, ms) {
      const out = await from.holdCalls!(id, ms);
      holding = out.held;
      return out;
    },
    async wipeCarried(scope, stamp, away, opts) {
      const write = touch(t, s, `w${writes.length}`);
      writes.push(write);
      if (!holding) await write;
      holding = false;
      return from.wipeCarried(scope, stamp, away, opts);
    },
  };
  return { busy, writes };
}

describe('a busy scope moved into a facet (scope-facets.md §6)', () => {
  it.each(MODES)('seals once a try holds its calls at the seal, and applies the held write once, in the facet (%s)', async (mode) => {
    const { t, s } = await existingScope(mode);
    const { busy, writes } = writtenBeforeEverySeal(t, s);
    // The longest hold a source admits: the move releases it right after the seal, so it costs nothing, and
    // no slow step between the hold and the seal can outlast it and let the held write in first.
    const sealed = await copyAndSeal({
      scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: FACET_MOVE_CALL_HOLD_MAX_MS,
    });
    // Rounds: the first attempt holds its write at the door until the seal. Frozen: the first holds nothing, and its
    // write lands first; the second holds the next.
    const attempts = mode === 'rounds' ? 1 : 2;
    expect(sealed.attempt).toBe(attempts);
    await Promise.all(writes);
    expect(writes).toHaveLength(attempts);
    expect(await setClass(s)).toEqual({ class: 'supervised' });
    expect(await notes(facetOnly, t, s)).toEqual([2 + attempts, 2 + attempts]);
    expect(await notes(routed, t, s)).toEqual([2 + attempts, 2 + attempts]);
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
  });

  it('never seals the same scope without the hold', async () => {
    const { t, s } = await existingScope();
    const { busy, writes } = writtenBeforeEverySeal(t, s);
    await expect(
      copyAndSeal({ scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised', attempts: FACET_MOVE_MAX_RESTARTS + 1 }),
    ).rejects.toThrow(/copied again from the start 3 times and did not seal/);
    await Promise.all(writes);
    expect(writes).toHaveLength(FACET_MOVE_MAX_RESTARTS + 1);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await notes(routed, t, s)).toEqual([2 + writes.length, 2 + writes.length]);
  });

  it.each(MODES)('ends the hold at its bound, so a held write waits no longer, and a seal it outlasts twice stops the move with the source whole (%s)', async (mode) => {
    const { t, s } = await existingScope(mode);
    const from = side(e.OBJECT_SCOPE, s);
    const holdMs = 100;
    const waited: number[] = [];
    const held: Promise<unknown>[] = [];
    /** The hold this attempt began, whose write is not sent yet, and when the move asked for it. */
    let unsent: { asked: number } | null = null;
    let seals = 0;
    const slow: FacetMoveSide = {
      ...bound(from),
      async holdCalls(id, ms) {
        const asked = Date.now();
        const out = await from.holdCalls!(id, ms);
        unsent = { asked };
        return out;
      },
      // The first read of the source after the hold is the one after the final batch: the held write is sent
      // then, so it can never be part of the copy, and whenever the bound lets it in, the check or the fenced
      // seal finds it and the attempt copies again.
      async moveCheck() {
        const out = await from.moveCheck();
        if (unsent) {
          const { asked } = unsent;
          unsent = null;
          held.push(touch(t, s, `held${held.length}`).then(() => waited.push(Date.now() - asked)));
        }
        return out;
      },
      // The move never releases a hold here: only the source's own bound can let a held write in.
      async releaseCalls() {
        return { released: false };
      },
      async wipeCarried(scope, stamp, away, opts) {
        // The first seal meets a write, so the try holds; every later one waits for the held write, which
        // only the bound can let in (a hold the bound never ended keeps this waiting, and the test times out).
        if (seals++ === 0) await touch(t, s, 'late');
        else await Promise.all(held);
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: slow, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: holdMs, attempts: FACET_MOVE_MAX_RESTARTS + 1,
      }),
    ).rejects.toThrow(FacetMoveWindowOverrun);
    // Every attempt held the calls (frozen: every one after the first), and the bound let each held write in:
    // refused by the check or by the fenced seal, whichever it reached first, never sealed past. The second
    // refusal past the bound stops the move (scope-facets.md §6), so two holds were outlasted.
    const holds = 2;
    expect(held).toHaveLength(holds);
    expect(waited).toHaveLength(holds);
    // Never earlier than the bound: timed from before the move asked, so a slow answer only adds to it.
    for (const ms of waited) expect(ms).toBeGreaterThanOrEqual(holdMs);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    const written = 2 + 1 + held.length;
    expect(await notes(routed, t, s)).toEqual([written, written]);
  });

  // The run that holds the calls evicted between any two steps of its last stage: nobody releases the
  // hold, which the source ends at its bound, so the held write runs once, where the scope is served
  // then. The scope's next wake continues the move, and a rollback brings every write back.
  // Decided by order, not by time: the hold is far longer than any step, and the test ends it itself
  // where the bound would, after the eviction (and, in the first attempt, before its late write), so a
  // slow runner cannot land a held write before the seal and turn the eviction into a refused seal.
  it.each(crashPoints)('with its calls held, loses and doubles nothing when its run is evicted %s, and rolls back whole', async (_label, step, recorded) => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    let attempts = 0;
    let seals = 0;
    let paged = false;
    const held: Promise<string>[] = [];
    // Every touch the scope accepted, `a` and `b` from `existingScope` first. What the scope serves is judged
    // against these, not against the touches the test meant to make: which of them run depends on where an
    // attempt starts over, and on a slow runner one can start over before its seal and never write `late`.
    const accepted = ['a', 'b'];
    const write = (noteId: string) => touch(t, s, noteId).then((out) => (accepted.push(noteId), out));
    const busy: FacetMoveSide = {
      ...bound(from),
      // Writes while the held attempt's pages are read, before its hold: the drain needs more than one batch.
      async exportDumpPage(cursor, opts) {
        if (attempts >= 2 && cursor !== null && !paged) {
          paged = true;
          for (const noteId of ['a', 'a', 'c', 'd']) await write(noteId);
        }
        return from.exportDumpPage(cursor, opts);
      },
      async holdCalls(id, ms) {
        const out = await from.holdCalls!(id, ms);
        if (out.held) holdId = id;
        held.push(write('a').then(() => 'applied'));
        return out;
      },
      async wipeCarried(scope, stamp, away, opts) {
        if (seals++ === 0) {
          await endHold();
          await write('late');
        }
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    let holdId: string | null = null;
    // Where the source's bound would end the hold: the held write then goes on.
    const endHold = async () => {
      if (holdId !== null) await from.releaseCalls!(holdId);
      holdId = null;
    };
    // Evicted only in the attempt that holds: the first is copied again once its write lands.
    const run = evictedAfter(busy, side(e.SCOPE, s), (c) => attempts >= 2 && step(c), recorded);
    let copy: FacetMoveCopyProgress | undefined;
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', maxBytes: 512, loadPieceRows: 3, holdCallsMs: 5_000,
        beforeAttempt: async () => void attempts++,
        onProgress: run.record((p) => (copy = p)),
      }),
    ).rejects.toThrow('evicted');
    expect(run.state.reached).toBe(true);
    await endHold();

    // Every accepted touch is served once: one note per id, one count per touch.
    expect(await Promise.all(held)).toEqual(held.map(() => 'applied'));
    const written = [new Set(accepted).size, accepted.length];
    expect(await notes(routed, t, s)).toEqual(written);

    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, ...(copy ? { copy } : {}) };
    await runInDurableObject(objectForm(s), async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, registered);
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(objectForm(s))).toBe(true);
    expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
    expect(await notes(facetOnly, t, s)).toEqual(written);
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);

    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await notes(routed, t, s)).toEqual(written);
    expect(await notes(objectOnly, t, s)).toEqual(written);
  });

  it.each(MODES)('runs a held write nowhere when the source resets with it held, and a later move and rollback keep the scope whole (%s)', async (mode) => {
    const { t, s } = await existingScope(mode);
    const from = side(e.OBJECT_SCOPE, s);
    let seals = 0;
    const held: Promise<string>[] = [];
    const busy: FacetMoveSide = {
      ...bound(from),
      async holdCalls(id, ms) {
        const out = await from.holdCalls!(id, ms);
        held.push(touch(t, s, 'held').then(() => 'applied', () => 'failed'));
        await sleep(100);
        // The object form's isolate is reset with the write waiting at its door, the hold with it.
        await runInDurableObject(objectForm(s), (_i, state) => state.abort()).catch(() => undefined);
        return out;
      },
      async wipeCarried(scope, stamp, away, opts) {
        if (seals++ === 0) await touch(t, s, 'late');
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    // The run that held the calls loses its source with the reset, and stops: nothing sealed.
    await expect(copyAndSeal({ scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: 2_000 })).rejects.toThrow();
    // The write waited at the door of the isolate the reset ended: its caller is told it failed, and it
    // ran nowhere. The source still serves the scope, whole, and the next move takes it.
    expect(await Promise.all(held)).toEqual(['failed']);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    // Rounds: the first attempt holds and is reset before any seal, so no late write was sent. Frozen: the first
    // attempt's seal met the late write, and the second held and was reset.
    const written = mode === 'rounds' ? 2 : 2 + 1;
    expect(await notes(routed, t, s)).toEqual([written, written]);
    expect(await routed.moveScopeIntoFacetLocal(s)).toMatchObject({ class: 'supervised' });
    expect(await notes(facetOnly, t, s)).toEqual([written, written]);
    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await notes(routed, t, s)).toEqual([written, written]);
  });
  it('runs an erasure that becomes owed under the hold, and the move starts again and carries the scope erased', async () => {
    const { t, s } = await existingScope();
    // Person-a's oldest event, with a payload an erasure clears.
    await runInDurableObject(objectForm(s), (_i, state) =>
      state.storage.sql.exec(`UPDATE _substrat_outbox SET subject_id = 'person-a', pii_class = 'personal' WHERE id = (SELECT MIN(id) FROM _substrat_outbox)`),
    );
    const from = side(e.OBJECT_SCOPE, s);
    let holds = 0;
    let firstPages = 0;
    const busy: FacetMoveSide = {
      ...bound(from),
      async exportDumpPage(cursor, opts) {
        if (cursor === null) firstPages++;
        return from.exportDumpPage(cursor, opts);
      },
      async holdCalls(id, ms) {
        const out = await from.holdCalls!(id, ms);
        if (holds++ === 0) {
          expect(out.held).toBe(true);
          // What a load landing mid-move leaves (`oweErasures`), then the source's alarm, with its calls held.
          await runInDurableObject(objectForm(s), async (instance) => {
            (instance as unknown as { oweErasures(subjects: string[], stage: undefined): void }).oweErasures(['person-a'], undefined);
            await (instance as unknown as { alarm(): Promise<void> }).alarm();
          });
          // The alarm ran the erasure itself, with the hold still standing: it is the erasure's only retry.
          const left = await runInDurableObject(objectForm(s), (_i, state) => [
            ...state.storage.sql.exec(`SELECT payload FROM _substrat_outbox WHERE subject_id = 'person-a'`),
          ].map((r) => r.payload));
          expect(left).toEqual([null]);
        }
        return out;
      },
    };
    const sealed = await copyAndSeal({
      scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: FACET_MOVE_CALL_HOLD_MAX_MS,
    });
    // It moved the revision and ended the capture, so the copy started again.
    expect(firstPages).toBeGreaterThan(1);
    expect(sealed.attempt).toBeGreaterThan(1);
    expect(await setClass(s)).toEqual({ class: 'supervised' });
    // What the facet serves holds person-a's event with its payload cleared, and every note.
    const page = unwrapReply(await side(e.SCOPE, s).exportDumpPage(null, { maxBytes: 50_000_000 }));
    const outbox = page.tables.find((x) => x.name === '_substrat_outbox')!;
    const [subject, payload] = [outbox.columns.indexOf('subject_id'), outbox.columns.indexOf('payload')];
    expect(outbox.rows.filter((r) => r[subject] === 'person-a').map((r) => r[payload])).toEqual([null]);
    expect(await notes(facetOnly, t, s)).toEqual([2, 2]);
  });
});
