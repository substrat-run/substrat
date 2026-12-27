/**
 * Track B (`src/scope-facet-move.ts`, `KEPT_COPY_KEY`): a copy a move or a rollback left unserved, which no
 * run will continue, has a time limit. The object form's own wake wipes it once it has been left for the
 * window (`facetMoveWake.keptCopyMs`, here `KEPT_COPY_TEST_MS`), through the wipe a withdrawal, an erasure
 * and a deletion use: decided under the scope's transition claim from what serves the scope then, never the
 * side that serves and never a copy the facet is sealed toward, and never while a run holds the claim. A
 * wipe that cannot run is tried again after a growing wait, up to `KEPT_COPY_MAX_TRIES`; a scope with no
 * copy pays nothing for any of it.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import {
  FACET_COPY_KEY,
  FACET_MOVE_BACKOFF_MS,
  FACET_MOVE_KEY,
  FACET_MOVE_STALL_MS,
  FACET_ROLLBACK_REQUEST_KEY,
  FacetMovePaused,
  copyAndSeal,
  type FacetMoveRegistration,
  KEPT_COPY_KEY,
  KEPT_COPY_MAX_TRIES,
  KEPT_COPY_MS,
  OBJECT_COPY_KEY,
  facetMoveBackoffMs,
  type KeptCopyTimer,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { KEPT_COPY_SWITCH_OFF, KEPT_COPY_TEST_MS, type FixtureEnv } from './fixture/worker.js';
import { side } from './move-fixture.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const ns = e.OBJECT_SCOPE_KEPT_COPY;

const hostOver = (scope: DurableObjectNamespace, supervisedScope: DurableObjectNamespace = e.SCOPE) => {
  const h = new CloudflareScopeHost({ scope, permissions, supervisedScope });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const routed = hostOver(ns);
const count = async (t: string, s: ScopeId) => (await routed.getScope(owner, tenantId.parse(t), s)).invoke('facets/count', {});
const stubOf = (s: ScopeId) => ns.get(ns.idFromName(s));
const objectForm = (s: ScopeId) =>
  stubOf(s) as unknown as {
    claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number, opts?: { wake?: boolean }): Promise<{ claimed: true; fence: number } | { refused: string }>;
    releaseScopeTransition(id: string): Promise<unknown>;
    scopeClassHere(): Promise<'object' | 'supervised'>;
  };
const kvOf = <T = unknown>(s: ScopeId, key: string) => runInDurableObject(stubOf(s), (_i, state) => (state.storage.kv.get(key) as T | undefined) ?? null);
const alarmOf = (s: ScopeId) => runInDurableObject(stubOf(s), (_i, state) => state.storage.getAlarm());
const stageOf = (s: ScopeId) =>
  runInDurableObject(stubOf(s), (_i, state) => {
    const present = state.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_stage'`).toArray();
    return present.length > 0 && state.storage.sql.exec(`SELECT 1 FROM _substrat_stage`).toArray().length > 0;
  });
/** The capture a paused copy holds open on this object: its log and triggers. */
const captures = (s: ScopeId) =>
  runInDurableObject(stubOf(s), (_i, state) => state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*'`).toArray().length);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 2_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await sleep(20);
  }
}

/** A scope moved into its facet, with two notes. */
async function movedScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  await routed.moveScopeIntoFacetLocal(s);
  return { t, s };
}

/**
 * A namespace whose stubs answer `method` with `answer` (a throw by default: an error that says nothing about
 * the copy, as a lost connection's), and pass every other call through.
 */
function failing(real: DurableObjectNamespace, method: RegExp, answer?: () => Promise<unknown>): DurableObjectNamespace {
  return {
    idFromName: (name: string) => real.idFromName(name),
    get: (id: DurableObjectId) => {
      const stub = real.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return new Proxy(stub, {
        get: (target, name) => {
          if (typeof name !== 'string' || name === 'then') return undefined;
          if (method.test(name)) {
            return answer ?? (async () => {
              throw new Error(`the run stopped at ${name}`);
            });
          }
          return (...args: unknown[]) => target[name]!(...args);
        },
      });
    },
  } as unknown as DurableObjectNamespace;
}

/** A rollback the platform called that stopped before its first record, its copy kept for a next run. */
async function keptRollbackCopy() {
  const { t, s } = await movedScope();
  await expect(hostOver(failing(ns, /^noteFacetRollback$/)).rollbackScopeFromFacetLocal(s, { tenantId: t })).rejects.toThrow('noteFacetRollback');
  return { t, s };
}

/**
 * A move that stopped after staging its copy in the facet, whose failure wipe never reached this object: the copy is
 * marked, with no timer, and the object form serves.
 */
async function movedCopyNoTimer() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  const host = hostOver(
    failing(ns, /^wipeFacetCopy$/, async () => ({ wiped: false, reason: 'held' })),
    failing(e.SCOPE, /^(loadStagedStep|commitStagedDump)/),
  );
  await expect(host.moveScopeIntoFacetLocal(s)).rejects.toThrow();
  expect(await kvOf(s, FACET_COPY_KEY)).toBe(s);
  expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
  expect(await objectForm(s).scopeClassHere()).toBe('object');
  return { t, s };
}

/** Writes (each named by its key) and alarm arms this object makes from here on, until `stop`. */
async function watchWrites(s: ScopeId) {
  const seen = { writes: [] as string[], alarms: 0 };
  const undo: Array<() => void> = [];
  await runInDurableObject(stubOf(s), (_i, state) => {
    const kv = state.storage.kv as unknown as Record<string, (...a: unknown[]) => unknown>;
    const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const [target, label] of [[kv, 'kv'], [storage, 'storage']] as const) {
      for (const method of ['put', 'delete']) {
        const real = target[method]!;
        target[method] = (key: unknown, ...a: unknown[]) => (seen.writes.push(`${label}.${method} ${String(key)}`), real.call(target, key, ...a));
        undo.push(() => (target[method] = real));
      }
    }
    const setAlarm = storage['setAlarm']!;
    storage['setAlarm'] = (...a: unknown[]) => (seen.alarms += 1, setAlarm.call(storage, ...a));
    undo.push(() => (storage['setAlarm'] = setAlarm));
  });
  return { seen, stop: () => runInDurableObject(stubOf(s), () => undo.forEach((u) => u())) };
}

const keptCopyOnWake = (s: ScopeId, side: 'facet' | 'object') =>
  runInDurableObject(stubOf(s), (instance) => (instance as unknown as { keptCopyOnWake(side: string): Promise<void> }).keptCopyOnWake(side));

afterEach(() => vi.restoreAllMocks());

describe('a copy left unserved has a time limit', () => {
  it('the window is a host option, by default the move stall window', () => {
    expect(KEPT_COPY_MS).toBe(FACET_MOVE_STALL_MS);
    expect(KEPT_COPY_MS).toBe(15 * 60_000);
  });

  it("a rollback's copy kept after a lost answer is wiped at the window's end, the facet still serves, and a later rollback starts over and works", async () => {
    const { t, s } = await keptRollbackCopy();
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBe(s);
    expect(await stageOf(s)).toBe(true);
    const timer = (await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY))!;
    expect(timer).toMatchObject({ side: 'object', tries: 0 });
    expect(await alarmOf(s)).toBeLessThanOrEqual(timer.since + KEPT_COPY_TEST_MS);

    // A wake before the window's end leaves the copy and arms for the end.
    await runDurableObjectAlarm(stubOf(s));
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBe(s);
    expect(await alarmOf(s)).toBeLessThanOrEqual(timer.since + KEPT_COPY_TEST_MS);

    const logged = vi.spyOn(console, 'log');
    // The alarm fires by itself at the window's end; run it here in case it has not yet.
    await sleep(timer.since + KEPT_COPY_TEST_MS - Date.now() + 5);
    await runDurableObjectAlarm(stubOf(s));
    expect(await until(() => kvOf(s, OBJECT_COPY_KEY), (v) => v === null)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(await stageOf(s)).toBe(false);
    expect(logged).toHaveBeenCalledWith('substrat: kept-copy-wiped', expect.objectContaining({ scopeId: s, side: 'object' }));
    // The side that serves is untouched.
    expect(await objectForm(s).scopeClassHere()).toBe('supervised');
    expect(await count(t, s)).toBe(2);

    expect(await routed.rollbackScopeFromFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'object' });
    expect(await count(t, s)).toBe(2);
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
  });

  it('never wipes a copy the facet is sealed toward: the timer moves the route back to it instead', async () => {
    const { t, s } = await movedScope();
    // The facet seals, then the route's move back answers nothing: the object form's copy is the scope's now.
    await expect(hostOver(failing(ns, /^setScopeClassHere$/)).rollbackScopeFromFacetLocal(s, { tenantId: t })).rejects.toThrow('setScopeClassHere');
    expect(await kvOf(s, KEPT_COPY_KEY)).toMatchObject({ side: 'object', tries: 0 });
    await sleep(KEPT_COPY_TEST_MS + 5);
    // The timer's own decision, apart from the wake's route-back that runs before it.
    await runInDurableObject(stubOf(s), (instance) => (instance as unknown as { keptCopyOnWake(side: 'object'): Promise<void> }).keptCopyOnWake('object'));
    expect(await objectForm(s).scopeClassHere()).toBe('object');
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(await count(t, s)).toBe(2);
  });

  it('never wipes the side that serves, whatever mark and timer it finds: the claim decides from what serves at that moment', async () => {
    const moved = await movedScope();
    const plain = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
    await routed.provisionScopeLocal({ tenantId: plain.t, scopeId: plain.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    for (const noteId of ['a', 'b']) await (await routed.getScope(owner, plain.t, plain.s)).invoke('facets/touch', { noteId });
    // A mark naming the side that serves, with a timer long past its end: the facet's where the facet serves, this
    // object's where it serves. The timer's own wipe is run on it directly, past the wake's choice of side.
    for (const [{ t, s }, side, mark] of [
      [moved, 'facet', FACET_COPY_KEY],
      [plain, 'object', OBJECT_COPY_KEY],
    ] as const) {
      await runInDurableObject(stubOf(s), async (instance, state) => {
        state.storage.kv.put(mark, s);
        state.storage.kv.put(KEPT_COPY_KEY, { side, since: 0, tries: 0 } satisfies KeptCopyTimer);
        await (instance as unknown as { keptCopyOnWake(side: string): Promise<void> }).keptCopyOnWake(side);
      });
      expect(await objectForm(s).scopeClassHere()).toBe(side === 'facet' ? 'supervised' : 'object');
      expect(await count(t, s)).toBe(2);
      // Still marked and not a copy this object may wipe: its timer is kept, stopped, so no later wake starts it again.
      expect(await kvOf(s, KEPT_COPY_KEY)).toMatchObject({ side, stopped: true });
    }
  });

  it('never wipes a copy a forward move sealed the scope toward: the facet serves, and the wake records the move', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
    // The source is sealed toward the facet, then the route's move answers nothing.
    await expect(hostOver(failing(ns, /^setScopeClassHere$/)).moveScopeIntoFacetLocal(s)).rejects.toThrow('setScopeClassHere');
    expect(await kvOf(s, FACET_COPY_KEY)).toBe(s);
    // A timer long past its end, then the timer's own wipe.
    await runInDurableObject(stubOf(s), async (instance, state) => {
      state.storage.kv.put(KEPT_COPY_KEY, { side: 'facet', since: 0, tries: 0 } satisfies KeptCopyTimer);
      await (instance as unknown as { keptCopyOnWake(side: string): Promise<void> }).keptCopyOnWake('facet');
    });
    // Serving, still marked until the route is recorded: the timer is kept, stopped.
    expect(await kvOf(s, KEPT_COPY_KEY)).toMatchObject({ side: 'facet', stopped: true });
    expect(await objectForm(s).scopeClassHere()).toBe('supervised');
    expect(await count(t, s)).toBe(2);
    await runInDurableObject(stubOf(s), (_i, state) => state.storage.setAlarm(Date.now()));
    await runDurableObjectAlarm(stubOf(s));
    // The wake records the move: the mark and its timer go with it.
    expect(await kvOf(s, FACET_COPY_KEY)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(await count(t, s)).toBe(2);
  });

  it("a registered move that cannot run here (its switch off) leaves its paused copy to the timer, which ends the copy's capture first", async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
    const paused = await copyAndSeal({ scopeId: s, tenantId: t, from: side(ns, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, keepCopying: () => false }).catch(
      (err: unknown) => err,
    );
    expect(paused).toBeInstanceOf(FacetMovePaused);
    const copy = (paused as FacetMovePaused).progress;
    expect(await captures(s)).toBeGreaterThan(0);
    const switches = globalThis as Record<symbol, unknown>;
    switches[KEPT_COPY_SWITCH_OFF] = true;
    try {
      await runInDurableObject(stubOf(s), (_i, state) => {
        state.storage.kv.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, copy } satisfies FacetMoveRegistration);
        return state.storage.setAlarm(Date.now());
      });
      expect(await kvOf(s, FACET_COPY_KEY)).toBe(s);
      await runDurableObjectAlarm(stubOf(s));
      const timer = (await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY))!;
      expect(timer).toMatchObject({ side: 'facet', tries: 0 });
      await sleep(timer.since + KEPT_COPY_TEST_MS - Date.now() + 5);
      await runDurableObjectAlarm(stubOf(s));
      expect(await until(() => kvOf(s, FACET_COPY_KEY), (v) => v === null)).toBeNull();
      // The capture is ended with the copy: the registration stands, to copy from the start once it can run.
      const left = (await kvOf<FacetMoveRegistration>(s, FACET_MOVE_KEY))!;
      expect(left.copy).toBeUndefined();
      expect(await captures(s)).toBe(0);
      expect(await objectForm(s).scopeClassHere()).toBe('object');
      expect(await count(t, s)).toBe(2);
    } finally {
      delete switches[KEPT_COPY_SWITCH_OFF];
    }
  });

  it("says once in the log when a rollback copy's mark is found while this object serves, and wipes nothing", async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
    await runInDurableObject(stubOf(s), (_i, state) => {
      state.storage.kv.put(OBJECT_COPY_KEY, s);
      state.storage.kv.put(KEPT_COPY_KEY, { side: 'object', since: 0, tries: 0 } satisfies KeptCopyTimer);
    });
    const failed = vi.spyOn(console, 'error');
    for (let wake = 0; wake < 2; wake += 1) {
      await runInDurableObject(stubOf(s), (_i, state) => state.storage.setAlarm(Date.now()));
      await runDurableObjectAlarm(stubOf(s));
    }
    expect(failed.mock.calls.filter(([line]) => line === 'substrat: kept-copy-mark-on-serving-side')).toEqual([
      ['substrat: kept-copy-mark-on-serving-side', { scopeId: s, side: 'object' }],
    ]);
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(await count(t, s)).toBe(2);
  });

  it('keeps a timer stopped on a mark it may not wipe, so later wakes neither write nor arm anything for it', async () => {
    const { t, s } = await movedScope();
    const warned = vi.spyOn(console, 'warn');
    // A rollback copy's mark whose wipe answers that it serves (a facet sealed toward a load here that is not whole),
    // with a timer past its end.
    await runInDurableObject(stubOf(s), async (instance, state) => {
      (instance as unknown as { wipeObjectCopy(): Promise<unknown> }).wipeObjectCopy = async () => ({ wiped: false, reason: 'serving' });
      state.storage.kv.put(OBJECT_COPY_KEY, s);
      state.storage.kv.put(KEPT_COPY_KEY, { side: 'object', since: 0, tries: 0 } satisfies KeptCopyTimer);
      await state.storage.setAlarm(Date.now());
    });
    await runDurableObjectAlarm(stubOf(s));
    const timer = await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY);
    expect(timer).toMatchObject({ side: 'object', stopped: true });
    expect(warned.mock.calls.filter(([line]) => line === 'substrat: kept-copy-not-wiped')).toEqual([
      ['substrat: kept-copy-not-wiped', { scopeId: s, side: 'object', why: 'serving' }],
    ]);
    // Two later wakes for anything else: nothing written for the copy, nothing armed.
    const seen = { writes: [] as string[], alarms: 0 };
    await runInDurableObject(stubOf(s), (_i, state) => {
      const kv = state.storage.kv as unknown as Record<string, (...a: unknown[]) => unknown>;
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const [target, label] of [[kv, 'kv'], [storage, 'storage']] as const) {
        for (const method of ['put', 'delete']) {
          const real = target[method]!.bind(target);
          target[method] = (key: unknown, ...a: unknown[]) => (seen.writes.push(`${label}.${method} ${String(key)}`), real(key, ...a));
        }
      }
      const setAlarm = storage['setAlarm']!.bind(storage);
      storage['setAlarm'] = (...a: unknown[]) => (seen.alarms += 1, setAlarm(...a));
    });
    for (let wake = 0; wake < 2; wake += 1) {
      await runInDurableObject(stubOf(s), (instance) => (instance as unknown as { facetMoveOnWake(): Promise<boolean> }).facetMoveOnWake());
    }
    expect(seen.writes).toEqual([]);
    expect(seen.alarms).toBe(0);
    expect(await kvOf(s, KEPT_COPY_KEY)).toEqual(timer);
    expect(warned.mock.calls.filter(([line]) => line === 'substrat: kept-copy-not-wiped')).toHaveLength(1);
    expect(await count(t, s)).toBe(2);
  });

  it('asks again at each wake while no facet class is bound, arming nothing and counting no try, and wipes once it is', async () => {
    const { t, s } = await movedCopyNoTimer();
    await runInDurableObject(stubOf(s), (_i, state) => state.storage.kv.put(KEPT_COPY_KEY, { side: 'facet', since: 0, tries: 0 } satisfies KeptCopyTimer));
    const warned = vi.spyOn(console, 'warn');
    const binding = (on: boolean) =>
      runInDurableObject(stubOf(s), (instance) => {
        const env = (instance as unknown as { env: Record<string, unknown> }).env;
        if (on) env['SCOPE_SUPERVISED'] = e.SCOPE;
        else delete env['SCOPE_SUPERVISED'];
      });
    await binding(false);
    await keptCopyOnWake(s, 'facet');
    expect(await kvOf(s, KEPT_COPY_KEY)).toEqual({ side: 'facet', since: 0, tries: 0, unbound: true });
    // Asked again: nothing written, nothing armed, said once.
    const watch = await watchWrites(s);
    await keptCopyOnWake(s, 'facet');
    await watch.stop();
    expect(watch.seen).toEqual({ writes: [], alarms: 0 });
    expect(warned.mock.calls.filter(([line]) => line === 'substrat: kept-copy-not-wiped')).toEqual([
      ['substrat: kept-copy-not-wiped', { scopeId: s, side: 'facet', why: 'none' }],
    ]);
    // Bound again: the copy's limit holds at the next ask.
    await binding(true);
    await keptCopyOnWake(s, 'facet');
    expect(await kvOf(s, FACET_COPY_KEY)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(await count(t, s)).toBe(2);
  });

  it('starts a stopped timer over when a run leaves the copy again, and never when a wake only finds it', async () => {
    const { s } = await keptRollbackCopy();
    const stopped = { side: 'object', since: 1, tries: KEPT_COPY_MAX_TRIES, triedAt: 2, stopped: true } satisfies KeptCopyTimer;
    await runInDurableObject(stubOf(s), (_i, state) => state.storage.kv.put(KEPT_COPY_KEY, stopped));
    // A wake that finds the mark leaves the stopped timer as it is.
    await keptCopyOnWake(s, 'object');
    expect(await kvOf(s, KEPT_COPY_KEY)).toEqual(stopped);
    // The run that kept its copy again (a rollback continued after its load does not mark it anew): a new timer.
    const before = Date.now();
    await (stubOf(s) as unknown as { noteKeptCopy(): Promise<void> }).noteKeptCopy();
    const timer = (await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY))!;
    expect(timer).toEqual({ side: 'object', since: expect.any(Number), tries: 0 });
    expect(timer.since).toBeGreaterThanOrEqual(before);
    expect(await alarmOf(s)).toBeLessThanOrEqual(timer.since + KEPT_COPY_TEST_MS);
  });

  it('waits for a run holding the claim, a rollback by wakes included, with a growing wait and a bound, and a rollback after it works', async () => {
    const { t, s } = await keptRollbackCopy();
    // A rollback by wakes holds the claim: a failing rollback's own wipe takes such a claim over, the timer never does.
    const claim = ulid();
    expect(await objectForm(s).claimScopeTransition(claim, 'object', 3_600_000, { wake: true })).toMatchObject({ claimed: true });
    const warned = vi.spyOn(console, 'warn');
    const failed = vi.spyOn(console, 'error');
    // The window's end: the alarm fires by itself, or here. Run again before the wait has passed, it only re-arms.
    await sleep(KEPT_COPY_TEST_MS + 5);
    await runDurableObjectAlarm(stubOf(s));
    await until(() => kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY), (v) => v?.tries === 1);
    let lastDue = 0;
    for (let tries = 1; tries <= KEPT_COPY_MAX_TRIES; tries += 1) {
      const timer = (await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY))!;
      expect(timer.tries).toBe(tries);
      // Nothing wiped while the claim is held.
      expect(await kvOf(s, OBJECT_COPY_KEY)).toBe(s);
      expect(await stageOf(s)).toBe(true);
      if (tries < KEPT_COPY_MAX_TRIES) {
        const due = timer.triedAt! + facetMoveBackoffMs(tries);
        expect(await alarmOf(s)).toBe(due);
        expect(due - timer.triedAt!).toBeGreaterThanOrEqual(lastDue);
        lastDue = due - timer.triedAt!;
        expect(warned).toHaveBeenLastCalledWith('substrat: kept-copy-wipe-later', expect.objectContaining({ scopeId: s, tries, why: 'held' }));
        // The wait has passed (written back rather than waited for).
        await runInDurableObject(stubOf(s), (_i, state) => {
          state.storage.kv.put(KEPT_COPY_KEY, { ...timer, triedAt: Date.now() - facetMoveBackoffMs(tries) });
        });
        expect(await runDurableObjectAlarm(stubOf(s))).toBe(true);
      } else {
        expect(timer.stopped).toBe(true);
        expect(failed).toHaveBeenCalledWith('substrat: kept-copy-wipe-stopped', expect.objectContaining({ scopeId: s, tries, why: 'held' }));
        // Stopped: nothing armed for it, so it costs no more wakes.
        expect(await alarmOf(s)).toBeNull();
      }
    }
    expect(lastDue).toBe(FACET_MOVE_BACKOFF_MS[FACET_MOVE_BACKOFF_MS.length - 1]);
    await objectForm(s).releaseScopeTransition(claim);
    expect(await routed.rollbackScopeFromFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'object' });
    expect(await count(t, s)).toBe(2);
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
  });

  it("a move's copy marked with no timer gets one at the scope's next own wake, and is wiped at its end", async () => {
    const { t, s } = await movedCopyNoTimer();

    // The scope's own next wake: a sleeping scope waits for it.
    await runInDurableObject(stubOf(s), (_i, state) => state.storage.setAlarm(Date.now()));
    await runDurableObjectAlarm(stubOf(s));
    const timer = (await kvOf<KeptCopyTimer>(s, KEPT_COPY_KEY))!;
    expect(timer).toMatchObject({ side: 'facet', tries: 0 });
    expect(await alarmOf(s)).toBeLessThanOrEqual(timer.since + KEPT_COPY_TEST_MS);

    const logged = vi.spyOn(console, 'log');
    await sleep(timer.since + KEPT_COPY_TEST_MS - Date.now() + 5);
    await runDurableObjectAlarm(stubOf(s));
    expect(await until(() => kvOf(s, FACET_COPY_KEY), (v) => v === null)).toBeNull();
    expect(await kvOf(s, KEPT_COPY_KEY)).toBeNull();
    expect(logged).toHaveBeenCalledWith('substrat: kept-copy-wiped', expect.objectContaining({ scopeId: s, side: 'facet' }));
    // The object form serves, whole.
    expect(await objectForm(s).scopeClassHere()).toBe('object');
    expect(await count(t, s)).toBe(2);
  });

  it('costs a scope with no copy no alarm, no write and no storage call beyond those its wake made before', async () => {
    const plain = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
    await routed.provisionScopeLocal({ tenantId: plain.t, scopeId: plain.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const moved = await movedScope();
    for (const s of [plain.s, moved.s]) {
      const seen = await runInDurableObject(stubOf(s), async (instance, state) => {
        const tally = { kvKeys: [] as string[], getKeys: [] as string[][], writes: [] as string[], alarms: 0 };
        const kv = state.storage.kv;
        const watched = new Proxy(kv, {
          get: (target, name) => {
            const real = Reflect.get(target, name) as unknown;
            if (typeof real !== 'function') return real;
            if (name === 'get') return (key: string, ...a: unknown[]) => (tally.kvKeys.push(key), (real as (...x: unknown[]) => unknown).call(target, key, ...a));
            if (name === 'put' || name === 'delete') return (key: string, ...a: unknown[]) => (tally.writes.push(`kv.${name} ${key}`), (real as (...x: unknown[]) => unknown).call(target, key, ...a));
            return (real as (...x: unknown[]) => unknown).bind(target);
          },
        });
        const storage = state.storage as unknown as Record<string, unknown>;
        const original = {
          get: state.storage.get.bind(state.storage),
          setAlarm: state.storage.setAlarm.bind(state.storage),
          put: state.storage.put.bind(state.storage),
          delete: state.storage.delete.bind(state.storage),
        };
        Object.defineProperty(storage, 'kv', { value: watched, configurable: true });
        storage['get'] = (keys: string | string[], ...a: unknown[]) => (tally.getKeys.push([keys].flat()), (original.get as (...x: unknown[]) => unknown)(keys, ...a));
        storage['setAlarm'] = (...a: unknown[]) => (tally.alarms += 1, (original.setAlarm as (...x: unknown[]) => unknown)(...a));
        for (const method of ['put', 'delete'] as const) {
          storage[method] = (key: unknown, ...a: unknown[]) => {
            const keys = typeof key === 'string' ? [key] : Array.isArray(key) ? key : Object.keys(key as object);
            tally.writes.push(...keys.map((k) => `storage.${method} ${k}`));
            return (original[method] as (...x: unknown[]) => unknown)(key, ...a);
          };
        }
        try {
          await (instance as unknown as { facetMoveOnWake(): Promise<boolean> }).facetMoveOnWake();
        } finally {
          delete storage['kv'];
          delete storage['get'];
          delete storage['setAlarm'];
          delete storage['put'];
          delete storage['delete'];
        }
        return tally;
      });
      // An idle wake writes nothing at all (each write named by its key), reads no timer, and arms nothing.
      expect(seen.writes).toEqual([]);
      expect(seen.kvKeys).not.toContain(KEPT_COPY_KEY);
      expect(seen.alarms).toBe(0);
      if (s === moved.s) {
        // The rollback copy's mark, read once, in the read the sealed rollback's route makes, which the timer shares.
        expect(seen.kvKeys.filter((k) => k === OBJECT_COPY_KEY)).toHaveLength(1);
        expect(seen.getKeys.flat()).not.toContain(FACET_COPY_KEY);
      } else {
        // The move's registration, both copy marks and a rollback request, in the one read the wake makes for the registration.
        const ours = [FACET_MOVE_KEY, FACET_COPY_KEY, OBJECT_COPY_KEY, FACET_ROLLBACK_REQUEST_KEY];
        expect(seen.getKeys.filter((keys) => keys.some((k) => ours.includes(k)))).toEqual([ours]);
        expect(seen.kvKeys).not.toContain(FACET_COPY_KEY);
        expect(seen.kvKeys).not.toContain(OBJECT_COPY_KEY);
      }
    }
  });
});
