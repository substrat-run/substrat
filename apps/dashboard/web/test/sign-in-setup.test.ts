import { describe, expect, it } from 'vitest';
import { signInSetupFromViews } from '../src/lib/sign-in-setup';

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
});
