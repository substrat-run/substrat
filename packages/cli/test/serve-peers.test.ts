import { describe, expect, it } from 'vitest';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  PEER_CALL_DEPTH_MAX,
  PEER_CALL_URL,
  PLATFORM_SECRET_HEADER,
  TRACEPARENT_HEADER,
  scopeId,
  tenantId,
  undeclaredCallMessage,
} from '@substrat-run/contracts';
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

function world(door: (sent: Sent) => Promise<Response> | Response, verticals: LocalVertical[] = [NOTES, TODO]) {
  const sent: Sent[] = [];
  const router = localPeerRouter(verticals, {
    node,
    log: () => {},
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
  it("dispatches a declared call to the target's door behind its secret, as the vertical this process serves", async () => {
    const { sent, call } = world(() => Response.json({ result: { principal: 'p1' } }));
    const res = await call('notes', { vertical: 'todo', operation: 'todo/resolve-person', input: { sub: 's' }, onBehalf: { token: 't' } });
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
    ['a body that names its caller', 'notes', { vertical: 'todo', operation: 'x', caller: { vertical: 'todo' } }, 400, 'names a target vertical and an operation'],
    ['an undeclared target', 'notes', { vertical: 'shop', operation: 'x' }, 403, undeclaredCallMessage('notes', 'shop')],
    ['a call to itself', 'todo', { vertical: 'todo', operation: 'x' }, 403, "'todo' cannot peer-call itself"],
    ['a target nobody serves', 'todo', { vertical: 'notes-two', operation: 'x' }, 404, "vertical 'notes-two' is not installed in this tenant"],
  ])('refuses %s before any target runs', async (_, from, body, status, words) => {
    const { sent, call } = world(() => Response.json({ result: null }));
    const res = await call(from, body);
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: string }).error).toContain(words);
    expect(sent).toHaveLength(0);
  });

  it("relays the target door's refusal with its status and words, and a door that is down as unavailable", async () => {
    const refusing = world(() => Response.json({ error: "vertical 'notes' may not invoke 'todo/add-item'" }, { status: 403 }));
    const res = await refusing.call('notes', { vertical: 'todo', operation: 'todo/add-item' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "vertical 'notes' may not invoke 'todo/add-item'" });

    const down = world(() => Promise.reject(new Error('ECONNREFUSED')));
    const gone = await down.call('notes', { vertical: 'todo', operation: 'todo/list' });
    expect(gone.status).toBe(503);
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

  it('lets any other outbound fetch leave unchanged', async () => {
    const { router, sent } = world(() => new Response('issuer'));
    const res = await router.outboundFor('notes')(new Request('http://localhost:8879/.well-known/openid-configuration'));
    expect(await res.text()).toBe('issuer');
    expect(sent[0]!.url).toBe('http://localhost:8879/.well-known/openid-configuration');
  });
});
