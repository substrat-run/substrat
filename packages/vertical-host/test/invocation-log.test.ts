import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  fieldCoverageArmed,
  INVOCATION_RECORD_KEY,
  invocationLog,
  type InvocationLogLine,
  type InvocationRecord,
  invocationStampOf,
  scopeStoreInvocationObserver,
  STORE_CALL_LOG_CAP,
  withInvocationLog,
} from '../src/invocation-log.js';
import { invocationLevelOf } from '@substrat-run/contracts/invocation-record';
import type { StoreRequest } from '@substrat-run/contracts';
import { callScopeStore, observeStoreCall, type ScopeStoreStubOptions } from '@substrat-run/kernel';

/** A store stub built the way both adapters build theirs: observed, then sent. */
function storeStub(answer: (request: StoreRequest) => unknown, options?: ScopeStoreStubOptions) {
  return {
    invoke: (operation: string, input?: unknown) =>
      observeStoreCall('GRAPH', operation, () => callScopeStore(async (r) => answer(r), operation, input), options?.onStoreCall),
  };
}

/**
 * The middleware's whole output is a `console.log` line, so the suite captures the
 * console rather than asserting on a return value — the line IS the contract, and a
 * reader filters on its exact key names.
 */
function capture() {
  const lines: InvocationLogLine[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    const [first] = args;
    if (typeof first === 'string') {
      try {
        const parsed = JSON.parse(first);
        if (parsed?.substrat === 'invocation') lines.push(parsed);
        return;
      } catch {
        /* not ours — fall through */
      }
    }
    original(...(args as []));
  };
  return { lines, restore: () => void (console.log = original) };
}

const SECRET = 'router-sekret';
// Valid 26-char ULIDs (Crockford base32 — no I/L/O/U). The ids are PARSED now, so a
// placeholder string would be refused as a malformed assertion and write no line.
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';

/** The headers the router asserts on every dispatched request — signature included. */
const routed = {
  'x-substrat-router': SECRET,
  'x-substrat-tenant': TENANT,
  'x-substrat-scope': SCOPE,
  'x-substrat-vertical': 'acme/widgets',
  'x-substrat-surface': 'app',
};

type Env = { ROUTER_SECRET?: string; ALLOW_DEV_NODE?: string };
const ENV: Env = { ROUTER_SECRET: SECRET };

function appWith(handler: (app: Hono<{ Bindings: Env }>) => void) {
  const app = new Hono<{ Bindings: Env }>();
  app.use(
    '*',
    invocationLog<Env>({
      routerSecret: (env) => env.ROUTER_SECRET,
      allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
    }),
  );
  handler(app);
  return app;
}

describe('invocationLog', () => {
  it('stamps tenant and scope on a routed request', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      const res = await app.request('/api/me', { headers: routed }, ENV);
      expect(res.status).toBe(200);
      expect(cap.lines).toHaveLength(1);
      expect(cap.lines[0]).toMatchObject({
        substrat: 'invocation',
        tenantId: TENANT,
        scopeId: SCOPE,
        vertical: 'acme/widgets',
        surface: 'app',
        method: 'GET',
        path: '/api/me',
        status: 200,
        threw: false,
      });
      // `toHaveLength` above does not narrow the index for the compiler, so name it.
      const [line] = cap.lines;
      expect(line?.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      cap.restore();
    }
  });

  it.each([
    ['/api/attachment-upl%6Fads/note/01J/%73bup_link', '/api/attachment-uploads/note/01J/[redacted]'],
    ['/api/attachment-d%6Fwnloads/att-1/%73bdl_link', '/api/attachment-downloads/att-1/[redacted]'],
    ['/api/m%65', '/api/me'],
    ['/api/attachment-upl%256Fads/note/01J/%2573bup_link', '/api/attachment-uploads/note/01J/[redacted]'],
    ['/api/a%2Fb', '/api/a/b'],
    ['/api/a%25b', '/api/a%b'],
    ['/api/x/%25252561/sbup_link', '/api/x/…'],
    ['/api/x/%E0%A4%A/sbup_link/rest', '/api/x/…'],
    ['/%E0%A4%A', '/…'],
  ])('logs %s in the one normal form the routes read it in, as %s', async (path, logged) => {
    const cap = capture();
    try {
      const app = appWith((a) => a.all('*', (c) => c.json({ ok: true })));
      await app.request(path, { headers: routed }, ENV);
      expect(cap.lines.map((l) => l.path)).toEqual([logged]);
    } finally {
      cap.restore();
    }
  });

  /**
   * The rule that keeps the read side honest (§4.3): a line with no tenant is never
   * shown to a tenant, so a line with no tenant is never written. An un-routed local
   * invocation carries no asserted headers and there is no tenant it could belong to.
   */
  it('writes NO line when the request carries no asserted tenant', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      await app.request('/api/me', {}, ENV);
      expect(cap.lines).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });

  /**
   * THE isolation test. K-26's boundary is that a vertical's script has no public route
   * — a deployment fact, with `workers.dev` on by default — so a header nobody signed is
   * a CLAIM, not an assertion. Writing the line from it meant anyone who could reach the
   * script could file their request under a tenant of their choosing, and the read path
   * treats a stamped line as proof that the invocation was that tenant's: it admits the
   * invocation's other lines, which carry no tenant of their own, into that tenant's
   * view. A forged stamp is chosen text on somebody else's dashboard.
   */
  it('writes NO line for an unsigned assertion, however complete it looks', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      const { 'x-substrat-router': _signature, ...forged } = routed;
      await app.request('/api/me', { headers: forged }, ENV);
      expect(cap.lines).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });

  it('writes NO line when the signature is not this worker’s secret', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      await app.request('/api/me', { headers: { ...routed, 'x-substrat-router': 'guessed' } }, ENV);
      expect(cap.lines).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });

  /**
   * #966's rule, now on this side too: a worker deployed without its secret cannot verify
   * anything, so it trusts nothing. The feature going quiet is the visible failure; the
   * alternative is an open door that looks like it is working.
   */
  it('writes NO line when this worker holds no secret to verify against', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      await app.request('/api/me', { headers: routed }, {});
      expect(cap.lines).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });

  /** The one legitimate exception, and it is the vertical's own `ALLOW_DEV_NODE`. */
  it('accepts an unsigned assertion on an un-routed dev instance', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      const { 'x-substrat-router': _signature, ...unsigned } = routed;
      await app.request('/api/me', { headers: unsigned }, { ALLOW_DEV_NODE: 'true' });
      expect(cap.lines).toHaveLength(1);
      expect(cap.lines[0]).toMatchObject({ tenantId: TENANT, scopeId: SCOPE });
    } finally {
      cap.restore();
    }
  });

  /** An id that is not a ULID is not an id — the same refusal `readRoutedNode` makes. */
  it('writes NO line for a malformed id, and never fails the request for it', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      const res = await app.request('/api/me', { headers: { ...routed, 'x-substrat-tenant': 'not-a-ulid' } }, ENV);
      // The request is answered exactly as it would have been — logging fails closed and
      // silently, never by turning a 200 into an error.
      expect(res.status).toBe(200);
      expect(cap.lines).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });

  /**
   * The credential-leak guard. An OIDC vertical's query strings carry `code`, `state`
   * and single-use tokens; the platform's own internal calls carry tenant and scope ids.
   * None of it may reach a log store read by a wider audience than the request had.
   */
  it('never records the query string', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/callback', (c) => c.text('ok')));
      await app.request('/callback?code=SECRET_AUTH_CODE&state=xyz', { headers: routed }, ENV);
      const [line] = cap.lines;
      expect(line?.path).toBe('/callback');
      // Assert on the WHOLE serialized line, not just `path`: the guarantee is that the
      // secret is absent from the record, not merely from the field we remembered to check.
      expect(JSON.stringify(line)).not.toContain('SECRET_AUTH_CODE');
      expect(JSON.stringify(line)).not.toContain('state');
    } finally {
      cap.restore();
    }
  });

  /**
   * #2762: the `path` facet groups by this, so it must be the app's route table and never
   * the request: a catch-all middleware registered before AND after the handler does not
   * displace the handler's pattern, a request no route answered names the wildcard, nothing
   * the caller sent reaches it, and an over-long pattern is capped where the record caps.
   */
  it('names the route that answered by its registered pattern, never by what was called', async () => {
    const cap = capture();
    try {
      const long = `/api/${'x'.repeat(200)}`;
      const app = appWith((a) => {
        a.use('/api/*', (_c, next) => next());
        a.get('/api/lists/:id', (c) => c.text('ok'));
        a.get(long, (c) => c.text('ok'));
        a.use('*', (_c, next) => next());
      });
      for (const url of ['/api/lists/SECRET_ID?token=SECRET_QUERY', '/.well-known/oauth-protected-resource', long]) {
        await app.request(url, { headers: routed }, ENV);
      }
      expect(cap.lines.map((l) => [l.status, l.route])).toEqual([
        [200, 'GET /api/lists/:id'],
        [404, 'GET /*'],
        [200, `GET ${long}`.slice(0, 128)],
      ]);
      expect(JSON.stringify(cap.lines[0]?.route)).not.toMatch(/SECRET/);
    } finally {
      cap.restore();
    }
  });

  it('names a method outside the standard set OTHER, on a matched route and on a request no route answered', async () => {
    const cap = capture();
    try {
      const app = appWith((a) => a.on('PROPFIND', '/api/dav', (c) => c.text('ok')));
      await app.request('/api/dav', { method: 'PROPFIND', headers: routed }, ENV);
      await app.request('/nowhere', { method: 'BREW', headers: routed }, ENV);
      expect(cap.lines.map((l) => [l.status, l.route])).toEqual([
        [200, 'OTHER /api/dav'],
        [404, 'OTHER /*'],
      ]);
    } finally {
      cap.restore();
    }
  });

  it('replaces a route a handler wrote into the record with the pattern that answered', async () => {
    const cap = capture();
    try {
      const app = appWith((a) =>
        a.get('/api/items/:id', (c) => {
          (c.get(INVOCATION_RECORD_KEY as never) as { route?: string }).route = c.req.path;
          return c.text('ok');
        }),
      );
      await app.request('/api/items/7', { headers: routed }, ENV);
      expect(cap.lines.map((l) => l.route)).toEqual(['GET /api/items/:id']);
    } finally {
      cap.restore();
    }
  });

  it('keeps the route of the innermost app when an app it calls mounts the middleware too', async () => {
    const cap = capture();
    try {
      const inner = appWith((a) => a.get('/inner/items/:id', (c) => c.text('ok')));
      const outer = appWith((a) => a.all('/inner/*', (c) => inner.fetch(c.req.raw, c.env)));
      await outer.request('/inner/items/7', { headers: routed }, ENV);
      expect(cap.lines.map((l) => l.route)).toEqual(['GET /inner/items/:id']);
    } finally {
      cap.restore();
    }
  });

  /**
   * A throw still produces a line — that invocation is exactly the one a tenant is
   * looking for — and it carries the status `onError` MAPPED the error to, because Hono
   * composes the error handler inside the chain rather than around it. Pinned as a test
   * because the opposite is the natural guess, and guessing it would have put `null` on
   * every error line.
   */
  it('records the status onError mapped a throw to', async () => {
    const cap = capture();
    try {
      const boom = new Error('kaboom');
      const app = appWith((a) =>
        a.get('/api/explode', () => {
          throw boom;
        }),
      );
      let seen: unknown;
      app.onError((err, c) => {
        seen = err;
        return c.json({ error: 'mapped' }, 500);
      });
      const res = await app.request('/api/explode', { headers: routed }, ENV);
      expect(res.status).toBe(500);
      // The envelope still got the original error — the middleware swallowed nothing.
      expect(seen).toBe(boom);
      expect(cap.lines[0]).toMatchObject({ status: 500, threw: false, path: '/api/explode' });
    } finally {
      cap.restore();
    }
  });

  /** A vertical's own output is unstamped; correlation is by request id, not by content. */
  it('does not disturb a vertical’s own console output', async () => {
    const cap = capture();
    try {
      const app = appWith((a) =>
        a.get('/api/noisy', (c) => {
          console.log('a vertical said something');
          return c.text('ok');
        }),
      );
      await app.request('/api/noisy', { headers: routed }, ENV);
      // Exactly one INVOCATION line; the vertical's own line passed through untouched.
      expect(cap.lines).toHaveLength(1);
    } finally {
      cap.restore();
    }
  });

  // #1746: the per-request record.
  describe('the per-request record (#1746)', () => {
    type RecordEnv = Env & { SUBSTRAT_VERSION_ID?: string };
    const recordApp = (fill: (record: InvocationRecord) => void, status = 200) => {
      const app = new Hono<{ Bindings: RecordEnv; Variables: { [INVOCATION_RECORD_KEY]: InvocationRecord } }>();
      app.use('*', invocationLog<RecordEnv>({ routerSecret: (env) => env.ROUTER_SECRET }));
      app.post('/api/things', (c) => {
        fill(c.get(INVOCATION_RECORD_KEY));
        return c.json({}, status as 200);
      });
      return app;
    };

    it('writes what the handler chain filled in, with distinct types and entities', async () => {
      const cap = capture();
      try {
        const app = recordApp((r) => {
          r.operation = 'things/create';
          r.principalKind = 'principal';
          r.emitted = {
            events: [
              { type: 'thing.created', entity: 'thing:1' },
              { type: 'thing.noted', entity: 'thing:1' },
              { type: 'thing.created', entity: 'thing:2' },
            ],
            total: 30,
          };
        });
        await app.request('/api/things', { method: 'POST', headers: routed }, { ...ENV, SUBSTRAT_VERSION_ID: 'v-1' });
        expect(cap.lines[0]).toMatchObject({
          level: 'info',
          operation: 'things/create',
          problemCode: null,
          principalKind: 'principal',
          eventCount: 30,
          eventTypes: ['thing.created', 'thing.noted'],
          entities: ['thing:1', 'thing:2'],
          entityTypes: 'thing',
          versionId: 'v-1',
        });
      } finally {
        cap.restore();
      }
    });

    it('writes null, never a guess, for what nothing filled in', async () => {
      const cap = capture();
      try {
        await recordApp(() => {}).request('/api/things', { method: 'POST', headers: routed }, ENV);
        expect(cap.lines[0]).toMatchObject({
          level: 'info',
          operation: null,
          problemCode: null,
          principalKind: null,
          // Not 0: nobody said the call emitted nothing.
          eventCount: null,
          eventTypes: [],
          entities: [],
          entityTypes: null,
          versionId: null,
        });
      } finally {
        cap.restore();
      }
    });

    it('files a refused call as a warning, with its code', async () => {
      const cap = capture();
      try {
        const app = recordApp((r) => {
          r.operation = 'things/create';
          r.problemCode = 'permission_denied';
        }, 403);
        await app.request('/api/things', { method: 'POST', headers: routed }, ENV);
        expect(cap.lines[0]).toMatchObject({ level: 'warn', status: 403, problemCode: 'permission_denied' });
      } finally {
        cap.restore();
      }
    });

    it('names the store calls a request made with no observer, and counts past the cap (#2245)', async () => {
      const cap = capture();
      try {
        const secret = 'store-call-secret-value';
        const seen: unknown[] = [];
        const app = recordApp(() => {});
        app.post('/api/stored', async (c) => {
          const store = storeStub((request) => {
            seen.push(request);
            return request.operation === 'missing' ? { error: { code: 'nope', status: 404, body: secret } } : { result: 1 };
          });
          await store.invoke('missing', { note: secret }).catch(() => undefined);
          for (let i = 1; i < STORE_CALL_LOG_CAP + 3; i++) await store.invoke('increment', { note: secret });
          return c.json({});
        });
        await app.request('/api/stored', { method: 'POST', headers: routed }, ENV);
        // The store was handed the input; the line was not.
        expect(JSON.stringify(seen)).toContain(secret);
        const line = cap.lines[0]!;
        expect(line.storeCalls).toHaveLength(STORE_CALL_LOG_CAP);
        expect(line.storeCalls?.[0]).toEqual({ binding: 'GRAPH', operation: 'missing', outcome: 'error', durationMs: expect.any(Number) });
        expect(line.storeCalls?.[1]).toMatchObject({ operation: 'increment', outcome: 'ok' });
        expect(line.storeCallsDropped).toBe(3);
        expect(JSON.stringify(line)).not.toContain(secret);
      } finally {
        cap.restore();
      }
    });

    it('a request with no store calls has neither key, and a passed observer wins (#2245)', async () => {
      const cap = capture();
      try {
        const elsewhere: InvocationRecord = {};
        const app = recordApp(() => {});
        app.post('/api/observed', async (c) => {
          const store = storeStub(() => ({ result: 1 }), scopeStoreInvocationObserver(elsewhere));
          await store.invoke('increment');
          return c.json({});
        });
        await app.request('/api/things', { method: 'POST', headers: routed }, ENV);
        await app.request('/api/observed', { method: 'POST', headers: routed }, ENV);
        expect(cap.lines).toHaveLength(2);
        for (const line of cap.lines) {
          expect(line).not.toHaveProperty('storeCalls');
          expect(line).not.toHaveProperty('storeCallsDropped');
        }
        expect(elsewhere.storeCalls).toEqual([{ binding: 'GRAPH', operation: 'increment', outcome: 'ok', durationMs: expect.any(Number) }]);
      } finally {
        cap.restore();
      }
    });

    it('a store call outside any request is not logged and does not throw (#2245)', async () => {
      const cap = capture();
      try {
        // Run once so the slot exists, then call from outside any request.
        await recordApp(() => {}).request('/api/things', { method: 'POST', headers: routed }, ENV);
        expect(await storeStub(() => ({ result: 7 })).invoke('read')).toBe(7);
        expect(cap.lines).toHaveLength(1);
        expect(cap.lines[0]).not.toHaveProperty('storeCalls');
      } finally {
        cap.restore();
      }
    });
  });

  it('derives the level from how the call ended', () => {
    expect(invocationLevelOf(200, false)).toBe('info');
    expect(invocationLevelOf(404, false)).toBe('warn');
    expect(invocationLevelOf(502, false)).toBe('error');
    expect(invocationLevelOf(null, true)).toBe('error');
    // An in-band failure — an MCP tool error answers 200.
    expect(invocationLevelOf(200, false, 'permission_denied')).toBe('warn');
  });

  // #1893: the platform stamps the request itself, by wrapping the deployed entry.
  describe('withInvocationLog — the platform’s stamp (#1893)', () => {
    const options = { routerSecret: (env: Env) => env.ROUTER_SECRET };
    const request = (path = '/api/things', init: RequestInit = {}) =>
      new Request(`https://acme.example${path}`, { ...init, headers: { ...routed, ...(init.headers as Record<string, string> | undefined) } });

    it('names a store call with no observer, once, when the vertical mounts the middleware too (#2245)', async () => {
      const cap = capture();
      try {
        const bare = withInvocationLog<Env>(
          {
            fetch: async () => {
              await storeStub(() => ({ result: 1 })).invoke('increment');
              return new Response('ok', { status: 201 });
            },
          },
          options,
        );
        await bare.fetch!(request(), ENV, {});
        const app = new Hono<{ Bindings: Env }>();
        app.use('*', invocationLog<Env>(options));
        app.get('/api/things', async (c) => {
          await storeStub(() => ({ result: 1 })).invoke('read');
          return c.text('ok');
        });
        await withInvocationLog<Env>({ fetch: (r, env, ctx) => app.fetch(r as Request, env, ctx as never) }, options).fetch!(request(), ENV, {});
        expect(cap.lines).toHaveLength(2);
        expect(cap.lines[0]?.storeCalls).toEqual([{ binding: 'GRAPH', operation: 'increment', outcome: 'ok', durationMs: expect.any(Number) }]);
        expect(cap.lines[1]?.storeCalls).toEqual([{ binding: 'GRAPH', operation: 'read', outcome: 'ok', durationMs: expect.any(Number) }]);
      } finally {
        cap.restore();
      }
    });

    it('a line that cannot be written never changes the answer or the error', async () => {
      const original = console.log;
      console.log = () => {
        throw new Error('console is gone');
      };
      try {
        const ok = withInvocationLog<Env>({ fetch: async () => new Response('ok', { status: 201 }) }, options);
        expect((await ok.fetch!(request(), ENV, {})).status).toBe(201);
        const boom = new Error('the vertical failed');
        const failing = withInvocationLog<Env>({ fetch: async () => { throw boom; } }, options);
        await expect(failing.fetch!(request(), ENV, {})).rejects.toBe(boom);
      } finally {
        console.log = original;
      }
    });

    it('stamps a worker that mounts nothing, whatever it is written in', async () => {
      const cap = capture();
      try {
        const worker = withInvocationLog<Env>({ fetch: async () => new Response('ok', { status: 201 }) }, options);
        const res = await worker.fetch!(request(), ENV, {});
        expect(res.status).toBe(201);
        expect(cap.lines).toHaveLength(1);
        expect(cap.lines[0]).toMatchObject({ substrat: 'invocation', tenantId: TENANT, scopeId: SCOPE, status: 201, threw: false, level: 'info', path: '/api/things' });
      } finally {
        cap.restore();
      }
    });

    it('writes ONE line when the vertical also mounts the middleware — and hands the chain the platform’s stamp', async () => {
      const cap = capture();
      try {
        let seen: InvocationRecord | undefined;
        const app = new Hono<{ Bindings: Env; Variables: { [INVOCATION_RECORD_KEY]: InvocationRecord } }>();
        app.use('*', invocationLog<Env>(options));
        app.post('/api/things', (c) => {
          seen = c.get(INVOCATION_RECORD_KEY);
          seen.operation = 'things/create';
          return c.json({}, 201);
        });
        const req = request('/api/things', { method: 'POST' });
        await withInvocationLog<Env>(app as never, options).fetch!(req, ENV, {});
        expect(cap.lines).toHaveLength(1);
        // The record the route filled is the one the platform's line was written from.
        expect(seen).toBe(invocationStampOf(req)!.record);
        expect(cap.lines[0]).toMatchObject({ operation: 'things/create', status: 201, invocationId: invocationStampOf(req)!.invocationId });
      } finally {
        cap.restore();
      }
    });

    it('records a throw as an error and re-throws it untouched', async () => {
      const cap = capture();
      try {
        const boom = new Error('boom');
        const worker = withInvocationLog<Env>({ fetch: async () => { throw boom; } }, options);
        await expect(worker.fetch!(request(), ENV, {})).rejects.toBe(boom);
        expect(cap.lines[0]).toMatchObject({ status: null, threw: true, level: 'error' });
      } finally {
        cap.restore();
      }
    });

    it('writes nothing for a request the router did not sign', async () => {
      const cap = capture();
      try {
        const worker = withInvocationLog<Env>({ fetch: async () => new Response('ok') }, options);
        await worker.fetch!(new Request('https://acme.example/x', { headers: { 'x-substrat-tenant': TENANT } }), ENV, {});
        expect(cap.lines).toEqual([]);
      } finally {
        cap.restore();
      }
    });

    it('passes the other handlers through, bound to the worker, and leaves a worker with no fetch alone', async () => {
      const worker = {
        marker: 'me',
        fetch: async () => new Response('ok'),
        scheduled(this: { marker: string }) {
          return this.marker;
        },
      };
      const wrapped = withInvocationLog<Env>(worker as never, options);
      expect((wrapped['scheduled'] as () => string)()).toBe('me');
      const noFetch = { queue: () => 1 };
      expect(withInvocationLog<Env>(noFetch as never, options)).toBe(noFetch);
    });
  });
});

// #1904: the router meters the request with the vertical's record, carried on one header.
describe('the request’s trace id on its line (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  const lineFor = async (headers: Record<string, string>) => {
    const cap = capture();
    try {
      const app = appWith((a) => a.get('/api/me', (c) => c.json({ ok: true })));
      await app.request('/api/me', { headers: { ...routed, ...headers } }, ENV);
      return cap.lines[0] as { traceId?: string };
    } finally {
      cap.restore();
    }
  };

  it('keeps the trace the router sent', async () => {
    expect((await lineFor({ traceparent: `00-${TRACE}-00f067aa0ba902b7-01` })).traceId).toBe(TRACE);
  });

  it.each([
    ['none', {}],
    ['a malformed one', { traceparent: `00-${TRACE}-${'0'.repeat(16)}-01` }],
  ])('starts one when the request carried %s', async (_, headers) => {
    const { traceId } = await lineFor(headers);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(traceId).not.toBe(TRACE);
  });
});

describe('withInvocationLog — the record handed back to the router (#1904)', () => {
  const options = { routerSecret: (env: Env) => env.ROUTER_SECRET };
  const HEADER = 'x-substrat-invocation-record';
  /** A worker whose handler fills the record the way `mountOperations` does. */
  const operationWorker = (fill: InvocationRecord, response = () => new Response('ok')) =>
    withInvocationLog<Env>(
      {
        fetch: async (req) => {
          Object.assign(invocationStampOf(req)!.record, fill);
          return response();
        },
      },
      options,
    );
  const quiet = () => {
    const cap = capture();
    return cap;
  };

  it('carries operation, problem code, principal kind, entity types and process states on a routed request', async () => {
    const cap = quiet();
    try {
      const emitted = {
        events: [{ type: 'ticket.closed', entity: 'ticket:1' }, { type: 'note.added', entity: 'note:9' }],
        total: 2,
        transitions: [{ entity: 'ticket:1', from: 'open', to: 'closed' }],
      };
      const res = (await operationWorker({ operation: 'tickets/close', problemCode: 'conflict', principalKind: 'user', emitted }).fetch!(
        new Request('https://acme.example/api/x', { headers: routed }),
        ENV,
        {},
      )) as Response;
      const carried = new URLSearchParams(res.headers.get(HEADER)!);
      expect(Object.fromEntries(carried)).toEqual({
        operation: 'tickets/close', problemCode: 'conflict', principalKind: 'user', entityTypes: 'note,ticket', processStates: 'ticket:closed',
      });
      // #2762: the line carries the same sets the router meters.
      expect(cap.lines[0]).toMatchObject({ entityTypes: 'note,ticket', processStates: 'ticket:closed' });
    } finally {
      cap.restore();
    }
  });

  it('#2762: carries the route the vertical’s own middleware read, when the platform stamped the request', async () => {
    const cap = quiet();
    try {
      const app = appWith((a) => a.get('/api/lists/:id', (c) => c.text('ok')));
      const worker = withInvocationLog<Env>({ fetch: (req, env, ctx) => app.fetch(req as Request, env, ctx as never) }, options);
      const res = (await worker.fetch!(new Request('https://acme.example/api/lists/7', { headers: routed }), ENV, {})) as Response;
      expect(new URLSearchParams(res.headers.get(HEADER)!).get('route')).toBe('GET /api/lists/:id');
      expect(cap.lines.map((l) => l.route)).toEqual(['GET /api/lists/:id']);
    } finally {
      cap.restore();
    }
  });

  it('#2762: carries nothing on an upgrade, which the router answers as it came', async () => {
    const cap = quiet();
    try {
      // Node's Response refuses a 101, so the upgrade is the shape workerd hands back.
      const upgrade = { status: 101, webSocket: {}, headers: new Headers() };
      const res = (await operationWorker({ operation: 'chat/join' }, () => upgrade as never).fetch!(
        new Request('https://acme.example/ws', { headers: routed }),
        ENV,
        {},
      )) as Response;
      expect(res.headers.get(HEADER)).toBeNull();
    } finally {
      cap.restore();
    }
  });

  it('never carries it to a caller the router did not vouch for', async () => {
    const cap = quiet();
    try {
      const { 'x-substrat-router': _signature, ...unsigned } = routed;
      const res = (await operationWorker({ operation: 'tickets/close' }).fetch!(
        new Request('https://acme.example/api/x', { headers: unsigned }),
        ENV,
        {},
      )) as Response;
      expect(res.headers.get(HEADER)).toBeNull();
    } finally {
      cap.restore();
    }
  });

  it('carries nothing when no operation ran, and survives immutable headers', async () => {
    const cap = quiet();
    try {
      const plain = (await operationWorker({}).fetch!(new Request('https://acme.example/', { headers: routed }), ENV, {})) as Response;
      expect(plain.headers.get(HEADER)).toBeNull();

      // A response passed straight through from a fetch has immutable headers.
      const frozen = new Response('asset', { status: 203 });
      Object.defineProperty(frozen, 'headers', {
        value: { set: () => { throw new TypeError('immutable'); }, get: () => null },
      });
      const res = await operationWorker({ operation: 'tickets/close' }, () => frozen).fetch!(
        new Request('https://acme.example/', { headers: routed }),
        ENV,
        {},
      );
      expect(res.status).toBe(203);
      expect(cap.lines).toHaveLength(2);
    } finally {
      cap.restore();
    }
  });
});

// #1331: the field walk's report rides the line when a mount filled it — and only then.
describe('the line’s outputFields (#1331)', () => {
  const lineFor = async (fill: InvocationRecord) => {
    const cap = capture();
    try {
      const worker = withInvocationLog<Env>(
        {
          fetch: async (req) => {
            Object.assign(invocationStampOf(req)!.record, fill);
            return new Response('ok');
          },
        },
        { routerSecret: (env) => env.ROUTER_SECRET },
      );
      await worker.fetch!(new Request('https://acme.example/api/x', { headers: routed }), ENV, {});
      expect(cap.lines).toHaveLength(1);
      return cap.lines[0]!;
    } finally {
      cap.restore();
    }
  };

  it('carries the report a mount filled in, and its line count (#2762)', async () => {
    const line = await lineFor({
      operation: 'acme/op',
      outputFields: { present: ['id'], empty: ['title'], absent: ['note'] },
      logLines: 3,
    });
    expect(line.outputFields).toEqual({ present: ['id'], empty: ['title'], absent: ['note'] });
    expect(line.logLines).toBe(3);
  });

  it('omits the key — not null — when nothing was walked, so an unarmed line is unchanged', async () => {
    const line = await lineFor({ operation: 'acme/op' });
    expect(Object.keys(line)).toEqual([
      'substrat', 'tenantId', 'scopeId', 'vertical', 'surface', 'method', 'path', 'route', 'status', 'threw',
      'durationMs', 'invocationId', 'level', 'operation', 'problemCode', 'principalKind', 'eventCount',
      'logLines', 'eventTypes', 'entities', 'entityTypes', 'transitions', 'processStates', 'versionId',
      // #3368: every stamped request has a trace, carried or started, so the key is always there.
      'traceId',
    ]);
  });

  it("carries the moves the scope host reported, and null from one that reports none, as an older DO's report reads (#2762)", async () => {
    const move = { entity: 'conversation:c1', from: 'open', to: 'resolved' };
    const events = [{ type: 'ticket.resolved', entity: 'conversation:c1' }];
    expect((await lineFor({ operation: 'acme/op', emitted: { events, total: 1, transitions: [move] } })).transitions).toEqual([move]);
    expect((await lineFor({ operation: 'acme/op', emitted: { events, total: 1 } })).transitions).toBeNull();
  });
});

/**
 * #1923: the router arms the field walk per request with a header, and the stamp honours it
 * only on a request whose router assertion verifies — the same terms as the tenant.
 */
describe('arming the field walk (#1923)', () => {
  /** The router's dispatch id for a sampled request: a ULID. */
  const DISPATCH = '01JZ0000000000000000DSP001';
  const ARM = { 'x-substrat-field-coverage': DISPATCH };
  const options = {
    routerSecret: (env: Env) => env.ROUTER_SECRET,
    allowUnsigned: (env: Env) => env.ALLOW_DEV_NODE === 'true',
  };

  /** Whether the walk was armed, as `vertical-host` asks it, from inside each stamping layer. */
  async function armedBy(headers: Record<string, string>, env: Env = ENV) {
    const cap = capture();
    try {
      let platform: boolean | undefined;
      const worker = withInvocationLog<Env>(
        {
          fetch: async (req) => {
            platform = fieldCoverageArmed(req);
            return new Response('ok');
          },
        },
        options,
      );
      await worker.fetch!(new Request('https://acme.example/api/x', { headers }), env, {});

      let middleware: boolean | undefined;
      const app = appWith((a) =>
        a.get('/api/x', (c) => {
          middleware = fieldCoverageArmed(c.req.raw);
          return c.text('ok');
        }),
      );
      await app.request('/api/x', { headers }, env);
      expect(middleware, 'both layers agree').toBe(platform);
      return platform;
    } finally {
      cap.restore();
    }
  }

  it('arms a request the router signed', async () => {
    expect(await armedBy({ ...routed, ...ARM })).toBe(true);
  });

  it('is off without the header, or with any value that is not a dispatch id', async () => {
    expect(await armedBy(routed)).toBe(false);
    for (const v of ['on', 'ON', 'true', '1', '', DISPATCH.toLowerCase(), `${DISPATCH}0`, DISPATCH.slice(1), `${DISPATCH},${DISPATCH}`]) {
      expect(await armedBy({ ...routed, 'x-substrat-field-coverage': v }), v).toBe(false);
    }
  });

  it('refuses the header on an unsigned or forged assertion', async () => {
    const { 'x-substrat-router': _secret, ...unsigned } = routed;
    expect(await armedBy({ ...unsigned, ...ARM })).toBe(false);
    expect(await armedBy({ ...routed, 'x-substrat-router': 'i-guessed', ...ARM })).toBe(false);
    // A worker holding no secret verifies nothing, so it arms nothing — even for a request
    // that presents one.
    expect(await armedBy({ ...routed, ...ARM }, {})).toBe(false);
  });

  it('refuses the header with no assertion at all, or a malformed one', async () => {
    expect(await armedBy(ARM)).toBe(false);
    expect(await armedBy({ ...routed, 'x-substrat-tenant': 'not-a-ulid', ...ARM })).toBe(false);
    expect(await armedBy({ 'x-substrat-router': SECRET, ...ARM })).toBe(false);
  });

  it('honours the dev opt-out exactly as the tenant does', async () => {
    const { 'x-substrat-router': _secret, ...unsigned } = routed;
    expect(await armedBy({ ...unsigned, ...ARM }, { ALLOW_DEV_NODE: 'true' })).toBe(true);
    expect(await armedBy(ARM, { ALLOW_DEV_NODE: 'true' })).toBe(false);
  });

  it('is off for a request no stamp covers, and for a stamp that predates the switch', () => {
    const req = new Request('https://acme.example/', { headers: { ...routed, ...ARM } });
    expect(fieldCoverageArmed(req)).toBe(false);
    expect(fieldCoverageArmed({})).toBe(false);
  });

  it("writes the router's dispatch id beside the report, and neither without arming", async () => {
    const lineOf = async (headers: Record<string, string>) => {
      const cap = capture();
      try {
        const worker = withInvocationLog<Env>(
          {
            fetch: async (req) => {
              // What a mount does when the walk is armed — and what a vertical's own code could
              // do when it is not.
              invocationStampOf(req)!.record.outputFields = { present: ['id'], empty: [], absent: [] };
              return new Response('ok');
            },
          },
          options,
        );
        await worker.fetch!(new Request('https://acme.example/api/x', { headers }), ENV, {});
        return cap.lines[0]!;
      } finally {
        cap.restore();
      }
    };
    const armed = await lineOf({ ...routed, ...ARM });
    expect(armed.outputFields).toEqual({ present: ['id'], empty: [], absent: [] });
    expect(armed.fieldCoverageId).toBe(DISPATCH);
    // Unarmed, a report the vertical wrote itself carries no provenance, so no reader counts it.
    const unarmed = await lineOf(routed);
    expect(unarmed).not.toHaveProperty('fieldCoverageId');
  });

  it('decides once, when the stamp begins: a request with no header never verifies anything', async () => {
    let reads = 0;
    const worker = withInvocationLog<Env>({ fetch: async () => new Response('ok') }, {
      routerSecret: (env) => {
        reads += 1;
        return env.ROUTER_SECRET;
      },
    });
    const cap = capture();
    try {
      // Unarmed: the secret is read once, for the line in the `finally`, never for arming.
      await worker.fetch!(new Request('https://acme.example/', { headers: routed }), ENV, {});
      expect(reads).toBe(1);
      reads = 0;
      // Armed: once more, when the stamp begins, and not again per question asked of it.
      await worker.fetch!(new Request('https://acme.example/', { headers: { ...routed, ...ARM } }), ENV, {});
      expect(reads).toBe(2);
    } finally {
      cap.restore();
    }
  });
});

describe('the request trace the middleware hands a sink (#2358)', () => {
  const slots = globalThis as Record<symbol, unknown>;
  const KEY = Symbol.for('substrat.trace-sink');

  function collect() {
    const heads: Record<string, Record<string, unknown>> = {};
    const steps: Record<string, unknown[]> = {};
    const ended: string[] = [];
    slots[KEY] = {
      head: (id: string, patch: Record<string, unknown>) => void (heads[id] = { ...heads[id], ...patch }),
      step: (id: string, step: unknown) => void (steps[id] = [...(steps[id] ?? []), step]),
      end: (id: string) => void ended.push(id),
    };
    return { heads, steps, ended };
  }

  it('sends the HTTP half and ends the trace, on a request no router asserted', async () => {
    const got = collect();
    try {
      const app = new Hono<{ Bindings: Record<string, string> }>();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.post('/api/things', (c) => {
        const record = c.get(INVOCATION_RECORD_KEY as never) as InvocationRecord;
        record.operation = 'things/make';
        record.principalKind = 'principal';
        record.problemCode = 'permission_denied';
        return c.json({ no: true }, 403);
      });
      const res = await app.request('/api/things?token=zzz', { method: 'POST' });
      const id = res.headers.get('x-substrat-request-id')!;
      expect(got.ended).toEqual([id]);
      expect(got.heads[id]).toMatchObject({
        method: 'POST',
        path: '/api/things',
        status: 403,
        threw: false,
        level: 'warn',
        operation: 'things/make',
        problemCode: 'permission_denied',
        principalKind: 'principal',
        eventCount: null,
      });
      // The query string stays out, as it does of the hosted line.
      expect(JSON.stringify(got.heads[id])).not.toContain('zzz');
    } finally {
      delete slots[KEY];
    }
  });

  it('forwards each outbound call with its failure class, and says how many the record had no room for', async () => {
    const got = collect();
    try {
      const app = new Hono();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.get('/x', (c) => {
        const record = c.get(INVOCATION_RECORD_KEY as never) as InvocationRecord;
        record.outboundCalls = [
          { host: 'hooks.example', path: '/notify', method: 'POST', status: null, outcome: 'failed', durationMs: 3, atMs: 5, reason: 'TypeError' },
        ];
        record.outboundCallsDropped = 2;
        return c.text('ok');
      });
      const id = (await app.request('/x')).headers.get('x-substrat-request-id')!;
      expect(got.heads[id]).toMatchObject({ stepsDropped: 2 });
      expect(got.steps[id]).toEqual([
        expect.objectContaining({ type: 'outbound', host: 'hooks.example', outcome: 'failed', reason: 'TypeError', atMs: 5 }),
      ]);
    } finally {
      delete slots[KEY];
    }
  });

  it('marks the request start on the shared axis and releases it when the trace ends', async () => {
    collect();
    const starts = (globalThis as Record<symbol, Map<string, number> | undefined>)[Symbol.for('substrat.trace-starts')];
    let seenDuring: boolean | undefined;
    try {
      const app = new Hono();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.get('/x', (c) => {
        const id = c.get('substratInvocationId' as never) as string;
        seenDuring = (globalThis as Record<symbol, Map<string, number> | undefined>)[Symbol.for('substrat.trace-starts')]?.has(id);
        return c.text('ok');
      });
      const id = (await app.request('/x')).headers.get('x-substrat-request-id')!;
      expect(seenDuring).toBe(true);
      expect((globalThis as Record<symbol, Map<string, number> | undefined>)[Symbol.for('substrat.trace-starts')]?.has(id)).toBe(false);
      void starts;
    } finally {
      delete slots[KEY];
    }
  });

  it('answers as before when no sink is installed', async () => {
    const lines = capture();
    try {
      const app = new Hono();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.get('/x', (c) => c.text('ok'));
      expect((await app.request('/x')).status).toBe(200);
    } finally {
      lines.restore();
    }
  });

  it('never fails the request when the sink throws', async () => {
    slots[KEY] = {
      head() {
        throw new Error('boom');
      },
      step() {},
      end() {},
    };
    try {
      const app = new Hono();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.get('/x', (c) => c.text('ok'));
      expect((await app.request('/x')).status).toBe(200);
    } finally {
      delete slots[KEY];
    }
  });
});
