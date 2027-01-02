import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeKvKey, type RouteEntry } from '@substrat-run/adapter-cloudflare/routing';
import { SCOPE_MOVED_HEADER } from '@substrat-run/contracts';
import worker, { handlePeerCall, type Env } from '../src/worker.js';
import { SCOPE_MOVED_HOLD_MS, SCOPE_MOVED_RESEND_MAX_BYTES } from '../src/scope-moved.js';
import { TEST_ROUTER_KEY } from './wire-key.js';

/**
 * A copy of a scope that is no longer the one served answers with `SCOPE_MOVED_HEADER`, and nothing of the
 * request ran there. The router asks the directory again, once, and sends the request to the script that now
 * serves the scope; otherwise it passes the refusal on with `Retry-After`. The header never reaches a caller.
 */

const T = '01JZ0000000000000000000001';
const S = '01JZ0000000000000000000002';
const OTHER = '01JZ0000000000000000000003';
const TARGET_SCOPE = '01JZ0000000000000000TARGET';
const CALLER_SCOPE = '01JZ0000000000000000CA11R2';
const OLD = 'fsm-old';
const NEW = 'fsm-new';

afterEach(() => vi.restoreAllMocks());

/** Every test its own hostname: the router's memory is the isolate's, shared across tests. */
let n = 0;
const hostOf = () => `moved-${(n += 1)}.example.com`;

/** A directory routing every hostname to scope S at `at.ref`, counting reads; `at.ref = 'down'` throws. */
function directory(at: { ref: string; tenant?: string; scope?: string }) {
  const reads: { hostname: string; publish: boolean }[] = [];
  const ns = {
    idFromName: () => 'id',
    get: () => ({
      readRoute: async (hostname: string, opts?: { publish?: boolean }) => {
        reads.push({ hostname, publish: opts?.publish === true });
        if (at.ref === 'down') throw new Error('directory unavailable');
        return { tenant_id: at.tenant ?? T, scope_id: at.scope ?? S, vertical_slug: 'fsm', surface: 'app', region: null, status: 'active', deployment_ref: at.ref };
      },
    }),
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { reads });
}

/** The scripts: OLD answers as `old` says, any other the request back as text. */
function namespace(old: (request: Request) => Response | Promise<Response>) {
  const seen: { name: string; body: string }[] = [];
  const ns = {
    get: (name: string) => ({
      fetch: async (request: Request) => {
        const body = request.body === null ? '' : await request.text();
        seen.push({ name, body });
        return name === OLD ? old(new Request(request, { body: body || null })) : new Response(`served by ${name}: ${body}`);
      },
    }),
  };
  return Object.assign(ns, { seen });
}

const moved = (scope = S) => () =>
  new Response(JSON.stringify({ code: 'conflict', reason: 'scope_moved' }), { status: 409, headers: { 'content-type': 'application/problem+json', [SCOPE_MOVED_HEADER]: scope } });

function envOf(dir: ReturnType<typeof directory>, dispatch: ReturnType<typeof namespace>, over: Record<string, unknown> = {}): Env {
  return { WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: dir, DISPATCH: dispatch, ...over } as unknown as Env;
}

/** A read model with the route published at OLD, counting reads. */
function kvAt(host: string, ref = OLD) {
  const entry: RouteEntry = {
    v: 1, tenant_id: T, scope_id: S, vertical_slug: 'fsm', surface: 'app', region: null, primary: true, scope_hostnames: [host],
    dispatch: { kind: 'version', ref, outbound_json: null, calls_json: null, scope_stores_json: null },
  };
  const reads: string[] = [];
  return { reads, get: async (key: string) => (reads.push(key), key === routeKvKey(host) ? entry : null) };
}

describe('a route whose copy says the scope moved', () => {
  it('is sent once more to the script that now serves it, and the next request reads that from memory', async () => {
    const host = hostOf();
    const at = { ref: NEW };
    const dir = directory(at);
    const kv = kvAt(host);
    const dispatch = namespace(moved());
    const env = envOf(dir, dispatch, { ROUTES: kv });

    const res = await worker.fetch(new Request(`https://${host}/api/orders`), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`served by ${NEW}: `);
    expect(res.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
    expect(res.headers.get('retry-after')).toBeNull();
    expect(dispatch.seen.map((s) => s.name)).toEqual([OLD, NEW]);
    // The directory, never KV, asked once, and asked to publish what it answered.
    expect(dir.reads).toEqual([{ hostname: host, publish: true }]);

    const kvReads = kv.reads.length;
    const next = await worker.fetch(new Request(`https://${host}/api/orders`), env);
    expect(await next.text()).toBe(`served by ${NEW}: `);
    expect(dispatch.seen.map((s) => s.name)).toEqual([OLD, NEW, NEW]);
    expect(dir.reads).toHaveLength(1);
    expect(kv.reads).toHaveLength(kvReads);
  });

  it.each([
    ['names the same script', OLD],
    ['does not answer', 'down'],
  ])('is passed on with Retry-After when the directory %s, and the directory is not asked again for a while', async (_label, ref) => {
    const host = hostOf();
    const at = { ref: OLD };
    const dir = directory(at);
    const dispatch = namespace(moved());
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const env = envOf(dir, dispatch);
    const reads = () => dir.reads.length;

    // The first read routes to OLD; after it the directory answers `ref`. The body is one the router keeps,
    // so only the route decides that it is sent once: an app whose route did not change is never sent it twice.
    const first = worker.fetch(new Request(`https://${host}/`, { method: 'POST', body: '{"name":"a"}' }), env);
    at.ref = ref;
    const res = await first;
    expect(res.status).toBe(409);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(res.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
    expect(await res.json()).toMatchObject({ reason: 'scope_moved' });
    expect(dispatch.seen.map((s) => s.name)).toEqual([OLD]);
    const afterFirst = reads();

    // Within the hold: the route is read as any request reads it, and the directory is not asked again.
    at.ref = OLD;
    await worker.fetch(new Request(`https://${host}/`), env);
    expect(reads()).toBe(afterFirst + 1);
    now += SCOPE_MOVED_HOLD_MS + 1;
    await worker.fetch(new Request(`https://${host}/`), env);
    expect(reads()).toBe(afterFirst + 3);
  });

  it('naming another scope, or set by the second answer too, is only taken off: never acted on, never handed on', async () => {
    const host = hostOf();
    const dir = directory({ ref: OLD });
    const env = envOf(dir, namespace(moved(OTHER)));
    const res = await worker.fetch(new Request(`https://${host}/`), env);
    expect(res.status).toBe(409);
    expect(res.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
    expect(res.headers.get('retry-after')).toBeNull();
    expect(dir.reads).toHaveLength(1);

    // The new script says it too: one more send, no more.
    const twice = hostOf();
    const at = { ref: OLD };
    const dir2 = directory(at);
    const seen: string[] = [];
    const both = {
      get: (name: string) => ({
        fetch: async () => {
          seen.push(name);
          at.ref = name === OLD ? NEW : 'fsm-third';
          return moved()();
        },
      }),
    };
    const res2 = await worker.fetch(new Request(`https://${twice}/`), envOf(dir2, both as unknown as ReturnType<typeof namespace>));
    expect(res2.status).toBe(409);
    expect(res2.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
    expect(seen).toEqual([OLD, NEW]);
  });

  it(`sends a body of up to ${SCOPE_MOVED_RESEND_MAX_BYTES} bytes again whole, and never a longer or unsized one`, async () => {
    const send = async (body: BodyInit, headers: Record<string, string>) => {
      const host = hostOf();
      const dispatch = namespace(moved());
      const at = { ref: OLD };
      const env = envOf(directory(at), dispatch);
      const pending = worker.fetch(new Request(`https://${host}/api/upload`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit), env);
      at.ref = NEW;
      return { res: await pending, seen: dispatch.seen };
    };
    const at64 = 'x'.repeat(SCOPE_MOVED_RESEND_MAX_BYTES);
    const kept = await send(at64, { 'content-length': String(at64.length) });
    expect(kept.res.status).toBe(200);
    expect(kept.seen.map((s) => [s.name, s.body.length])).toEqual([[OLD, at64.length], [NEW, at64.length]]);

    const over = at64 + 'x';
    const long = await send(over, { 'content-length': String(over.length) });
    expect(long.res.status).toBe(409);
    expect(long.res.headers.get('retry-after')).toBe('5');
    expect(long.seen.map((s) => s.name)).toEqual([OLD]);

    const stream = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('streamed')), c.close()) });
    const unsized = await send(stream, {});
    expect(unsized.res.status).toBe(409);
    expect(unsized.seen.map((s) => s.name)).toEqual([OLD]);
  });

  it.each([
    ['the directory now names another tenant', { tenant: OTHER }, {}],
    ['the directory now names another scope for the hostname', { scope: OTHER }, {}],
    ['the router is a region\'s own', {}, { regionResolve: async () => ({ tenantId: T, scopeId: S, vertical: 'fsm', surface: 'app', deploymentRef: OLD }) }],
  ])('is never sent elsewhere when %s: passed on with Retry-After', async (_label, moveTo, over) => {
    const host = hostOf();
    const at: { ref: string; tenant?: string; scope?: string } = { ref: OLD };
    const dispatch = namespace(moved());
    const env = envOf(directory(at), dispatch, over);
    const pending = worker.fetch(new Request(`https://${host}/`), env);
    Object.assign(at, { ref: NEW }, moveTo);
    const res = await pending;
    expect([res.status, res.headers.get('retry-after'), res.headers.get(SCOPE_MOVED_HEADER)]).toEqual([409, '5', null]);
    expect(dispatch.seen.map((x) => x.name)).toEqual([OLD]);
  });

  it('acts only on a 409: a header on any other answer is taken off and read for nothing', async () => {
    const host = hostOf();
    const at = { ref: OLD };
    const dir = directory(at);
    const dispatch = namespace(() => new Response('did it', { headers: { [SCOPE_MOVED_HEADER]: S } }));
    const pending = worker.fetch(new Request(`https://${host}/`, { method: 'POST', body: '{}' }), envOf(dir, dispatch));
    at.ref = NEW;
    const res = await pending;
    expect([res.status, await res.text(), res.headers.get(SCOPE_MOVED_HEADER)]).toEqual([200, 'did it', null]);
    expect(dispatch.seen.map((x) => x.name)).toEqual([OLD]);
    expect(dir.reads).toHaveLength(1);
  });

  it('writes one line for what it did: the scope, the old and the new script', async () => {
    const lines: unknown[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(line));
    const host = hostOf();
    const at = { ref: OLD };
    const pending = worker.fetch(new Request(`https://${host}/`), envOf(directory(at), namespace(moved())));
    at.ref = NEW;
    await pending;
    const moves = lines.map((l) => (typeof l === 'string' ? JSON.parse(l) : null)).filter((l) => l?.router === 'scope-moved');
    expect(moves).toEqual([{ router: 'scope-moved', path: 'route', scopeId: S, from: OLD, to: NEW, done: 'sent-again' }]);
  });

  it('sends a request refused after another one\'s read came back on to the new script without a read of its own', async () => {
    const host = hostOf();
    const dir = directory({ ref: NEW });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let olds = 0;
    const dispatch = namespace(async () => {
      if ((olds += 1) === 2) await gate;
      return moved()();
    });
    const env = envOf(dir, dispatch, { ROUTES: kvAt(host) });
    const first = worker.fetch(new Request(`https://${host}/`), env);
    const second = worker.fetch(new Request(`https://${host}/`), env);
    expect(await (await first).text()).toBe(`served by ${NEW}: `);
    release();
    expect(await (await second).text()).toBe(`served by ${NEW}: `);
    expect(dispatch.seen.map((x) => x.name)).toEqual([OLD, OLD, NEW, NEW]);
    expect(dir.reads).toHaveLength(1);
  });

  it('leaves a request whose answer has no header reading nothing more than today', async () => {
    const host = hostOf();
    const dir = directory({ ref: OLD });
    const kv = kvAt(host);
    const dispatch = namespace(() => new Response('fine'));
    const env = envOf(dir, dispatch, { ROUTES: kv });
    const res = await worker.fetch(new Request(`https://${host}/`, { method: 'POST', body: '{}', headers: { 'content-length': '2' } }), env);
    expect(await res.text()).toBe('fine');
    expect(dir.reads).toEqual([]);
    expect(kv.reads).toEqual([routeKvKey(host)]);
    expect(dispatch.seen).toEqual([{ name: OLD, body: '{}' }]);
  });
});

describe('a peer call whose target copy says the scope moved', () => {
  function peerDirectory(at: { ref: string; scope?: string }) {
    const reads: string[] = [];
    const ns = {
      idFromName: () => 'id',
      get: () => ({
        peerCallTarget: async (tenantId: string, _s: string, _v: string, vertical: string) => {
          reads.push(at.ref);
          return {
            caller: { state: 'ok', status: 'active' },
            outcome: 'resolved',
            count: 0,
            target: { scope_id: at.scope ?? TARGET_SCOPE, tenant_id: tenantId, vertical, deployment_ref: at.ref, outbound_json: '[]', calls_json: null },
          };
        },
      }),
    };
    return Object.assign(ns as unknown as DurableObjectNamespace, { reads });
  }

  it('is sent once more, whole, to the script that now serves the target', async () => {
    const at = { ref: OLD };
    const dir = peerDirectory(at);
    const seen: { name: string; body: string }[] = [];
    const dispatch = {
      get: (name: string) => ({
        fetch: async (request: Request) => {
          seen.push({ name, body: await request.text() });
          if (name === OLD) {
            at.ref = NEW;
            return moved(TARGET_SCOPE)();
          }
          return Response.json({ result: { answered: name } });
        },
      }),
    };
    const env = { WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: dir, DISPATCH: dispatch } as unknown as Env;
    const outcome = await handlePeerCall(
      env,
      { vertical: 'acme/board-room', tenantId: T, scopeId: CALLER_SCOPE, calls: ['acme/crm'], depth: 0 },
      { vertical: 'acme/crm', operation: 'customer/list', input: { page: 1 } },
    );
    expect(outcome).toEqual({ ok: true, result: { answered: NEW } });
    expect(seen.map((s) => s.name)).toEqual([OLD, NEW]);
    expect(JSON.parse(seen[1]!.body)).toEqual(JSON.parse(seen[0]!.body));
    expect(dir.reads).toEqual([OLD, NEW]);
  });

  /** The scripts: OLD answers as `old` says and then moves the target as `move` says; any other answers. */
  function peerEnv(at: { ref: string; scope?: string }, old: () => Response, move: { ref?: string; scope?: string }, again = false) {
    const dir = peerDirectory(at);
    const seen: string[] = [];
    const dispatch = {
      get: (name: string) => ({
        fetch: async () => {
          seen.push(name);
          if (name === OLD) {
            Object.assign(at, move);
            return old();
          }
          return again ? moved(TARGET_SCOPE)() : Response.json({ result: { answered: name } });
        },
      }),
    };
    return { env: { WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: dir, DISPATCH: dispatch } as unknown as Env, dir, seen };
  }
  /** Every caller its own scope: a hold is the isolate's, shared across tests. */
  let callers = 0;
  const callerOf = () => `01JZ0000000000000000CA${String((callers += 1)).padStart(4, '0')}`;
  const call = (env: Env, caller = callerOf()) =>
    handlePeerCall(
      env,
      { vertical: 'acme/board-room', tenantId: T, scopeId: caller, calls: ['acme/crm'], depth: 0 },
      { vertical: 'acme/crm', operation: 'customer/list', input: { page: 1 } },
    );
  const UNAVAILABLE = { ok: false, status: 503, code: 'unavailable', message: "app 'acme/crm' is being moved; nothing ran; try again" };

  it.each([
    ['the directory names the same script', { ref: OLD }, false, [OLD]],
    ['the directory names another scope', { ref: NEW, scope: OTHER }, false, [OLD]],
    ['the second answer says it again', { ref: NEW }, true, [OLD, NEW]],
  ])('is unavailable, never a final refusal, when %s', async (_label, move, again, sent) => {
    const { env, seen } = peerEnv({ ref: OLD }, moved(TARGET_SCOPE), move, again);
    expect(await call(env)).toEqual(UNAVAILABLE);
    expect(seen).toEqual(sent);
  });

  it('keeps a refusal naming another scope as the target gave it, and reads nothing more', async () => {
    const { env, dir, seen } = peerEnv({ ref: OLD }, moved(OTHER), { ref: NEW });
    expect(await call(env)).toMatchObject({ ok: false, status: 409, code: 'conflict' });
    expect(seen).toEqual([OLD]);
    expect(dir.reads).toHaveLength(1);
  });

  it('holds the directory off after a read that moved nothing', async () => {
    const { env, dir } = peerEnv({ ref: OLD }, moved(TARGET_SCOPE), {});
    const caller = callerOf();
    expect(await call(env, caller)).toEqual(UNAVAILABLE);
    expect(dir.reads).toHaveLength(2);
    expect(await call(env, caller)).toEqual(UNAVAILABLE);
    expect(dir.reads).toHaveLength(3);
  });
});
