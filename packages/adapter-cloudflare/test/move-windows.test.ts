/**
 * An app moved to another script is served from a copy that holds what its source confirmed, whatever runs between two
 * of the move's steps. While the route changes the source answers reads and refuses writes, in words that say to send
 * them again; after it, the old copy takes none. A move that ends early or dies leaves the app as it was, writable.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isScopeMovedRefusal, isScopeMovingRefusal } from '@substrat-run/contracts';
import { MOVE_SEAL_TIMES } from '@substrat-run/control-plane-api';
import { moveWorld, type MoveWorld, type Node } from './move-window-fixture.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld(); });
afterEach(() => { delete w.steps.before; delete w.steps.after; w.older.clear(); });
afterAll(() => w.close());

/** Runs `act` once, when the source (script A) of the move under way has answered the step that reads it last. */
const atLastRead = (n: Node, act: () => Promise<void>) => {
  let asked = false;
  w.steps.after = async ({ path, script, s, act: verb }) => {
    if (s !== n.s || script !== 'A') return;
    // A script that cannot seal is read once more after it said so.
    if (verb === 'seal') asked = true;
    if (!asked || (w.older.has('A') && path !== '/internal/load-marker')) return;
    delete w.steps.after;
    await act();
  };
};
/** Saves a note then. What the app answered: nothing where it confirmed the note, else its refusal. */
const saveAtLastRead = (n: Node) => {
  const confirmed: string[] = [];
  const at: { refusal?: unknown; read?: string[] | string; ran: boolean } = { ran: false };
  atLastRead(n, async () => {
    at.ran = true;
    await w.save(n, 'late').then(() => confirmed.push('late'), (e: unknown) => (at.refusal = e));
    at.read = await w.seen(n);
  });
  return { confirmed, at };
};
/** The write a request still routed to `script` makes: null where it was taken. */
const saveIn = async (n: Node, ref: string, body: string): Promise<unknown> => {
  try {
    await (await w.hostAt(ref).getScope(n.owner, n.t, n.s)).invoke('mwnote/save', { body } as never);
    return null;
  } catch (e) {
    return e;
  }
};

describe('an app moved to another script serves every note it confirmed', () => {
  it('refuses a note while its route changes, answers reads, and takes the same note when it is sent again', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const { confirmed, at } = saveAtLastRead(n);
    const moved = await w.adopt(n);
    expect(moved.status, moved.text).toBe(200);
    expect(isScopeMovingRefusal(at.refusal), String(at.refusal)).toBe(true);
    expect([confirmed, at.read]).toEqual([[], ['first']]);
    await w.save(n, 'late');
    await w.sweep();
    expect(await w.seen(n), await w.account(n)).toEqual(['first', 'late']);
  });

  it('with the note saved before the move', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    await w.save(n, 'late');
    expect((await w.adopt(n)).status).toBe(200);
    await w.sweep();
    expect(await w.seen(n), await w.account(n)).toEqual(['first', 'late']);
  });

  it('copies again a source that was written to before it was sealed', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    w.steps.before = async ({ s, act }) => {
      if (s !== n.s || act !== 'seal') return;
      delete w.steps.before;
      await w.save(n, 'late');
    };
    expect((await w.adopt(n)).status).toBe(200);
    expect(await w.seen(n), await w.account(n)).toEqual(['first', 'late']);
  });

  it('leaves its source to the clean-up when its request died right after the bind, and moves back with every note', async () => {
    const a = await w.publish(['A', 'B'], 'B');
    const n = await w.install(a, 'own script');
    const old = await w.refOf(n);
    let died!: () => void;
    const dead = new Promise<void>((resolve) => (died = resolve));
    w.steps.before = async ({ s }) => {
      if (s !== n.s || (await w.recordOf(n)).verticalVersionId !== a.versions[1]) return;
      died();
      return new Promise<never>(() => {}); // nothing of the request runs after its bind
    };
    void w.bind(n, a.versions[1]!);
    await dead;
    delete w.steps.before;
    expect(await saveIn(n, old, 'stray')).toMatchObject({ message: expect.stringContaining('send it again') });
    await w.save(n, 'late');
    expect(await w.sweep()).toMatchObject({ failed: 0 });
    expect([await w.heldIn(n, 'A'), await w.told(n)]).toEqual([[], []]);
    expect((await w.bind(n, a.versions[0]!)).status).toBe(200);
    expect([await w.refOf(n), await w.seen(n)]).toEqual([old, ['first', 'late']]);
  });

  it('takes no note in the old copy after the move, before its clean-up has run and after', async () => {
    const a = await w.publish(['A'], 'B');
    const n = await w.install(a, 'own script');
    const old = await w.refOf(n);
    expect((await w.adopt(n)).status).toBe(200);
    expect(await w.heldIn(n, 'A')).toEqual(['first']); // not cleaned up yet
    expect(isScopeMovedRefusal(await saveIn(n, old, 'stray'))).toBe(true);
    await w.sweep();
    expect(isScopeMovedRefusal(await saveIn(n, old, 'stray'))).toBe(true);
    expect([await w.seen(n), await w.heldIn(n, 'A')]).toEqual([['first'], []]);
  });

  it("carries out a person's erasure in a copy the app was moved off", async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const old = w.clientFor(await w.refOf(n));
    expect((await w.adopt(n)).status).toBe(200);
    expect(await old.redactSubject(n.s, n.owner)).toMatchObject({ events: expect.any(Number) });
  });

  it('names in its answer a source that cannot be sealed, and tells staff of a note only the old copy took', async () => {
    w.older.add('A');
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const { confirmed } = saveAtLastRead(n);
    const moved = await w.adopt(n);
    expect(JSON.parse(moved.text)).toMatchObject({ sourceNotSealed: true });
    await w.sweep();
    expect(confirmed).toEqual(['late']);
    expect(await w.heldIn(n, 'A')).toEqual(['first', 'late']);
    expect(await w.told(n)).toEqual([expect.stringContaining('source-copy-kept')]);
  });
});

describe('an app moved and moved back holds every note it confirmed in one copy or the other', () => {
  const thereAndBack = async (between: () => Promise<unknown>) => {
    const [from, to] = [await w.publish(['A'], 'A'), await w.publish(['B'], 'B')];
    const n = await w.install(from, 'live');
    const { confirmed, at } = saveAtLastRead(n);
    expect((await w.rebind(n, to)).status).toBe(200);
    expect(at.ran).toBe(true);
    await between();
    const back = await w.rebind(n, from);
    await w.sweep();
    const held = [...new Set([...await w.heldIn(n, 'A'), ...await w.heldIn(n, 'B')])].sort();
    return { back, held, confirmed: ['first', ...confirmed], account: await w.account(n) };
  };

  it('when the clean-up has not run between the two moves', async () => {
    const { back, held, confirmed, account } = await thereAndBack(async () => {});
    expect([back.status, held], account).toEqual([200, confirmed]);
  });

  it('when the clean-up ran between them', async () => {
    const { back, held, confirmed, account } = await thereAndBack(() => w.sweep());
    expect([back.status, held], account).toEqual([200, confirmed]);
  });

  it('refusing to load over a copy that changed after it was left', async () => {
    w.older.add('A');
    const { back, held, confirmed, account } = await thereAndBack(async () => {});
    expect(confirmed).toEqual(['first', 'late']);
    expect([back.status, held], account).toEqual([409, confirmed]);
    expect(back.text).toContain('changed after the scope was moved off it');
  });
});

describe('a move that ends before its route changed leaves the app writable', () => {
  it('at once, when its bind is refused', async () => {
    const a = await w.publish(['A', 'A'], 'B');
    const n = await w.install(a, 'own script');
    // A promote right after the source was sealed: the move was judged against another version.
    atLastRead(n, async () => void await w.dir.admin.setVerticalServing(w.staff, a.app, { ref: a.live, versionId: a.versions[1]!, doClasses: [], migrationTag: 't1' }));
    const moved = await w.adopt(n);
    expect(moved.status, moved.text).toBeGreaterThanOrEqual(400);
    await w.save(n, 'after');
    expect(await w.seen(n), await w.account(n)).toEqual(['first', 'after']);
  });

  it('by itself, when it died right after sealing', async () => {
    const sealMs = 400;
    const quick = await moveWorld({ moveSealTimes: { sealMs, flipMs: 200 } });
    try {
      const n = await quick.install(await quick.publish(['A'], 'B'), 'own script');
      let died!: () => void;
      const dead = new Promise<void>((resolve) => (died = resolve));
      quick.steps.after = ({ s, act }) => {
        if (s !== n.s || act !== 'seal') return Promise.resolve();
        died();
        return new Promise<never>(() => {}); // the request is gone: nothing of it runs after this
      };
      void quick.adopt(n);
      await dead;
      const since = Date.now();
      await expect(quick.save(n, 'too soon')).rejects.toSatisfy(isScopeMovingRefusal);
      await expect.poll(() => quick.save(n, 'after').then(() => true, () => false), { interval: 25, timeout: 5_000 }).toBe(true);
      expect(Date.now() - since).toBeLessThan(sealMs + 2_000);
      expect(await quick.seen(n)).toEqual(['first', 'after']);
    } finally {
      await quick.close();
    }
  });

  it('within a minute, and its route may change for half of it', () => {
    expect(MOVE_SEAL_TIMES).toEqual({ sealMs: 60_000, flipMs: 30_000 });
  });
});
