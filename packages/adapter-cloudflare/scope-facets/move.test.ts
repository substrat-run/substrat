/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): an existing scope moved into a facet and
 * back, in the order the `scope-facet-move` spike corrected, in local workerd.
 *
 * Two classes in one script: `OBJECT_SCOPE` is the object form (`defineScopeDO`), `SCOPE` the
 * supervisor under a class name of its own. The same scope id names one object in each. The routed
 * host reads the per-scope record of the class in the object form's object; the two direct hosts
 * stand for a caller that still addresses one class, as a stale route would. The later half of the cases is
 * `move-load-rollback.test.ts`, split so neither file holds every case's objects in one isolate; the setup both
 * share is `move-fixture.ts`.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SUPERVISOR_MARKER_TABLE } from '../src/scope-facets.js';
import {
  copyAndSeal,
  FACET_COPY_KEY,
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_RESTARTS,
  FacetMoveError,
  FacetMovePaused,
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
import { OWNER_ROLE_KEY, ROLES, typedPermissions } from './fixture/module.js';
import { bound, crashPoints, evictedAfter } from './move-sides.js';
import {
  e,
  owner,
  hostOver,
  routed,
  objectOnly,
  facetOnly,
  eventually,
  invoke,
  count,
  side,
  objectStub,
  existingScope,
  supervisorTables,
  offHost,
  offStub,
  offNotes,
  movedWithoutSwitch,
  notesWhole,
  facetNotes,
  pausedAtLoad,
  register,
  pausedMidLoad,
  fresh,
  both,
  noStage,
} from './move-fixture.js';
import { unwrapReply } from '../src/do-reply.js';

/** Mark the scope's oldest event as person-a's, with a payload an erasure must clear (`redactSubject`). */
const markSubject = (s: string) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
    state.storage.sql.exec(`UPDATE _substrat_outbox SET subject_id = 'person-a', pii_class = 'personal' WHERE id = (SELECT MIN(id) FROM _substrat_outbox)`),
  );
/** Person-a's event payloads a side's dump holds: null once erased. */
const subjectPayloads = async (ns: DurableObjectNamespace, s: string): Promise<unknown[]> => {
  const page = unwrapReply(await side(ns, s as never).exportDumpPage(null, { maxBytes: 50_000_000 }));
  const outbox = page.tables.find((x) => x.name === '_substrat_outbox')!;
  const [subject, payload] = [outbox.columns.indexOf('subject_id'), outbox.columns.indexOf('payload')];
  return outbox.rows.filter((r) => r[subject] === 'person-a').map((r) => r[payload]);
};
/**
 * Hold the object inside `method` until the test opens it: the object waits on its own storage, so what it does
 * after runs as its own I/O. Answers the opener once the object is inside.
 */
const holdIn = async (s: string, method: string, on: 'object' | 'storage' = 'object') => {
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  await runInDurableObject(stub, (instance, state) => {
    const held = (on === 'storage' ? state.storage : instance) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const inner = held[method]!.bind(held);
    held[method] = async (...args) => {
      state.storage.kv.put('test:inside', true);
      while (!state.storage.kv.get('test:open')) await new Promise((r) => setTimeout(r, 5));
      return inner(...args);
    };
  });
  return async () => {
    await eventually(async () => expect(await runInDurableObject(stub, (_i, state) => state.storage.kv.get('test:inside'))).toBe(true));
    return () => runInDurableObject(stub, (_i, state) => state.storage.kv.put('test:open', true));
  };
};
/** Run the move's wake once, armed for later so that nothing else runs it. */
const wake = async (s: string) => {
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  expect(await runDurableObjectAlarm(stub)).toBe(true);
};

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

  it('refuses a capture from a source sealed between its pages and its rounds of changes, and finishes no load', async () => {
    const { t, s } = await existingScope();
    const from = side(e.OBJECT_SCOPE, s);
    const to = side(e.SCOPE, s);
    const before = await to.loadMarker();
    let raced = 0;
    let batch: Awaited<ReturnType<FacetMoveSide['exportDumpChanges']>> | undefined;
    // The move has read its first page under a capture and loaded its rows; before its first round, a carry
    // seals the source on the stamp that page minted. The source refuses the capture rather than serve a tombstone.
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
    // No load finished in the target: the rows a load in pieces put in serve nothing, and the next move's load
    // replaces them. A move's capture asked of the sealed source afresh is refused before anything is read; a
    // carry's (no `refuseSealed`) still reads the tombstone, which it answers by (#1722).
    expect((await to.loadMarker()).loadStamp).toBe(before.loadStamp);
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
          progress.loaded ? 'loaded' : progress.caughtUp ? 'caught up' : progress.rounds ? 'round' : progress.text ? 'text' : progress.loading ? 'loading' : progress.cursor === null ? 'paged' : 'paging',
        );
        // Until the route moves, the scope reads whole where it is served.
        expect(await count(routed, t, s)).toBe(2);
      }
    }
    // The load's steps (its first and its rows, then after the round that catches up its check and its last)
    // pause in between too, and so does the attachment text the move takes into the load once its rows are in,
    // before the rounds (one page: the scope holds none).
    expect(phases[0]).toBe('paged');
    const text = phases.indexOf('text');
    expect(text).toBeGreaterThan(1);
    expect(phases.slice(1, text).every((p) => p === 'loading')).toBe(true);
    expect(phases[text + 1]).toBe('caught up');
    expect(phases.slice(text + 1, -1).every((p) => p === 'caught up') && phases.length - text > 3).toBe(true);
    expect(phases.at(-1)).toBe('loaded');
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
        phases.push(progress.loaded ? 'loaded' : progress.caughtUp ? 'caught up' : progress.rounds ? 'round' : progress.loading ? 'loading' : 'paged');
        expect(await count(routed, t, s)).toBe(2);
        // A load begun and not finished serves nothing: a caller addressing the facet is refused, or sent
        // on to where the scope is served, and reads it whole there; never the part the facet holds.
        if (progress.loading) {
          partial ||= (await facetNotes(s)) < 2;
          expect([2, 'refused']).toContain(await count(facetOnly, t, s).catch(() => 'refused'));
        }
      }
    }
    expect(phases[0]).toBe('paged');
    expect(phases).toContain('caught up');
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

  it.each(['withdrawn', 'erased', 'deleted'] as const)('reaches a load left part done in the facet when the move is %s', async (how) => {
    const { t, s } = await existingScope();
    await markSubject(s);
    const copy = await pausedMidLoad(t, s);
    await register(s, { copy });
    if (how === 'withdrawn') expect(await routed.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
    if (how === 'erased') await routed.redactSubjectLocal(s, 'person-a');
    if (how === 'deleted') await routed.deleteScopeLocal(s, t);
    expect(await facetNotes(s)).toBe(0);
    // The deletion's own call armed the registered move; the alarm goes with the storage, so no wake runs on it.
    if (how === 'deleted') return expect(await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => state.storage.getAlarm())).toBeNull();
    // The source serves the scope whole, and the wiped facet takes the next move whole too.
    expect(await count(routed, t, s)).toBe(2);
    if (how === 'erased') {
      // Still registered: the erasure's own call armed it (`migrate`), and its wake moves the scope, from the start.
      await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('supervised'));
      expect([await count(facetOnly, t, s), await count(routed, t, s)]).toEqual([2, 2]);
      // And it carried the scope as erased: the facet holds person-a's event, its payload cleared.
      expect(await subjectPayloads(e.SCOPE, s)).toEqual([null]);
      return;
    }
    await routed.moveScopeIntoFacetLocal(s);
    expect([await count(facetOnly, t, s), await count(routed, t, s)]).toEqual([2, 2]);
  });

  it('takes turns with an erasure: a move woken during it copies nothing, and lands with the erased rows after', async () => {
    const { t, s } = await existingScope();
    await markSubject(s);
    await register(s);
    // Held after the facet is reached and before the redaction: the gap a move could copy unredacted rows in.
    const inside = await holdIn(s, 'redactSubjectHeld');
    const erasing = routed.redactSubjectLocal(s, 'person-a');
    const open = await inside();
    // The move's wake meanwhile is refused: it opens no copy, counts no try, and the facet holds nothing.
    await wake(s);
    expect([await noStage(e.OBJECT_SCOPE, s), await facetNotes(s), await routed.scopeClassLocal(s)]).toEqual([0, 0, 'object']);
    expect((await routed.facetMoveStateLocal(s)).registration).toMatchObject({ attempts: 0 });
    await open();
    expect(await erasing).not.toHaveProperty('failure');
    // The next wake moves the scope, with person-a's payload already cleared.
    await wake(s);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect([await count(routed, t, s), await subjectPayloads(e.SCOPE, s)]).toEqual([2, [null]]);
  });

  it('takes turns with a deletion: a move woken during it starts no copy', async () => {
    const { t, s } = await existingScope();
    await register(s);
    // Held after the deletion wiped the facet and before it deletes the storage: a copy started here would
    // outlive the scope in the facet.
    const inside = await holdIn(s, 'deleteAll', 'storage');
    const deleting = routed.deleteScopeLocal(s, t);
    const open = await inside();
    await wake(s);
    expect([await noStage(e.OBJECT_SCOPE, s), await facetNotes(s), await routed.scopeClassLocal(s)]).toEqual([0, 0, 'object']);
    await open();
    await deleting;
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    expect([await facetNotes(s), await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())]).toEqual([0, null]);
  });

  it('frees the move when an erasure fails: the claim goes with it, and the next wake moves the scope', async () => {
    const { t, s } = await existingScope();
    await register(s);
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    await runInDurableObject(stub, (instance) => {
      (instance as unknown as { redactSubjectHeld(): Promise<unknown> }).redactSubjectHeld = async () => {
        throw new Error('the redaction failed');
      };
    });
    await expect(routed.redactSubjectLocal(s, 'person-a')).rejects.toThrow(/the redaction failed/);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.get(SCOPE_TRANSITION_KEY))).toBeUndefined();
    await wake(s);
    expect([await routed.scopeClassLocal(s), await count(routed, t, s)]).toEqual(['supervised', 2]);
  });

  it('takes turns with an erasure: a move woken during it copies nothing, and lands with the erased rows after', async () => {
    const { t, s } = await existingScope();
    await markSubject(s);
    await register(s);
    // Held after the facet is reached and before the redaction: the gap a move could copy unredacted rows in.
    const inside = await holdIn(s, 'redactSubjectHeld');
    const erasing = routed.redactSubjectLocal(s, 'person-a');
    const open = await inside();
    // The move's wake meanwhile is refused: it opens no copy, counts no try, and the facet holds nothing.
    await wake(s);
    expect([await noStage(e.OBJECT_SCOPE, s), await facetNotes(s), await routed.scopeClassLocal(s)]).toEqual([0, 0, 'object']);
    expect((await routed.facetMoveStateLocal(s)).registration).toMatchObject({ attempts: 0 });
    await open();
    expect(await erasing).not.toHaveProperty('failure');
    // The next wake moves the scope, with person-a's payload already cleared.
    await wake(s);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect([await count(routed, t, s), await subjectPayloads(e.SCOPE, s)]).toEqual([2, [null]]);
  });

  it('takes turns with a deletion: a move woken during it starts no copy', async () => {
    const { t, s } = await existingScope();
    await register(s);
    // Held after the deletion wiped the facet and before it deletes the storage: a copy started here would
    // outlive the scope in the facet.
    const inside = await holdIn(s, 'deleteAll', 'storage');
    const deleting = routed.deleteScopeLocal(s, t);
    const open = await inside();
    await wake(s);
    expect([await noStage(e.OBJECT_SCOPE, s), await facetNotes(s), await routed.scopeClassLocal(s)]).toEqual([0, 0, 'object']);
    await open();
    await deleting;
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    expect([await facetNotes(s), await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())]).toEqual([0, null]);
  });

  it('frees the move when an erasure fails: the claim goes with it, and the next wake moves the scope', async () => {
    const { t, s } = await existingScope();
    await register(s);
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    await runInDurableObject(stub, (instance) => {
      (instance as unknown as { redactSubjectHeld(): Promise<unknown> }).redactSubjectHeld = async () => {
        throw new Error('the redaction failed');
      };
    });
    await expect(routed.redactSubjectLocal(s, 'person-a')).rejects.toThrow(/the redaction failed/);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.get(SCOPE_TRANSITION_KEY))).toBeUndefined();
    await wake(s);
    expect([await routed.scopeClassLocal(s), await count(routed, t, s)]).toEqual(['supervised', 2]);
  });

});
