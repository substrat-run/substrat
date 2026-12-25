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
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_RESTARTS,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';
import { bound, crashPoints, evictedAfter } from './move-sides.js';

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

/** An object-form scope with two notes, each touched once. */
async function existingScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await touch(t, s, noteId);
  return { t, s };
}

/** The source as a move reads it, with a person writing through the route just before every seal. */
function writtenBeforeEverySeal(t: TenantId, s: ScopeId) {
  const from = side(e.OBJECT_SCOPE, s);
  const writes: Promise<unknown>[] = [];
  const busy: FacetMoveSide = {
    ...bound(from),
    async wipeCarried(scope, stamp, away, opts) {
      const write = touch(t, s, `w${writes.length}`);
      writes.push(write);
      // Long enough for a write nothing holds to land before the seal.
      await Promise.race([write, sleep(300)]);
      return from.wipeCarried(scope, stamp, away, opts);
    },
  };
  return { busy, writes };
}

describe('a busy scope moved into a facet (scope-facets.md §6)', () => {
  it('seals once a try holds its calls at the seal, and applies the held write once, in the facet', async () => {
    const { t, s } = await existingScope();
    const { busy, writes } = writtenBeforeEverySeal(t, s);
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: 2_000 });
    // The first attempt holds nothing, and its write lands first; the second holds the next at the door until the seal.
    expect(sealed.attempt).toBe(2);
    await Promise.all(writes);
    expect(writes).toHaveLength(2);
    expect(await setClass(s)).toEqual({ class: 'supervised' });
    expect(await notes(facetOnly, t, s)).toEqual([4, 4]);
    expect(await notes(routed, t, s)).toEqual([4, 4]);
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

  it('ends the hold at its bound, so a held write waits no longer, and a seal it outlasts gives up with the source whole', async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    const waited: number[] = [];
    const held: Promise<unknown>[] = [];
    const beforeSeal: boolean[] = [];
    let seals = 0;
    const slow: FacetMoveSide = {
      ...bound(from),
      async holdCalls(id, ms) {
        const out = await from.holdCalls!(id, ms);
        const at = Date.now();
        held.push(touch(t, s, `held${held.length}`).then(() => waited.push(Date.now() - at)));
        return out;
      },
      async wipeCarried(scope, stamp, away, opts) {
        // The first seal meets a write, so the try holds; every later one comes after the bound.
        if (seals++ === 0) await touch(t, s, 'late');
        else {
          // Judged by order, not by a time: did the held write run before this seal was tried, within a wait far below the 2 s default but far above a slow run? Only the
          // source's own bound (the injected 100 ms, not the default) ends the hold before a seal (the move releases it after), so a write still
          // held after the generous wait means the bound did not end it. A slow machine only delays it.
          beforeSeal.push(await Promise.race([Promise.all(held).then(() => true), sleep(1_500).then(() => false)]));
        }
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: slow, to: side(e.SCOPE, s), toClass: 'supervised', holdCallsMs: 100, attempts: FACET_MOVE_MAX_RESTARTS + 1,
      }),
    ).rejects.toThrow(/copied again from the start 3 times and did not seal/);
    await Promise.all(held);
    expect(held).toHaveLength(FACET_MOVE_MAX_RESTARTS);
    // Each held write ran once the source's own bound ended the hold, before every later seal was tried
    // (the seals outlast the bound), and never earlier than the bound allows.
    expect(beforeSeal).toEqual(Array(FACET_MOVE_MAX_RESTARTS).fill(true));
    for (const ms of waited) expect(ms).toBeGreaterThanOrEqual(80);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    const written = 2 + 1 + held.length;
    expect(await notes(routed, t, s)).toEqual([written, written]);
  });

  // The run that holds the calls evicted between any two steps of its last stage: nobody releases the
  // hold, which the source ends at its bound, so the held write runs once, where the scope is served
  // then. The scope's next wake continues the move, and a rollback brings every write back.
  it.each(crashPoints)('with its calls held, loses and doubles nothing when its run is evicted %s, and rolls back whole', async (_label, step, recorded) => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    let attempts = 0;
    let seals = 0;
    let paged = false;
    const held: Promise<string>[] = [];
    const busy: FacetMoveSide = {
      ...bound(from),
      // Writes while the held attempt's pages are read, before its hold: the drain needs more than one batch.
      async exportDumpPage(cursor, opts) {
        if (attempts >= 2 && cursor !== null && !paged) {
          paged = true;
          for (const noteId of ['a', 'a', 'c', 'd']) await touch(t, s, noteId);
        }
        return from.exportDumpPage(cursor, opts);
      },
      async holdCalls(id, ms) {
        const out = await from.holdCalls!(id, ms);
        held.push(touch(t, s, 'a').then(() => 'applied'));
        return out;
      },
      async wipeCarried(scope, stamp, away, opts) {
        if (seals++ === 0) await touch(t, s, 'late');
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    // Evicted only in the attempt that holds: the first is copied again once its write lands.
    const run = evictedAfter(busy, side(e.SCOPE, s), (c) => attempts >= 2 && step(c), recorded);
    let copy: FacetMoveCopyProgress | undefined;
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', maxBytes: 512, loadPieceRows: 3, holdCallsMs: 300,
        beforeAttempt: async () => void attempts++,
        onProgress: run.record((p) => (copy = p)),
      }),
    ).rejects.toThrow('evicted');
    expect(run.state.reached).toBe(true);

    // a 3 (and once more while held, if the hold began), b 1, late 1, c 1, d 1.
    expect(await Promise.all(held)).toEqual(held.map(() => 'applied'));
    const written = [5, 7 + held.length];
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

  it('runs a held write nowhere when the source resets with it held, and a later move and rollback keep the scope whole', async () => {
    const { t, s } = await existingScope();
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
    const written = 2 + 1;
    expect(await notes(routed, t, s)).toEqual([written, written]);
    expect(await routed.moveScopeIntoFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'supervised' });
    expect(await notes(facetOnly, t, s)).toEqual([written, written]);
    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await notes(routed, t, s)).toEqual([written, written]);
  });
});
