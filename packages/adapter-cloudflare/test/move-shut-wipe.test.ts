/**
 * A copy a move loaded, and that the app is not served from once that move has ended, asks to be opened and is emptied
 * instead. Never while the move may still change the route, and never one the app is served from.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ControlPlaneError } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { moveWorld, type MoveWorld, type Node } from './move-window-fixture.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld(); });
afterEach(() => { vi.restoreAllMocks(); delete w.steps.before; delete w.steps.after; });
afterAll(() => w.close());

const install = async () => w.install(await w.publish(['A'], 'B'), 'own script');
/** The entries of the script the app was to move to: its state and its move. */
const targets = async (n: Node) =>
  (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).filter((c) => c.role === 'destination').map(({ state, moveId }) => ({ state, moveId }));
/** A move that loaded its target and whose bind was refused. */
const unserved = async () => {
  const n = await install();
  vi.spyOn(w.dir.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
  expect((await w.adopt(n)).status).toBe(412);
  expect([await w.heldIn(n, 'B'), (await targets(n)).map((c) => c.state)]).toEqual([['first'], ['retained']]);
  return n;
};
/** A later move took the app on from the script it was to go to, without its data. */
const leftSince = async (n: Node) => {
  const at = (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).find((c) => c.role === 'destination')!.scriptRef;
  const later = ulid();
  await w.dir.admin.recordScopeScriptCopy(w.staff, n.t, n.s, at, later, { role: 'source' });
  await w.dir.admin.settleScopeScriptCopy(w.staff, n.t, n.s, at, later, 'retained');
};
/** The app runs on from where it was, and can be moved there again with every note. */
const movesThere = async (n: Node) => {
  await w.save(n, 'late');
  const moved = await w.adopt(n);
  expect(moved.status, moved.text).toBe(200);
  expect(await w.seen(n), await w.account(n)).toEqual(['first', 'late']);
};

describe('a copy the app is not served from, whose move has ended', () => {
  it('is emptied when it asks, asks no more, and can be loaded again', async () => {
    const n = await unserved();
    expect(await w.wake(n, 'B')).toHaveLength(1);
    expect([await w.heldIn(n, 'B'), (await targets(n)).map((c) => c.state)]).toEqual([[], ['done']]);
    expect(await w.wake(n, 'B')).toEqual([]);
    await movesThere(n);
  });

  it('loses the mark of its move first, so no bind of that move lands over it', async () => {
    const n = await unserved();
    const moveId = (await targets(n))[0]!.moveId;
    const others = () => w.dir.admin.markScopeMove!(w.staff, n.t, n.s, ulid());
    expect(await w.dir.admin.markScopeMove!(w.staff, n.t, n.s, moveId)).toHaveProperty('mark');
    expect(await others()).toEqual({ refused: 'moving' });
    let atWipe: unknown;
    w.steps.before = async ({ s, script, path }) => { if (s === n.s && script === 'B' && path === '/internal/wipe-carried') atWipe = await others(); };
    await w.wake(n, 'B');
    expect([atWipe, await w.heldIn(n, 'B')]).toEqual([{ mark: expect.any(String) }, []]);
  });

  it('asks again where the script did not answer', async () => {
    const n = await unserved();
    w.steps.before = async ({ s, script, path }) => { if (s === n.s && script === 'B' && path === '/internal/wipe-carried') throw new Error('the script did not answer'); };
    await w.wake(n, 'B').catch(() => undefined);
    expect(await w.heldIn(n, 'B')).toEqual(['first']);
    delete w.steps.before;
    await w.wake(n, 'B');
    expect(await w.heldIn(n, 'B')).toEqual([]);
  });

  it('stays where a later move names its script as the one it took the app from: it was the served copy', async () => {
    const n = await unserved();
    await leftSince(n);
    for (let asks = 0; asks < 2; asks++) expect(await w.wake(n, 'B')).toHaveLength(1);
    expect([await w.heldIn(n, 'B'), await w.told(n)]).toEqual([['first'], [expect.stringMatching(/^left-unopened: .*may be the only copy/)]]);
  });
});

describe('a copy whose move has not ended', () => {
  it('stays where its load got no answer, and keeps the mark of its move, until the lease is over', async () => {
    const n = await install();
    w.steps.after = async ({ s, script, path }) => { if (s === n.s && script === 'B' && path.startsWith('/internal/restore')) throw new Error('no answer'); };
    expect((await w.adopt(n)).status).toBeGreaterThanOrEqual(500);
    delete w.steps.after;
    await w.dir.admin.markScopeMove!(w.staff, n.t, n.s, (await targets(n))[0]!.moveId);
    await w.wake(n, 'B');
    expect([await w.heldIn(n, 'B'), (await targets(n)).map((c) => c.state)]).toEqual([['first'], ['pending']]);
    expect(await w.dir.admin.markScopeMove!(w.staff, n.t, n.s, ulid())).toEqual({ refused: 'moving' });
    await w.sweepExpired();
    expect(await w.heldIn(n, 'B')).toEqual([]);
  });

  it('stays once the lease is over too where a later move names its script as the one it took the app from', async () => {
    const n = await install();
    w.steps.after = async ({ s, script, path }) => { if (s === n.s && script === 'B' && path.startsWith('/internal/restore')) throw new Error('no answer'); };
    expect((await w.adopt(n)).status).toBeGreaterThanOrEqual(500);
    delete w.steps.after;
    await leftSince(n);
    await w.sweepExpired();
    expect([await w.heldIn(n, 'B'), (await targets(n)).map((c) => c.state)]).toEqual([['first'], ['retained']]);
  });

  it('stays where it is the load of a second move, whatever became of the first', async () => {
    const n = await unserved();
    let asked = false;
    w.steps.after = async ({ s, script, path }) => {
      if (s !== n.s || script !== 'B' || !path.startsWith('/internal/restore')) return;
      delete w.steps.after;
      asked = (await w.wake(n, 'B')).length === 1;
    };
    await movesThere(n);
    expect(asked).toBe(true);
  });
});

describe('the old copy of a moved app, loaded since by a move back that did not land', () => {
  /** Moved from A to B, and loaded in A again by `back`. */
  const loadedBack = async (back: (n: Node, from: Awaited<ReturnType<MoveWorld['publish']>>) => Promise<unknown>) => {
    const [from, to] = [await w.publish(['A'], 'A'), await w.publish(['B'], 'B')];
    const n = await w.install(from, 'live');
    expect((await w.rebind(n, to)).status).toBe(200);
    await back(n, from);
    expect(await w.heldIn(n, 'A')).toEqual(['first']);
    return n;
  };
  const sources = async (n: Node) => (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s }))
    .filter((c) => c.role === 'source' && c.loadStamp !== null).map((c) => c.state);

  it('is emptied by the clean-up once that move has ended, and its entry ends in the next pass', async () => {
    const n = await loadedBack(async (n, from) => {
      vi.spyOn(w.dir.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
      expect((await w.rebind(n, from)).status).toBe(412);
    });
    await w.sweep();
    expect([await w.heldIn(n, 'A'), await sources(n)]).toEqual([[], ['eligible']]);
    await w.sweep();
    expect([await sources(n), await w.told(n)]).toEqual([['done'], []]);
    expect(await w.seen(n), await w.account(n)).toEqual(['first']);
  });

  it('stays while that move may still land', async () => {
    const n = await loadedBack(async (n, from) => {
      w.steps.after = async ({ s, script, path }) => { if (s === n.s && script === 'A' && path.startsWith('/internal/restore')) throw new Error('no answer'); };
      expect((await w.rebind(n, from)).status).toBeGreaterThanOrEqual(500);
      delete w.steps.after;
    });
    await w.sweep();
    expect([await w.heldIn(n, 'A'), await sources(n)]).toEqual([['first'], ['eligible']]);
  });

  it('stays, and staff are told once, where the directory knows no such move', async () => {
    const n = await loadedBack(async (n, from) => {
      const a = w.clientFor(from.live);
      const at = await a.loadMarker(n.s);
      await a.restoreScope(n.t, n.s, await w.clientFor(await w.refOf(n)).exportScope(n.s), {
        sourceScopeId: n.s, exact: true, loadStamp: ulid(), awaits: ulid(), ...(at !== 'unfenced' ? { expect: at } : {}),
      });
    });
    await w.sweep();
    await w.sweep();
    expect([await w.heldIn(n, 'A'), await sources(n)]).toEqual([['first'], ['eligible']]);
    expect(await w.told(n)).toEqual([expect.stringMatching(/^load-not-known: .*no record of/)]);
  });
});
