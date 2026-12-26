/**
 * The platform's routes module (`src/supplied-routes.ts`) judges a path in one normal form: the one the
 * router matches, decoded and collapsed, in any letter case. A path the platform owns (`/internal/*`,
 * the door's) goes to the app's entry and never loads the app's routes; a path whose escapes do not
 * decode goes there too. Every other path is the routes facet's.
 */
import { describe, expect, it } from 'vitest';
import { suppliedRoutes } from '../src/supplied-routes.js';

const node = { tenantId: '01JZ0000000000000000TEN001', scopeId: '01JZ0000000000000000SCP001' };
const loaded: string[] = [];
const worker = suppliedRoutes({
  app: { fetch: async () => new Response('entry') },
  code: '',
  compatibility: { date: '2025-01-01', flags: [] },
  routedNode: () => node,
});
const env = {
  SCOPE_LOADER: {
    get: (id: string) => {
      loaded.push(id);
      return { getEntrypoint: () => ({ fetch: async () => new Response('routes') }) };
    },
  },
};
const ctx = { exports: {}, waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };

async function answerFor(path: string): Promise<{ body: string; loaded: number }> {
  loaded.length = 0;
  const fetch = worker.fetch as (request: Request, env: unknown, ctx: unknown) => Promise<Response>;
  const response = await fetch(new Request(`https://app.test${path}`), env, ctx);
  return { body: await response.text(), loaded: loaded.length };
}

describe('the platform\'s routes module judges a path in one normal form', () => {
  it.each([
    '/internal/x',
    '/%69nternal/x',
    '/inter%6Eal/x',
    '/inter%6eal/x',
    '/INTERNAL/x',
    '//internal/x',
    '/api/me',
    '/api/m%65',
    '/API/me',
    '//api/me',
    '/api/auth/callback',
    '/api/%61uth/callback',
    '/api/%41uth/callback',
    '/api//auth/callback',
    '/api/m%E0%A4%A',
  ])('sends %s to the entry, and never loads the app\'s routes for it', async (path) => {
    expect(await answerFor(path)).toEqual({ body: 'entry', loaded: 0 });
  });

  it.each(['/api/things', '/api/me/settings', '/internals'])('hands %s to the app\'s routes', async (path) => {
    expect(await answerFor(path)).toEqual({ body: 'routes', loaded: 1 });
  });
});
