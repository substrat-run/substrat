import { describe, expect, it } from 'vitest';
import {
  credentialInjectionScheme,
  credentialRefHeader,
  credentialResolution,
  injectedHeader,
  parseCredentialRef,
} from '../src/credential-injection.js';

/**
 * The injection contract (#3476): what app code may name, and what a resolver may answer. The
 * refusals are the point — a reference that names a tenant, a scheme that writes `Host` or a
 * platform header, a value that would end a header line.
 */
describe('credential references', () => {
  it('round-trips a reference through its header', () => {
    const ref = { provider: 'acme.crm', field: 'apiKey', account: 'company-1' };
    expect(parseCredentialRef(credentialRefHeader(ref))).toEqual(ref);
  });

  it.each([
    ['not JSON', 'acme.crm/apiKey'],
    ['a tenant in the reference', JSON.stringify({ provider: 'acme.crm', field: 'apiKey', tenantId: 't2' })],
    ['a field that is not an identifier', JSON.stringify({ provider: 'acme.crm', field: 'api key' })],
    ['an uppercase provider', JSON.stringify({ provider: 'Acme.crm', field: 'apiKey' })],
    ['an empty header', ''],
    ['an oversized header', JSON.stringify({ provider: 'acme.crm', field: 'apiKey', account: 'a'.repeat(600) })],
  ])('refuses %s', (_name, value) => {
    expect(parseCredentialRef(value)).toBeNull();
  });
});

describe('injection schemes', () => {
  it('writes a bearer token into authorization, and a named header verbatim', () => {
    expect(injectedHeader({ as: 'bearer' }, 'tok')).toEqual({ name: 'authorization', value: 'Bearer tok' });
    expect(injectedHeader({ as: 'header', name: 'x-api-key' }, 'tok')).toEqual({ name: 'x-api-key', value: 'tok' });
  });

  it.each(['host', 'cookie', 'content-length', 'x-substrat-credential', 'x-substrat-egress', 'cf-connecting-ip', 'X-Api-Key'])(
    'never injects into %s',
    (name) => {
      expect(credentialInjectionScheme.safeParse({ as: 'header', name }).success).toBe(false);
    },
  );
});

describe('resolutions', () => {
  const ok = { ok: true, value: 'secret-value', binding: { hosts: ['api.example.com'] }, scheme: { as: 'bearer' } };

  it('admits a value, its binding and its scheme', () => {
    expect(credentialResolution.parse(ok)).toEqual(ok);
  });

  it.each([
    ['a value that ends a header line', { ...ok, value: 'tok\r\nx-evil: 1' }],
    ['an empty value', { ...ok, value: '' }],
    ['a binding with an unknown member', { ...ok, binding: { hosts: ['api.example.com'], anywhere: true } }],
    ['a refusal at a non-error status', { ok: false, status: 200, reason: 'no' }],
  ])('refuses %s', (_name, value) => {
    expect(credentialResolution.safeParse(value).success).toBe(false);
  });
});
