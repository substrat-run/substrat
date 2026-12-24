import { beforeAll, describe, expect, it } from 'vitest';
import { SignJWT, generateKeyPair } from 'jose';
import { mcpResourceOf } from '@substrat-run/contracts';
import { oidcAuthProvider, type OidcConfig } from '../src/oidc.js';
import { presentedPersonToken } from '../src/provider.js';

/**
 * K-67 (#4144): which verified bearers the bearer door records for a person's store call. Only one
 * the router takes as the person (`verifiedPersonActor` in apps/router): an `exp`, no delegation, and
 * issued to the app's own client. Everything else the door admits is admitted as before and recorded
 * for nobody, so the store call stays the app's.
 */

const ISSUER = 'https://issuer.example.test';
const CLIENT = 'docs-client';
const ORIGIN = 'https://docs.example.test';
let privateKey: CryptoKey;
let publicKey: CryptoKey;

beforeAll(async () => {
  ({ privateKey, publicKey } = (await generateKeyPair('ES256')) as { privateKey: CryptoKey; publicKey: CryptoKey });
});

async function token(claims: Record<string, unknown>, exp = true): Promise<string> {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg: 'ES256' }).setIssuer(ISSUER).setSubject('ada-sub').setIssuedAt();
  return (exp ? jwt.setExpirationTime('5m') : jwt).sign(privateKey);
}

const own: OidcConfig = { issuer: ISSUER, ownClient: CLIENT, keys: async () => publicKey };
const shared: OidcConfig = { ...own, clientId: CLIENT, resourceOf: mcpResourceOf };
const headers = (t: string) => new Headers({ authorization: `Bearer ${t}`, host: new URL(ORIGIN).host });

describe('presentedPersonToken (K-67, #4144)', () => {
  it.each<[string, OidcConfig, Record<string, unknown>]>([
    ["an access token issued to the app's own client", own, { aud: `${ORIGIN}/api`, azp: CLIENT }],
    ['its own id_token: no authorized party, its one audience the client', own, { aud: CLIENT }],
    ['a token every authorized party of which is the client', shared, { aud: CLIENT, azp: CLIENT, client_id: CLIENT }],
    ['a delivered audience admitting a token of its own client', { ...own, audience: 'docs-api' }, { aud: 'docs-api', azp: CLIENT }],
  ])('records %s, against the issuer and client it checked', async (_name, cfg, claims) => {
    const t = await token(claims);
    const subject = await oidcAuthProvider(cfg).resolve(headers(t), `${ORIGIN}/api/x`);
    expect(subject).not.toBeNull();
    expect(presentedPersonToken(subject!)).toEqual({ token: t, issuer: ISSUER, clientId: CLIENT });
    // Beside the subject, never on it: a spread, a serialization or a printed subject carries none of it.
    expect(JSON.stringify(subject)).not.toContain(t.split('.')[2]);
    expect(presentedPersonToken({ ...subject! })).toBeUndefined();
  });

  it.each<[string, OidcConfig, Record<string, unknown>, boolean?]>([
    ["an MCP client's token for this app's endpoint", shared, { aud: mcpResourceOf(ORIGIN), azp: 'mcp-client' }],
    ['a token issued to another client, on a hand-configured issuer', own, { aud: 'other-client', azp: 'other-client' }],
    ['a delivered audience admitting another client', { ...own, audience: 'docs-api' }, { aud: 'docs-api', azp: 'other-client' }],
    ['authorized parties that disagree', own, { azp: CLIENT, client_id: 'other-client' }],
    ['two audiences and no authorized party', own, { aud: [CLIENT, 'other-client'] }],
    ['a token with no exp, which the router refuses', own, { aud: CLIENT }, false],
    ['a verifier that names no own client', { issuer: ISSUER, keys: async () => publicKey }, { aud: CLIENT }],
  ])('admits %s as before and records nothing', async (_name, cfg, claims, exp = true) => {
    const subject = await oidcAuthProvider(cfg).resolve(headers(await token(claims, exp)), `${ORIGIN}/api/x`);
    expect(subject).not.toBeNull();
    expect(presentedPersonToken(subject!)).toBeUndefined();
  });

  it('records no delegation: a peer call through resolveOnBehalf, nor an `act` at the bearer door', async () => {
    const cfg: OidcConfig = { ...shared, delegation: { actors: ['master-client'], channels: ['peer'] } };
    const delegated = await token({ aud: CLIENT, azp: 'master-client', act: { iss: ISSUER, sub: 'master-client' }, scope: 'docs:read' });
    const peer = await oidcAuthProvider(cfg).resolveOnBehalf(delegated);
    expect(peer?.delegation).toBeDefined();
    expect(presentedPersonToken(peer!)).toBeUndefined();
    // The bearer door admits no peer delegation, and records nothing for what it refuses.
    expect(await oidcAuthProvider(cfg).resolve(headers(delegated), `${ORIGIN}/api/x`)).toBeNull();
  });
});
