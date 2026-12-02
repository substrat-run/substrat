import { describe, expect, it } from 'vitest';
import { identitySummary, signInSetupFromViews } from '../src/lib/sign-in-setup';

const spec = [
  { key: 'AUTH_PROVIDER', description: 'provider', default: 'oidc', required: false, secret: false },
  { key: 'OIDC_ISSUER', description: 'issuer', required: false, secret: true },
];

describe('signInSetupFromViews (#3462)', () => {
  it('counts a secret issuer that is set, though its value never comes back', () => {
    const set = [{ key: 'OIDC_ISSUER', isSecret: true, hasValue: true, value: null, updatedAt: '' }];
    expect(signInSetupFromViews({ spec, values: set }, null).state).toBe('configured');
    expect(signInSetupFromViews({ spec, values: [] }, null).state).toBe('unconfigured');
  });

  it('reads an issuer the running app refuses as not configured, by its own rule', () => {
    const plain = [{ key: 'OIDC_ISSUER', isSecret: false, hasValue: true, value: 'http://auth.example.com', updatedAt: '' }];
    expect(signInSetupFromViews({ spec, values: plain }, null).state).toBe('unconfigured');
    const auth = { mode: 'oidc' as const, issuer: 'http://auth.example.com', clientId: 'c', audience: null, hasClientSecret: true, updatedAt: '' };
    expect(signInSetupFromViews({ spec, values: [] }, auth)).toMatchObject({ state: 'unconfigured', reason: expect.stringContaining('http://auth.example.com') });
  });
});

describe('identitySummary (#3462)', () => {
  const auth = { mode: 'oidc' as const, issuer: 'https://auth.example.com', clientId: 'c', audience: null, hasClientSecret: true, updatedAt: '' };
  it.each([
    ['settings unread, no issuer wired: not known, never builtin', null, null, 'unknown'],
    ['settings unread, an issuer wired', auth, null, 'issuer'],
    ['an unmet sign-in', null, { state: 'unconfigured', reason: 'r', remedy: 'm' }, 'unconfigured'],
    ['the issuer set under Environment', null, { state: 'configured' }, 'environment'],
    ["a vertical whose sign-in is its own", null, { state: 'not-applicable' }, 'builtin'],
  ] as const)('%s', (_why, a, setup, expected) => {
    expect(identitySummary(a, setup)).toBe(expected);
  });
});
