/**
 * A store that holds a move's load and is not served yet (`MoveAwaits`). It answers as a store the app was moved off: no
 * call of the app, no schedule, no role taken away. It ends when the platform opens it by the move's name, and not by a
 * clock. What the platform itself does to a copy goes on.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isScopeMovedRefusal } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { moveWorld, type MoveWorld, type Node } from './move-window-fixture.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld(); });
afterAll(() => w.close());

/** An install served from script A, and its copy in B, loaded for the move `m` and not served. */
const loaded = async () => {
  const a = await w.publish(['A'], 'B');
  const n = await w.install(a, 'own script');
  const [from, to] = [w.clientFor(await w.refOf(n)), w.clientFor(a.live)];
  const load = async (moveId: string | undefined, expect?: Awaited<ReturnType<typeof to.loadMarker>>) => {
    const loadStamp = ulid();
    const { tables } = await from.exportScopeStamped(n.s);
    await to.restoreScope(n.t, n.s, tables, {
      sourceScopeId: n.s, exact: true, loadStamp, ...(moveId ? { awaits: moveId } : {}), ...(expect && expect !== 'unfenced' ? { expect } : {}),
    });
    return loadStamp;
  };
  const m = ulid();
  const stamp = await load(m);
  return { n, a, to, m, stamp, load, app: () => w.hostAt(a.live).getScope(n.owner, n.t, n.s) };
};
const refusal = async (call: Promise<unknown>) => call.then(() => 'taken', (e: unknown) => (isScopeMovedRefusal(e) ? 'moved' : e));
const restart = (n: Node) => runInDurableObject(w.objectOf(n, 'B'), (_i, state) => state.abort('restart')).catch(() => undefined);

describe('a store nobody is served from yet', () => {
  it('takes no call of the app, also after a restart, until it is opened by the name of its move', async () => {
    const { n, a, to, m, app } = await loaded();
    const calls = async () => [
      await refusal((await app()).invoke('mwnote/save', { body: 'stray' } as never)),
      await refusal((await app()).invoke('mwnote/list')),
      await refusal(w.hostAt(a.live).refuseUnlessServed(n.s)),
      await refusal((w.hostAt(a.live) as unknown as { revokeScopeRolesBounded(...a: unknown[]): Promise<unknown> }).revokeScopeRolesBounded(n.t, n.s, n.owner, n.owner)),
    ];
    expect(await calls()).toEqual(['moved', 'moved', 'moved', 'moved']);
    await restart(n);
    expect(await calls()).toEqual(['moved', 'moved', 'moved', 'moved']);
    expect(await to.moveSeal(n.s, { act: 'open', moveId: null })).toEqual({ refused: 'changed', left: m });
    expect(await to.moveSeal(n.s, { act: 'release', moveId: m })).toEqual({ refused: 'changed' });
    expect(await to.moveSeal(n.s, { act: 'open', moveId: ulid() })).toMatchObject({ refused: 'changed' });
    expect(await calls()).toEqual(['moved', 'moved', 'moved', 'moved']);
    expect(await w.heldIn(n, 'B')).toEqual(['first']);

    expect(await to.moveSeal(n.s, { act: 'open', moveId: m })).toEqual({ done: true });
    await (await app()).invoke('mwnote/save', { body: 'after' } as never);
    expect(await w.heldIn(n, 'B')).toEqual(['first', 'after']);
  });

  it('does none of the scope’s work, and says so to a sweeper', async () => {
    const { n, to, m } = await loaded();
    const object = w.objectOf(n, 'B');
    const held = () => (object as unknown as { lifecycle(background: true): Promise<{ keptCopy: boolean }> }).lifecycle(true);
    await runInDurableObject(object, (_i, state) => state.storage.setAlarm(Date.now() + 60_000));
    await runDurableObjectAlarm(object);
    expect([await runInDurableObject(object, (_i, state) => state.storage.getAlarm()), (await held()).keptCopy]).toEqual([null, true]);
    const armed: unknown[] = [];
    await runInDurableObject(object, (_i, state) => { state.storage.setAlarm = async (at) => void armed.push(at); });
    await to.moveSeal(n.s, { act: 'open', moveId: m });
    expect([armed.length, (await held()).keptCopy]).toEqual([1, false]);
  });

  it('names no request left for the platform, by any read of them, until it is opened', async () => {
    const { n, to, m } = await loaded();
    type Reads = { pendingPlatformRequests(): unknown; pendingPlatformRequestPage(after: null): unknown; pendingPlatformRequestById(id: string): unknown };
    const reads = () => runInDurableObject(w.objectOf(n, 'B'), async (o) => {
      const at = o as unknown as Reads;
      return Promise.all([() => at.pendingPlatformRequests(), () => at.pendingPlatformRequestPage(null), () => at.pendingPlatformRequestById(ulid())].map((read) => refusal((async () => read())())));
    });
    expect(await reads()).toEqual(['moved', 'moved', 'moved']);
    await to.moveSeal(n.s, { act: 'open', moveId: m });
    expect(await reads()).toEqual(['taken', 'taken', 'taken']);
  });

  it('is the source of no move', async () => {
    const { n, to } = await loaded();
    const at = await to.loadMarker(n.s);
    expect(await to.moveSeal(n.s, { act: 'seal', moveId: ulid(), ms: 60_000, expect: at as never })).toEqual({ refused: 'changed' });
  });

  it("is rid of a person's data as any copy is, and stays shut", async () => {
    const { n, to, app } = await loaded();
    await restart(n);
    expect(await to.redactSubject(n.s, n.owner)).toMatchObject({ events: expect.any(Number) });
    expect(await refusal((await app()).invoke('mwnote/list'))).toBe('moved');
  });

  it('is wiped as its move’s copy while it is shut, and never once it was opened', async () => {
    const [shut, served] = [await loaded(), await loaded()];
    await served.to.moveSeal(served.n.s, { act: 'open', moveId: served.m });
    await (await served.app()).invoke('mwnote/save', { body: 'after' } as never);
    const wipe = ({ to, n, m, stamp }: typeof shut) =>
      to.wipeCarriedCopy({ scopeId: n.s, expectLoadStamp: stamp, expectAwaits: m, carriedTo: 'elsewhere', at: new Date().toISOString() });
    expect([await wipe(shut), await wipe(served)]).toEqual([{ wiped: true }, { wiped: false }]);
    expect([await w.heldIn(shut.n, 'B'), await w.heldIn(served.n, 'B')]).toEqual([[], ['first', 'after']]);
    expect([await shut.to.loadMarker(shut.n.s), await served.to.keptCopy(served.n.s)]).toEqual([expect.objectContaining({ awaits: null }), null]);
  });

  it('is not emptied by a wipe that comes after the time it names, which leaves no mark either, and is by one in time', async () => {
    const { n, to, m, stamp } = await loaded();
    const wipe = (ms: number, more: object = {}) =>
      to.wipeCarriedCopy({ scopeId: n.s, expectLoadStamp: stamp, notAfter: new Date(Date.now() + ms).toISOString(), carriedTo: 'elsewhere', at: new Date().toISOString(), ...more });
    const before = await to.loadMarker(n.s);
    await expect(wipe(-1, { expectAwaits: m })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('came too late') });
    // Nor is a copy that changed marked as kept by it, or one of a preview as a copy.
    await expect(wipe(-1, { expectRevision: 'another', protectIfChanged: true, markCopy: { kind: 'preview', forkedFrom: null } })).rejects.toMatchObject({ status: 400 });
    expect([await w.heldIn(n, 'B'), await to.loadMarker(n.s), await to.keptCopy(n.s)]).toEqual([['first'], before, null]);
    expect([await wipe(60_000, { expectAwaits: m }), await w.heldIn(n, 'B')]).toEqual([{ wiped: true }, []]);
  });

  it('is not emptied by the clean-up of its move where it is opened right before', async () => {
    const { n, a, to, m, stamp } = await loaded();
    for (const [ref, role] of [[await w.refOf(n), 'source'], [a.live, 'destination']] as const) {
      await w.dir.admin.recordScopeScriptCopy(w.staff, n.t, n.s, ref, m, { role, ...(role === 'destination' ? { loadStamp: stamp } : {}) });
    }
    w.steps.before = async ({ s, script, path }) => {
      if (s !== n.s || script !== 'B' || path !== '/internal/wipe-carried') return;
      delete w.steps.before;
      await to.moveSeal(n.s, { act: 'open', moveId: m });
    };
    await w.sweepExpired();
    expect([w.steps.before, await w.heldIn(n, 'B')]).toEqual([undefined, ['first']]);
  });

  it('has its mark as kept taken off as it is opened, where it asks for that itself', async () => {
    const { n, a, to } = await loaded();
    expect(await to.wipeCarriedCopy({ scopeId: n.s, expectLoadStamp: 'another', protectIfChanged: true, carriedTo: 'elsewhere', at: new Date().toISOString() })).toEqual({ wiped: false });
    await w.dir.admin.setScopeServingRef(w.staff, n.t, n.s, a.live);
    await runInDurableObject(w.objectOf(n, 'B'), (_i, state) => state.storage.setAlarm(Date.now() + 60_000));
    await w.wake(n, 'B');
    expect([await to.keptCopy(n.s), await w.seen(n)]).toEqual([null, ['first']]);
  });

  it('takes the next move’s load while it is shut, and not one that read it before it was opened', async () => {
    const { n, to, m, load, app } = await loaded();
    const read = await to.loadMarker(n.s);
    expect(read).toMatchObject({ awaits: m });
    await to.moveSeal(n.s, { act: 'open', moveId: m });
    await expect(load(ulid(), read)).rejects.toMatchObject({ status: 412 });
    expect(await refusal((await app()).invoke('mwnote/list'))).toBe('taken');

    const next = ulid();
    await load(next, await to.loadMarker(n.s));
    const again = await to.loadMarker(n.s);
    expect(again).toMatchObject({ awaits: next });
    await load(undefined, again); // a restore of no move: served as it is
    expect([await to.loadMarker(n.s), await refusal((await app()).invoke('mwnote/list'))]).toEqual([expect.objectContaining({ awaits: null }), 'taken']);
  });
});
