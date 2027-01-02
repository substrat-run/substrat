import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid } from '@substrat-run/kernel';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  mintTenantToken,
  SERVICE_TOKEN_HEADER,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { studioOwnerOf } from '../src/studio-install.js';

/**
 * Who may be named as an install's owner, on the two routes that take one, and who may run an issuer's
 * install again once it is in use.
 */
describe('naming an install’s owner', () => {
  const secret = 'owner-naming-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const ME = principalId.parse(ulid());
  const TEAMMATE = principalId.parse(ulid());
  const scope = scopeId.parse(ulid());
  let DERIVED: string;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const provisioned: string[] = [];

  /** A CLI session: `x-test-person` names who is signed in; without it, a push token. */
  const authenticateBuilder = (req: Request) => {
    if (!req.headers.has('x-test-builder')) return null;
    const person = req.headers.get('x-test-person');
    return { actor: service, tenantId: t, tenantSlug: 'acme', ...(person ? { person: { id: person } } : {}) };
  };
  const json = { 'content-type': 'application/json' };
  const teamFor = async (principal?: typeof ME) => ({
    ...json,
    [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: t, ...(principal ? { principal } : {}) }),
  });
  const credentials = {
    staff: async () => ({ ...json, [DEV_ACTOR_HEADER]: staff }),
    team: () => teamFor(ME),
    nobody: () => teamFor(),
    signedIn: async () => ({ ...json, 'x-test-builder': '1', 'x-test-person': 'me' }),
    stranger: async () => ({ ...json, 'x-test-builder': '1', 'x-test-person': 'stranger' }),
    push: async () => ({ ...json, 'x-test-builder': '1' }),
  };
  const post = async (path: string, who: keyof typeof credentials, body: unknown) =>
    app.request(path, { method: 'POST', headers: await credentials[who](), body: JSON.stringify(body) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-owner-naming-'));
    host = new SqliteScopeHost({ dir });
    DERIVED = await studioOwnerOf(scope);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(secret, service),
      authenticateBuilder,
      verticals: {
        'auth-server': {
          ownerSeat: async () => {
            throw new ControlPlaneError(501, 'this app keeps no owner seat');
          },
          provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string }) => {
            provisioned.push(input.owner);
            return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner };
          },
        } as unknown as VerticalClient,
      },
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { tenantId: t, provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'me', principal: ME });
    await host.admin.registerVertical(staff, { slug: 'auth-server', name: 'Sign-in', source: 'cli', ownerTenant: null });
    await host.admin.grantEntitlement(staff, t, 'auth-server', {});
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // No scope is recorded for either route, so a name that is let through is answered by what comes next.
  it.each([
    ['staff', 'staff', 'anybody', 'passes'],
    ['a team person naming themself', 'team', 'me', 'passes'],
    ['a team person naming a teammate', 'team', 'teammate', 'refused'],
    ['a team person naming the studio’s id', 'team', 'derived', 'refused'],
    ['the studio: no person, its own derived id and an address', 'nobody', 'derived+email', 'passes'],
    ['no person, the derived id without an address', 'nobody', 'derived', 'refused'],
    ['no person, another scope’s derived id', 'nobody', 'other-derived+email', 'refused'],
    ['no person naming a member', 'nobody', 'me+email', 'refused'],
  ] as const)('the install route: %s', async (_case, who, named, expected) => {
    const [name, email] = named.split('+');
    const owner = {
      anybody: principalId.parse(ulid()),
      me: ME,
      teammate: TEAMMATE,
      derived: DERIVED,
      'other-derived': await studioOwnerOf(scopeId.parse(ulid())),
    }[name as 'anybody'];
    const res = await post('/verticals/auth-server/instances', who, {
      tenantId: t, scopeId: scope, owner, slug: 'main', name: 'Main', ...(email ? { ownerEmail: 'me@example.com' } : {}),
    });
    // 409: no scope is recorded.
    expect(res.status).toBe(expected === 'passes' ? 409 : 403);
  });

  it.each([
    ['staff', 'staff', TEAMMATE, 'passes'],
    ['a team person naming themself', 'team', ME, 'passes'],
    ['a team person naming a teammate', 'team', TEAMMATE, 'refused'],
    ['no person', 'nobody', ME, 'refused'],
    ['a sign-in naming the person it is in the tenant', 'signedIn', ME, 'passes'],
    ['a sign-in naming a teammate', 'signedIn', TEAMMATE, 'refused'],
    ['a sign-in that is nobody in the tenant', 'stranger', ME, 'refused'],
    ['a push token', 'push', ME, 'refused'],
  ] as const)('the sibling route: %s', async (_case, who, owner, expected) => {
    const res = await post(`/tenants/${t}/scopes`, who, {
      scopeId: scopeId.parse(ulid()), parentScopeId: scopeId.parse(ulid()), owner, slug: 'site', name: 'Site',
    });
    // 404: no such parent.
    expect(res.status).toBe(expected === 'passes' ? 404 : 403);
  });

  it('runs an issuer’s install again for the person who started it, not for a teammate, unfinished or in use', async () => {
    const used = scopeId.parse(ulid());
    const install = { tenantId: t, scopeId: used, slug: 'signin', name: 'Sign-in' };
    expect((await post('/scopes', 'team', { ...install, vertical: 'auth-server', jurisdiction: 'global' })).status).toBe(201);
    const refusedForTeammate = async () => {
      const teammate = await app.request('/verticals/auth-server/instances', {
        method: 'POST', headers: await teamFor(TEAMMATE), body: JSON.stringify({ ...install, owner: TEAMMATE }),
      });
      expect(teammate.status).toBe(409);
      expect(((await teammate.json()) as { error: string }).error).toContain('only the person who started this install');
      expect(provisioned).toEqual([]);
    };
    await refusedForTeammate();
    await host.admin.activateScope(staff, t, used);
    await refusedForTeammate();

    expect((await post('/verticals/auth-server/instances', 'team', { ...install, owner: ME })).status).toBe(201);
    expect(provisioned).toEqual([ME]);
  });
});
