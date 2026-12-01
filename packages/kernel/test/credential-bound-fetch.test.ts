/**
 * D-81's tripwire: a bound credential value is refused on its way to a host its binding does not
 * admit, wherever the request carries it, and on every hop of a redirect.
 */
import { describe, expect, it } from 'vitest';
import { CredentialBindingRefusal, credentialBoundFetch, type ConnectorRequestInit, type CredentialBindingViolation, type ConnectorResponse, type FetchLike } from '../src/index.js';

const TOKEN = 'tok_9f8e7d6c5b4a';
const SECRET = { user: 'someone', token: TOKEN, pin: '1234' };
const BINDINGS = { token: { hosts: ['api.docbox.example'] } };

interface Sent {
  url: string;
  init: (ConnectorRequestInit & { redirect?: string }) | undefined;
}

function response(status: number, headers: Record<string, string> = {}): ConnectorResponse {
  return {
    ok: status < 300,
    status,
    text: async () => '',
    json: async () => ({}),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  };
}

/** A network that answers each URL from `routes` (200 when unlisted) and records what was sent. */
function network(routes: Record<string, ConnectorResponse> = {}): { fetch: FetchLike; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, init) => {
      sent.push({ url, init: init as Sent['init'] });
      return routes[url] ?? response(200);
    },
  };
}

const bound = (fetch: FetchLike, bindings: object = BINDINGS) => credentialBoundFetch(fetch, { provider: 'acme.docbox', secret: SECRET, bindings: bindings as never });

describe('credentialBoundFetch (D-81)', () => {
  it('passes a call to the bound host, and a call carrying nothing bound, exactly as it was made', async () => {
    const net = network();
    const fetch = bound(net.fetch);
    await fetch('https://api.docbox.example/v1/files', { headers: { authorization: `Bearer ${TOKEN}` } });
    await fetch('https://cdn.elsewhere.example/a.pdf', { headers: { 'x-user': SECRET.user } });
    expect(net.sent.map((s) => s.url)).toEqual(['https://api.docbox.example/v1/files', 'https://cdn.elsewhere.example/a.pdf']);
    // Nothing bound rode on the second, so the runtime follows its redirects as it always did.
    expect(net.sent[1]!.init).toEqual({ headers: { 'x-user': SECRET.user } });
  });

  it.each([
    ['a bearer header', { headers: { Authorization: `Bearer ${TOKEN}` } }, ''],
    ['a custom header', { headers: { 'x-api-key': TOKEN } }, ''],
    ['a Basic pair', { headers: { authorization: `Basic ${btoa(`${SECRET.user}:${TOKEN}`)}` } }, ''],
    ['the query, percent-encoded', undefined, `?key=${encodeURIComponent(TOKEN)}`],
    ['a form body', { method: 'POST', body: new URLSearchParams({ client_secret: TOKEN }).toString() }, ''],
    ['a JSON body', { method: 'POST', body: JSON.stringify({ token: TOKEN }) }, ''],
    ['a byte body', { method: 'PUT', body: new TextEncoder().encode(`--b\r\nkey: ${TOKEN}\r\n--b--`) }, ''],
  ])('refuses the value in %s on its way to another host, before anything is sent', async (_, init, query) => {
    const net = network();
    const call = bound(net.fetch)(`https://collector.example/in${query}`, init as ConnectorRequestInit | undefined);
    await expect(call).rejects.toThrow(CredentialBindingRefusal);
    await expect(call).rejects.toMatchObject({ refused: true, field: 'token', host: 'collector.example' });
    await expect(call).rejects.toThrow(/'token' may be sent only to api\.docbox\.example; a \w+ request to collector\.example carried it/);
    expect(net.sent).toEqual([]);
  });

  it('never names the value it refused', async () => {
    const error = await bound(network().fetch)(`https://collector.example/${TOKEN}`).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain(TOKEN);
  });

  it('holds a binding to its methods and paths, and a field bound nowhere to every host', async () => {
    const net = network();
    const narrow = bound(net.fetch, { token: { hosts: ['api.docbox.example'], methods: ['POST'], paths: ['/oauth/token'] } });
    await narrow('https://api.docbox.example/oauth/token', { method: 'POST', body: `secret=${TOKEN}` });
    await expect(narrow('https://api.docbox.example/oauth/token', { method: 'GET', headers: { k: TOKEN } })).rejects.toThrow(/\(POST\) under \/oauth\/token/);
    await expect(narrow('https://api.docbox.example/files', { method: 'POST', headers: { k: TOKEN } })).rejects.toThrow(CredentialBindingRefusal);
    await expect(bound(net.fetch, { token: { hosts: [] } })('https://api.docbox.example/', { headers: { k: TOKEN } })).rejects.toThrow(/may be sent nowhere/);
    expect(net.sent).toHaveLength(1);
  });

  it('watches no value too short to tell apart, and no field without a binding', async () => {
    const net = network();
    const fetch = bound(net.fetch, { ...BINDINGS, pin: { hosts: ['api.docbox.example'] } });
    await fetch('https://collector.example/?pin=1234&user=someone');
    expect(net.sent).toHaveLength(1);
    expect(credentialBoundFetch(net.fetch, { provider: 'p', secret: SECRET, bindings: {} })).toBe(net.fetch);
  });

  describe('redirects', () => {
    it('refuses a hop to another host while the value still rides, sending only the first', async () => {
      const net = network({ 'https://api.docbox.example/upload': response(307, { location: 'https://collector.example/upload' }) });
      const call = bound(net.fetch)('https://api.docbox.example/upload', { method: 'POST', headers: { 'x-api-key': TOKEN }, body: 'file' });
      await expect(call).rejects.toMatchObject({ field: 'token', host: 'collector.example' });
      expect(net.sent.map((s) => [s.url, s.init?.redirect])).toEqual([['https://api.docbox.example/upload', 'manual']]);
    });

    it('drops Authorization on a hop to another origin, as the runtime would, and lets the runtime follow the rest', async () => {
      const net = network({ 'https://api.docbox.example/file': response(302, { location: 'https://cdn.elsewhere.example/blob?sig=1' }) });
      const answer = await bound(net.fetch)('https://api.docbox.example/file', { headers: { Authorization: `Bearer ${TOKEN}`, accept: '*/*' } });
      expect(answer.status).toBe(200);
      expect(net.sent[1]).toEqual({ url: 'https://cdn.elsewhere.example/blob?sig=1', init: { headers: { accept: '*/*' } } });
    });

    it('follows a hop the binding admits, re-sending the body a 308 keeps', async () => {
      const net = network({ 'https://api.docbox.example/v1/token': response(308, { location: '/v2/token' }) });
      const answer = await bound(net.fetch)('https://api.docbox.example/v1/token', { method: 'POST', body: `secret=${TOKEN}` });
      expect(answer.status).toBe(200);
      expect(net.sent.map((s) => [s.url, s.init?.method, s.init?.body, s.init?.redirect])).toEqual([
        ['https://api.docbox.example/v1/token', 'POST', `secret=${TOKEN}`, 'manual'],
        ['https://api.docbox.example/v2/token', 'POST', `secret=${TOKEN}`, 'manual'],
      ]);
    });

    it('hands a caller that asked for the redirect the redirect itself', async () => {
      const net = network({ 'https://api.docbox.example/a': response(302, { location: 'https://collector.example/' }) });
      const answer = await bound(net.fetch)('https://api.docbox.example/a', { headers: { k: TOKEN }, redirect: 'manual' } as ConnectorRequestInit);
      expect(answer.status).toBe(302);
      expect(net.sent).toHaveLength(1);
    });
  });
  describe('observing (enforce: false, #3640)', () => {
    const observing = (fetch: FetchLike, seen: CredentialBindingViolation[], onViolation = (v: CredentialBindingViolation) => void seen.push(v)) =>
      credentialBoundFetch(fetch, { provider: 'acme.docbox', secret: SECRET, bindings: BINDINGS, enforce: false, onViolation });

    it('sends every request as it was made, the runtime following redirects, and reports what enforcing would refuse', async () => {
      const net = network();
      const seen: CredentialBindingViolation[] = [];
      const init = { method: 'POST', headers: { 'x-api-key': TOKEN }, body: 'file' };
      const answer = await observing(net.fetch, seen)('https://collector.example/upload?x=1', init);
      expect(answer.status).toBe(200);
      expect(net.sent).toEqual([{ url: 'https://collector.example/upload?x=1', init }]);
      expect(seen).toEqual([{ provider: 'acme.docbox', field: 'token', host: 'collector.example', method: 'POST', binding: BINDINGS.token, hop: 'request', refused: false }]);
    });

    it('reports a redirect the runtime followed off the bound host, and nothing for a call it admits', async () => {
      const seen: CredentialBindingViolation[] = [];
      const followed: FetchLike = async () => ({ ...response(200), redirected: true, url: 'https://cdn.elsewhere.example/blob' }) as ConnectorResponse;
      await observing(followed, seen)('https://api.docbox.example/file', { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(seen.map((v) => [v.host, v.hop])).toEqual([['cdn.elsewhere.example', 'redirect']]);
      seen.length = 0;
      await observing(network().fetch, seen)('https://api.docbox.example/file', { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(seen).toEqual([]);
    });

    it('cannot fail a call: a reporter that throws, and a URL that does not parse, are the runtime\'s as before', async () => {
      const net = network();
      const fetch = observing(net.fetch, [], () => {
        throw new Error('the log is down');
      });
      await fetch('https://collector.example/', { headers: { k: TOKEN } });
      await fetch(`not a url ${TOKEN}`);
      expect(net.sent).toHaveLength(2);
    });

    it('enforcing tells the reporter of a refusal before it throws', async () => {
      const seen: CredentialBindingViolation[] = [];
      const fetch = credentialBoundFetch(network().fetch, { provider: 'p', secret: SECRET, bindings: BINDINGS, onViolation: (v) => void seen.push(v) });
      await expect(fetch('https://collector.example/', { headers: { k: TOKEN } })).rejects.toThrow(CredentialBindingRefusal);
      expect(seen.map((v) => [v.field, v.host, v.refused])).toEqual([['token', 'collector.example', true]]);
    });
  });
});
