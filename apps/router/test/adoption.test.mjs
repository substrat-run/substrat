import { expect, it, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { instanceAuthFor } from '@substrat-run/vertical-auth';
import { signInEntries } from '../adopt/sign-in.mjs';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

it('refuses a bearer from an earlier Meridian registration at the same team issuer', async () => {
  const issuer = 'https://issuer.example.test';
  const entries = signInEntries(issuer, { clientId: 'current', clientSecret: crypto.randomUUID() });
  const config = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
  const auth = await instanceAuthFor({
    directory: { authWiring: async () => ({ config, sessionSecret: crypto.randomUUID() }) },
    scopeId: 'app', envSpec: [], env: {},
  });
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const keys = [{ ...await exportJWK(publicKey), alg: 'RS256', kid: 'team' }];
  vi.stubGlobal('fetch', async url => String(url) === issuer + '/jwks'
    ? Response.json({ keys }) : Response.json({ issuer, jwks_uri: issuer + '/jwks' }));
  const provider = auth.provider();
  async function resolve(client) {
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'team' })
      .setIssuer(issuer).setSubject('owner').setAudience(client).setIssuedAt().setExpirationTime('5m').sign(privateKey);
    return provider.resolve(new Headers({ authorization: 'Bearer ' + token }), 'https://meridian.example.test/api/me');
  }
  try {
    expect((await resolve('current'))?.sub).toBe('owner');
    expect(await resolve('previous')).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
