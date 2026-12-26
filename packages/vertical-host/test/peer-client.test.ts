import { describe, expect, it, vi } from 'vitest';
import { errorCodeOf, PARENT_REQUEST_ID_HEADER, PEER_CALL_URL, REQUEST_ID_HEADER, scopeId as scopeIdOf } from '@substrat-run/contracts';
import { peerClient } from '../src/peer-client.js';
import { withInvocationLog } from '../src/invocation-log.js';

/**
 * The client a vertical author writes (#1706).
 *
 * Two things matter here, and they are both about what a builder sees. It addresses ONE
 * reserved place and names no caller — there is no parameter for one, because the platform
 * supplies it. And a refusal arrives as the platform's own sentence with a code, not as a
 * bare status: an undeclared target says what to declare, a preview says to use the local
 * broker, an ambiguous tenant says to bind the instance.
 */

const ok = (result: unknown) =>
  vi.fn(async () => new Response(JSON.stringify({ result }), { status: 200 }));

describe('peerClient (#1706)', () => {
  it('the default transport invokes runtime fetch with its global receiver', async () => {
    const runtime = vi.fn(function (this: unknown) {
      expect(this).toBe(globalThis);
      return Promise.resolve(Response.json({ result: 'ok' }));
    });
    vi.stubGlobal('fetch', runtime);
    try {
      await expect(peerClient('acme/crm').invoke('customer/list')).resolves.toBe('ok');
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(['<html>old app</html>', '{}', '{"error":"wrong route"}'])('rejects invalid successful responses: %s', async (body) => {
    const client = peerClient('acme/crm', { fetch: async () => new Response(body) });
    await expect(client.invoke('customer/list')).rejects.toThrow(/invalid peer response/);
  });

  it('posts the target and operation to the one reserved address, naming no caller', async () => {
    const fetchImpl = ok({ items: [1, 2] });
    const client = peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch });

    await expect(client.invoke('customer/list', { limit: 50 })).resolves.toEqual({ items: [1, 2] });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PEER_CALL_URL);
    expect(new URL(url).hostname).toBe('peer.substrat.internal');
    expect(JSON.parse(String(init.body))).toEqual({
      vertical: 'acme/crm',
      operation: 'customer/list',
      input: { limit: 50 },
    });
  });

  it('a target naming a contract posts the contract and the member, and no app (D-89)', async () => {
    const fetchImpl = ok([]);
    const client = peerClient({ contract: '@notes/notepad@1' }, { fetch: fetchImpl as unknown as typeof fetch });
    await client.invoke('list', {});
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      contract: '@notes/notepad@1',
      operation: 'list',
      input: {},
    });
  });

  it('sends an idempotency key when given one, and omits both optionals otherwise', async () => {
    const fetchImpl = ok(null);
    const client = peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch });

    await client.invoke('customer/sync', undefined, { idempotencyKey: 'k-1' });
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      vertical: 'acme/crm',
      operation: 'customer/sync',
      idempotencyKey: 'k-1',
    });

    await client.invoke('customer/sync');
    expect(JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({
      vertical: 'acme/crm',
      operation: 'customer/sync',
    });
  });

  it('names the scope the call means when given one (D-96)', async () => {
    const fetchImpl = ok(null);
    const scopeId = scopeIdOf.parse('01JZ0000000000000000000000');
    await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list', undefined, { scopeId });
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      vertical: 'acme/crm',
      scopeId,
      operation: 'customer/list',
    });
  });

  it('carries a delegated token as `onBehalf` when given one (#3161), and names no caller beside it', async () => {
    const fetchImpl = ok(null);
    const client = peerClient('acme/notes', { fetch: fetchImpl as unknown as typeof fetch });
    await client.invoke('notes/list', { item: 'i-1' }, { onBehalf: { token: 'eyJ.t.s' } });
    expect(JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      vertical: 'acme/notes',
      operation: 'notes/list',
      input: { item: 'i-1' },
      onBehalf: { token: 'eyJ.t.s' },
    });
  });

  it('an operation that returns nothing answers null rather than throwing', async () => {
    const client = peerClient('acme/crm', { fetch: ok(null) as unknown as typeof fetch });
    await expect(client.invoke('customer/touch')).resolves.toBeNull();
  });

  it('a refusal keeps the platform’s sentence AND carries a code', async () => {
    const cases: [number, string, string][] = [
      [403, "'acme/board-room' does not declare 'acme/crm' in its outgoing calls.", 'forbidden'],
      [404, "vertical 'acme/crm' is not installed in this tenant", 'not_found'],
      [409, "this tenant runs 2 instances of 'acme/crm'", 'conflict'],
      [503, 'peer calls are not available in this environment (#1706)', 'unavailable'],
    ];
    for (const [status, error, code] of cases) {
      const client = peerClient('acme/crm', {
        fetch: (async () => new Response(JSON.stringify({ detail: error, error: 'only the twin' }), { status })) as unknown as typeof fetch,
      });
      const refusal = await client.invoke('customer/list').catch((e: unknown) => e);
      expect(errorCodeOf(refusal)).toBe(code);
      expect(String((refusal as Error).message)).toBe(error);
    }
  });

  it('a 500 that names no reason reads `internal error`, and the deprecated `error` twin alone is not read', async () => {
    const client = (body: object) => peerClient('acme/crm', { fetch: (async () => Response.json(body, { status: 500 })) as unknown as typeof fetch });
    const bare = await client({ title: 'Internal Server Error', status: 500, code: 'internal' }).invoke('x').catch((e: unknown) => e);
    expect(String((bare as Error).message)).toBe('internal error');
    const twin = await client({ error: 'only the twin' }).invoke('x').catch((e: unknown) => e);
    expect(String((twin as Error).message)).not.toContain('only the twin');
  });

  it('a refusal with no readable body still names the vertical and the status', async () => {
    const client = peerClient('acme/crm', {
      fetch: (async () => new Response('gateway is sad', { status: 502 })) as unknown as typeof fetch,
    });
    const refusal = await client.invoke('customer/list').catch((e: unknown) => e);
    expect(String((refusal as Error).message)).toMatch(/'acme\/crm' was refused \(502\)/);
  });
});

describe('peerClient hands on the request it is made from (#2192)', () => {
  const headersOf = (f: ReturnType<typeof ok>, i = 0) =>
    new Headers((f.mock.calls[i] as unknown as [string, RequestInit])[1].headers);

  it('sends the stamped request id as the parent, the same id the caller answers with', async () => {
    const fetchImpl = ok(null);
    const worker = withInvocationLog({
      async fetch() {
        await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list');
        return new Response('ok');
      },
    });
    const res = (await worker.fetch!(new Request('https://app.example/x'), {}, {})) as Response;
    const sent = headersOf(fetchImpl).get(PARENT_REQUEST_ID_HEADER);
    expect(sent).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(sent).toBe(res.headers.get(REQUEST_ID_HEADER));
  });

  it('two concurrent requests each hand on their own id', async () => {
    const fetchImpl = ok(null);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const worker = withInvocationLog({
      async fetch() {
        await gate;
        await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list');
        return new Response('ok');
      },
    });
    const both = Promise.all([
      worker.fetch!(new Request('https://app.example/a'), {}, {}),
      worker.fetch!(new Request('https://app.example/b'), {}, {}),
    ]);
    release();
    const [a, b] = (await both) as unknown as Response[];
    const sent = [headersOf(fetchImpl, 0).get(PARENT_REQUEST_ID_HEADER), headersOf(fetchImpl, 1).get(PARENT_REQUEST_ID_HEADER)];
    expect(new Set(sent)).toEqual(new Set([a!.headers.get(REQUEST_ID_HEADER), b!.headers.get(REQUEST_ID_HEADER)]));
    expect(sent[0]).not.toBe(sent[1]);
  });

  it('sends no parent outside a stamped request', async () => {
    const fetchImpl = ok(null);
    await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list');
    expect(headersOf(fetchImpl).has(PARENT_REQUEST_ID_HEADER)).toBe(false);
  });
});

describe('peerClient hands on the request’s trace (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  const sentTrace = async (headers: Record<string, string>) => {
    const fetchImpl = ok(null);
    const worker = withInvocationLog({
      async fetch() {
        await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list');
        return new Response('ok');
      },
    });
    await worker.fetch!(new Request('https://app.example/x', { headers }), {}, {});
    return new Headers((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('traceparent');
  };

  it('sends the trace the request arrived on, under the request’s own span', async () => {
    expect(await sentTrace({ traceparent: `00-${TRACE}-00f067aa0ba902b7-01` })).toMatch(
      new RegExp(`^00-${TRACE}-(?!00f067aa0ba902b7)[0-9a-f]{16}-01$`),
    );
  });

  it('sends a trace the request started when it arrived with none', async () => {
    expect(await sentTrace({})).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });

  it('sends none outside a stamped request', async () => {
    const fetchImpl = ok(null);
    await peerClient('acme/crm', { fetch: fetchImpl as unknown as typeof fetch }).invoke('customer/list');
    expect(new Headers((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers).has('traceparent')).toBe(false);
  });
});
