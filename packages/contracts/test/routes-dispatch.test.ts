/**
 * 25d A (`docs/architecture/scope-facets.md` §9): an unmatched request the dispatcher rebuilds to carry
 * its body back stands for the one the platform entry recorded. The caller its wire gate verified goes
 * with it (vertical-host's suite holds the invocation stamp the same way).
 */
import { describe, expect, it } from 'vitest';
import { dispatchToRoutesFacet, isDoorPath, isPlatformPath, ROUTES_UNMATCHED_HEADER } from '../src/routes-dispatch.js';
import { recordWireVerifiedCaller, wireVerifiedCallerOf, type WireClaims } from '../src/wire-signing.js';

const node = { tenantId: '01JZ0000000000000000TEN001', scopeId: '01JZ0000000000000000SCP001' };
const unmatched = async (forwarded: Request) => new Response(forwarded.body, { headers: { [ROUTES_UNMATCHED_HEADER]: '1' } });

describe('the request handed on after an unmatched answer (25d A)', () => {
  it('carries the caller the wire gate verified on a request with a body, as on one without', async () => {
    const claims = { v: 2, iss: 'platform', callerApp: 'todo', callerScope: node.scopeId, actor: 'app' } as unknown as WireClaims;
    for (const init of [{ method: 'POST', body: 'hello' }, { method: 'GET' }]) {
      const request = new Request('https://acme.example/api/ops', init);
      recordWireVerifiedCaller(request, claims);
      const outcome = await dispatchToRoutesFacet(request, node, unmatched);
      if (!('onward' in outcome)) throw new Error('expected the request back');
      expect(wireVerifiedCallerOf(outcome.onward), init.method).toEqual(wireVerifiedCallerOf(request));
      expect(wireVerifiedCallerOf(outcome.onward)).toMatchObject({ callerApp: 'todo' });
    }
  });

  it('keeps the live-read mode a refused live read names, and drops the platform\'s other headers a route sets', async () => {
    const outcome = await dispatchToRoutesFacet(new Request('https://acme.example/api/live'), node, async () =>
      new Response('{}', { status: 501, headers: { 'x-substrat-live': 'poll', 'x-substrat-invocation-record': 'forged' } }),
    );
    if (!('answered' in outcome)) throw new Error('expected an answer');
    expect(outcome.answered.status).toBe(501);
    expect(outcome.answered.headers.get('x-substrat-live')).toBe('poll');
    expect(outcome.answered.headers.has('x-substrat-invocation-record')).toBe(false);
  });
});

describe('a path is judged in one normal form: the one the router matches, decoded and collapsed, in any letter case', () => {
  const at = (path: string) => `https://acme.example${path}`;

  it.each([
    '/internal/x',
    '/%69nternal/x',
    '/inter%6Eal/x',
    '/inter%6eal/x',
    '/INTERNAL/x',
    '/Internal/x',
    '//internal/x',
    '/internal%2Fx',
    '/internal',
  ])('%s is the platform\'s', (path) => {
    expect(isPlatformPath(at(path))).toBe(true);
  });

  it.each(['/%E0%A4%A/x', '/api/%ZZ/me', '/api/me%'])('%s, whose escapes do not decode, is the platform\'s', (path) => {
    expect(isPlatformPath(at(path))).toBe(true);
  });

  it.each([
    '/api/me',
    '/api/m%65',
    '/api/M%45',
    '/API/me',
    '//api//me',
    '/api/me/',
    '/api/auth/callback',
    '/api/%61uth/callback',
    '/api/%41UTH/callback',
    '/Api/Auth/callback',
    '/api//auth/callback',
  ])('%s is the door\'s', (path) => {
    expect(isDoorPath(at(path))).toBe(true);
  });

  it.each(['/api/things', '/api/authors', '/internals', '/api/me/settings', '/api/m%65/settings', '/api/internal/x'])('%s is the app\'s', (path) => {
    expect(isPlatformPath(at(path)) || isDoorPath(at(path))).toBe(false);
  });
});
