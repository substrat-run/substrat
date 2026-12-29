/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a move registered on a scope does not try for
 * ever. One whose target would not fit the object limit is refused before anything is copied, and one
 * that failed `FACET_MOVE_MAX_COPIED_TRIES` tries that copied stops by itself: the scope stays whole and
 * served by its own object, no copy is left in the facet, and the registration says why and what a person
 * can do, until a person asks again (which starts the count afresh) or withdraws it. A try that copied
 * nothing (the facet refused its first page) costs almost nothing, and is not counted.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { replyOf, unwrapReply } from '../src/do-reply.js';
import {
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_COPIED_TRIES,
  FACET_MOVE_OBJECT_LIMIT_BYTES,
  FACET_MOVE_TARGET_SIZE_FACTOR,
  facetMoveSizeRefusal,
  type FacetMoveRegistration,
  type FacetMoveSide,
  FACET_COPY_KEY,
  KEPT_COPY_KEY,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { ScopeDO, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const hostOn = (scope: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
// 512-byte pages, so a scope of some hundred notes is copied over several pages.
const paged = hostOn(e.OBJECT_SCOPE_SHORT_LEASE);
const limited = hostOn(e.OBJECT_SCOPE_SMALL_LIMIT);

/** The facet refuses a stage page from `fromSeq` on, as a full disk would: a try that copied up to there fails. */
type Stage = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const supervisor = (ScopeDO as unknown as { prototype: { stageDumpPage: Stage } }).prototype;
const stageDumpPage = supervisor.stageDumpPage;
function refuseStagesFrom(fromSeq: number) {
  supervisor.stageDumpPage = async function (this: unknown, ...args: unknown[]) {
    // Answered as the facet answers a refused write: a failed reply, not a throw across the call.
    if (Number(args[1]) >= fromSeq) return replyOf(() => Promise.reject(new Error('SQLITE_FULL: database or disk is full')));
    return stageDumpPage.apply(this, args);
  };
}
afterEach(() => {
  supervisor.stageDumpPage = stageDumpPage;
});

async function scopeWithNotes(host: CloudflareScopeHost, ns: DurableObjectNamespace, rows: number) {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  await runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${rows})
       INSERT INTO fixture_notes (id, n) SELECT printf('n%05d', x), 1 FROM c`,
    ),
  );
  return { t, s };
}

/** Waits for the failed try `n` to be recorded. */
async function failedTry(host: CloudflareScopeHost, s: ScopeId, n: number) {
  await vi.waitFor(async () => expect((await host.facetMoveStateLocal(s)).registration?.attempts).toBe(n), { timeout: 10_000, interval: 10 });
}
/** Makes the registration due and runs one wake, as its backoff would later. Returns once that wake has. */
async function wakeNow(ns: DurableObjectNamespace, s: ScopeId) {
  const stub = ns.get(ns.idFromName(s));
  await runInDurableObject(stub, async (_i, state) => {
    const reg = await state.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY);
    if (reg) await state.storage.put(FACET_MOVE_KEY, { ...reg, lastTriedAt: new Date(0).toISOString() });
    // Armed ahead, so only `runDurableObjectAlarm` runs it: one armed for now fires by itself, and the test's
    // reads would race it.
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}
const facetRows = async (s: ScopeId) =>
  unwrapReply(await (e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as FacetMoveSide).moveCheck())
    .tables.filter((t) => t.name === 'fixture_notes')
    .reduce((n, t) => n + t.rows, 0);
const notes = async (host: CloudflareScopeHost, t: TenantId, s: ScopeId) => (await host.getScope(owner, t, s)).invoke('facets/count', {});

it('judges the target against the object limit at 1.8 times the source', () => {
  expect(FACET_MOVE_TARGET_SIZE_FACTOR).toBe(1.8);
  expect(FACET_MOVE_OBJECT_LIMIT_BYTES).toBe(10_000_000_000);
  expect(facetMoveSizeRefusal(5_000_000_000, FACET_MOVE_OBJECT_LIMIT_BYTES)).toBeNull();
  expect(facetMoveSizeRefusal(6_000_000_000, FACET_MOVE_OBJECT_LIMIT_BYTES)).toMatch(/6\.0 GB.*10\.0 GB/);
});

it(`stops a move after ${FACET_MOVE_MAX_COPIED_TRIES} tries that copied, whole and served, until a person asks again`, { timeout: 30_000 }, async () => {
  const { t, s } = await scopeWithNotes(paged, e.OBJECT_SCOPE_SHORT_LEASE, 200);
  refuseStagesFrom(1);
  expect(await paged.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  for (let n = 1; n < FACET_MOVE_MAX_COPIED_TRIES; n++) {
    await failedTry(paged, s, n);
    expect((await paged.facetMoveStateLocal(s)).registration).toMatchObject({ copiedTries: n });
    await wakeNow(e.OBJECT_SCOPE_SHORT_LEASE, s);
  }
  await failedTry(paged, s, FACET_MOVE_MAX_COPIED_TRIES);
  const stopped = await paged.facetMoveStateLocal(s);
  expect(stopped).toMatchObject({
    class: 'object',
    registration: {
      copiedTries: FACET_MOVE_MAX_COPIED_TRIES,
      stopped: { reason: 'tries', rows: expect.any(Number), bytes: expect.any(Number), detail: expect.stringMatching(/quiet hour.*withdraw/) },
    },
  });
  expect(stopped.registration?.stopped?.rows).toBeGreaterThanOrEqual(201);

  // The stop arms nothing: no wake is left to try it again.
  const stub = e.OBJECT_SCOPE_SHORT_LEASE.get(e.OBJECT_SCOPE_SHORT_LEASE.idFromName(s));
  expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBeNull();
  // A stopped move is never tried again by a wake, the facet holds no copy, and the scope serves.
  await wakeNow(e.OBJECT_SCOPE_SHORT_LEASE, s);
  expect((await paged.facetMoveStateLocal(s)).registration).toMatchObject({ attempts: FACET_MOVE_MAX_COPIED_TRIES, stopped: { reason: 'tries' } });
  expect(await facetRows(s)).toBe(0);
  expect(await notes(paged, t, s)).toBe(201);

  // A person asks again: the count starts afresh, and the move runs.
  supervisor.stageDumpPage = stageDumpPage;
  expect(await paged.requestFacetMoveLocal(s)).toEqual({ registered: { scopeId: s, requestedAt: expect.any(String), attempts: 0 } });
  await vi.waitFor(async () => expect(await paged.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }), {
    timeout: 10_000,
    interval: 20,
  });
});

it('does not count a try that copied nothing', { timeout: 30_000 }, async () => {
  const { s } = await scopeWithNotes(paged, e.OBJECT_SCOPE_SHORT_LEASE, 200);
  refuseStagesFrom(0);
  expect(await paged.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  for (let n = 1; n <= FACET_MOVE_MAX_COPIED_TRIES; n++) {
    await failedTry(paged, s, n);
    if (n < FACET_MOVE_MAX_COPIED_TRIES) await wakeNow(e.OBJECT_SCOPE_SHORT_LEASE, s);
  }
  const reg = (await paged.facetMoveStateLocal(s)).registration;
  expect(reg?.stopped).toBeUndefined();
  expect(reg?.copiedTries ?? 0).toBe(0);
});

it('refuses a move over the object limit when asked, and stops one a wake finds over it, copying nothing', { timeout: 30_000 }, async () => {
  const { t, s } = await scopeWithNotes(limited, e.OBJECT_SCOPE_SMALL_LIMIT, 50);
  const asked = await limited.requestFacetMoveLocal(s);
  expect(asked).toEqual({ refused: 'too-large', detail: expect.stringMatching(/over the .* object limit/) });
  expect((await limited.facetMoveStateLocal(s)).registration).toBeNull();

  // Registered before the check, or grown past the limit since: its wake stops it before the first page.
  await runInDurableObject(e.OBJECT_SCOPE_SMALL_LIMIT.get(e.OBJECT_SCOPE_SMALL_LIMIT.idFromName(s)), (_i, state) =>
    state.storage.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0 } satisfies FacetMoveRegistration),
  );
  await wakeNow(e.OBJECT_SCOPE_SMALL_LIMIT, s);
  expect(await limited.facetMoveStateLocal(s)).toMatchObject({
    class: 'object',
    registration: { attempts: 0, stopped: { reason: 'too-large', rows: expect.any(Number), detail: expect.stringMatching(/object limit/) } },
  });
  expect(await facetRows(s)).toBe(0);
  expect(await notes(limited, t, s)).toBe(51);
});

it('stops a move at once, in its first try, when its last steps outlast the 50 ms hold twice', { timeout: 10_000 }, async () => {
  const held = hostOn(e.OBJECT_SCOPE_SHORT_HOLD);
  const { t, s } = await scopeWithNotes(held, e.OBJECT_SCOPE_SHORT_HOLD, 20);
  // Inside every attempt's hold, the facet's take of the work state sends a write (held at the door) and then takes
  // three times the bound: the hold runs out by itself, the write goes in, and it lands before the seal.
  const proto = ScopeDO as unknown as { prototype: { takeScopeWorkState: Stage } };
  const take = proto.prototype.takeScopeWorkState;
  const writes: Promise<unknown>[] = [];
  proto.prototype.takeScopeWorkState = async function (this: unknown, ...args: unknown[]) {
    writes.push((async () => (await held.getScope(owner, t, s)).invoke('facets/touch', { noteId: `held-${writes.length}` }))());
    await new Promise((r) => setTimeout(r, 150));
    return take.apply(this, args);
  };
  try {
    expect(await held.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
    await failedTry(held, s, 1);
  } finally {
    proto.prototype.takeScopeWorkState = take;
  }
  await Promise.all(writes);
  const state = await held.facetMoveStateLocal(s);
  // One try, two copies, and the move stopped: no backoff, no third copy, no later try.
  expect(state).toMatchObject({
    class: 'object',
    registration: {
      attempts: 1,
      stopped: { reason: 'tries', detail: expect.stringMatching(/the last step took \d+ ms, longer than the 50 ms the app's calls may be held.*quiet hour.*withdraw/) },
    },
  });
  expect(writes).toHaveLength(2);
  // The hold may leave the scope's alarm armed for its end, not yet run when the stop is recorded: run it, and the
  // stopped move copies nothing and arms nothing after it.
  const stub = e.OBJECT_SCOPE_SHORT_HOLD.get(e.OBJECT_SCOPE_SHORT_HOLD.idFromName(s));
  await runDurableObjectAlarm(stub);
  expect(await held.facetMoveStateLocal(s)).toEqual(state);
  // Whether the try's own wipe after the stop got through depends on timing: it runs once the try's claim is released,
  // beside the hold's end, and was seen to come out either way. When it does not, the copy stays marked and its timer is
  // armed (kept-copy.test.ts holds that case). Settled here by a wipe of the test's own, so the run is the same either way:
  // no copy is left, then the stopped move's wake arms nothing.
  expect((await (stub as unknown as { wipeFacetCopy(): Promise<{ wiped: boolean; reason?: string }> }).wipeFacetCopy()).reason ?? 'wiped').toMatch(/^(wiped|none)$/);
  // Armed ahead: the read below follows the run, not one the runtime started by itself.
  await runInDurableObject(stub, (_i, st) => st.storage.setAlarm(Date.now() + 3_600_000));
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  const after = await runInDurableObject(stub, async (_i, st) => ({
    alarm: await st.storage.getAlarm(),
    marked: st.storage.kv.get(FACET_COPY_KEY) !== undefined,
    timer: st.storage.kv.get(KEPT_COPY_KEY) ?? null,
  }));
  expect(after).toEqual({ alarm: null, marked: false, timer: null });
  expect(await facetRows(s)).toBe(0);
  expect(await notes(held, t, s)).toBe(21 + writes.length);
});
