/**
 * D-83 across a scope class move (`src/scope-facet-move.ts`): a named environment's peer cap is
 * store-local, so no dump carries it, and an ordinary load keeps the target's own. A move is the same
 * scope changing where it lives, so the cap the source holds goes with it as the move's own state, in
 * both directions: a seat that narrowed it in the facet holds after a rollback, and a forward move
 * keeps it, over the bounded load and across an eviction between its pieces.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type PeerSeatCap } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply } from '../src/do-reply.js';
import {
  copyAndSeal,
  definiteMoveFailure,
  FACET_MOVE_KEY,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = (() => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
/** The cap each side holds, as stored (null: none). */
const capIn = async (ns: DurableObjectNamespace, s: ScopeId) => {
  const raw = unwrapReply(await side(ns, s).moveCheck()).peerCap ?? null;
  return raw === null ? null : (JSON.parse(raw) as PeerSeatCap);
};
const WIDE: PeerSeatCap = { board: ['board:read', 'board:write'] };
const NARROW: PeerSeatCap = { board: ['board:read'] };
const seat = (t: TenantId, s: ScopeId, peerCap: PeerSeatCap) => routed.seatScopeLocal({ tenantId: t, scopeId: s, peerCap });

/** An object-form scope marked a copy, as every named environment's is, seated with the wide cap. */
async function environment() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), async (_i, state) => {
    state.storage.sql.exec(
      `INSERT INTO _substrat_copy_origin (id, source_scope_id, events_through, copied_at, is_copy) VALUES (1, NULL, '', ?, 1)`,
      new Date().toISOString(),
    );
  });
  await seat(t, s, WIDE);
  return { t, s };
}

describe("a named environment's peer cap moves with the scope (D-83, Track B)", () => {
  it('keeps the cap on a forward move in pieces, and a narrowing seat in the facet holds after a rollback', async () => {
    const { t, s } = await environment();
    await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, loadPieceRows: 3,
    });
    await (e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as { setScopeClassHere(to: 'supervised'): Promise<unknown> })
      .setScopeClassHere('supervised');
    // Forward: the facet holds the cap the source held, not none (which a marked store reads as nothing).
    expect(await capIn(e.SCOPE, s)).toEqual(WIDE);

    // The install lost `write` while the facet serves the scope: the seat narrows the facet's cap.
    await seat(t, s, NARROW);
    expect(await capIn(e.SCOPE, s)).toEqual(NARROW);
    // Back: the object form takes the facet's cap, never the one its tombstone kept from before the move.
    await routed.rollbackScopeFromFacetLocal(s);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await capIn(e.OBJECT_SCOPE, s)).toEqual(NARROW);

    // And an install, which holds no cap, moves holding none.
    const install = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: install, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await routed.moveScopeIntoFacetLocal(install);
    expect(await capIn(e.SCOPE, install)).toBeNull();
  });

  it('takes the cap a seat narrowed between two pieces of a load an eviction stopped', async () => {
    const { t, s } = await environment();
    const from = side(e.OBJECT_SCOPE, s);
    const to = side(e.SCOPE, s);
    // The run is evicted right after the second step of the load in pieces, once it has recorded it.
    let steps = 0;
    let dead = false;
    let copy: FacetMoveCopyProgress | undefined;
    const evicting: FacetMoveSide = {
      ...Object.fromEntries(
        (['exportDumpPage', 'exportDumpChanges', 'endDumpCapture', 'stageDumpPage', 'stageDumpChanges', 'applyLoadedChanges',
          'discardStagedDump', 'wipeCarried', 'keptCopy', 'releaseKeptCopy', 'loadMarker', 'moveCheck', 'exportAttachmentTextPage', 'takeAttachmentTextPage', 'scopeWorkState',
          'takeScopeWorkState', 'fixScopeTypeReply', 'fixScopeParentReply', 'noteFacetCopy'] as const).map((n) => [
          n,
          (...args: unknown[]) => {
            if (dead) throw new Error('evicted');
            return (to[n] as (...a: unknown[]) => unknown)(...args);
          },
        ]),
      ),
      async loadStagedStep(...args) {
        if (dead) throw new Error('evicted');
        const out = await to.loadStagedStep(...args);
        if (!out.done) steps++;
        return out;
      },
    } as FacetMoveSide;
    await expect(
      copyAndSeal({
        scopeId: s, tenantId: t, from, to: evicting, toClass: 'supervised', maxBytes: 512, loadPieceRows: 3,
        onProgress: async (p) => {
          if (dead) throw new Error('evicted');
          copy = p;
          if (steps >= 2) {
            dead = true;
            throw new Error('evicted');
          }
        },
      }),
    ).rejects.toThrow('evicted');
    expect(copy?.loading).toBeGreaterThan(0);

    // Between the two wakes the object form still serves the scope, and the install lost `write`.
    await seat(t, s, NARROW);
    expect(await capIn(e.OBJECT_SCOPE, s)).toEqual(NARROW);

    // The next wake continues from the record, and the facet serves the scope with the narrow cap.
    const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, ...(copy ? { copy } : {}) };
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put(FACET_MOVE_KEY, registered);
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
    expect(await capIn(e.SCOPE, s)).toEqual(NARROW);
  });

  it('a rollback continued after a transient error takes the cap the facet holds at its final check, not the one its load began with', async () => {
    const { t, s } = await environment();
    await routed.moveScopeIntoFacetLocal(s);
    expect(await capIn(e.SCOPE, s)).toEqual(WIDE);
    // A rollback whose claim lapsed, as the next run after a lost request finds it.
    const objectForm = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
      claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
      setScopeClassHere(to: 'object', fence?: number): Promise<unknown>;
    };
    const claimed = await objectForm.claimScopeTransition(ulid(), 'object', 1);
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const to = side(e.OBJECT_SCOPE, s);
    let steps = 0;
    // The third step of the load in pieces is lost on the wire, after the first has read the cap.
    const flaky = new Proxy(to, {
      get: (target, name: keyof FacetMoveSide) =>
        name === 'loadStagedStep'
          ? async (...args: Parameters<FacetMoveSide['loadStagedStep']>) => {
              if (++steps === 3) throw new Error('Network connection lost.');
              return target.loadStagedStep(...args);
            }
          : (...args: unknown[]) => (target[name] as (...a: unknown[]) => unknown)(...args),
    });
    let copy: FacetMoveCopyProgress | undefined;
    const run = (into: FacetMoveSide) =>
      copyAndSeal({
        scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: into, toClass: 'object', fence: claimed.fence, loadPieceRows: 3,
        keepOnError: (err) => !definiteMoveFailure(err),
        onProgress: async (p) => void (copy = p), ...(copy ? { resume: copy } : {}),
      });
    await expect(run(flaky)).rejects.toThrow('Network connection lost');
    expect(copy?.loading).toBeGreaterThan(0);

    // Before the next run, while the facet still serves the scope, the install lost `write`.
    await seat(t, s, NARROW);
    expect(await capIn(e.SCOPE, s)).toEqual(NARROW);
    await run(to);
    expect(await objectForm.setScopeClassHere('object', claimed.fence)).toEqual({ class: 'object' });
    expect(await capIn(e.OBJECT_SCOPE, s)).toEqual(NARROW);
  });

  // A mark as a copy moves no write revision, so neither the copy's capture nor the seal's revision
  // fence sees one. The check compares it and the seal is fenced on it, or a non-primary scope marked
  // during its move would land unmarked, and with no cap read as uncapped.
  const markPoints: [string, 'after the load' | 'after the check'][] = [
    ['after the load, before the check: the check copies again', 'after the load'],
    ['after the check, before the seal: the fenced seal is refused and it copies again', 'after the check'],
  ];
  it.each(markPoints)('a source marked a copy %s, so the target is sealed marked', async (_label, when) => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const from = side(e.OBJECT_SCOPE, s);
    const to = side(e.SCOPE, s);
    let marked = false;
    const mark = async () => {
      if (marked) return;
      marked = true;
      await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), async (_i, state) => {
        state.storage.sql.exec(
          `INSERT INTO _substrat_copy_origin (id, source_scope_id, events_through, copied_at, is_copy) VALUES (1, NULL, '', ?, 1)`,
          new Date().toISOString(),
        );
      });
    };
    const markingFrom = new Proxy(from, {
      get: (target, name: keyof FacetMoveSide) => async (...args: unknown[]) => {
        if (name === 'scopeWorkState' && when === 'after the check') await mark();
        return (target[name] as (...a: unknown[]) => unknown)(...args);
      },
    });
    const markingTo = new Proxy(to, {
      get: (target, name: keyof FacetMoveSide) => async (...args: unknown[]) => {
        const out = await (target[name] as (...a: unknown[]) => unknown)(...args);
        if (name === 'loadStagedStep' && (out as { done?: true }).done && when === 'after the load') await mark();
        return out;
      },
    });
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: markingFrom, to: markingTo, toClass: 'supervised' });
    expect(sealed.attempt).toBe(2);
    expect(unwrapReply(await to.moveCheck())).toMatchObject({ markedCopy: true, peerCap: null });
  });
});
