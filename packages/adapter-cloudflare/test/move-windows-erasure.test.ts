/**
 * A person erased from an app that is moved to another script: whenever the erasure comes, they are out on both
 * scripts, everyone else signs in where the app is served, and the clean-up of the old copy still tells what the
 * erasure changed there from what anything else did.
 */
import { runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isScopeMovedRefusal } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { moveWorld, type MoveWorld, type Node, type Script } from './move-window-fixture.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld({ signIn: true }); });
afterEach(() => {
  vi.restoreAllMocks();
  delete w.steps.before;
  delete w.steps.after;
  w.older.clear();
  w.withoutCarry.clear();
});
afterAll(() => w.close());

type Said = { status: number; text: string };
/** An app on script A with its owner and `gone`, who is the one erased. `to`: the script the move goes to, by name. */
type Going = { n: Node; gone: string; from: string; to: string; go: () => Promise<Said>; back: () => Promise<Said> };
const MOVERS: [string, () => Promise<Going>][] = [
  ['a move onto a serving script', async () => {
    const [a, onA] = [await w.publish(['A'], 'B'), await w.publish(['A'], 'A')];
    const n = await w.install(a, 'own script');
    return withGone({ n, go: () => w.adopt(n), back: () => w.rebind(n, onA), from: await w.refOf(n), to: a.live });
  }],
  ["a bind onto a version's own script", async () => {
    const a = await w.publish(['A', 'B'], 'B');
    const n = await w.install(a, 'own script');
    return withGone({ n, go: () => w.bind(n, a.versions[1]!), back: () => w.bind(n, a.versions[0]!), from: await w.refOf(n), to: `${a.app}-${a.versions[1]!.toLowerCase()}` });
  }],
];
const withGone = async (going: Omit<Going, 'gone'>): Promise<Going> => {
  const gone = ulid();
  await signs(going.n, 'A', 'gone', gone);
  return { ...going, gone };
};
const signs = (n: Node, script: Script, who: string, principal: string) => w.identityAt(script, n.t).bindPersona(n.s, `sub|${who}`, principal);
const ok = async (said: Promise<Said>) => { const { status, text } = await said; expect(status, text).toBe(200); };
/** Whom `gone` and the owner sign in as on each script: [gone on A, gone on B, the owner where the app is served]. */
const letIn = async (n: Node) => [await w.signsIn(n, 'sub|gone', 'A'), await w.signsIn(n, 'sub|gone', 'B'), await w.signsIn(n, 'sub|owner')];
const stateOf = async (n: Node, ref: string) =>
  [...new Set((await w.dir.admin.listScopeScriptCopies(w.staff, { tenantId: n.t, scopeId: n.s })).filter((c) => c.scriptRef === ref).map((c) => c.state))];
const erasedIn = (n: Node, script: Script, who: string) => w.identityAt(script, n.t).personErased(n.s, who);
const sqlIn = (n: Node, script: Script, query: string, ...params: unknown[]) =>
  runInDurableObject(w.identityAt(script, n.t), (_app, state) => void state.storage.sql.exec(query, ...params as string[]));
const CARRY = '/internal/identity-carry/';
/** Runs `act` once, before `op` reaches this script, or once it has answered it. */
const at = (when: 'before' | 'after', path: string, script: Script, act: () => Promise<unknown>) => {
  w.steps[when] = async (call) => {
    if (call.path !== path || call.script !== script) return;
    delete w.steps[when];
    await act();
  };
};

describe.each(MOVERS)('a person erased around %s', (_name, make) => {
  it('before the old copy is cleaned up is out on both scripts, and that copy goes with nobody told', async () => {
    const { n, gone, go, from } = await make();
    await ok(go());
    expect(await letIn(n)).toEqual([gone, gone, n.owner]);
    await ok(w.shred(n, gone));
    expect(await letIn(n)).toEqual([null, null, n.owner]);
    await w.sweep();
    expect([await stateOf(n, from), await w.told(n), await w.signsIn(n, 'sub|owner', 'A')]).toEqual([['done'], [], null]);
    expect(await letIn(n)).toEqual([null, null, n.owner]);
  });

  it('after someone else signed in where it was leaves that change to be seen: the copy is kept, and staff are told once', async () => {
    const { n, gone, go, from } = await make();
    await ok(go());
    const third = ulid();
    await signs(n, 'A', 'third', third);
    await ok(w.shred(n, gone));
    await w.sweep();
    await w.sweep();
    expect([await stateOf(n, from), await w.told(n)]).toEqual([['kept'], [expect.stringMatching(/^source-copy-kept: /)]]);
    expect([await letIn(n), await w.signsIn(n, 'sub|third', 'A')]).toEqual([[null, null, n.owner], third]);
  });

  it('between its bind and its last read of the script it left is no change to tell staff of', async () => {
    const { n, gone, go, from } = await make();
    let erased: Said | undefined;
    w.steps.after = async (call) => {
      if (call.path !== '/internal/move-seal' || call.act !== 'release' || call.script !== 'B' || (await w.refOf(n)) === from) return;
      delete w.steps.after;
      erased = await w.shred(n, gone);
    };
    await ok(go());
    expect(erased?.status, erased?.text).toBe(200);
    expect([await letIn(n), await w.told(n)]).toEqual([[null, null, n.owner], []]);
    await w.sweep();
    expect([await stateOf(n, from), await w.told(n)]).toEqual([['done'], []]);
  });

  it('as the old copy is cleaned up leaves nothing there that a move back is refused over', async () => {
    const { n, gone, go, back } = await make();
    await ok(go());
    at('before', `${CARRY}append`, 'A', () => w.sweep());
    const erased = await w.shred(n, gone);
    expect([200, 202], erased.text).toContain(erased.status);
    await w.retryErasures();
    expect([await erasedIn(n, 'A', gone), await w.signsIn(n, 'sub|owner', 'A')], 'the clean-up came first').toEqual([true, null]);
    await ok(back());
    expect([await letIn(n), await erasedIn(n, 'A', gone)]).toEqual([[null, null, n.owner], true]);
  });

  it('leaves a script that holds nothing but their mark open to a move, which keeps the mark', async () => {
    const { n, gone, go } = await make();
    await w.identityAt('B', n.t).markPersonErased(n.s, gone);
    await ok(go());
    expect([await letIn(n), await erasedIn(n, 'B', gone)]).toEqual([[gone, null, n.owner], true]);
  });

  it('while the app writes to the old copy: each write is refused, so none is taken for the erasure’s', async () => {
    const { n, gone, go, from } = await make();
    await ok(go());
    const refused: unknown[] = [];
    const write = async (body: string) => {
      const app = await w.hostAt(from).getScope(n.owner, n.t, n.s);
      refused.push(await app.invoke('mwnote/save', { body } as never).then(() => `took ${body}`, (e: unknown) => isScopeMovedRefusal(e)));
    };
    at('before', '/internal/redact-subject', 'A', () => write('before'));
    at('after', '/internal/redact-subject', 'A', () => write('after'));
    await ok(w.shred(n, gone));
    expect(refused).toEqual([true, true]);
    await w.sweep();
    expect([await stateOf(n, from), await w.told(n)]).toEqual([['done'], []]);
  });

  it('while something else writes to the old copy leaves that to be seen: the copy is kept', async () => {
    // The other write is an erasure that finds nothing. It moves the revision only because a statement of it with a quoted
    // `;` is counted as a write (`isWriteStatement`). Red once that is no longer so: write something else here then.
    const { n, gone, go, from } = await make();
    await ok(go());
    at('after', '/internal/redact-subject', 'A', () => runInDurableObject(w.objectOf(n, 'A'), (app) =>
      void (app as unknown as { redactSubject(id: string): unknown }).redactSubject(ulid())));
    await ok(w.shred(n, gone));
    await w.sweep();
    expect(await stateOf(n, from)).toEqual(['kept']);
  });

  it('who had not claimed the owner seat yet cannot take it on either script, and the old copy goes with nobody told', async () => {
    const { n, gone, go, from } = await make();
    await w.identityAt('A', n.t).setPendingOwner(n.s, gone, undefined, 'gone@example.test');
    await ok(go());
    await ok(w.shred(n, gone));
    const claims = (script: Script) => w.identityAt(script, n.t).claimOwnerByAddress(n.s, 'sub|again', 'gone@example.test');
    expect([await claims('A'), await claims('B')]).toEqual([null, null]);
    await w.sweep();
    expect([await stateOf(n, from), await w.told(n), await letIn(n)]).toEqual([['done'], [], [null, null, n.owner]]);
  });

  it('whose unclaimed owner seat an earlier script leaves open is owed until its old copy goes, which nobody is told of', async () => {
    const { n, gone, go, from } = await make();
    await w.identityAt('A', n.t).setPendingOwner(n.s, gone, undefined, 'gone@example.test');
    await ok(go());
    // Uploaded before the mark closed the seat: it takes the mark, and the seat is as it was.
    at('after', `${CARRY}append`, 'A', async () => {
      await sqlIn(n, 'A', 'INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, 0)', n.s, gone);
      await sqlIn(n, 'A', "UPDATE owner_address SET email = 'gone@example.test' WHERE scope_id = ?", n.s);
    });
    const erased = await w.shred(n, gone);
    expect(erased.status, erased.text).toBe(202);
    await w.sweep();
    expect([await stateOf(n, from), (await w.told(n)).filter((row) => row.startsWith('source-copy'))]).toEqual([['done'], []]);
    expect(await w.retryErasures()).toMatchObject({ owed: 0 });
    expect(await letIn(n)).toEqual([null, null, n.owner]);
  });

  it.each(['before the move', 'after the clean-up'])('%s stays out where the app is moved back to', async (when) => {
    const { n, gone, go, back } = await make();
    if (when === 'before the move') await ok(w.shred(n, gone));
    await ok(go());
    await w.sweep();
    if (when !== 'before the move') await ok(w.shred(n, gone));
    await ok(back());
    expect([await letIn(n), await erasedIn(n, 'A', gone)]).toEqual([[null, null, n.owner], true]);
    await w.sweep();
    expect(await w.told(n)).toEqual([]);
  });

  it('while its scripts change hands is owed, and then reaches both', async () => {
    const { n, gone, go } = await make();
    at('before', '/internal/redact-subject', 'A', async () => ok(go()));
    const erased = await w.shred(n, gone);
    expect(erased.status, erased.text).toBe(202);
    expect(await w.retryErasures()).toMatchObject({ erased: 1, owed: 0 });
    expect(await letIn(n)).toEqual([null, null, n.owner]);
  });

  describe('with a copy kept for staff', () => {
    const kept = async () => {
      const going = await make();
      await ok(going.go());
      await signs(going.n, 'A', 'third', ulid());
      await w.sweep();
      expect(await stateOf(going.n, going.from)).toEqual(['kept']);
      return going;
    };

    it.each(['before', 'after'])('%s it is restored forward is out on both scripts', async (when) => {
      const { n, gone, from } = await kept();
      if (when === 'before') await ok(w.shred(n, gone));
      await ok(w.restoreForward(n, from));
      if (when === 'after') await ok(w.shred(n, gone));
      expect([await letIn(n), await stateOf(n, from)]).toEqual([[null, null, n.owner], ['done']]);
    });

    it('that is refused forward while nobody signs in where the app is served is erased there all the same', async () => {
      const { n, gone, from } = await kept();
      await sqlIn(n, 'B', 'DELETE FROM identity WHERE scope_id = ?', n.s);
      expect((await w.restoreForward(n, from)).status).toBe(409);
      await ok(w.shred(n, gone));
      expect(await w.signsIn(n, 'sub|gone', 'A')).toBeNull();
      await signs(n, 'B', 'owner', n.owner);
      await ok(w.restoreForward(n, from));
      expect(await letIn(n)).toEqual([null, null, n.owner]);
    });
  });

  it('is out of a store wiped of the app’s data and still named, which is asked for nothing else', async () => {
    const { n, gone, go, to } = await make();
    let died!: () => void;
    const dead = new Promise<void>((resolve) => (died = resolve));
    w.steps.after = async (call) => {
      if (call.script !== 'B' || !call.path.startsWith('/internal/restore')) return;
      delete w.steps.after;
      died();
      await new Promise(() => {});
    };
    void go();
    await dead;
    // The script it was going to is replaced by an upload that cannot say what it holds, and later by one that can.
    w.withoutCarry.add('B');
    await w.sweepExpired();
    w.withoutCarry.clear();
    expect([await stateOf(n, to), await w.signsIn(n, 'sub|gone', 'B')]).toEqual([['retained'], gone]);
    const asked: string[] = [];
    w.steps.before = async (call) => { if (call.script === 'B') asked.push(call.path); };
    await ok(w.shred(n, gone));
    expect(asked).toContain(`${CARRY}append`);
    expect(asked).not.toContain('/internal/redact-subject');
    expect([await letIn(n), await w.told(n)]).toEqual([[null, null, n.owner], []]);
  });

  it('is out of sign-in records that changed as they were about to go, and so outlived the rest of their copy', async () => {
    const { n, gone, go, from } = await make();
    await ok(go());
    at('before', `${CARRY}clear`, 'A', () => signs(n, 'A', 'third', ulid()));
    await w.sweep();
    const before = await w.told(n);
    expect([await stateOf(n, from), before]).toEqual([['retained'], [expect.stringMatching(/^sign-in-records-kept: /)]]);
    await ok(w.shred(n, gone));
    expect([await letIn(n), await w.told(n)]).toEqual([[null, null, n.owner], before]);
  });
});

