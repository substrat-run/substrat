import { describe, expect, it } from 'vitest';
import type { FetchLike } from '@substrat-run/kernel';
import { prepareWooCommerceCandidate, probeWooCommerceSecret } from '../src/index.js';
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
