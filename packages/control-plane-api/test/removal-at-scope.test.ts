import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type Scope } from '@substrat-run/contracts';
import { ulid, type ScopeScriptCopy } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { REMOVAL_SENDS_MAX, removeAtScope, type RemovalAtScope, type RemovalAtScopeDeps } from '../src/removal-at-scope.js';

/**
 * `removeAtScope`'s own rules, over a directory held in memory: how often it sends, when it raises the scope's
 * erasure number, and which answer the caller hears. The six routes over real stores are in adapter-cloudflare's
 * `moved-scope-reconcile.test.ts`.
 */
const actor = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());

const world = () => {
  let servingRef: string | null = 'a';
  let raised = 0;
  const ledger: ScopeScriptCopy[] = [];
  const asked: unknown[] = [];
  const row = () => ({ id: s, tenantId: t, servingRef } as Scope);
  const admin = {
    getScopeRecord: async () => row(),
    bumpScopeErasureEpoch: async () => ++raised,
    listScopeScriptCopies: async (_actor, filter) => {
      asked.push(filter.tenantId);
      return ledger
        .filter((e) => (!filter.state || e.state === filter.state)
          && (!filter.after || e.scriptRef > filter.after.scriptRef || (e.scriptRef === filter.after.scriptRef && e.moveId > filter.after.moveId)))
        .sort((x, y) => (x.scriptRef + x.moveId < y.scriptRef + y.moveId ? -1 : 1));
    },
  } as RemovalAtScopeDeps['admin'];
  /** A move from the script the scope runs in to `to`: open, or ended with the route changed. */
  const move = (to: string, state: 'pending' | 'done' = 'done', at = Date.now()) => {
    const moveId = ulid(at);
    for (const scriptRef of [servingRef!, to]) ledger.push({ tenantId: t, scopeId: s, scriptRef, moveId, state } as ScopeScriptCopy);
    if (state === 'done') servingRef = to;
  };
  /** The open moves end, and the scope runs in `to`. */
  const settle = (to: string) => {
    for (const e of ledger) if (e.state === 'pending') e.state = 'done';
    servingRef = to;
  };
  /** One removal, `during` run while each send is on its way (by its number), `answers` what each send gives. */
  const remove = async (over: Partial<RemovalAtScope<string>> & { during?: (n: number) => void; answers?: (string | Error)[] } = {}) => {
    const { during, answers = [], ...rest } = over;
    const to: (string | null)[] = [];
    const answer = await removeAtScope<string>({ admin, actor, routeOf: async (at) => at.servingRef ?? null }, row(), {
      send: async (at) => {
        to.push(at.servingRef ?? null);
        during?.(to.length);
        const given = answers[to.length - 1] ?? 'removed';
        if (given instanceof Error) throw given;
        return given;
      },
      ...rest,
    }).then((ok) => ({ ok }), (error: Error) => ({ error }));
    return { answer, to, raised };
  };
  return { move, settle, remove, asked, row, admin };
};
const gone = new ControlPlaneError(404, 'not a member');
const nothingLeft = (e: unknown) => e === gone;

describe('removeAtScope', () => {
  it('sends once and writes nothing while no move is open, whatever moved the scope before', async () => {
    const w = world();
    w.move('b');
    w.move('a', 'done', Date.now() - 3_600_000);
    expect(await w.remove()).toEqual({ answer: { ok: 'removed' }, to: ['a'], raised: 0 });
    // The tenant is named on every look: a tenant's own object may hold what the directory does not yet.
    expect(new Set(w.asked)).toEqual(new Set([t]));
  });

  it('raises the number before the send and after it while a move is open, and sends once', async () => {
    const w = world();
    w.move('b', 'pending');
    let before = -1;
    const out = await w.remove({ send: async () => { before = (await w.remove({ send: async () => 'x' })).raised; return 'removed'; } });
    expect(before).toBeGreaterThanOrEqual(1);
    expect(out.raised).toBe(4); // two for each of the two removals
  });

  it('follows the scope to the copy it runs in, twice', async () => {
    const w = world();
    expect(await w.remove({ during: (n) => { if (n < 3) w.move(n === 1 ? 'b' : 'c'); } })).toMatchObject({ answer: { ok: 'removed' }, to: ['a', 'b', 'c'] });
  });

  it('says it is not certain when the scope moved each time it was sent', async () => {
    const w = world();
    const out = await w.remove({ during: (n) => w.move(`m${n}`) });
    expect(out.to).toHaveLength(REMOVAL_SENDS_MAX);
    expect(out.answer).toMatchObject({ error: { status: 503, message: expect.stringContaining('is not certain') } });
  });

  it('sends once more when the scope moved away and back meanwhile: its route reads as it did', async () => {
    const w = world();
    expect((await w.remove({ during: (n) => { if (n === 1) { w.move('b'); w.move('a'); } } })).to).toEqual(['a', 'a']);
  });

  it('sends to the copy the scope runs in, and follows an open move off it, when the scope was read before an earlier move ended', async () => {
    const w = world();
    const read = w.row(); // runs in `a`
    w.move('b');
    w.move('a', 'pending');
    const to: (string | null)[] = [];
    await removeAtScope<string>({ admin: w.admin, actor, routeOf: async (at) => at.servingRef ?? null }, read, {
      send: async (at) => {
        to.push(at.servingRef ?? null);
        if (to.length === 1) w.settle('a'); // the copy it exported before this send is the one served now
        return 'removed';
      },
    });
    expect(to).toEqual(['b', 'a']);
  });

  it.each<[string, (string | Error)[]]>([
    ['answered', ['removed']],
    ['was refused', [gone]],
  ])('says it is not certain when a read before the next send fails, after a first send that %s', async (_name, answers) => {
    const w = world();
    const failed = new Error('raw read');
    const list = w.admin.listScopeScriptCopies;
    let sent = false;
    let looks = 0;
    w.admin.listScopeScriptCopies = async (...args) => {
      // The look after the first send reads the ledger; the look before the second one fails.
      if (sent && args[1].state === 'pending' && looks++ > 0) throw failed;
      return list(...args);
    };
    const out = await w.remove({ answers, nothingLeft, during: () => { sent = true; w.move('b'); } });
    expect(out.to).toEqual(['a']);
    expect(out.answer).toMatchObject({ error: { status: 503, message: expect.stringContaining('Repeat it'), cause: failed } });
  });

  it('tells a failed read before the first send as it is: nothing was sent', async () => {
    const w = world();
    const failed = new Error('raw read');
    w.admin.listScopeScriptCopies = async () => { throw failed; };
    expect(await w.remove()).toEqual({ answer: { error: failed }, to: [], raised: 0 });
  });

  it.each<[string, (string | Error)[], object]>([
    ['the first copy that took something, whatever the later one finds', ['removed', gone], { ok: 'removed' }],
    ['a later copy that took what the first did not hold', ['nothing', 'removed'], { ok: 'removed' }],
    ['a later copy that took it, after a first answer that was lost', [new ControlPlaneError(502, 'lost'), 'removed'], { ok: 'removed' }],
    ['what the first copy said, when none held it', [gone, gone], { error: gone }],
    ['a later copy that failed: the scope runs there', ['removed', new ControlPlaneError(502, 'lost')], { error: { status: 502 } }],
  ])('answers with %s', async (_name, answers, told) => {
    const w = world();
    const out = await w.remove({ answers, nothingLeft, removed: (a) => a === 'removed', during: (n) => { if (n === 1) w.move('b'); } });
    expect(out.to).toEqual(['a', 'b']);
    expect(out.answer).toMatchObject(told);
  });

  it('a refusal by the one copy there is is told, not judged', async () => {
    expect((await world().remove({ answers: [gone], nothingLeft })).answer).toEqual({ error: gone });
  });
});
