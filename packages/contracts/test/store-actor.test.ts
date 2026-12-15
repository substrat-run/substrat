import { describe, expect, it } from 'vitest';
import {
  STORE_ACTOR_KEYS_MAX,
  StoreActorKeyError,
  storeActorKeyId,
  storeActorKeysFrom,
  storePersonActor,
  storePersonActors,
  storeSessionActorVerdict,
} from '../src/store-actor.js';
import { storeEraseInput } from '../src/deploy.js';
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

describe("the control plane's actor keys, and a person's actors under each (K-67)", () => {
  /** A second key: bytes 32..63. */
  const NEXT = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8';

  it('reads a newest-first list, and finds the person under every key, in key order', async () => {
    const keys = await storeActorKeysFrom(` ${NEXT}, ${KEY} ,`);
    expect(keys).toEqual([NEXT, KEY]);
    const actors = await storePersonActors(keys, ISSUER, 'user-1');
    expect(actors).toEqual([await storePersonActor(NEXT, ISSUER, 'user-1'), ACTOR]);
    expect(actors[0]).not.toBe(ACTOR);
    // What an erasure hands a store parses as `substrat.erase`'s input.
    expect(storeEraseInput.parse({ subjectId: 's1', actors })).toEqual({ subjectId: 's1', actors });
    expect(storeEraseInput.safeParse({ subjectId: 's1', actors: ['app'] }).success).toBe(false);
  });

  it('refuses an empty list, a key twice, a key it cannot use and a list too long, without a key in the message', async () => {
    const short = KEY.slice(0, 20);
    const lists = ['', ' , ', `${KEY},${KEY}`, `${NEXT},${short}`, Array.from({ length: STORE_ACTOR_KEYS_MAX + 1 }, () => KEY).join(',')];
    for (const list of lists) {
      const refused = await storeActorKeysFrom(list).then(() => null, (e: unknown) => e);
      expect(refused, list).toBeInstanceOf(StoreActorKeyError);
      expect(String((refused as Error).message)).not.toContain(KEY.slice(0, 12));
    }
  });
});

describe('storeSessionActorVerdict (K-67)', () => {
  it.each([
    ['an unbound session, a call naming an actor', null, ACTOR, 'bind'],
    ['an unbound session, the app', undefined, 'app', 'bind'],
    ['an unbound session, a call naming no actor', null, null, 'admit'],
    ['a bound session, the same actor', ACTOR, ACTOR, 'admit'],
    ['a bound session, another person', ACTOR, OTHER, 'refuse'],
    ['a person\'s session, the app', ACTOR, 'app', 'refuse'],
    ['the app\'s session, a person', 'app', ACTOR, 'refuse'],
    ['a bound session, a call naming no actor', ACTOR, null, 'refuse'],
    ['a bound session, an empty header', ACTOR, '', 'refuse'],
    ['an empty stored owner counts as none', '', ACTOR, 'bind'],
  ] as const)('%s', (_name, bound, actor, verdict) => {
    expect(storeSessionActorVerdict(bound, actor)).toBe(verdict);
  });
});
