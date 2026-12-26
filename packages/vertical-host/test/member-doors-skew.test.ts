/**
 * A host from before the platform's twin of a member door (an older adapter beside this vertical-host) serves the
 * door by its plain method while the signed platform switch is off, as it did; with the switch on, the twin is
 * what holds the call, so its absence answers 501.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, SUPERVISOR_SIGNED_PLATFORM_VAR, principalId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string; [SUPERVISOR_SIGNED_PLATFORM_VAR]?: string };
const SECRET = 'sekret';
const T = tenantId.parse(ulid());
const S = ulid();
const CALLER = principalId.parse(ulid());
const WHO = principalId.parse(ulid());
const covered = { covered: true as const, missing: [] as [] };

const plainOnly = () => {
  const used: string[] = [];
  const never = async () => {
    throw new Error('not reached');
  };
  const host = {
    listScopeRoleHolders: async () => [{ principal: WHO, roleKey: 'member' }],
    roleStateLocal: async () => ({ roles: [{ key: 'member', holder: 'person' }] }),
    changeScopeRoleBounded: async () => (used.push('change'), covered),
    revokeScopeRolesBounded: async () => (used.push('remove'), { coverage: covered, revoked: ['member'] }),
    revokeScopeRole: async () => (used.push('take-back'), true),
    assignScopeRoleBounded: never,
    mintBecomeCapabilityBounded: never,
    revokeBecomeCapability: never,
    becomeLinkStates: async () => [],
  };
  return { host: host as unknown as VerticalScopeHost, used };
};

const send = (host: VerticalScopeHost, env: Env, path: string, body: unknown) => {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (e) => e.PLATFORM_SECRET,
    hostFor: () => host,
    roles: [],
    ownerRoleKey: 'admin',
    members: {
      roles: ['member', 'admin'],
      directory: () => ({
        listMemberBindings: async () => [],
        listInvites: async () => [],
        getInvite: async () => null,
        createInvite: async () => undefined,
        inviteLink: async () => null,
        revokeInvite: async () => undefined,
        unbindPrincipal: async () => [],
      }),
      mint: async () => ({ ok: false, coverage: { covered: false, missing: [] } }) as never,
    },
  });
  return app.request(
    `http://vertical${path}`,
    { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) },
    env,
  );
};

const DOORS: [string, string, unknown][] = [
  ['change', '/internal/members/role', { tenantId: T, scopeId: S, caller: CALLER, principal: WHO, from: 'member', to: 'admin' }],
  ['remove', '/internal/members/remove', { tenantId: T, scopeId: S, caller: CALLER, principal: WHO }],
  ['take-back', '/internal/role-seats/take-back', { tenantId: T, scopeId: S, principal: WHO, roleKey: 'member' }],
];

describe('a host without the platform twins of the member doors', () => {
  it.each(DOORS)('%s: served by the plain method with the switch off, refused 501 with it on', async (verb, path, body) => {
    const off = plainOnly();
    expect((await send(off.host, { PLATFORM_SECRET: SECRET }, path, body)).status, 'off').toBe(200);
    expect(off.used).toEqual([verb]);
    const on = plainOnly();
    expect((await send(on.host, { PLATFORM_SECRET: SECRET, [SUPERVISOR_SIGNED_PLATFORM_VAR]: 'on' }, path, body)).status, 'on').toBe(501);
    expect(on.used).toEqual([]);
  });
});
