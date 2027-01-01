import { describe, expect, it } from 'vitest';
import type { FetchLike } from '@substrat-run/kernel';
import { prepareWooCommerceCandidate, probeWooCommerceSecret, runWooCommerceCall } from '../src/index.js';
import { WooCommerceMock } from '../src/mock.js';

/**
 * #3219: a WooCommerce connection is one store. The platform keys it on the store the probe names,
 * so a key for another store is a connection of its own; the platform opens each by its store
 * (`packages/control-plane-api/test/keyed-connector-calls.test.ts`), and the connector pins every key it is handed to the store it reads, so a connection made before keying (which holds
 * no store) cannot be handed another store's key either.
 */
const prepare = (mock: WooCommerceMock, previous?: Record<string, string>, candidate: Record<string, string> = mock.secret) =>
  prepareWooCommerceCandidate({ fetch: mock.fetch })(candidate, previous);

describe('woocommerce — a key is pinned to its store', () => {
  it('records the store a key reads, by the address the store gives itself', async () => {
    const mock = new WooCommerceMock({ storeUrl: 'https://shop.example.com', homeUrl: 'https://www.shop.example.com/' });
    const { secret } = await prepare(mock);
    expect(secret).toEqual({ ...mock.secret, store: 'www.shop.example.com' });
  });

  it.each([
    ['a keyed connection of the same store', { storeUrl: 'https://shop.example.com', store: 'www.shop.example.com' }],
    ['an unkeyed one pasted with the address the store gives itself', { storeUrl: 'https://www.shop.example.com' }],
    ['an unkeyed one pasted with the same address', { storeUrl: 'https://SHOP.example.com/' }],
  ])('replaces the key of %s', async (_, held) => {
    const mock = new WooCommerceMock({ storeUrl: 'https://shop.example.com', homeUrl: 'https://www.shop.example.com' });
    const previous = { consumerKey: 'ck_old', consumerSecret: 'cs_old', ...held };
    await expect(prepare(mock, previous)).resolves.toMatchObject({ secret: { store: 'www.shop.example.com' } });
  });

  it.each([
    ['a keyed connection of another store', { storeUrl: 'https://shop.example.com', store: 'other.example.com' }],
    ['an unkeyed connection of another store', { storeUrl: 'https://other.example.com' }],
  ])('refuses, storing nothing, a key for another store than %s', async (_, held) => {
    const mock = new WooCommerceMock();
    const previous = { consumerKey: 'ck_old', consumerSecret: 'cs_old', ...held };
    await expect(prepare(mock, previous)).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/reads the store at shop\.example\.com, and this connection is for other\.example\.com/),
    });
  });

  it('refuses a key the store refuses (422), and answers 503 when the store does not answer', async () => {
    const mock = new WooCommerceMock({ consumerSecret: 'cs_right' });
    await expect(prepare(mock, undefined, { ...mock.secret, consumerSecret: 'cs_wrong' })).rejects.toMatchObject({ status: 422 });
    await expect(prepare(mock, undefined, { ...mock.secret, storeUrl: 'https://gone.example.com' })).rejects.toMatchObject({ status: 503 });
  });
});

describe('woocommerce — a store that quotes the key it was sent', () => {
  const secret = { storeUrl: 'https://shop.example.com', consumerKey: 'made-up-consumer-key', consumerSecret: 'made-up-consumer-secret' };
  const basic = btoa(`${secret.consumerKey}:${secret.consumerSecret}`);
  const said = `no user for ${secret.consumerKey} / ${secret.consumerSecret} (Basic ${basic}), nor for ck_partly0001`;

  it.each([401, 500])('has it masked in every word repeated of a %s', async (status) => {
    const body = JSON.stringify({ code: `bad_${secret.consumerSecret}`, message: said });
    // The unauthenticated index answers, so the probe reaches the call that carries the key.
    const fetch = (async (url: string) =>
      String(url).endsWith('/wp-json/wc/v3') ? Response.json({ namespace: 'wc/v3' }) : new Response(body, { status })) as unknown as FetchLike;
    const refusal = await prepareWooCommerceCandidate({ fetch })(secret, undefined).then(() => '', (e: Error) => e.message);
    const probed = (await probeWooCommerceSecret(secret, { fetch })).error;
    for (const words of [refusal, probed]) {
      expect(words).toMatch(/no user for •••• \/ •••• \(Basic ••••\), nor for ck_••••/);
      expect(words).not.toMatch(/made-up|partly/);
    }
  });
});

describe('woocommerce — the prepare call (#3377)', () => {
  const call = (body: Record<string, unknown>, fetch: FetchLike) => runWooCommerceCall({ role: 'prepare', provider: 'woocommerce', ...body }, { fetch });
  const held = { storeUrl: 'https://other.example.com', consumerKey: 'made-up-held-key', consumerSecret: 'made-up-held-secret', store: 'other.example.com' };
  const candidate = { storeUrl: 'https://shop.example.com', consumerKey: 'made-up-consumer-key', consumerSecret: 'made-up-consumer-secret' };
  const mock = () => new WooCommerceMock(candidate);

  it('answers the key pinned to its store', async () => {
    await expect(call({ candidate }, mock().fetch)).resolves.toEqual({ ok: true, result: { secret: { ...candidate, store: 'shop.example.com' } }, state: [], uses: [] });
  });

  // A store that quotes the key back, refusing it and failing.
  const quoting = (status: number) =>
    (async () => new Response(JSON.stringify({ code: 'no', message: `not ${candidate.consumerKey} ${candidate.consumerSecret}` }), { status })) as unknown as FetchLike;
  it.each<[string, Record<string, string>, Record<string, string> | undefined, FetchLike, number]>([
    ['an incomplete key', { storeUrl: candidate.storeUrl, consumerSecret: candidate.consumerSecret }, undefined, mock().fetch, 422],
    ['a key the store refuses', candidate, undefined, quoting(401), 422],
    ['an address that is no store', { ...candidate, storeUrl: 'https://localhost' }, undefined, mock().fetch, 422],
    ["another store's key", candidate, held, mock().fetch, 422],
    ['a store that does not answer', candidate, undefined, quoting(500), 503],
  ])('refuses %s as its result, in the words and with the status of the preparation itself, and no credential', async (_, given, previous, fetch, status) => {
    const thrown = await prepareWooCommerceCandidate({ fetch })(given, previous).then(() => null, (e: Error & { status: number }) => ({ status: e.status, error: e.message }));
    const answer = await call({ candidate: given, ...(previous ? { previous } : {}) }, fetch);
    expect(answer).toEqual({ ok: true, result: { refusal: thrown }, state: [], uses: [] });
    expect(thrown!.status).toBe(status);
    expect(JSON.stringify(answer)).not.toContain('made-up');
  });

  it('refuses a call that does not read as one by its field, never its value', async () => {
    const bad = await call({ candidate: { ...candidate, consumerKey: ['made-up-consumer-key'] } }, mock().fetch).then(() => '', String);
    expect(bad).toMatch(/not a connector call: candidate\.consumerKey/);
    expect(bad).not.toContain('made-up');
    await expect(call({ provider: 'shopify', candidate }, mock().fetch)).rejects.toThrow('this connector serves woocommerce, not shopify');
  });
});
