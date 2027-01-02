import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_BODY_MAX_BYTES, CREDENTIAL_REF_HEADER, credentialBodyMarker, credentialRefHeader, type CredentialResolution } from '@substrat-run/contracts';
import { CREDENTIAL_ANSWER_MAX_BYTES } from '../src/credential-body.js';
import worker, { type Env } from '../src/worker.js';

/**
 * A credential placed in a JSON body at the fence (D-91, #3476): only where the connector declared it,
 * only for a declared host, with the rest of the body as the app wrote it, and never back in the answer.
 */
const SECRET = 'p"w ö+/9f8e7d';
const SECRET_64 = Buffer.from(SECRET, 'utf8').toString('base64');
const PLAIN = credentialBodyMarker('plain');
const BASE64 = credentialBodyMarker('base64');
const SIGN_IN = 'https://eu1.crm.example/v1/signin';

function setup(answer: () => Response = () => Response.json({ token: 't-1' }), over: Partial<Extract<CredentialResolution, { ok: true }>> = {}) {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => (sent.push(request), answer())));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const resolve = vi.fn(async () => ({
    ok: true,
    value: SECRET,
    binding: { hosts: ['*.crm.example'], methods: ['POST'], paths: ['/v1/signin'] },
    scheme: { as: 'json', member: ['login', 'password'], encodings: ['plain', 'base64'] },
    ...over,
  }));
  const env = {
    ROUTER: { fetch: async () => new Response('routed') },
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    PLATFORM_CP_URL: 'https://console.substrat.net',
    OUTBOUND_POLICY: { slug: 'acme', tenant: 't1', scope: 's1', hosts: ['*.crm.example', '*.crm-two.example'] },
    CREDENTIAL_INJECTION: 'on',
    CREDENTIALS: { resolve },
  } as unknown as Env;
  const post = (body: BodyInit, url = SIGN_IN, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(url, { method: 'POST', body, headers: { 'content-type': 'application/json', [CREDENTIAL_REF_HEADER]: credentialRefHeader({ provider: 'acme.crm', field: 'password' }), ...headers } }),
      env,
    );
  return { sent, resolve, warn, post };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a credential placed in a JSON body', () => {
  it.each([
    ['as typed', PLAIN, SECRET],
    ['as base64', BASE64, SECRET_64],
  ])('goes %s in the marker place, and every other byte is the app own', async (_name, marker, value) => {
    const s = setup();
    // What a body written anew would change: spacing, an escape, a number past a double.
    const around = (v: string) => `{ "id": 12345678901234567890,\n "name":"\\u00e5", "login": {"user":"u", "password" : ${JSON.stringify(v)} } }`;

    const res = await s.post(around(marker), SIGN_IN, { 'content-length': String(around(marker).length) });

    expect(await res.json()).toEqual({ token: 't-1' });
    const out = s.sent[0]!;
    expect(await out.text()).toBe(around(value));
    expect(out.headers.has('content-length')).toBe(false);
    expect(out.headers.has(CREDENTIAL_REF_HEADER)).toBe(false);
    expect(out.redirect).toBe('manual');
  });

  const body = (over: object = {}) => JSON.stringify({ login: { user: 'u', password: PLAIN }, ...over });
  it.each([
    ['a body with no marker', JSON.stringify({ login: { user: 'u', password: 'x' } }), {}],
    ['a marker in another member', JSON.stringify({ login: { user: PLAIN, password: 'x' } }), {}],
    ['a marker twice', body({ note: PLAIN }), {}],
    ['a marker under a name written twice, which parsing drops', `{"login":{"user":"${PLAIN}","user":"bob","password":"${PLAIN}"}}`, {}],
    ['a marker in an object a second name replaces', `{"x":{"user":"${PLAIN}"},"x":1,"login":{"password":"${PLAIN}"}}`, {}],
    ['one marker under a name written twice, beside an escaped one', `{"x":"${PLAIN}","x":1,"login":{"password":"substrat-credential\\u003aplain"}}`, {}],
    ['a marker spelled as a name, beside an escaped one', `{"${PLAIN}":1,"login":{"password":"substrat-credential\\u003aplain"}}`, {}],
    ['a body that is not JSON', `login.password=${PLAIN}`, {}],
    ['another content type', body(), { 'content-type': 'text/plain' }],
    ['a compressed body', body(), { 'content-encoding': 'gzip' }],
    ['a body past the limit', body({ pad: 'x'.repeat(CREDENTIAL_BODY_MAX_BYTES) }), {}],
  ])('refuses %s and sends nothing', async (_name, sent, headers) => {
    const s = setup();
    const res = await s.post(sent, SIGN_IN, headers);
    expect(res.status).toBe(400);
    expect(s.sent).toEqual([]);
    expect(`${await res.text()}${JSON.stringify(s.warn.mock.calls)}`).not.toMatch(/9f8e7d/);
  });

  it('refuses a stored value that is not valid text, before anything is sent', async () => {
    const s = setup(undefined, { value: 'long enough \ud800' });
    expect((await s.post(body())).status).toBe(400);
    expect(s.sent).toEqual([]);
  });

  it('refuses an encoding the field does not declare', async () => {
    const s = setup(undefined, { scheme: { as: 'json', member: ['login', 'password'], encodings: ['base64'] } });
    expect((await s.post(body())).status).toBe(400);
    expect(s.sent).toEqual([]);
  });

  // The address is answered at run time by another service, so nothing but the declaration holds it.
  it.each([
    ['outside the declared hosts, before the credential is opened', 'https://eu1.crm.example.evil.test/v1/signin', 0],
    ['the bare name under a wildcard', 'https://crm.example/v1/signin', 0],
    ['declared, and not among the field own hosts', 'https://eu1.crm-two.example/v1/signin', 1],
    ['a field host, at a path that is no sign-in', 'https://eu1.crm.example/v1/notes', 1],
  ])('sends nothing to an address that is %s', async (_name, url, opened) => {
    const s = setup();
    expect((await s.post(body(), url)).status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.resolve).toHaveBeenCalledTimes(opened);
  });

  it.each([
    ['as it is', () => new Response(`sent: ${SECRET}`)],
    ['as base64', () => Response.json({ echo: SECRET_64 })],
    ['behind JSON escapes', () => new Response(`{"error":"bad p\\u0022w \\u00f6+/9f8e7d"}`, { status: 401 })],
    ['in HTML, with entities', () => new Response('<p>Wrong: p&quot;w &#xF6;&#43;/9f8e7d</p>', { status: 401 })],
    ['in a link, with lower-case percent escapes', () => new Response('<a href="/retry?p=p%22w+%c3%b6%2b%2f9f8e7d">')],
    ['under a JSON name written twice, escaped', () => new Response(`{"e":"p\\u0022w \\u00f6+/9f8e7d","e":1}`)],
    ['in a header', () => new Response('{}', { headers: { 'x-echo': encodeURIComponent(SECRET) } })],
    ['or is too long to look through', () => new Response('x'.repeat(CREDENTIAL_ANSWER_MAX_BYTES + 1))],
  ])('withholds an answer that repeats the credential %s', async (_name, answer) => {
    const s = setup(answer);
    const res = await s.post(body());
    expect(res.status).toBe(403);
    expect(res.headers.has('x-echo')).toBe(false);
    const text = await res.text();
    expect(text).toMatch(/the request was sent, and its answer is withheld/);
    expect(text).not.toMatch(/9f8e7d/);
  });

  it('looks for a short credential where no letter or digit touches it, so a token or a header that holds it by chance passes', async () => {
    const short = { value: '1234' };
    const passed = await setup(() => Response.json({ token: 'a1234-1234b' }, { status: 201, headers: { 'x-trace': 'max-age=1234' } }), short).post(body());
    expect([passed.status, passed.headers.get('x-trace'), await passed.json()]).toEqual([201, 'max-age=1234', { token: 'a1234-1234b' }]);
    for (const answer of [Response.json({ echo: '1234' }), Response.json({ e: 'wrong password 1234 for bob' }), new Response('a1234b, then (1234)'), new Response('{}', { headers: { 'x-echo': '1234' } })]) {
      expect((await setup(() => answer, short).post(body())).status).toBe(403);
    }
  });
});
