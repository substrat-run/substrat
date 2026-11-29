import { describe, expect, it } from 'vitest';
import {
  signConnectState,
  verifyConnectState,
  connectStateKeyProblem,
  connectStateKeysOf,
  ConnectStateError,
  type ConnectStateClaim,
} from '../src/connect-state.js';

const PLATFORM_SECRET = 'platform-secret-value-32-bytes-min';
const KEY = 'connect-state-key-of-its-own-32-chars';
const KEYS = { connectStateKey: KEY, platformSecret: PLATFORM_SECRET };
const claim = (over: Partial<ConnectStateClaim> = {}): ConnectStateClaim => ({
  tenantId: '01J000000000000000000TEN',
  scopeId: '01J000000000000000000SCO',
  vertical: 'bureau-books',
  provider: 'fortnox',
  principal: '01J000000000000000000PRI',
  exp: Date.now() + 60_000,
  ...over,
});

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');

/** A token signed as the module signs, under any input key and purpose label. */
async function hkdfToken(ikmSecret: string, info: string, body: unknown): Promise<string> {
  const encoded = b64(JSON.stringify(body));
  const ikm = await crypto.subtle.importKey('raw', enc.encode(ikmSecret), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('substrat-platform'), info: enc.encode(info) },
    ikm,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
  return `${encoded}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(encoded))))}`;
}

describe('connect state — the signed half of a platform-minted consent round', () => {
  it('round-trips every field, optional ones included', async () => {
    const c = claim({ returnUrl: 'https://books.example.com/clients/42', subjectRef: 'client-42' });
    const back = await verifyConnectState(KEYS, await signConnectState(KEYS, c), Date.now());
    expect(back).toEqual(c);
  });

  // Fails closed: no key, a short one, or one equal to the platform secret mints nothing and
  // verifies nothing, and no other secret is tried in its place.
  it.each([
    ['unset', { platformSecret: PLATFORM_SECRET }, /is unset/],
    ['empty', { connectStateKey: '', platformSecret: PLATFORM_SECRET }, /is unset/],
    ['short', { connectStateKey: 'short-key', platformSecret: PLATFORM_SECRET }, /shorter than 32/],
    ['the platform secret', { connectStateKey: PLATFORM_SECRET, platformSecret: PLATFORM_SECRET }, /a value of its own/],
  ])('a deployment whose key is %s mints and verifies nothing', async (_, keys, why) => {
    expect(connectStateKeyProblem(keys)).toMatch(why);
    await expect(signConnectState(keys, claim())).rejects.toBeInstanceOf(ConnectStateError);
    expect(await verifyConnectState(keys, await signConnectState(KEYS, claim()), Date.now())).toBeNull();
  });

  // What both workers read their env through: the key binding alone, never the platform
  // secret in its place, and the platform secret beside it so an equal key is refused.
  // Every other secret a worker holds is compared, and a worker env without the platform
  // secret cannot compare at all: it judges no key, so it signs and verifies nothing.
  it('refuses a key equal to any other secret the worker holds, and judges none without the platform secret', async () => {
    const env = { CONNECT_STATE_KEY: KEY, PLATFORM_SECRET };
    expect(connectStateKeyProblem(connectStateKeysOf(env))).toBeNull();
    for (const name of ['ROUTER_SECRET', 'PUSH_TOKEN_SECRET', 'TENANT_TOKEN_SECRET', 'SERVICE_TOKEN', 'CP_SERVICE_TOKEN', 'SESSION_SECRET']) {
      expect(connectStateKeyProblem(connectStateKeysOf({ ...env, [name]: KEY })), name).toMatch(/a value of its own/);
    }
    const unbound = connectStateKeysOf({ CONNECT_STATE_KEY: KEY });
    expect(connectStateKeyProblem(unbound)).toMatch(/PLATFORM_SECRET is unbound/);
    expect(await verifyConnectState(unbound, await signConnectState(KEYS, claim()), Date.now())).toBeNull();
  });

  it('reads a worker env as its key, with nothing standing in for an unset one', async () => {
    const fromPlatform = await signConnectState({ connectStateKey: PLATFORM_SECRET }, claim());
    for (const env of [{ PLATFORM_SECRET }, { CONNECT_STATE_KEY: PLATFORM_SECRET, PLATFORM_SECRET }]) {
      expect(connectStateKeyProblem(connectStateKeysOf(env))).not.toBeNull();
      expect(await verifyConnectState(connectStateKeysOf(env), fromPlatform, Date.now())).toBeNull();
    }
    const held = connectStateKeysOf({ CONNECT_STATE_KEY: KEY, PLATFORM_SECRET });
    expect(await verifyConnectState(held, await signConnectState(KEYS, claim()), Date.now())).not.toBeNull();
    expect(await verifyConnectState(held, fromPlatform, Date.now())).toBeNull();
  });

  it('rejects a token minted under a different key', async () => {
    const token = await signConnectState({ connectStateKey: 'another-connect-state-key-32-chars' }, claim());
    expect(await verifyConnectState(KEYS, token, Date.now())).toBeNull();
  });

  // The state's key is its own: whatever was derived from the platform secret — the shape
  // every round before this key was minted in, or today's label over that secret — is refused.
  it('rejects state derived from the platform secret, in the earlier derivation or this one', async () => {
    for (const info of ['substrat-platform:connect-state:v1', 'substrat-platform:connect-state:v2']) {
      expect(await verifyConnectState(KEYS, await hkdfToken(PLATFORM_SECRET, info, claim()), Date.now())).toBeNull();
    }
    // …and the earlier label is refused under the key itself too, so the version is what it says.
    expect(await verifyConnectState(KEYS, await hkdfToken(KEY, 'substrat-platform:connect-state:v1', claim()), Date.now())).toBeNull();
    // The control: the same helper under the key and today's label is accepted.
    expect(await verifyConnectState(KEYS, await hkdfToken(KEY, 'substrat-platform:connect-state:v2', claim()), Date.now())).not.toBeNull();
  });

  it('rejects a signature made with the raw key as the HMAC key', async () => {
    const body = b64(JSON.stringify(claim()));
    const key = await crypto.subtle.importKey('raw', enc.encode(KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const forged = `${body}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body))))}`;
    expect(await verifyConnectState(KEYS, forged, Date.now())).toBeNull();
  });

  it('rejects a tampered payload — the claim is what is signed, not just its shape', async () => {
    const token = await signConnectState(KEYS, claim());
    const [, sig] = token.split('.');
    const swapped = b64(JSON.stringify(claim({ scopeId: '01J00000000000000000OTHR' })));
    expect(await verifyConnectState(KEYS, `${swapped}.${sig}`, Date.now())).toBeNull();
  });

  // connections.md §3.5.4: a mailed link's state names its row. Carried through intact —
  // and a malformed reference is refused outright, never read as an in-session round (the
  // one kind the callback spends nothing for).
  it('carries a link round\'s row reference, and refuses a malformed one', async () => {
    const linked = await signConnectState(KEYS, claim({ linkId: '01J0000000000000000000LNK' }));
    expect(await verifyConnectState(KEYS, linked, Date.now())).toMatchObject({ linkId: '01J0000000000000000000LNK' });
    for (const linkId of ['', 42, null] as unknown as string[]) {
      const token = await signConnectState(KEYS, claim({ linkId }));
      expect(await verifyConnectState(KEYS, token, Date.now())).toBeNull();
    }
  });

  it('rejects an expired round', async () => {
    const token = await signConnectState(KEYS, claim({ exp: Date.now() + 1000 }));
    expect(await verifyConnectState(KEYS, token, Date.now() + 2000)).toBeNull();
  });

  it.each(['', 'not-a-token', 'a.b.c', 'onlyonepart', '.', 'x.'])('rejects the malformed token %j', async (token) => {
    expect(await verifyConnectState(KEYS, token, Date.now())).toBeNull();
  });

  // A valid signature proves the platform minted it, not that the shape is whole. A claim
  // missing `scopeId` would reach the connection store as `undefined` — which is how a
  // credential lands under the wrong key rather than failing outright.
  it('rejects a validly-signed claim that is missing a required field', async () => {
    const partial = { tenantId: 't', vertical: 'v', provider: 'fortnox', principal: 'p', exp: Date.now() + 60_000 };
    // Signed the way the module does, so ONLY the missing field can be what refuses it.
    const token = await hkdfToken(KEY, 'substrat-platform:connect-state:v2', partial);
    expect(await verifyConnectState(KEYS, token, Date.now())).toBeNull();
  });
});
