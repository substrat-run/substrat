/**
 * One supervised store through everything a move does to it, each call signed: loaded shut, asking to be opened, opened,
 * held, sealed, left, loaded again and wiped. What a store answers a move is held over plain objects in `test/move-ends`;
 * here the supervisor in front knows each of these calls and every field they carry.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { isScopeMovedRefusal, scopeId } from '@substrat-run/contracts';
import { ulid, type MoveSealCall } from '@substrat-run/kernel';
import { PLATFORM_CONTROL_PLANE_URL } from './fixture/worker.js';
import { e, exportCall, freshScope, host, owner, post, signed } from './signed-support.js';

afterEach(() => vi.restoreAllMocks());
const AT = '2027-01-01T00:00:00.000Z';

it('a supervised store goes through a whole move: shut, asks, opened, left, loaded again, wiped', async () => {
  const src = await freshScope();
  const t = src.t;
  const s = scopeId.parse(ulid());
  const sup = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s));
  const tables = await host.withPlatformProof(await signed(t, src.s, exportCall(src.s))).exportScopeLocal(src.s);
  const kicks: Record<string, unknown>[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    if (new URL(req.url).origin !== PLATFORM_CONTROL_PLANE_URL) return real(req);
    kicks.push((await req.json()) as Record<string, unknown>);
    return Response.json({ drained: 0, done: 0, failed: 0, pending: 0, wake: {} });
  });
  const load = async (awaits: string | undefined, loadStamp: string, expect?: object) => {
    const opts = { sourceScopeId: src.s, exact: true, loadStamp, ...(awaits ? { awaits } : {}), ...(expect ? { expect } : {}) };
    const proof = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables, ...opts }));
    return host.withPlatformProof(proof).restoreScopeLocal(s, tables, { tenantId: t, ...opts } as never);
  };
  const marker = async () => host.withPlatformProof(await signed(t, s, { method: 'GET', target: `/internal/load-marker?scopeId=${s}` })).loadMarkerLocal(s);
  const seal = async (call: MoveSealCall) => host.withPlatformProof(await signed(t, s, post('/internal/move-seal', { scopeId: s, ...call }))).moveSealLocal(s, call);
  const wipe = async (stamp: string, expectAwaits?: string) => {
    const proof = await signed(t, s, post('/internal/wipe-carried', { scopeId: s, expectLoadStamp: stamp, ...(expectAwaits ? { expectAwaits } : {}), carriedTo: 'b', at: AT }));
    return host.withPlatformProof(proof).wipeCarriedLocal(s, stamp, { to: 'b', at: AT }, expectAwaits ? { expectAwaits } : {});
  };
  const call = async () => { try { await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: ulid() }); return 'taken'; } catch (x) { return isScopeMovedRefusal(x) ? 'moved' : String(x); } };
  const served = async () => host.refuseUnlessServed(s).then(() => 'served', (x: unknown) => (isScopeMovedRefusal(x) ? 'moved' : String(x)));
  const restart = () => runInDurableObject(sup, (_i, state) => state.facets.abort('scope', new Error('restart')));
  const step: Record<string, unknown> = {};

  const before = Date.now();
  await load('m1', 'l1');
  const loaded = Date.now();
  // The load's own pre-arm comes first, and while it runs no alarm is read. The look to come is set when it has run.
  await vi.waitFor(async () => {
    const alarm = (await runInDurableObject(sup, (_i, st) => st.storage.getAlarm())) ?? 0;
    expect(alarm).toBeGreaterThanOrEqual(before + 5_000);
    expect(alarm).toBeLessThanOrEqual(loaded + 5_000);
  }, { timeout: 4_000, interval: 50 });
  step.shut = [await call(), await served()];
  const first = await marker();
  step.marker1 = first;
  await restart();
  step.afterRestart = [await call(), (await marker())];
  await runInDurableObject(sup, (_i, st) => st.storage.setAlarm(Date.now() + 86_400_000));
  await runDurableObjectAlarm(sup);
  step.kicks = kicks.slice();
  step.openAsk = await seal({ act: 'open', moveId: null });
  step.open = await seal({ act: 'open', moveId: 'm1' });
  step.opened = [await call(), await served(), (await marker())];
  const live = (await marker())!;
  step.hold = await seal({ act: 'hold', moveId: 'm0', ms: 60_000, expect: { loadStamp: live.loadStamp } });
  step.release = await seal({ act: 'release', moveId: 'm0' });
  step.seal = await seal({ act: 'seal', moveId: 'm2', ms: 60_000, expect: { loadStamp: live.loadStamp, revision: live.revision } });
  step.leave = await seal({ act: 'leave', moveId: 'm2' });
  const left = (await marker())!;
  step.left = [await call(), left];
  await new Promise((r) => setTimeout(r, 20));
  await load('m3', 'l3', { loadStamp: left.loadStamp, revision: left.revision, awaits: left.awaits });
  const again = (await marker())!;
  step.again = [await call(), again, again.shutSince === left.shutSince];
  step.wipeWrong = await wipe('l3', 'mX');
  step.wipe = await wipe('l3', 'm3');
  await restart();
  const wiped = (await marker())!;
  step.wiped = [await call(), wiped, wiped.shutSince === left.shutSince];
  await load(undefined, 'l4', { loadStamp: wiped.loadStamp, revision: wiped.revision, awaits: wiped.awaits });
  step.servedLoad = [await call(), await marker()];
  const since = left.shutSince;
  expect(since).toEqual(expect.any(Number));
  expect(step).toMatchObject({
    shut: ['moved', 'moved'], marker1: { awaits: 'm1', shutSince: expect.any(Number) }, afterRestart: ['moved', first],
    kicks: [{ scopeId: s, tenantId: t, awaits: true }],
    openAsk: { refused: 'changed', left: 'm1' }, open: { done: true }, opened: ['taken', 'served', { awaits: null, shutSince: null }],
    hold: { done: true }, release: { done: true }, seal: { done: true }, leave: { done: true }, left: ['moved', { shutSince: since }],
    again: ['moved', { awaits: 'm3', shutSince: since }, true], wipeWrong: false, wipe: true,
    wiped: ['moved', { awaits: null, shutSince: since }, true], servedLoad: ['taken', { awaits: null, shutSince: null }],
  });
});
