/**
 * An app that keeps who signs in to it, moved to another script: the directory's mark and ledger, each store's seal and
 * vertical-auth's own `IdentityDO`, as the platform's routes use them together. Everyone signs in where the app is
 * served, whatever the move meets and wherever it dies, and nowhere else once it is over.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { capabilityId, isScopeMovedRefusal, principalId, type PrincipalId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MOVE_SEAL_TIMES } from '@substrat-run/control-plane-api';
import { admitByAddress, MEMBER_INVITE_LABEL } from '@substrat-run/vertical-auth/invite-routes';
import { erasePerson, identityPeopleStore } from '@substrat-run/vertical-auth/people';
import { moveWorld, type MoveWorld, type Node, type Script } from './move-window-fixture.js';

/** A bind that gives no answer is waited for until its time is up, so a test of one shortens that (`flipMs`). */
const times = { ...MOVE_SEAL_TIMES };
let w: MoveWorld;
beforeAll(async () => { w = await moveWorld({ signIn: true, moveSealTimes: times }); });
afterEach(() => {
  Object.assign(times, MOVE_SEAL_TIMES);
  vi.restoreAllMocks();
  delete w.steps.before;
  delete w.steps.after;
  w.older.clear();
  w.withoutCarry.clear();
});
afterAll(() => w.close());

type Going = { n: Node; go: () => Promise<{ status: number; text: string }>; from: string };
/** The two ways a scope is moved, each from script A to script B. */
const MOVERS: [string, () => Promise<Going>][] = [
  ['a move onto a serving script', async () => {
    const n = await w.install(await w.publish(['A'], 'B'), 'own script');
    return { n, go: () => w.adopt(n), from: await w.refOf(n) };
  }],
  ["a bind onto a version's own script", async () => {
    const a = await w.publish(['A', 'B'], 'B');
    const n = await w.install(a, 'own script');
    return { n, go: () => w.bind(n, a.versions[1]!), from: await w.refOf(n) };
  }],
];
const stepOf = (at: { path: string; script: Script; act: string | undefined }): string | undefined => {
  if (at.path === '/internal/move-seal') return `${at.act} ${at.script}`;
  if (at.path.startsWith('/internal/identity-carry/')) return `${at.path.slice('/internal/identity-carry/'.length)} ${at.script}`;
  return at.path.startsWith('/internal/restore') ? `load ${at.script}` : undefined;
};
const marksOf = (n: Node) => runInDurableObject(env.PC_CONTROL_PLANE.get(env.PC_CONTROL_PLANE.idFromName('control-plane')), (_d, state) =>
  state.storage.sql.exec("SELECT token FROM scope_sign_in_detached WHERE scope_id = ? AND version_id = '' AND taint_until > ?", n.s, new Date().toISOString())
    .toArray().map((r) => String(r['token'])));
/** What a mark and a seal do by themselves once their time is over. */
const timePasses = async (n: Node) => {
  await runInDurableObject(env.PC_CONTROL_PLANE.get(env.PC_CONTROL_PLANE.idFromName('control-plane')), (_d, state) =>
    void state.storage.sql.exec("UPDATE scope_sign_in_detached SET taint_until = '2000-01-01T00:00:00.000Z' WHERE scope_id = ? AND version_id = ''", n.s));
  const copies = await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s });
  for (const { scriptRef, moveId } of copies) await w.clientFor(scriptRef).moveSeal(n.s, { act: 'release', moveId });
};
/**
 * Runs `act` once, when `step` of this scope's move has been answered. Of this scope's alone: a request an earlier test
 * left dead has its call tried again once the call's deadline is over, in the middle of whichever test runs then.
 */
const after = (n: Node, step: string, act: () => Promise<unknown>) => {
  w.steps.after = async (at) => {
    if (at.s !== n.s) return;
    if (stepOf(at) !== step) return;
    delete w.steps.after;
    await act();
  };
};
const states = async (n: Node) => (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).map((c) => c.state);

/**
 * What an app writes to its sign-in store while its scope is moved, each made as the app makes it: with vertical-auth's
 * own steps and the worker door's order, on the app at `ref`. `ready` is what is there before the move. A write the app
 * begins in its scope is refused there, so its sign-in store hears nothing and the same call lands once it is sent to
 * where the app is served (`sent again`). One made in the sign-in store alone is answered as made.
 */
type AppWrite = { name: string; made: 'in the scope first' | 'in the sign-in store alone'; ready?: (n: Node, ref: string) => Promise<void>;
  act: (n: Node, ref: string, script: Script) => Promise<unknown>; holds: (n: Node, script: Script) => Promise<boolean> };
const appWrites = (): AppWrite[] => {
  const who = principalId.parse(ulid());
  const refused = (e: unknown): never => { throw e; };
  const binds = async (n: Node, script: Script, sub: string) => (await w.signsIn(n, sub, script)) === who;
  const erase = (n: Node, ref: string, script: Script) => erasePerson({
    store: identityPeopleStore(w.identityAt(script, n.t)),
    seat: async (p: PrincipalId, { remove }) => { for (const role of remove) await w.hostAt(ref).revokeScopeRole(n.s, p, role); },
    unbind: async (p: PrincipalId) => void (await w.identityAt(script, n.t).unbindPrincipal(n.s, p)),
  }, n.s, who);
  const seated = async (n: Node, ref: string) => {
    await w.hostAt(ref).assignScopeRole(n.s, who, 'boss');
    await w.identityAt('A', n.t).bindPersona(n.s, 'sub|member', who);
  };
  return [
    { name: 'a first sign-in', made: 'in the scope first',
      act: async (n, ref, script) => {
        await w.hostAt(ref).assignScopeRole(n.s, who, 'boss', 'person');
        await w.identityAt(script, n.t).bindNewcomer(n.s, 'sub|new', who);
      },
      holds: (n, script) => binds(n, script, 'sub|new') },
    { name: 'an accepted invite', made: 'in the scope first',
      ready: async (n, ref) => {
        await w.hostAt(ref).assignScopeRole(n.s, who, 'boss');
        const link = await w.hostAt(ref).mintBecomeCapabilityBounded(n.t, n.s, n.owner, { principal: who, maxUses: 1, label: MEMBER_INVITE_LABEL });
        if (!link.ok) throw new Error('no link was made');
        await w.identityAt('A', n.t).createInvite(n.s, who, 'boss', 'new@example.test', 'f'.repeat(64), link.minted.id);
      },
      act: async (n, ref, script) => {
        const { principal } = await admitByAddress({
          directory: w.identityAt(script, n.t), exchangeById: (id) => w.hostAt(ref).exchangeBecomeLinkById(n.t, n.s, capabilityId.parse(id), MEMBER_INVITE_LABEL),
        }, n.s, 'sub|new', 'new@example.test');
        if (!principal) refused(new Error('not let in'));
      },
      holds: (n, script) => binds(n, script, 'sub|new') },
    { name: "an owner's claim by address", made: 'in the sign-in store alone',
      ready: async (n) => void (await w.identityAt('A', n.t).setPendingOwner(n.s, who, undefined, 'new@example.test')),
      act: async (n, _ref, script) => expect(await w.identityAt(script, n.t).claimOwnerByAddress(n.s, 'sub|new', 'new@example.test')).toBe(who),
      holds: (n, script) => binds(n, script, 'sub|new') },
    { name: 'a member removed inside the app', made: 'in the scope first', ready: seated,
      act: async (n, ref, script) => {
        await w.hostAt(ref).revokeScopeRolesBounded(n.t, n.s, n.owner, who);
        await w.identityAt(script, n.t).unbindPrincipal(n.s, who);
      },
      holds: async (n, script) => (await w.signsIn(n, 'sub|member', script)) === null },
    { name: 'a person erased', made: 'in the sign-in store alone', ready: seated, act: erase,
      holds: async (n, script) => (await w.signsIn(n, 'sub|member', script)) === null && w.identityAt(script, n.t).personErased(n.s, who) },
  ];
};

describe.each(MOVERS)('%s', (_name, make) => {
  describe.each(appWrites().map((x, i) => [x.name, i] as const))('meets %s', (_write, i) => {
    const served = async (n: Node, write: AppWrite) => write.holds(n, 'B');

    it('between its last look and its bind: refused and made when it is sent again, or brought along', async () => {
      const write = appWrites()[i]!;
      const { n, go, from } = await make();
      await write.ready?.(n, from);
      let said: unknown = 'made';
      after(n, 'look A', async () => { await write.act(n, from, 'A').catch((e: unknown) => { said = e; }); });
      const moved = await go();
      expect(moved.status, moved.text).toBe(200);
      if (write.made === 'in the scope first') {
        expect(String(said)).toMatch(/being moved/i);
        expect(await served(n, write)).toBe(false);
        await write.act(n, await w.refOf(n), 'B');
      } else expect(said).toBe('made');
      expect(await served(n, write)).toBe(true);
      await w.sweep();
      expect([await served(n, write), await w.told(n)]).toEqual([true, []]);
    });

    it('after its bind, by an earlier route: refused and made when it is sent again, or told to staff with the old copy kept', async () => {
      const write = appWrites()[i]!;
      const { n, go, from } = await make();
      await write.ready?.(n, from);
      expect((await go()).status).toBe(200);
      await w.sweep(new Date()); // a pass that comes while such a request still can
      const said = await write.act(n, from, 'A').then(() => 'made', (e: unknown) => e);
      if (write.made === 'in the scope first') {
        expect(String(said)).toContain('send it again');
        await write.act(n, await w.refOf(n), 'B');
        await w.sweep();
        expect([await served(n, write), await w.told(n)]).toEqual([true, []]);
        return;
      }
      if (write.name !== 'a person erased') expect(said).toBe('made');
      await w.sweep();
      expect([await states(n), await w.told(n)]).toEqual([expect.arrayContaining(['kept']), [expect.stringMatching(/^source-copy-kept: /)]]);
      expect(await write.holds(n, 'A'), 'what is kept holds it').toBe(true);
      // What takes access away is made where the app is served as well.
      expect(await served(n, write)).toBe(write.name === 'a person erased');
    });
  });

  it('takes its two locks in one order under one id, looks at both stores under them, and its bind ends the mark', async () => {
    const { n, go } = await make();
    const steps: string[] = [];
    const ids = new Set<string>();
    const { admin } = w.dir;
    const mark = admin.markScopeMove!.bind(admin);
    vi.spyOn(admin, 'markScopeMove').mockImplementation(async (...args) => { steps.push('mark'); ids.add(args[3]); return mark(...args); });
    for (const verb of ['bindScopeVersion', 'setScopeServingRef'] as const) {
      const real = (admin[verb] as (...a: unknown[]) => Promise<unknown>).bind(admin);
      vi.spyOn(admin, verb).mockImplementation((async (...args: unknown[]) => {
        const confirm = (args[4] as { confirmMove?: { moveId: string; marked?: true; notAfter?: string } } | undefined)?.confirmMove;
        expect(confirm).toMatchObject({ marked: true, notAfter: expect.any(String) });
        ids.add(confirm!.moveId);
        expect(await marksOf(n)).toEqual([`move:${confirm!.moveId}`]);
        await real(...args);
        steps.push('bind');
        expect(await marksOf(n)).toEqual([]);
      }) as never);
    }
    w.steps.before = async (at) => { const step = at.s === n.s ? stepOf(at) : undefined; if (step) steps.push(step); };
    const moved = await go();
    expect(moved.status, moved.text).toBe(200);
    const from = steps.indexOf('replace B');
    expect(steps.slice(from, steps.indexOf('bind') + 3)).toEqual(
      ['replace B', 'load B', 'mark', 'hold B', 'seal A', 'look A', 'bind', 'leave A', 'open B']);
    expect([...ids]).toEqual([(await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s }))[0]!.moveId]);
  });

  it('lets everyone sign in on the script it goes to, and nobody on the one it left once that is cleaned up', async () => {
    const { n, go, from } = await make();
    expect((await go()).status).toBe(200);
    await w.sweep();
    expect([await w.signsIn(n, 'sub|owner'), await w.signsIn(n, 'sub|owner', 'A'), await w.seen(n)]).toEqual([n.owner, null, ['first']]);
    const stray = await w.hostAt(from).getScope(n.owner, n.t, n.s).then((app) => app.invoke('mwnote/save', { body: 'stray' } as never)).catch((e: unknown) => e);
    expect(isScopeMovedRefusal(stray), String(stray)).toBe(true);
  });

  it.each([['replace B', 'A'], ['load B', 'A'], ['mark', 'A'], ['hold B', 'A'], ['seal A', 'A'], ['look A', 'A'], ['bind', 'B'], ['leave A', 'B']] as const)(
    'that dies after its step "%s" leaves an app everyone signs in to on script %s, and can be made or goes on', async (step, serves) => {
      const { n, go } = await make();
      let died!: () => void;
      const dead = new Promise<void>((resolve) => (died = resolve));
      const stop = () => { died(); return new Promise<never>(() => {}); };
      const { admin } = w.dir;
      const verbs = step === 'mark' ? ['markScopeMove'] as const : step === 'bind' ? ['bindScopeVersion', 'setScopeServingRef'] as const : [];
      for (const verb of verbs) {
        const real = (admin[verb] as (...a: unknown[]) => Promise<unknown>).bind(admin);
        vi.spyOn(admin, verb).mockImplementation((async (...args: unknown[]) => { await real(...args); return stop(); }) as never);
      }
      if (verbs.length === 0) after(n, step, stop);
      void go();
      await dead;
      vi.restoreAllMocks();
      expect(await w.signsIn(n, 'sub|owner'), 'at once').toBe(n.owner);
      await timePasses(n);
      await w.sweepExpired();
      await w.sweep();
      await w.wake(n, 'B');
      expect(await marksOf(n)).toEqual([]);
      expect(await states(n)).not.toContain('pending');
      const other = serves === 'A' ? 'B' : 'A';
      expect([await w.signsIn(n, 'sub|owner', serves), await w.signsIn(n, 'sub|owner', other)], await w.account(n)).toEqual([n.owner, null]);
      await w.save(n, 'after');
      if (serves === 'A') expect((await go()).status).toBe(200);
      expect([await w.signsIn(n, 'sub|owner', 'B'), await w.seen(n)]).toEqual([n.owner, ['first', 'after']]);
    }, 60_000);

  it.each(['replace B', 'load B', 'look A'])('meets a second move of the scope after its step "%s": the first is made, with the records it wrote', async (step) => {
    const { n, go } = await make();
    let second: Awaited<ReturnType<typeof go>> | undefined;
    after(n, step, async () => { second = await go(); });
    const first = await go();
    expect([first.status, second?.status], `${first.text} ${second?.text}`).toEqual([200, 409]);
    await w.sweep();
    expect([await w.signsIn(n, 'sub|owner', 'B'), await w.signsIn(n, 'sub|owner', 'A'), await w.seen(n)]).toEqual([n.owner, null, ['first']]);
  });

  describe('and an owner who claims their seat by address', () => {
    const address = 'new@example.test';
    /** A request of someone signed in, as the worker's door finds out who they are. */
    const asks = async (n: Node, script: Script, sub: string, email: string) =>
      (await w.signsIn(n, sub, script)) ?? w.identityAt(script, n.t).claimOwnerByAddress(n.s, sub, email);
    const awaited = async (n: Node) => {
      const who = principalId.parse(ulid());
      await w.identityAt('A', n.t).setPendingOwner(n.s, who, undefined, address);
      return who;
    };
    const oneOwner = async (n: Node, who: string) => {
      const at = w.identityAt('B', n.t);
      expect([await at.loginsOf(n.s, who, 10), await at.getOwnerOfRecord(n.s), await at.needsSetup(n.s)]).toEqual([['sub|new'], who, false]);
    };

    it('on the script it left, after its bind, claims the same seat with their next request, alone, and staff are told once', async () => {
      const { n, go } = await make();
      const who = await awaited(n);
      expect((await go()).status).toBe(200);
      expect(await asks(n, 'A', 'sub|new', address)).toBe(who);
      expect(await asks(n, 'B', 'sub|other', 'other@example.test')).toBeNull();
      expect(await asks(n, 'B', 'sub|new', address)).toBe(who);
      expect(await asks(n, 'B', 'sub|other', address), 'the seat is taken').toBeNull();
      await oneOwner(n, who);
      await w.sweep();
      await w.sweep();
      expect(await w.told(n)).toEqual([expect.stringMatching(/^source-copy-kept: /)]);
      await oneOwner(n, who);
    });

    it('between its last look and its bind, whose request then dies, does so too, and whom the app erased then is erased', async () => {
      const { n, go } = await make();
      const [who, gone] = [await awaited(n), ulid()];
      await w.identityAt('A', n.t).bindPersona(n.s, 'sub|gone', gone);
      after(n, 'look A', async () => {
        await asks(n, 'A', 'sub|new', address);
        await w.identityAt('A', n.t).markPersonErased(n.s, gone);
      });
      let died!: () => void;
      const dead = new Promise<void>((resolve) => (died = resolve));
      for (const verb of ['bindScopeVersion', 'setScopeServingRef'] as const) {
        const real = (w.dir.admin[verb] as (...a: unknown[]) => Promise<unknown>).bind(w.dir.admin);
        vi.spyOn(w.dir.admin, verb).mockImplementation((async (...args: unknown[]) => { await real(...args); died(); return new Promise(() => {}); }) as never);
      }
      void go();
      await dead;
      vi.restoreAllMocks();
      expect(await asks(n, 'B', 'sub|new', address)).toBe(who);
      await w.sweep();
      expect([await w.signsIn(n, 'sub|gone', 'B'), await w.told(n)]).toEqual([null, [expect.stringMatching(/^source-copy-kept: /)]]);
      await oneOwner(n, who);
    });
  });

  it('keeps the old copy named until its clean-up, so an erasure and a removal of the app reach it', async () => {
    const { n, go, from } = await make();
    expect((await go()).status).toBe(200);
    await w.sweep(new Date());
    const entry = async () => (await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).find((c) => c.scriptRef === from)?.state;
    expect(await entry()).toBe('eligible');
    const asked: string[] = [];
    w.steps.before = async (at) => { if (at.s === n.s && at.script === 'A') asked.push(at.path); };
    const erased = await w.shred(n, ulid());
    expect(erased.status, erased.text).toBe(200);
    expect(asked).toContain('/internal/redact-subject');
    expect(await entry()).toBe('eligible');
    const removed = await w.remove(n);
    expect(removed.status, removed.text).toBe(200);
    expect(asked).toContain('/internal/delete-scope');
    expect([await w.identityAt('A', n.t).getScopeConfig(n.s), await w.identityAt('B', n.t).getScopeConfig(n.s)]).toEqual([{}, {}]);
  });

  it('that fails at its bind lets go so that the bind, landing late, changes nothing by the time its source takes writes again', async () => {
    const { n, go, from } = await make();
    times.flipMs = 300;
    const { admin } = w.dir;
    let late: (() => Promise<unknown>) | undefined;
    for (const verb of ['bindScopeVersion', 'setScopeServingRef'] as const) {
      const real = (admin[verb] as (...a: unknown[]) => Promise<unknown>).bind(admin);
      vi.spyOn(admin, verb).mockImplementation((async (...args: unknown[]) => {
        late = () => real(...args);
        throw new Error('its answer never came');
      }) as never);
    }
    const landed: unknown[] = [];
    w.steps.before = async (at) => {
      if (late && at.s === n.s && stepOf(at) === 'release A') landed.push(await late().then(() => 'landed', () => 'refused'));
    };
    expect((await go()).status).toBeGreaterThanOrEqual(400);
    expect(landed).toEqual(['refused']);
    expect(await w.refOf(n)).toBe(from);
    await w.save(n, 'after');
    expect([await w.signsIn(n, 'sub|owner', 'A'), await w.signsIn(n, 'sub|owner', 'B'), await w.seen(n)]).toEqual([n.owner, null, ['first', 'after']]);
  });

  it('brings along a person who was let in between the last look and the bind', async () => {
    const { n, go } = await make();
    const late = ulid();
    after(n, 'look A', () => w.identityAt('A', n.t).bindPersona(n.s, 'sub|late', late));
    expect((await go()).status).toBe(200);
    expect(await w.signsIn(n, 'sub|late', 'B')).toBe(late);
    await w.sweep();
    expect([await w.signsIn(n, 'sub|late', 'A'), await w.told(n)]).toEqual([null, []]);
  });

  it.each(['replace B', 'look A'])('brings back nobody who was removed after its step "%s"', async (step) => {
    const { n, go } = await make();
    const member = ulid();
    await w.identityAt('A', n.t).bindPersona(n.s, 'sub|member', member);
    after(n, step, async () => {
      await w.identityAt('A', n.t).forgetPerson(n.s, member);
      await w.identityAt('A', n.t).markPersonErased(n.s, member);
    });
    expect((await go()).status).toBe(200);
    await w.sweep();
    expect([await w.signsIn(n, 'sub|member', 'B'), await w.identityAt('B', n.t).personErased(n.s, member), await w.signsIn(n, 'sub|owner', 'B')]).toEqual([null, true, n.owner]);
  });

  describe('with a script uploaded earlier', () => {
    it.each(['A', 'B'] as const)('is refused and changes nothing where script %s cannot hand sign-in records over', async (script) => {
      const { n, go } = await make();
      w.withoutCarry.add(script);
      const moved = await go();
      expect([moved.status, moved.text]).toEqual([409, expect.stringContaining('Push the app again')]);
      expect([await states(n), await w.signsIn(n, 'sub|owner', 'A'), await w.signsIn(n, 'sub|owner', 'B')]).toEqual([[], n.owner, null]);
      await w.save(n, 'after');
    });

    it.each([['A', /the script it leaves.*Push the app again/], ['B', /to such a (version|script).*(Push the app|Release it) again/]] as const)(
      'is refused before anything is copied where the store in script %s cannot be held still, with everyone signing in as before', async (script, says) => {
        const { n, go } = await make();
        w.older.add(script);
        const steps: string[] = [];
        w.steps.before = async (at) => { const step = at.s === n.s ? stepOf(at) : undefined; if (step) steps.push(step); };
        const moved = await go();
        expect([moved.status, moved.text]).toEqual([409, expect.stringMatching(says)]);
        expect(steps.filter((s) => !/^(read|release) /.test(s)), 'it only asked').toEqual([]);
        expect([await states(n), await w.signsIn(n, 'sub|owner', 'A'), await w.signsIn(n, 'sub|owner', 'B')]).toEqual([[], n.owner, null]);
        await w.save(n, 'after');
      });
  });
});
