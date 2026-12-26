/**
 * A path is judged in one normal form (D-81): a binding that names paths admits a path only if it stays
 * inside them in every reading, as written and normalised (decoded to the bound, a backslash as a slash,
 * `;` parameters stripped, dot segments resolved). A binding that names no path puts no rule on it.
 */
import { describe, expect, it } from 'vitest';
import { credentialBindingAdmits, type CredentialBinding } from '../src/credential-binding.js';
import { decodedPath, normalPath, PATH_DECODE_BOUND } from '../src/path-normal-form.js';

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
    expect(normalPath('/a/%2561/%E0%A4%A/b')).toEqual({ decoded: '/a/a', cut: true, readings: null });
    expect(normalPath('/a/b;x/..%5Cc')).toEqual({ decoded: '/a/b;x/..\\c', cut: false, readings: ['/a/c', '/a/c'] });
    expect(decodedPath('/a/%2561/%E0%A4%A/b')).toEqual({ decoded: '/a/a', cut: true });
  });

  describe.each([
    ['a parameter', '/v2/api;v=0002', '/v2/api;v=0002/items', '/v2/api;v=0002/..%2F..%2Fadmin', '/v2/api;v=0003/items'],
    ['an encoded slash', '/api/v4/projects/group%2Fproject', '/api/v4/projects/group%2Fproject/issues', '/api/v4/projects/group%2Fproject/..%2F..%2Fother', '/api/v4/projects/group%2Fproject2/issues'],
    ['an escaped letter', '/files/caf%C3%A9', '/files/caf%C3%A9/menu.pdf', '/files/caf%C3%A9/..%2Fsecret', '/files/caf%C3%A9s/menu.pdf'],
    ['an escape that does not decode', '/raw/%E0%A4%A', '/raw/%E0%A4%A/x', '/raw/%E0%A4%A/..%2Fx', '/raw/%E0%A4%Ax/x'],
  ])('a bound path holding %s (%s)', (_what, prefix, inside, leaving, sibling) => {
    const bound: CredentialBinding = { hosts: ['api.example.com'], paths: [prefix] };

    it('admits itself and a path inside it, written the same way', () => {
      expect(admits(prefix, bound)).toBe(true);
      expect(admits(inside, bound)).toBe(true);
    });

    it('refuses a path that leaves it once normalised, and a sibling with a similar name', () => {
      expect(admits(leaving, bound)).toBe(false);
      expect(admits(sibling, bound)).toBe(false);
    });
  });

  it('under a bound path that does not settle, admits only a rest already in normal form', () => {
    const bound: CredentialBinding = { hosts: ['api.example.com'], paths: ['/raw/%E0%A4%A'] };
    expect(admits('/raw/%E0%A4%A/', bound)).toBe(true);
    for (const pathname of ['/raw/%E0%A4%A/a%2Fb', '/raw/%E0%A4%A/x;y', '/raw/%E0%A4%A/a/../b']) expect(admits(pathname, bound)).toBe(false);
  });
});
