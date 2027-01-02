import { describe, expect, it, vi } from 'vitest';
import {
  createReadModelRouteResolver,
  RouteMemoryCache,
  ROUTE_MEMORY_TTL_MS,
  ROUTE_NEGATIVE_TTL_MS,
  routeKvKey,
  type RouteEntry,
} from '@substrat-run/adapter-cloudflare/routing';
import { ROUTER_REQUEST_POINT } from '@substrat-run/contracts';
import worker, { type Env } from '../src/worker.js';
import { TEST_ROUTER_KEY } from './wire-key.js';

/**
 * #3395: the router reads routes from the KV read model the control plane publishes, falling back
 * to the directory. What must hold: a stale answer is bounded, a miss asks the directory (and asks
 * it to publish), and nothing request-bound outlives its request. The router has no other mode: with
 * `ROUTES` bound it reads the read model, unbound the directory alone.
 */

const T = '01JZ0000000000000000000001';
const S = '01JZ0000000000000000000002';

const entry = (hostname: string, over: Partial<RouteEntry> = {}): RouteEntry => ({
  v: 1,
  tenant_id: T,
  scope_id: S,
  vertical_slug: 'fsm',
  surface: 'app',
  region: null,
  primary: true,
  scope_hostnames: [hostname],
  dispatch: { kind: 'none' },
  ...over,
});

function kv(entries: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(entries));
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
  };
}

/**
 * A directory that enforces what workerd enforces: a stub belongs to the request that created it,
 * and using it from a later one throws. `beginRequest()` marks a request boundary.
 */
function directory(rows: Record<string, ReturnType<typeof entry> | undefined>) {
  let request = 0;
  const reads: Array<{ hostname: string; publish: boolean }> = [];
  const ns = {
    idFromName: () => 'id',
    get: () => {
      const bornIn = request;
      return {
        readRoute: async (hostname: string, opts?: { publish?: boolean }) => {
          if (bornIn !== request) throw new Error('Cannot perform I/O on behalf of a different request.');
          reads.push({ hostname, publish: opts?.publish === true });
          const r = rows[hostname];
          return r ? { ...r, deployment_ref: null, outbound_json: null, calls_json: null, scope_stores_json: null } : undefined;
        },
      };
    },
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { reads, beginRequest: () => (request += 1) });
}

describe('#3395: the router reads routes from the read model', () => {
  it('serves a published route without asking the directory, and a stale one only within its bound', async () => {
    let now = 1_000;
    const host = 'bound.example.com';
    const routes = kv({ [routeKvKey(host)]: entry(host) });
    const dir = directory({}); // suspended: the directory routes nothing
    const resolve = createReadModelRouteResolver({ controlPlane: dir, kv: routes, cache: new RouteMemoryCache(), mode: 'on', now: () => now });

    expect(await resolve(host)).toMatchObject({ tenantId: T, scopeId: S });
    expect(dir.reads).toEqual([]);

    // The suspension is published as a refusal. An isolate that read the route keeps it at most
    // ROUTE_MEMORY_TTL_MS (KV's own edge cache is the other half of the stated bound)…
    routes.store.set(routeKvKey(host), { v: 1, refused: true });
    now += ROUTE_MEMORY_TTL_MS - 1;
    expect(await resolve(host)).toMatchObject({ scopeId: S });
    now += 2;
    // …and then refuses it from KV, without falling back to the directory.
    expect(await resolve(host)).toBeUndefined();
    expect(dir.reads).toEqual([]);
  });

  it('a miss asks the directory to publish; an unknown hostname is remembered briefly, then asked again', async () => {
    let now = 1_000;
    const known = 'known.example.com';
    const dir = directory({ [known]: entry(known) });
    const resolve = createReadModelRouteResolver({ controlPlane: dir, kv: kv(), cache: new RouteMemoryCache(), mode: 'on', now: () => now });

    // Several requests, each its own: nothing the first created is used by a later one.
    for (let i = 0; i < 3; i++) {
      dir.beginRequest();
      expect(await resolve('Known.Example.com')).toMatchObject({ scopeId: S });
      expect(await resolve('nobody.example.com')).toBeUndefined();
      // Past both TTLs, so each round asks the directory afresh.
      now += Math.max(ROUTE_MEMORY_TTL_MS, ROUTE_NEGATIVE_TTL_MS) + 1;
    }
    expect(dir.reads.filter((r) => r.hostname === known)).toEqual(Array(3).fill({ hostname: known, publish: true }));
    expect(dir.reads.filter((r) => r.hostname === 'nobody.example.com')).toHaveLength(3);

    // Within the negative TTL, the directory is not asked again.
    await resolve('nobody.example.com');
    await resolve('nobody.example.com');
    expect(dir.reads.filter((r) => r.hostname === 'nobody.example.com')).toHaveLength(4);
  });

  it('a serving route whose vertical policy is missing is a miss, never a route without its policy', async () => {
    const host = 'policy.example.com';
    const dir = directory({ [host]: entry(host) });
    const routes = kv({ [routeKvKey(host)]: entry(host, { dispatch: { kind: 'serving', ref: 'fsm-serving', vertical: 'fsm' } }) });
    const resolve = createReadModelRouteResolver({ controlPlane: dir, kv: routes, cache: new RouteMemoryCache(), mode: 'on' });
    expect(await resolve(host)).toMatchObject({ scopeId: S, deploymentRef: null });
    expect(dir.reads).toEqual([{ hostname: host, publish: true }]);
  });

  it('every request line and datapoint records how the route was read and what answered (#3707)', async () => {
    const vertical = { fetch: vi.fn(async () => new Response('ok')) } as unknown as Fetcher;
    const points: Array<{ blobs?: string[] }> = [];
    const base = { WIRE_ROUTER_KEY: TEST_ROUTER_KEY, VERTICAL_FSM: vertical, ANALYTICS: { writeDataPoint: (p: { blobs?: string[] }) => points.push(p) } };
    const blob = (ordinal: string) => Number(ordinal.slice('blob'.length)) - 1;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const recorded = async (host: string, env: Record<string, unknown>) => {
      log.mockClear();
      points.length = 0;
      const res = await worker.fetch(new Request(`https://${host}/`), { ...base, ...env } as unknown as Env, {
        waitUntil: () => {}, passThroughOnException: () => {},
      } as unknown as ExecutionContext);
      expect(res.status).toBe(200);
      const line = log.mock.calls.map(([l]) => JSON.parse(String(l))).find((l) => l.router === 'request');
      const p = points[0]!.blobs!;
      // The datapoint says what the line says.
      expect([p[blob(ROUTER_REQUEST_POINT.routeMode)], p[blob(ROUTER_REQUEST_POINT.routeSource)]]).toEqual([line.routeMode, line.routeSource]);
      return `${line.routeMode}/${line.routeSource}`;
    };
    try {
      // Bound, `on`: KV, then this isolate's memory; a hostname KV does not hold, the directory. A
      // secret left set under a retired name is not read, whatever it says (K-72, row #46).
      const host = 'path.example.com';
      const retired = { ROUTE_READ_MODEL: 'off', ROUTE_READ_MODEL_DEFAULT: 'off', PEER_READ_MODEL: 'off' };
      const on = { CONTROL_PLANE: directory({}), ROUTES: kv({ [routeKvKey(host)]: entry(host) }), ...retired };
      expect(await recorded(host, on)).toBe('on/kv');
      expect(await recorded(host, on)).toBe('on/memory');
      const missed = 'missed.example.com';
      expect(await recorded(missed, { ...on, CONTROL_PLANE: directory({ [missed]: entry(missed) }) })).toBe('on/directory');

      // KV failing is the directory's answer, never a refusal.
      const failing = 'kv-down.example.com';
      const down = { get: vi.fn(async () => { throw new Error('KV unavailable'); }) };
      expect(await recorded(failing, { ...on, CONTROL_PLANE: directory({ [failing]: entry(failing) }), ROUTES: down })).toBe('on/directory');

      // No namespace bound, the directory answers alone: recorded as `off`.
      const other = 'other.example.com';
      expect(await recorded(other, { CONTROL_PLANE: directory({ [other]: entry(other) }) })).toBe('off/directory');
    } finally {
      log.mockRestore();
    }
  });
});
