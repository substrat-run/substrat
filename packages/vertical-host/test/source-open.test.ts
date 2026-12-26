import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { substratError, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { mintSourceOpenToken, mountSourceItemOpen, type SourceOpenPerson, type SpentTokens } from '../src/source-open.js';

const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const KEY = 'test-open-token-key-0123456789abcdef';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const LINK = 'https://files.example.test/bucket/inbox/q3.pdf?X-Amz-Signature=00';
const proof = { proof: 'sbsr_' + 'A'.repeat(43), provider: 'acme.files', connectionId: 'conn-1', itemId: 'inbox/q3.pdf', entity: { entityType: 'document', entityId: 'D1' }, expiresAt: '2026-12-24T12:01:00.000Z' };

function harness(opts: { holds?: boolean; signedIn?: boolean; relay?: () => Response; tokens?: boolean } = {}) {
  const minted: unknown[] = [];
  const relayed: unknown[] = [];
  const spent = new Set<string>();
  const store: SpentTokens = { claim: async (n) => (spent.has(n) ? false : (spent.add(n), true)) };
  const person: SourceOpenPerson = {
    tenantId: TENANT,
    scopeId: SCOPE,
    sessionId: 'session-1',
    invoke: async <O,>(operation: string, input: unknown) => {
      minted.push([operation, input]);
      if (opts.holds === false) throw substratError('permission_denied', 'no');
      return proof as O;
    },
  };
  const app = new Hono();
  mountSourceItemOpen(app, {
    path: '/api/documents/:entityId/open',
    operation: 'docs/open',
    person: () => (opts.signedIn === false ? null : person),
    access: () => ({
      controlPlaneUrl: 'https://cp.example.test',
      fetchImpl: (async (url: string, init: RequestInit) => {
        relayed.push([url, JSON.parse(String(init.body))]);
        return opts.relay?.() ?? new Response(JSON.stringify({ url: LINK, expiresAt: '2026-12-24T12:01:00.000Z' }), { status: 200 });
      }) as unknown as typeof fetch,
    }),
    ...(opts.tokens === false ? {} : { oneUseTokens: { key: KEY, spent: store } }),
    now: () => NOW,
  });
  const open = (headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }, path = '/api/documents/D1/open') => app.request(path, { headers });
  return { open, minted, relayed };
}

const token = (over: Partial<Parameters<typeof mintSourceOpenToken>[0]> = {}) =>
  mintSourceOpenToken({ key: KEY, sessionId: 'session-1', entityId: 'D1', now: NOW, ...over });

describe('mountSourceItemOpen (#4315, §4.12)', () => {
  it('mints as the person for the entity in the path, relays the proof and answers a no-store 302 to the link', async () => {
    const { open, minted, relayed } = harness();
    const res = await open();
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(LINK);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(minted).toEqual([['docs/open', { entityId: 'D1', inline: false }]]);
    expect(relayed).toEqual([
      ['https://cp.example.test/internal/connections/presign', { tenantId: TENANT, scopeId: SCOPE, proof: proof.proof, connectionId: 'conn-1', itemId: 'inbox/q3.pdf' }],
    ]);
    // A typed or bookmarked address, and the inline choice.
    expect((await open({ 'sec-fetch-site': 'none' }, '/api/documents/D1/open?disposition=inline')).status).toBe(302);
    expect(minted.at(-1)).toEqual(['docs/open', { entityId: 'D1', inline: true }]);
  });

  it.each([
    ['a cross-site request', { 'sec-fetch-site': 'cross-site' }, 403, 'source_open_cross_site'],
    ['a same-site request from another origin', { 'sec-fetch-site': 'same-site' }, 403, 'source_open_cross_site'],
    ['a bearer token', { 'sec-fetch-site': 'same-origin', authorization: 'Bearer abc' }, 403, 'source_link_delegation'],
    ['no Sec-Fetch-Site and no token', {}, 403, 'source_open_cross_site'],
  ])('refuses %s before anything is minted', async (_, headers, status, reason) => {
    const { open, minted, relayed } = harness();
    const res = await open(headers);
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect((await res.json()).reason).toBe(reason);
    expect(minted).toEqual([]);
    expect(relayed).toEqual([]);
  });

  it('answers 401 with no session, and 404 to a person without the key, relaying nothing', async () => {
    const out = harness({ signedIn: false });
    expect((await out.open()).status).toBe(401);
    expect(out.minted).toEqual([]);
    const denied = harness({ holds: false });
    expect((await denied.open()).status).toBe(404);
    expect(denied.relayed).toEqual([]);
  });

  it("answers the platform's refusal by its code, naming no link or item", async () => {
    const { open } = harness({
      relay: () =>
        new Response(JSON.stringify({ type: 'https://substrat.net/errors/not_found', title: 'Not found', status: 404, code: 'not_found', detail: 'item inbox/q3.pdf is gone', reason: 'source_item_gone' }), {
          status: 404,
          headers: { 'content-type': 'application/problem+json' },
        }),
    });
    const res = await open();
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    const text = await res.text();
    expect(text).not.toContain('q3.pdf');
    expect(text).not.toContain('X-Amz');
    // The platform's reason is the only addition: it names a state, never the item.
    expect(JSON.parse(text)).toMatchObject({ code: 'not_found', reason: 'source_item_gone' });
  });

  it('answers a platform that could not be reached as 503 with fixed wording, never the raw error', async () => {
    const { open } = harness({
      relay: () => {
        throw new TypeError('connect ECONNREFUSED 10.0.0.7:443 secret-host');
      },
    });
    const res = await open();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toMatch(/ECONNREFUSED|secret-host|10\.0\.0\.7/);
    expect(JSON.parse(text)).toMatchObject({ code: 'unavailable' });
  });

  describe('the one-use token, for a browser that sends no Sec-Fetch-Site', () => {
    it('admits a live token once, for its session and entity', async () => {
      const { open } = harness();
      const t = await token();
      expect((await open({}, `/api/documents/D1/open?t=${t}`)).status).toBe(302);
      expect((await open({}, `/api/documents/D1/open?t=${t}`)).status).toBe(403);
    });

    it.each([
      ['another entity', () => token({ entityId: 'D2' })],
      ['another session', () => token({ sessionId: 'session-2' })],
      ['an expired one', () => token({ now: NOW - 61_000 })],
      ['one signed with another key', () => token({ key: 'another-key-0123456789abcdef0000' })],
      // The signature's first character: every bit of it is data, where the last one's low bits are
      // padding, so an altered last character can decode to the same signature.
      ['an altered one', async () => (await token()).replace(/\.(.)/, (_, ch: string) => `.${ch === 'A' ? 'B' : 'A'}`)],
      ['a made-up one', async () => 'sbot_e30.' + 'A'.repeat(43)],
    ])('refuses %s, minting nothing', async (_, make) => {
      const { open, minted } = harness();
      expect((await open({}, `/api/documents/D1/open?t=${await make()}`)).status).toBe(403);
      expect(minted).toEqual([]);
    });

    it('refuses every token where the app configured none', async () => {
      const { open } = harness({ tokens: false });
      expect((await open({}, `/api/documents/D1/open?t=${await token()}`)).status).toBe(403);
    });
  });

  it("refuses a path that does not name the app's entity", () => {
    expect(() =>
      mountSourceItemOpen(new Hono(), { path: '/api/items/:itemId/open', operation: 'x', person: () => null, access: () => ({ controlPlaneUrl: 'x' }) }),
    ).toThrow(/names no :entityId/);
  });
});
