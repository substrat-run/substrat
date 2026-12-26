import { describe, expect, it, vi } from 'vitest';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  PEER_CALL_DEPTH_MAX,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_URL,
  PLATFORM_SECRET_HEADER,
  TRACEPARENT_HEADER,
  namedScopeRefusedMessage,
  scopeId,
  tenantId,
  undeclaredCallMessage,
} from '@substrat-run/contracts';
import type { AnsweredPeerCall } from '../src/peer-recorder.js';
import { localPeerRouter, type LocalVertical } from '../src/serve-peers.js';

/**
 * `substrat serve`'s local peer transport (#3378): the egress and router halves of a peer call, in
 * front of the targets' own `/internal/vertical-invoke`. The targets here are a stub `fetch`
 * answering as a door would, so each test reads what the router sent and what the caller got.
 */
const node = { tenantId: tenantId.parse(DEV_NODE_TENANT_ID), scopeId: scopeId.parse(DEV_NODE_SCOPE_ID) };
const NOTES: LocalVertical = { slug: 'notes', calls: ['todo'], origin: 'http://notes.local', secret: 'notes-secret' };
// Declares itself and a vertical nobody serves, so the gates after the declaration have something to refuse.
const TODO: LocalVertical = { slug: 'todo', calls: ['todo', 'notes-two'], origin: 'http://todo.local', secret: 'todo-secret' };

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function world(
  door: (sent: Sent) => Promise<Response> | Response,
  verticals: LocalVertical[] = [NOTES, TODO],
  holdToQueries?: boolean,
  record?: (answered: AnsweredPeerCall) => void,
) {
  const sent: Sent[] = [];
  const router = localPeerRouter(verticals, {
    node,
    log: () => {},
    ...(holdToQueries === undefined ? {} : { holdToQueries }),
    ...(record === undefined ? {} : { record }),
    fetch: (async (input: string, init?: RequestInit) => {
      const one = { url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) };
      sent.push(one);
      return door(one);
    }) as typeof fetch,
  });
  const call = (from: string, body: unknown, headers: Record<string, string> = {}) =>
    router.outboundFor(from)(
      new Request(PEER_CALL_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
    );
  return { router, sent, call };
}

describe('localPeerRouter', () => {
  it('marks a person call only from the served plugin’s declared people master', async () => {
    const host = { ...TODO, calls: ['notes'] };
    const stranger = { ...host, slug: 'stranger' };
    const plugin = { ...NOTES, peopleMaster: host.slug };
    const { sent, call } = world(() => Response.json({ result: null }), [host, stranger, plugin]);
    const request = { vertical: plugin.slug, operation: 'notes/write' };
    const person = { ...request, onBehalf: { token: 't' } };
    await call(host.slug, person);
    await call(host.slug, request);
    await call(stranger.slug, person);
    expect(sent.map((s) => s.body.caller)).toEqual([
      { vertical: host.slug, scope: node.scopeId, personWrite: { boundHost: true } },
      { vertical: host.slug, scope: node.scopeId },
      { vertical: stranger.slug, scope: node.scopeId },
    ]);
  });

  it("dispatches a declared call to the target's door behind its secret, as the vertical this process serves", async () => {
    const { sent, call } = world(() => Response.json({ result: { principal: 'p1' } }));
    const res = await call('notes', { vertical: 'todo', scopeId: node.scopeId, operation: 'todo/resolve-person', input: { sub: 's' }, onBehalf: { token: 't' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { principal: 'p1' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('http://todo.local/internal/vertical-invoke');
    expect(sent[0]!.headers.get(PLATFORM_SECRET_HEADER)).toBe('todo-secret');
    expect(sent[0]!.headers.get(TRACEPARENT_HEADER)).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
    expect(sent[0]!.body).toEqual({
      caller: { vertical: 'notes', scope: node.scopeId },
      ...node,
      operation: 'todo/resolve-person',
      input: { sub: 's' },
      onBehalf: { token: 't' },
    });
  });

  it.each([
    ['a body that names its caller', 'notes', { vertical: 'todo', operation: 'x', caller: { vertical: 'todo' } }, 400, 'names a target app and an operation'],
    ['an undeclared target', 'notes', { vertical: 'shop', operation: 'x' }, 403, undeclaredCallMessage('notes', 'shop')],
    ['a call to itself', 'todo', { vertical: 'todo', operation: 'x' }, 403, "'todo' cannot peer-call itself"],
    ['a scope this run does not hold (D-96)', 'notes', { vertical: 'todo', operation: 'x', scopeId: '01JZ0000000000000000000000' }, 404, namedScopeRefusedMessage('todo')],
    ['a target nobody serves', 'todo', { vertical: 'notes-two', operation: 'x' }, 404, "app 'notes-two' is not installed in this tenant"],
  ])('refuses %s before any target runs', async (_, from, body, status, words) => {
    const { sent, call } = world(() => Response.json({ result: null }));
    const res = await call(from, body);
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: string }).error).toContain(words);
    expect(sent).toHaveLength(0);
  });

  it('resolves a call naming a contract through the run\'s binding, and maps its member to the offered operation (D-89)', async () => {
    const CONTRACT = '@acme/notepad@1';
    const notes: LocalVertical = { ...NOTES, offers: { [CONTRACT]: { operations: { list: { operation: 'notes/list-notes', input: {}, output: {} } } } } };
    const host: LocalVertical = { ...TODO, calls: [] };
    const sent: Sent[] = [];
    const routerWith = (bindings?: Map<string, { vertical: string; contracts: string[] }[]>) => {
      const router = localPeerRouter([notes, host], {
        node,
        log: () => {},
        ...(bindings ? { bindings } : {}),
        fetch: (async (input: string, init?: RequestInit) => {
          sent.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) });
          return Response.json({ result: [] });
        }) as typeof fetch,
      });
      return (body: unknown) =>
        router.outboundFor('todo')(new Request(PEER_CALL_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    };
    const unbound = await routerWith()({ contract: CONTRACT, operation: 'list' });
    expect(unbound.status).toBe(404);
    expect(((await unbound.json()) as { error: string }).error).toContain(`use of ${CONTRACT} is bound to no install`);

    const call = routerWith(new Map([['notes', [{ vertical: 'todo', contracts: [CONTRACT] }]]]));
    expect((await call({ contract: CONTRACT, operation: 'list' })).status).toBe(200);
    expect(sent.map((s) => [s.url, s.body.operation])).toEqual([['http://notes.local/internal/vertical-invoke', 'notes/list-notes']]);
    const unoffered = await call({ contract: CONTRACT, operation: 'constructor' });
    expect(unoffered.status).toBe(404);
    expect(((await unoffered.json()) as { error: string }).error).toContain(`offers no member 'constructor' of ${CONTRACT}`);
    expect(sent).toHaveLength(1);
    // Two served apps bound for it: no call picks one (the directory's rule, `contractBindingFor`).
    const two = routerWith(new Map([['notes', [{ vertical: 'todo', contracts: [CONTRACT] }]], ['notes-two', [{ vertical: 'todo', contracts: [CONTRACT] }]]]));
    const ambiguous = await two({ contract: CONTRACT, operation: 'list' });
    expect(ambiguous.status).toBe(409);
    expect(((await ambiguous.json()) as { error: string }).error).toContain("bound to 'notes' and 'notes-two'");
    expect(sent).toHaveLength(1);
  });

  it("relays the target door's refusal with its status and words, and a door that is down as unavailable", async () => {
    const refusing = world(() => Response.json({ detail: "vertical 'notes' may not invoke 'todo/add-item'" }, { status: 403 }));
    const res = await refusing.call('notes', { vertical: 'todo', operation: 'todo/add-item' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ detail: "vertical 'notes' may not invoke 'todo/add-item'" });
    // A 500 that names no reason reads `internal error`; the deprecated `error` twin alone says nothing.
    const bare = world(() => Response.json({ code: 'internal' }, { status: 500 }));
    expect(await (await bare.call('notes', { vertical: 'todo', operation: 'todo/add-item' })).json()).toMatchObject({ detail: 'internal error' });
    const twin = world(() => Response.json({ error: 'only the twin' }, { status: 422 }));
    expect(await (await twin.call('notes', { vertical: 'todo', operation: 'todo/add-item' })).json()).toMatchObject({ detail: 'the call was refused (422)' });

    const down = world(() => Promise.reject(new Error('ECONNREFUSED')));
    const gone = await down.call('notes', { vertical: 'todo', operation: 'todo/list' });
    expect(gone.status).toBe(503);
  });

  it('hands the recorder each call a target answered made as the app, never a refused one or one made for a person (D-83)', async () => {
    const recorded: AnsweredPeerCall[] = [];
    const { call } = world(
      ({ body }) => (body.operation === 'todo/add-item' ? Response.json({ error: 'refused' }, { status: 403 }) : Response.json({ result: { items: [] } })),
      [NOTES, TODO],
      undefined,
      (a) => recorded.push(a),
    );
    await call('notes', { vertical: 'todo', operation: 'todo/list', input: { listId: 'l1' } });
    await call('notes', { vertical: 'todo', operation: 'todo/list' });
    await call('notes', { vertical: 'todo', operation: 'todo/add-item', input: { title: 'x' } });
    await call('notes', { vertical: 'todo', operation: 'todo/list', onBehalf: { token: 't' } });
    expect(recorded).toEqual([
      { caller: 'notes', target: 'todo', operation: 'todo/list', input: { listId: 'l1' }, result: { items: [] } },
      { caller: 'notes', target: 'todo', operation: 'todo/list', result: { items: [] } },
    ]);
  });

  it('holds a call made as the app to queries when the run says so, and never one made for a person (D-90)', async () => {
    const marks = async (hold: boolean | undefined) => {
      const w = world(() => Response.json({ result: null }), [NOTES, TODO], hold);
      await w.call('notes', { vertical: 'todo', operation: 'todo/list' });
      await w.call('notes', { vertical: 'todo', operation: 'todo/list', onBehalf: { token: 't' } });
      return w.sent.map((x) => x.headers.get(PEER_CALL_HOLD_HEADER));
    };
    expect({ on: await marks(true), off: await marks(false), unset: await marks(undefined) })
      .toEqual({ on: ['query', null], off: [null, null], unset: [null, null] });
  });

  it('never records a person question (D-96): what the person may read stays out of the recording (D-83)', async () => {
    const recorded: AnsweredPeerCall[] = [];
    // Todo calls Notes for a person; Notes' door, while it serves that call, asks Todo about the person as itself.
    const w = world(async (sent) => {
      if (!sent.url.startsWith('http://notes.local')) return Response.json({ result: { name: 'Ann' } });
      await w.call('notes', { vertical: 'todo', operation: 'identity.person@1/resolve', scopeId: node.scopeId }, { [TRACEPARENT_HEADER]: sent.headers.get(TRACEPARENT_HEADER)! });
      return Response.json({ result: null });
    }, [NOTES, { ...TODO, calls: ['notes'] }], undefined, (a) => recorded.push(a));
    await w.call('todo', { vertical: 'notes', operation: 'notes/add', onBehalf: { token: 't' } });
    expect(w.sent.find((x) => x.url.startsWith('http://todo.local'))?.body['asks']).toBe('person');
    // The same call outside any call made for a person is no person question, and is recorded.
    await w.call('notes', { vertical: 'todo', operation: 'identity.person@1/resolve', scopeId: node.scopeId });
    expect(recorded).toEqual([
      { caller: 'notes', target: 'todo', operation: 'identity.person@1/resolve', result: { name: 'Ann' } },
    ]);
  });

  it('an app serving a call made for a person asks the calling app about them, naming its scope, as a person question (D-96)', async () => {
    const asked: Array<unknown> = [];
    // Todo calls Notes for a person; Notes' door, while it serves that call, calls Todo back as itself.
    const w = world(async (sent) => {
      if (!sent.url.startsWith('http://notes.local')) return Response.json({ result: null });
      const back = (body: Record<string, unknown>) =>
        w.call('notes', { vertical: 'todo', operation: 'identity.person@1/resolve', ...body }, { [TRACEPARENT_HEADER]: sent.headers.get(TRACEPARENT_HEADER)! });
      await back({ scopeId: node.scopeId });
      await back({});
      await back({ scopeId: node.scopeId, onBehalf: { token: 'u' } });
      return Response.json({ result: null });
    }, [NOTES, { ...TODO, calls: ['notes'] }]);
    await w.call('todo', { vertical: 'notes', operation: 'notes/add', onBehalf: { token: 't' } });
    // The same calls inside one made as the app, and one outside any call.
    await w.call('todo', { vertical: 'notes', operation: 'notes/add' });
    await w.call('notes', { vertical: 'todo', operation: 'identity.person@1/resolve', scopeId: node.scopeId });
    for (const x of w.sent) if (x.url.startsWith('http://todo.local')) asked.push(x.body['asks'] ?? null);
    expect(asked).toEqual(['person', null, null, null, null, null, null]);
  });

  it('stops a loop at the depth cap, reading each hop from the trace the dispatch continued', async () => {
    const ping: LocalVertical = { slug: 'ping', calls: ['pong'], origin: 'http://ping.local', secret: 'a' };
    const pong: LocalVertical = { slug: 'pong', calls: ['ping'], origin: 'http://pong.local', secret: 'b' };
    let refusal: { status: number; error: string } | undefined;
    // Each door calls back the other way, carrying the trace the router handed it.
    const loop = world(async (sent) => {
      const at = sent.url.startsWith('http://ping.local') ? 'ping' : 'pong';
      const res = await loop.call(at, { vertical: at === 'ping' ? 'pong' : 'ping', operation: 'x' }, {
        [TRACEPARENT_HEADER]: sent.headers.get(TRACEPARENT_HEADER)!,
      });
      if (!res.ok) refusal ??= { status: res.status, ...((await res.json()) as { error: string }) };
      return res;
    }, [ping, pong]);
    await loop.call('ping', { vertical: 'pong', operation: 'x' });
    expect(loop.sent).toHaveLength(PEER_CALL_DEPTH_MAX);
    expect(refusal?.status).toBe(403);
    expect(refusal?.error).toContain(`already ${PEER_CALL_DEPTH_MAX} deep`);
  });

  it('holds any other outbound fetch to the declared hosts, one redirect hop at a time (D-93)', async () => {
    const sent: Array<{ url: string; redirect: string | undefined }> = [];
    const outbound = { slug: 'notes', hosts: ['api.example.com'], publicRead: false };
    const log = vi.fn();
    const router = localPeerRouter([{ ...NOTES, outbound }, TODO], {
      node,
      log,
      issuer: 'https://id.example.net',
      fetch: (async (url: string, init?: RequestInit) => {
        sent.push({ url, redirect: init?.redirect });
        return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.org/' } });
      }) as typeof fetch,
    });
    const from = (slug: string, url: string) => router.outboundFor(slug)(new Request(url));
    // The redirect is the worker's to follow, so its next hop comes back through the hook and is judged.
    expect((await from('notes', 'https://api.example.com/v1')).status).toBe(302);
    const refused = await from('notes', 'https://elsewhere.example.org/');
    expect([refused.status, refused.headers.get('x-substrat-egress')]).toEqual([403, 'refused']);
    expect(await refused.json()).toMatchObject({ error: 'outbound refused', host: 'elsewhere.example.org', vertical: 'notes' });
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("notes: outbound refused: 'elsewhere.example.org'"));
    await from('notes', 'https://id.example.net/jwks');
    // An app given no surface to hold (`--any-outbound`) is sent wherever it asks.
    await from('todo', 'https://elsewhere.example.org/');
    expect(sent).toEqual([
      { url: 'https://api.example.com/v1', redirect: 'manual' },
      { url: 'https://id.example.net/jwks', redirect: 'manual' },
      { url: 'https://elsewhere.example.org/', redirect: 'manual' },
    ]);
  });
});
