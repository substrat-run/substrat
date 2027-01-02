/**
 * What the platform runs for an app while it is moved to another script, on real stores. A request the app left for the
 * platform is listed by the store, run by the platform, and settled in the store again. So a store that would not take
 * the settle names none: each request runs once, at the script the app is served from in the end. The same of a call
 * another app queued for this one.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { platformRequest, scopeId, type PlatformRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { drainScopePlatformRequests, peerInvokeHandler, provisionChildHandler, scopeMoveRefusalOf, type VerticalClient } from '@substrat-run/control-plane-api';
import { platformPeerReceiver } from '../src/delivery-broker-platform.js';
import { moveWorld, type MoveWorld, type Node } from './move-window-fixture.js';
import { NOTE_PEER } from './move-window-module.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld(); });
afterEach(() => { delete w.steps.before; delete w.steps.after; delete w.returned.run; });
afterAll(() => w.close());

/** The platform's drain of the install, where the directory says it is served. `ran`: the script each request ran for. */
const drainOf = (n: Node) => {
  const ran: string[] = [];
  /** Set by a test: what a request waits for once it is taken up, before the platform acts on it. */
  const taken: { up?: () => Promise<void> } = {};
  // The directory, the request and its store are the real ones. The new scope's own deployment only says it came up, with an owner seat.
  const came = { provisionInstance: async () => ({ provisioned: true }), ownerSeat: async () => ({ state: 'unclaimed' }) } as unknown as VerticalClient;
  const child = provisionChildHandler({ host: w.dir, actor: w.staff, resolveVerticalForScope: async () => came });
  const drain = async () => {
    const [rec, ref, tenant] = [await w.recordOf(n), await w.refOf(n), await w.dir.admin.getTenant(w.staff, n.t)];
    return drainScopePlatformRequests(w.clientFor(ref), {
      tenantId: n.t, scopeId: n.s, vertical: rec.vertical!, versionId: rec.verticalVersionId ?? null,
      scope: { kind: rec.kind, forkedFrom: rec.forkedFrom }, lifecycle: { scope: rec.status, tenant: tenant!.status },
    }, { 'provision-child': async (ctx, request) => { ran.push(ref); await taken.up?.(); return child(ctx, request); } });
  };
  /** The one scope made under the install, where the request says it was made and the directory has it. */
  const made = async () => {
    const [request] = (await (await w.hostAt(await w.refOf(n))).listPlatformRequestHistory(n.t, n.s)) as PlatformRequest[];
    const children = (await w.dir.admin.listScopes(w.staff, { tenantId: n.t })).filter((s) => s.parentScopeId === n.s);
    return { status: request!.status, named: (request!.result as { scopeId?: string } | null)?.scopeId, children: children.map((s) => s.id) };
  };
  return { ran, taken, drain, made };
};
/** An install whose app asked the platform for a scope under it, which nothing has made yet. */
const asking = async () => {
  const a = await w.publish(['A', 'A'], 'B', undefined, [['home', ['folder']], ['folder', []]].map(([name, children]) => ({
    name: name as string, children: children as string[], modules: ['@test/move-window'], roles: ['boss'], stores: [], accepts: ['direct' as const],
  })));
  const n = await w.install(a, 'own script');
  await (await (await w.hostAt(await w.refOf(n))).getScope(n.owner, n.t, n.s)).invoke('mwnote/ask', { owner: n.owner } as never);
  return { a, n, from: await w.refOf(n), ...drainOf(n) };
};

describe('a request that waits in a held app runs once when the app returns while it is moved', () => {
  const held = {
    'its scope': [(n: Node) => w.dir.admin.suspendScope(w.staff, n.t, n.s), (n: Node) => w.dir.admin.unsuspendScope(w.staff, n.t, n.s)],
    'its tenant': [(n: Node) => w.dir.admin.setTenantStatus(w.staff, n.t, 'suspended'), (n: Node) => w.dir.admin.setTenantStatus(w.staff, n.t, 'active')],
  } as const;
  it.each([
    ['its scope', 'lands'], ['its tenant', 'lands'], ['its scope', 'does not land'], ['its tenant', 'does not land'],
  ] as const)('%s was suspended, and the move %s', async (what, end) => {
    const { a, n, from, ran, drain, made } = await asking();
    const [hold, bringBack] = held[what];
    await hold(n);
    expect([await drain(), ran]).toMatchObject([{ drained: 0, pending: 1 }, []]);
    const atReturn: unknown[] = [];
    w.returned.run = async () => void atReturn.push(await drain().catch(scopeMoveRefusalOf));
    w.steps.after = async ({ s, script, act }) => {
      if (s !== n.s || script !== 'A' || act !== 'seal') return;
      delete w.steps.after;
      await bringBack(n);
      // A broker that holds a call the app queued waits as well, and counts no attempt.
      const broker = platformPeerReceiver({ SCOPE: env.MOVE_WINDOW_A_SCOPE } as never, { fallback: { deliver: async () => {} } });
      atReturn.push(await broker.deliver({ id: ulid(), kind: 'intent', type: 'peer-invoke', tenantId: n.t, scopeId: n.s } as never).catch((e: { waitMs?: number }) => e.waitMs));
      // A promote now: the move was judged against another version, so its bind is refused.
      if (end === 'does not land') await w.dir.admin.setVerticalServing(w.staff, a.app, { ref: a.live, versionId: a.versions[1]!, doClasses: [], migrationTag: 't1' });
    };
    const moved = await w.adopt(n);
    expect(moved.status === 200, moved.text).toBe(end === 'lands');
    expect([atReturn, ran]).toEqual([['moving', 5_000], []]);
    expect([await drain(), await drain()]).toMatchObject([{ done: 1 }, { drained: 0, pending: 0 }]);
    expect(ran).toEqual([end === 'lands' ? a.live : from]);
    const { status, named, children } = await made();
    expect([status, children]).toEqual(['done', [named]]);
  });
});

it('a request the platform took up just before the seal runs again after the move, and makes the one scope', async () => {
  const { a, n, from, ran, taken, drain, made } = await asking();
  let releaseIt = () => {};
  const sealed = new Promise<void>((r) => { releaseIt = r; });
  let first: Promise<unknown> | undefined;
  w.steps.before = async ({ s, script, act }) => {
    if (s !== n.s || script !== 'A' || act !== 'seal') return;
    delete w.steps.before;
    await new Promise<void>((listed) => {
      taken.up = () => { delete taken.up; listed(); return sealed; };
      first = drain().catch(scopeMoveRefusalOf);
    });
  };
  w.steps.after = async ({ s, script, act }) => {
    if (s !== n.s || script !== 'A' || act !== 'seal') return;
    delete w.steps.after;
    releaseIt();
    // The scope is made, and the sealed store does not take the answer.
    await first;
    expect((await made()).children).toHaveLength(1);
  };
  const moved = await w.adopt(n);
  expect(moved.status, moved.text).toBe(200);
  // The scope is on the script it was made on, so the request is not done until it runs where the app does.
  const [child] = (await made()).children;
  expect([await drain(), await made()]).toMatchObject([{ done: 0 }, { status: 'pending', named: child, children: [child] }]);
  const app = await w.recordOf(n);
  await w.dir.admin.setScopeServingRef(w.staff, n.t, scopeId.parse(child!), a.live);
  await w.dir.admin.bindScopeVersion(w.staff, n.t, scopeId.parse(child!), app.verticalVersionId!);
  expect([await drain(), ran]).toMatchObject([{ done: 1 }, [from, a.live, a.live]]);
  expect(await made()).toEqual({ status: 'done', named: child, children: [child] });
});

it('a request runs in the copy an app was moved to only once that copy is opened', async () => {
  const { a, n, ran, drain, made } = await asking();
  await w.promptsOf(n, 'B');
  w.steps.before = async ({ s, act, script }) => { if (s === n.s && script === 'B' && act === 'open') throw new Error('the script did not answer'); };
  await w.adopt(n);
  delete w.steps.before;
  for (let i = 0; i < 2; i++) expect(await drain().catch(scopeMoveRefusalOf)).toBe('moved');
  expect(ran).toEqual([]);
  await w.wake(n, 'B');
  // It asks for what waits in it within seconds, and not only at the next commit.
  const due = await runInDurableObject(w.objectOf(n, 'B'), (_o, state) => state.storage.kv.get<{ due: { intents?: number } }>('scope-wake')?.due.intents);
  expect(due! - Date.now()).toBeLessThanOrEqual(2_000);
  expect(await drain()).toMatchObject({ done: 1, pending: 0 });
  const { status, named, children } = await made();
  expect([ran, status, children]).toEqual([[a.live], 'done', [named]]);
});

it('a call another app queued for it waits while the app is sealed, shut or left, and runs once', async () => {
  const a = await w.publish(['A'], 'B');
  const n = await w.install(a, 'own script');
  const from = await w.refOf(n);
  await w.dir.admin.registerVertical(w.staff, { slug: NOTE_PEER, name: 'Caller', source: 'cli' });
  const caller = scopeId.parse(ulid());
  await w.dir.provisionScope(w.staff, { tenantId: n.t, scopeId: caller, vertical: NOTE_PEER });
  await w.dir.admin.activateScope(w.staff, n.t, caller);
  const request: PlatformRequest = platformRequest.parse({
    id: ulid(), kind: 'peer-invoke', payload: { vertical: a.app, operation: 'mwnote/save', input: { body: 'called' } }, requestedBy: { system: 'x' },
    impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: new Date().toISOString(), settledAt: null,
  });
  /** The call as a drain makes it, to the script named or the one the directory names. */
  const call = async (ref?: string) => (await peerInvokeHandler({
    host: w.dir, actor: w.staff, resolveVerticalForScope: async () => w.clientFor(ref ?? await w.refOf(n)),
  })({ tenantId: n.t, scopeId: caller, vertical: NOTE_PEER, versionId: null }, request)).status;
  const at: Record<string, unknown> = {};
  w.steps.after = async ({ s, script, act }) => { if (s === n.s && script === 'A' && act === 'seal') at.sealed = await call(); };
  w.steps.before = async ({ s, script, act }) => { if (s === n.s && script === 'B' && act === 'open') { delete w.steps.before; at.shut = await call(); } };
  expect((await w.adopt(n)).status).toBe(200);
  delete w.steps.after;
  at.left = await call(from);
  expect([at, await w.seen(n), await w.heldIn(n, 'A')]).toEqual([{ sealed: 'pending', shut: 'pending', left: 'pending' }, ['first'], ['first']]);
  // The second is answered from what the first recorded.
  expect([await call(), await call(), await w.seen(n)]).toEqual(['done', 'done', ['first', 'called']]);
});
