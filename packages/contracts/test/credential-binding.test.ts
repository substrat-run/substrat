/**
 * A path is judged in one normal form (D-81): a binding that names paths admits a path only if it stays
 * inside them in every reading, as written and normalised (decoded to the bound, a backslash as a slash,
 * `;` parameters stripped, dot segments resolved). A binding that names no path puts no rule on it.
 */
import { describe, expect, it } from 'vitest';
import { credentialBindingAdmits, type CredentialBinding } from '../src/credential-binding.js';
import { normalPath, PATH_DECODE_BOUND } from '../src/path-normal-form.js';

const binding: CredentialBinding = { hosts: ['api.example.com'], paths: ['/api/v4/projects', '/v1/token/'] };
const admits = (pathname: string, b: CredentialBinding = binding) => credentialBindingAdmits(b, { hostname: 'api.example.com', method: 'GET', pathname });

describe('a path is judged in one normal form', () => {
  it.each([
    ['the bound path', '/api/v4/projects'],
    ['a trailing slash', '/api/v4/projects/'],
    ['a parameter segment', '/api/v4/projects/x;v=0002'],
    ['an encoded slash inside a name', '/api/v4/projects/group%2Fproject'],
    ['a literal percent, escaped', '/api/v4/projects/100%25'],
    ['a bare percent', '/api/v4/projects/50%off'],
    ['unicode', '/api/v4/projects/caf%C3%A9'],
    ['a space', '/api/v4/projects/a%20b'],
    ['a dot segment that stays inside', '/api/v4/projects/a/../b'],
    ['a second bound path', '/v1/token/abc'],
  ])('admits %s: %s', (_why, pathname) => {
    expect(admits(pathname)).toBe(true);
  });

  it.each([
    ['outside as written', '/api/v4/projectsx'],
    ['an encoded slash that leaves', '/api/v4/projects/..%2F..%2Fadmin'],
    ['an encoded backslash that leaves', '/api/v4/projects/x%5C..%5C..%5C..%5Cadmin'],
    ['a parameter on a dot segment', '/api/v4/projects/..;/..;/admin'],
    ['a twice escaped dot segment', '/api/v4/projects/%252e%252e/%252e%252e/admin'],
    ['a merged empty segment', '/v1/token//..'],
    ['an escape that does not decode', '/api/v4/projects/%E0%A4%A'],
    ['an escape that still changes at the bound', `/api/v4/projects/${'%25'.repeat(1)}${'25'.repeat(PATH_DECODE_BOUND)}41`],
  ])('refuses %s: %s', (_why, pathname) => {
    expect(admits(pathname)).toBe(false);
  });

  it('puts no rule on the path of a binding that names none', () => {
    const anyPath: CredentialBinding = { hosts: ['api.example.com'] };
    for (const pathname of ['/x/..%2Fy', '/x/%E0%A4%A', '/x;y/..;/z', '/']) expect(admits(pathname, anyPath)).toBe(true);
  });

  it('cuts a path at the first segment that does not settle, and reads the rest leniently', () => {
    expect(normalPath('/a/%2561/%E0%A4%A/b')).toEqual({ decoded: '/a/a', cut: true, readings: [] });
    expect(normalPath('/a/b;x/..%5Cc')).toEqual({ decoded: '/a/b;x/..\\c', cut: false, readings: ['/a/c'] });
  });
});
