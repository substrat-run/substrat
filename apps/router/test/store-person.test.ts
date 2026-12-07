import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { scopeId, storePersonActor, tenantId } from '@substrat-run/contracts';
import { verifyScopeStoreCall } from '@substrat-run/contracts/scope-store-envelope';
import { handleStoreCall, type StoreCallEnv } from '../src/store-calls.js';
import type { FetchLike } from '../src/store-person.js';

/**
 * K-67: the router verifies a person's token against the issuer recorded for the app and tenant,
 * signs the pseudonymous person on a version 2 envelope, and strips the token. Everything else is a
 * refusal, never a call made as the app. The issuer is a stand-in served through the injected fetch.
 */
const TENANT = tenantId.parse('01JTESTATTACHTENANT000000A');
const SCOPE = scopeId.parse('01J00000000000000000000S01');
const ISSUER = 'https://auth.example.test';
const CLIENT = 'docs-client';
const SCRIPT = 'substrat-store-graph-docs';
/** The contracts vector's key: bytes 0..31. With ISSUER and `user-1` it is that vector's actor. */
const ACTOR_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const VECTOR_ACTOR = 'person:DEcExVx249o:e7e67da444b278a3ecac3c7b698928683b462b995d279874c5eb67f4fa5ec5b0';
const vector = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/contracts/test/vectors/scope-store-envelope.json', import.meta.url).href), 'utf8'),
) as { privateKeyPkcs8: string; publicKey: string };
const PROOF = 'sbsp_' + 'A'.repeat(43);
const caller = { vertical: 'docs', tenantId: TENANT, scopeId: SCOPE, stores: [{ binding: 'GRAPH', driver: 'graph' }] };
const RECORDED = JSON.stringify({ [`${TENANT}:docs`]: { issuer: ISSUER, clientId: CLIENT } });

let signingKey: CryptoKey;
let strangerKey: CryptoKey;
let issuerFetch: FetchLike;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  const stranger = await generateKeyPair('ES256');
  signingKey = pair.privateKey;
  strangerKey = stranger.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  issuerFetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks` });
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
    return new Response('not found', { status: 404 });
  };
});

const token = (claims: JWTPayload = {}, options: { key?: CryptoKey; expiresIn?: string | number } = {}): Promise<string> =>
  new SignJWT({ azp: CLIENT, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setIssuer(typeof claims.iss === 'string' ? claims.iss : ISSUER)
    .setSubject(typeof claims.sub === 'string' ? claims.sub : 'user-1')
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '5m')
    .sign(options.key ?? signingKey);

const notDispatched = { get: () => { throw new Error('not dispatched'); } };
const personEnv = (overrides: Partial<StoreCallEnv> = {}): StoreCallEnv => ({
  STORE_CALLER_KEY: vector.privateKeyPkcs8,
  STORE_CALLER_ENVELOPE_V2_SCRIPT: SCRIPT,
  STORE_ACTOR_KEY: ACTOR_KEY,
  STORE_PERSON_ISSUERS: RECORDED,
  DISPATCH: notDispatched,
  ...overrides,
});

describe('handleStoreCall names a verified person (K-67)', () => {
  it('signs the pseudonymous person on version 2 and strips the token before the store', async () => {
    const seen: { header?: string; signature?: string; raw?: string } = {};
    const presented = await token();
    const outcome = await handleStoreCall(
      personEnv({
        DISPATCH: {
          get: () => ({
            fetch: async (request) => {
              seen.raw = await request.text();
              seen.header = request.headers.get('x-substrat-store-envelope') ?? '';
              seen.signature = request.headers.get('x-substrat-store-signature') ?? '';
              return Response.json({ result: 1 });
            },
          }),
        },
      }),
      caller,
      { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF, onBehalf: { token: presented } },
      undefined,
      { fetch: issuerFetch },
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(seen.raw).not.toContain(presented);
    expect(seen.raw).not.toContain('onBehalf');
    const verdict = await verifyScopeStoreCall({
      envelope: seen.header ?? '',
      signature: seen.signature ?? '',
      body: seen.raw ?? '',
      keys: { caller: [vector.publicKey], platform: [] },
      script: SCRIPT,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict).toMatchObject({ ok: true, envelope: { v: 2, aud: 'caller', actor: VECTOR_ACTOR } });
    expect(await storePersonActor(ACTOR_KEY, ISSUER, 'user-1')).toBe(VECTOR_ACTOR);
  });

  it('makes a call without a token as the app, with an issuer recorded or not', async () => {
    for (const issuers of [RECORDED, undefined]) {
      let header = '';
      await handleStoreCall(
        personEnv({
          STORE_PERSON_ISSUERS: issuers,
          DISPATCH: { get: () => ({ fetch: async (request) => ((header = request.headers.get('x-substrat-store-envelope') ?? ''), Response.json({ result: 1 })) }) },
        }),
        caller,
        { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF },
      );
      expect(atob(header.replaceAll('-', '+').replaceAll('_', '/')).split('\n')[6]).toBe('app');
    }
  });

  const refusedCases: [string, () => Promise<{ env?: Partial<StoreCallEnv>; token: string; fetch?: FetchLike }>, number, string][] = [
    ['no issuer recorded for any app (the default)', async () => ({ env: { STORE_PERSON_ISSUERS: undefined }, token: await token() }), 403, 'substrat.person_refused'],
    ['an issuer recorded for another app only', async () => ({ env: { STORE_PERSON_ISSUERS: JSON.stringify({ [`${TENANT}:other`]: { issuer: ISSUER, clientId: CLIENT } }) }, token: await token() }), 403, 'substrat.person_refused'],
    ['a setting that is not JSON', async () => ({ env: { STORE_PERSON_ISSUERS: '{' }, token: await token() }), 403, 'substrat.person_refused'],
    ['an issuer that is plain http off loopback', async () => ({ env: { STORE_PERSON_ISSUERS: JSON.stringify({ [`${TENANT}:docs`]: { issuer: 'http://auth.example.test', clientId: CLIENT } }) }, token: await token() }), 403, 'substrat.person_refused'],
    ['a store script still on version 1', async () => ({ env: { STORE_CALLER_ENVELOPE_V2_SCRIPT: undefined }, token: await token() }), 403, 'substrat.person_refused'],
    ['no actor key', async () => ({ env: { STORE_ACTOR_KEY: undefined }, token: await token() }), 503, 'substrat.unavailable'],
    ['an expired token', async () => ({ token: await token({}, { expiresIn: Math.floor(Date.now() / 1000) - 600 }) }), 401, 'substrat.person_refused'],
    ['a token issued to another client', async () => ({ token: await token({ azp: 'another-client' }) }), 401, 'substrat.person_refused'],
    ['a token from another issuer', async () => ({ token: await token({ iss: 'https://elsewhere.example.test' }) }), 401, 'substrat.person_refused'],
    ['a token signed by a key the issuer does not publish', async () => ({ token: await token({}, { key: strangerKey }) }), 401, 'substrat.person_refused'],
    ['a delegated token (act)', async () => ({ token: await token({ act: { sub: 'another-client' } }) }), 401, 'substrat.person_refused'],
    ['something that is not a token', async () => ({ token: 'not.a.token' }), 401, 'substrat.person_refused'],
    ['an issuer that cannot be reached', async () => ({ token: await token(), fetch: async () => new Response('down', { status: 503 }) }), 503, 'substrat.unavailable'],
  ];

  it.each(refusedCases)('refuses %s, before anything is dispatched', async (_name, setup, status, code) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { env, token: presented, fetch } = await setup();
      const outcome = await handleStoreCall(
        personEnv(env),
        caller,
        { scopeId: SCOPE, binding: 'GRAPH', operation: 'read', proof: PROOF, onBehalf: { token: presented } },
        undefined,
        { fetch: fetch ?? issuerFetch },
      );
      expect(outcome).toMatchObject({ ok: false, status, code });
      expect(JSON.stringify(outcome)).not.toContain(presented);
    } finally {
      warn.mockRestore();
    }
  });
});
