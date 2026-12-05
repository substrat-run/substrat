import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PermissionKey, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #1343 phase 2, the projection guard: a host told which verticals its scope namespace serves
 * (`projectsVerticals`) projects a tenant's permission state into those scopes only. The
 * dashboard's host over a directory that also lists the tenant's app scopes would otherwise
 * write each app scope's projection into a Durable Object of its own namespace, under the app
 * scope's id, which nothing serves.
 */
const USE = 'psv:use' as PermissionKey;
const stubOf = (scope: ScopeId) => env.SCOPE.get(env.SCOPE.idFromName(scope));

/** What a projection writes into a scope: the tenant's live tuple subjects and the permission source. */
const projected = (scope: ScopeId) =>
  runInDurableObject(stubOf(scope), (_instance, state) => {
    const sql = state.storage.sql;
    const subjects = sql
      .exec(`SELECT subject FROM _substrat_tenant_tuples WHERE revoked_at IS NULL ORDER BY subject`)
      .toArray()
      .map((r) => String(r.subject));
    const source = sql.exec(`SELECT value FROM _substrat_meta WHERE key = 'permission_source'`).toArray()[0]?.value ?? null;
    return { subjects, source };
  });

describe('a host projects only into the verticals it serves (projectsVerticals, #1343)', () => {
  const staff = platformActorId.parse(ulid());
  let writer: CloudflareScopeHost;
  let guarded: CloudflareScopeHost;
  let unguarded: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    // Writes the directory rows and projects nothing, so whatever a scope holds later is a projection's.
    writer = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, scopeLocalPermissions: false });
    guarded = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      scopeLocalPermissions: true,
      projectsVerticals: ['dashboard'],
    });
    unguarded = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, scopeLocalPermissions: true });
  });
  afterAll(async () => {
    await Promise.all([writer.close(), guarded.close(), unguarded.close()]);
  });

  /** A tenant with the `member` role defined. */
  const tenant = async () => {
    const t = tenantId.parse(ulid());
    await writer.admin.createTenant(staff, { id: t, slug: `psv-${t.toLowerCase()}`, name: 'Projection reach' });
    await writer.admin.defineRole(staff, t, { key: 'member', permissions: [USE], source: 'vertical' });
    return t;
  };

  /** A tenant whose directory lists a dashboard scope and an app scope, neither projected yet. */
  const tenantWithTwoScopes = async () => {
    const t = await tenant();
    const dashboard = scopeId.parse(ulid());
    const app = scopeId.parse(ulid());
    for (const [s, vertical] of [[dashboard, 'dashboard'], [app, 'psv-app']] as const) {
      await writer.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await writer.admin.activateScope(staff, t, s);
    }
    return { t, dashboard, app };
  };

  it('a tenant-level grant and revoke reach the served scope and not the other; unset, both are reached', async () => {
    const { t, dashboard, app } = await tenantWithTwoScopes();
    const bob = principalId.parse(ulid());
    await guarded.admin.assignRole(staff, { principalId: bob, roleKey: 'member', node: { tenantId: t, scopeId: null } });
    await guarded.reconcileTenantProjection(t);

    const served = await projected(dashboard);
    expect(served.source).toBe('local');
    expect(served.subjects.some((s) => s.includes(bob))).toBe(true);
    expect(await projected(app)).toEqual({ subjects: [], source: null });

    // A revoke still reaches the served scope, which reads its projection and has no way back to
    // the directory; the excluded one stays unprojected.
    await guarded.admin.unassignRole(staff, { principalId: bob, roleKey: 'member', node: { tenantId: t, scopeId: null } });
    expect((await projected(dashboard)).subjects.some((s) => s.includes(bob))).toBe(false);
    expect(await projected(app)).toEqual({ subjects: [], source: null });
    await guarded.admin.assignRole(staff, { principalId: bob, roleKey: 'member', node: { tenantId: t, scopeId: null } });

    // The option is what kept it out: a host without it projects into the app scope too.
    await unguarded.reconcileTenantProjection(t);
    const reached = await projected(app);
    expect(reached.source).toBe('local');
    expect(reached.subjects.some((s) => s.includes(bob))).toBe(true);
  });

  it('a scope provisioned through the host is projected only when its vertical is served', async () => {
    const t = await tenant();
    // Someone holds a role, or the projection does not flip a scope to local at all (#332).
    await writer.admin.assignRole(staff, { principalId: principalId.parse(ulid()), roleKey: 'member', node: { tenantId: t, scopeId: null } });
    const dashboard = scopeId.parse(ulid());
    const app = scopeId.parse(ulid());
    await guarded.provisionScope(staff, { tenantId: t, scopeId: dashboard, vertical: 'dashboard' });
    await guarded.provisionScope(staff, { tenantId: t, scopeId: app, vertical: 'psv-app' });
    expect((await projected(dashboard)).source).toBe('local');
    expect((await projected(app)).source).toBeNull();
  });
});
