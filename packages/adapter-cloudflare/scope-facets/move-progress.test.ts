/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): the staff state read of a move says how far one
 * under way has come, read from what the move keeps anyway. Its phase, the try and the copy within it, the
 * pages, batches and load steps this copy did, when it last read the scope and when the scope last emitted
 * an event. A move that finished, stopped or was never asked shows none.
 *
 * Each wake of a real move is played here as one paused `copyAndSeal`, its progress planted as the
 * registration a wake would keep, with no alarm armed, so nothing moves between the reads.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type FacetMoveRunProgress, type ScopeId } from '@substrat-run/contracts';
import { ulid, ulidTime } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import {
  copyAndSeal,
  FACET_MOVE_KEY,
  FacetMovePaused,
  SCOPE_TRANSITION_KEY,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
for (const m of MODULES) routed.registerModule(m);
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const stub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const iso = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);

async function scopeWithNotes() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b', 'c']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  // Enough rows for several 512-byte pages, written past the operations: no event says them.
  await runInDurableObject(stub(s), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 60) INSERT INTO fixture_notes (id, n) SELECT printf('n%03d', x), 1 FROM c`,
    ),
  );
  return { t, s };
}
/** One wake of the move: it copies to its next boundary and pauses there, or finishes. */
const wake = (t: ReturnType<typeof tenantId.parse>, s: ScopeId, resume?: FacetMoveCopyProgress) =>
  copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, keepCopying: () => false, ...(resume ? { resume } : {}) }).then(
    () => null,
    (err: unknown) => {
      if (err instanceof FacetMovePaused) return err.progress;
      throw err;
    },
  );
/** Keeps `registration` as the wake would, with no alarm armed, and reads the state as staff read it. */
async function readAs(s: ScopeId, registration: FacetMoveRegistration) {
  await runInDurableObject(stub(s), async (_i, state) => {
    await state.storage.put(FACET_MOVE_KEY, registration);
    await state.storage.deleteAlarm();
  });
  return routed.facetMoveStateLocal(s);
}

it('reads a move under way as its phase and how far it came, through to the seal, and a finished one as none', { timeout: 20_000 }, async () => {
  const { t, s } = await scopeWithNotes();
  const base: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0 };
  expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'object', registration: null });

  let copy = await wake(t, s);
  const first = await readAs(s, { ...base, copy: copy! });
  expect(first.progress).toEqual({ phase: 'copying', run: 'idle', try: 1, copy: 1, pages: 1, sourceReadAt: iso, lastEventAt: iso });

  // Every later wake, until the copy is sealed: the phases follow one another and never go back.
  const seen: FacetMoveRunProgress[] = [first.progress!];
  while ((copy = await wake(t, s, copy!))) seen.push((await readAs(s, { ...base, copy })).progress!);
  const phases = seen.map((p) => p.phase).filter((p, i, all) => all[i - 1] !== p);
  expect(phases).toEqual(['copying', 'loading', 'checking']);
  expect(seen.at(-1)).toMatchObject({ phase: 'checking', copy: 1, pages: expect.any(Number), loadSteps: expect.any(Number) });
  expect(seen.at(-1)!.pages!).toBeGreaterThan(1);

  // Sealed with the registration still kept: past the point of no return, the route next.
  expect((await readAs(s, base)).progress).toEqual({ phase: 'sealed', try: 1 });
  // The route moved: the registration goes with it, and so does the progress.
  await (stub(s) as unknown as { setScopeClassHere(to: 'supervised'): Promise<unknown> }).setScopeClassHere('supervised');
  expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
});

it('numbers the try and the copy of a move that copied again, and shows none once it stopped', async () => {
  const { t, s } = await scopeWithNotes();
  const copy = (await wake(t, s))!;
  // In its backoff (30 s), so the call below that arms a registered move (`migrate`) arms none due within the test.
  const base: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 2, copiedTries: 2, lastTriedAt: new Date().toISOString() };
  // The third try, on its second copy: a write landed after its first copy's final batch.
  expect((await readAs(s, { ...base, copy: { ...copy, restarts: 1 } })).progress).toMatchObject({ phase: 'copying', try: 3, copy: 2 });
  // Between two tries: the next one's number, and no copy yet.
  expect((await readAs(s, base)).progress).toEqual({ phase: 'waiting', run: 'idle', try: 3, lastEventAt: iso });

  // A live claim says who holds the scope: a wake copying now, or a rollback the move waits for.
  const claimed = async (to: 'object' | 'supervised') => {
    await runInDurableObject(stub(s), (_i, state) => state.storage.put(SCOPE_TRANSITION_KEY, { id: ulid(), to, until: Date.now() + 60_000, fence: 1 }));
    return (await readAs(s, { ...base, copy })).progress?.run;
  };
  expect([await claimed('supervised'), await claimed('object')]).toEqual(['running', 'held']);
  await runInDurableObject(stub(s), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));

  // The time of the scope's newest event, not of any other: a later write moves it.
  await new Promise((r) => setTimeout(r, 5));
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'late' });
  const [oldest, newest] = await runInDurableObject(stub(s), (_i, state) =>
    (state.storage.sql.exec(`SELECT MIN(id) AS a, MAX(id) AS b FROM _substrat_outbox`).one() as { a: string; b: string }),
  ).then((r) => [ulidTime(r.a), ulidTime(r.b)]);
  expect(newest).toBeGreaterThan(oldest!);
  expect((await readAs(s, base)).progress?.lastEventAt).toBe(new Date(newest!).toISOString());
  const stopped = { at: new Date().toISOString(), reason: 'tries' as const, detail: 'stopped', rows: 1, bytes: 1 };
  expect((await readAs(s, { ...base, stopped })).progress).toBeUndefined();
});
