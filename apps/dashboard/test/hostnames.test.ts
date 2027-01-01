import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MODULES, provisionDashboard, type DashboardNode } from '../src/index.js';
import { listAppHostnames, addAppHostname, removeAppHostname, resolveDefaultHostname, reconcileSurfaceHostnames } from '../src/provision.js';
import { walkAll } from '../src/walk-all.js';

/**
 * The Domains tab's backend, embedded mode (K-26 multi-surface): the check-then-
 * effect helpers the worker's `/api/teams/:teamId/apps/:scopeId/hostnames` routes call. One scope
 * can front several apps — the hostname decides which surface the vertical serves —
 * so giving a surface a URL is binding a second hostname on the SAME scope.
 * Authorization runs in the caller's own dashboard scope (`dashboard/bind-app-hostname`
 * / `dashboard/unbind-app-hostname` gate on dashboard:provision-app); the effect is
 * the directory bind. Connected mode routes the same calls through the tenant-narrowed
 * control plane; the CP's own tenant-narrowing is covered by control-plane-api tests.
 */
describe('Dashboard surface hostnames — mint, custom domain, unbind', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let staff = platformActorId.parse(ulid());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-hostnames-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    staff = platformActorId.parse(ulid());
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A team + an active app whose scope holds its default hostname, like a real install. */
  const makeTeamWithApp = async (): Promise<{
    node: DashboardNode;
    appScope: ReturnType<typeof scopeId.parse>;
    appHostname: string;
  }> => {
    const node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug: 'acme',
      name: 'Acme',
    });
    const appScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: node.tenantId, scopeId: appScope, vertical: 'callout' });
    await host.admin.activateScope(staff, node.tenantId, appScope);
    const appHostname = 'crm-acme.global.substrat.run';
    await host.admin.bindHostname(staff, {
      hostname: appHostname,
      tenantId: node.tenantId,
      scopeId: appScope,
      surface: 'app',
      region: null,
      canonical: true,
    });
    await host.admin.setHostnameStatus(staff, appHostname, 'active');
    return { node, appScope, appHostname };
  };

  it('mints a platform hostname for a second surface — live immediately, canonical for its surface', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    const bound = await addAppHostname(host, { node, appScopeId: appScope, surface: 'eka', appHostname });
    // The app's own label + the surface, on the same base — the K-26 acceptance shape.
    expect(bound).toMatchObject({
      hostname: 'crm-acme-eka.global.substrat.run',
      surface: 'eka',
      status: 'active',
      canonical: true,
    });
    // The router resolves it to the SAME scope with the surface the vertical branches on,
    // while the original URL still serves the default surface unchanged.
    expect(await host.admin.resolveHostname('crm-acme-eka.global.substrat.run')).toMatchObject({
      scopeId: appScope,
      surface: 'eka',
    });
    expect(await host.admin.resolveHostname(appHostname)).toMatchObject({ scopeId: appScope, surface: 'app' });
    // The activity trail names the act.
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope });
    const boundEvent = events.find((e) => e.kind === 'hostname-bound');
    expect(boundEvent?.detail).toContain('crm-acme-eka.global.substrat.run');
  });

  it.each(['pending', 'active'] as const)('allows removal of a lone %s custom domain after adoption', async (status) => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    await host.admin.unbindHostname(staff, appHostname);
    const hostname = 'app.example.test';
    await host.admin.bindHostname(staff, { hostname, tenantId: node.tenantId, scopeId: appScope, surface: 'app', region: null, canonical: true });
    if (status === 'active') await host.admin.setHostnameStatus(staff, hostname, status);
    await removeAppHostname(host, { node, appScopeId: appScope, hostname, defaultHostname: null });
    expect(await listAppHostnames(host, { node, appScopeId: appScope })).toEqual([]);
  });

  it('records a custom domain as pending — the §4.2 lifecycle, never active by wishing', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    const bound = await addAppHostname(host, {
      node, appScopeId: appScope, surface: 'eka', customDomain: 'EKA.Acme.se', appHostname,
    });
    expect(bound).toMatchObject({ hostname: 'eka.acme.se', status: 'pending', canonical: true });
    // Pending does not serve.
    expect(await host.admin.resolveHostname('eka.acme.se')).toBeUndefined();
    // A second binding for the SAME surface is an alias — it never demotes the first.
    const alias = await addAppHostname(host, {
      node, appScopeId: appScope, surface: 'eka', customDomain: 'reports.acme.se', appHostname,
    });
    expect(alias.canonical).toBe(false);
    // A custom-domain form must not squat platform names — that path is the mint.
    await expect(
      addAppHostname(host, { node, appScopeId: appScope, surface: 'x', customDomain: 'other-tenant.global.substrat.run', appHostname }),
    ).rejects.toThrow(/platform name/);
  });

  /**
   * The squatting half of #973: a deployment whose platform zone is neither the
   * platform default nor the app's own zone used to accept a custom domain under it,
   * and the control plane then classified the result as a platform hostname. The
   * worker now reads its `PLATFORM_BASE_DOMAINS` and hands the list down, and the
   * three bases are UNIONED — configuring the var can only widen the refusal.
   */
  it('refuses a custom domain under a configured platform base — and configuring one never narrows the guard', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    const squat = 'someone-elses-app.eu.acme-platform.test';
    const bases = ['acme-platform.test'];

    // Configured ⇒ refused.
    await expect(
      addAppHostname(host, { node, appScopeId: appScope, surface: 'x', customDomain: squat, appHostname, platformBases: bases }),
    ).rejects.toThrow(/platform name/);

    // Unset ⇒ the same hostname is an ordinary custom domain, exactly as before.
    const bound = await addAppHostname(host, {
      node, appScopeId: appScope, surface: 'x', customDomain: squat, appHostname,
    });
    expect(bound).toMatchObject({ hostname: squat, status: 'pending' });

    // The default zone and the app's own zone stay refused whether or not the var is
    // set — a deployment that names its own zones does not thereby release these two.
    for (const platformBases of [undefined, bases]) {
      await expect(
        addAppHostname(host, { node, appScopeId: appScope, surface: 'y', customDomain: 'other-tenant.substrat.run', appHostname, ...(platformBases ? { platformBases } : {}) }),
      ).rejects.toThrow(/platform name/);
      await expect(
        addAppHostname(host, { node, appScopeId: appScope, surface: 'y', customDomain: 'other-tenant.global.substrat.run', appHostname, ...(platformBases ? { platformBases } : {}) }),
      ).rejects.toThrow(/platform name/);
    }
  });

  it('lists, unbinds (trail recorded) — but never the default hostname', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    await addAppHostname(host, { node, appScopeId: appScope, surface: 'eka', appHostname });

    const rows = await listAppHostnames(host, { node, appScopeId: appScope });
    expect(rows.map((h) => h.hostname).sort()).toEqual([
      'crm-acme-eka.global.substrat.run', appHostname,
    ].sort());

    await removeAppHostname(host, {
      node, appScopeId: appScope, hostname: 'crm-acme-eka.global.substrat.run', defaultHostname: appHostname,
    });
    expect(await host.admin.resolveHostname('crm-acme-eka.global.substrat.run')).toBeUndefined();
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope });
    expect(events.some((e) => e.kind === 'hostname-unbound')).toBe(true);

    // The default hostname is the URL provisioning promised — retiring it is app
    // deletion, not a row action.
    await expect(
      removeAppHostname(host, { node, appScopeId: appScope, hostname: appHostname, defaultHostname: appHostname }),
    ).rejects.toThrow(/default hostname/);
    // Adoption during provisioning can leave the stored hostname empty.
    await expect(
      removeAppHostname(host, { node, appScopeId: appScope, hostname: appHostname, defaultHostname: null }),
    ).rejects.toThrow(/default hostname/);
    expect(await host.admin.resolveHostname(appHostname)).toBeDefined();
    // A hostname that is not the app's reads as not bound — a `not_found`, which is what the
    // route's 404 reads (#113), not the sentence.
    await expect(
      removeAppHostname(host, { node, appScopeId: appScope, hostname: 'nobody.example.com', defaultHostname: appHostname }),
    ).rejects.toMatchObject({ code: 'not_found', message: "'nobody.example.com' is not bound to this app" });
  });

  it('resolveDefaultHostname recovers the URL from live bindings when the stored column is null', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    // The stored column wins when present — the common case, no directory read needed.
    expect(await resolveDefaultHostname(host, { node, appScopeId: appScope, stored: 'stored.example.com' }))
      .toBe('stored.example.com');
    // A null column (the #294 drift: a bind that succeeded at the router while the
    // dashboard recorded nothing) falls back to the live canonical binding — so the OIDC
    // callback URL forms and the auth save is no longer refused on stale bookkeeping.
    expect(await resolveDefaultHostname(host, { node, appScopeId: appScope, stored: null }))
      .toBe(appHostname);
    // An app that genuinely has no hostname bound still resolves to null.
    const bareScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: node.tenantId, scopeId: bareScope, vertical: 'callout' });
    expect(await resolveDefaultHostname(host, { node, appScopeId: bareScope, stored: null })).toBeNull();
  });

  it('reconcileSurfaceHostnames binds a URL for a declared surface that has none yet — idempotently', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    // The vertical DECLARES two surfaces, but the app (a pre-fix / pre-declaration install)
    // only has the `app` surface bound — the exact state that leaves a multi-surface app
    // single-URL. Reconcile is the update-time self-heal that closes the gap.
    await host.admin.registerVertical(staff, {
      slug: 'callout',
      name: 'Callout',
      source: 'cli',
      ownerTenant: node.tenantId,
      surfaces: [
        { name: 'app', label: 'CRM' },
        { name: 'eka', label: 'EKA' },
      ],
    });
    expect((await listAppHostnames(host, { node, appScopeId: appScope })).map((h) => h.surface)).toEqual(['app']);

    await reconcileSurfaceHostnames(host, { node, appScopeId: appScope, verticalSlug: 'callout', appHostname });
    // The newly-declared surface now serves on `<base>-<surface>`, same scope, its own surface.
    expect(await host.admin.resolveHostname('crm-acme-eka.global.substrat.run')).toMatchObject({
      scopeId: appScope,
      surface: 'eka',
    });
    // The primary URL is untouched.
    expect(await host.admin.resolveHostname(appHostname)).toMatchObject({ scopeId: appScope, surface: 'app' });

    // Idempotent: a second reconcile binds nothing new (no duplicate, no throw).
    await reconcileSurfaceHostnames(host, { node, appScopeId: appScope, verticalSlug: 'callout', appHostname });
    const active = (await listAppHostnames(host, { node, appScopeId: appScope })).filter((h) => h.status === 'active');
    expect(active.map((h) => `${h.surface}:${h.hostname}`).sort()).toEqual([
      'app:crm-acme.global.substrat.run',
      'eka:crm-acme-eka.global.substrat.run',
    ]);
  });

  it('derives a further name under this deployment’s own domain when the app’s name is outside it (#4245)', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    await host.admin.registerVertical(staff, {
      slug: 'callout', name: 'Callout', source: 'cli', ownerTenant: node.tenantId,
      surfaces: [{ name: 'app', label: 'CRM' }, { name: 'eka', label: 'EKA' }],
    });
    const at = { node, appScopeId: appScope, baseDomain: 'test.substrat.run' };
    await reconcileSurfaceHostnames(host, { ...at, verticalSlug: 'callout', appHostname });
    expect(await host.admin.resolveHostname('crm-acme-eka.global.test.substrat.run')).toMatchObject({ scopeId: appScope, surface: 'eka' });
    // A name already under the domain keeps all of itself, and a custom domain is never moved onto the platform's.
    expect(await addAppHostname(host, { ...at, surface: 'b', appHostname: 'crm.eu.test.substrat.run' })).toMatchObject({ hostname: 'crm-b.eu.test.substrat.run' });
    expect(await addAppHostname(host, { ...at, surface: 'c', appHostname: 'crm.acme.example' })).toMatchObject({ hostname: 'crm-c.acme.example' });
  });

  it('both halves require app-management authority, before any effect', async () => {
    const { node, appScope, appHostname } = await makeTeamWithApp();
    const stranger: DashboardNode = { ...node, principal: principalId.parse(ulid()) };

    await expect(
      addAppHostname(host, { node: stranger, appScopeId: appScope, surface: 'eka', appHostname }),
    ).rejects.toThrow(/permission denied/);
    await expect(
      removeAppHostname(host, { node: stranger, appScopeId: appScope, hostname: appHostname }),
    ).rejects.toThrow(/permission denied/);
    // The refusals came before any directory effect: the default hostname still
    // serves, and no surface hostname appeared.
    expect(await host.admin.resolveHostname(appHostname)).toMatchObject({ scopeId: appScope });
    expect(await listAppHostnames(host, { node, appScopeId: appScope })).toHaveLength(1);
  });
});
