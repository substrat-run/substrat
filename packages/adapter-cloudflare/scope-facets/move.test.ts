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
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SUPERVISOR_MARKER_TABLE } from '../src/scope-facets.js';
import { copyAndSeal, type CopyAndSealAnswer, type FacetMoveSide } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions, typedPermissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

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

const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);
const count = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => invoke(h, t, s, 'facets/count', {});
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const objectStub = (s: ScopeId) =>
  e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
    setScopeClassHere(to: 'object' | 'supervised'): Promise<unknown>;
    requestFacetMove(scopeId: string): Promise<unknown>;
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
    // Move B stages its whole copy after move A's load, then pauses before its commit.
    const pausedTo: FacetMoveSide = {
      ...bound(to),
      async commitStagedDumpChecked(...args) {
        bStaged();
        await released;
        return to.commitStagedDumpChecked(...args);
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

  it('holds one move or rollback per scope, and moves only from the class that serves it', async () => {
    const { s } = await existingScope();
    const claims = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
      claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number): Promise<unknown>;
      releaseScopeTransition(id: string): Promise<unknown>;
    };
    // No rollback of a scope its object form serves; and while another move holds it, none starts.
    expect(await claims.claimScopeTransition('a-rollback', 'object')).toEqual({ refused: 'not-serving' });
    expect(await claims.claimScopeTransition('another-move', 'supervised')).toEqual({ claimed: true });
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

  it("closes the old object's live reads when the platform moves the scope", async () => {
    const { t, s } = await existingScope();
    const response = await objectOnly.liveReads.subscribe({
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

    await routed.moveScopeIntoFacetLocal(s);
    await vi.waitFor(() => expect(closes).toEqual([1012]));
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
    await vi.waitFor(async () => expect(await routed.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }));
    expect(await count(facetOnly, t, s)).toBe(2);
    expect(await count(routed, t, s)).toBe(2);
    // Registered again on a moved scope: refused.
    expect(await routed.requestFacetMoveLocal(s)).toEqual({ refused: 'moved' });

    const off = scopeId.parse(ulid());
    const offHost = hostOver(e.OBJECT_SCOPE_OFF);
    await offHost.provisionScopeLocal({ tenantId: t, scopeId: off, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    expect(await offHost.requestFacetMoveLocal(off)).toEqual({ refused: 'switched-off' });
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
});

/** A side's methods bound to it, so a test can replace one and keep the rest. */
function bound(stub: FacetMoveSide): FacetMoveSide {
  const names: (keyof FacetMoveSide)[] = [
    'exportDumpPage', 'exportDumpChanges', 'endDumpCapture', 'stageDumpPage', 'stageDumpChanges',
    'commitStagedDumpChecked', 'discardStagedDump', 'wipeCarried', 'keptCopy', 'releaseKeptCopy',
    'loadMarker', 'moveCheck', 'fixScopeTypeReply', 'fixScopeParentReply',
  ];
  return Object.fromEntries(
    names.map((n) => [n, (...args: unknown[]) => (stub[n] as (...a: unknown[]) => unknown)(...args)]),
  ) as unknown as FacetMoveSide;
}
