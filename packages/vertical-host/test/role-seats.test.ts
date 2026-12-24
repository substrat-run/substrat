import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, roleSeatTakeBack, roleSeats } from '@substrat-run/contracts';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

// #3721: staff take back one scope seat a vertical's host principal (or anyone) holds, in the
// deployment that holds the scope, after reading who holds what.

const SECRET = 'sekret';
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';
const OWNER = '01JZ0000000000000000PRN001';
const HOST_PRINCIPAL = '01JZ0000000000000000S00001';

type Env = { PLATFORM_SECRET: string };
const ENV: Env = { PLATFORM_SECRET: SECRET };

/** A scope whose seats are a set of `principal|role` strings, as the host's tuples would hold them. */
function seatedHost(seats: string[]): VerticalScopeHost & { seats: Set<string> } {
  const held = new Set(seats);
  const host = {
    seats: held,
    listScopeRoleHolders: async (_t: unknown, _s: unknown, principal?: unknown) =>
      [...held]
        .map((s) => s.split('|') as [string, string])
        .filter(([p]) => principal === undefined || p === principal)
        .map(([p, roleKey]) => ({ principal: p, roleKey })),
    revokeScopeRole: async (_s: unknown, principal: unknown, roleKey: unknown) => held.delete(`${principal}|${roleKey}`),
    roleStateLocal: async () => ({
      roles: [
        { key: 'admin', permissions: ['app:manage'], holder: 'person' as const },
        { key: 'listener', permissions: ['feed:listen'] },
        { key: 'encoder', permissions: ['job:encode'], holder: 'system' as const },
      ],
      seated: [],
    }),
  };
  return host as unknown as VerticalScopeHost & { seats: Set<string> };
}

function appWith(host: VerticalScopeHost, owner: string | null = OWNER) {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => host,
    roles: [],
    ownerRoleKey: 'admin',
    resolveOwner: async () => owner as never,
  });
  return app;
}

const headers = { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET };
const list = (host: VerticalScopeHost, owner?: string | null) =>
  appWith(host, owner).request(`/internal/role-seats?tenantId=${TENANT}&scopeId=${SCOPE}`, { headers }, ENV);
const takeBack = (host: VerticalScopeHost, principal: string, roleKey: string, extra: Record<string, string> = {}) =>
  appWith(host).request(
    '/internal/role-seats/take-back',
    { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ tenantId: TENANT, scopeId: SCOPE, principal, roleKey }) },
    ENV,
  );

describe('/internal/role-seats — who holds which scope role (#3721)', () => {
  it('lists every seat with what the stored role says of its holder, and marks the owner', async () => {
    const host = seatedHost([`${OWNER}|admin`, `${HOST_PRINCIPAL}|listener`, `${HOST_PRINCIPAL}|encoder`, `${HOST_PRINCIPAL}|gone`]);
    const res = await list(host);
    expect(res.status).toBe(200);
    expect(roleSeats.parse(await res.json()).seats).toEqual([
      { principal: OWNER, roleKey: 'admin', holder: 'person', owner: true },
      { principal: HOST_PRINCIPAL, roleKey: 'listener', holder: 'unrecorded', owner: false },
      { principal: HOST_PRINCIPAL, roleKey: 'encoder', holder: 'system', owner: false },
      { principal: HOST_PRINCIPAL, roleKey: 'gone', holder: 'none', owner: false },
    ]);
  });

  it('answers 501 on a host that cannot read its seats', async () => {
    expect((await list({} as VerticalScopeHost)).status).toBe(501);
  });
});

describe('/internal/role-seats/take-back — one named seat (#3721)', () => {
  it('takes the one seat named and answers what the principal still holds', async () => {
    const host = seatedHost([`${OWNER}|admin`, `${HOST_PRINCIPAL}|listener`, `${HOST_PRINCIPAL}|encoder`]);
    const res = await takeBack(host, HOST_PRINCIPAL, 'listener');
    expect(res.status).toBe(200);
    expect(roleSeatTakeBack.parse(await res.json())).toEqual({ principal: HOST_PRINCIPAL, roleKey: 'listener', remaining: ['encoder'] });
    expect([...host.seats].sort()).toEqual([`${HOST_PRINCIPAL}|encoder`, `${OWNER}|admin`].sort());
  });

  it("refuses the owner's last seat, and takes nothing", async () => {
    const host = seatedHost([`${OWNER}|admin`]);
    const res = await takeBack(host, OWNER, 'admin');
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('owner');
    expect(host.seats.has(`${OWNER}|admin`)).toBe(true);
  });

  it('refuses a seat the principal does not hold with 409, never the 404 an app from before the route answers', async () => {
    const host = seatedHost([`${HOST_PRINCIPAL}|encoder`]);
    expect((await takeBack(host, HOST_PRINCIPAL, 'listener')).status).toBe(409);
    expect(host.seats.size).toBe(1);
  });

  it('takes nothing without the platform secret', async () => {
    const host = seatedHost([`${HOST_PRINCIPAL}|listener`]);
    expect((await takeBack(host, HOST_PRINCIPAL, 'listener', { [PLATFORM_SECRET_HEADER]: 'nope' })).status).toBe(403);
    expect(host.seats.size).toBe(1);
  });
});
