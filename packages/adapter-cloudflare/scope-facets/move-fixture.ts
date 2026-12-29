/**
 * The shared setup of `move.test.ts` and `move-load-rollback.test.ts` (Track B, scope-facets.md §6): the hosts,
 * the sides and the scopes the two files build their cases on. Split so neither file holds every case's
 * objects in one isolate.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply } from '../src/do-reply.js';
import {
  copyAndSeal,
  FACET_MOVE_KEY,
  FacetMovePaused,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { roundApplied, bound, lastPageStaged, loadStep, type MoveCall } from './move-sides.js';
import { type FixtureEnv } from './fixture/worker.js';

export const e = env as unknown as FixtureEnv;
export const owner = principalId.parse(ulid());

export const hostOver = (scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace, perms: typeof permissions = permissions) => {
  const h = new CloudflareScopeHost({ scope, permissions: perms, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The app that runs both classes: every call goes where the record says. */
export const routed = hostOver(e.OBJECT_SCOPE, e.SCOPE);
/** A caller still addressing the object form, as a route read before the move would. */
export const objectOnly = hostOver(e.OBJECT_SCOPE);
/** A caller addressing the supervisor class directly. */
export const facetOnly = hostOver(e.SCOPE);

/** What an alarm or a close does shortly: on a busy machine, later than `waitFor`'s own second. */
export const eventually = (seen: () => unknown) => vi.waitFor(seen, { timeout: 10_000 });

export const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
export const count = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => invoke(h, t, s, 'facets/count', {});
export const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
export const objectStub = (s: ScopeId) =>
  e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
    setScopeClassHere(to: 'object' | 'supervised', fence?: number): Promise<unknown>;
    requestFacetMove(scopeId: string): Promise<unknown>;
    claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    releaseScopeTransition(id: string): Promise<{ released: boolean }>;
    wipeFacetCopy(): Promise<{ wiped: true } | { wiped: false; reason: string }>;
    wipeObjectCopy(): Promise<{ wiped: true } | { wiped: false; reason: string }>;
    noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<{ noted: true } | { refused: 'superseded' }>;
    facetRollbackCopy(fence?: number): Promise<FacetMoveCopyProgress | null>;
    markCopy(): Promise<boolean>;
  };

/** An object-form scope with two notes and one pending platform intent: a scope as it runs today. */
export async function existingScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(routed, t, s, 'facets/touch', { noteId });
  await invoke(routed, t, s, 'facets/request', { slug: 'sibling' });
  return { t, s };
}

/** The tables in the supervisor's own storage, which must be its marker alone. */
export const supervisorTables = (s: ScopeId) =>
  runInDurableObject(e.SCOPE.get(e.SCOPE.idFromName(s)), async (_i, state) =>
    (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !n.startsWith('_cf_')),
  );

// As after the app is taken out of the selection and served again: the supervisor class stays bound,
// `SUBSTRAT_SCOPE_FACET_MOVE` is gone. The way back must not need it (scope-facets.md §6).
export const offHost = hostOver(e.OBJECT_SCOPE_OFF, e.SCOPE);
export const offStub = (s: ScopeId) => e.OBJECT_SCOPE_OFF.get(e.OBJECT_SCOPE_OFF.idFromName(s));
export const offNotes = (s: ScopeId) =>
  runInDurableObject(offStub(s), (_i, state) => state.storage.sql.exec('SELECT id, n FROM fixture_notes ORDER BY id').toArray());
/** A scope moved on the switch-off class, `a` written before the move and again in the facet, `c` in the facet. */
export const movedWithoutSwitch = async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await offHost.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(offHost, t, s, 'facets/touch', { noteId });
  expect(await offHost.requestFacetMoveLocal(s)).toEqual({ refused: 'switched-off' });
  await offHost.moveScopeIntoFacetLocal(s);
  for (const noteId of ['a', 'c']) await invoke(offHost, t, s, 'facets/touch', { noteId });
  expect(await offHost.scopeClassLocal(s)).toBe('supervised');
  return { t, s };
};
export const notesWhole = [{ id: 'a', n: 2 }, { id: 'b', n: 1 }, { id: 'c', n: 1 }];

/** The rows of the fixture's notes the facet holds, served or not: what a load left there. */
export const facetNotes = async (s: ScopeId) =>
  unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;
/** A copy paused once its load committed: the facet holds the scope's rows and serves nothing. */
export async function pausedAtLoad(t: TenantId, s: ScopeId): Promise<FacetMoveCopyProgress> {
  let progress: FacetMoveCopyProgress | undefined;
  for (let run = 0; run < 10 && !progress?.loaded; run++) {
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
      keepCopying: () => false, ...(progress ? { resume: progress } : {}),
    }).then(
      () => expect.unreachable('sealed before the load paused'),
      (err: unknown) => {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
      },
    );
  }
  expect(progress?.loaded).toBeDefined();
  return progress!;
}
export const register = (s: ScopeId, extra: Partial<FacetMoveRegistration> = {}) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
    state.storage.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, ...extra } satisfies FacetMoveRegistration),
  );

/** A copy paused in the middle of its load in pieces, once the facet holds the scope's notes. */
export async function pausedMidLoad(t: TenantId, s: ScopeId): Promise<FacetMoveCopyProgress> {
  let progress: FacetMoveCopyProgress | undefined;
  for (let run = 0; run < 200 && !(progress?.loading && (await facetNotes(s)) === 2); run++) {
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
      keepCopying: () => false, loadPieceRows: 3, ...(progress ? { resume: progress } : {}),
    }).then(
      () => expect.unreachable('sealed before the load paused'),
      (err: unknown) => {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
      },
    );
  }
  expect(progress?.loading).toBeGreaterThan(0);
  expect(progress?.loaded).toBeUndefined();
  return progress!;
}

/** A parent and a child table in the source store, the child sorted (and so loaded) first. */
export async function withParentAndChild(s: ScopeId, orphan: boolean) {
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(`CREATE TABLE fixture_parent (id TEXT PRIMARY KEY)`);
    sql.exec(`CREATE TABLE fixture_child (id INTEGER PRIMARY KEY, parent TEXT NOT NULL REFERENCES fixture_parent(id))`);
    sql.exec(`INSERT INTO fixture_parent (id) VALUES ('p')`);
    for (let i = 1; i <= 5; i++) sql.exec(`INSERT INTO fixture_child (id, parent) VALUES (?, 'p')`, i);
  });
  // In a call of its own: the pragma does nothing once the call has written.
  if (orphan) {
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec('PRAGMA foreign_keys = OFF');
      state.storage.sql.exec(`INSERT INTO fixture_child (id, parent) VALUES (6, 'gone')`);
      state.storage.sql.exec('PRAGMA foreign_keys = ON');
    });
  }
}
export const facetRows = async (s: ScopeId, table: string) =>
  unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === table)?.rows ?? 0;

// A rollback's load into the object form, in bounded steps as a move's into the facet (#3466).
export const objectNotes = async (s: ScopeId) =>
  unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;
/** A moved scope with one write in the facet, and a rollback's claim on it whose lease has already lapsed. */
export async function movedWithLapsedClaim() {
  const { t, s } = await existingScope();
  await routed.moveScopeIntoFacetLocal(s);
  await invoke(routed, t, s, 'facets/touch', { noteId: 'in-the-facet' });
  const claimed = await objectStub(s).claimScopeTransition(ulid(), 'object', 1);
  if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
  return { t, s, fence: claimed.fence };
}
/** A rollback paused in the middle of its load in pieces, once the object form holds part of it, its progress recorded there. */
export async function rollbackPausedMidLoad(t: TenantId, s: ScopeId, fence: number): Promise<FacetMoveCopyProgress> {
  let progress: FacetMoveCopyProgress | undefined;
  for (let run = 0; run < 200 && !(progress?.loading && (await objectNotes(s)) > 0); run++) {
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence,
      keepCopying: () => false, loadPieceRows: 3, onProgress: async (p) => void (await objectStub(s).noteFacetRollback(fence, p)),
      ...(progress ? { resume: progress } : {}),
    }).then(
      () => expect.unreachable('sealed before the load paused'),
      (err: unknown) => {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
      },
    );
  }
  expect(progress?.loading).toBeGreaterThan(0);
  expect(progress?.loaded).toBeUndefined();
  return progress!;
}

// The rollback's driver (the platform's door) evicted between any two steps: nothing after the step
// runs, its claim is left to lapse, and the platform's next rollback continues from what the run
// recorded in the object form. Writes land in the facet during the copy and between the two runs.
export const rollbackCrashPoints: [string, (c: MoveCall) => boolean, boolean][] = [
  ['after the last page is staged, before it is recorded', lastPageStaged, false],
  ['after the last page is staged and recorded', lastPageStaged, true],
  ['after the load begins, before it is recorded', loadStep(1), false],
  ['after the load begins, recorded', loadStep(1), true],
  ['after a piece of rows, before it is recorded', loadStep(2), false],
  ['after a piece of rows, recorded', loadStep(2), true],
  ['after a round of changes that catches up, recorded', roundApplied(true), true],
  ['after the load commits, before it is recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, false],
  ['after the load commits, recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, true],
  ["after the object form takes the scope's unfinished work", (c) => c.method === 'takeScopeWorkState', false],
  ["after the facet's seal, before the route", (c) => c.method === 'wipeCarried' && c.out === true, false],
];
/** Whether `ns`'s object for `s` holds a stage: a probe's page 0 is refused while one is held, and dropped after. */
export async function holdsStage(ns: DurableObjectNamespace, s: ScopeId): Promise<boolean> {
  const probe = ulid();
  const out = await side(ns, s).stageDumpPage(probe, 0, []);
  if (out.failure) return true;
  await side(ns, s).discardStagedDump(probe);
  return false;
}

// #3466: what finishes or ends a transition whose run stopped, other than the platform's next rollback.
export const noStage = async (ns: DurableObjectNamespace, s: ScopeId) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
    state.storage.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name GLOB '_substrat_stage*' OR name GLOB '_substrat_capture*'`).one().n,
  );

export const placing = (() => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, supervisedScope: e.SCOPE, newScopes: 'supervised', permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();
export const provision = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) =>
  h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
export const fresh = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) });

export const both = { SCOPE: e.OBJECT_SCOPE, SCOPE_SUPERVISED: e.SCOPE };
export const movedScope = async () => {
  const { t, s } = await existingScope();
  await routed.moveScopeIntoFacetLocal(s);
  return { t, s };
};
