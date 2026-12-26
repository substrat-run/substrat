/**
 * A path a credential is sent to is judged in one normal form (D-81): each segment decoded, an escaped
 * escape included, and a slash or backslash inside a segment, a dot segment or a ';' refused before any
 * binding is asked.
 */
import { describe, expect, it } from 'vitest';
import { credentialBindingAdmits, credentialPathRefusal, type CredentialBinding } from '../src/credential-binding.js';

const binding: CredentialBinding = { hosts: ['api.example.com'], methods: ['POST'], paths: ['/v1/token'] };
const admits = (pathname: string) => credentialBindingAdmits(binding, { hostname: 'api.example.com', method: 'POST', pathname });

describe('a credential path is judged in one normal form', () => {
  it.each([
    ['/v1/token/..%2fadmin', 'an encoded slash or a backslash in a segment'],
    ['/v1/token/..%2Fadmin', 'an encoded slash or a backslash in a segment'],
    ['/v1/token/%252f', 'an encoded slash or a backslash in a segment'],
    ['/v1/token/a%5cb', 'an encoded slash or a backslash in a segment'],
    ['/v1/token/a\\b', 'an encoded slash or a backslash in a segment'],
    ['/v1/token/..', 'a dot segment'],
    ['/v1/token/%2e', 'a dot segment'],
    ['/v1/token/.%2E', 'a dot segment'],
    ['/v1/token/%252e%252e', 'a dot segment'],
    ['/v1/token/..;', "a ';' in a segment"],
    ['/v1/token;x', "a ';' in a segment"],
    ['/v1/token/%3b', "a ';' in a segment"],
  ])('refuses %s under a bound path: %s', (pathname, why) => {
    expect(credentialPathRefusal(pathname)).toBe(why);
    expect(admits(pathname)).toBe(false);
  });

  it.each(['/v1/token', '/v1/token/', '/v1/token/a-b_c.json', '/v1/token/%7Euser', '/v1/token/a%20b', '/v1/token/100%'])('admits %s', (pathname) => {
    expect(credentialPathRefusal(pathname)).toBeNull();
    expect(admits(pathname)).toBe(true);
  });

  it('refuses the shape whatever the binding allows, a binding naming no path included', () => {
    const anyPath: CredentialBinding = { hosts: ['api.example.com'] };
    expect(credentialBindingAdmits(anyPath, { hostname: 'api.example.com', method: 'GET', pathname: '/x/..%2fy' })).toBe(false);
    expect(credentialBindingAdmits(anyPath, { hostname: 'api.example.com', method: 'GET', pathname: '/x/y' })).toBe(true);
  });
});
