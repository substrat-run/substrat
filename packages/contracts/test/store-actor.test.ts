import { describe, expect, it } from 'vitest';
import {
  StoreActorKeyError,
  storeActorKeyId,
  storePersonActor,
  storeSessionActorVerdict,
} from '../src/store-actor.js';
import { scopeStoreActorAdmits } from '../src/scope-store-envelope.js';

/**
 * K-67's person actor and the session rule. The vector was computed outside this module (Node's
 * `crypto.createHmac` over the bytes the record names), so a change to the encoding is red here.
 */
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'; // bytes 0..31
const ISSUER = 'https://auth.example.test';
const ACTOR = 'person:DEcExVx249o:e7e67da444b278a3ecac3c7b698928683b462b995d279874c5eb67f4fa5ec5b0';
const OTHER = 'person:DEcExVx249o:bfb239e11b8e7054f802ade7e82c994cb86eed7e187d27126125792e755b3042';

describe('storePersonActor (K-67)', () => {
  it('is HMAC-SHA-256 over issuer and sub under the key, named by its key id, in the envelope form', async () => {
    expect(await storeActorKeyId(KEY)).toBe('DEcExVx249o');
    expect(await storePersonActor(KEY, ISSUER, 'user-1')).toBe(ACTOR);
    expect(await storePersonActor(KEY, ISSUER, 'user-2')).toBe(OTHER);
    expect(scopeStoreActorAdmits('caller', ACTOR)).toBe(true);
  });

  it('refuses a key it cannot use, without the key in the message', async () => {
    const short = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh'.slice(0, 20);
    await expect(storePersonActor(short, ISSUER, 'user-1')).rejects.toThrow(StoreActorKeyError);
    await expect(storePersonActor('not base64url!', ISSUER, 'user-1')).rejects.toThrow(/not base64url/);
    await expect(storePersonActor(short, ISSUER, 'user-1')).rejects.not.toThrow(short);
  });

  it('refuses an empty issuer or sub, and an issuer holding the separator', async () => {
    await expect(storePersonActor(KEY, '', 'user-1')).rejects.toThrow(/issuer and a sub/);
    await expect(storePersonActor(KEY, ISSUER, '')).rejects.toThrow(/issuer and a sub/);
    await expect(storePersonActor(KEY, `${ISSUER}\nuser`, '1')).rejects.toThrow(/newline/);
  });
});

describe('storeSessionActorVerdict (K-67)', () => {
  it.each([
    ['an unbound session, a call naming an actor', null, ACTOR, 'bind'],
    ['an unbound session, the app', undefined, 'app', 'bind'],
    ['an unbound session, a version 1 call', null, null, 'admit'],
    ['a bound session, the same actor', ACTOR, ACTOR, 'admit'],
    ['a bound session, another person', ACTOR, OTHER, 'refuse'],
    ['a person\'s session, the app', ACTOR, 'app', 'refuse'],
    ['the app\'s session, a person', 'app', ACTOR, 'refuse'],
    ['a bound session, a version 1 call', ACTOR, null, 'refuse'],
    ['a bound session, an empty header', ACTOR, '', 'refuse'],
    ['an empty stored owner counts as none', '', ACTOR, 'bind'],
  ] as const)('%s', (_name, bound, actor, verdict) => {
    expect(storeSessionActorVerdict(bound, actor)).toBe(verdict);
  });
});
