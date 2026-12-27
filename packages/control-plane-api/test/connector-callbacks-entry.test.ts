import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadEntry } from './support/callbacks-entry.js';

/**
 * The fixture's deployed worker entry, called as the platform calls it. The suite beside this one calls the connectors
 * and the module directly and cannot see what the entry mounts: a generated entry mounts no connectors, and then each
 * of these answers 501.
 */
const PROBE = '/internal/connector-probe';
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });

describe('examples/connector-callbacks, the worker entry itself', () => {
  describe('with a provider host listed in package.json outbound', () => {
    let entry: Awaited<ReturnType<typeof loadEntry>>;
    beforeAll(async () => {
      // The provider answers as an account; the platform's credential is injected at its exit, so the code sends none.
      vi.stubGlobal('fetch', async (url: string) => (String(url) === 'https://idp.trial.test/userinfo' ? new Response(JSON.stringify({ sub: 'acct-1' })) : new Response(null, { status: 404 })));
      entry = await loadEntry(['idp.trial.test']);
    }, 20_000);
    afterAll(() => {
      vi.unstubAllGlobals();
      entry.close();
    });

    it('stores the webhook connection: probes the candidate and names its account (the hook store)', async () => {
      const res = await answer(await entry.call(PROBE, { role: 'probe-candidate', provider: 'fixture.hook', secret: { signingSecret: 'x'.repeat(20) } }));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, result: { ok: true, accountRef: 'fixture-hook' } });
    });

    it('stores the OAuth connection: probes the candidate token against the listed host and names its account (the OAuth store)', async () => {
      const res = await answer(await entry.call(PROBE, { role: 'probe-candidate', provider: 'fixture.idp', secret: { accessToken: 'candidate-token' } }));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, result: { ok: true, accountRef: 'acct-1' } });
    });

    it('runs the app\'s handle for a verified delivery, one landing per bound scope (handle)', async () => {
      const scope = '01JZ0000000000000000000A01';
      const res = await answer(
        await entry.call(PROBE, {
          role: 'webhook',
          provider: 'fixture.hook',
          connection: { id: '01JZ0000000000000000000C01', tenantId: '01JZ0000000000000000000T01', vertical: 'connector-callbacks', provider: 'fixture.hook', externalAccountRef: 'fixture-hook', expiresAt: null, secret: {} },
          bindings: [{ scopeId: scope, operation: 'callbacks/land', permission: 'callbacks:land', options: {}, declared: {}, boundAt: '2026-12-27T12:00:00.000Z' }],
          state: [],
          delivery: { id: 'delivery-1', scheme: 'github', receivedAt: '2026-12-27T12:00:00.000Z', headers: { 'x-github-event': 'push' }, body: '{}' },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, result: { scopes: [{ scopeId: scope, land: [{ deliveryId: 'delivery-1', event: 'push' }] }] } });
    });
  });

  describe('with no provider host listed', () => {
    let entry: Awaited<ReturnType<typeof loadEntry>>;
    beforeAll(async () => {
      entry = await loadEntry([]);
    }, 20_000);
    afterAll(() => entry.close());
    afterEach(() => vi.restoreAllMocks());

    it('declares no OAuth connector at all, and refuses the round rather than answer for a stand-in host', async () => {
      const res = await answer(await entry.call(PROBE, { role: 'probe-candidate', provider: 'fixture.idp', secret: { accessToken: 'candidate-token' } }));
      expect(res.body).toMatchObject({ ok: false, refused: true, error: expect.stringContaining('declares no connector fixture.idp') });
      // The webhook half still works: only the OAuth one needs a host.
      const hook = await answer(await entry.call(PROBE, { role: 'probe-candidate', provider: 'fixture.hook', secret: { signingSecret: 'x'.repeat(20) } }));
      expect(hook.body).toMatchObject({ ok: true });
    });
  });
});
