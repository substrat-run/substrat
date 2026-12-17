/**
 * 25d A (`docs/architecture/scope-facets.md` §9): an unmatched request the dispatcher rebuilds to carry
 * its body back stands for the one the platform entry recorded. The caller its wire gate verified goes
 * with it (vertical-host's suite holds the invocation stamp the same way).
 */
import { describe, expect, it } from 'vitest';
import { dispatchToRoutesFacet, ROUTES_UNMATCHED_HEADER } from '../src/routes-dispatch.js';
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
