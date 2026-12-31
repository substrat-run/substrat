import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { PROBLEM_CONTENT_TYPE, REQUEST_ID_HEADER } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

/**
 * A method and path under `/api` that no route owns is a 404 problem document, never the
 * console's page: the assets binding's single-page fallback is for the console's own links.
 */
const signedIn = { [DEV_ACTOR_HEADER]: ulid(), 'content-type': 'application/json' };

describe('the control plane worker, off its routes', () => {
  it.each([
    ['GET', '/api/no-such-route'],
    ['POST', '/api/no-such-route'],
    // A path a route owns, under a method none does.
    ['DELETE', '/api/tenants'],
    ['GET', '/api/auth/no-such-route'],
    ['GET', '/api'],
  ])('answers %s %s with a 404 problem document', async (method, path) => {
    const res = await SELF.fetch(`https://cp.test${path}`, { method, headers: signedIn });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await res.json()).toMatchObject({
      status: 404,
      code: 'not_found',
      detail: `no such route: ${method} ${path}`,
      requestId: res.headers.get(REQUEST_ID_HEADER),
    });
  });

  // `/api-tokens` shares the prefix's letters and is not under it.
  it.each(['/', '/tenants', `/tenants/${ulid()}/scopes`, '/api-tokens'])('still serves the console page at %s', async (path) => {
    const res = await SELF.fetch(`https://cp.test${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toEqual(expect.stringMatching(/^text\/html/));
  });
});
