import { describe, expect, it, vi } from 'vitest';
import { TEST_ROUTER_KEY } from './wire-key.js';
import {
  createPeerCallResolver,
  peerCallKvKey,
  RouteMemoryCache,
  ROUTE_MEMORY_TTL_MS,
  servingPolicyKvKey,
  type PeerCallEntry,
  type PeerCallTargetRowLike,
  type PeerReadModelComparison,
  type PeerReadModelOnRead,
} from '@substrat-run/adapter-cloudflare/routing';
import { PEER_CALL_DEPTH_MAX, peerCaller } from '@substrat-run/contracts';
import { handlePeerCall, type Env } from '../src/worker.js';

/**
 * #3395 follow-up: peer-call answers from the routing read model. What must hold: the router reads
 * it wherever `ROUTES` is bound and no KV when it is not, a published answer is stale only within its
 * bound, the library's `compare` serves the directory and asks it to publish, and the gates that read
 * only the dispatch parameters never read the read model.
 */

const T = '01JZ0000000000000000TENANT';
const CALLER = '01JZ0000000000000000CA11R2';
const TARGET = '01JZ0000000000000000TARGET';
const caller = peerCaller.parse({ vertical: 'acme/board-room', tenantId: T, scopeId: CALLER, calls: ['acme/crm'], depth: 0 });
const key = { tenantId: T, callerScopeId: CALLER, callerVertical: 'acme/board-room', vertical: 'acme/crm' };

const entry: PeerCallEntry = {
  v: 1,
  peer: true,
  caller_tenant_slug: 'acme',
  target: { scope_id: TARGET, tenant_id: T, vertical: 'acme/crm', dispatch: { kind: 'serving', ref: 'crm-serving' } },
};
const policy = { v: 1, serving_ref: 'crm-serving', outbound_json: '["api.example"]', calls_json: '[]', scope_stores_json: null };

function kv(entries: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(entries));
  return { store, get: vi.fn(async (k: string) => store.get(k) ?? null) };
}

/** A directory answering `state` for the caller, recording every call's arguments. */
function directory(state: 'ok' | 'inactive' = 'ok') {
  const asked: unknown[][] = [];
  const ns = {
    idFromName: () => 'id',
    get: () => ({
      peerCallTarget: async (...args: unknown[]) => {
        asked.push(args);
        return {
          caller: { state, status: state === 'ok' ? 'active' : 'suspended', tenantSlug: 'acme' },
          outcome: 'resolved',
          count: 0,
          target: { scope_id: TARGET, tenant_id: T, vertical: 'acme/crm', deployment_ref: 'crm-serving', outbound_json: '["api.example"]', calls_json: '[]' },
        };
      },
    }),
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { asked });
}

describe('#3395 follow-up: the router reads peer-call answers from the read model', () => {
  it('serves a published answer without the directory, and a revoked one only within its bound', async () => {
    let now = 1_000;
    const routes = kv({ [peerCallKvKey(key)]: entry, [servingPolicyKvKey('acme/crm')]: policy });
    const dir = directory('inactive'); // the caller was suspended after the answer was published
    const resolve = createPeerCallResolver(dir, { kv: routes, cache: new RouteMemoryCache(), mode: 'on', now: () => now });

    expect(await resolve(caller, 'acme/crm')).toMatchObject({
      outcome: 'dispatch', scopeId: TARGET, deploymentRef: 'crm-serving', outboundHosts: ['api.example'], callerTenantSlug: 'acme', depth: 1,
    });
    expect(dir.asked).toEqual([]);

    // The publisher deleted the entry. This isolate keeps its copy at most ROUTE_MEMORY_TTL_MS…
    routes.store.delete(peerCallKvKey(key));
    now += ROUTE_MEMORY_TTL_MS - 1;
    expect(await resolve(caller, 'acme/crm')).toMatchObject({ outcome: 'dispatch' });
    // …then misses, and the directory refuses, asked to publish and to say why it answers (#3707).
    now += 1;
    expect(await resolve(caller, 'acme/crm')).toMatchObject({ outcome: 'refused', code: 'forbidden' });
    expect(dir.asked).toEqual([[T, CALLER, 'acme/board-room', 'acme/crm', { publish: true, environments: true, explain: true }]]);
  });

  it('the depth and the declaration are refused before any read, the read model included', async () => {
    const routes = kv();
    const dir = directory();
    const resolve = createPeerCallResolver(dir, { kv: routes, cache: new RouteMemoryCache(), mode: 'on' });
    expect(await resolve({ ...caller, depth: PEER_CALL_DEPTH_MAX }, 'acme/crm')).toMatchObject({ outcome: 'refused', code: 'forbidden' });
    expect(await resolve(caller, 'acme/ledger')).toMatchObject({ outcome: 'refused', code: 'forbidden' });
    expect([routes.get.mock.calls.length, dir.asked.length]).toEqual([0, 0]);
  });

  it('`compare` serves the directory, asks it to publish, and reports a read model that decides otherwise', async () => {
    const routes = kv({ [peerCallKvKey(key)]: entry, [servingPolicyKvKey('acme/crm')]: policy });
    const dir = directory('inactive');
    const reports: PeerReadModelComparison[] = [];
    const resolve = createPeerCallResolver(dir, {
      kv: routes, cache: new RouteMemoryCache(), mode: 'compare', report: (c) => reports.push(c),
    });
    expect(await resolve(caller, 'acme/crm')).toMatchObject({ outcome: 'refused' });
    // Exactly the ask a router before #3707 made: never `explain`, so the directory's answer is unchanged.
    expect(dir.asked).toEqual([[T, CALLER, 'acme/board-room', 'acme/crm', { publish: true, environments: true }]]);
    expect(reports).toEqual([
      expect.objectContaining({ key, outcome: 'mismatch', directory: expect.objectContaining({ outcome: 'refused' }), readModel: expect.objectContaining({ outcome: 'dispatch' }) }),
    ]);
  });

  it('the worker reads the read model wherever ROUTES is bound, and no KV when it is not', async () => {
    const routes = kv({ [peerCallKvKey(key)]: entry, [servingPolicyKvKey('acme/crm')]: policy });
    const dispatch = { get: () => ({ fetch: async () => Response.json({ result: { ok: 1 } }) }) };
    const run = (over: Partial<Env>) => {
      const dir = directory();
      const env = { PLATFORM_SECRET: 's', WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: dir, DISPATCH: dispatch, ...over } as unknown as Env;
      return handlePeerCall(env, caller, { vertical: 'acme/crm', operation: 'customer/list' }).then((outcome) => ({ outcome, dir }));
    };

    const unbound = await run({});
    expect(unbound.outcome).toEqual({ ok: true, result: { ok: 1 } });
    // The directory alone: no publish, since no router here reads what it would publish.
    expect(unbound.dir.asked).toEqual([[T, CALLER, 'acme/board-room', 'acme/crm', { environments: true }]]);
    expect(routes.get).not.toHaveBeenCalled();

    // Bound, KV answers, even with a secret left set under a retired name (K-72, row #46).
    const bound = await run({ ROUTES: routes, PEER_READ_MODEL: 'off' } as unknown as Partial<Env>);
    expect(bound.outcome).toEqual({ ok: true, result: { ok: 1 } });
    expect(bound.dir.asked).toEqual([]);
  });
});

/** A directory answering `row` to every call. */
function answering(row: PeerCallTargetRowLike) {
  const ns = { idFromName: () => 'id', get: () => ({ peerCallTarget: async () => row }) };
  return ns as unknown as DurableObjectNamespace;
}
const resolved = (over: Partial<PeerCallTargetRowLike> = {}): PeerCallTargetRowLike => ({
  caller: { state: 'ok', status: 'active', tenantSlug: 'acme' },
  outcome: 'resolved',
  count: 0,
  target: { scope_id: TARGET, tenant_id: T, vertical: 'acme/crm', deployment_ref: 'crm-serving', outbound_json: '[]', calls_json: '[]' },
  ...over,
});

describe('#3707: under `on`, each read says where its answer came from', () => {
  const AT = Date.parse('2026-12-05T10:00:00.000Z');

  it('names the source, and why the directory was asked, one read per call', async () => {
    const throwing = { get: vi.fn(async () => { throw new Error('KV unavailable'); }) };
    const cases: Array<[string, DurableObjectNamespace, { get: unknown }, Partial<PeerReadModelOnRead>]> = [
      ['KV holds the answer', answering(resolved()), kv({ [peerCallKvKey(key)]: entry, [servingPolicyKvKey('acme/crm')]: policy }), { source: 'kv', outcome: 'dispatch' }],
      ['KV could not be read', answering(resolved()), throwing, { source: 'directory', outcome: 'dispatch', reason: 'kv-error' }],
      ['the directory refuses', directory('inactive'), kv(), { source: 'directory', outcome: 'refused', reason: 'refusal' }],
      ['a named environment’s call (D-83)', answering(resolved({ caller: { state: 'ok', status: 'active', tenantSlug: 'acme', environment: 'staging' } })), kv(), { source: 'directory', outcome: 'dispatch', reason: 'environment' }],
      ['a pinned call (K-36)', answering(resolved({ pinned: true })), kv(), { source: 'directory', outcome: 'dispatch', reason: 'pinned' }],
      ['an answer not published yet', answering(resolved()), kv(), { source: 'directory', outcome: 'dispatch', reason: 'unpublished' }],
    ];
    for (const [name, dir, routes, expected] of cases) {
      const reads: PeerReadModelOnRead[] = [];
      const resolve = createPeerCallResolver(dir, {
        kv: routes as never, cache: new RouteMemoryCache(), mode: 'on', observe: (r) => reads.push(r), now: () => AT,
      });
      await resolve(caller, 'acme/crm');
      expect(reads, name).toEqual([{ mode: 'on', key, at: '2026-12-05T10:00:00.000Z', durationMs: 0, ...expected }]);
    }
  });

  it('an entry this isolate already read from KV is answered from memory; a refusal before the read logs nothing', async () => {
    const reads: PeerReadModelOnRead[] = [];
    const routes = kv({ [peerCallKvKey(key)]: entry, [servingPolicyKvKey('acme/crm')]: policy });
    const resolve = createPeerCallResolver(directory(), { kv: routes, cache: new RouteMemoryCache(), mode: 'on', observe: (r) => reads.push(r) });
    await resolve(caller, 'acme/crm');
    await resolve(caller, 'acme/crm');
    await resolve({ ...caller, depth: PEER_CALL_DEPTH_MAX }, 'acme/crm');
    await resolve(caller, 'acme/ledger');
    expect(reads.map((r) => r.source)).toEqual(['kv', 'memory']);
  });

  it('the worker writes one `on` line per read wherever ROUTES is bound, and none when it is not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AT);
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const dispatch = { get: () => ({ fetch: async () => Response.json({ result: { ok: 1 } }) }) };
      // The worker's memory is module-wide, so each run calls from its own scope: every key is fresh.
      const run = async (bound: boolean, scopeId: string) => {
        logged.mockClear();
        const routes = kv({ [peerCallKvKey({ ...key, callerScopeId: scopeId })]: entry, [servingPolicyKvKey('acme/crm')]: policy });
        const env = { PLATFORM_SECRET: 's', WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: directory(), DISPATCH: dispatch, ...(bound ? { ROUTES: routes } : {}) } as unknown as Env;
        await handlePeerCall(env, { ...caller, scopeId }, { vertical: 'acme/crm', operation: 'customer/list' });
        return logged.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('peer-read-model'));
      };
      const [A, B] = ['01JZ0000000000000000CA11R3', '01JZ0000000000000000CA11R4'];
      expect(await run(false, A)).toEqual([]);
      expect((await run(true, B)).map((l) => JSON.parse(l))).toEqual([
        { router: 'peer-read-model', mode: 'on', key: { ...key, callerScopeId: B }, source: 'kv', outcome: 'dispatch', at: '2026-12-05T10:00:00.000Z', durationMs: 0 },
      ]);
    } finally {
      logged.mockRestore();
      vi.useRealTimers();
    }
  });
});
