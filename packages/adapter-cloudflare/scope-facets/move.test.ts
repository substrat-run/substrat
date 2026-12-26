/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): an existing scope moved into a facet and
 * back, in the order the `scope-facet-move` spike corrected, in local workerd.
 *
 * Two classes in one script: `OBJECT_SCOPE` is the object form (`defineScopeDO`), `SCOPE` the
 * supervisor under a class name of its own. The same scope id names one object in each. The routed
 * host reads the per-scope record of the class in the object form's object; the two direct hosts
 * stand for a caller that still addresses one class, as a stale route would.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerName, ulid, webCryptoSecretBox, type BrokerCountDay, type BrokerMessage } from '@substrat-run/kernel';
import { platformBrokerRelay } from '../src/delivery-broker-platform.js';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply } from '../src/do-reply.js';
import { shipLakeFromScript } from '../src/lake-writer.js';
import { SUPERVISOR_MARKER_TABLE } from '../src/scope-facets.js';
import {
  copyAndSeal,
  definiteMoveFailure,
  FACET_COPY_KEY,
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_RESTARTS,
  FACET_MOVE_MAX_STALLS,
  FacetMoveError,
  FacetMovePaused,
  SCOPE_CLASS_KEY,
  SCOPE_TRANSITION_ISSUED_KEY,
  SCOPE_TRANSITION_KEY,
  facetMoveBackoffMs,
  SEALED_SOURCE_CAPTURE_REFUSAL,
  SUPERSEDED_TRANSITION_REFUSAL,
  type CopyAndSealAnswer,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
  type ScopeWorkState,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions, typedPermissions } from './fixture/module.js';
import { batchStaged, bound, crashPoints, evictedAfter, lastPageStaged, loadStep, type MoveCall } from './move-sides.js';
import { PLATFORM_CONTROL_PLANE_URL, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const hostOver = (scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace, perms: typeof permissions = permissions) => {
  const h = new CloudflareScopeHost({ scope, permissions: perms, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The app that runs both classes: every call goes where the record says. */
const routed = hostOver(e.OBJECT_SCOPE, e.SCOPE);
/** A caller still addressing the object form, as a route read before the move would. */
const objectOnly = hostOver(e.OBJECT_SCOPE);
/** A caller addressing the supervisor class directly. */
const facetOnly = hostOver(e.SCOPE);

/** What an alarm or a close does shortly: on a busy machine, later than `waitFor`'s own second. */
const eventually = (seen: () => unknown) => vi.waitFor(seen, { timeout: 10_000 });

const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
const count = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => invoke(h, t, s, 'facets/count', {});
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const objectStub = (s: ScopeId) =>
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
async function existingScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(routed, t, s, 'facets/touch', { noteId });
  await invoke(routed, t, s, 'facets/request', { slug: 'sibling' });
  return { t, s };
}

/** The tables in the supervisor's own storage, which must be its marker alone. */
const supervisorTables = (s: ScopeId) =>
  runInDurableObject(e.SCOPE.get(e.SCOPE.idFromName(s)), async (_i, state) =>
    (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !n.startsWith('_cf_')),
  );

describe('an existing scope moved into a facet (Track B, scope-facets.md §6)', () => {
  it('copies, checks, seals the source fenced, then moves the route; a stale write is refused, never taken', async () => {
    const { t, s } = await existingScope();
    expect(await routed.scopeClassLocal(s)).toBe('object');

    const moved = await routed.moveScopeIntoFacetLocal(s, { maxBytes: 512 });
    expect(moved).toMatchObject({ class: 'supervised', attempt: 1 });
    expect(moved.pages).toBeGreaterThan(1);
    expect(moved.check.tables.find((x) => x.name === '_substrat_platform_requests')?.rows).toBe(1);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');

    // The route reads the facet, which takes the next write; the supervisor's storage holds its marker only.
    expect(await count(routed, t, s)).toBe(2);
    await invoke(routed, t, s, 'facets/touch', { noteId: 'after-move' });
    expect(await count(facetOnly, t, s)).toBe(3);
    expect(await supervisorTables(s)).toEqual([SUPERVISOR_MARKER_TABLE]);

    // The source is a tombstone: a write that still reaches it is refused as routed before the move.
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
    expect(await count(routed, t, s)).toBe(3);
  });

  it('copies again when a write lands after the final batch, and keeps the write a capture caught mid-copy', async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    let midCopy = 0;
    let late = 0;
    // The source as the move reads it, with a person writing through the old route at the two worst moments.
    const racing: FacetMoveSide = {
      ...bound(from),
      async exportDumpChanges(copyId, seq, opts) {
        if (seq === 0 && midCopy++ === 0) await invoke(objectOnly, t, s, 'facets/touch', { noteId: 'mid-copy' });
        return from.exportDumpChanges(copyId, seq, opts);
      },
      async wipeCarried(scope, stamp, away, opts) {
        if (late++ === 0) await invoke(objectOnly, t, s, 'facets/touch', { noteId: 'after-final-batch' });
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: racing, to: side(e.SCOPE, s), toClass: 'supervised' });
    expect(sealed.attempt).toBe(2);
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    // Both writes are in the facet: the first by the capture, the second by the second copy.
    expect(await count(routed, t, s)).toBe(4);
  });

  it("refuses a concurrent move's load over a facet sealed and written since that move began", async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    const to = side(e.SCOPE, s);
    let bStaged!: () => void;
    const staged = new Promise<void>((resolve) => (bStaged = resolve));
    let releaseB!: () => void;
    const released = new Promise<void>((resolve) => (releaseB = resolve));
    let second: Promise<CopyAndSealAnswer> | undefined;
    // Move B stages its whole copy after move A's load, then pauses before its load's first step.
    let paused = false;
    const pausedTo: FacetMoveSide = {
      ...bound(to),
      async loadStagedStep(...args) {
        if (!paused) {
          paused = true;
          bStaged();
          await released;
        }
        return to.loadStagedStep(...args);
      },
    };
    // Move A has loaded the facet; just before it seals the source, B starts and gets as far as its commit.
    const sealingA: FacetMoveSide = {
      ...bound(from),
      async wipeCarried(...args) {
        second = copyAndSeal({ scopeId: s, tenantId: t, from, to: pausedTo, toClass: 'supervised' });
        await staged;
        return from.wipeCarried(...args);
      },
    };
    await copyAndSeal({ scopeId: s, tenantId: t, from: sealingA, to, toClass: 'supervised' });
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    await invoke(routed, t, s, 'facets/touch', { noteId: 'after-the-first-move' });
    releaseB();
    // B's load is refused, its next attempt finds the source sealed, and the facet keeps the write.
    expect(await second).toMatchObject({ alreadySealed: true, attempt: 2 });
    expect(await count(routed, t, s)).toBe(3);
  });

  it('never stages a source sealed since the move read it over the live facet', async () => {
    const { t, s } = await existingScope();
    const to = side(e.SCOPE, s);
    let raced = 0;
    // Move B has read the source as serving; before it reads the target, move A finishes and the facet
    // takes a write. B's fence then reads the live facet, so only the sealed source can stop it.
    const racedTo: FacetMoveSide = {
      ...bound(to),
      async moveCheck() {
        if (raced++ === 0) {
          await routed.moveScopeIntoFacetLocal(s);
          await invoke(routed, t, s, 'facets/touch', { noteId: 'after-the-first-move' });
        }
        return to.moveCheck();
      },
    };
    const second = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: racedTo, toClass: 'supervised' });
    expect(second).toMatchObject({ alreadySealed: true, attempt: 2 });
    expect(await count(routed, t, s)).toBe(3);
  });

  it('refuses a capture from a source sealed between its pages and its change batches, and loads nothing', async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    const to = side(e.SCOPE, s);
    let raced = 0;
    let batch: Awaited<ReturnType<FacetMoveSide['exportDumpChanges']>> | undefined;
    // The move has read its first page under a capture; before its change batches, a carry seals the
    // source on the stamp that page minted. The source refuses the capture rather than serve a tombstone.
    const racedFrom: FacetMoveSide = {
      ...bound(from),
      async exportDumpChanges(copyId, seq, opts) {
        if (raced++ === 0) {
          const marker = await from.loadMarker();
          const sealed = await from.wipeCarried(s, marker.loadStamp, { to: 'another-version', at: new Date().toISOString() }, {
            expectRevision: marker.revision,
          });
          expect(sealed).toBe(true);
        }
        batch = await from.exportDumpChanges(copyId, seq, opts);
        return batch;
      },
    };
    await expect(copyAndSeal({ scopeId: s, tenantId: t, from: racedFrom, to, toClass: 'supervised' })).rejects.toThrow(
      'the source is a tombstone of another move (to another-version)',
    );
    expect(raced).toBe(1);
    // The batch itself was refused: the tombstone was never served to be staged.
    expect(batch?.failure).toMatchObject({ code: 'precondition_failed', message: expect.stringContaining(SEALED_SOURCE_CAPTURE_REFUSAL) });
    // Nothing reached the target. A move's capture asked of the sealed source afresh is refused before
    // anything is read; a carry's (no `refuseSealed`) still reads the tombstone, which it answers by (#1722).
    const target = await to.moveCheck();
    expect(target.failure).toBeUndefined();
    expect(!target.failure && target.value.tables.every((x) => x.rows === 0)).toBe(true);
    const fresh = await from.exportDumpPage(null, { stamp: true, capture: ulid(), refuseSealed: true });
    expect(fresh.failure).toMatchObject({ code: 'precondition_failed', message: expect.stringContaining(SEALED_SOURCE_CAPTURE_REFUSAL) });
    const carryCapture = ulid();
    const carried = await from.exportDumpPage(null, { stamp: true, capture: carryCapture, maxBytes: 1 << 20 });
    expect(carried.failure).toBeUndefined();
    expect(!carried.failure && carried.value.tables.some((x) => x.name === '_substrat_meta' && JSON.stringify(x.rows).includes('another-version'))).toBe(true);
    await from.endDumpCapture(carryCapture);
  });

  it('refuses a superseded attempt its load, tombstone and route, so a live facet keeps its writes', async () => {
    const { t, s } = await existingScope();
    const object = side(e.OBJECT_SCOPE, s);
    const facet = side(e.SCOPE, s);
    // Attempt A claims, and its lease lapses at once: it stands for one paused past its lease.
    const a = await objectStub(s).claimScopeTransition(ulid(), 'supervised', 0);
    if (!('claimed' in a)) throw new Error('A was not claimed');
    let paused = 0;
    const stale = copyAndSeal({
      scopeId: s, tenantId: t, from: object, to: facet, toClass: 'supervised', fence: a.fence,
      beforeAttempt: async () => {
        if (paused++ > 0) return;
        // While A is paused: B moves the scope and the facet takes a write; rollback R loads the
        // object and has not yet sealed the facet, which still serves and takes another.
        await routed.moveScopeIntoFacetLocal(s);
        await invoke(routed, t, s, 'facets/touch', { noteId: 'after-b' });
        const r = await objectStub(s).claimScopeTransition(ulid(), 'object');
        if (!('claimed' in r)) throw new Error('R was not claimed');
        const halted: FacetMoveSide = { ...bound(facet), wipeCarried: async () => { throw new Error('R halted before its tombstone'); } };
        await expect(copyAndSeal({ scopeId: s, tenantId: t, from: halted, to: object, toClass: 'object', fence: r.fence })).rejects.toThrow(
          'R halted before its tombstone',
        );
        await invoke(routed, t, s, 'facets/touch', { noteId: 'after-r-copied' });
      },
    });
    // A resumes, reads the restored object as an unsealed source and the live facet's marker: its first
    // page is refused (every stage call carries its token), so it stages nothing, let alone loads.
    await expect(stale).rejects.toThrow(SUPERSEDED_TRANSITION_REFUSAL);
    expect(await count(facetOnly, t, s)).toBe(4);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    // Its tombstone and its route are refused too, and the object is left as R loaded it.
    const marker = await object.loadMarker();
    await expect(() =>
      object.wipeCarried(s, marker.loadStamp, { to: 'scope-class:supervised', at: new Date().toISOString() }, {
        expectRevision: marker.revision,
        transitionFence: a.fence,
      }),
    ).rejects.toThrow(SUPERSEDED_TRANSITION_REFUSAL);
    expect((await object.moveCheck()).failure === undefined && (await object.loadMarker()).revision).toBe(marker.revision);
    expect(await objectStub(s).setScopeClassHere('object', a.fence)).toEqual({ refused: 'superseded' });
    // Nor does it hand its source's unfinished work to the side that serves.
    expect(await facet.takeScopeWorkState(await object.scopeWorkState(), a.fence)).toEqual({ refused: 'superseded' });
  });

  it("takes the scope's delivery mode, handoff marks and next retry along, both ways, and wakes for them", async () => {
    const { t, s } = await existingScope();
    const [object, facet] = [side(e.OBJECT_SCOPE, s), side(e.SCOPE, s)];
    const alarmOf = (ns: DurableObjectNamespace) => runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) => state.storage.getAlarm());
    // A handoff that failed and waits for its retry: no commit follows it, so only this state knows.
    const owing = (event: string, due: number): ScopeWorkState => ({
      deliveryMode: { mode: 'live' },
      handoff: { tenantId: t, scopeId: s, marks: { event }, retries: 2, due },
      wake: null,
      dueAlarm: null,
    });
    const [first, second] = [Date.now() + 3_600_000, Date.now() + 7_200_000];
    await object.takeScopeWorkState(owing('01A', first));

    await routed.moveScopeIntoFacetLocal(s);
    expect(await facet.scopeWorkState()).toEqual(owing('01A', first));
    // The supervisor's alarm ran and stands at the retry the source had armed.
    await eventually(async () => expect(await alarmOf(e.SCOPE)).toBe(first));

    // The facet got further; the object still holds what it had before the move, and takes the facet's.
    await facet.takeScopeWorkState(owing('01B', second));
    await routed.rollbackScopeFromFacetLocal(s);
    expect(await object.scopeWorkState()).toEqual(owing('01B', second));
    await eventually(async () => expect(await alarmOf(e.OBJECT_SCOPE)).toBe(second));
  });

  it('holds one move or rollback per scope, and moves only from the class that serves it', async () => {
    const { s } = await existingScope();
    const claims = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
      claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number): Promise<unknown>;
      releaseScopeTransition(id: string): Promise<unknown>;
    };
    // No rollback of a scope its object form serves; and while another move holds it, none starts.
    expect(await claims.claimScopeTransition('a-rollback', 'object')).toEqual({ refused: 'not-serving' });
    expect(await claims.claimScopeTransition('another-move', 'supervised')).toMatchObject({ claimed: true });
    await expect(routed.moveScopeIntoFacetLocal(s)).rejects.toThrow(/another move or rollback under way/);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await claims.releaseScopeTransition('another-move')).toEqual({ released: true });

    await routed.moveScopeIntoFacetLocal(s);
    // The facet serves now, as it does through a rollback until the facet is sealed: a forward move
    // would copy an object that serves nothing over it, and is refused before it copies.
    expect(await claims.claimScopeTransition('a-late-move', 'supervised')).toEqual({ refused: 'not-serving' });
    await expect(routed.moveScopeIntoFacetLocal(s)).rejects.toThrow(/not served by its object form/);
  });

  it("keeps a child scope's type and parent, which no dump carries", async () => {
    const typed = hostOver(e.TYPED_OBJECT_SCOPE, e.TYPED_SCOPE, typedPermissions);
    const t = tenantId.parse(ulid());
    const home = scopeId.parse(ulid());
    const room = scopeId.parse(ulid());
    await typed.provisionScopeLocal({ tenantId: t, scopeId: home, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await typed.provisionScopeLocal({
      tenantId: t,
      scopeId: room,
      owner,
      roles: ROLES,
      ownerRoleKey: OWNER_ROLE_KEY,
      scopeType: 'room',
      parentScopeId: home,
    });
    await invoke(typed, t, room, 'facets/touch', { noteId: 'a' });

    const moved = await typed.moveScopeIntoFacetLocal(room);
    expect(moved.check).toMatchObject({ scopeType: 'room', parentScope: home });
    expect(await typed.scopeClassLocal(room)).toBe('supervised');
    // The facet runs the scope as the type it was, so its operations still run.
    await invoke(typed, t, room, 'facets/touch', { noteId: 'b' });
    expect(await count(typed, t, room)).toBe(2);
  });

  it("closes the live reads held on the side the scope leaves, on a move and on a rollback", async () => {
    const { t, s } = await existingScope();
    const watch = async () => {
      const response = await routed.liveReads.subscribe({
        tenantId: t,
        scopeId: s,
        principal: owner,
        request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
      });
      expect(response.status).toBe(101);
      const ws = response.webSocket!;
      const closes: number[] = [];
      ws.accept();
      ws.addEventListener('close', (event) => closes.push((event as CloseEvent).code));
      return closes;
    };
    const onObject = await watch();
    await routed.moveScopeIntoFacetLocal(s);
    await eventually(() => expect(onObject).toEqual([1012]));

    const onFacet = await watch();
    await routed.rollbackScopeFromFacetLocal(s);
    await eventually(() => expect(onFacet).toEqual([1012]));
  });

  it('asks the record once per moved scope, never beside a call to an unmoved one, and is right after a rollback', async () => {
    const { t, s } = await existingScope();
    /** A namespace that records each method called on its objects. */
    const counted = (ns: DurableObjectNamespace, calls: string[]) =>
      ({
        idFromName: (name: string) => ns.idFromName(name),
        get: (id: DurableObjectId) =>
          new Proxy(ns.get(id) as unknown as Record<string, (...a: unknown[]) => unknown>, {
            get: (stub, method) => (...args: unknown[]) => {
              calls.push(method === 'serveCall' ? `serve:${String(args[0])}` : String(method));
              return stub[method as string]!(...args);
            },
          }),
      }) as unknown as DurableObjectNamespace;
    const atObject: string[] = [];
    const atSupervisor: string[] = [];
    const caller = hostOver(counted(e.OBJECT_SCOPE, atObject), counted(e.SCOPE, atSupervisor));
    const oneClass: string[] = [];
    const plain = hostOver(counted(e.OBJECT_SCOPE, oneClass));

    // Unmoved: exactly the requests an app that runs one class makes.
    expect(await count(plain, t, s)).toBe(2);
    expect(await count(caller, t, s)).toBe(2);
    expect(atObject).toEqual(oneClass.map((m) => `serve:${m}`));
    expect(atSupervisor).toEqual([]);

    // Moved: the old object answers one call that the scope moved, and is then left alone.
    await routed.moveScopeIntoFacetLocal(s);
    atObject.length = 0;
    expect(await count(caller, t, s)).toBe(2);
    expect(atObject).toHaveLength(1);
    await invoke(caller, t, s, 'facets/touch', { noteId: 'in-the-facet' });
    expect(atObject).toHaveLength(1);

    // Rolled back by another caller: what this one remembers is wrong, and its next call still reads the rows.
    await routed.rollbackScopeFromFacetLocal(s);
    atSupervisor.length = 0;
    expect(await count(caller, t, s)).toBe(3);
    expect(atSupervisor).toHaveLength(1);
    await invoke(caller, t, s, 'facets/touch', { noteId: 'back-in-the-object' });
    expect(await count(routed, t, s)).toBe(4);
    expect(atSupervisor).toHaveLength(1);
  });

  it('a caller that remembers the facet writes where the scope is served while a later move has loaded the facet', async () => {
    const { t, s } = await existingScope();
    const remembering = hostOver(e.OBJECT_SCOPE, e.SCOPE);
    await routed.moveScopeIntoFacetLocal(s);
    expect(await count(remembering, t, s)).toBe(2);
    await routed.rollbackScopeFromFacetLocal(s);

    // A second move, stopped between its load (which drops the facet's tombstone) and its seal.
    const claim = await objectStub(s).claimScopeTransition(ulid(), 'supervised');
    if ('refused' in claim) throw new Error(claim.refused);
    const to = side(e.SCOPE, s);
    const loaded: FacetMoveSide = {
      ...bound(to),
      loadStagedStep: async (...args) => {
        const out = await to.loadStagedStep(...args);
        if (!out.done) return out;
        await invoke(remembering, t, s, 'facets/touch', { noteId: 'between-load-and-seal' });
        throw new Error(`stopped after the load (refused: ${String(out.refused)})`);
      },
    };
    await expect(
      copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: loaded, toClass: 'supervised', fence: claim.fence }),
    ).rejects.toThrow('stopped after the load (refused: false)');

    // The write is the serving object's, and the abandoned copy never saw it.
    expect(await count(objectOnly, t, s)).toBe(3);
    expect(await count(facetOnly, t, s)).toBe(2);
    expect(await count(remembering, t, s)).toBe(3);
  });

  it('moves the route only past a sealed source, and back only onto rows', async () => {
    const { t, s } = await existingScope();
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ refused: 'not-sealed' });
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await count(routed, t, s)).toBe(2);

    await routed.moveScopeIntoFacetLocal(s);
    expect(await objectStub(s).setScopeClassHere('object')).toEqual({ refused: 'no-rows' });
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
  });

  it("moves a scope on its own wake once a move is registered, and not while the switch is off", async () => {
    const { t, s } = await existingScope();
    expect(await routed.requestFacetMoveLocal(s)).toMatchObject({ registered: { scopeId: s, attempts: 0 } });
    // The alarm is armed for now, so it may already have run; run it here if it has not.
    await runDurableObjectAlarm(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)));
    await eventually(async () => expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }));
    expect(await count(facetOnly, t, s)).toBe(2);
    expect(await count(routed, t, s)).toBe(2);
    // Registered again on a moved scope: refused.
    expect(await routed.requestFacetMoveLocal(s)).toEqual({ refused: 'moved' });

    const off = scopeId.parse(ulid());
    const offHost = hostOver(e.OBJECT_SCOPE_OFF);
    await offHost.provisionScopeLocal({ tenantId: t, scopeId: off, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    expect(await offHost.requestFacetMoveLocal(off)).toEqual({ refused: 'switched-off' });
  });

  // As after the app is taken out of the selection and served again: the supervisor class stays bound,
  // `SUBSTRAT_SCOPE_FACET_MOVE` is gone. The way back must not need it (scope-facets.md §6).
  const offHost = hostOver(e.OBJECT_SCOPE_OFF, e.SCOPE);
  const offStub = (s: ScopeId) => e.OBJECT_SCOPE_OFF.get(e.OBJECT_SCOPE_OFF.idFromName(s));
  const offNotes = (s: ScopeId) =>
    runInDurableObject(offStub(s), (_i, state) => state.storage.sql.exec('SELECT id, n FROM fixture_notes ORDER BY id').toArray());
  /** A scope moved on the switch-off class, `a` written before the move and again in the facet, `c` in the facet. */
  const movedWithoutSwitch = async () => {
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
  const notesWhole = [{ id: 'a', n: 2 }, { id: 'b', n: 1 }, { id: 'c', n: 1 }];

  it('rolls a moved scope back on a script without the move switch, its rows whole', async () => {
    const { t, s } = await movedWithoutSwitch();
    expect(await offHost.rollbackScopeFromFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'object' });
    expect(await offHost.facetMoveStateLocal(s)).toEqual({ class: 'object', registration: null });
    expect(await offNotes(s)).toEqual(notesWhole);
  });

  it("finishes a rollback stopped after the facet's seal on the scope's own wake, without the move switch", async () => {
    const { t, s } = await movedWithoutSwitch();
    const stub = offStub(s);
    const object = stub as unknown as ReturnType<typeof objectStub>;
    await runInDurableObject(stub, (_i, state) => state.storage.deleteAlarm());
    const claimed = await object.claimScopeTransition(ulid(), 'object');
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const { fence } = claimed;
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE_OFF, s), toClass: 'object', fence,
      onProgress: async (p) => void (await object.noteFacetRollback(fence, p)),
    });
    expect(await offHost.scopeClassLocal(s)).toBe('supervised');
    // Its run is gone: the claim lapses, and the scope's own wake moves the route back.
    await runInDurableObject(stub, async (_i, state) => {
      const held = (await state.storage.get<{ until: number }>(SCOPE_TRANSITION_KEY))!;
      await state.storage.put(SCOPE_TRANSITION_KEY, { ...held, until: Date.now() - 1 });
    });
    await runDurableObjectAlarm(stub);
    await eventually(async () => expect(await offHost.scopeClassLocal(s)).toBe('object'));
    expect(await offNotes(s)).toEqual(notesWhole);
  });

  it('runs no move withdrawn before its wake, a withdrawal beats a move under way before its seal, and a rollback under way refuses it', async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0 };
    const transition = () => runInDurableObject(stub, (_i, state) => state.storage.get<{ id: string; fence: number }>(SCOPE_TRANSITION_KEY));
    // A rollback's claim (planted: this scope never moved), and a move's with nothing registered: neither is the withdrawal's to take.
    await runInDurableObject(stub, (_i, state) => state.storage.put(SCOPE_TRANSITION_KEY, { id: 'a-rollback', to: 'object', until: Date.now() + 60_000, fence: 1 }));
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ refused: 'in-flight' });
    await runInDurableObject(stub, (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
    const claim = await objectStub(s).claimScopeTransition('held-by-a-move', 'supervised');
    expect(claim).toMatchObject({ claimed: true });
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ refused: 'in-flight' });
    expect(await transition()).toMatchObject({ id: 'held-by-a-move' });
    // Written with no alarm, so no wake runs it before the withdrawal.
    await runInDurableObject(stub, (_i, state) => state.storage.put(FACET_MOVE_KEY, registered));
    const again = await objectStub(s).claimScopeTransition('held-by-a-move', 'supervised');
    // Before its seal, the move under way loses: its claim is taken with the next token.
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
    expect(await transition()).toBeUndefined();
    // The withdrawal itself issues that token (nothing was copied, so its cleanup claims nothing).
    const issued = await runInDurableObject(stub, (_i, state) => state.storage.kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY));
    expect('fence' in again && issued === again.fence + 1).toBe(true);
    await objectStub(s).releaseScopeTransition('held-by-a-move');
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: false, class: 'object' });
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now()));
    await runDurableObjectAlarm(stub);
    expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'object', registration: null });
    expect(await count(routed, t, s)).toBe(2);
  });

  it('waits out a failed move\'s backoff when another use of the shared alarm wakes the scope first', async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const triedAt = Date.now();
    const failed: FacetMoveRegistration = {
      scopeId: s, requestedAt: new Date(triedAt).toISOString(), attempts: 1,
      lastError: 'an earlier try failed', lastTriedAt: new Date(triedAt).toISOString(),
    };
    // The alarm is armed for now by something else (a live expiry, a scope wake): not this move's retry.
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, failed);
      await state.storage.setAlarm(Date.now());
    });
    await runDurableObjectAlarm(stub);
    expect(await routed.facetMoveStateLocal(s)).toMatchObject({ class: 'object', registration: failed, progress: { phase: 'waiting', try: 2 } });
    const armed = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(armed).toBeGreaterThanOrEqual(triedAt + facetMoveBackoffMs(1));
    expect(await count(routed, t, s)).toBe(2);

    // Once due, the next wake copies.
    const due: FacetMoveRegistration = { ...failed, lastTriedAt: new Date(triedAt - facetMoveBackoffMs(1)).toISOString() };
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, due);
      await state.storage.setAlarm(Date.now());
    });
    await runDurableObjectAlarm(stub);
    await eventually(async () => expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }));
  });

  it('continues a copy paused at a page boundary, keeping a write made while it was paused', async () => {
    const { t, s } = await existingScope();
    let progress: FacetMoveCopyProgress | undefined;
    let pauses = 0;
    // Paused after the first page of two runs; the third reads on to the end.
    const move = (resume?: FacetMoveCopyProgress) =>
      copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, keepCopying: () => pauses >= 2, ...(resume ? { resume } : {}) });
    for (;;) {
      try {
        await move(progress);
        break;
      } catch (err) {
        if (!(err instanceof FacetMovePaused)) throw err;
        // Each run reads on from where the last stopped, never from the start.
        expect(err.progress.pages).toBe((progress?.pages ?? 0) + 1);
        progress = err.progress;
        // Written to the source between two runs: the capture the first page opened still logs it.
        if (pauses++ === 0) await invoke(objectOnly, t, s, 'facets/touch', { noteId: 'while-paused' });
      }
    }
    expect(pauses).toBe(2);
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    expect(await count(routed, t, s)).toBe(3);
  });

  it('pauses the last stage at each boundary too: after the last page, before the load and after it', async () => {
    const { t, s } = await existingScope();
    const phases: string[] = [];
    let progress: FacetMoveCopyProgress | undefined;
    // A wake whose budget is spent at every boundary: one page, the change drain, the load and the seal
    // each start in a wake of their own. The scope fits in one page, so only the last stage remains.
    for (let run = 0; ; run++) {
      expect(run).toBeLessThan(10);
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
          keepCopying: () => false, ...(progress ? { resume: progress } : {}),
        });
        break;
      } catch (err) {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
        phases.push(
          progress.text ? 'text' : progress.loaded ? 'loaded' : progress.loading ? 'loading' : progress.final ? 'drained' : progress.cursor === null ? 'paged' : 'paging',
        );
        // Until the route moves, the scope reads whole where it is served.
        expect(await count(routed, t, s)).toBe(2);
      }
    }
    // The load's steps (its first, its rows, its check, its last) pause in between too, and so does the
    // attachment text the move carries after the load (one page: the scope holds none).
    expect(phases.slice(0, 2)).toEqual(['paged', 'drained']);
    expect(phases.slice(2, -2).every((p) => p === 'loading') && phases.length > 4).toBe(true);
    expect(phases.slice(-2)).toEqual(['loaded', 'text']);
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    expect(await count(routed, t, s)).toBe(2);
  });

  it('loads the target in bounded pieces, pausing between them, and serves nothing from a load not yet finished', async () => {
    const { t, s } = await existingScope();
    const phases: string[] = [];
    let progress: FacetMoveCopyProgress | undefined;
    let partial = false;
    // Pieces of three rows: the scope's own rows and the spine's are many times that, so the load
    // takes several wakes, each spent at its first boundary.
    for (let run = 0; ; run++) {
      expect(run).toBeLessThan(200);
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
          keepCopying: () => false, loadPieceRows: 3, ...(progress ? { resume: progress } : {}),
        });
        break;
      } catch (err) {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
        phases.push(progress.loaded ? 'loaded' : progress.loading ? 'loading' : progress.final ? 'drained' : 'paged');
        expect(await count(routed, t, s)).toBe(2);
        // A load begun and not finished serves nothing: a caller addressing the facet is refused, or sent
        // on to where the scope is served, and reads it whole there; never the part the facet holds.
        if (progress.loading) {
          partial ||= (await facetNotes(s)) < 2;
          expect([2, 'refused']).toContain(await count(facetOnly, t, s).catch(() => 'refused'));
        }
      }
    }
    expect(phases.slice(0, 2)).toEqual(['paged', 'drained']);
    expect(phases.at(-1)).toBe('loaded');
    expect(phases.filter((p) => p === 'loading').length).toBeGreaterThan(3);
    expect(partial).toBe(true);
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    expect(await count(routed, t, s)).toBe(2);
  });

  // An eviction between any two steps of the last stage: the run stops there, holding no claim it can
  // renew and cleaning up nothing, and the next wake continues from what the run last recorded. Writes
  // land during the copy and between the two wakes, updates among them (which no row count sees).
  it.each(crashPoints)('loses, doubles and shows half of nothing when its wake is evicted %s', async (_label, step, recorded) => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const sum = (h: CloudflareScopeHost) => invoke(h, t, s, 'facets/sum', {});
    const from = side(e.OBJECT_SCOPE, s);
    let written = false;
    // Writes while the pages are read: enough that the drain needs more than one batch of 512 bytes.
    const writing: FacetMoveSide = {
      ...bound(from),
      async exportDumpPage(cursor, opts) {
        if (cursor !== null && !written) {
          written = true;
          for (const noteId of ['a', 'a', 'c', 'd']) await invoke(objectOnly, t, s, 'facets/touch', { noteId });
        }
        return from.exportDumpPage(cursor, opts);
      },
    };
    const run = evictedAfter(writing, side(e.SCOPE, s), step, recorded);
    let copy: FacetMoveCopyProgress | undefined;
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', maxBytes: 512, loadPieceRows: 3,
        onProgress: run.record((p) => (copy = p)),
      }),
    ).rejects.toThrow('evicted');
    expect(run.state.reached).toBe(true);

    // Between the two wakes: the scope reads whole where it is served, and takes writes there.
    expect([await count(routed, t, s), await sum(routed)]).toEqual([4, 6]);
    for (const noteId of ['b', 'e']) await invoke(routed, t, s, 'facets/touch', { noteId });

    // The next wake continues from the record the evicted run left, and finishes the move: armed for
    // later and run here, so nothing but this one wake has run when it is read (a failed try would
    // leave its attempt and error recorded, and a later wake to start again).
    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, ...(copy ? { copy } : {}) };
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, registered);
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
    // a 3, b 2, c 1, d 1, e 1: every write once, in the facet, and the source refuses a stale one.
    expect([await count(facetOnly, t, s), await sum(facetOnly)]).toEqual([5, 8]);
    expect([await count(routed, t, s), await sum(routed)]).toEqual([5, 8]);
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
  });

  it('gives up, readably and with the source whole, on a scope written after every final batch, across pauses too', async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    let writes = 0;
    // A busy scope: a write lands between each copy's final batch and its seal, every time.
    const busy: FacetMoveSide = {
      ...bound(from),
      async wipeCarried(scope, stamp, away, opts) {
        await invoke(objectOnly, t, s, 'facets/touch', { noteId: `w${writes++}` });
        return from.wipeCarried(scope, stamp, away, opts);
      },
    };
    let progress: FacetMoveCopyProgress | undefined;
    let failure: unknown;
    // Paused at every boundary: each copy again pauses before it could fail, so only a count the
    // progress carries can end it.
    for (let run = 0; run < 50 && failure === undefined; run++) {
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from: busy, to: side(e.SCOPE, s), toClass: 'supervised',
          keepCopying: () => false, ...(progress ? { resume: progress } : {}),
        });
        throw new Error('sealed a scope written after its final batch');
      } catch (err) {
        if (err instanceof FacetMovePaused) progress = err.progress;
        else failure = err;
      }
    }
    expect(failure).toBeInstanceOf(FacetMoveError);
    expect((failure as Error).message).toMatch(/copied again from the start 3 times and did not seal \(a write landed after the final batch/);
    expect(writes).toBe(FACET_MOVE_MAX_RESTARTS + 1);
    // Never moved: the source serves every note, the ones written during the tries included.
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await count(routed, t, s)).toBe(2 + writes);
  });

  /** The rows of the fixture's notes the facet holds, served or not: what a load left there. */
  const facetNotes = async (s: ScopeId) =>
    unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;
  /** A copy paused once its load committed: the facet holds the scope's rows and serves nothing. */
  async function pausedAtLoad(t: TenantId, s: ScopeId): Promise<FacetMoveCopyProgress> {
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
  const register = (s: ScopeId, extra: Partial<FacetMoveRegistration> = {}) =>
    runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
      state.storage.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, ...extra } satisfies FacetMoveRegistration),
    );

  it("wipes the facet's unserved copy when a move paused after its load is withdrawn, and a later move still lands", async () => {
    const { t, s } = await existingScope();
    const copy = await pausedAtLoad(t, s);
    await register(s, { copy });
    expect(await facetNotes(s)).toBe(2);
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
    // The source still serves the scope, whole; the facet holds none of its rows.
    expect(await facetNotes(s)).toBe(0);
    expect(await count(routed, t, s)).toBe(2);
    // The wiped facet takes the next move's load.
    await routed.moveScopeIntoFacetLocal(s);
    expect(await count(routed, t, s)).toBe(2);
    expect(await facetNotes(s)).toBe(2);
  });

  it("wipes the facet's copy when a move gives up, and leaves the source whole", async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const copy = await pausedAtLoad(t, s);
    // A write after the final batch, on a try that has copied again as often as it may: it gives up.
    await invoke(objectOnly, t, s, 'facets/touch', { noteId: 'late' });
    await register(s, { copy: { ...copy, restarts: FACET_MOVE_MAX_RESTARTS } });
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await routed.facetMoveStateLocal(s)).toMatchObject({
      class: 'object',
      registration: { attempts: 1, lastError: expect.stringMatching(/copied again from the start/) },
    });
    expect(await facetNotes(s)).toBe(0);
    expect(await count(routed, t, s)).toBe(3);
  });

  it("wipes the facet's copy when the platform's own move fails after its load", async () => {
    const { t, s } = await existingScope();
    // The check fails after the load: a facet that is not the copy (a fault), so the move throws.
    const to = side(e.SCOPE, s);
    let loads = 0;
    const faulty: FacetMoveSide = {
      ...bound(to),
      async loadStagedStep(...args) {
        const out = await to.loadStagedStep(...args);
        if (out.done) loads++;
        return out;
      },
      async moveCheck() {
        const out = await to.moveCheck();
        return loads > 0 && 'value' in out && out.value ? { ...out, value: { ...out.value, newestOutbox: 'not-the-source' } } : out;
      },
    };
    const claim = await objectStub(s).claimScopeTransition('platform-move', 'supervised');
    if (!('fence' in claim)) throw new Error('not claimed');
    await expect(
      copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: faulty, toClass: 'supervised', fence: claim.fence }),
    ).rejects.toThrow(FacetMoveError);
    await objectStub(s).releaseScopeTransition('platform-move');
    expect(await facetNotes(s)).toBe(2);
    // The platform's door wipes what its failed move left, as `moveScopeIntoFacetLocal` does on a throw.
    expect(await objectStub(s).wipeFacetCopy()).toEqual({ wiped: true });
    expect(await facetNotes(s)).toBe(0);
    expect(await count(routed, t, s)).toBe(2);
  });

  it("reaches a copy left in the facet when a subject is erased, and the paused move then copies again", async () => {
    const { t, s } = await existingScope();
    const copy = await pausedAtLoad(t, s);
    await register(s, { copy });
    await routed.redactSubjectLocal(s, 'person-a');
    expect(await facetNotes(s)).toBe(0);
    // The paused copy and its load are gone; its next wake copies from the start and moves the scope.
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    expect(await routed.facetMoveStateLocal(s)).toMatchObject({ class: 'object', registration: { attempts: 0 } });
    expect((await routed.facetMoveStateLocal(s)).registration?.copy).toBeUndefined();
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
    expect(await count(routed, t, s)).toBe(2);
  });

  it('reaches a copy left in the facet when the scope is deleted', async () => {
    const { t, s } = await existingScope();
    await pausedAtLoad(t, s);
    expect(await facetNotes(s)).toBe(2);
    await routed.deleteScopeLocal(s, t);
    expect(await facetNotes(s)).toBe(0);
  });

  it('never wipes a facet that serves the scope, recorded or only sealed', async () => {
    const { t, s } = await existingScope();
    // Sealed and not yet recorded: the seal alone routes to the facet.
    await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
    expect(await objectStub(s).wipeFacetCopy()).toEqual({ wiped: false, reason: 'serving' });
    expect(await count(routed, t, s)).toBe(2);
    // Recorded, with a copy mark left over from the load: still the facet's rows, served.
    await objectStub(s).setScopeClassHere('supervised');
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => state.storage.kv.put(FACET_COPY_KEY, true));
    expect(await objectStub(s).wipeFacetCopy()).toEqual({ wiped: false, reason: 'serving' });
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: false, class: 'supervised' });
    expect(await count(routed, t, s)).toBe(2);
    expect(await facetNotes(s)).toBe(2);
  });

  /** A copy paused in the middle of its load in pieces, once the facet holds the scope's notes. */
  async function pausedMidLoad(t: TenantId, s: ScopeId): Promise<FacetMoveCopyProgress> {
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

  it.each(['withdrawn', 'erased', 'deleted'] as const)('reaches a load left part done in the facet when the move is %s', async (how) => {
    const { t, s } = await existingScope();
    const copy = await pausedMidLoad(t, s);
    await register(s, { copy });
    if (how === 'withdrawn') expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
    if (how === 'erased') await routed.redactSubjectLocal(s, 'person-a');
    if (how === 'deleted') await routed.deleteScopeLocal(s, t);
    expect(await facetNotes(s)).toBe(0);
    if (how === 'deleted') return;
    // The source serves the scope whole, and the wiped facet takes the next move whole too.
    expect(await count(routed, t, s)).toBe(2);
    await routed.moveScopeIntoFacetLocal(s);
    expect([await count(facetOnly, t, s), await count(routed, t, s)]).toEqual([2, 2]);
  });

  it('copies again over a load left part done when its stage is lost, and lands it whole', async () => {
    const { t, s } = await existingScope();
    const copy = await pausedMidLoad(t, s);
    // The stage goes from under the paused load (its backstop age, say); a write lands meanwhile.
    expect(await side(e.SCOPE, s).discardStagedDump(copy.stageId)).toEqual({ discarded: true });
    await invoke(routed, t, s, 'facets/touch', { noteId: 'c' });
    const sealed = await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
      loadPieceRows: 3, resume: copy,
    });
    expect(sealed.attempt).toBe(2);
    expect(await objectStub(s).setScopeClassHere('supervised')).toEqual({ class: 'supervised' });
    expect([await count(facetOnly, t, s), await count(routed, t, s)]).toEqual([3, 3]);
  });

  /** A parent and a child table in the source store, the child sorted (and so loaded) first. */
  async function withParentAndChild(s: ScopeId, orphan: boolean) {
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
  const facetRows = async (s: ScopeId, table: string) =>
    unwrapReply(await side(e.SCOPE, s).moveCheck()).tables.find((x) => x.name === table)?.rows ?? 0;

  it("loads a child table's pieces before its parent's, and checks every foreign key before the load is done", async () => {
    const { t, s } = await existingScope();
    await withParentAndChild(s, false);
    await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', loadPieceRows: 2 });
    expect([await facetRows(s, 'fixture_child'), await facetRows(s, 'fixture_parent')]).toEqual([5, 1]);

    // A row naming a parent the dump does not hold: the check refuses the load, and the platform's
    // door wipes the part loaded, leaving the source to serve the scope whole.
    const other = await existingScope();
    await withParentAndChild(other.s, true);
    await expect(routed.moveScopeIntoFacetLocal(other.s)).rejects.toThrow(/names a row of "fixture_parent" the dump does not hold/);
    expect(await facetRows(other.s, 'fixture_child')).toBe(0);
    expect(await routed.scopeClassLocal(other.s)).toBe('object');
    expect(await count(routed, other.t, other.s)).toBe(2);
  });

  it.each([
    ['the facet', () => e.SCOPE],
    ["the object form (a rollback's target)", () => e.OBJECT_SCOPE],
  ] as const)('refuses a condemned attachment row in the piece that would load it into %s, again when the load is resumed, and stages nothing into a load begun', async (_into, ns) => {
    const { s } = await existingScope();
    const to = side(ns(), s);
    const at = new Date().toISOString();
    const stageId = ulid();
    // A dump whose own condemned list names its own attachment row: the list sorts, and loads, first.
    const condemned = {
      name: '_substrat_attachment_condemned',
      ddl: 'CREATE TABLE _substrat_attachment_condemned (id TEXT PRIMARY KEY, condemned_at TEXT NOT NULL)',
      columns: ['id', 'condemned_at'],
      rows: [['att-x', at]],
    };
    const attachments = {
      name: '_substrat_attachments',
      ddl:
        'CREATE TABLE _substrat_attachments (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, filename TEXT NOT NULL, ' +
        'content_type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, visibility TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL)',
      columns: ['id', 'entity_type', 'entity_id', 'filename', 'content_type', 'size', 'sha256', 'visibility', 'created_by', 'created_at'],
      rows: [['att-x', 'note', 'n1', 'a.txt', 'text/plain', 1, '00', 'private', 'p', at]],
    };
    expect(unwrapReply(await to.stageDumpPage(stageId, 0, [condemned, attachments]))).toEqual({ staged: true });
    const step = () => to.loadStagedStep(stageId, s, { sourceScopeId: s, pieceRows: 1 });
    const answers: unknown[] = [];
    for (let n = 0; n < 6 && answers.at(-1) === undefined; n++) {
      const out = await step();
      if (out.refused !== false) answers.push(out.refused);
    }
    // The piece holding the row is refused, and so is the same step asked again: the row never lands.
    expect(answers).toEqual(['kept']);
    expect(await step()).toMatchObject({ refused: 'kept' });
    const facetAttachments = async () => unwrapReply(await to.moveCheck()).tables.find((x) => x.name === '_substrat_attachments')?.rows ?? 0;
    expect(await facetAttachments()).toBe(0);
    // The first step judged the whole stage against the target's own list: the stage takes nothing after it.
    const staging = await to.stageDumpChanges(stageId, 1, []);
    expect(() => unwrapReply(staging)).toThrow(/already being loaded here/);
  });

  it('moves a scope too large for one wake over several wakes', async () => {
    const paged = hostOver(e.OBJECT_SCOPE_PAGED, e.SCOPE);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await paged.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    for (const noteId of ['a', 'b']) await invoke(paged, t, s, 'facets/touch', { noteId });
    // Each wake copies one page and arms the next; the move ends only by continuing.
    expect(await paged.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
    await runDurableObjectAlarm(e.OBJECT_SCOPE_PAGED.get(e.OBJECT_SCOPE_PAGED.idFromName(s)));
    await eventually(async () => expect(await paged.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }));
    expect(await count(paged, t, s)).toBe(2);
  });

  it('ends a paused copy\'s capture and stage when its move is withdrawn', async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const move = (opts: { maxBytes?: number; keepCopying?: () => boolean }) =>
      copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', ...opts });
    const paused = await move({ maxBytes: 512, keepCopying: () => false }).catch((err: unknown) => err);
    expect(paused).toBeInstanceOf(FacetMovePaused);
    const copy = (paused as FacetMovePaused).progress;
    await runInDurableObject(stub, (_i, state) =>
      state.storage.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, copy } satisfies FacetMoveRegistration),
    );
    expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
    // The capture's log and triggers are gone with it, so writes here log nothing more.
    const captures = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*'`).toArray(),
    );
    expect(captures).toEqual([]);
    // And the facet holds no stage: another copy stages from its first page, where a live one is refused.
    await expect(move({})).resolves.toMatchObject({ attempt: 1 });
  });

  it("ends a paused copy's capture and stage when its continuation fails before it copies", async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const to = side(e.SCOPE, s);
    const move = (opts: { maxBytes?: number; keepCopying?: () => boolean; resume?: FacetMoveCopyProgress; to?: FacetMoveSide }) =>
      copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised', ...opts });
    const paused = await move({ maxBytes: 512, keepCopying: () => false }).catch((err: unknown) => err);
    expect(paused).toBeInstanceOf(FacetMovePaused);
    // The facet is unreachable for the continuation's first call (a reset between two wakes).
    const unreachable: FacetMoveSide = {
      ...bound(to),
      async moveCheck() {
        throw new Error('the facet was reset');
      },
    };
    await expect(move({ resume: (paused as FacetMovePaused).progress, to: unreachable })).rejects.toThrow('the facet was reset');
    const captures = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*'`).toArray(),
    );
    expect(captures).toEqual([]);
    await expect(move({})).resolves.toMatchObject({ attempt: 1 });
  });

  it('finishes a move whose seal committed before its record, on the next wake', async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const response = await objectOnly.liveReads.subscribe({
      tenantId: t,
      scopeId: s,
      principal: owner,
      request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
    });
    const ws = response.webSocket!;
    const closes: number[] = [];
    ws.accept();
    ws.addEventListener('close', (event) => closes.push((event as CloseEvent).code));
    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0 };
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, registered);
    });
    // The move's run stops after its seal and before its record: copied and sealed, the route never written.
    await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
    const unrecorded = await runInDurableObject(stub, async (_i, state) => {
      await state.storage.deleteAlarm();
      return state.storage.get(SCOPE_CLASS_KEY);
    });
    expect(unrecorded).toBeUndefined();

    // The next wake records the move, settles the owed one and closes the live read held here.
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now()));
    await runDurableObjectAlarm(stub);
    await eventually(async () => expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }));
    expect(await runInDurableObject(stub, (_i, state) => state.storage.get(SCOPE_CLASS_KEY))).toMatchObject({ class: 'supervised' });
    await eventually(() => expect(closes).toEqual([1012]));
    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await count(routed, t, s)).toBe(2);
  });

  it('rolls back from a move sealed before its record with the route on the facet until the rollback cuts over, keeping every write', async () => {
    const { t, s } = await existingScope();
    // The move's run stopped after its seal and before its record: only the seal routes to the facet.
    await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => state.storage.deleteAlarm());
    await invoke(routed, t, s, 'facets/touch', { noteId: 'on-the-facet' });

    const claim = ulid();
    const claimed = await objectStub(s).claimScopeTransition(claim, 'object');
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const facet = side(e.SCOPE, s);
    let paused = 0;
    const pausedFacet: FacetMoveSide = {
      ...bound(facet),
      async wipeCarried(...args: Parameters<FacetMoveSide['wipeCarried']>) {
        if (paused++ === 0) {
          // The rollback has loaded the object, which replaced the seal there, and has not sealed the
          // facet: the route still reads the facet, and a write through it lands there.
          expect(await routed.scopeClassLocal(s)).toBe('supervised');
          await invoke(routed, t, s, 'facets/touch', { noteId: 'before-the-cut-over' });
        }
        return facet.wipeCarried(...args);
      },
    };
    const back = await copyAndSeal({ scopeId: s, tenantId: t, from: pausedFacet, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: claimed.fence });
    // That write moved the facet, so its first tombstone was refused and the copy ran again.
    expect(back.attempt).toBe(2);
    expect(await objectStub(s).setScopeClassHere('object', claimed.fence)).toEqual({ class: 'object' });
    await objectStub(s).releaseScopeTransition(claim);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await count(routed, t, s)).toBe(4);
  });

  it("rolls back into the scope's own object, the route held on the facet until the facet is sealed", async () => {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s);
    await invoke(routed, t, s, 'facets/touch', { noteId: 'written-in-the-facet' });

    const back = await routed.rollbackScopeFromFacetLocal(s);
    expect(back).toMatchObject({ class: 'object', attempt: 1 });
    expect(await routed.scopeClassLocal(s)).toBe('object');
    // The object form has the facet's write, and the facet is the tombstone now.
    expect(await count(objectOnly, t, s)).toBe(3);
    expect(await count(routed, t, s)).toBe(3);
    await expect(invoke(facetOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);

    // And the scope can move again from the object it came back to.
    await routed.moveScopeIntoFacetLocal(s);
    expect(await count(routed, t, s)).toBe(3);
  });

  // A rollback's load into the object form, in bounded steps as a move's into the facet (#3466).
  const objectNotes = async (s: ScopeId) =>
    unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;
  /** A moved scope with one write in the facet, and a rollback's claim on it whose lease has already lapsed. */
  async function movedWithLapsedClaim() {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s);
    await invoke(routed, t, s, 'facets/touch', { noteId: 'in-the-facet' });
    const claimed = await objectStub(s).claimScopeTransition(ulid(), 'object', 1);
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    return { t, s, fence: claimed.fence };
  }
  /** A rollback paused in the middle of its load in pieces, once the object form holds part of it, its progress recorded there. */
  async function rollbackPausedMidLoad(t: TenantId, s: ScopeId, fence: number): Promise<FacetMoveCopyProgress> {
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

  it('rolls back in bounded pieces, pausing between them, and the object form serves nothing from a load not yet finished', async () => {
    const { t, s, fence } = await movedWithLapsedClaim();
    const phases: string[] = [];
    let progress: FacetMoveCopyProgress | undefined;
    let partial = false;
    for (let run = 0; ; run++) {
      expect(run).toBeLessThan(200);
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence,
          keepCopying: () => false, loadPieceRows: 3, ...(progress ? { resume: progress } : {}),
        });
        break;
      } catch (err) {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
        phases.push(progress.loaded ? 'loaded' : progress.loading ? 'loading' : progress.final ? 'drained' : 'paged');
        // The facet serves the scope whole until the rollback cuts over.
        expect(await count(routed, t, s)).toBe(3);
        // A load begun and not finished serves nothing: a caller still addressing the object form is refused
        // (its tenant receipt is written back by the last step, so the host may refuse before the scope does).
        if (progress.loading && !progress.loaded) {
          partial ||= (await objectNotes(s)) < 3;
          await expect(count(objectOnly, t, s)).rejects.toThrow(/serves nothing until the load finishes|unknown scope for tenant/);
        }
      }
    }
    expect(phases.slice(0, 2)).toEqual(['paged', 'drained']);
    expect(phases.at(-1)).toBe('loaded');
    expect(phases.filter((p) => p === 'loading').length).toBeGreaterThan(3);
    expect(partial).toBe(true);
    expect(await objectStub(s).setScopeClassHere('object', fence)).toEqual({ class: 'object' });
    expect(await count(routed, t, s)).toBe(3);
    await expect(invoke(facetOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
  });

  // The rollback's driver (the platform's door) evicted between any two steps: nothing after the step
  // runs, its claim is left to lapse, and the platform's next rollback continues from what the run
  // recorded in the object form. Writes land in the facet during the copy and between the two runs.
  const rollbackCrashPoints: [string, (c: MoveCall) => boolean, boolean][] = [
    ['after the last page is staged, before it is recorded', lastPageStaged, false],
    ['after the last page is staged and recorded', lastPageStaged, true],
    ['after the final change batch, recorded', batchStaged(true), true],
    ['after the load begins, before it is recorded', loadStep(1), false],
    ['after the load begins, recorded', loadStep(1), true],
    ['after a piece of rows, before it is recorded', loadStep(2), false],
    ['after a piece of rows, recorded', loadStep(2), true],
    ['after the load commits, before it is recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, false],
    ['after the load commits, recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, true],
    ["after the object form takes the scope's unfinished work", (c) => c.method === 'takeScopeWorkState', false],
    ["after the facet's seal, before the route", (c) => c.method === 'wipeCarried' && c.out === true, false],
  ];
  it.each(rollbackCrashPoints)('rolls back losing and doubling nothing when its driver is evicted %s', async (label, step, recorded) => {
    const { t, s, fence } = await movedWithLapsedClaim();
    const sum = (h: CloudflareScopeHost) => invoke(h, t, s, 'facets/sum', {});
    const from = side(e.SCOPE, s);
    let written = false;
    // Writes while the pages are read: enough that the drain needs more than one batch of 512 bytes.
    const writing: FacetMoveSide = {
      ...bound(from),
      async exportDumpPage(cursor, opts) {
        if (cursor !== null && !written) {
          written = true;
          for (const noteId of ['a', 'a', 'c', 'd']) await invoke(facetOnly, t, s, 'facets/touch', { noteId });
        }
        return from.exportDumpPage(cursor, opts);
      },
    };
    const run = evictedAfter(writing, side(e.OBJECT_SCOPE, s), step, recorded);
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'object', fence, maxBytes: 512, loadPieceRows: 3,
        onProgress: run.record((p) => objectStub(s).noteFacetRollback(fence, p)),
      }),
    ).rejects.toThrow('evicted');
    expect(run.state.reached).toBe(true);

    // a 3, b 1, c 1, d 1, in-the-facet 1, read whole where the scope is served. Once the facet is sealed
    // and before the route is back, a call is refused there rather than taken; until then the facet takes
    // writes between the two runs.
    const sealed = label.includes('seal');
    if (sealed) {
      await expect(count(routed, t, s)).rejects.toThrow(/routed before the move/);
    } else {
      expect([await count(routed, t, s), await sum(routed)]).toEqual([5, 7]);
      for (const noteId of ['b', 'e']) await invoke(routed, t, s, 'facets/touch', { noteId });
    }

    // The platform's next rollback continues it, under a claim of its own, and moves the route back.
    expect(await routed.rollbackScopeFromFacetLocal(s, { maxBytes: 512, loadPieceRows: 3 })).toMatchObject({ class: 'object' });
    const expected = sealed ? [5, 7] : [6, 9];
    expect([await count(objectOnly, t, s), await sum(objectOnly)]).toEqual(expected);
    expect([await count(routed, t, s), await sum(routed)]).toEqual(expected);
    await expect(invoke(facetOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
  });

  it.each(['wiped', 'erased', 'deleted'] as const)('reaches a rollback load left part done in the object form when it is %s', async (how) => {
    const { t, s, fence } = await movedWithLapsedClaim();
    await rollbackPausedMidLoad(t, s, fence);
    if (how === 'wiped') expect(await objectStub(s).wipeObjectCopy()).toEqual({ wiped: true });
    if (how === 'erased') await routed.redactSubjectLocal(s, 'person-a');
    if (how === 'deleted') await routed.deleteScopeLocal(s, t);
    // Back to the tombstone the move left: no rows, no stage, and a stale caller is refused, not served.
    expect(await objectNotes(s)).toBe(0);
    expect(await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
      state.storage.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name GLOB '_substrat_stage*'`).one().n)).toBe(0);
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
    if (how === 'deleted') return;
    // The facet still serves the scope whole, and the next rollback lands it whole.
    expect(await count(routed, t, s)).toBe(3);
    await routed.rollbackScopeFromFacetLocal(s, { loadPieceRows: 3 });
    expect([await count(objectOnly, t, s), await count(routed, t, s)]).toEqual([3, 3]);
  });

  /** Whether `ns`'s object for `s` holds a stage: a probe's page 0 is refused while one is held, and dropped after. */
  async function holdsStage(ns: DurableObjectNamespace, s: ScopeId): Promise<boolean> {
    const probe = ulid();
    const out = await side(ns, s).stageDumpPage(probe, 0, []);
    if (out.failure) return true;
    await side(ns, s).discardStagedDump(probe);
    return false;
  }

  // A run whose claim lapsed, stalled between its mark and its first page, meets a wipe (here an
  // erasure) on either side of that page: the stage is either refused or reached, never left unmarked.
  it.each([
    ['rollback', 'before'], ['rollback', 'after'], ['move', 'before'], ['move', 'after'],
  ] as const)("leaves no stage an erasure misses when a lapsed %s's first page lands %s the wipe", async (way, when) => {
    const { t, s } = await existingScope();
    if (way === 'rollback') await routed.moveScopeIntoFacetLocal(s);
    const claimed = await objectStub(s).claimScopeTransition(ulid(), way === 'rollback' ? 'object' : 'supervised', 1);
    if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
    const [fromNs, toNs] = way === 'rollback' ? [e.SCOPE, e.OBJECT_SCOPE] : [e.OBJECT_SCOPE, e.SCOPE];
    const page = unwrapReply(await side(fromNs, s).exportDumpPage(null, { stamp: true }));
    if (way === 'rollback') await side(e.OBJECT_SCOPE, s).noteObjectCopy(s);
    else await side(e.OBJECT_SCOPE, s).noteFacetCopy(s);
    const firstPage = () => side(toNs, s).stageDumpPage(ulid(), 0, page.tables, { transitionFence: claimed.fence });
    if (when === 'before') expect(unwrapReply(await firstPage())).toEqual({ staged: true });
    await routed.redactSubjectLocal(s, 'person-a');
    if (when === 'after') await expect(firstPage().then(unwrapReply)).rejects.toThrow(SUPERSEDED_TRANSITION_REFUSAL);
    expect(await holdsStage(toNs, s)).toBe(false);
    // The side that serves still serves the scope whole.
    expect(await count(routed, t, s)).toBe(2);
  });

  it('keeps the copy a transient error stopped, so the next run continues it rather than copy again', async () => {
    const { t, s, fence } = await movedWithLapsedClaim();
    const to = side(e.OBJECT_SCOPE, s);
    let steps = 0;
    const flaky: FacetMoveSide = {
      ...bound(to),
      async loadStagedStep(...args) {
        if (++steps === 3) throw new Error('Network connection lost.');
        return to.loadStagedStep(...args);
      },
    };
    let copy: FacetMoveCopyProgress | undefined;
    const run = (into: FacetMoveSide) =>
      copyAndSeal({
        scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: into, toClass: 'object', fence, loadPieceRows: 3,
        // As the platform's rollback runs it: an error that says nothing about the copy keeps it.
        keepOnError: (err) => !definiteMoveFailure(err),
        onProgress: async (p) => void (copy = p), ...(copy ? { resume: copy } : {}),
      });
    // The platform's rollback wipes its copy only on a definite failure (its catch asks the same).
    expect([definiteMoveFailure(new Error('Network connection lost.')), definiteMoveFailure(new FacetMoveError('gave up'))]).toEqual([false, true]);
    await expect(run(flaky)).rejects.toThrow('Network connection lost');
    expect(copy?.loading).toBeGreaterThan(0);
    // The stage and the part done are still there: the next run goes on from them, in its first attempt.
    expect(await run(to)).toMatchObject({ attempt: 1 });
    expect(await objectStub(s).setScopeClassHere('object', fence)).toEqual({ class: 'object' });
    expect(await count(routed, t, s)).toBe(3);
  });

  it("never wipes the object form's copy once the facet is sealed toward it, and refuses a lapsed rollback's seal after a wipe", async () => {
    // A rollback whose run stopped after the facet's seal: the object form's copy is the scope's now.
    const one = await movedWithLapsedClaim();
    await copyAndSeal({ scopeId: one.s, tenantId: one.t, from: side(e.SCOPE, one.s), to: side(e.OBJECT_SCOPE, one.s), toClass: 'object', fence: one.fence });
    // Asked in the facet: the copy is the scope, so the route moves back to it then and there.
    expect(await objectStub(one.s).wipeObjectCopy()).toEqual({ wiped: false, reason: 'serving' });
    expect(await routed.scopeClassLocal(one.s)).toBe('object');
    expect(await count(routed, one.t, one.s)).toBe(3);

    // A rollback whose lease lapsed reaches its seal after a wipe took its load: the seal is refused,
    // and the facet goes on serving the scope whole.
    const two = await movedWithLapsedClaim();
    const facet = side(e.SCOPE, two.s);
    const late: FacetMoveSide = {
      ...bound(facet),
      async wipeCarried(...args: Parameters<FacetMoveSide['wipeCarried']>) {
        expect(await objectStub(two.s).wipeObjectCopy()).toEqual({ wiped: true });
        return facet.wipeCarried(...args);
      },
    };
    await expect(
      copyAndSeal({ scopeId: two.s, tenantId: two.t, from: late, to: side(e.OBJECT_SCOPE, two.s), toClass: 'object', fence: two.fence }),
    ).rejects.toThrow(SUPERSEDED_TRANSITION_REFUSAL);
    expect(await routed.scopeClassLocal(two.s)).toBe('supervised');
    expect([await count(facetOnly, two.t, two.s), await count(routed, two.t, two.s), await objectNotes(two.s)]).toEqual([3, 3, 0]);
  });

  // #3466: what finishes or ends a transition whose run stopped, other than the platform's next rollback.
  const noStage = async (ns: DurableObjectNamespace, s: ScopeId) =>
    runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
      state.storage.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name GLOB '_substrat_stage*' OR name GLOB '_substrat_capture*'`).one().n,
    );

  it("moves the route back on the scope's own wake when a rollback stopped between the facet's seal and the route", async () => {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s);
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    await runInDurableObject(stub, (_i, state) => state.storage.deleteAlarm());
    const claimed = await objectStub(s).claimScopeTransition(ulid(), 'object');
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const { fence } = claimed;
    // The rollback loaded, checked and sealed the facet, and its run stopped before the route.
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence,
      onProgress: async (p) => void (await objectStub(s).noteFacetRollback(fence, p)),
    });
    await expect(count(routed, t, s)).rejects.toThrow(/routed before the move/);
    // Recording its load armed the object form's wake for when its claim lapses; a wake before that leaves
    // the route to the run that holds the claim.
    const lease = await runInDurableObject(stub, async (_i, state) => (await state.storage.get<{ until: number }>(SCOPE_TRANSITION_KEY))!.until);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBe(lease);
    await runDurableObjectAlarm(stub);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    // The claim lapses (its run is gone): the wake moves the route back.
    await runInDurableObject(stub, async (_i, state) => {
      const held = (await state.storage.get<{ until: number }>(SCOPE_TRANSITION_KEY))!;
      await state.storage.put(SCOPE_TRANSITION_KEY, { ...held, until: Date.now() - 1 });
    });
    await runDurableObjectAlarm(stub);
    await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('object'));
    expect(await count(routed, t, s)).toBe(2);
    // Nothing is left to continue or to wipe, and the scope rolls forward again.
    expect(await objectStub(s).facetRollbackCopy()).toBeNull();
    expect(await objectStub(s).wipeObjectCopy()).toEqual({ wiped: false, reason: 'none' });
    await routed.moveScopeIntoFacetLocal(s);
    expect(await count(routed, t, s)).toBe(2);
  });

  it('refuses a mark as a copy on a sealed store, so the mark is made where the scope is served', async () => {
    const { t, s } = await existingScope();
    // A move's run sealed the object form and has not yet moved the route.
    await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
    await expect(() => objectStub(s).markCopy()).rejects.toThrow(/sealed .*nothing was marked/);
    // Made through the route, it reaches the facet, which serves the scope.
    expect(await routed.markCopyLocal(s, { kind: 'preview', forkedFrom: null })).toEqual({ marked: true });
    expect(await routed.isCopyLocal(s)).toBe(true);
  });

  it('gives a rollback continued from the same point as often as it may up, wiping its copy while the facet serves', async () => {
    const { t, s, fence } = await movedWithLapsedClaim();
    await rollbackPausedMidLoad(t, s, fence);
    // Runs that took the record up and stopped where it was, each under a claim of its own that lapsed
    // (an error repeating at the same step, or an eviction there, which no catch counts).
    for (let run = 1; run <= FACET_MOVE_MAX_STALLS; run++) {
      const claim = ulid();
      const claimed = await objectStub(s).claimScopeTransition(claim, 'object');
      if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
      expect((await objectStub(s).facetRollbackCopy(claimed.fence))?.stalls).toBe(run);
      await objectStub(s).releaseScopeTransition(claim);
    }
    await expect(routed.rollbackScopeFromFacetLocal(s, { loadPieceRows: 3 })).rejects.toThrow(
      new RegExp(`continued ${FACET_MOVE_MAX_STALLS} times from the same point .* the facet still serves the scope`),
    );
    // One side serves: the facet, whole; the object form is the tombstone again, with no stage or record.
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect([await count(routed, t, s), await objectNotes(s), await noStage(e.OBJECT_SCOPE, s)]).toEqual([3, 0, 0]);
    expect(await objectStub(s).facetRollbackCopy()).toBeNull();
    // The next rollback copies from the start and lands whole.
    await routed.rollbackScopeFromFacetLocal(s, { loadPieceRows: 3 });
    expect([await routed.scopeClassLocal(s), await count(routed, t, s)]).toEqual(['object', 3]);
  });

  it("ends a wake's move continued from the same point as often as it may, as a failed attempt, the source whole", async () => {
    const { t, s } = await existingScope();
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const paused = await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, keepCopying: () => false,
    }).catch((err: unknown) => err);
    expect(paused).toBeInstanceOf(FacetMovePaused);
    // Wakes that continued it were killed at the same step each time: counted, never caught.
    const copy = { ...(paused as FacetMovePaused).progress, stalls: FACET_MOVE_MAX_STALLS };
    await runInDurableObject(stub, (_i, state) =>
      Promise.all([
        state.storage.put(FACET_MOVE_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, copy } satisfies FacetMoveRegistration),
        state.storage.setAlarm(Date.now()),
      ]),
    );
    // Set for now, the alarm runs by itself; run it here in case it has not yet.
    await runDurableObjectAlarm(stub);
    await eventually(async () => expect((await routed.facetMoveStateLocal(s)).registration?.attempts).toBe(1));
    const { registration, class: served } = await routed.facetMoveStateLocal(s);
    expect(served).toBe('object');
    expect(registration).toMatchObject({ attempts: 1, lastError: expect.stringMatching(/continued 3 times from the same point/) });
    expect(registration?.copy).toBeUndefined();
    // Its capture and the facet's stage are ended, and the facet holds no copy: a new copy starts at page one.
    expect([await noStage(e.OBJECT_SCOPE, s), await count(routed, t, s)]).toEqual([0, 2]);
    expect(await objectStub(s).wipeFacetCopy()).toEqual({ wiped: false, reason: 'none' });
    await expect(copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' })).resolves.toMatchObject({ attempt: 1 });
  });
});

/**
 * `newScopes: 'supervised'`: in an app that runs both classes, a scope nobody holds yet starts in a
 * facet, sealed and recorded as a moved one, and a scope that has rows stays where it is.
 */
describe('a new scope in an app that runs both classes starts in a facet', () => {
  const placing = (() => {
    const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, supervisedScope: e.SCOPE, newScopes: 'supervised', permissions });
    for (const m of MODULES) h.registerModule(m);
    return h;
  })();
  const provision = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) =>
    h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  const fresh = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) });

  it('is provisioned in the facet, refused by a host that runs the object form alone, and can be rolled back', async () => {
    const { t, s } = fresh();
    await Promise.all([provision(placing, t, s), provision(placing, t, s)]);
    expect(await placing.scopeClassLocal(s)).toBe('supervised');
    await invoke(placing, t, s, 'facets/touch', { noteId: 'a' });
    expect(await count(facetOnly, t, s)).toBe(1);
    // A release without the second class neither serves the scope from the empty object nor seats it there.
    await expect(invoke(objectOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/unknown scope/);
    await expect(provision(objectOnly, t, s)).rejects.toThrow(/routed before the move/);

    await placing.rollbackScopeFromFacetLocal(s);
    expect(await count(objectOnly, t, s)).toBe(1);
    // Reconciled again (the platform provisions idempotently), it stays where the rollback put it.
    await provision(placing, t, s);
    expect(await placing.scopeClassLocal(s)).toBe('object');
    expect(await count(placing, t, s)).toBe(1);
  });

  it('leaves a scope the object form already holds where it is', async () => {
    const { t, s } = await existingScope();
    await provision(placing, t, s);
    expect(await placing.scopeClassLocal(s)).toBe('object');
    expect(await count(placing, t, s)).toBe(2);
  });

  it('loads a copy into a new scope in the facet, under the marker read before anything was placed', async () => {
    const source = await existingScope();
    const { s } = fresh();
    const expectMarker = await placing.loadMarkerLocal(s);
    const tables = await placing.exportScopeLocal(source.s);
    await placing.restoreScopeLocal(s, tables, { tenantId: source.t, sourceScopeId: source.s, expect: expectMarker });
    expect(await placing.scopeClassLocal(s)).toBe('supervised');
    expect(await count(facetOnly, source.t, s)).toBe(2);
  });

  it("snapshots a facet's scope into a new scope in a facet of its own", async () => {
    const source = fresh();
    await provision(placing, source.t, source.s);
    await invoke(placing, source.t, source.s, 'facets/touch', { noteId: 'a' });
    const { s } = fresh();
    await placing.snapshotScopeLocal(source.s, s, source.t);
    expect(await placing.scopeClassLocal(s)).toBe('supervised');
    expect(await count(facetOnly, source.t, s)).toBe(1);
  });

  it('is provisioned in the facet through the directory too', async () => {
    const h = new CloudflareScopeHost({
      scope: e.OBJECT_SCOPE,
      supervisedScope: e.SCOPE,
      newScopes: 'supervised',
      controlPlane: e.FACET_DIRECTORY,
      permissions,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    for (const m of MODULES) h.registerModule(m);
    const staff = platformActorId.parse(ulid());
    const { t, s } = fresh();
    await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Placed' });
    await h.provisionScope(staff, { tenantId: t, scopeId: s });
    expect(await h.scopeClassLocal(s)).toBe('supervised');
  });

  it('needs the supervisor class', () => {
    expect(() => new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, newScopes: 'supervised' })).toThrow(/needs the scope supervisor class/);
  });
});

/**
 * What else in the app's script addresses a scope by its id, without a host: the delivery broker, its
 * relay and the lake writer. Read in the object form, a moved scope is a tombstone: it refuses the
 * broker's reads, so a message would be retried until it was a dead letter, and holds no events to ship.
 */
describe('the delivery broker and the lake writer follow a moved scope', () => {
  const both = { SCOPE: e.OBJECT_SCOPE, SCOPE_SUPERVISED: e.SCOPE };
  const movedScope = async () => {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s);
    return { t, s };
  };

  it('the broker drives an intent pending in the facet', async () => {
    const { t, s } = await movedScope();
    const id = (await invoke(routed, t, s, 'facets/request', { slug: 'after-move' })) as string;
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== PLATFORM_CONTROL_PLANE_URL) return realFetch(input, init);
      asked.push((JSON.parse(String(init?.body)) as { scopeId: string }).scopeId);
      // The tenant is not live: the intent is the drain's, and the broker is done with it.
      return Response.json({ broker: 'declined' });
    });
    try {
      const broker = e.TWO_CLASS_BROKER.get(e.TWO_CLASS_BROKER.idFromName(brokerName(t, 'facets-fixture'))) as unknown as {
        handOff(messages: BrokerMessage[], options: { mode: 'live' }): Promise<unknown>;
        counts(): Promise<BrokerCountDay[]>;
      };
      const message: BrokerMessage = { id, kind: 'intent', tenantId: t, scopeId: s, type: 'provision-sibling', body: '{}', committedAt: new Date().toISOString() };
      await broker.handOff([message], { mode: 'live' });
      await eventually(async () => expect(await broker.counts()).toContainEqual(expect.objectContaining({ receiver: 'live', outcome: 'delivered', n: 1 })));
      expect(asked).toEqual([s]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('the lake writer ships the events in the facet', async () => {
    const { t, s } = await movedScope();
    await invoke(routed, t, s, 'facets/touch', { noteId: 'after-move' });
    const rows: { scope_id?: unknown; entity_id?: unknown }[] = [];
    const marked: string[] = [];
    const answer = await shipLakeFromScript(
      {
        ...both,
        SUBSTRAT_OUTBOX_LAKE: { send: async (batch: typeof rows) => void rows.push(...batch) },
        SUBSTRAT_LAKE_SEALER: {
          seal: async () => ({ ok: true, seal: 'off', cells: [] }),
          markShipped: async (_t, _s, ids) => (marked.push(...ids), { ok: true, drained: ids.length }),
        },
      },
      { id: ulid(), tenantId: t, scopeId: s },
    );
    expect(answer).toBe('shipping');
    expect(rows).toHaveLength(3);
    expect(marked).toHaveLength(3);
  });

  it("the broker's relay reads its exports through a host that follows the record", async () => {
    const { t, s } = await movedScope();
    const relay = platformBrokerRelay({ ...both, SUBSTRAT_BROKER_RELAY: {} as never }, { modules: MODULES, permissions })!;
    const id = ulid();
    const message: BrokerMessage = { id, kind: 'event', tenantId: t, scopeId: s, type: 'facets.note-touched', body: '{"schema_version":1}', committedAt: new Date().toISOString() };
    expect(await relay.exports.exportOne({ tenantId: t, scopeId: s, consumer: 'sibling', message })).toMatchObject({ outcome: 'unexported' });
  });
});
