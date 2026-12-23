import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type ModuleRegistration, type OperationHandler, undeclaredOperations } from '@substrat-run/kernel';
import {
  moduleId,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type EntityRef,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * Staff take back one per-entity grant over HTTP (#4586). Each refusal also asserts the grant is
 * still held, as the scope's own checker judges it: a 403 that had already revoked would pass a
 * status-only check.
 */
const READ = permissionKey.parse('crate:read');

const probeModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: moduleId.parse('@test/crate'),
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: READ, description: 'read a crate' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'crate',
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture: the checker\'s answer, read from inside the scope', {
    'crate/can': (async (ctx, input: { entity: EntityRef }) => (await ctx.check(READ, input.entity)).allowed) as OperationHandler<never, unknown>,
  }),
};

describe('the per-entity grant revoke route (#4586)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let s: ScopeId;
  let theirs: ScopeId;

  const crate = (id: string): EntityRef => ({ entityType: 'crate', entityId: id });
  const route = (tenant: string, scope: string) => `/tenants/${tenant}/scopes/${scope}/entity-grants`;
  const revoke = (headers: Record<string, string>, who: PrincipalId, id: string, at = route(t, s), extra: object = {}) =>
    app.request(at, { method: 'DELETE', headers, body: JSON.stringify({ principalId: who, permission: READ, entity: crate(id), ...extra }) });
  const grant = (who: PrincipalId, id: string, tenant: TenantId = t, scope: ScopeId = s) =>
    host.admin.grant(staff, { principalId: who, permission: READ, node: { tenantId: tenant, scopeId: scope }, entity: crate(id), grantedBy: who });
  const can = async (who: PrincipalId, id: string, tenant: TenantId = t, scope: ScopeId = s) =>
    (await host.getScope(who, tenant, scope)).invoke<boolean>('crate/can', { entity: crate(id) });
  const newScope = async (tenant: TenantId) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: 'crate-vertical' });
    await host.admin.activateScope(staff, tenant, id);
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-entity-grant-revoke-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(probeModule);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    for (const [id, slug] of [[t, 'acme'], [other, 'globex']] as const) {
      await host.admin.createTenant(staff, { id, slug, name: slug });
      await host.admin.grantEntitlement(staff, id, 'crate');
    }
    s = await newScope(t);
    theirs = await newScope(other);
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(t), tenantId: t, tenantSlug: 'acme' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('staff take back one grant on one entity, a repeat and an unknown entity change nothing, and each is logged', async () => {
    const who = principalId.parse(ulid());
    await grant(who, 'c1');
    await grant(who, 'c2');
    const first = await revoke(asStaff, who, 'c1');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ changed: true });
    expect(await can(who, 'c1')).toBe(false);
    expect(await can(who, 'c2')).toBe(true);
    expect(await (await revoke(asStaff, who, 'c1')).json()).toEqual({ changed: false });
    expect(await (await revoke(asStaff, who, `unknown-${ulid().toLowerCase()}`)).json()).toEqual({ changed: false });
    const log = await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeEntityGrant' });
    expect(log.map((r) => [r.actor, (r.after as { phase: string }).phase])).toEqual([
      [staff, 'intent'], [staff, 'applied'], [staff, 'intent'], [staff, 'refused'], [staff, 'intent'], [staff, 'refused'],
    ]);
  });

  it('refuses a tenant credential and a builder, and the grant stays', async () => {
    const who = principalId.parse(ulid());
    await grant(who, 'c3');
    expect((await revoke(asTenant, who, 'c3')).status).toBe(403);
    expect((await revoke(asBuilder, who, 'c3')).status).toBe(403);
    expect(await can(who, 'c3')).toBe(true);
  });

  it('a scope of another tenant is unknown under this one, and its grant stays', async () => {
    const who = principalId.parse(ulid());
    await grant(who, 'c4', other, theirs);
    const res = await revoke(asStaff, who, 'c4', route(t, theirs));
    expect(res.status).toBe(404);
    expect(await can(who, 'c4', other, theirs)).toBe(true);
  });

  it('refuses a body naming a node, or a kernel namespace as the entity type, and revokes nothing', async () => {
    const who = principalId.parse(ulid());
    await grant(who, 'c5');
    expect((await revoke(asStaff, who, 'c5', route(t, s), { node: { tenantId: other, scopeId: theirs } })).status).toBe(400);
    const scopeWide = await app.request(route(t, s), {
      method: 'DELETE', headers: asStaff, body: JSON.stringify({ principalId: who, permission: READ, entity: { entityType: 'scope', entityId: s } }),
    });
    expect(scopeWide.status).toBe(400);
    expect(await can(who, 'c5')).toBe(true);
  });
});
