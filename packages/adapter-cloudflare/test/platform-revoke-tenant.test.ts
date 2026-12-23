/**
 * The deployment side of a platform revoke judges the tenant itself. A deployed app serves every
 * tenant that installed it from one `SCOPE` namespace, so a revoke naming a scope is only safe when
 * the app holds that scope to the tenant the control plane called for, rather than trusting the
 * control plane's K-3 check alone. Driven end to end: the control plane's real `VerticalClient`,
 * the app's mounted `/internal/*` surface, and a real CP-less host whose scope records its tenant.
 *
 * The refusal is a 409, not the K-3 404 the host's other doors answer: on these two routes a 404 is
 * how an app built before the route says so, and the control plane reads it as "push the app again".
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  capabilityId,
  instant,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { VerticalClient } from '@substrat-run/control-plane-api';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from './test-host.js';

const SECRET = 'revoke-tenant-platform-secret';

describe('a platform revoke reaching an app holds the scope to the tenant it was made for', () => {
  const READ = permissionKey.parse('perm:read');
  const actor = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const person = principalId.parse(ulid());
  const entity = { entityType: 'doc', entityId: ulid() };
  let host: CloudflareScopeHost;
  let client: VerticalClient;
  let capability: ReturnType<typeof capabilityId.parse>;

  beforeAll(async () => {
    host = new CloudflareScopeHost({ scope: env.SCOPE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    const owner = { key: 'owner', permissions: [READ], source: 'vertical' as const };
    await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner: principalId.parse(ulid()), roles: [owner], ownerRoleKey: 'owner' });
    await host.grantEntityLocal(s, person, READ, entity);
    const expiresAt = instant.parse(new Date(Date.now() + 3_600_000).toISOString());
    capability = capabilityId.parse((await host.mintCapabilityLocal(t, s, { principal: person, expiresAt, maxUses: 1 }, actor)).id);
    const app = new Hono<{ Bindings: object }>();
    mountPlatformSurface(app, { platformSecret: () => SECRET, hostFor: () => host, roles: [owner], ownerRoleKey: 'owner' });
    client = new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init), {})) as typeof fetch,
    });
  });

  afterAll(async () => host.close());

  it('an entity grant revoke for another tenant is refused and takes nothing; the scope tenant\'s revoke takes it', async () => {
    const revoke = { scopeId: s, principalId: person, permission: READ, entity, actor };
    await expect(() => client.revokeEntityGrant({ ...revoke, tenantId: other })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('nothing was revoked'),
    });
    // Still held: the scope's own tenant takes it now, and only once.
    expect(await client.revokeEntityGrant({ ...revoke, tenantId: t })).toEqual({ changed: true });
    expect(await client.revokeEntityGrant({ ...revoke, tenantId: t })).toEqual({ changed: false });
  });

  it('a capability revoke for another tenant is refused and leaves the link live; one naming no tenant still lands', async () => {
    const revoke = { scopeId: s, capabilityId: capability, actor };
    await expect(() => client.revokeCapability(revoke, other)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('nothing was revoked'),
    });
    const live = (await host.listCapabilitiesLocal(s, { includeRevoked: true })).entries.find((r) => r.id === capability);
    expect(live?.revokedAt).toBeNull();
    // A control plane from before the tenant rode the call names none, and is answered as before.
    expect(await client.revokeCapability(revoke)).toMatchObject({ id: capability, revokedAt: null });
    const after = (await host.listCapabilitiesLocal(s, { includeRevoked: true })).entries.find((r) => r.id === capability);
    expect(after?.revokedBy).toEqual({ platform: actor });
  });
});
