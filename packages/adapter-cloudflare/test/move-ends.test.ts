/**
 * What the two stores of a moved app are told once its move has ended. The one the app is routed to takes writes, and
 * the other takes none; both are what the route says, whatever the move's own steps answered. A store held still for
 * a move takes no other load and does no work of its own, and is held by what it keeps, not by what it remembers.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isScopeMovedRefusal, isScopeMovingRefusal, principalId, substratError, type CapabilityId, type PrincipalId } from '@substrat-run/contracts';
import { SCOPE_COPY_LEASE_MS, ulid } from '@substrat-run/kernel';
import { moveWorld, type MoveWorld, type Node, type Script } from './move-window-fixture.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld(); });
afterEach(() => { delete w.steps.before; delete w.steps.after; w.older.clear(); });
afterAll(() => w.close());

/** Runs `act` once, when script A has answered the step that seals it. */
const onceSealed = (n: Node, act: () => Promise<void>) => {
  w.steps.after = async ({ s, act: verb }) => {
    if (s !== n.s || verb !== 'seal') return;
    delete w.steps.after;
    await act();
  };
};
const enter = (n: Node, ref: string) => w.hostAt(ref).getScope(n.owner, n.t, n.s);
/** What the app answers a call that reaches `ref`'s copy: null where it was taken. */
const answerIn = async (n: Node, ref: string, call: 'save' | 'list'): Promise<unknown> => {
  try {
    await (await enter(n, ref)).invoke(`mwnote/${call}`, (call === 'save' ? { body: `stray-${ulid()}` } : undefined) as never);
    return null;
  } catch (e) {
    return e;
  }
};
const moved = async () => {
  const n = await w.install(await w.publish(['A'], 'B'), 'own script');
  const old = await w.refOf(n);
  const answer = await w.adopt(n);
  expect(answer.status, answer.text).toBe(200);
  return { n, old };
};
/** Nothing of the object's memory is left: the next call starts it again from what it keeps. */
const restart = (n: Node, script: Script) =>
  runInDurableObject(w.objectOf(n, script), (_i, state) => state.abort('restart')).catch(() => undefined);

describe('a move whose bind did not land lets its source take writes', () => {
  it('though the clean-up settled the move while another one is going to the same script', async () => {
    const a = await w.publish(['A'], 'B');
    const n = await w.install(a, 'own script');
    onceSealed(n, async () => {
      await w.dir.admin.recordScopeScriptCopy(w.staff, n.t, n.s, a.live, ulid(), { role: 'destination', leaseMs: 3 * SCOPE_COPY_LEASE_MS });
      await w.sweepExpired();
    });
    const answer = await w.adopt(n);
    expect(answer.status, answer.text).toBe(412);
    await w.save(n, 'after');
    expect(await w.seen(n), await w.account(n)).toEqual(['first', 'after']);
  });

  it('once no bind that gave no answer can land any more', async () => {
    const flipMs = 300;
    const quick = await moveWorld({ moveSealTimes: { sealMs: 5_000, flipMs } });
    try {
      const n = await quick.install(await quick.publish(['A'], 'B'), 'own script');
      quick.dir.admin.bindScopeVersion = async () => { throw new Error('the directory gave no answer'); };
      let sealing = 0;
      let released = 0;
      quick.steps.before = async ({ s, script, act }) => {
        if (s !== n.s) return;
        if (act === 'hold') sealing = Date.now();
        if (act === 'release' && script === 'A') released = Date.now();
      };
      expect((await quick.adopt(n)).status).toBe(500);
      expect(released - sealing).toBeGreaterThanOrEqual(flipMs - 50);
      await quick.save(n, 'after');
    } finally {
      await quick.close();
    }
  });
});

describe('a bind to a new version that gave no answer keeps its copy until it can no longer land', () => {
  it.each<[string, Script[]]>([['with both stores held', []], ['with neither held', ['A', 'B']]])('%s', async (_what, older) => {
    const flipMs = 300;
    const quick = await moveWorld({ moveSealTimes: { sealMs: 5_000, flipMs } });
    try {
      older.forEach((script) => quick.older.add(script));
      const a = await quick.publish(['A', 'B'], 'B');
      const n = await quick.install(a, 'own script', older.includes('B') ? 'preview' : 'install');
      quick.dir.admin.bindScopeVersion = async () => { throw new Error('the directory gave no answer'); };
      let sealing = 0;
      let wiped = 0;
      quick.steps.before = async ({ s, script, act, path }) => {
        if (s !== n.s || script !== 'B') return;
        if (act === 'hold') sealing = Date.now();
        if (path === '/internal/wipe-carried') wiped = Date.now();
      };
      expect((await quick.bind(n, a.versions[1]!)).status).toBe(500);
      expect(sealing).toBeGreaterThan(0);
      expect(wiped - sealing).toBeGreaterThanOrEqual(flipMs - 50);
      expect(await quick.heldIn(n, 'B')).toEqual([]);
      await quick.save(n, 'after');
    } finally {
      await quick.close();
    }
  });
});

it('a copy that is served by the time its move gives it up keeps what was saved there', async () => {
  const a = await w.publish(['A', 'B'], 'B');
  const n = await w.install(a, 'own script');
  const { admin } = w.dir;
  const bind = admin.bindScopeVersion.bind(admin);
  const refused = vi.spyOn(admin, 'bindScopeVersion').mockRejectedValueOnce(substratError('precondition_failed', 'scope binding changed; reload the scope and retry'));
  let wiped = false;
  w.steps.before = async ({ path, script, s }) => {
    if (s !== n.s || script !== 'B' || path !== '/internal/wipe-carried') return;
    delete w.steps.before;
    wiped = true;
    // Routed there by hand after the move had read the route for the last time.
    await bind(w.staff, n.t, n.s, a.versions[1]!);
    await w.wake(n, 'B');
    await w.save(n, 'after');
  };
  expect((await w.bind(n, a.versions[1]!)).status).toBe(412);
  refused.mockRestore();
  expect([wiped, await w.seen(n)], await w.account(n)).toEqual([true, ['first', 'after']]);
});

describe('the store a move left', () => {
  it.each<[string, number, unknown[]]>([
    ['is told so again when it did not answer', 1, []],
    ['and staff are told when it never does', Infinity, [expect.stringContaining('source-not-left')]],
  ])('%s', async (_what, failures, told) => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const old = await w.refOf(n);
    let failed = 0;
    w.steps.before = async ({ s, act }) => {
      if (s === n.s && act === 'leave' && failed++ < failures) throw new Error('the script did not answer');
    };
    expect((await w.adopt(n)).status).toBe(200);
    delete w.steps.before;
    const refused = await answerIn(n, old, 'save');
    expect((failures === 1 ? isScopeMovedRefusal : isScopeMovingRefusal)(refused), String(refused)).toBe(true);
    expect(await w.told(n)).toEqual(told);
  });

  it('tells who writes beside it that the app is served elsewhere, before its clean-up and after, and the copy that is served does not', async () => {
    const { n, old } = await moved();
    const asked = (ref: string) => w.hostAt(ref).refuseUnlessServed(n.s).then(() => 'served', isScopeMovedRefusal);
    expect([await asked(old), await asked(await w.refOf(n))]).toEqual([true, 'served']);
    await w.sweep();
    expect([await w.heldIn(n, 'A'), await asked(old)]).toEqual([[], true]);
  });

  it('says since when it is shut, over being told again, a restart, a later load and a wipe, and forgets it once it is opened', async () => {
    const { n, old } = await moved();
    const store = w.clientFor(old);
    const since = async () => ((await store.loadMarker(n.s)) as { shutSince?: number | null }).shutSince;
    const first = await since();
    expect(first).toEqual(expect.any(Number));
    expect(first).toBeLessThanOrEqual(Date.now());
    const { left } = (await store.moveSeal(n.s, { act: 'open', moveId: null })) as { left: string };
    await store.moveSeal(n.s, { act: 'leave', moveId: left });
    await restart(n, 'A');
    expect(await since()).toBe(first);

    const [again, loadStamp] = [ulid(), ulid()];
    const { tables } = await w.clientFor(await w.refOf(n)).exportScopeStamped(n.s);
    const load = (stamp: string, awaits?: string) => store.restoreScope(n.t, n.s, tables, { sourceScopeId: n.s, exact: true, loadStamp: stamp, ...(awaits ? { awaits } : {}) });
    await load(loadStamp, again);
    expect(await since()).toBe(first);
    expect(await store.wipeCarriedCopy({ scopeId: n.s, expectLoadStamp: loadStamp, expectAwaits: again, carriedTo: 'elsewhere', at: new Date().toISOString() })).toEqual({ wiped: true });
    await restart(n, 'A');
    expect(await since()).toBe(first);

    const last = ulid();
    await load(ulid(), last);
    await store.moveSeal(n.s, { act: 'open', moveId: last });
    expect(await since()).toBeNull();
    await restart(n, 'A');
    expect(await since()).toBeNull();
  });

  it('keeps that time where it restarts in the middle of a load in pieces, whose first step drops what said it was shut', async () => {
    const { n, old } = await moved();
    const at = (await w.clientFor(old).loadMarker(n.s)) as { shutSince?: number | null };
    const store = w.objectOf(n, 'A') as unknown as {
      stageDumpPage(stageId: string, seq: number, tables: unknown[]): Promise<{ failure?: unknown }>;
      loadStagedStep(stageId: string, dest: string, opts: { sourceScopeId: string }): Promise<{ refused?: unknown; done?: true }>;
    };
    const stageId = ulid();
    expect((await store.stageDumpPage(stageId, 0, (await w.clientFor(await w.refOf(n)).exportScopeStamped(n.s)).tables)).failure).toBeUndefined();
    expect(await store.loadStagedStep(stageId, n.s, { sourceScopeId: n.s })).toMatchObject({ refused: false });
    await restart(n, 'A');
    const kept = await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => [...state.storage.kv.list({ prefix: 'substrat:staged-load' })].map(([key, value]) => [key, typeof value === 'number' ? value : null]));
    expect(kept).toEqual(expect.arrayContaining([['substrat:staged-load', null], ['substrat:staged-load:shut-since', at.shutSince]]));
  });

  it('forgets it too where staff let go of it as a kept copy', async () => {
    const { n, old } = await moved();
    const store = w.clientFor(old);
    expect(await store.wipeCarriedCopy({ scopeId: n.s, expectLoadStamp: 'another', protectIfChanged: true, carriedTo: 'elsewhere', at: new Date().toISOString() })).toEqual({ wiped: false });
    const [mark, at] = [await store.keptCopy(n.s), await store.loadMarker(n.s)];
    if (at === 'unfenced') throw new Error('the store says what it holds');
    expect(at.shutSince).toEqual(expect.any(Number));
    expect(await store.releaseKeptCopy({ scopeId: n.s, revision: at.revision, loadStamp: at.loadStamp, mark: mark! })).toMatchObject({ released: true });
    expect(await store.loadMarker(n.s)).toMatchObject({ shutSince: null });
  });

  it('starts that time as it wakes where it was shut by a version that did not keep it', async () => {
    const { n, old } = await moved();
    await runInDurableObject(w.objectOf(n, 'A'), async (_i, state) => {
      for (const key of (await state.storage.list({ prefix: 'substrat:staged-load:shut' })).keys()) await state.storage.delete(key);
    });
    const from = Date.now();
    await restart(n, 'A');
    expect(((await w.clientFor(old).loadMarker(n.s)) as { shutSince?: number | null }).shutSince).toBeGreaterThanOrEqual(from);
  });

  it('says of a store that is served that it is not shut', async () => {
    const { n } = await moved();
    expect(await w.clientFor(await w.refOf(n)).loadMarker(n.s)).toMatchObject({ shutSince: null });
  });

  it('answers no read either, and does no work of its own', async () => {
    const { n, old } = await moved();
    expect(isScopeMovedRefusal(await answerIn(n, old, 'list'))).toBe(true);
    await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => state.storage.setAlarm(Date.now() + 60_000));
    await runDurableObjectAlarm(w.objectOf(n, 'A'));
    expect(await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => state.storage.getAlarm())).toBeNull();
  });

  it("carries out a person's erasure, also after it restarted and refused to migrate", async () => {
    const { n, old } = await moved();
    // As a script with a migration this copy has not run: its next call would run the pass.
    await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => void state.storage.sql.exec("DELETE FROM _substrat_migrations WHERE module_id = '@test/move-window'"));
    await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => void state.storage.sql.exec('DROP TABLE mw_notes'));
    await restart(n, 'A');
    const again = async () => await (w.objectOf(n, 'A') as unknown as { retryMigrations(): Promise<unknown> }).retryMigrations();
    await expect(again()).rejects.toThrow('no longer the one served');
    expect(await w.clientFor(old).redactSubject(n.s, n.owner)).toMatchObject({ events: expect.any(Number) });
    expect(isScopeMovedRefusal(await answerIn(n, old, 'save'))).toBe(true);
  });

  it('opens by the staff door once the app is routed to it again, and not before', async () => {
    const { n, old } = await moved();
    expect((await w.resolve(n, old)).status).toBe(409);
    expect(isScopeMovedRefusal(await answerIn(n, old, 'save'))).toBe(true);
    await w.dir.admin.setScopeServingRef(w.staff, n.t, n.s, old);
    const opened = await w.resolve(n, old);
    expect(opened.status, opened.text).toBe(200);
    await w.save(n, 'after');
    expect(await w.seen(n)).toEqual(['first', 'after']);
  });

  /** An app moved off script A, whose copy there takes writes, and the way back. */
  const away = {
    'a bind': async () => {
      const a = await w.publish(['A', 'B'], 'B');
      const n = await w.install(a, 'own script');
      const old = await w.refOf(n);
      // The clean-up that runs with a bind did not reach the script, so the copy is there still.
      w.steps.before = async ({ s, script, path }) => {
        if (s === n.s && script === 'A' && path === '/internal/wipe-carried') throw new Error('the script did not answer');
      };
      expect((await w.bind(n, a.versions[1]!)).status).toBe(200);
      delete w.steps.before;
      return { n, old, back: () => w.bind(n, a.versions[0]!) };
    },
    'a rebind': async () => {
      const [from, to] = [await w.publish(['A'], 'A'), await w.publish(['B'], 'B')];
      const n = await w.install(from, 'live');
      expect((await w.rebind(n, to)).status).toBe(200);
      return { n, old: from.live, back: () => w.rebind(n, from) };
    },
  };
  it.each(Object.entries(away))('is not loaded over by %s back when it takes a write right after it was read', async (_what, leave) => {
    w.older.add('A');
    const { n, old, back } = await leave();
    let wrote = false;
    w.steps.after = async ({ s, script, path }) => {
      if (s !== n.s || script !== 'A' || path !== '/internal/load-marker' || wrote) return;
      wrote = true;
      expect(await answerIn(n, old, 'save')).toBeNull();
    };
    const answer = await back();
    expect([answer.status >= 400, wrote], answer.text).toEqual([true, true]);
    expect(await w.heldIn(n, 'A')).toEqual(['first', expect.stringContaining('stray')]);
    expect(await w.seen(n)).toEqual(['first']);
  });
});

describe('a store held still for a move', () => {
  it('takes no other load, at either end, and its own work waits for the move', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const [old, live] = [await w.refOf(n), (await w.dir.admin.verticalServing(w.staff, (await w.recordOf(n)).vertical!))!.ref];
    const dump = await w.hostAt(old).exportScopeLocal(n.s);
    const answers: unknown[] = [];
    let waits: number | null = null;
    onceSealed(n, async () => {
      for (const ref of [old, live]) answers.push(await w.clientFor(ref).restoreScope(n.t, n.s, dump).then(() => 'loaded', (e: unknown) => String(e)));
      await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => state.storage.setAlarm(Date.now() + 1_000));
      await runDurableObjectAlarm(w.objectOf(n, 'A'));
      waits = await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => state.storage.getAlarm());
    });
    expect((await w.adopt(n)).status).toBe(200);
    expect(answers).toEqual([expect.stringContaining('send it again'), expect.stringContaining('send it again')]);
    expect(waits! - Date.now()).toBeGreaterThan(30_000); // until the seal ends, a minute after it was taken
  });

  it('is still held after it restarted, and not by what a load has replaced since', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    const old = await w.refOf(n);
    const client = w.clientFor(old);
    const at = await client.loadMarker(n.s);
    if (at === 'unfenced') throw new Error('the script answers no marker');
    expect(await client.moveSeal(n.s, { act: 'seal', moveId: 'm1', ms: 60_000, expect: at })).toEqual({ done: true });
    await restart(n, 'A');
    expect(isScopeMovingRefusal(await answerIn(n, old, 'save'))).toBe(true);
    await runInDurableObject(w.objectOf(n, 'A'), (_i, state) => {
      for (const [key, held] of state.storage.kv.list({ prefix: 'substrat:staged-load' })) state.storage.kv.put(key, { ...(held as object), loadStamp: 'an earlier load' });
    });
    await restart(n, 'A');
    expect(await answerIn(n, old, 'save')).toBeNull();
  });
});

describe('what a move could not hold still is on its answer and on the bind in the admin log', () => {
  it.each<[Script, string, 'eligible' | 'retained']>([['A', 'sourceNotSealed', 'eligible'], ['B', 'targetNotHeld', 'retained']])(
    'script %s: %s, and the copy it left is %s while its request has not gone on', async (script, field, state) => {
      w.older.add(script);
      const a = await w.publish(['A', 'B'], 'B');
      // An install goes to no script that would serve its copy before the route names it.
      const n = await w.install(a, 'own script', script === 'B' ? 'preview' : 'install');
      let left: string | undefined;
      w.steps.before = async ({ s }) => {
        if (s !== n.s || left || (await w.recordOf(n)).verticalVersionId !== a.versions[1]) return;
        left = (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).find((c) => c.role === 'source')?.state;
      };
      const answer = await w.bind(n, a.versions[1]!);
      expect(answer.status, answer.text).toBe(200);
      expect(JSON.parse(answer.text)).toMatchObject({ [field]: true });
      expect(left).toBe(state);
      const bound = (await w.dir.admin.auditLog(w.staff, { scopeId: n.s })).filter((e) => e.action === 'bindScopeVersion');
      expect(bound.map((e) => (e.after as Record<string, unknown>)[field])).toContain(true);
    });
});

describe("a host's own doors tell a move's refusal from any other", () => {
  let n: Node;
  let host: ReturnType<MoveWorld['hostAt']>;
  let link: CapabilityId;
  const member: PrincipalId = principalId.parse(ulid());
  beforeAll(async () => {
    n = await w.install(await w.publish(['A'], 'B'), 'own script');
    host = w.hostAt(await w.refOf(n));
    await host.assignScopeRoleBounded(n.t, n.s, n.owner, member, 'boss');
    const minted = await host.mintBecomeCapabilityBounded(n.t, n.s, n.owner, { principal: member, maxUses: 1, label: 'invite' });
    if (!minted.ok) throw new Error('the link was not minted');
    link = minted.minted.id;
  });
  const doors: Record<string, () => Promise<unknown>> = {
    exchangeBecomeLinkById: () => host.exchangeBecomeLinkById(n.t, n.s, link, 'invite'),
    revokeScopeRolesBounded: () => host.revokeScopeRolesBounded(n.t, n.s, n.owner, member),
    assignScopeRoleBounded: () => host.assignScopeRoleBounded(n.t, n.s, n.owner, principalId.parse(ulid()), 'boss'),
    mintBecomeCapabilityBounded: () => host.mintBecomeCapabilityBounded(n.t, n.s, n.owner, { principal: member, maxUses: 1 }),
    invoke: async () => (await host.getScope(n.owner, n.t, n.s)).invoke('mwnote/save', { body: 'stray' } as never),
  };
  it.each<[string, 'seal' | 'leave', (err: unknown) => boolean]>([
    ['while the scope moves', 'seal', isScopeMovingRefusal],
    ['once it has moved', 'leave', isScopeMovedRefusal],
  ])('%s', async (_what, act, told) => {
    const client = w.clientFor(await w.refOf(n));
    const at = await client.loadMarker(n.s);
    if (at === 'unfenced') throw new Error('the script answers no marker');
    // Taken again for the same move, so either case runs alone.
    expect(await client.moveSeal(n.s, { act: 'seal', moveId: 'm1', ms: 60_000, expect: at })).toEqual({ done: true });
    if (act === 'leave') expect(await client.moveSeal(n.s, { act, moveId: 'm1' })).toMatchObject({ done: true });
    const answers = Object.fromEntries(await Promise.all(Object.entries(doors).map(async ([door, call]) =>
      [door, await call().then(() => 'taken', (e: unknown) => (told(e) ? 'told' : String(e)))])));
    expect(answers).toEqual(Object.fromEntries(Object.keys(doors).map((door) => [door, 'told'])));
  });
});
