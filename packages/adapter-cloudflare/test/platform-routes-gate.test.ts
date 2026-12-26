/**
 * The control plane's routes into a vertical (`/internal/*`) and which of them the supervisor holds to
 * the control plane's signed call (`PLATFORM_SIGNED_SCOPE_CALLS`). Every registered route is held, is
 * named below with the reason no hold can stand for it, or is counted in `UNHELD`: a number that only
 * goes down. A new route that is none of these raises the count and fails; a route that gets held
 * lowers it, and the test says to lower the number. The table applies to supervised scopes. Set `SHOW_UNHELD_ROUTES=1` to print the names.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
// The route table's source, as text: which host a route serves with is not visible from outside it.
import source from '../../vertical-host/src/index.ts?raw';
import { PLATFORM_SIGNED_SCOPE_CALLS } from '../src/supervisor-identity.js';

/** The routes whose callee is the app's own code and which reach no scope method, with their caller. */
const ANSWERED_BY_THE_APP: Readonly<Record<string, string>> = {
  '/internal/configure': "the control plane's instance configuration; the app's own hook answers it",
  '/internal/preview-config': "the control plane's read of a preview's configuration; the app's own hook answers it",
  '/internal/owner-seat': "the control plane's read of an owner's seat; the app's own hook answers it",
};

/** How many registered routes are neither held nor named above. Lower it when a route is held. */
const UNHELD = 94;

function internalRoutes(): string[] {
  const app = new Hono<{ Bindings: { PLATFORM_SECRET: string } }>();
  mountPlatformSurface(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
  });
  return [...new Set(app.routes.map((r) => r.path).filter((p) => p.startsWith('/internal/') && !p.endsWith('*')))].sort();
}

describe('the control plane routes the supervisor holds', () => {
  const routes = internalRoutes();
  const held = new Set(Object.keys(PLATFORM_SIGNED_SCOPE_CALLS));
  const named = new Set(Object.keys(ANSWERED_BY_THE_APP));

  it('holds or names every route, and counts the rest', () => {
    const rest = routes.filter((r) => !held.has(r) && !named.has(r));
    if (process.env.SHOW_UNHELD_ROUTES === '1') console.log(rest.join('\n'));
    const how = rest.length > UNHELD ? 'a route is new: hold it, or name it above with its caller' : `lower UNHELD to ${rest.length}`;
    expect(rest.length, `${rest.length} routes are neither held nor named, the count says ${UNHELD}: ${how} (SHOW_UNHELD_ROUTES=1 lists them)`).toBe(UNHELD);
  });

  it('names only routes that are registered, and holds none of those it names', () => {
    for (const r of [...held, ...named]) expect(routes, r).toContain(r);
    for (const r of named) expect(held.has(r), r).toBe(false);
  });

  it('serves every held route with the proof of the call, or the supervisor refuses all of it', () => {
    for (const r of held) {
      // From the route's registration to the next one: the route's own block.
      const at = [...(source as string).matchAll(new RegExp(`app\\.(?:get|post)\\('${r.replace(/[/-]/g, '\\$&')}', async \\(c\\) => \\{\\n([\\s\\S]*?)(?=\\n  app\\.|\\n  //)`, 'g'))];
      expect(at.length, r).toBeGreaterThan(0);
      for (const m of at) expect(m[0], r).toContain('signedHostFor(c)');
    }
  });
});
