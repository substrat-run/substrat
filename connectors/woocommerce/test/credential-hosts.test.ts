/**
 * D-81: WooCommerce's keys ride as `Basic` to the tenant's own store, so the host is the one the
 * connection's `storeUrl` names. The suite's world holds every call to it; this runs a sweep with
 * keys long enough to be watched (the mock's defaults are not).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WooCommerceMock, woocommerceCredentialHosts } from '../src/index.js';
import { world } from './world.js';

let w: Awaited<ReturnType<typeof world>> | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

describe('WooCommerce credential hosts (D-81)', () => {
  it('binds both keys to the host the store URL names, and nowhere for one that does not parse', () => {
    expect(woocommerceCredentialHosts({ storeUrl: 'https://Shop.Example.com/store/', consumerKey: 'k', consumerSecret: 's' })).toEqual({
      consumerKey: { hosts: ['shop.example.com'] },
      consumerSecret: { hosts: ['shop.example.com'] },
    });
    expect(woocommerceCredentialHosts({ storeUrl: 'http://shop.example.com' })).toEqual({ consumerKey: { hosts: [] }, consumerSecret: { hosts: [] } });
  });

  it('sweeps a store through the bound host with keys long enough to be watched', async () => {
    w = await world(new WooCommerceMock({ consumerKey: `ck_${'a'.repeat(40)}`, consumerSecret: `cs_${'b'.repeat(40)}` }));
    await w.bind();
    expect(await w.sweep()).toMatchObject({ found: 1, failed: [] });
  });
});
