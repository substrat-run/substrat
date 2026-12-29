/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6), the second half of `move.test.ts`'s cases: a load in
 * bounded pieces, a move over several wakes, a seal before its record, and the rollback into the object form.
 * Split so neither file holds every case's objects in one isolate; the setup both share is `move-fixture.ts`.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { brokerName, ulid, webCryptoSecretBox, type BrokerCountDay, type BrokerMessage } from '@substrat-run/kernel';
import { platformBrokerRelay } from '../src/delivery-broker-platform.js';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply } from '../src/do-reply.js';
import { shipLakeFromScript } from '../src/lake-writer.js';
import {
  copyAndSeal,
  definiteMoveFailure,
  FACET_MOVE_KEY,
  FACET_ROUTE_BACK_PENDING,
  FACET_ROUTE_BACK_WAIT_MS,
  FACET_MOVE_MAX_STALLS,
  FacetMoveError,
  FacetMovePaused,
  SCOPE_CLASS_KEY,
  SCOPE_TRANSITION_KEY,
  SUPERSEDED_TRANSITION_REFUSAL,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { bound, evictedAfter } from './move-sides.js';
import { PLATFORM_CONTROL_PLANE_URL } from './fixture/worker.js';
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
  pausedMidLoad,
  withParentAndChild,
  facetRows,
  objectNotes,
  movedWithLapsedClaim,
  rollbackPausedMidLoad,
  rollbackCrashPoints,
  holdsStage,
  noStage,
  placing,
  provision,
  fresh,
  both,
  movedScope,
} from './move-fixture.js';

describe('an existing scope moved into a facet (Track B, scope-facets.md §6)', () => {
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
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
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
        phases.push(progress.loaded ? 'loaded' : progress.caughtUp ? 'caught up' : progress.rounds ? 'round' : progress.loading ? 'loading' : 'paged');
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
    expect(phases[0]).toBe('paged');
    expect(phases).toContain('caught up');
    expect(phases.at(-1)).toBe('loaded');
    expect(phases.filter((p) => p === 'loading').length).toBeGreaterThan(3);
    expect(partial).toBe(true);
    expect(await objectStub(s).setScopeClassHere('object', fence)).toEqual({ class: 'object' });
    expect(await count(routed, t, s)).toBe(3);
    await expect(invoke(facetOnly, t, s, 'facets/touch', { noteId: 'stale' })).rejects.toThrow(/routed before the move/);
  });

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
    // and before the route is back, a call is never taken by the sealed facet: with the run's claim lapsed,
    // the object form moves the route back to the load the seal names and serves it there
    // (`routeBackForCall`). Until the seal the facet takes writes between the two runs.
    const sealed = label.includes('seal');
    if (sealed) {
      expect([await count(routed, t, s), await sum(routed)]).toEqual([5, 7]);
      expect(await routed.scopeClassLocal(s)).toBe('object');
    } else {
      expect([await count(routed, t, s), await sum(routed)]).toEqual([5, 7]);
      for (const noteId of ['b', 'e']) await invoke(routed, t, s, 'facets/touch', { noteId });
    }

    // The platform's next rollback continues it, under a claim of its own, and moves the route back; past the
    // seal the call above has moved it already, and the rollback answers so.
    if (sealed) {
      await expect(routed.rollbackScopeFromFacetLocal(s, { maxBytes: 512, loadPieceRows: 3 })).rejects.toThrow(/served by its object form already/);
    } else {
      expect(await routed.rollbackScopeFromFacetLocal(s, { maxBytes: 512, loadPieceRows: 3 })).toMatchObject({ class: 'object' });
    }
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
    // A call meanwhile waits for the run holding the claim to move the route, at most the production bound, and is
    // refused in words saying so (the one test that waits that bound out).
    const asked = Date.now();
    await expect(count(routed, t, s)).rejects.toThrow(FACET_ROUTE_BACK_PENDING);
    expect(Date.now() - asked).toBeGreaterThanOrEqual(FACET_ROUTE_BACK_WAIT_MS);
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
        state.storage.setAlarm(Date.now() + 3_600_000),
      ]),
    );
    // Armed ahead, so it does not run by itself: this runs it, once.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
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
          seal: async (_t, _s, items) => ({ ok: true, seal: 'on', cells: items.map(() => null) }),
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
