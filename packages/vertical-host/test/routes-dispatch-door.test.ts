/**
 * 25d A (`docs/architecture/scope-facets.md` §9): what the dispatcher in front of an app's routes facet
 * owes the rest of the script. The generated entry mounts the door ahead of the app's routes, so the
 * paths the door answers are never handed to the routes (contracts' `ROUTES_DOOR_PATHS`, held here to
 * what a door with every option mounts); and an unmatched request rebuilt to carry its body back is still
 * the request the platform stamped.
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { dispatchToRoutesFacet, isDoorPath, ROUTES_DOOR_PATHS, ROUTES_UNMATCHED_HEADER } from '@substrat-run/contracts/routes-dispatch';
import { invocationStampOf, withInvocationLog } from '../src/invocation-log.js';

// The door's sign-in reaches the identity object, which imports `cloudflare:workers`: none of it runs here.
vi.mock('@substrat-run/vertical-auth', () => ({
  AuthConfigError: class extends Error {},
  IdentityDO: class {},
  instanceAuthFor: vi.fn(),
  mintOwnerClaimLink: vi.fn(),
  placesReporter: () => ({}),
  reportScopeMembers: vi.fn(),
  verifiedEmailOf: vi.fn(),
}));

const { workerDoor } = await import('../src/worker-door.js');

const node = { tenantId: '01JZ0000000000000000TEN001', scopeId: '01JZ0000000000000000SCP001' };

describe('the dispatcher hands the door its own paths (25d A)', () => {
  it('names exactly the paths a door with every option mounts', () => {
    const door = workerDoor<object>({
      directory: () => ({}) as never,
      nodeFor: () => node as never,
      hostFor: () => ({}) as never,
      envSpec: [],
      ownerClaim: {},
      unbind: true,
      invites: {} as never,
      inviteLinks: {} as never,
      attachments: true,
    });
    const app = new Hono<{ Bindings: object }>();
    door.mount(app);
    const mounted = new Set(app.routes.filter((r) => r.method !== 'ALL').map((r) => r.path));
    expect([...mounted].sort()).toEqual([...ROUTES_DOOR_PATHS].sort());
  });

  it.each([
    ['/api/auth/callback', true],
    ['/api/auth', true],
    ['/api/me', true],
    ['/api/invites/01P/revoke', true],
    ['/api/attachment-downloads/a1/sbdl_x', true],
    ['/api/me/settings', false],
    ['/api/invites/01P', false],
    ['/api/things', false],
    ['/api/authors', false],
  ])('%s is the door\'s: %s', (path, door) => {
    expect(isDoorPath(`https://acme.example${path}`)).toBe(door);
  });
});

describe('an unmatched request rebuilt with its body is the request the platform stamped (25d A)', () => {
  it('carries the invocation stamp, so the app\'s own log finds it and writes no second line', async () => {
    const seen: { before?: string; after?: string } = {};
    const handler = withInvocationLog({
      async fetch(incoming) {
        const request = incoming as unknown as Request;
        seen.before = invocationStampOf(request)?.invocationId;
        const outcome = await dispatchToRoutesFacet(request, node, async (forwarded) =>
          new Response(forwarded.body, { headers: { [ROUTES_UNMATCHED_HEADER]: '1' } }),
        );
        if (!('onward' in outcome)) throw new Error('expected the request back');
        seen.after = invocationStampOf(outcome.onward)?.invocationId;
        expect(outcome.onward).not.toBe(request);
        return new Response(await outcome.onward.text());
      },
    }) as unknown as { fetch(request: Request, env: object, ctx: unknown): Promise<Response> };
    const res = await handler.fetch(new Request('https://acme.example/api/ops', { method: 'POST', body: 'hello' }), {}, {
      waitUntil: () => undefined,
      passThroughOnException: () => undefined,
    } as never);
    expect(await res.text()).toBe('hello');
    expect(seen.before).toEqual(expect.any(String));
    expect(seen.after).toBe(seen.before);
  });
});
