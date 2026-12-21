import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PARTITIONS,
  carriedBucket,
  carryingBucket,
  hashedBucket,
  partitionOf,
  routeQuery,
  type Query,
  type Route,
} from '../src/partition-route.js';

/** K-71: where each of Better Auth's queries goes on a partitioned shared issuer. */

const eq = (field: string, value: unknown = 'v') => ({ field, value });

describe('routeQuery', () => {
  const cases: [string, Query, Route['to'], Partial<Route>?][] = [
    ['a client is configuration', { method: 'findOne', model: 'oauthClient', where: [eq('clientId')] }, 'config'],
    ['a new user is placed by their email', { method: 'create', model: 'user', data: { email: 'a@b.c' } }, 'partition', { from: 'hashed', field: 'email' }],
    ['a new session goes with its user', { method: 'create', model: 'session', data: { userId: 'u' } }, 'partition', { from: 'carried', field: 'userId' }],
    ['a machine token belongs to nobody', { method: 'create', model: 'oauthAccessToken', data: { clientId: 'c', userId: null } }, 'config'],
    [
      "Better Auth's reservation keeps the id it chose, and is placed by its identifier",
      { method: 'create', model: 'verification', data: { id: 'xZ3-reservation_id', identifier: 'cooldown:a@b.c' } },
      'partition',
      { from: 'hashed', field: 'identifier' },
    ],
    ['a session by its token', { method: 'findOne', model: 'session', where: [eq('token')], join: ['user'] }, 'partition', { from: 'carried', field: 'token' }],
    ['a user by email, through the claim', { method: 'findOne', model: 'user', where: [eq('email')], join: ['account'] }, 'claim', { claim: 'email' }],
    [
      'an account by provider, through the claim',
      { method: 'findMany', model: 'account', where: [eq('accountId', '42'), eq('providerId', 'github')], join: ['user'] },
      'claim',
      { claim: 'provider-account', value: 'github:42' },
    ],
    ['a refresh token by its stored value, through the claim', { method: 'findOne', model: 'oauthRefreshToken', where: [eq('token')] }, 'claim', { claim: 'oauth-token' }],
    ['a consent by its user', { method: 'findOne', model: 'oauthConsent', where: [eq('clientId'), eq('referenceId'), eq('userId')] }, 'partition', { field: 'userId' }],
    [
      'a verification by identifier, past a non-equality on id',
      { method: 'deleteMany', model: 'verification', where: [{ field: 'id', value: 'x', operator: 'ne' }, eq('identifier')] },
      'partition',
      { from: 'hashed', field: 'identifier' },
    ],
    ["Better Auth's expired-verification sweep is each partition's own", { method: 'deleteMany', model: 'verification', where: [{ field: 'expiresAt', value: new Date(), operator: 'lt' }] }, 'own-sweep'],
    ['the admin user list asks every partition', { method: 'findMany', model: 'user' }, 'fan-out'],
    ['the admin user count asks every partition', { method: 'count', model: 'user' }, 'fan-out'],
    ['the admin user search asks every partition', { method: 'findMany', model: 'user', where: [{ field: 'name', value: 'ad', operator: 'contains' }] }, 'fan-out'],
    ['sessions by an address nobody places', { method: 'findMany', model: 'session', where: [eq('ipAddress')] }, 'unroutable'],
    ["a client's access tokens, read", { method: 'findMany', model: 'oauthAccessToken', where: [eq('clientId')] }, 'unroutable'],
    ["a deleted client's consents, in every partition", { method: 'deleteMany', model: 'oauthConsent', where: [eq('clientId')] }, 'fan-out'],
    ["a client's consents narrowed past the client, which nothing routes", { method: 'deleteMany', model: 'oauthConsent', where: [eq('clientId'), eq('scopes')] }, 'unroutable'],
    ['a model nobody placed', { method: 'findOne', model: 'organization', where: [eq('id')] }, 'unroutable'],
    ['a user by name', { method: 'findOne', model: 'user', where: [eq('name')] }, 'unroutable'],
    ['a write keyed by an OR', { method: 'update', model: 'user', where: [eq('id'), { ...eq('email'), connector: 'OR' }] }, 'unroutable'],
    ['a guarded counter on a verification, by its id', { method: 'incrementOne', model: 'verification', where: [eq('id', `00ab_${'Verification0'.padEnd(32, '0')}`)] }, 'partition', { from: 'carried', field: 'id' }],
    [
      "a verification by Better Auth's reservation id, which carries no partition",
      { method: 'findOne', model: 'verification', where: [eq('id', 'xZ3-reservation_id')] },
      'claim',
      { claim: 'reservation', value: 'xZ3-reservation_id' },
    ],
    [
      "a session's tokens revoked at sign-out, by ids carrying one partition",
      { method: 'updateMany', model: 'oauthAccessToken', where: [{ field: 'id', operator: 'in', value: [`00ab_${'a'.repeat(32)}`, `00ab_${'b'.repeat(32)}`] }] },
      'partition',
      { from: 'carried', field: 'id', value: `00ab_${'a'.repeat(32)}` },
    ],
    [
      'tokens by ids in two partitions',
      { method: 'updateMany', model: 'oauthRefreshToken', where: [{ field: 'id', operator: 'in', value: [`00ab_${'a'.repeat(32)}`, `00ac_${'b'.repeat(32)}`] }] },
      'unroutable',
    ],
    ['a session joined to a client', { method: 'findOne', model: 'session', where: [eq('token')], join: ['oauthClient'] }, 'unroutable'],
    ['a new session with no user', { method: 'create', model: 'session', data: { token: 't' } }, 'unroutable'],
    ['a new user under an id its caller chose, which carries no partition', { method: 'create', model: 'user', data: { id: 'chosen', email: 'a@b.c' } }, 'unroutable'],
  ];
  it.each(cases)('%s', (_, query, to, rest) => {
    const route = routeQuery(query);
    expect(route.to).toBe(to);
    if (rest) expect(route).toMatchObject(rest);
  });
});

describe('ids and tokens carrying a bucket', () => {
  it('round-trips a bucket, and reads none off an id Better Auth minted itself', () => {
    const random = 'Abc123'.padEnd(32, '0');
    const id = carryingBucket(0xbeef, random);
    expect(id).toBe(`beef_${random}`);
    expect(carriedBucket(id)).toBe(0xbeef);
    expect(carriedBucket('k3JQ9mZpX2vT7wLr4nB8cY1dF6gH0sAe')).toBeUndefined();
    expect(() => carryingBucket(1 << 16, random)).toThrow(RangeError);
    expect(() => carryingBucket(0xbeef, 'Abc123')).toThrow(RangeError);
  });

  it("reads no bucket off Better Auth's reservation id, even one that starts like a carried id", () => {
    // 43 characters of base64url: four lowercase hex digits and `_`, then alphanumerics only.
    const reservation = 'beef_' + 'Q7mZpX2vT7wLr4nB8cY1dF6gH0sAek3JQ9mZpX'.slice(0, 38);
    expect(reservation).toHaveLength(43);
    expect(carriedBucket(reservation)).toBeUndefined();
    expect(routeQuery({ method: 'findOne', model: 'verification', where: [{ field: 'id', value: reservation }] })).toMatchObject({
      to: 'claim',
      claim: 'reservation',
    });
  });
});

describe('placement', () => {
  it('hashes an email in its normal form, into 16 bits', async () => {
    const bucket = await hashedBucket('a@example.test');
    expect(await hashedBucket('  A@Example.TEST ')).toBe(bucket);
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(1 << 16);
  });

  it('splits a partition by doubling, moving its rows to its own two children only', () => {
    for (const bucket of [0, 1, 0x7fff, 0x8000, 0xbeef, 0xffff]) {
      for (let count = 1; count < 1 << 16; count *= 2) {
        expect(partitionOf(bucket, count * 2) >>> 1).toBe(partitionOf(bucket, count));
      }
    }
    expect(partitionOf(0xffff)).toBe(DEFAULT_PARTITIONS - 1);
    expect(() => partitionOf(0, 3)).toThrow(RangeError);
  });
});
