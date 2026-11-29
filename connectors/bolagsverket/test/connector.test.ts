import { describe, expect, it } from 'vitest';
import { fetchLikeOf } from '@substrat-run/kernel';
import { probeBolagsverketConnection, probeBolagsverketSecret } from '../src/connector.js';
import { API_BASE, CREDENTIAL, TOKEN, TOKEN_URL, fakeFetch, type Reply } from './fixture.js';

const TENANT = '01J00000000000000000000000';

const options = (api: Reply[], token?: Reply) => {
  const fake = fakeFetch(api, token);
  return { fake, options: { fetch: fetchLikeOf(fake.fetch), tokenUrl: TOKEN_URL, apiBase: API_BASE, environment: 'test' as const } };
};

describe("the platform's egress refusal", () => {
  // The egress worker answers a host outside the connector's declared egress with a 403 marked
  // `x-substrat-egress: refused`. The credential never reached the provider, so it is not refused.
  const EGRESS = { status: 403, body: { error: 'outbound refused' }, headers: { 'x-substrat-egress': 'refused' } };

  it.each([
    ['on the token mint', [] as Reply[], EGRESS],
    ['on the ping', [EGRESS], undefined],
  ])('reads as inconclusive %s, where an unmarked 403 is a refusal', async (_, api, token) => {
    const { options: o } = options(api, token);
    expect(await probeBolagsverketSecret(CREDENTIAL, o)).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(/egress|outbound refused/) });
    const unmarked = { status: 403, body: { error: 'forbidden' } };
    const { options: plain } = options(token ? [] : [unmarked], token ? unmarked : undefined);
    expect(await probeBolagsverketSecret(CREDENTIAL, plain)).toMatchObject({ ok: false, refused: true });
  });
});

describe('probeBolagsverketSecret', () => {
  it('mints and pings, and names the environment and the granted scopes', async () => {
    const { options: o } = options([{ status: 200, body: '' }], {
      status: 200,
      body: { ...TOKEN, scope: 'vardefulla-datamangder:read' },
    });
    expect(await probeBolagsverketSecret(CREDENTIAL, o)).toEqual({
      ok: true,
      refused: false,
      accountRef: null,
      accountLabel: null,
      facts: [
        { label: 'Environment', value: 'test' },
        { label: 'Scopes', value: 'vardefulla-datamangder:read' },
      ],
      error: null,
    });
  });

  it('fails a client granted ping but not read, and says why', async () => {
    const { options: o } = options([{ status: 200, body: '' }], {
      status: 200,
      body: { ...TOKEN, scope: 'vardefulla-datamangder:ping' },
    });
    expect(await probeBolagsverketSecret(CREDENTIAL, o)).toMatchObject({
      ok: false,
      refused: true,
      facts: expect.arrayContaining([{ label: 'Lookups', value: expect.stringMatching(/vardefulla-datamangder:read/) }]),
    });
  });

  it('refuses an incomplete credential without a request', async () => {
    const { fake, options: o } = options([]);
    expect(await probeBolagsverketSecret({ clientId: 'placeholder-client' }, o)).toMatchObject({
      ok: false,
      refused: true,
      error: expect.stringMatching(/clientSecret/),
    });
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ['a turned-away client as refused', [], { status: 401, body: { error: 'invalid_client' } }, true],
    ['a 429 as inconclusive, without waiting it out', [{ status: 429, body: '', headers: { 'Retry-After': '30' } }], undefined, false],
  ])('reads %s', async (_, api, token, refused) => {
    const { options: o } = options(api, token);
    expect(await probeBolagsverketSecret(CREDENTIAL, o)).toMatchObject({ ok: false, refused });
  });
});

describe('probeBolagsverketConnection', () => {
  it('probes the pair the platform opened through the fetch it was handed, and throws on one that does not read as a pair', async () => {
    const { fake, options: o } = options([{ status: 200, body: '' }]);
    const { fetch, ...config } = o;
    expect(await probeBolagsverketConnection({ secret: CREDENTIAL, fetch }, config)).toMatchObject({ ok: true });
    // The token mint and the ping: each a call the platform records as a use of the connection.
    expect(fake.calls.map((c) => c.url)).toEqual([TOKEN_URL, `${API_BASE}/isalive`]);
    // An unopenable stored credential is the platform's fault, not a refused one.
    await expect(probeBolagsverketConnection({ secret: { clientId: 'placeholder-client' }, fetch }, config)).rejects.toThrow(/clientSecret/);
  });
});
