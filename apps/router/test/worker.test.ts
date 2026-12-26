import { describe, expect, it, vi } from 'vitest';
import { PROBLEM_CONTENT_TYPE, RESPONSE_SIZE, ROUTER_REQUEST_POINT, SCOPE_GATE_REASONS, SERVING_HELD_DETAIL, substratError } from '@substrat-run/contracts';
import { problemFor } from '@substrat-run/vertical-host';
import worker, { type Env } from '../src/worker.js';

/**
 * The router's job is small and the ways it can be wrong are not: forwarding to the
 * wrong vertical, or letting a caller name its own tenant, both read as "it works"
 * right up until they don't.
 */

const T = '01JZ0000000000000000000001';
const S = '01JZ0000000000000000000002';
/** Every env below holds the shared secret: without one the router refuses to dispatch (#966). */
const SECRET = 'shhh';

interface Row {
  tenant_id: string;
  scope_id: string;
  vertical_slug: string | null;
  surface: string;
  region: string | null;
  status: string;
  deployment_ref?: string | null;
  outbound_json?: string | null;
  public_read_json?: string | null;
  primary?: boolean;
  scope_hostnames?: string[];
  sign_in_issuer?: string | null;
  sign_in_client_id?: string | null;
  serving_held_until?: string | null;
}

const row = (over: Partial<Row> = {}): Row => ({
  tenant_id: T,
  scope_id: S,
  vertical_slug: 'fsm',
  surface: 'app',
  region: null,
  status: 'active',
  ...over,
});

/**
 * A control-plane namespace that enforces what workerd enforces.
 *
 * A Durable Object stub is an I/O object owned by the request that created it. Using
 * one from an earlier request throws "Cannot perform I/O on behalf of a different
 * request" — and only from the SECOND request onward, so a suite that sends one
 * request per test cannot see it. That is exactly how this shipped, and why the fake
 * models the constraint instead of merely counting calls.
 *
 * `beginRequest()` marks a request boundary, the way a new invocation would.
 */
function directory(rows: Record<string, Row>) {
  let request = 0;
  let stubs = 0;
  const ns = {
    idFromName: () => 'id',
    get: () => {
      stubs += 1;
      const bornIn = request;
      return {
        readRoute: async (hostname: string) => {
          if (bornIn !== request) {
            throw new Error(
              'Cannot perform I/O on behalf of a different request. I/O objects ' +
                '(such as streams, request/response bodies, and others) created in the ' +
                'context of one request handler cannot be accessed from a different ' +
                "request's handler.",
            );
          }
          // The real read filters `h.status = 'active'` in SQL, so a hostname that is
          // not active is never handed out — the fake models that, not a JS guard the
          // router no longer has.
          const row = rows[hostname];
          return row?.status === 'active' ? row : undefined;
        },
      };
    },
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, {
    beginRequest: () => {
      request += 1;
    },
    stubs: () => stubs,
  });
}

/** A vertical that echoes back what it was asked, so we can assert on the assertion. */
/** A vertical that answers `ok` with the given response headers, and records what it was sent. */
function spyVertical(headers: Record<string, string> = {}): { binding: Fetcher; seen: () => Request } {
  let last: Request | undefined;
  return {
    binding: {
      fetch: async (req: Request) => {
        last = req;
        return new Response('ok', { headers });
      },
    } as unknown as Fetcher,
    seen: () => {
      if (!last) throw new Error('vertical was never called');
      return last;
    },
  };
}

const get = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe('router', () => {
  it('resolves the hostname and forwards to that vertical', async () => {
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;

    const res = await worker.fetch(get('https://acme.example.com/api/repairs'), env);

    expect(res.status).toBe(200);
    const seen = fsm.seen();
    expect(seen.headers.get('x-substrat-tenant')).toBe(T);
    expect(seen.headers.get('x-substrat-scope')).toBe(S);
    expect(seen.headers.get('x-substrat-surface')).toBe('app');
    expect(seen.headers.get('x-substrat-vertical')).toBe('fsm');
    // The path and method survive — this is a forward, not a redirect.
    expect(new URL(seen.url).pathname).toBe('/api/repairs');
  });

  it('STRIPS a client-supplied assertion before making its own', async () => {
    // The whole trust boundary in one test. If a caller can smuggle these through,
    // the vertical serves whichever tenant the caller named.
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;

    await worker.fetch(
      get('https://acme.example.com/', {
        'x-substrat-tenant': '01JZ00000000000000000000EV',
        'x-substrat-scope': '01JZ00000000000000000000IL',
        'x-substrat-router': 'i-guessed-the-secret',
        'x-substrat-surface': 'back-office',
      }),
      env,
    );

    const seen = fsm.seen();
    expect(seen.headers.get('x-substrat-tenant')).toBe(T);
    expect(seen.headers.get('x-substrat-scope')).toBe(S);
    expect(seen.headers.get('x-substrat-surface')).toBe('app');
    // The router's own signature is forwarded — the caller's guess must not
    // survive as one.
    expect(seen.headers.get('x-substrat-router')).toBe(SECRET);
  });

  it("drops a caller's own platform credential and wire proof before the vertical, on a platform path too", async () => {
    // The credential and the proof are the platform's to write, so a caller's own copy never arrives.
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;

    await worker.fetch(
      new Request('https://acme.example.com/internal/export?scopeId=x', {
        headers: {
          'x-substrat-platform': 'made-up',
          'x-substrat-wire-envelope': 'forged-envelope',
          'x-substrat-wire-signature': 'forged-signature',
        },
      }),
      env,
    );

    const seen = fsm.seen();
    expect(seen.headers.get('x-substrat-platform')).toBeNull();
    expect(seen.headers.get('x-substrat-wire-envelope')).toBeNull();
    expect(seen.headers.get('x-substrat-wire-signature')).toBeNull();
  });

  it('refuses to dispatch at all without ROUTER_SECRET (#966)', async () => {
    // Fail closed. An unsigned forward is one a vertical must refuse, so a router
    // deployed without its secret is an outage to make loud here, not a 400 from
    // every vertical with no explanation.
    const fsm = spyVertical();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = {
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
      // ROUTER_SECRET intentionally unset.
    } as unknown as Env;

    try {
      const res = await worker.fetch(get('https://acme.example.com/api/repairs'), env);
      expect(res.status).toBe(500);
      expect(() => fsm.seen()).toThrow(/never called/);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ROUTER_SECRET'));
      // The body names nothing about the tenant it did not resolve.
      expect(await res.text()).not.toContain('acme');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('preserves headers it does not own', async () => {
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;

    await worker.fetch(
      get('https://acme.example.com/', { cookie: 'session=abc', 'x-request-id': 'r1' }),
      env,
    );

    expect(fsm.seen().headers.get('cookie')).toBe('session=abc');
    expect(fsm.seen().headers.get('x-request-id')).toBe('r1');
  });

  it('presents the router secret on every forward', async () => {
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;

    await worker.fetch(get('https://acme.example.com/'), env);
    expect(fsm.seen().headers.get('x-substrat-router')).toBe(SECRET);
  });

  it('sends two surfaces of one scope to the binding, distinguished by header', async () => {
    // A scope fronts a storefront and a back office. Same vertical, same data,
    // different app — the vertical needs to be told which.
    const shop = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({
        'shop.example.com': row({ vertical_slug: 'shop', surface: 'storefront' }),
        'admin.shop.example.com': row({ vertical_slug: 'shop', surface: 'back-office' }),
      }),
      VERTICAL_SHOP: shop.binding,
    } as unknown as Env;

    await worker.fetch(get('https://shop.example.com/'), env);
    expect(shop.seen().headers.get('x-substrat-surface')).toBe('storefront');

    await worker.fetch(get('https://admin.shop.example.com/'), env);
    expect(shop.seen().headers.get('x-substrat-surface')).toBe('back-office');
  });

  // -- dispatch on the bound version (orchestration.md §5.4) -----------------

  it('dispatches on the scope bound version through the namespace', async () => {
    let dispatched: string | undefined;
    const fsm = spyVertical();
    const DISPATCH = {
      get: (name: string) => {
        dispatched = name;
        return fsm.binding;
      },
    };
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row({ deployment_ref: 'fsm-01ky535a' }) }),
      DISPATCH,
    } as unknown as Env;
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => void logs.push(line));

    try {
      const res = await worker.fetch(get('https://acme.example.com/api/x'), env);
      expect(res.status).toBe(200);
      // It dispatched on the deploymentRef, not the slug.
      expect(dispatched).toBe('fsm-01ky535a');
      expect(fsm.seen().headers.get('x-substrat-tenant')).toBe(T);
      expect(fsm.seen().headers.get('x-substrat-scope')).toBe(S);
      // K-58, #3373: its line names the script it was handed to, which the readiness report compares
      // with the `wire` lines that script's entry wrote.
      expect(JSON.parse(logs.find((l) => l.includes('"router":"request"'))!)).toMatchObject({ deploymentRef: 'fsm-01ky535a', status: 200 });
    } finally {
      logSpy.mockRestore();
    }
  });

  // -- the outbound policy rides the dispatch (#303, D-46) -------------------

  it('hands the resolved outbound surface to the egress worker as a dispatch parameter', async () => {
    // The egress worker can only enforce what the dispatch carries: if this stops being
    // passed, every vertical silently reverts to unenforced egress — a failure that looks
    // exactly like success from every other angle. So the parameter is pinned here.
    let options: { outbound?: Record<string, unknown> } | undefined;
    const fsm = spyVertical();
    const DISPATCH = {
      get: (_name: string, _args?: unknown, opts?: { outbound?: Record<string, unknown> }) => {
        options = opts;
        return fsm.binding;
      },
    };
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({
        'acme.example.com': row({
          deployment_ref: 'fsm-01ky535a',
          outbound_json: JSON.stringify(['api.scrive.com', '*.googleapis.com']),
          public_read_json: JSON.stringify({ maxBytes: 4096 }),
        }),
      }),
      DISPATCH,
    } as unknown as Env;

    await worker.fetch(get('https://acme.example.com/api/x'), env);

    expect(options?.outbound?.OUTBOUND_POLICY).toEqual({
      slug: 'fsm',
      tenant: T,
      hosts: ['api.scrive.com', '*.googleapis.com'],
      // D-86: the version's public read, from the same read as its hosts.
      publicRead: { maxBytes: 4096 },
      // #1706: the rest of the caller's identity, for a peer call this dispatch might make.
      // A request off the internet starts a chain, so its depth is 0.
      scope: S,
      calls: null,
      // #2207: a row from a control-plane DO that predates the column names no store.
      stores: [],
      depth: 0,
      // #2005: a row from a control-plane DO that predates the field says nothing, which
      // resolves primary — the skew window `routeTarget` documents.
      primary: true,
      // #2005: the address this dispatch serves, and every address of its scope — the ones a
      // non-primary scope may write to. A pre-field directory row carries no set.
      hostname: 'acme.example.com',
      hostnames: [],
      // K-67: a row that records no sign-in (or predates the columns) carries none.
      signIn: null,
      // B5: the deployment dispatched, so a store call it makes can be confirmed with its scope.
      deploymentRef: 'fsm-01ky535a',
    });
  });

  it("hands the scope's recorded sign-in to the egress worker, which a person's token is verified against (K-67)", async () => {
    let options: { outbound?: Record<string, unknown> } | undefined;
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({
        'acme.example.com': row({
          deployment_ref: 'fsm-01ky535a',
          sign_in_issuer: 'https://auth.acme.example.com',
          sign_in_client_id: 'fsm-client',
        }),
      }),
      DISPATCH: {
        get: (_name: string, _args?: unknown, opts?: { outbound?: Record<string, unknown> }) => {
          options = opts;
          return fsm.binding;
        },
      },
    } as unknown as Env;

    await worker.fetch(get('https://acme.example.com/api/x'), env);

    expect(options?.outbound?.OUTBOUND_POLICY).toMatchObject({
      signIn: { issuer: 'https://auth.acme.example.com', clientId: 'fsm-client' },
    });
  });

  it("answers a held team's route with a neutral 503 until the hold's end, recorded under the tenant as serving_held, and serves once it lapses (D-88)", async () => {
    const points: Array<{ indexes?: string[]; blobs?: string[] }> = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const fsm = spyVertical();
    const hosts = {
      'held.example.com': row({ serving_held_until: until }),
      'lapsed.example.com': row({ serving_held_until: '2000-01-01T00:00:00.000Z' }),
    };
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory(hosts),
      VERTICAL_FSM: fsm.binding,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;

    try {
      const res = await worker.fetch(get('https://held.example.com/api/repairs'), env);
      expect(res.status).toBe(503);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      const retry = Number(res.headers.get('retry-after'));
      expect(Number.isInteger(retry) && retry > 3_500 && retry <= 3_600, `retry-after ${retry}`).toBe(true);
      // Neutral to whoever asked: no reason, no tenant, no amount.
      expect(await res.json()).toMatchObject({ status: 503, detail: SERVING_HELD_DETAIL });
      expect(() => fsm.seen()).toThrow(/never called/);
      expect(points).toHaveLength(1);
      expect(points[0]!.indexes).toEqual([T]);
      expect(points[0]!.blobs).toContain('serving_held');

      expect((await worker.fetch(get('https://lapsed.example.com/api/repairs'), env)).status).toBe(200);
    } finally {
      logSpy.mockRestore();
    }
  });

  // #2005: the egress worker refuses a non-primary scope's third-party subrequests, so the
  // dispatch has to say which kind of scope it is serving — ferried from the directory read,
  // which decides it (the contract suite pins that decision on both adapters).
  it("ferries the scope's hostname set from the directory to the egress worker", async () => {
    let options: { outbound?: Record<string, unknown> } | undefined;
    const fsm = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({
        'acme.example.com': row({ deployment_ref: 'fsm-01ky535a', primary: false, scope_hostnames: ['acme.example.com', 'api.acme.example.com'] }),
      }),
      DISPATCH: {
        get: (_name: string, _args?: unknown, opts?: { outbound?: Record<string, unknown> }) => {
          options = opts;
          return fsm.binding;
        },
      },
    } as unknown as Env;
    await worker.fetch(get('https://acme.example.com/api/x'), env);
    expect(options?.outbound?.OUTBOUND_POLICY).toMatchObject({
      primary: false,
      hostname: 'acme.example.com',
      hostnames: ['acme.example.com', 'api.acme.example.com'],
    });
  });

  for (const primary of [true, false]) {
    it(`ferries the directory's primary=${primary} to the egress worker`, async () => {
      let options: { outbound?: Record<string, unknown> } | undefined;
      const fsm = spyVertical();
      const env = {
        ROUTER_SECRET: SECRET,
        CONTROL_PLANE: directory({ 'acme.example.com': row({ deployment_ref: 'fsm-01ky535a', primary }) }),
        DISPATCH: {
          get: (_name: string, _args?: unknown, opts?: { outbound?: Record<string, unknown> }) => {
            options = opts;
            return fsm.binding;
          },
        },
      } as unknown as Env;
      await worker.fetch(get('https://acme.example.com/api/x'), env);
      expect(options?.outbound?.OUTBOUND_POLICY).toMatchObject({ primary });
    });
  }

  it('passes hosts: null for a version pushed before the declaration existed', async () => {
    // Unenforced, not deny-all — the egress worker meters it and lets it through, so a
    // pre-#303 fleet keeps working until each vertical re-pushes.
    let options: { outbound?: Record<string, unknown> } | undefined;
    const fsm = spyVertical();
    const DISPATCH = {
      get: (_name: string, _args?: unknown, opts?: { outbound?: Record<string, unknown> }) => {
        options = opts;
        return fsm.binding;
      },
    };
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row({ deployment_ref: 'fsm-01ky535a' }) }),
      DISPATCH,
    } as unknown as Env;

    await worker.fetch(get('https://acme.example.com/api/x'), env);

    expect(options?.outbound?.OUTBOUND_POLICY).toMatchObject({ hosts: null });
  });

  it('falls back to the static binding when the scope has no bound version', async () => {
    const fsm = spyVertical();
    const DISPATCH = {
      get: () => {
        throw new Error('should not dispatch a route with no version');
      },
    };
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }), // no deployment_ref
      DISPATCH,
      VERTICAL_FSM: fsm.binding,
    } as unknown as Env;
    expect((await worker.fetch(get('https://acme.example.com/'), env)).status).toBe(200);
  });

  it('maps a dashed slug to its binding name', async () => {
    const bikes = spyVertical();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'bikes.example.com': row({ vertical_slug: 'bike-shop' }) }),
      VERTICAL_BIKE_SHOP: bikes.binding,
    } as unknown as Env;

    expect((await worker.fetch(get('https://bikes.example.com/'), env)).status).toBe(200);
  });

  it('returns the neutral 404 without dispatch when the directory withdraws a route (#1713)', async () => {
    // Lifecycle policy is exercised against the real DO in hostname-lifecycle.test.ts.
    // Here the boundary is the directory's undefined result, without new wire fields.
    const readRoute = vi.fn().mockResolvedValue(row({ deployment_ref: 'active-script' }));
    const fetch = vi.fn(async () => new Response('active'));
    const dispatch = vi.fn(() => ({ fetch }));
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: {
        idFromName: () => 'control-plane', get: () => ({ readRoute }),
      },
      DISPATCH: { get: dispatch },
    } as unknown as Env;
    expect(await (await worker.fetch(get('https://lifecycle.example.com/'), env)).text()).toBe('active');
    readRoute.mockResolvedValue(undefined);
    dispatch.mockClear();
    fetch.mockClear();
    const response = await worker.fetch(get('https://lifecycle.example.com/'), env);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'not_found', detail: 'No application is configured for this hostname.' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a vertical answers a scope-gate refusal exactly as this router answers a non-serving hostname (#113)', async () => {
    // The race the two must agree on: the router read the directory while the scope still served,
    // and the vertical's gate met it suspended (or unrecorded). Both are the public edge.
    const readRoute = vi.fn().mockResolvedValue(undefined);
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: { idFromName: () => 'control-plane', get: () => ({ readRoute }) },
      DISPATCH: { get: vi.fn() },
    } as unknown as Env;
    const routed = await worker.fetch(get('https://held.example.com/'), env);
    expect(routed.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    const detail = ((await routed.json()) as { detail: string }).detail;
    const refusals = [
      substratError('conflict', 'scope not active (status: suspended): 01S', { reason: SCOPE_GATE_REASONS.notActive }),
      substratError('conflict', 'tenant not active (status: deleting): 01T', { reason: SCOPE_GATE_REASONS.notActive }),
      substratError('not_found', 'scope has no tenant record: (01T, 01S)', { reason: SCOPE_GATE_REASONS.unrecorded }),
    ];
    for (const refusal of refusals) {
      const { status, body } = problemFor(refusal);
      expect(status).toBe(routed.status);
      expect(body.code).toBe('not_found');
      expect(body.detail).toBe(detail);
      // Nothing of the refusal's own sentence (the status word, the ids) reaches the caller.
      expect(JSON.stringify(body)).not.toMatch(/suspended|deleting|01S|01T|tenant record/);
    }
  });

  it('404s an unknown hostname', async () => {
    const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE:directory({}) } as unknown as Env;
    expect((await worker.fetch(get('https://nobody.example.com/'), env)).status).toBe(404);
  });

  it('404s a hostname that is bound but not yet active', async () => {
    // Still validating DNS, or its certificate failed. From outside, all the same:
    // which of those it is belongs in the console, not in a public response.
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'soon.example.com': row({ status: 'pending' }) }),
      VERTICAL_FSM: spyVertical().binding,
    } as unknown as Env;
    expect((await worker.fetch(get('https://soon.example.com/'), env)).status).toBe(404);
  });

  it('502s when the map names a vertical nothing is bound to', async () => {
    // Our misconfiguration, not the caller's, so it must not read as 404.
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'orphan.example.com': row({ vertical_slug: 'ghost' }) }),
    } as unknown as Env;
    const res = await worker.fetch(get('https://orphan.example.com/'), env);
    expect(res.status).toBe(502);
    // A problem document (#113), `error` beside `detail`, like every refusal a vertical answers.
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({ status: 502, detail: 'This application is not available.', error: 'This application is not available.' });
  });

  it('500s a router with no secret as a problem document, before any lookup', async () => {
    const res = await worker.fetch(get('https://acme.example.com/'), {} as unknown as Env);
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({ status: 500, detail: 'This router is not configured.' });
  });

  it('does not leak which tenant a 404 nearly matched', async () => {
    const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE:directory({ 'acme.example.com': row() }) } as unknown as Env;
    const body = await (await worker.fetch(get('https://typo.example.com/'), env)).text();
    expect(body).not.toContain(T);
    expect(body).not.toContain('acme');
  });

  // -- transient dispatch failures (K-28's second finding) -------------------

  /** A vertical that fails the first N attempts the way a cold colo does. */
  function flakyVertical(failures: number, message = 'Worker not found.') {
    let attempts = 0;
    return {
      binding: {
        fetch: async () => {
          attempts += 1;
          if (attempts <= failures) throw new Error(message);
          return new Response('ok');
        },
      } as unknown as Fetcher,
      attempts: () => attempts,
    };
  }

  const envWith = (binding: Fetcher) =>
    ({
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: binding,
    }) as unknown as Env;

  it('retries once when the vertical is briefly not found', async () => {
    // The window we measured was ~15s and self-healing. Failing the tenant outright,
    // which is Cloudflare's documented advice for this error, would turn a
    // propagation gap into a hard error for whoever landed in a cold colo.
    const fsm = flakyVertical(1);
    const res = await worker.fetch(get('https://acme.example.com/'), envWith(fsm.binding));
    expect(res.status).toBe(200);
    expect(fsm.attempts()).toBe(2);
  });

  it('gives up after one retry rather than hanging on a script that is really gone', async () => {
    // Same error, permanent cause: a deleted vertical or a bad channel pointer. A
    // misconfiguration must fail fast, not retry forever.
    const fsm = flakyVertical(99);
    const res = await worker.fetch(get('https://acme.example.com/'), envWith(fsm.binding));
    expect(res.status).toBe(502);
    expect(fsm.attempts()).toBe(2);
  });

  it('does NOT retry a request with a body', async () => {
    // If the first attempt reached the vertical, replaying it could run the same
    // mutation twice. A double-charged customer is worse than a 502.
    const fsm = flakyVertical(1);
    const post = new Request('https://acme.example.com/api/orders', {
      method: 'POST',
      body: JSON.stringify({ total: '100.00' }),
    });
    await expect(worker.fetch(post, envWith(fsm.binding))).rejects.toThrow(/Worker not found/);
    expect(fsm.attempts()).toBe(1);
  });

  it('does not retry an unrelated error', async () => {
    // Only the propagation signature is retryable. Retrying real bugs hides them
    // and doubles their blast radius.
    const fsm = flakyVertical(1, 'TypeError: undefined is not a function');
    await expect(worker.fetch(get('https://acme.example.com/'), envWith(fsm.binding))).rejects.toThrow(
      /TypeError/,
    );
    expect(fsm.attempts()).toBe(1);
  });

  // K-58, #3373: the request line names the deployment only when an attempt reached it, so the
  // readiness report never counts the propagation gap as traffic its entry should have judged.
  it.each([
    ['a retry that reaches it', 1, 'GET', 'fsm-01ky535a'],
    ['both attempts not found', 99, 'GET', undefined],
    ['a request with a body, not retried', 1, 'POST', undefined],
  ] as const)('a namespace dispatch through the propagation gap: %s', async (_case, failures, method, named) => {
    const fsm = flakyVertical(failures);
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => void logs.push(line));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row({ deployment_ref: 'fsm-01ky535a' }) }),
      DISPATCH: { get: () => fsm.binding },
    } as unknown as Env;
    try {
      const request = new Request('https://acme.example.com/api/orders', method === 'POST' ? { method, body: '{}' } : {});
      await worker.fetch(request, env).catch(() => undefined);
      const line = JSON.parse(logs.find((l) => l.includes('"router":"request"'))!) as Record<string, unknown>;
      expect(line['deploymentRef']).toBe(named);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('re-asserts the node on the retry, rather than reusing a consumed request', async () => {
    let seen: Request | undefined;
    let attempts = 0;
    const binding = {
      fetch: async (req: Request) => {
        attempts += 1;
        if (attempts === 1) throw new Error('Worker not found.');
        seen = req;
        return new Response('ok');
      },
    } as unknown as Fetcher;
    await worker.fetch(get('https://acme.example.com/'), envWith(binding));
    expect(seen?.headers.get('x-substrat-tenant')).toBe(T);
    expect(seen?.headers.get('x-substrat-scope')).toBe(S);
  });

  it('builds a fresh Durable Object stub for EVERY request', async () => {
    // The regression. A stub cached across requests throws "Cannot perform I/O on
    // behalf of a different request" — but not until the second request, so the
    // first one succeeds and it looks healthy. Only the namespace may be held.
    const cp = directory({ 'acme.example.com': row() });
    const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE:cp, VERTICAL_FSM: spyVertical().binding } as unknown as Env;

    for (let i = 0; i < 3; i++) {
      cp.beginRequest();
      await worker.fetch(get('https://acme.example.com/'), env);
    }

    expect(cp.stubs()).toBe(3);
  });

  it('serves the second request as well as the first', async () => {
    // Stated separately from the stub count because this is the SYMPTOM: production
    // returned 1101 on every request after the first, while the first looked fine.
    const cp = directory({ 'acme.example.com': row() });
    const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE:cp, VERTICAL_FSM: spyVertical().binding } as unknown as Env;

    cp.beginRequest();
    expect((await worker.fetch(get('https://acme.example.com/'), env)).status).toBe(200);
    // The one that returned 1101 in production.
    cp.beginRequest();
    expect((await worker.fetch(get('https://acme.example.com/'), env)).status).toBe(200);
  });

  it('meters every resolved request: tenant-keyed datapoint + structured log line', async () => {
    // design/observability.md §4.2/§4.3 — the router stamps the one dimension
    // Cloudflare cannot know (which tenant). Blob/double order is a published shape.
    const points: Array<{ indexes?: string[]; blobs?: string[]; doubles?: number[] }> = [];
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: spyVertical().binding,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;

    try {
      const res = await worker.fetch(
        get('https://acme.example.com/api/repairs', { 'cf-ray': '8f2ab-ARN' }),
        env,
      );
      expect(res.status).toBe(200);

      expect(points).toHaveLength(1);
      expect(points[0]!.indexes).toEqual([T]);
      expect(points[0]!.blobs).toEqual(['fsm', S, 'app', '2xx', '8f2ab-ARN', '', '', '', 'info', '', '', '', 'off', 'directory']);
      const [durationMs, status] = points[0]!.doubles!;
      expect(status).toBe(200);
      expect(durationMs).toBeGreaterThanOrEqual(0);

      const line = JSON.parse(logs.find((l) => l.includes('"router":"request"'))!);
      expect(line).toMatchObject({
        tenantId: T,
        scopeId: S,
        vertical: 'fsm',
        surface: 'app',
        hostname: 'acme.example.com',
        rayId: '8f2ab-ARN',
        status: 200,
        routeMode: 'off',
        routeSource: 'directory',
      });
      // A static binding is no namespace script: the line names no deployment.
      expect(line).not.toHaveProperty('deploymentRef');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('writes every field at the ordinal ROUTER_REQUEST_POINT publishes, which every reader of the dataset names (#2501)', async () => {
    // The request rollup reads tenant, vertical and scope by these ordinals, one query a day for
    // the whole fleet; a field written anywhere else would be billed to the wrong key silently.
    const points: Array<{ indexes?: string[]; blobs?: string[]; doubles?: number[] }> = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: spyVertical({
        'x-substrat-invocation-record': 'operation=repairs%2Fclose&problemCode=conflict&principalKind=user&entityTypes=repair%2Cvisit&route=POST+%2Fapi%2Frepairs%2F%3Aid&processStates=repair%3Aclosed%2Cvisit%3Adone',
      }).binding,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;
    const at = (p: (typeof points)[number], ordinal: string): unknown => {
      const [, kind, n] = /^(index|blob|double)(\d+)$/.exec(ordinal)!;
      return (kind === 'index' ? p.indexes : kind === 'blob' ? p.blobs : p.doubles)?.[Number(n) - 1];
    };

    try {
      expect((await worker.fetch(get('https://acme.example.com/api/repairs/close', { 'cf-ray': '8f2ab-ARN' }), env)).status).toBe(200);
      expect(points).toHaveLength(1);
      const p = points[0]!;
      const read = Object.fromEntries(
        Object.entries(ROUTER_REQUEST_POINT).map(([name, ordinal]) => [name, at(p, ordinal)]),
      );
      expect(read).toEqual({
        tenantId: T,
        vertical: 'fsm',
        scopeId: S,
        surface: 'app',
        statusClass: '2xx',
        rayId: '8f2ab-ARN',
        operation: 'repairs/close',
        problemCode: 'conflict',
        principalKind: 'user',
        level: 'warn',
        entityTypes: 'repair,visit',
        route: 'POST /api/repairs/:id',
        processStates: 'repair:closed,visit:done',
        // #3707: no ROUTES namespace bound, so the directory answered, recorded as `off`.
        routeMode: 'off',
        routeSource: 'directory',
        durationMs: expect.any(Number),
        status: 200,
        // 'ok' with no Content-Length: a size the router does not know, written as 0 beside its code.
        responseBytes: 0,
        responseSize: RESPONSE_SIZE.unknown,
      });
      // Nothing is written that the layout does not name, so no ordinal is in use unpublished.
      const written = (p.indexes?.length ?? 0) + (p.blobs?.length ?? 0) + (p.doubles?.length ?? 0);
      expect(written).toBe(Object.keys(ROUTER_REQUEST_POINT).length);

      // The router's own failure is metered at the same ordinals: with no deployment to answer, a
      // 502, filed under 5xx, which is how the rollup keeps platform errors apart from served
      // requests. (Its 429 refusal is pinned the same way in rate-limit.test.ts.)
      const failing = { ...env, VERTICAL_FSM: undefined } as unknown as Env;
      expect((await worker.fetch(get('https://acme.example.com/'), failing)).status).toBe(502);
      expect(at(points[1]!, ROUTER_REQUEST_POINT.statusClass)).toBe('5xx');
      expect(at(points[1]!, ROUTER_REQUEST_POINT.status)).toBe(502);
      expect(at(points[1]!, ROUTER_REQUEST_POINT.tenantId)).toBe(T);
      expect(at(points[1]!, ROUTER_REQUEST_POINT.scopeId)).toBe(S);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('meters the size of what it hands back: a range at its span, its own refusal at its length (#3709)', async () => {
    const points: Array<{ indexes?: string[]; blobs?: string[]; doubles?: number[] }> = [];
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: {
        fetch: async () => new Response(new Uint8Array(4096), { status: 206, headers: { 'content-range': 'bytes 8192-12287/150000000' } }),
      } as unknown as Fetcher,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;
    const size = (p: (typeof points)[number]) => ({
      bytes: p.doubles![Number(ROUTER_REQUEST_POINT.responseBytes.slice('double'.length)) - 1],
      code: p.doubles![Number(ROUTER_REQUEST_POINT.responseSize.slice('double'.length)) - 1],
    });

    try {
      expect((await worker.fetch(get('https://acme.example.com/episode.mp3', { range: 'bytes=8192-12287' }), env)).status).toBe(206);
      expect(size(points[0]!)).toEqual({ bytes: 4096, code: RESPONSE_SIZE.known });
      expect(JSON.parse(logs.find((l) => l.includes('"router":"request"'))!)).toMatchObject({ status: 206, responseBytes: 4096 });

      const failing = { ...env, VERTICAL_FSM: undefined } as unknown as Env;
      const refused = await worker.fetch(get('https://acme.example.com/'), failing);
      expect(refused.status).toBe(502);
      const length = (await refused.arrayBuffer()).byteLength;
      expect(Number(refused.headers.get('content-length'))).toBe(length);
      expect(size(points[1]!)).toEqual({ bytes: length, code: RESPONSE_SIZE.known });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("meters the vertical's record from its header, and never lets the header out (#1904)", async () => {
    const points: Array<{ indexes?: string[]; blobs?: string[]; doubles?: number[] }> = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: spyVertical({
        'x-substrat-invocation-record': 'operation=repairs%2Fclose&problemCode=conflict&principalKind=user',
        'x-kept': 'yes',
      }).binding,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;

    try {
      const res = await worker.fetch(get('https://acme.example.com/api/repairs/close'), env);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
      expect(res.headers.get('x-substrat-invocation-record')).toBeNull();
      expect(res.headers.get('x-kept')).toBe('yes');
      // The index is still the tenant the ROUTER resolved; the level is the router's, and a
      // problem code on a 200 files it as a warning.
      expect(points[0]!.indexes).toEqual([T]);
      expect(points[0]!.blobs!.slice(5)).toEqual(['repairs/close', 'conflict', 'user', 'warn', '', '', '', 'off', 'directory']);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('meters the failure paths too — a 502 with no binding, and an unmetered 404', async () => {
    const points: Array<{ blobs?: string[]; doubles?: number[] }> = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      // No VERTICAL_FSM binding → dispatch answers 502; that must still be metered.
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) },
    } as unknown as Env;

    try {
      expect((await worker.fetch(get('https://acme.example.com/'), env)).status).toBe(502);
      expect(points).toHaveLength(1);
      expect(points[0]!.blobs?.[3]).toBe('5xx');
      expect(points[0]!.blobs?.[8]).toBe('error');
      expect(points[0]!.doubles?.[1]).toBe(502);

      // An unresolved hostname has no tenant to write under — no datapoint.
      expect((await worker.fetch(get('https://unknown.example.com/'), env)).status).toBe(404);
      expect(points).toHaveLength(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('a metering failure never fails the request', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: spyVertical().binding,
      ANALYTICS: {
        writeDataPoint: () => {
          throw new Error('daily limit exceeded');
        },
      },
    } as unknown as Env;

    try {
      expect((await worker.fetch(get('https://acme.example.com/'), env)).status).toBe(200);
    } finally {
      logSpy.mockRestore();
    }
  });
});

/**
 * A routed request's body. workerd neuters an incoming body once the response to it is sent, so a
 * body the vertical answered without reading (a scanner's POST to a path the app does not serve) can
 * no longer be read by anyone. Handed on as it came, the runtime's pump into the dispatch read it
 * anyway, and production charged the router's trace an uncaught `TypeError: Can't read from request
 * stream after response has been sent.` on requests that ended ok. The router pumps the body itself
 * and holds that pump, so the end is its to let go of. `request-body/` holds the same in workerd.
 */
describe('a routed request body', () => {
  it('is pumped by the router, which lets a body the vertical never read end quietly', async () => {
    // node has neither of workerd's native streams; a plain TransformStream stands in for both.
    vi.stubGlobal('IdentityTransformStream', TransformStream);
    vi.stubGlobal('FixedLengthStream', TransformStream);
    try {
      let incoming!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start: (controller) => void (incoming = controller) });
      const tasks: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => void tasks.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
      const unread = { fetch: async () => new Response('not here', { status: 404 }) } as unknown as Fetcher;
      const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE: directory({ 'acme.example.com': row() }), VERTICAL_FSM: unread } as unknown as Env;
      const post = new Request('https://acme.example.com/wp-json/batch/v1', { method: 'POST', body, duplex: 'half' } as RequestInit);

      expect((await worker.fetch(post, env, ctx)).status).toBe(404);
      expect(tasks).toHaveLength(1);
      // The response is sent: workerd fails the next read of the incoming body.
      incoming.error(new TypeError("Can't read from request stream after response has been sent."));
      await expect(Promise.all(tasks)).resolves.toEqual([undefined]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * The router kick (platform-intents.md §"router kick"). A vertical that just enqueued a
 * platform intent flags its response with `x-substrat-platform-request`; the router — the
 * one hop that already knows the resolved (tenant, scope) — pings the control plane to
 * drain that scope now. It is out of band (ctx.waitUntil) and best-effort: the user's
 * response is returned untouched, and a missing/failed kick just falls back to the sweep.
 */
describe('the trace a routed request carries (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  const route = async (headers: Record<string, string>) => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => void logs.push(line));
    const fsm = spyVertical();
    const env = { ROUTER_SECRET: SECRET, CONTROL_PLANE: directory({ 'acme.example.com': row() }), VERTICAL_FSM: fsm.binding } as unknown as Env;
    try {
      await worker.fetch(get('https://acme.example.com/api/repairs', headers), env);
    } finally {
      logSpy.mockRestore();
    }
    const line = JSON.parse(logs.find((l) => l.includes('"router":"request"'))!) as { traceId?: string };
    return { sent: fsm.seen().headers, line };
  };

  it('keeps an incoming trace under a span of its own, with the caller’s tracestate, and names it on its line', async () => {
    const { sent, line } = await route({ traceparent: `00-${TRACE}-00f067aa0ba902b7-01`, tracestate: 'acme=1' });
    expect(sent.get('traceparent')).toMatch(new RegExp(`^00-${TRACE}-(?!00f067aa0ba902b7)[0-9a-f]{16}-01$`));
    expect(sent.get('tracestate')).toBe('acme=1');
    expect(line.traceId).toBe(TRACE);
  });

  it.each([
    ['none', {}],
    ['a malformed one', { traceparent: `00-${TRACE.toUpperCase()}-00f067aa0ba902b7-01`, tracestate: 'acme=1' }],
    ['a repeated one', { traceparent: `00-${TRACE}-00f067aa0ba902b7-01, 00-${TRACE}-00f067aa0ba902b7-01` }],
  ])('starts a trace for a request carrying %s, and drops its tracestate', async (_, headers) => {
    const { sent, line } = await route(headers);
    const trace = sent.get('traceparent')!;
    expect(trace).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(trace.toLowerCase()).not.toContain(TRACE);
    expect(sent.has('tracestate')).toBe(false);
    expect(line.traceId).toBe(trace.slice(3, 35));
  });
});

describe('router kick (platform-intents)', () => {
  /** A vertical that flags a freshly-enqueued platform intent on its response. */
  const verticalFlaggingIntent = (): Fetcher =>
    ({
      fetch: async () =>
        new Response('accepted', { status: 202, headers: { 'x-substrat-platform-request': '1' } }),
    }) as unknown as Fetcher;

  /** Collect `ctx.waitUntil` tasks so the test can await the out-of-band kick. */
  function collectingCtx() {
    const tasks: Promise<unknown>[] = [];
    return {
      ctx: {
        waitUntil: (p: Promise<unknown>) => tasks.push(p),
        passThroughOnException: () => {},
      } as unknown as ExecutionContext,
      settle: () => Promise.all(tasks),
    };
  }

  /** A control-plane worker binding that records the kick it receives. */
  function kickSpy() {
    const calls: Array<{ url: string; secret: string | null; body: unknown }> = [];
    return {
      binding: {
        fetch: async (req: Request) => {
          calls.push({
            url: req.url,
            secret: req.headers.get('x-substrat-platform'),
            body: await req.json(),
          });
          return new Response(JSON.stringify({ drained: 1, done: 1, failed: 0, pending: 0 }));
        },
      } as unknown as Fetcher,
      calls: () => calls,
    };
  }

  it('drains the RESOLVED scope when the vertical flags a platform intent', async () => {
    const kick = kickSpy();
    const { ctx, settle } = collectingCtx();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: verticalFlaggingIntent(),
      ROUTER_KICKS: kick.binding,
    } as unknown as Env;

    // The user's response comes back immediately — the kick is out of band — and without the
    // flag, which is the vertical's word to the router (its value may be an internal scope id).
    const res = await worker.fetch(get('https://acme.example.com/api/sites'), env, ctx);
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('accepted');
    expect(res.headers.get('x-substrat-platform-request')).toBeNull();

    await settle();
    expect(kick.calls()).toHaveLength(1);
    const call = kick.calls()[0]!;
    expect(new URL(call.url).pathname).toBe('/internal/drain-scope');
    expect(call.secret).toBeNull(); // the binding names the router; no credential travels
    // The RESOLVED node from the directory, never anything the caller could name.
    expect(call.body).toEqual({ tenantId: T, scopeId: S, platformRequests: true, exports: false });
  });

  it('passes the scope the intent flag names beside the resolved one, never in its place', async () => {
    // A worker serving several scopes under one hostname picks the scope per request, so its
    // intents can sit in a scope other than the routed one; the flag's value names it.
    const named = '01JZ0000000000000000000003';
    const kicked = async (value: string) => {
      const kick = kickSpy();
      const { ctx, settle } = collectingCtx();
      const env = {
        ROUTER_SECRET: SECRET,
        CONTROL_PLANE: directory({ 'acme.example.com': row() }),
        VERTICAL_FSM: { fetch: async () => new Response('accepted', { status: 202, headers: { 'x-substrat-platform-request': value } }) },
        ROUTER_KICKS: kick.binding,
      } as unknown as Env;
      await worker.fetch(get('https://acme.example.com/api/sites'), env, ctx);
      await settle();
      return kick.calls()[0]!.body;
    };
    expect(await kicked(named)).toEqual({ tenantId: T, scopeId: S, platformRequests: true, exports: false, namedScopeId: named });
    // The routed scope itself, `1`, or anything that is not a scope id names nothing.
    for (const value of [S, '1', 'not-a-scope']) {
      expect(await kicked(value)).toEqual({ tenantId: T, scopeId: S, platformRequests: true, exports: false });
    }
  });

  it('a kick that throws is not asked again another way, a control plane worker bound beside it included, and the response is unaffected', async () => {
    const { ctx, settle } = collectingCtx();
    const worker_ = kickSpy(); // what an older config bound as CONTROL_PLANE_KICK, with the secret beside it
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: verticalFlaggingIntent(),
      ROUTER_KICKS: { fetch: async () => Promise.reject(new TypeError('no such entrypoint')) } as unknown as Fetcher,
      CONTROL_PLANE_KICK: worker_.binding,
      PLATFORM_SECRET: 'sekret',
    } as unknown as Env;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await worker.fetch(get('https://acme.example.com/api/sites'), env, ctx)).status).toBe(202);
      await settle();
      expect(worker_.calls()).toEqual([]);
      // One bounded line names the scope and why, and no credential (#966: never a silent fifteen minutes).
      const lines = errors.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('router-kick-failed'));
      expect(lines.map((l) => JSON.parse(l))).toEqual([{ substrat: 'router-kick-failed', scopeId: S, reason: 'TypeError: no such entrypoint' }]);
      expect(lines.join('')).not.toContain('sekret');
    } finally {
      errors.mockRestore();
    }
  });

  it.each([400, 404, 500, 503, 202])('a kick answered %i writes the failed line with its status unless ok, and its body is cancelled', async (status) => {
    const { ctx, settle } = collectingCtx();
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: verticalFlaggingIntent(),
      ROUTER_KICKS: { fetch: async () => new Response(body, { status }) } as unknown as Fetcher,
    } as unknown as Env;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await worker.fetch(get('https://acme.example.com/api/sites'), env, ctx)).status).toBe(202);
      await settle();
      const lines = errors.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('router-kick-failed'));
      expect(lines.map((l) => JSON.parse(l))).toEqual(status < 300 ? [] : [{ substrat: 'router-kick-failed', scopeId: S, status, reason: `answered ${status}` }]);
      expect(cancelled).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });

  it('does NOT kick when the response carries no platform-intent flag', async () => {
    const kick = kickSpy();
    const { ctx, settle } = collectingCtx();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: spyVertical().binding, // a plain 200, no flag
      ROUTER_KICKS: kick.binding,
    } as unknown as Env;

    await worker.fetch(get('https://acme.example.com/'), env, ctx);
    await settle();
    expect(kick.calls()).toHaveLength(0);
  });

  /**
   * #1705 PR 2: a response that committed an event another vertical imports asks the control
   * plane to run that producer's outgoing edges now. The flag is a RESPONSE header; the kick
   * names the scope this router resolved.
   */
  describe('exported events (#1705)', () => {
    const envWith = (vertical: Fetcher, kick: ReturnType<typeof kickSpy>) =>
      ({
        ROUTER_SECRET: SECRET,
        CONTROL_PLANE: directory({ 'acme.example.com': row() }),
        VERTICAL_FSM: vertical,
        ROUTER_KICKS: kick.binding,
      }) as unknown as Env;

    it('kicks the RESOLVED scope with `exports` when the vertical flags an exported event', async () => {
      const kick = kickSpy();
      const { ctx, settle } = collectingCtx();
      const vertical = spyVertical({ 'x-substrat-exported-events': '1' });
      const res = await worker.fetch(get('https://acme.example.com/api/invoke'), envWith(vertical.binding, kick), ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-substrat-exported-events')).toBeNull();
      await settle();
      expect(kick.calls()).toHaveLength(1);
      expect(new URL(kick.calls()[0]!.url).pathname).toBe('/internal/drain-scope');
      expect(kick.calls()[0]!.body).toEqual({ tenantId: T, scopeId: S, platformRequests: false, exports: true });
    });

    it('carries both flags when the response raised both', async () => {
      const kick = kickSpy();
      const { ctx, settle } = collectingCtx();
      const vertical = spyVertical({ 'x-substrat-exported-events': '1', 'x-substrat-platform-request': '1' });
      await worker.fetch(get('https://acme.example.com/api/invoke'), envWith(vertical.binding, kick), ctx);
      await settle();
      expect(kick.calls().map((c) => c.body)).toEqual([
        { tenantId: T, scopeId: S, platformRequests: true, exports: true },
      ]);
    });

    it('a caller cannot forge the kick: the flag on a REQUEST is stripped before the vertical and starts nothing', async () => {
      const kick = kickSpy();
      const { ctx, settle } = collectingCtx();
      // The vertical flags nothing. The caller sets the flag, and a spoofed scope beside it.
      const vertical = spyVertical({});
      const forged = new Request('https://acme.example.com/api/invoke', {
        headers: {
          'x-substrat-exported-events': '1',
          'x-substrat-platform-request': '1',
          'x-substrat-scope': '01JZZZZZZZZZZZZZZZZZZZZZZZ',
        },
      });
      await worker.fetch(forged, envWith(vertical.binding, kick), ctx);
      await settle();
      expect(kick.calls()).toHaveLength(0);
      // Nor did the vertical ever see it, so no harness could echo it back as its own.
      const seen = vertical.seen();
      expect(seen.headers.get('x-substrat-exported-events')).toBeNull();
      expect(seen.headers.get('x-substrat-platform-request')).toBeNull();
      expect(seen.headers.get('x-substrat-scope')).toBe(S);
    });
  });

  it('writes no error when the kick is simply not wired (dev / self-host / regional)', async () => {
    const { ctx, settle } = collectingCtx();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: verticalFlaggingIntent(),
      // No ROUTER_KICKS binding at all: the documented dev / self-host / regional shape.
    } as unknown as Env;

    try {
      expect((await worker.fetch(get('https://acme.example.com/api/sites'), env, ctx)).status).toBe(202);
      await settle();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

/**
 * #1923: the router arms the per-response field walk on a sampled fraction of requests, by a
 * header under the stripped prefix. Off unless its rate says otherwise.
 */
describe('field-coverage sampling (#1923)', () => {
  const HEADER = 'x-substrat-field-coverage';
  const envAt = (rate: string | undefined, binding: Fetcher) =>
    ({
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory({ 'acme.example.com': row() }),
      VERTICAL_FSM: binding,
      ...(rate === undefined ? {} : { FIELD_COVERAGE_SAMPLE_RATE: rate }),
    }) as unknown as Env;

  it('sends no header with no rate configured, and never draws a number', async () => {
    const random = vi.spyOn(Math, 'random');
    try {
      const fsm = spyVertical();
      await worker.fetch(get('https://acme.example.com/'), envAt(undefined, fsm.binding));
      expect(fsm.seen().headers.get(HEADER)).toBeNull();
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });

  it('strips a caller-supplied copy, whatever the rate', async () => {
    for (const rate of [undefined, '0', 'nonsense', '5']) {
      const fsm = spyVertical();
      await worker.fetch(get('https://acme.example.com/', { [HEADER]: 'on' }), envAt(rate, fsm.binding));
      expect(fsm.seen().headers.get(HEADER), String(rate)).toBeNull();
    }
  });

  /** The router's own request lines, as `record` writes them. */
  async function withRouterLines<T>(fn: () => Promise<T>) {
    const lines: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((first: unknown) => {
      if (typeof first === 'string' && first.includes('"router":"request"')) lines.push(JSON.parse(first));
    });
    try {
      return { result: await fn(), lines };
    } finally {
      spy.mockRestore();
    }
  }

  it("arms every request at rate 1 with a fresh dispatch id, which the router's own line carries", async () => {
    const fsm = spyVertical();
    const { lines } = await withRouterLines(() => worker.fetch(get('https://acme.example.com/'), envAt('1', fsm.binding)));
    const id = fsm.seen().headers.get(HEADER);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(fsm.seen().headers.get('x-substrat-router')).toBe(SECRET);
    // The provenance a reader joins on: this tenant, this app, this id — written by the router.
    expect(lines).toEqual([expect.objectContaining({ tenantId: T, vertical: 'fsm', fieldCoverageId: id, fieldCoverageRate: 1 })]);

    const again = spyVertical();
    await withRouterLines(() => worker.fetch(get('https://acme.example.com/'), envAt('1', again.binding)));
    expect(again.seen().headers.get(HEADER)).not.toBe(id);
  });

  it("an unsampled request's router line carries no id", async () => {
    const fsm = spyVertical();
    const { lines } = await withRouterLines(() => worker.fetch(get('https://acme.example.com/'), envAt(undefined, fsm.binding)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty('fieldCoverageId');
    expect(lines[0]).not.toHaveProperty('fieldCoverageRate');
  });

  it('arms a request only when it falls inside the rate', async () => {
    const random = vi.spyOn(Math, 'random');
    try {
      random.mockReturnValue(0.009);
      const inside = spyVertical();
      await worker.fetch(get('https://acme.example.com/'), envAt('0.01', inside.binding));
      expect(inside.seen().headers.get(HEADER)).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

      random.mockReturnValue(0.01);
      const outside = spyVertical();
      await worker.fetch(get('https://acme.example.com/'), envAt('0.01', outside.binding));
      expect(outside.seen().headers.get(HEADER)).toBeNull();
    } finally {
      random.mockRestore();
    }
  });

  it('draws once per request, so a retried dispatch is the same request in or out of the sample', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const sent: Array<string | null> = [];
    let attempts = 0;
    const flaky = {
      fetch: async (req: Request) => {
        sent.push(req.headers.get(HEADER));
        if (++attempts === 1) throw new Error('Worker not found.');
        return new Response('ok');
      },
    } as unknown as Fetcher;
    try {
      const { lines } = await withRouterLines(() => worker.fetch(get('https://acme.example.com/'), envAt('0.5', flaky)));
      expect(lines.map((l) => l['fieldCoverageId'])).toEqual([sent[0]]);
      expect(sent[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(sent).toEqual([sent[0], sent[0]]);
      expect(random).toHaveBeenCalledTimes(1);
    } finally {
      random.mockRestore();
    }
  });
});

describe('client geo (#3708)', () => {
  const env = (fsm: ReturnType<typeof spyVertical>) =>
    ({ ROUTER_SECRET: SECRET, CONTROL_PLANE: directory({ 'acme.example.com': row() }), VERTICAL_FSM: fsm.binding }) as unknown as Env;
  /** A request as the edge hands it over, `cf` attached the way workerd attaches it. */
  const fromEdge = (cf: unknown, headers: Record<string, string> = {}) => Object.assign(get('https://acme.example.com/', headers), { cf });
  const FORGED = { 'x-substrat-geo-country': 'US', 'X-Substrat-Geo-Region': 'US-CA', 'x-substrat-geo-continent': 'NA', 'x-substrat-geo-asn': '15169' };
  const geoOf = (req: Request) => Object.fromEntries([...req.headers].filter(([name]) => name.startsWith('x-substrat-geo-')));

  it("asserts the edge's country, ISO 3166-2 region and continent in place of a caller's, and nothing finer", async () => {
    const fsm = spyVertical();
    const cf = { country: 'SE', regionCode: 'AB', region: 'Stockholm County', city: 'Stockholm', continent: 'EU', postalCode: '111 20', latitude: '59.33', asn: 1257 };
    await worker.fetch(fromEdge(cf, FORGED), env(fsm));
    expect(geoOf(fsm.seen())).toEqual({ 'x-substrat-geo-country': 'SE', 'x-substrat-geo-region': 'SE-AB', 'x-substrat-geo-continent': 'EU' });
  });

  it.each([
    ['no edge metadata at all', undefined],
    ['metadata the edge could not place', { country: 'XX', regionCode: 'AB', continent: 'T1' }],
  ])("strips a caller's geo and asserts none with %s", async (_why, cf) => {
    const fsm = spyVertical();
    await worker.fetch(fromEdge(cf, FORGED), env(fsm));
    expect(geoOf(fsm.seen())).toEqual({});
  });
});
