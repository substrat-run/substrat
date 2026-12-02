import { describe, expect, it } from 'vitest';
import { FortnoxMock, fortnoxCallConfig, fortnoxCallOptionsOf, readFortnoxConsent, runFortnoxCall } from '../src/index.js';

/**
 * Fortnox over the one call contract (#3377): what each probe answers as the connection's state, and
 * which calls it refuses as the platform's own failure. The stored probe's write landing where the
 * console reads it is held in `sweep.test.ts`, through the platform's door (`on-host.ts`).
 */
describe('fortnox over the call contract', () => {
  const secret = { clientId: 'client-id', clientSecret: 'client-secret', tenantId: '123456' };
  const connection = {
    id: '01JTESTC0NNECT10N000000000',
    tenantId: '01JTESTTENANT0000000000000',
    vertical: 'books',
    provider: 'fortnox',
    externalAccountRef: '123456',
    expiresAt: null,
    secret,
  };
  const deps = (fortnox: FortnoxMock) => ({ fetch: fortnox.fetch, options: { apiBase: fortnox.apiBase, oauthBase: fortnox.oauthBase } });

  it.each([
    ['a stored probe answers the consent as one write', 'probe', 'bookkeeping companyinformation', 1],
    ['a stored probe whose mint names no scopes writes nothing', 'probe', null, 0],
    ['a candidate probe writes nothing: there is no connection yet', 'probe-candidate', 'bookkeeping companyinformation', 0],
  ] as const)('%s', async (_, role, granted, writes) => {
    const fortnox = new FortnoxMock();
    fortnox.grantedScope = granted;
    const request = role === 'probe' ? { role, provider: 'fortnox', connection, state: [] } : { role, provider: 'fortnox', secret };

    const answer = await runFortnoxCall(request, deps(fortnox));

    expect(answer).toMatchObject({ ok: true, result: { ok: true, accountRef: '123456' }, uses: [] });
    const state = answer.ok ? answer.state : [];
    expect(state).toHaveLength(writes);
    if (writes > 0) {
      const held = new Map(state.map((w) => [w.key, w.value]));
      expect(await readFortnoxConsent({ get: async (k) => held.get(k) })).toMatchObject({ granted: ['bookkeeping', 'companyinformation'] });
    }
  });

  it('carries a deployment’s options as a call’s config and reads them back unchanged', () => {
    const options = { apiBase: 'https://api.stub.example/3', oauthBase: 'https://apps.stub.example/oauth-v1', consentScopes: ['bookkeeping', 'companyinformation'] };
    expect(fortnoxCallOptionsOf(fortnoxCallConfig(options))).toEqual(options);
    expect(fortnoxCallConfig({})).toEqual({});
  });

  it.each([
    ['a malformed call', { role: 'probe', provider: 'fortnox' }, /not a connector call/],
    ['another provider', { role: 'probe-candidate', provider: 'planima', secret }, /serves fortnox, not planima/],
    ['a sweep without the doors only a caller in process hands in', { role: 'sweep', provider: 'fortnox', connection, binding: { scopeId: '01JTESTSC0PE00000000000000', operation: 'x/y', permission: 'x:y', options: {}, declared: {}, boundAt: '2026-11-30T00:00:00.000Z' }, state: [] }, /sweep is not served/],
  ])('refuses %s as the platform’s failure, before Fortnox is called', async (_, request, error) => {
    const fortnox = new FortnoxMock();
    await expect(runFortnoxCall(request, deps(fortnox))).rejects.toThrow(error);
    expect(fortnox.calls).toHaveLength(0);
  });
});
