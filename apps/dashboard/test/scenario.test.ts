import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  SHARED_ISSUER_CONFIG_KEY,
  apiResourceOf,
  OUTSIDE_API_ENFORCED,
  mcpResourceOf,
  migrationDigestOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type Page,
  type PeopleMasterBinding,
  type ScopeId,
  type PermissionKey,
  type TenantId,
  type Vertical,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
/**
 * HARNESS ONLY — these mounts are this test's stand-in for the separate deployments an app
 * really runs on, and they are the reason #978 stayed open after `a066c3e0` retired the
 * embedded path from the worker.
 *
 * A dashboard scenario has to provision an app and then look at it, and in one process
 * there is nowhere else for the app's vertical to live: `provisionEmbedded` registers it in
 * the same `SqliteScopeHost` the dashboard scope uses. That is a property of the harness,
 * not of the product — in production `controlPlaneFor` REQUIRES the `CONTROL_PLANE_SVC`
 * binding and 503s without it (`src/worker.ts`), so there is exactly one mode and the app
 * is always a scope on its own deployment.
 *
 * What keeps that distinction from eroding is where these imports are declared, not this
 * comment: `engine-absence` and `engine-protocol` stand in for an app's modules, and
 * `engine-absence` is a **devDependency**, which never reaches the worker bundle;
 * `test/no-embedded-verticals.test.ts` asserts that it stays there and that no worker source
 * imports a `…/module` at all. So the harness may mount an app's modules; the privileged
 * deployment may not.
 */
import { protocolModule, PROTOCOL_PERM } from '@substrat-run/engine-protocol';
import { absenceModule, PERM as ABSENCE_PERM } from '@substrat-run/engine-absence';
import {
  MODULES,
  provisionDashboard,
  createApp,
  installEntitlements,
  deprovisionApp,
  deleteApp,
  retryApp,
  resumeApp,
  updateApp,
  ExportBreakRefused,
  CATALOG,
  availableCatalog,
  builtinRegistration,
  oidcIssuerProviderSlugs,
  type DashboardAppRow,
  type DashboardNode,
} from '../src/index.js';
import { snapshotApp } from '../src/provision.js';
import { assertOwnedFromCp, listDeploymentsFromCp, verticalDeploymentFromCp, verticalDeploymentPageFromCp } from '../src/deployments.js';
import { ControlPlaneError, type TenantNarrowedControlPlane } from '../src/authority.js';
import { allApps, walkAll } from '../src/walk-all.js';

/**
 * The central claim of docs/architecture/dashboard.md, cashed out: a tenant admin
 * self-provisions an app in THEIR OWN tenant, authorized by an in-scope permission
 * check, and cannot reach another tenant because the tenant is ambient (their
 * dashboard node), never a request argument.
 *
 * This is a HARNESS, not the deployment. A single-process SqliteScopeHost stands in for
 * the whole platform, so `provision.ts`'s orchestration is testable without Cloudflare:
 * the app verticals below are registered into it exactly so a provisioned app can be
 * shown to be a real, live scope rather than a directory row. The dashboard WORKER
 * bundles none of them — it is the privileged deployment, so it carries no vertical
 * module code and reaches every app through the control plane (#978).
 */
describe('Dashboard — tenant-narrowed self-service provisioning', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let staff = platformActorId.parse(ulid());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-dashboard-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m); // the dashboard vertical
    // The verticals an app can run, registered in-process so this host can stand in
    // for their separate deployments. Test-only: see the harness note above.
    for (const m of [protocolModule, absenceModule]) {
      host.registerModule(m);
    }
    staff = platformActorId.parse(ulid());
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Sign-up bootstrap: a customer's tenant + dashboard scope + owner. */
  const bootstrap = (slug: string): Promise<DashboardNode> =>
    provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug,
      name: slug,
    });

  const scopeIds = async (t: DashboardNode['tenantId']): Promise<string[]> =>
    (await host.admin.listScopes(staff, { tenantId: t })).map((s) => s.id);

  it('an owner provisions an app that runs, in their own tenant, and it shows in their app list', async () => {
    const acme = await bootstrap('acme');
    const appScopeId = scopeId.parse(ulid());

    const app: DashboardAppRow = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Onboarding',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(app.status).toBe('active');
    // A default hostname is bound + recorded: `<slug>.<jurisdiction>.substrat.run` (K-30).
    expect(app.hostname).toBe('onboarding.global.substrat.run');

    // The app scope lives in ACME's tenant...
    expect(await scopeIds(acme.tenantId)).toContain(appScopeId);
    // ...and is a LIVE scope, not just a row: a real protocol op works on it.
    const appScope = await host.getScope(acme.principal, acme.tenantId, appScopeId);
    await appScope.invoke('protocol/define-template', {
      key: 'welcome',
      title: 'Welcome',
      content: { kind: 'document', documentType: 'welcome', hashRecipe: 'sha256 over the terms' },
    });
    expect((await appScope.invoke<Page<unknown>>('protocol/list-templates', {})).entries).toHaveLength(1);

    // ...and it shows in the account's own app list.
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const apps = await allApps(dash);
    expect(apps.map((a) => a.app_scope_id)).toEqual([appScopeId]);
    expect(apps[0]!.status).toBe('active');
  });

  it('pages the app-events trail through the module op — keyset on the id, newest first, short page = exhausted', async () => {
    const acme = await bootstrap('acme');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Onboarding',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    // 'created' + 'active' from the install; three updates make five events total.
    for (const detail of ['0.1 → 0.2', '0.2 → 0.3', '0.3 → 0.4']) {
      await dash.invoke('dashboard/update-app', { appScopeId, detail });
    }
    type Ev = { id: string; kind: string };
    // A call that names no page gets the default one, which holds all five.
    const all = await dash.invoke<Page<Ev>>('dashboard/app-events', { appScopeId });
    expect(all.entries).toHaveLength(5);
    expect(all.nextCursor).toBeNull();

    // Walk two pages of 2, then the short tail: each cursor is the last row's id, and the
    // concatenation reproduces the one-page read exactly (no gaps, no repeats).
    const p1 = await dash.invoke<Page<Ev>>('dashboard/app-events', { appScopeId, limit: 2 });
    expect(p1.nextCursor).toBe(p1.entries[1]!.id);
    const p2 = await dash.invoke<Page<Ev>>('dashboard/app-events', { appScopeId, limit: 2, cursor: p1.nextCursor });
    const p3 = await dash.invoke<Page<Ev>>('dashboard/app-events', { appScopeId, limit: 2, cursor: p2.nextCursor });
    expect([...p1.entries, ...p2.entries, ...p3.entries].map((e) => e.id)).toEqual(all.entries.map((e) => e.id));
    expect(p3.entries).toHaveLength(1);
    expect(p3.nextCursor).toBeNull(); // short page — the walk is done
  });

  it('manages an app’s env: stores values, masks secrets on read, leaves untouched secrets, removes one', async () => {
    const acme = await bootstrap('acme');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Onboarding',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // Set a non-secret and a secret.
    const saved = (await dash.invoke('dashboard/set-app-env', {
      appScopeId,
      modelKeys: [],
      entries: [
        { key: 'PUBLIC_ORIGIN', value: 'https://hr.acme.com', secret: false },
        { key: 'ADMIN_PASSWORD', value: 'super-secret-pw', secret: true },
      ],
    })) as { saved: number };
    expect(saved.saved).toBe(2);

    // The read masks the secret's value but reports it as set; the non-secret is returned.
    const values = await walkAll(dash, 'dashboard/list-app-env', { appScopeId });
    expect(values.find((v) => v.key === 'PUBLIC_ORIGIN')?.value).toBe('https://hr.acme.com');
    const secret = values.find((v) => v.key === 'ADMIN_PASSWORD')!;
    expect(secret.value).toBeNull(); // never echoed
    expect(secret.isSecret).toBe(true);
    expect(secret.hasValue).toBe(true);

    // An empty value leaves the secret unchanged (the form submits blank to keep it).
    await dash.invoke('dashboard/set-app-env', { appScopeId, modelKeys: [], entries: [{ key: 'ADMIN_PASSWORD', value: '', secret: true }] });
    const still = await walkAll(dash, 'dashboard/list-app-env', { appScopeId });
    expect(still.find((v) => v.key === 'ADMIN_PASSWORD')?.hasValue).toBe(true);

    // Delete removes just that key.
    await dash.invoke('dashboard/delete-app-env', { appScopeId, key: 'ADMIN_PASSWORD' });
    const after = await walkAll(dash, 'dashboard/list-app-env', { appScopeId });
    expect(after.map((v) => v.key)).toEqual(['PUBLIC_ORIGIN']);

    // Setting env recorded an Activity entry (the keys that moved, never the values).
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId });
    expect(events.some((e) => e.kind === 'updated' && /env: /.test(e.detail ?? ''))).toBe(true);
  });

  it('a failed provision marks the app failed, not silently provisioning', async () => {
    const acme = await bootstrap('acme-fail');
    const failScopeId = scopeId.parse(ulid());
    // A control-plane seam whose very first call fails → the effect (step 2) throws
    // after the row is recorded (step 1, 'provisioning').
    const failingCp = {
      tenantId: acme.tenantId,
      ensureTenant: () => Promise.reject(new Error('boom')),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];

    await expect(
      createApp(host, {
        node: acme,
        appScopeId: failScopeId,
        verticalSlug: 'protocol',
        name: 'Broken',
        appEntitlements: ['protocol'],
        appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
        controlPlane: failingCp,
      }),
    ).rejects.toThrow('boom');

    // ...but its row is FAILED, not left silently at 'provisioning'.
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const apps = await allApps(dash);
    expect(apps.find((a) => a.app_scope_id === failScopeId)?.status).toBe('failed');
  });

  it('#443: an install that declares no entitlements derives the vertical’s own SKU — never an empty, fail-closed grant', async () => {
    const acme = await bootstrap('acme-derived-sku');

    // The registry-empty shape that affected a previously deployed console: a pushed vertical with no
    // `entitlements` in its substrat block resolves to exactly [] — which used to
    // defeat the `?? [slug]` fallback and install the app with ZERO entitlements.
    const appScopeId = scopeId.parse(ulid());
    const app = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Underdeclared',
      appEntitlements: [],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(app.status).toBe('active');

    // The installing tenant HOLDS the derived SKU...
    const held = await host.admin.listEntitlements(staff, acme.tenantId);
    expect(held.map((e) => e.entitlementKey)).toContain('protocol');

    // ...so the vertical's own gate opens on first use instead of failing closed.
    const appScope = await host.getScope(acme.principal, acme.tenantId, appScopeId);
    await appScope.invoke('protocol/define-template', {
      key: 'welcome',
      title: 'Welcome',
      content: { kind: 'document', documentType: 'welcome', hashRecipe: 'sha256 over the terms' },
    });

    // Connected mode grants the same derived set on the shared plane — in the
    // directory step, BEFORE the instance provisions, so the entitlement delivery
    // that rides provisioning (#310) already carries it.
    const granted: string[] = [];
    const cp = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async (key: string) => {
        granted.push(key);
      },
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await createApp(host, {
      node: acme,
      appScopeId: scopeId.parse(ulid()),
      verticalSlug: 'meridian',
      name: 'Pushed',
      appEntitlements: [],
      appOwnerGrants: [],
      controlPlane: cp,
    });
    expect(granted).toEqual(['meridian']);
  });

  it('installEntitlements: the first non-empty declared set wins; empty or absent derives the slug', () => {
    expect(installEntitlements('helpdesk')).toEqual(['helpdesk']);
    expect(installEntitlements('helpdesk', undefined, [])).toEqual(['helpdesk']);
    expect(installEntitlements('callout', [], ['workorder', 'invoicing', 'callout'])).toEqual([
      'workorder',
      'invoicing',
      'callout',
    ]);
  });

  it('installEntitlements: derives the BARE key from a workspace-prefixed slug (#691)', () => {
    // A builder-pushed vertical's registry slug carries its workspace: `t-<tail>/<bare>`.
    // `manifest.entitlementKey` is /^[a-z0-9-]+$/, so granting the prefixed form grants a
    // key the gate can never match — dormant until the first projection flips the scope to
    // strict, then every gated operation denies.
    expect(installEntitlements('t-0wv2mwk4j5/crm-eff')).toEqual(['crm-eff']);
    expect(installEntitlements('acme/helpdesk', undefined, [])).toEqual(['helpdesk']);
    // A DECLARED set is taken as given: the catalog reduces it to what the vertical may declare (#2388).
    expect(installEntitlements('t-0wv2mwk4j5/crm-eff', ['crm-eff', 'absence'])).toEqual(['crm-eff', 'absence']);
    // A slug that spells a platform key requests nothing, as the grant paths refuse it (#2388).
    expect(installEntitlements('acme/builder')).toEqual([]);
    // Degenerate slugs never yield an empty key — an empty grant is the #443 failure.
    expect(installEntitlements('helpdesk/')).toEqual(['helpdesk/']);
  });

  it('delivers the Identity choice as substrat:auth AFTER the hostname binds; a delivery failure fails the app', async () => {
    const acme = await bootstrap('acme-auth-choice');
    const configured: Array<{ scopeId: string; entries: Array<{ key: string; value: string }> }> = [];
    const happyCp = () =>
      ({
        tenantId: acme.tenantId,
        ensureTenant: async () => {},
        grantEntitlement: async () => {},
        provisionScope: async () => {},
        provisionInstance: async () => {},
        activateScope: async () => {},
        listChannels: async () => [],
        bindHostname: async () => {},
        setHostnameStatus: async () => {},
        configureInstance: async (scopeId: string, entries: Array<{ key: string; value: string }>) => {
          configured.push({ scopeId, entries });
        },
      }) as unknown as Parameters<typeof createApp>[1]['controlPlane'];

    // EXTERNAL issuer: the hand-configured client rides through verbatim.
    const extScope = scopeId.parse(ulid());
    const ext = await createApp(host, {
      node: acme, appScopeId: extScope, verticalSlug: 'meridian', name: 'People',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: happyCp(),
      appAuth: { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid', clientSecret: 'cs' },
    });
    expect(ext.status).toBe('active');
    expect(configured).toHaveLength(1);
    expect(configured[0]!.scopeId).toBe(extScope);
    // With the shared-issuer marker (#1683) in the same delivery, and for an external
    // issuer it says NOT shared: the operator's own issuer keeps today's bearer rules.
    expect(configured[0]!.entries).toEqual([
      expect.objectContaining({ key: 'substrat:auth' }),
      { key: SHARED_ISSUER_CONFIG_KEY, value: '' },
    ]);
    expect(JSON.parse(configured[0]!.entries[0]!.value)).toEqual({
      mode: 'oidc', issuer: 'https://auth.example.com', clientId: 'cid', clientSecret: 'cs',
    });

    // TEAM AUTH SERVER: the client is REGISTERED at the issuer against the app's REAL
    // bound hostname (the callback URL is derived from it), then wired in.
    const asScope = scopeId.parse(ulid());
    const registrations: Array<{ issuer: string; appName: string; redirectUri: string }> = [];
    const srv = await createApp(host, {
      node: acme, appScopeId: asScope, verticalSlug: 'meridian', name: 'People Two',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: happyCp(),
      appAuth: { source: 'auth-server', issuer: 'https://auth-acme.global.substrat.run' },
      registerOidcClient: async (issuer, input) => {
        registrations.push({ issuer, ...input });
        return { clientId: 'minted-id', clientSecret: 'minted-secret' };
      },
    });
    expect(srv.status).toBe('active');
    expect(registrations).toEqual([{
      issuer: 'https://auth-acme.global.substrat.run',
      appName: 'People Two',
      redirectUri: `https://${srv.hostname}/api/auth/callback`,
    }]);
    expect(JSON.parse(configured[1]!.entries[0]!.value)).toEqual({
      mode: 'oidc', issuer: 'https://auth-acme.global.substrat.run', clientId: 'minted-id', clientSecret: 'minted-secret',
    });
    // A team auth-server IS shared, so the app holds bearers to its own tokens from its
    // first request — never a window where it runs that login without the marker.
    expect(configured[1]!.entries[1]).toEqual({ key: SHARED_ISSUER_CONFIG_KEY, value: 'true' });

    // Classified by the ISSUER, not the form (#1683): an EXTERNAL pick whose URL is one of
    // the team's auth-servers is shared, and is marked at install rather than left open
    // until a heal — and its twin, a truly outside issuer with the same team issuers known,
    // is not.
    const teamIssuers = [{ scopeId: scopeId.parse(ulid()), origins: new Set(['https://auth-acme.global.substrat.run']) }];
    for (const [issuer, marker] of [
      ['https://auth-acme.global.substrat.run', 'true'],
      ['https://auth.example.com', ''],
    ] as const) {
      const before = configured.length;
      const typed = await createApp(host, {
        node: acme, appScopeId: scopeId.parse(ulid()), verticalSlug: 'meridian', name: `Typed ${marker || 'outside'}`,
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: happyCp(),
        appAuth: { source: 'external', issuer, clientId: 'cid' },
        teamIssuers,
      });
      expect(typed.status).toBe('active');
      expect(configured[before]!.entries[1]).toEqual({ key: SHARED_ISSUER_CONFIG_KEY, value: marker });
    }

    // A FAILING delivery is a failed app with the reason on its trail — the user asked
    // for THIS issuer; silently falling back to builtin would strand its users later.
    const failScope = scopeId.parse(ulid());
    const failingDelivery = happyCp() as unknown as { configureInstance: () => Promise<void> };
    failingDelivery.configureInstance = () => Promise.reject(new Error('client registration at issuer failed (403)'));
    await expect(
      createApp(host, {
        node: acme, appScopeId: failScope, verticalSlug: 'meridian', name: 'Broken Auth',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: failingDelivery as unknown as Parameters<typeof createApp>[1]['controlPlane'],
        appAuth: { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid' },
      }),
    ).rejects.toThrow('client registration at issuer failed');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const rows = await allApps(dash);
    expect(rows.find((a) => a.app_scope_id === failScope)?.status).toBe('failed');
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: failScope });
    expect(events.find((e) => e.kind === 'failed')?.detail).toContain('client registration');
  });

  /**
   * The app's MCP endpoint, registered at the team auth-server it signs in with (#1619), so
   * that issuer mints for the `resource` an MCP client asks for instead of answering
   * `invalid_target` before any login page.
   */
  it('registers the MCP endpoint at a team auth-server once identity is delivered — best-effort (#1619)', async () => {
    const acme = await bootstrap('acme-mcp-resources');
    const issuerScope = scopeId.parse(ulid());
    const configured: Array<{ scopeId: string; entries: Array<{ key: string; value: string }> }> = [];
    const settled: string[] = [];
    const cp = (opts: { refuseIssuer?: boolean } = {}) =>
      ({
        tenantId: acme.tenantId,
        // #3134: the app's machine client, settled by the control plane once its sign-in is delivered.
        settleAppMachineClient: async (sid: string) => {
          if (opts.refuseIssuer) throw new Error('issuer unreachable');
          settled.push(sid);
          return { status: 'none', reason: 'test' };
        },
        ensureTenant: async () => {},
        grantEntitlement: async () => {},
        provisionScope: async () => {},
        provisionInstance: async () => {},
        activateScope: async () => {},
        listChannels: async () => [],
        bindHostname: async () => {},
        setHostnameStatus: async () => {},
        // Every hostname the app answers on is its own resource; a pending custom domain
        // does not answer yet, so it is not one.
        listHostnames: async () => [
          { hostname: 'people-acme.global.substrat.run', status: 'active' },
          { hostname: 'people.acme.example', status: 'active' },
          { hostname: 'pending.acme.example', status: 'pending' },
        ],
        configureInstance: async (sid: string, entries: Array<{ key: string; value: string }>) => {
          if (opts.refuseIssuer && sid === issuerScope) throw new Error('issuer unreachable');
          // The question an issuer is asked before it is given an app's API resource (#4395): this
          // one enforces the outside-app gate. Asking delivers nothing, so it is not recorded.
          if (entries.length === 0) return { enforces: [OUTSIDE_API_ENFORCED] };
          configured.push({ scopeId: sid, entries });
        },
      }) as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const install = (appScopeId: string, controlPlane: Parameters<typeof createApp>[1]['controlPlane'], auth: Parameters<typeof createApp>[1]['appAuth']) =>
      createApp(host, {
        node: acme, appScopeId: scopeId.parse(appScopeId), verticalSlug: 'meridian', name: `App ${appScopeId.slice(-4)}`,
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane, appAuth: auth,
        registerOidcClient: async () => ({ clientId: 'minted-id', clientSecret: 'minted-secret' }),
      });

    const appScope = ulid();
    const app = await install(appScope, cp(), {
      source: 'auth-server', issuer: 'https://auth-acme.global.substrat.run', issuerScopeId: issuerScope,
    });
    expect(app.status).toBe('active');
    // First the vertical learns its issuer, THEN the issuer learns the vertical's endpoints —
    // to the issuer's own scope, as the whole set, one per live hostname.
    expect(configured.map((c) => c.scopeId)).toEqual([appScope, issuerScope, issuerScope]);
    expect(configured[1]!.entries).toEqual([
      {
        key: `substrat:resources:${appScope}`,
        // Its API beside its MCP endpoint (#4395), each held at the issuer to the team's list.
        value: JSON.stringify([
          apiResourceOf('https://people-acme.global.substrat.run'),
          mcpResourceOf('https://people-acme.global.substrat.run'),
          apiResourceOf('https://people.acme.example'),
          mcpResourceOf('https://people.acme.example'),
        ]),
      },
    ]);
    // And its client's URIs, for the same live hostnames, under the client it just registered (#2904).
    expect(configured[2]!.entries).toEqual([
      {
        key: `substrat:redirects:${appScope}`,
        value: JSON.stringify({ clientId: 'minted-id', hostnames: ['people-acme.global.substrat.run', 'people.acme.example'] }),
      },
    ]);

    // Its machine client is settled after the identity, by the control plane, which picks the scopes and the issuer.
    expect(settled).toEqual([appScope]);

    // An EXTERNAL issuer is not ours to register anything at.
    configured.length = 0;
    const extScope = ulid();
    await install(extScope, cp(), { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid' });
    expect(configured.map((c) => c.scopeId)).toEqual([extScope]);

    // The login this install promised works whether or not the issuer heard about the MCP
    // endpoint, so an issuer that cannot be reached does not fail the install.
    configured.length = 0;
    const refusedScope = ulid();
    const refused = await install(refusedScope, cp({ refuseIssuer: true }), {
      source: 'auth-server', issuer: 'https://auth-acme.global.substrat.run', issuerScopeId: issuerScope,
    });
    expect(refused.status).toBe('active');
    expect(configured.map((c) => c.scopeId)).toEqual([refusedScope]);
  });

  it('deleting an app un-registers its MCP endpoint at its issuer, and a refusal does not stop the delete (#1619)', async () => {
    const acme = await bootstrap('acme-mcp-delete');
    const issuerScope = scopeId.parse(ulid());
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'meridian', name: 'People',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
    });
    const configured: Array<{ scopeId: string; entries: Array<{ key: string; value: string }> }> = [];
    const archived: string[] = [];
    const cp = (refuse = false) =>
      ({
        tenantId: acme.tenantId,
        scopeStatus: async () => ({ status: 'active' }),
        assertNothingBoundTo: async () => {},
        // Archived in the host too, as the control plane's archive is, so the twin below may install
        // the app again (#3625: an app has one home scope per tenant).
        archiveScope: async (sid: string) => {
          archived.push(sid);
          return host.admin.archiveScope(staff, acme.tenantId, scopeId.parse(sid));
        },
        unbindScopeHostnames: async () => {},
        configureInstance: async (sid: string, entries: Array<{ key: string; value: string }>) => {
          if (refuse) throw new Error('issuer unreachable');
          configured.push({ scopeId: sid, entries });
        },
        removeAppMachineClient: async (sid: string, issuer: string) => {
          if (refuse) throw new Error('issuer unreachable');
          removedMachine.push({ sid, issuer });
          return { removed: 'mc-1' };
        },
      }) as unknown as Parameters<typeof deprovisionApp>[1]['controlPlane'];
    const removedMachine: Array<{ sid: string; issuer: string }> = [];

    await deprovisionApp(host, { node: acme, appScopeId, controlPlane: cp(), mcpIssuerScopeId: issuerScope });
    expect(configured).toEqual([
      // Its resources, and the outside apps its team listed there (#4395).
      {
        scopeId: issuerScope,
        entries: [
          { key: `substrat:resources:${appScopeId}`, value: '' },
          { key: `substrat:outside-clients:${appScopeId}`, value: '' },
        ],
      },
      // Every delegation it gave is revoked (#3161).
      { scopeId: issuerScope, entries: [{ key: `substrat:delegations:${appScopeId}`, value: '' }] },
      // Its client's URIs come off too (#2904): the hostnames are about to be released.
      { scopeId: issuerScope, entries: [{ key: `substrat:redirects:${appScopeId}`, value: '' }] },
    ]);
    // And its machine client there (#3134).
    expect(removedMachine).toEqual([{ sid: appScopeId, issuer: issuerScope }]);
    expect(archived).toEqual([appScopeId]);

    // The twin: the issuer is down, and the app is still deleted.
    const second = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId: second, verticalSlug: 'meridian', name: 'People Two',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
    });
    await expect(
      deprovisionApp(host, { node: acme, appScopeId: second, controlPlane: cp(true), mcpIssuerScopeId: issuerScope }),
    ).resolves.toBeUndefined();
    expect(archived).toEqual([appScopeId, second]);
  });

  it('#426: install-form config is authored AND delivered with provisioning; the provision result is persisted', async () => {
    const acme = await bootstrap('acme-install-config');
    const appScope = scopeId.parse(ulid());
    const provisionCalls: Array<{ slug: string; config?: Record<string, string> }> = [];
    const cp = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      // The vertical honors `config` and answers non-secret first-run facts with its ack.
      provisionInstance: async (slug: string, input: { config?: Record<string, string> }) => {
        provisionCalls.push({ slug, ...(input.config ? { config: input.config } : {}) });
        return { result: { clientId: 'minted-client', migrationsApplied: '3' } };
      },
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      configureInstance: async () => {},
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];

    const app = await createApp(host, {
      node: acme, appScopeId: appScope, verticalSlug: 'meridian', name: 'Issuer',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: cp,
      appConfig: [
        { key: 'ADMIN_EMAIL', value: 'ops@acme.com', secret: false },
        { key: 'ADMIN_PASSWORD', value: 'chosen-by-installer', secret: true },
        { key: 'OPTIONAL_UNTOUCHED', value: '', secret: false },
      ],
    });

    // DELIVERED with provisioning — the instance is born configured (an issuer with an
    // admin), not live-but-unconfigured until an Env-tab save. Empty values don't ride.
    expect(provisionCalls).toHaveLength(1);
    expect(provisionCalls[0]!.config).toEqual({
      ADMIN_EMAIL: 'ops@acme.com',
      ADMIN_PASSWORD: 'chosen-by-installer',
    });

    // PERSISTED: the vertical's non-secret provision result lands on the app row instead
    // of dying with the 201 body (#426 half 2).
    expect(app.status).toBe('active');
    expect(JSON.parse(app.provision_result ?? '{}')).toEqual({
      clientId: 'minted-client',
      migrationsApplied: '3',
    });

    // AUTHORED: the same values are on the Env tab afterward, the secret masked-but-set —
    // what the user typed outlives the install request.
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const values = await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope });
    expect(values.find((v) => v.key === 'ADMIN_EMAIL')?.value).toBe('ops@acme.com');
    const pw = values.find((v) => v.key === 'ADMIN_PASSWORD')!;
    expect(pw.value).toBeNull();
    expect(pw.hasValue).toBe(true);
    expect(values.some((v) => v.key === 'OPTIONAL_UNTOUCHED')).toBe(false);
  });

  it('takes a setting removed while the install ran off the app once its provision has answered', async () => {
    const acme = await bootstrap('acme-install-removed');
    const appScope = scopeId.parse(ulid());
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const unconfigured: string[][] = [];
    const cp = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      // The Env tab removes THEME while the provision, which carries it, is in flight.
      provisionInstance: async () => {
        await dash.invoke('dashboard/delete-app-env', { appScopeId: appScope, key: 'THEME' });
        return {};
      },
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      configureInstance: async () => {},
      unconfigureInstance: async (_scope: string, keys: string[]) => {
        unconfigured.push(keys);
        return { removed: keys };
      },
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];

    const app = await createApp(host, {
      node: acme, appScopeId: appScope, verticalSlug: 'meridian', name: 'Install',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: cp,
      appConfig: [{ key: 'THEME', value: 'dark', secret: false }, { key: 'REGION', value: 'north', secret: false }],
    });
    expect(app.status).toBe('active');
    expect(unconfigured).toEqual([['THEME']]);
  });

  describe('#3723: the owner seat is reserved for the installer\'s address', () => {
    const planeAnswering = (tenantId: Awaited<ReturnType<typeof bootstrap>>['tenantId'], answer: (input: { ownerEmail?: string }) => Promise<unknown>) => {
      const calls: Array<{ ownerEmail?: string }> = [];
      const cp = {
        tenantId,
        ensureTenant: async () => {},
        grantEntitlement: async () => {},
        provisionScope: async () => {},
        provisionInstance: (_slug: string, input: { ownerEmail?: string }) => {
          calls.push({ ...(input.ownerEmail ? { ownerEmail: input.ownerEmail } : {}) });
          return answer(input);
        },
        activateScope: async () => {},
        listChannels: async () => [],
        bindHostname: async () => {},
        setHostnameStatus: async () => {},
        configureInstance: async () => {},
      } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
      return { cp, calls };
    };

    it('sends the address once, to a vertical that reserves the seat', async () => {
      const acme = await bootstrap('acme-owner-address');
      const { cp, calls } = planeAnswering(acme.tenantId, async () => ({ ownerAddressReserved: true }));
      const app = await createApp(host, {
        node: acme, appScopeId: scopeId.parse(ulid()), verticalSlug: 'meridian', name: 'Reserved',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: cp, ownerEmail: 'installer@acme.com',
      });
      expect(calls).toEqual([{ ownerEmail: 'installer@acme.com' }]);
      expect(app.status).toBe('active');
    });

    it('falls back to the first-sign-in window when the vertical cannot reserve (501), and fails on anything else', async () => {
      const acme = await bootstrap('acme-owner-window');
      const { cp, calls } = planeAnswering(acme.tenantId, (input) =>
        input.ownerEmail ? Promise.reject(new ControlPlaneError(501, 'cannot reserve')) : Promise.resolve({}),
      );
      const app = await createApp(host, {
        node: acme, appScopeId: scopeId.parse(ulid()), verticalSlug: 'meridian', name: 'Window',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: cp, ownerEmail: 'installer@acme.com',
      });
      expect(calls).toEqual([{ ownerEmail: 'installer@acme.com' }, {}]);
      expect(app.status).toBe('active');

      const refused = planeAnswering(acme.tenantId, () => Promise.reject(new ControlPlaneError(403, 'secrets differ')));
      await expect(
        createApp(host, {
          node: acme, appScopeId: scopeId.parse(ulid()), verticalSlug: 'meridian', name: 'Refused',
          appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
          controlPlane: refused.cp, ownerEmail: 'installer@acme.com',
        }),
      ).rejects.toThrow('secrets differ');
      expect(refused.calls).toHaveLength(1);
    });
  });

  it('#426: the authored config survives a FAILED install — what the user typed is not lost with the request', async () => {
    const acme = await bootstrap('acme-config-failed');
    const appScope = scopeId.parse(ulid());
    const failingCp = {
      tenantId: acme.tenantId,
      ensureTenant: () => Promise.reject(new Error('boom')),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await expect(
      createApp(host, {
        node: acme, appScopeId: appScope, verticalSlug: 'meridian', name: 'Broken',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: failingCp,
        appConfig: [{ key: 'ADMIN_EMAIL', value: 'ops@acme.com', secret: false }],
      }),
    ).rejects.toThrow('boom');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const values = await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope });
    expect(values.find((v) => v.key === 'ADMIN_EMAIL')?.value).toBe('ops@acme.com');
  });

  it('#427: capability declarations ride the registry and drive issuer-provider resolution', async () => {
    // `requires` rides the registry ROW (declared by a pushed vertical's manifest — the
    // builtin meridian that used to carry it is retired, #389), so install-time binding
    // reads the row, not a hardcoded slug list.
    await host.admin.registerVertical(staff, {
      slug: 'acme/hr',
      name: 'Acme HR',
      source: 'cli',
      listed: true,
      requires: ['oidc-issuer'],
    });
    const verticals = await host.admin.listVerticals(staff);
    expect(verticals.find((v) => v.slug === 'acme/hr')?.requires).toEqual(['oidc-issuer']);
    // ...and availableCatalog forwards both capability lists to the install UI.
    const listing = availableCatalog(verticals, { tenantId: null });
    expect(listing.find((v) => v.slug === 'acme/hr')?.requires).toEqual(['oidc-issuer']);

    // Provider resolution is capability-driven: a vertical DECLARING provides:['oidc-issuer']
    // counts (whatever its slug), the legacy literal 'auth-server' is grandfathered
    // (registry rows pushed before `provides` existed), and a non-provider never appears.
    await host.admin.registerVertical(staff, {
      slug: 'acme/idp',
      name: 'Acme IdP',
      source: 'cli',
      provides: ['oidc-issuer'],
      listed: true,
    });
    const slugs = oidcIssuerProviderSlugs(await host.admin.listVerticals(staff), [
      { slug: 'remote/issuer', provides: ['oidc-issuer'] },
      { slug: 'remote/plain' },
    ]);
    expect(slugs.has('acme/idp')).toBe(true);
    expect(slugs.has('auth-server')).toBe(true);
    expect(slugs.has('remote/issuer')).toBe(true);
    expect(slugs.has('remote/plain')).toBe(false);
    expect(slugs.has('meridian')).toBe(false); // requiring is not providing
  });

  it('#391: a cold-start 502 on the identity delivery is retried; persistent failure names the transient; a 501 never retries', async () => {
    const acme = await bootstrap('acme-cold-start');
    const appAuth = { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid', clientSecret: 'cs' } as const;
    const base = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
    };
    const cpWith = (configureInstance: () => Promise<void>) =>
      ({ ...base, configureInstance }) as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const coldStart = () =>
      Promise.reject(new ControlPlaneError(502, 'vertical unreachable during configure: Worker threw exception'));

    // The just-provisioned instance answers on the THIRD attempt — inside the cold-start
    // window the bounded retry exists for. The install converges instead of failing.
    let attempts = 0;
    const wakingScope = scopeId.parse(ulid());
    const app = await createApp(host, {
      node: acme, appScopeId: wakingScope, verticalSlug: 'meridian', name: 'Waking',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: cpWith(() => (++attempts < 3 ? coldStart() : Promise.resolve())),
      appAuth, configureRetryDelaysMs: [0, 0],
    });
    expect(app.status).toBe('active');
    expect(attempts).toBe(3);

    // Never-answers: the app fails, and the reason names the transient + the recovery —
    // not the generic 'internal error' this issue was filed about.
    const deadScope = scopeId.parse(ulid());
    await expect(
      createApp(host, {
        node: acme, appScopeId: deadScope, verticalSlug: 'meridian', name: 'Dead',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: cpWith(coldStart), appAuth, configureRetryDelaysMs: [0],
      }),
    ).rejects.toThrow(/deployment did not answer .*Worker threw exception.*install it again/s);
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const rows = await allApps(dash);
    expect(rows.find((a) => a.app_scope_id === deadScope)?.status).toBe('failed');

    // An honest 501 refusal (no live-config support) is NOT retried — retrying a
    // refusal only delays the real message.
    let refusals = 0;
    const refusedScope = scopeId.parse(ulid());
    await expect(
      createApp(host, {
        node: acme, appScopeId: refusedScope, verticalSlug: 'meridian', name: 'Refused',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: cpWith(() => {
          refusals++;
          return Promise.reject(new ControlPlaneError(501, 'no live-config support'));
        }),
        appAuth, configureRetryDelaysMs: [0, 0],
      }),
    ).rejects.toThrow(/cannot receive auth settings/);
    expect(refusals).toBe(1);
  });

  it('authors the Identity choice at install so Settings can read and update it — secret redacted, blank keeps it', async () => {
    const acme = await bootstrap('acme-auth-visible');
    const cp = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      configureInstance: async () => {},
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const appScope = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId: appScope, verticalSlug: 'meridian', name: 'People',
      appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
      controlPlane: cp,
      appAuth: { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid', clientSecret: 'super-secret' },
    });
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // Visible afterwards, with the secret REDACTED (write-only) — the install-time gap
    // this closes: delivery alone left the issuer invisible everywhere but in the app.
    type AuthView = { issuer: string; clientId: string; hasClientSecret: boolean } | null;
    const view = (await dash.invoke('dashboard/get-app-auth', { appScopeId: appScope })) as AuthView;
    expect(view).toMatchObject({ issuer: 'https://auth.example.com', clientId: 'cid', hasClientSecret: true });
    expect(JSON.stringify(view)).not.toContain('super-secret');

    // The reserved `substrat:auth` row never leaks into the Env tab's list.
    expect(await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope })).toEqual([]);

    // An update WITHOUT a clientSecret keeps the stored one (the form can change the
    // issuer without re-typing a secret it never received back) — the returned merged
    // config is what a caller delivers to the running scope.
    const merged = await dash.invoke('dashboard/set-app-auth', {
      appScopeId: appScope,
      config: { mode: 'oidc', issuer: 'https://other.example.com', clientId: 'cid2' },
    });
    expect(merged).toEqual({
      mode: 'oidc', issuer: 'https://other.example.com', clientId: 'cid2', clientSecret: 'super-secret',
    });
    const after = (await dash.invoke('dashboard/get-app-auth', { appScopeId: appScope })) as AuthView;
    expect(after).toMatchObject({ issuer: 'https://other.example.com', clientId: 'cid2', hasClientSecret: true });
  });

  it("a 501 delivery failure fails with an ACTIONABLE reason, not just the deployment's status line", async () => {
    const acme = await bootstrap('acme-501');
    const failScope = scopeId.parse(ulid());
    const cp = {
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      // The sesamy-crm shape: a vertical with no /internal/configure route answers 501.
      configureInstance: () => Promise.reject(new ControlPlaneError(501, 'sesamy-crm has no live-config support')),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await expect(
      createApp(host, {
        node: acme, appScopeId: failScope, verticalSlug: 'meridian', name: 'CRM',
        appEntitlements: ['absence'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: cp,
        appAuth: { source: 'external', issuer: 'https://auth.example.com', clientId: 'cid' },
      }),
    ).rejects.toThrow(/identity setup failed/);
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId: failScope });
    const detail = events.find((e) => e.kind === 'failed')?.detail ?? '';
    // The Activity trail carries what happened AND what to do next.
    expect(detail).toContain('no live-config support');
    expect(detail).toContain('Builtin');
    expect(detail).toContain('/internal/configure');
  });

  it.each(['auth-server', 'acme/auth-server'])('keeps %s settings sealed through retry and resume until confirmed', async (verticalSlug) => {
    const node = await bootstrap('issuer-retry');
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const scope = scopeId.parse(ulid());
    const installBox = webCryptoSecretBox('test', crypto.getRandomValues(new Uint8Array(32)));
    const config = { ADMIN_EMAIL: 'admin@acme.test', ADMIN_PASSWORD: 'initial-credentials', ALLOW_SIGNUP: 'true' };
    const seen: unknown[] = [];
    const cp = {
      tenantId: node.tenantId,
      ensureTenant: async () => {}, grantEntitlement: async () => {}, provisionScope: async () => {},
      assertNothingBoundTo: async () => {}, activateScope: async () => {}, listChannels: async () => [],
      bindHostname: async () => {}, setHostnameStatus: async () => {},
      // The failed attempt's scope, as a directory that holds none answers it: nothing to archive.
      scopeStatus: async () => null,
      scopeRecord: async () => null,
      provisionInstance: async (_slug: string, input: { config: unknown }) => {
        seen.push(input.config);
        if (seen.length === 4 || seen.length === 7) return {};
        return { result: { administratorReady: [1, 5].includes(seen.length) ? 'false' : 'true' } };
      },
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const common = { node, verticalSlug, issuer: true, name: 'Issuer', controlPlane: cp, installBox };
    await expect(createApp(host, { ...common, appScopeId: scope,
      appConfig: Object.entries(config).map(([key, value]) => ({ key, value, secret: key === 'ADMIN_PASSWORD' })),
    })).rejects.toThrow('did not confirm');
    expect((await allApps(dash))[0]?.status).toBe('failed');
    const pending = (appScopeId: string) => dash.invoke<{ sealed: string | null }>('dashboard/pending-install', { appScopeId });
    const { sealed } = await pending(scope);
    expect(sealed).toBeTruthy();
    expect(sealed).not.toContain(config.ADMIN_PASSWORD);
    expect((await walkAll(dash, 'dashboard/list-app-env', { appScopeId: scope })).map((entry) => entry.key)).toEqual(['ADMIN_EMAIL', 'ALLOW_SIGNUP']);
    await dash.invoke('dashboard/set-app-env', {
      appScopeId: scope, modelKeys: [], entries: [{ key: 'ALLOW_SIGNUP', value: 'false' }],
    });
    const fresh = scopeId.parse(ulid());
    expect((await retryApp(host, { ...common, failedScopeId: scope, newScopeId: fresh })).status).toBe('active');
    expect((await pending(scope)).sealed).toBeNull();
    expect((await pending(fresh)).sealed).toBeNull();

    const stuck = scopeId.parse(ulid());
    const saved = JSON.parse(await installBox.open(JSON.parse(sealed!)));
    const sealedInstall = JSON.stringify(await installBox.seal(JSON.stringify({ ...saved, scope: stuck })));
    await dash.invoke('dashboard/provision-app', { appScopeId: stuck, verticalSlug, name: common.name, sealedInstall });
    expect((await resumeApp(host, { ...common, appScopeId: stuck })).status).toBe('active');
    expect((await pending(stuck)).sealed).toBeNull();
    expect(seen).toEqual([config, { ...config, ALLOW_SIGNUP: 'false' }, undefined]);

    const older = scopeId.parse(ulid());
    await expect(createApp(host, { ...common, appScopeId: older,
      appConfig: Object.entries(config).map(([key, value]) => ({ key, value, secret: key === 'ADMIN_PASSWORD' })),
    })).rejects.toThrow('Update the issuer');
    expect((await allApps(dash)).find((a) => a.app_scope_id === older)?.status).toBe('provisioning');
    await dash.invoke('dashboard/delete-app-env', { appScopeId: older, key: 'ALLOW_SIGNUP' });
    expect((await resumeApp(host, { ...common, appScopeId: older })).status).toBe('active');
    expect(seen.slice(3)).toEqual([config, undefined, { ADMIN_EMAIL: config.ADMIN_EMAIL, ADMIN_PASSWORD: config.ADMIN_PASSWORD }]);

    const unrelated = scopeId.parse(ulid());
    expect((await createApp(host, { ...common, issuer: false, verticalSlug: 'other/auth-server', appScopeId: unrelated })).status).toBe('active');
  });

  it('retrying a failed app tears down the failed attempt and provisions a fresh, active one', async () => {
    const acme = await bootstrap('acme-retry');
    const failScopeId = scopeId.parse(ulid());
    // First attempt fails at the very first control-plane call → row is `failed`.
    const failingCp = {
      tenantId: acme.tenantId,
      ensureTenant: () => Promise.reject(new Error('boom')),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await expect(
      createApp(host, {
        node: acme,
        appScopeId: failScopeId,
        verticalSlug: 'meridian',
        name: 'People',
        appEntitlements: ['absence', 'protocol'],
        appOwnerGrants: [ABSENCE_PERM.configure] as PermissionKey[],
        controlPlane: failingCp,
      }),
    ).rejects.toThrow('boom');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    expect((await allApps(dash)).find((a) => a.app_scope_id === failScopeId)?.status).toBe('failed');

    // Retry (embedded — no failing plane) → a fresh, active app; the failed row is gone.
    const retried = await retryApp(host, {
      node: acme,
      failedScopeId: failScopeId,
      newScopeId: scopeId.parse(ulid()),
      verticalSlug: 'meridian',
      name: 'People',
      appEntitlements: ['absence', 'protocol'],
      appOwnerGrants: [ABSENCE_PERM.configure, ABSENCE_PERM.read, ABSENCE_PERM.approve] as PermissionKey[],
    });
    expect(retried.status).toBe('active');
    expect(retried.vertical_slug).toBe('meridian');

    const apps = await allApps(dash);
    // Only the fresh app is listed (the failed one soft-deleted on retry), and it's active.
    expect(apps).toHaveLength(1);
    expect(apps[0]!.app_scope_id).toBe(retried.app_scope_id);
    expect(apps[0]!.status).toBe('active');

    // ...and the fresh scope is LIVE — a real app op resolves for the owner.
    const appScope = await host.getScope(acme.principal, acme.tenantId, scopeId.parse(retried.app_scope_id));
    await appScope.invoke('absence/configure-leave-type', { key: 'vacation' });
    // `absence/list-leave-types` pages (#811/#891): the kernel-side shape is `Page<T>`.
    expect((await appScope.invoke<Page<unknown>>('absence/list-leave-types', {})).entries).toHaveLength(1);
  });

  it('records the install as durable steps (#424): each stage done, in sequence order', async () => {
    const acme = await bootstrap('acme-steps');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Stepped',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const steps = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    // Embedded mode has no vertical round-trip ('provision') and no issuer choice
    // ('identity') — those steps never ran, so they honestly have no row.
    expect(steps.map((s) => s.step)).toEqual(['directory', 'activate', 'hostname']);
    expect(steps.every((s) => s.status === 'done' && s.attempts === 1 && s.last_error === null)).toBe(true);
  });

  it("binds a dependent to its master as the install's last step, with the master the person chose, and an unbound one still installs (K-63)", async () => {
    const acme = await bootstrap('acme-people-step');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const master = scopeId.parse(ulid());
    const stubCp = (binding: PeopleMasterBinding | Error, asked: Array<[string, string | undefined]>) => ({
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      bindPeopleMaster: async (s: string, chosen?: string) => {
        asked.push([s, chosen]);
        if (binding instanceof Error) throw binding;
        return binding;
      },
    }) as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const refusedChoice = new ControlPlaneError(409, "the chosen install is not a live install of 'todo'");
    const cases: Array<[PeopleMasterBinding | Error, ScopeId | undefined, { status: string; error: RegExp | null } | null]> = [
      [{ outcome: 'bound', master: 'todo', targetScopeId: master, changed: true }, undefined, { status: 'done', error: null }],
      // The person chose among several: the choice reaches the control plane, and its refusal is the step's.
      [{ outcome: 'bound', master: 'todo', targetScopeId: master, changed: true }, master, { status: 'done', error: null }],
      [refusedChoice, master, { status: 'failed', error: /not a live install of 'todo'/ }],
      [{ outcome: 'not-installed', master: 'todo' }, undefined, { status: 'failed', error: /takes its people from 'todo', which this team has not installed/ }],
      [{ outcome: 'no-master' }, undefined, null],
    ];
    const stepOf = async (appScopeId: ScopeId) =>
      (await walkAll(dash, 'dashboard/install-steps', { appScopeId })).find((s) => s.step === 'people');
    for (const [binding, chosen, expected] of cases) {
      const appScopeId = scopeId.parse(ulid());
      const asked: Array<[string, string | undefined]> = [];
      const app = await createApp(host, {
        node: acme, appScopeId, verticalSlug: 'meridian', name: `People ${appScopeId}`,
        appEntitlements: ['absence'], appOwnerGrants: [], controlPlane: stubCp(binding, asked),
        ...(chosen ? { peopleMaster: chosen } : {}),
      });
      expect(app.status).toBe('active');
      expect(asked).toEqual([[appScopeId, chosen]]);
      const row = await stepOf(appScopeId);
      if (expected === null) expect(row).toBeUndefined();
      else expect({ status: row?.status, error: row?.last_error ?? null }).toEqual({
        status: expected.status, error: expected.error ? expect.stringMatching(expected.error) : null,
      });
    }

    // A resume asks the same question: the choice made there reaches the control plane too.
    const stuck = scopeId.parse(ulid());
    await dash.invoke('dashboard/provision-app', { appScopeId: stuck, verticalSlug: 'meridian', name: 'People stuck' });
    const asked: Array<[string, string | undefined]> = [];
    const resumed = await resumeApp(host, {
      node: acme, appScopeId: stuck, verticalSlug: 'meridian', name: 'People stuck', appEntitlements: ['absence'],
      appOwnerGrants: [], controlPlane: stubCp({ outcome: 'bound', master: 'todo', targetScopeId: master, changed: true }, asked),
      peopleMaster: master,
    });
    expect(resumed.status).toBe('active');
    expect(asked).toEqual([[stuck, master]]);
    expect((await stepOf(stuck))?.status).toBe('done');
  });

  it("binds an app's contract uses as the install's last step, with the person's choice, and a refused one still installs (app-contracts §6)", async () => {
    const acme = await bootstrap('acme-contracts-step');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const offering = scopeId.parse(ulid());
    type Answer = Awaited<ReturnType<TenantNarrowedControlPlane['bindContracts']>>;
    const stubCp = (answer: Answer | Error, asked: Array<[string, unknown]>) => ({
      tenantId: acme.tenantId,
      ensureTenant: async () => {},
      grantEntitlement: async () => {},
      provisionScope: async () => {},
      provisionInstance: async () => {},
      activateScope: async () => {},
      listChannels: async () => [],
      bindHostname: async () => {},
      setHostnameStatus: async () => {},
      bindPeopleMaster: async () => ({ outcome: 'no-master' }),
      bindContracts: async (s: string, choice?: unknown) => {
        asked.push([s, choice]);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    }) as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    const bound: Answer = { outcome: 'bound', bindings: [{ app: 'shelf', targetScopeId: offering, contracts: ['@substrat/identity.person@1'], written: null }] };
    const cases: Array<[Answer | Error, { host: string } | undefined, { status: string; error: RegExp | null } | null]> = [
      [bound, { host: offering }, { status: 'done', error: null }],
      // Refused at the step (something moved since the install route judged it): recorded, and the app still installs.
      [new ControlPlaneError(409, 'binding_held: this app is already bound to another install'), undefined, { status: 'failed', error: /binding_held/ }],
      // The offering install stopped being active between the plan and the write.
      [new ControlPlaneError(409, `binding_unavailable: shelf (${offering}): target is not a live primary instance`), undefined, { status: 'failed', error: /binding_unavailable/ }],
      [{ outcome: 'no-uses', bindings: [] }, undefined, null],
      // A control plane without the route binds nothing, which says nothing about the app.
      [new ControlPlaneError(404, 'not found'), undefined, null],
    ];
    const stepOf = async (appScopeId: ScopeId) =>
      (await walkAll(dash, 'dashboard/install-steps', { appScopeId })).find((s) => s.step === 'contracts');
    for (const [answer, choice, expected] of cases) {
      const appScopeId = scopeId.parse(ulid());
      const asked: Array<[string, unknown]> = [];
      const app = await createApp(host, {
        node: acme, appScopeId, verticalSlug: 'meridian', name: `Contracts ${appScopeId}`,
        appEntitlements: ['absence'], appOwnerGrants: [], controlPlane: stubCp(answer, asked),
        ...(choice ? { contracts: choice } : {}),
      });
      expect(app.status).toBe('active');
      expect(asked).toEqual([[appScopeId, choice]]);
      const row = await stepOf(appScopeId);
      if (expected === null) expect(row).toBeUndefined();
      else expect({ status: row?.status, error: row?.last_error ?? null }).toEqual({
        status: expected.status, error: expected.error ? expect.stringMatching(expected.error) : null,
      });
    }

    // A resume binds too, with the choice made there.
    const stuck = scopeId.parse(ulid());
    await dash.invoke('dashboard/provision-app', { appScopeId: stuck, verticalSlug: 'meridian', name: 'Contracts stuck' });
    const asked: Array<[string, unknown]> = [];
    const resumed = await resumeApp(host, {
      node: acme, appScopeId: stuck, verticalSlug: 'meridian', name: 'Contracts stuck', appEntitlements: ['absence'],
      appOwnerGrants: [], controlPlane: stubCp(bound, asked), contracts: { host: offering },
    });
    expect(resumed.status).toBe('active');
    expect(asked).toEqual([[stuck, { host: offering }]]);
    expect((await stepOf(stuck))?.status).toBe('done');
  });

  it('re-running a step bumps attempts on ITS OWN row and keeps a failure verbatim until it settles', async () => {
    const acme = await bootstrap('acme-step-attempts');
    const appScopeId = scopeId.parse(ulid());
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'protocol', name: 'S' });

    const record = (status: string, error?: string) =>
      dash.invoke('dashboard/record-install-step', { appScopeId, step: 'provision', seq: 1, status, ...(error ? { error } : {}) });
    await record('running');
    await record('failed', 'vertical refused provisioning: 503 no tenant store attached');
    let [row] = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    // The downstream error survives VERBATIM — the diagnosis the toast used to swallow.
    expect(row).toMatchObject({ status: 'failed', attempts: 1, last_error: 'vertical refused provisioning: 503 no tenant store attached' });

    // Resume re-enters the same step: back to running (attempts 2, error cleared), then done.
    await record('running');
    [row] = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    expect(row).toMatchObject({ status: 'running', attempts: 2, last_error: null });
    await record('done');
    [row] = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    expect(row).toMatchObject({ status: 'done', attempts: 2, last_error: null });
  });

  it('resuming an app stuck at provisioning converges it to active, in place (#424 case 4)', async () => {
    const acme = await bootstrap('acme-resume');
    const appScopeId = scopeId.parse(ulid());
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // The stuck state: the row landed (createApp step 1) and the platform effect got
    // PARTWAY — the directory scope exists but was never activated, and mark-app-active
    // never ran (the worker died mid-sequence). The dashboard renders an eternal spinner.
    await dash.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'protocol', name: 'Stuck' });
    await host.provisionScope(staff, { tenantId: acme.tenantId, scopeId: appScopeId, jurisdiction: 'global', vertical: 'protocol' });
    expect((await allApps(dash)).find((a) => a.app_scope_id === appScopeId)?.status).toBe('provisioning');

    // Resume re-runs the idempotent tail against the SAME scope → active, with a hostname.
    const resumed = await resumeApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Stuck',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(resumed.status).toBe('active');
    expect(resumed.app_scope_id).toBe(appScopeId); // in place — never a fresh scope
    expect(resumed.hostname).toBe('stuck.global.substrat.run');

    // The scope is LIVE for the owner (activation + grants really happened)...
    const appScope = await host.getScope(acme.principal, acme.tenantId, appScopeId);
    await appScope.invoke('protocol/define-template', {
      key: 'w',
      title: 'W',
      content: { kind: 'document', documentType: 'w', hashRecipe: 'sha256' },
    });

    // ...and the Activity trail shows the resume between created and active.
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId });
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['created', 'resumed', 'active']));

    // The durable step record (#424) converged with it — every step the resume ran is done.
    const steps = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    expect(steps.map((s) => s.step)).toEqual(['directory', 'activate', 'hostname']);
    expect(steps.every((s) => s.status === 'done')).toBe(true);

    // Only a stuck row resumes: the now-active app refuses a second resume.
    await expect(
      resumeApp(host, { node: acme, appScopeId, verticalSlug: 'protocol', name: 'Stuck' }),
    ).rejects.toThrow(/only an app stuck at 'provisioning'/);
  });

  it('a resume that still cannot come up marks the row failed with the real error (unlocking Retry)', async () => {
    const acme = await bootstrap('acme-resume-fail');
    const appScopeId = scopeId.parse(ulid());
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'protocol', name: 'StillStuck' });

    const failingCp = {
      tenantId: acme.tenantId,
      ensureTenant: () => Promise.reject(new Error('plane down')),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await expect(
      resumeApp(host, { node: acme, appScopeId, verticalSlug: 'protocol', name: 'StillStuck', controlPlane: failingCp }),
    ).rejects.toThrow('plane down');

    const row = (await allApps(dash)).find((a) => a.app_scope_id === appScopeId);
    expect(row?.status).toBe('failed');
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId });
    expect(events.some((e) => e.kind === 'failed' && e.detail === 'plane down')).toBe(true);

    // The step record names WHERE it died, with the downstream error verbatim (#424).
    const steps = await walkAll(dash, 'dashboard/install-steps', { appScopeId });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ step: 'directory', status: 'failed', last_error: 'plane down' });
  });

  it('deleting an app deprovisions its scope and drops it from the list (record retained)', async () => {
    const acme = await bootstrap('acme-del');
    const appScopeId = scopeId.parse(ulid());
    const app = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Temp',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(app.status).toBe('active');

    await deprovisionApp(host, { node: acme, appScopeId });

    // Dropped from the account's app list (soft-deleted)...
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    expect(await allApps(dash)).toHaveLength(0);

    // ...and the scope is ARCHIVED — getScope fails closed, so the app is offline.
    await expect(host.getScope(acme.principal, acme.tenantId, appScopeId)).rejects.toThrow();

    // ...and EVERY hostname of the scope is UNBOUND — a deleted app leaves no row
    // behind on the Domains page, not a `failed` relic the sweep could resurrect.
    expect(await host.admin.listHostnames(staff, { scopeId: appScopeId })).toHaveLength(0);

    // ...and the slug is RECLAIMED: a new app can take the same name (the deleted
    // scope no longer holds it). Provisioning a fresh scope with slug 'temp' succeeds.
    const reScopeId = scopeId.parse(ulid());
    const reApp = await createApp(host, {
      node: acme,
      appScopeId: reScopeId,
      verticalSlug: 'protocol',
      name: 'Temp',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(reApp.status).toBe('active');
    expect(reApp.hostname).toBe('temp.global.substrat.run');
  });

  it('deleting an app wipes its scope and every copy forked from it; the name is free again', async () => {
    const acme = await bootstrap('acme-wipe');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Wiped',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const expiring = await snapshotApp(host, { node: acme, appScopeId, ttlDays: 7 });
    const pinned = await snapshotApp(host, { node: acme, appScopeId });

    await deleteApp(host, { node: acme, appScopeId });

    // The copies are gone outright, row and bytes; the scope is a reaped tombstone.
    for (const fork of [expiring, pinned]) {
      expect(await host.admin.getScopeRecord(staff, acme.tenantId, scopeId.parse(fork.id))).toBeUndefined();
    }
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))!.status).toBe('reaped');
    const again = await createApp(host, {
      node: acme, appScopeId: scopeId.parse(ulid()), verticalSlug: 'protocol', name: 'Wiped',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(again.hostname).toBe('wiped.global.substrat.run');
  });

  it('connected, the delete releases the names before it wipes, deletes the copies, then reaps with the backup', async () => {
    const acme = await bootstrap('acme-wipe-cp');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Remote',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const calls: string[] = [];
    let status = 'active';
    let forks = [ulid(), ulid()];
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status }),
      assertNothingBoundTo: async () => {},
      archiveScope: async (sid: string) => { calls.push(`archive ${sid}`); status = 'archived'; return { released: ['oldest.example.com'] }; },
      unbindScopeHostnames: async (sid: string) => void calls.push(`unbind ${sid}`),
      listSnapshots: async () => forks.map((id) => ({ id })),
      // #5537: the first copy and the app's own reap answer that some stored data stayed behind.
      deleteSnapshot: async (sid: string) => { calls.push(`delete ${sid}`); forks = forks.filter((f) => f !== sid); return { storageStranded: forks.length === 1 }; },
      reapScope: async (sid: string) => { calls.push(`reap ${sid}`); status = 'reaped'; return { storageStranded: true }; },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];

    const [first, second] = forks;
    let dataLeft = 0;
    const released: string[] = [];
    await deleteApp(host, { node: acme, appScopeId, controlPlane: cp, onReleased: (names) => released.push(...names) }, () => void dataLeft++);
    // #5796: what the archive itself answered, not what a dialog was told before.
    expect(released).toEqual(['oldest.example.com']);
    expect(calls).toEqual([`archive ${appScopeId}`, `unbind ${appScopeId}`, `delete ${first}`, `delete ${second}`, `reap ${appScopeId}`]);
    expect(dataLeft).toBe(2);

    // A second delete wipes nothing: the copies are gone and the scope is already a tombstone.
    calls.length = 0;
    await deleteApp(host, { node: acme, appScopeId, controlPlane: cp });
    // (the names are released again before the record goes, as a delete that raced a list load needs)
    expect(calls).toEqual([`unbind ${appScopeId}`, `unbind ${appScopeId}`]);
  });

  it('an app too large to copy in one request goes offline, is copied by the plane, and is deleted by a second Delete: the record and the names go only after the wipe', async () => {
    const acme = await bootstrap('acme-too-large');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Large',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const calls: string[] = [];
    let status = 'active';
    let copyWhole = false;
    let named = true;
    let forks = true;
    let forkFails = false;
    const forkId = ulid();
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status }),
      listVerticals: async () => [],
      assertNothingBoundTo: async () => {},
      archiveScope: async (_sid: string, opts?: { backup?: boolean }) => {
        calls.push(opts?.backup ? 'archive+copy' : 'archive');
        if (opts?.backup) throw new ControlPlaneError(409, 'over the budget', undefined, { body: JSON.stringify({ reason: 'backup_too_large' }) });
        status = 'archived';
        return { released: [] };
      },
      unbindScopeHostnames: async () => { calls.push('unbind'); named = false; },
      listSnapshots: async () => (forks ? [{ id: forkId }] : []),
      deleteSnapshot: async () => {
        calls.push('delete-fork');
        if (forkFails) throw new ControlPlaneError(503, 'down');
        forks = false;
      },
      reapScopeAsJob: async () => {
        calls.push('reap-job');
        if (!copyWhole) return { copying: true };
        if (named) {
          throw new ControlPlaneError(409, 'names bound', undefined, { body: JSON.stringify({ reason: 'names_bound' }) });
        }
        status = 'reaped';
        return { copying: false, storageStranded: true };
      },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];
    const listed = async () => (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).length;

    // First Delete: offline at once, copy started, nothing deleted, still listed, names still bound.
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toMatch(/Press Delete again when the copy is whole.*nothing is deleted/s);
    expect(calls).toEqual(['archive+copy', 'archive', 'reap-job']);
    expect(await listed()).toBe(1);

    // Pressed again while it copies: the same answer, still nothing deleted.
    calls.length = 0;
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toMatch(/Press Delete again/);
    expect(calls).toEqual(['reap-job']);
    expect(await listed()).toBe(1);

    // The copy is whole but a name still resolves: the record and the names go, then the wipe is asked again.
    copyWhole = true;
    calls.length = 0;
    let dataLeft = 0;
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp }, () => void dataLeft++)).toBeNull();
    // #5537: the copy job's wipe said some stored data stayed behind.
    expect(dataLeft).toBe(1);
    // The app's forks are its own recovery copies: they go only after the wipe, never while it is copied.
    expect(calls).toEqual(['reap-job', 'unbind', 'reap-job', 'delete-fork', 'unbind']);
    expect(await listed()).toBe(0);
  });

  it('a snapshot copy that will not go after the wipe is said as it is, the record stays, and the next Delete finishes it', async () => {
    const acme = await bootstrap('acme-fork-fails');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Forked',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    let status = 'archived';
    let named = true;
    let forks = true;
    let forkFails = true;
    const unbinds: string[] = [];
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status }),
      listVerticals: async () => [],
      assertNothingBoundTo: async () => {},
      unbindScopeHostnames: async () => {
        // The record is marked before any name goes, and is still there at every unbind, the last included.
        const row = (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).find((a) => a.app_scope_id === appScopeId);
        unbinds.push(row ? `${row.status}/${row.provision_result}` : 'no record');
        named = false;
      },
      listSnapshots: async () => (forks ? [{ id: ulid() }] : []),
      deleteSnapshot: async () => {
        if (forkFails) throw new ControlPlaneError(503, 'down');
        forks = false;
      },
      reapScopeAsJob: async () => {
        if (named) throw new ControlPlaneError(409, 'names bound', undefined, { body: JSON.stringify({ reason: 'names_bound' }) });
        status = 'reaped';
        return { copying: false };
      },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];
    const listed = async () => (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).length;
    const said = /data are deleted.*snapshot copy.*Press Delete again/s;

    // The names_bound path: the wipe landed, a copy did not go, and the app is still listed.
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toMatch(said);
    expect([status, await listed(), forks]).toEqual(['reaped', 1, true]);
    const row = (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).find((a) => a.app_scope_id === appScopeId);
    expect([row?.status, row?.provision_result]).toEqual(['failed', 'delete_unfinished']);
    // The repeat of a wiped app fails the same way and keeps the record.
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toMatch(said);
    expect([await listed(), forks]).toEqual([1, true]);
    // Once it goes, so does the record.
    forkFails = false;
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toBeNull();
    expect([await listed(), forks]).toEqual([0, false]);
    // Every release of the names saw the marked record, and the registrations were cleared again with the record still there.
    expect(unbinds.length).toBeGreaterThanOrEqual(3);
    expect(unbinds.every((u) => u === 'failed/delete_unfinished')).toBe(true);
  });

  it('an offline app with no name left bound, whose copy fails to go after the wipe, is marked and finished by the next Delete', async () => {
    const acme = await bootstrap('acme-no-names');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Bare',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    let status = 'archived';
    let forks = true;
    let forkFails = true;
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status }),
      listVerticals: async () => [],
      assertNothingBoundTo: async () => {},
      unbindScopeHostnames: async () => {},
      listSnapshots: async () => (forks ? [{ id: ulid() }] : []),
      deleteSnapshot: async () => {
        if (forkFails) throw new ControlPlaneError(503, 'down');
        forks = false;
      },
      reapScopeAsJob: async () => { status = 'reaped'; return { copying: false }; },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];
    const row = async () => (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).find((a) => a.app_scope_id === appScopeId);

    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toMatch(/data are deleted.*snapshot copy.*Press Delete again/s);
    expect([(await row())?.status, (await row())?.provision_result]).toEqual(['failed', 'delete_unfinished']);
    forkFails = false;
    expect(await deleteApp(host, { node: acme, appScopeId, controlPlane: cp })).toBeNull();
    expect([await row(), forks]).toEqual([undefined, false]);
  });

  it('a mark that cannot be written stops the delete before anything is released, and the row is unchanged', async () => {
    const acme = await bootstrap('acme-mark-fails');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Marked',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const calls: string[] = [];
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status: 'archived' }),
      listVerticals: async () => [],
      assertNothingBoundTo: async () => {},
      unbindScopeHostnames: async () => void calls.push('unbind'),
      listSnapshots: async () => [],
      reapScopeAsJob: async () => {
        calls.push('reap-job');
        throw new ControlPlaneError(409, 'names bound', undefined, { body: JSON.stringify({ reason: 'names_bound' }) });
      },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];
    // The same host, but the team's mark is refused.
    const refusing = Object.create(host) as typeof host;
    refusing.getScope = (async (...args: Parameters<typeof host.getScope>) => {
      const scope = await host.getScope(...args);
      return Object.create(scope, {
        invoke: { value: (op: string, ...rest: unknown[]) => (op === 'dashboard/mark-app-failed' ? Promise.reject(new Error('the mark was refused')) : (scope.invoke as (...a: unknown[]) => unknown)(op, ...rest)) },
      });
    }) as typeof host.getScope;
    const before = (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).find((a) => a.app_scope_id === appScopeId);

    await expect(deleteApp(refusing, { node: acme, appScopeId, controlPlane: cp })).rejects.toThrow(/mark was refused/);
    expect(calls).toEqual(['reap-job']);
    const after = (await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).find((a) => a.app_scope_id === appScopeId);
    expect(after).toEqual(before);
  });

  it.each([
    ['backup_empty', /^The backup .* came out empty, so the data was kept/],
    ['kept_copy', /^An earlier version .* so the data was kept/],
    ['backup_failed', /^No backup could be made .* so the data was kept/],
    ['reap_started', /^An earlier delete stopped partway, .* what is left was kept/],
    ['workspace_busy', /^A build or an agent .* still working .* Wait until that is done and delete it again/],
    [undefined, /^Deleting the data did not finish/],
  ])('a delete whose wipe is refused (%s) says the data is kept, why, and whom to ask, in no API terms', async (reason, why) => {
    const acme = await bootstrap(`acme-kept-${ulid().toLowerCase()}`);
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Kept',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const refusal = new ControlPlaneError(409, 'reap this scope with backup=false', undefined, { body: JSON.stringify({ reason }) });
    const cp = {
      tenantId: acme.tenantId,
      scopeStatus: async () => ({ status: 'archived' }),
      listVerticals: async () => [],
      assertNothingBoundTo: async () => {},
      unbindScopeHostnames: async () => {},
      listSnapshots: async () => [],
      reapScopeAsJob: async () => { throw refusal; },
    } as unknown as Parameters<typeof deleteApp>[1]['controlPlane'];

    const kept = await deleteApp(host, { node: acme, appScopeId, controlPlane: cp });
    expect(kept).toMatch(why);
    expect(kept).toMatch(new RegExp(`ontact Substrat support (to finish it, )?and quote this app id: ${appScopeId}$`));
    expect(kept).not.toContain('backup=false');
    // An offline app whose wipe was refused stays on the team's list (the record goes after the wipe), so
    // the second Delete finds it and asks again.
    expect(await allApps(await host.getScope(acme.principal, acme.tenantId, acme.scopeId))).toHaveLength(1);
  });

  it('a delete that archived a plugin but could not turn its sign-in off finishes that before it releases the name (D-94)', async () => {
    const acme = await bootstrap('acme-plugin-delete');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Plugin',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const calls: string[] = [];
    let status = 'active';
    let down = true;
    const cp = (builtForScope: string | null) =>
      ({
        tenantId: acme.tenantId,
        assertNothingBoundTo: async () => {},
        scopeStatus: async () => ({ status, vertical: 'protocol' }),
        listVerticals: async () => [{ slug: 'protocol', builtForScope }],
        archiveScope: async () => {
          calls.push('archive');
          status = 'archived';
          if (down) throw new Error('its sign-in is still on');
          return { released: [] };
        },
        unbindScopeHostnames: async () => void calls.push('unbind'),
      }) as unknown as Parameters<typeof deprovisionApp>[1]['controlPlane'];

    await expect(deprovisionApp(host, { node: acme, appScopeId, controlPlane: cp(ulid()) })).rejects.toThrow(/still on/);
    down = false;
    await deprovisionApp(host, { node: acme, appScopeId, controlPlane: cp(ulid()) });
    expect(calls).toEqual(['archive', 'archive', 'unbind']);

    // Any other archived app is left as it is.
    calls.length = 0;
    await deprovisionApp(host, { node: acme, appScopeId, controlPlane: cp(null) });
    expect(calls).toEqual(['unbind']);
  });

  it('deleting an app whose scope was already reaped out-of-band cleans up, does not throw', async () => {
    // The split-brain the incident left behind: a scope reaped straight from the console
    // while the dashboard app row still existed. deleteApp used to blindly re-archive it
    // and throw `reaped → archived`, stranding the row forever. It must be idempotent.
    const acme = await bootstrap('acme-reaped');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Gone',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });

    // Reap it out-of-band (archive → unbind its names → reap), leaving the app row behind.
    await host.admin.archiveScope(staff, acme.tenantId, appScopeId);
    for (const h of await host.admin.listHostnames(staff, { scopeId: appScopeId })) {
      await host.admin.unbindHostname(staff, h.hostname);
    }
    await host.admin.reapScope(staff, acme.tenantId, appScopeId);
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))!.status).toBe('reaped');

    // Deleting the app now SUCCEEDS and drops the orphan row, rather than throwing.
    await expect(deleteApp(host, { node: acme, appScopeId })).resolves.toBeNull();
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    expect(await allApps(dash)).toHaveLength(0);
  });

  it('an owner provisions a real Documents app — a live engine scope with a default hostname', async () => {
    const acme = await bootstrap('acme-docs');
    const appScopeId = scopeId.parse(ulid());

    const app = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'protocol',
      name: 'Documents',
      appEntitlements: ['protocol'],
      appOwnerGrants: [PROTOCOL_PERM.create, PROTOCOL_PERM.read] as PermissionKey[],
    });
    expect(app.status).toBe('active');
    expect(app.vertical_slug).toBe('protocol');
    expect(app.hostname).toBe('documents.global.substrat.run');
    expect(await scopeIds(acme.tenantId)).toContain(appScopeId);

    // It's a LIVE scope running the protocol engine — a real engine op resolves, and the
    // owner holds its keys.
    const appScope = await host.getScope(acme.principal, acme.tenantId, appScopeId);
    await appScope.invoke('protocol/define-template', {
      key: 'welcome',
      title: 'Welcome',
      content: { kind: 'document', documentType: 'welcome', hashRecipe: 'sha256 over the terms' },
    });
    expect((await appScope.invoke<Page<unknown>>('protocol/list-templates', {})).entries).toHaveLength(1);
  });

  it('an owner installs an app from the catalog — a live scope the owner can set up from empty', async () => {
    const acme = await bootstrap('acme-hr');
    const appScopeId = scopeId.parse(ulid());

    const app = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'meridian',
      name: 'People',
      // The app's SKU: the absence engine + protocol (onboarding).
      appEntitlements: ['absence', 'protocol'],
      // The admin subset the fresh-instance owner needs to set the org up.
      appOwnerGrants: [ABSENCE_PERM.configure, ABSENCE_PERM.approve, ABSENCE_PERM.read] as PermissionKey[],
    });
    expect(app.status).toBe('active');
    expect(app.vertical_slug).toBe('meridian');
    expect(app.hostname).toBe('people.global.substrat.run');
    expect(await scopeIds(acme.tenantId)).toContain(appScopeId);

    // It's a LIVE scope running the app's modules, EMPTY on install (no seed). The owner
    // sets it up from zero: define a leave type, then record the first entry against it —
    // the first-run path a freshly-installed instance offers.
    const appScope = await host.getScope(acme.principal, acme.tenantId, appScopeId);
    await appScope.invoke('absence/configure-leave-type', { key: 'vacation' });
    // `absence/list-leave-types` pages (#811/#891): the kernel-side shape is `Page<T>`.
    expect((await appScope.invoke<Page<unknown>>('absence/list-leave-types', {})).entries).toHaveLength(1);
    const employee = ulid();
    await appScope.invoke('absence/record-entry', {
      subject: { ref: { entityType: 'employee', entityId: employee }, dataSubjectId: employee },
      leaveTypeKey: 'vacation', entryKind: 'accrual', delta: '25', effectiveDate: '2026-01-01',
    });

    // The Data tab reads THIS app's own database (§5.4 admin-query RPC). After the
    // writes above, its tables are live: the app's own tables carry rows and the
    // `_substrat_*` spine is present and flagged system. This is the exact path the
    // dashboard's /api/teams/:teamId/apps/:scopeId/tables route drives (host.admin, STAFF actor).
    const tables = await host.admin.listScopeTables(staff, acme.tenantId, appScopeId);
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.some((t) => t.name.startsWith('_substrat') && t.system)).toBe(true);
    expect(tables.some((t) => !t.system && t.rowCount > 0)).toBe(true);
    // A row-bearing app table pages back with columns + positional rows.
    const populated = tables.find((t) => !t.system && t.rowCount > 0)!;
    const page = await host.admin.readScopeTable(staff, acme.tenantId, appScopeId, {
      table: populated.name,
      limit: 50,
      offset: 0,
    });
    expect(page.columns.length).toBeGreaterThan(0);
    expect(page.rows.length).toBe(Math.min(populated.rowCount, 50));
    // An unknown table is rejected, never queried blind.
    await expect(
      host.admin.readScopeTable(staff, acme.tenantId, appScopeId, { table: 'nope', limit: 50, offset: 0 }),
    ).rejects.toThrow(/unknown table/);

    // The SQL console (#219) — the exact path the dashboard's /api/teams/:teamId/apps/:scopeId/query
    // route drives: a read runs, a write shape is refused with the gate's message.
    const counted = await host.admin.queryScope(staff, acme.tenantId, appScopeId, {
      sql: `SELECT count(*) AS n FROM "${populated.name}"`,
    });
    expect(counted.columns).toEqual(['n']);
    expect(counted.rows[0]![0]).toBe(populated.rowCount);
    await expect(
      host.admin.queryScope(staff, acme.tenantId, appScopeId, { sql: `DELETE FROM "${populated.name}"` }),
    ).rejects.toThrow(/read-only console/);
  });

  it('binds a hostname per DECLARED surface — a URL for each, not just the app surface', async () => {
    const acme = await bootstrap('acme-eka');
    const appScopeId = scopeId.parse(ulid());
    // A vertical that declares TWO surfaces (K-26). The registry row is what provisioning
    // reads to know a second surface exists — the module registration alone doesn't say it.
    await host.admin.registerVertical(staff, {
      slug: 'meridian',
      name: 'Meridian',
      source: 'cli',
      ownerTenant: acme.tenantId,
      surfaces: [
        { name: 'app', label: 'CRM' },
        { name: 'eka', label: 'EKA' },
      ],
    });

    const app = await createApp(host, {
      node: acme,
      appScopeId,
      verticalSlug: 'meridian',
      name: 'Acme',
      appEntitlements: ['absence', 'protocol'],
      appOwnerGrants: [ABSENCE_PERM.approve] as PermissionKey[],
    });
    expect(app.status).toBe('active');
    // The clean hostname fronts the primary `app` surface, exactly as before.
    expect(app.hostname).toBe('acme.global.substrat.run');
    expect(await host.admin.resolveHostname('acme.global.substrat.run')).toMatchObject({
      scopeId: appScopeId,
      surface: 'app',
    });
    // ...and the SECOND surface arrived with its own `<base>-<surface>` URL, live, on the
    // same scope — the previously-missing binding that left multi-surface apps single-URL.
    expect(await host.admin.resolveHostname('acme-eka.global.substrat.run')).toMatchObject({
      scopeId: appScopeId,
      surface: 'eka',
    });
    // Both are active bindings on the scope, each canonical for its own surface.
    const bindings = await host.admin.listHostnames(staff, { scopeId: appScopeId });
    expect(
      bindings
        .filter((h) => h.status === 'active' && h.canonical)
        .map((h) => `${h.surface}:${h.hostname}`)
        .sort(),
    ).toEqual(['app:acme.global.substrat.run', 'eka:acme-eka.global.substrat.run']);
  });

  it('records a per-app audit trail — created + active on success, created + failed(reason) on failure', async () => {
    const acme = await bootstrap('acme-audit');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // Success: a `created` then an `active` event.
    const okScope = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId: okScope, verticalSlug: 'protocol', name: 'Docs',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const okEvents = await walkAll(dash, 'dashboard/app-events', { appScopeId: okScope });
    expect(okEvents).toHaveLength(2);
    expect(okEvents.map((e) => e.kind).sort()).toEqual(['active', 'created']);

    // Failure: a `created` then a `failed` event carrying the REASON (not just a toast).
    const failScope = scopeId.parse(ulid());
    const failingCp = {
      tenantId: acme.tenantId,
      ensureTenant: () => Promise.reject(new Error("no deployment is bound for vertical 'meridian'")),
    } as unknown as Parameters<typeof createApp>[1]['controlPlane'];
    await expect(
      createApp(host, {
        node: acme, appScopeId: failScope, verticalSlug: 'meridian', name: 'HR',
        appEntitlements: ['absence', 'protocol'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
        controlPlane: failingCp,
      }),
    ).rejects.toThrow('no deployment is bound');
    const failEvents = await walkAll(dash, 'dashboard/app-events', { appScopeId: failScope });
    expect(failEvents).toHaveLength(2);
    expect(failEvents.map((e) => e.kind).sort()).toEqual(['created', 'failed']);
    expect(failEvents.find((e) => e.kind === 'failed')?.detail).toContain('no deployment is bound');
  });

  it('updates an installed app to the vertical’s new prod version — rebinds the scope + records it', async () => {
    const acme = await bootstrap('acme-update');
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // The vertical has two admitted versions; prod is promoted to the NEWER one (0.0.10).
    const v9 = ulid();
    const v10 = ulid();
    await host.admin.registerVertical(staff, { slug: 'meridian', name: 'Meridian', source: 'builtin' });
    for (const [id, version] of [[v9, '0.0.9'], [v10, '0.0.10']] as const) {
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'meridian', version, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `meridian-${id.toLowerCase()}`,
      });
      await host.admin.admitVersion(staff, id);
    }
    await host.admin.promoteVersion(staff, 'meridian', 'prod', v10);

    // Install the app, then pin it to the OLD version (0.0.9) — the "installed before prod
    // moved" state (embedded provisioning doesn't pin, so set it explicitly, as an install would).
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'meridian', name: 'People',
      appEntitlements: ['absence', 'protocol'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
    });
    await host.admin.bindScopeVersion(staff, acme.tenantId, appScopeId, v9);
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))?.verticalVersionId).toBe(v9);

    // Update → rebinds the scope to prod (0.0.10) and records an 'updated' event with the move.
    const r1 = await updateApp(host, { node: acme, appScopeId, verticalSlug: 'meridian' });
    expect(r1).toEqual({ updated: true, version: '0.0.10', previousVersion: '0.0.9' });
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))?.verticalVersionId).toBe(v10);
    const updated = (await walkAll(dash, 'dashboard/app-events', { appScopeId })).find((e) => e.kind === 'updated');
    expect(updated?.detail).toBe('0.0.9 → 0.0.10');

    // Idempotent: running it again is a no-op (already current) — no rebind, no new event.
    const r2 = await updateApp(host, { node: acme, appScopeId, verticalSlug: 'meridian' });
    expect(r2.updated).toBe(false);
    expect((await walkAll(dash, 'dashboard/app-events', { appScopeId })).filter((e) => e.kind === 'updated')).toHaveLength(1);
  });

  it('an Update that drops an export another app here imports is refused, and acknowledged it updates (#1756)', async () => {
    const acme = await bootstrap('acme-export-break');
    const TYPE = 'meridian.absence-approved';
    const registry = (extra: object) => JSON.stringify({ registry: { permissions: [], roles: [], entityGrants: [], ...extra } });
    const publish = async (slug: string, manifestJson: string): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version: `0.1.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: null, manifestJson,
      });
      await host.admin.admitVersion(staff, id);
      return id;
    };
    // Idempotent on an identical registration, which the update test above also makes.
    await host.admin.registerVertical(staff, { slug: 'meridian', name: 'Meridian', source: 'builtin' });
    const exporting = await publish('meridian', registry({ exports: [{ type: TYPE, schemaVersion: 1, readPermission: 'absence:read', declaredBy: ['@t/x'] }] }));
    const dropping = await publish('meridian', registry({}));
    const desk = `acme/desk-${ulid().slice(-6).toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug: desk, name: desk, source: 'cli' });
    const deskVersion = await publish(desk, registry({ imports: [{ from: 'meridian', type: TYPE, schemaVersion: 1, declaredBy: ['@t/y'] }] }));

    // The app runs the exporting version, and another app in the same team imports from it.
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'meridian', name: 'People',
      appEntitlements: ['absence', 'protocol'], appOwnerGrants: [ABSENCE_PERM.read] as PermissionKey[],
    });
    await host.admin.bindScopeVersion(staff, acme.tenantId, appScopeId, exporting);
    const deskScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: acme.tenantId, scopeId: deskScope, vertical: desk });
    await host.admin.activateScope(staff, acme.tenantId, deskScope);
    await host.admin.bindScopeVersion(staff, acme.tenantId, deskScope, deskVersion);
    // Prod moves to the version that drops the export. The promote is itself gated, and
    // acknowledged here; it does not move this app, which a listed vertical's Update does.
    await host.admin.promoteVersion(staff, 'meridian', 'prod', dropping, { exportBreak: true });

    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);
    const updatedLines = async () =>
      (await walkAll(dash, 'dashboard/app-events', { appScopeId })).filter((e) => e.kind === 'updated');

    // Refused, and answered No: nothing moved, and nothing on the Activity trail says it did.
    const refused = await updateApp(host, { node: acme, appScopeId, verticalSlug: 'meridian' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ExportBreakRefused);
    expect(String(refused)).toMatch(/this bind drops or re-versions 1 exported event type\(s\) that 1 installed app\(s\) in this tenant/);
    expect((refused as ExportBreakRefused).breaks.map((b) => b.scopeId)).toEqual([deskScope]);
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))?.verticalVersionId).toBe(exporting);
    expect(await updatedLines()).toEqual([]);

    // Answered yes, sent again acknowledged: it moves, and the trail has exactly one line, which
    // says the break was acknowledged.
    const r = await updateApp(host, { node: acme, appScopeId, verticalSlug: 'meridian', acknowledge: { exportBreak: true } });
    expect(r.updated).toBe(true);
    expect((await host.admin.getScopeRecord(staff, acme.tenantId, appScopeId))?.verticalVersionId).toBe(dropping);
    const lines = await updatedLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.detail).toMatch(/ \(export break acknowledged\)$/);
  });

  it('heals the row’s lineage after a staff rebind-vertical (#389): the directory’s slug wins', async () => {
    const acme = await bootstrap('acme-rebind');
    const appScopeId = scopeId.parse(ulid());
    await createApp(host, {
      node: acme, appScopeId, verticalSlug: 'protocol', name: 'Rebound',
      appEntitlements: ['protocol'], appOwnerGrants: [PROTOCOL_PERM.read] as PermissionKey[],
    });
    const dash = await host.getScope(acme.principal, acme.tenantId, acme.scopeId);

    // The write half of the read-path reconcile: the directory says the scope now runs
    // the tenant-owned lineage while the row still names the builtin it was installed as.
    const healed = (await dash.invoke('dashboard/reconcile-app-vertical', {
      appScopeId, verticalSlug: 'acme/protocol',
    })) as DashboardAppRow;
    expect(healed.vertical_slug).toBe('acme/protocol');
    const apps = await allApps(dash);
    expect(apps.find((a) => a.app_scope_id === appScopeId)?.vertical_slug).toBe('acme/protocol');

    // The move is on the Activity trail, naming both lineages...
    const events = await walkAll(dash, 'dashboard/app-events', { appScopeId });
    expect(events.some((e) => e.kind === 'updated' && e.detail === 'rebound protocol → acme/protocol')).toBe(true);

    // ...and a row already naming the directory's slug is left alone (no second event).
    await dash.invoke('dashboard/reconcile-app-vertical', { appScopeId, verticalSlug: 'acme/protocol' });
    expect((await walkAll(dash, 'dashboard/app-events', { appScopeId })).filter((e) => e.kind === 'updated')).toHaveLength(1);
  });

  it('a principal without dashboard:provision-app is refused — before anything is provisioned', async () => {
    const acme = await bootstrap('acme2');
    const stranger = principalId.parse(ulid()); // holds no role in acme
    const appScopeId = scopeId.parse(ulid());

    await expect(
      createApp(host, {
        node: { ...acme, principal: stranger },
        appScopeId,
        verticalSlug: 'protocol',
        name: 'X',
        appEntitlements: ['protocol'],
      }),
    ).rejects.toThrow();

    // The permission check runs first, so nothing was provisioned.
    expect(await scopeIds(acme.tenantId)).not.toContain(appScopeId);
  });

  it('a customer cannot provision into another tenant — even by supplying its node', async () => {
    const acme = await bootstrap('acme3');
    const other = await bootstrap('other');
    const appScopeId = scopeId.parse(ulid());

    // Acme's owner forges `other`'s node. The in-scope check refuses acme.principal
    // in other's tenant (they hold no role there), so no scope is provisioned —
    // authority is kernel-enforced, not a matter of passing the right tenant.
    await expect(
      createApp(host, {
        node: { tenantId: other.tenantId, scopeId: other.scopeId, principal: acme.principal },
        appScopeId,
        verticalSlug: 'protocol',
        name: 'X',
        appEntitlements: ['protocol'],
      }),
    ).rejects.toThrow();

    expect(await scopeIds(other.tenantId)).not.toContain(appScopeId);

    // And acme's own owner, on their own node, lands only in acme — never `other`.
    const own = scopeId.parse(ulid());
    await createApp(host, {
      node: acme,
      appScopeId: own,
      verticalSlug: 'protocol',
      name: 'A',
      appEntitlements: ['protocol'],
    });
    expect(await scopeIds(acme.tenantId)).toContain(own);
    expect(await scopeIds(other.tenantId)).not.toContain(own);
  });
});

/**
 * Deployments (builder-plane.md Phase 4) — the builder-facing view of the verticals a
 * tenant pushed, assembled from the registry and narrowed to that tenant's own. Proves
 * the ownership filter (a tenant sees only what it owns), the shaping (prefix stripped,
 * versions newest-first, channels), and that a slug you don't own is not promotable.
 */
describe('Dashboard Phase 4 — a tenant sees only its own deployments', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const acme = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-deployments-'));
    host = new SqliteScopeHost({ dir });
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // #2339: the platform derives a version's migration digest from the migrations it carries, and
  // one that carries none differs from every other. `migrationTag` makes the version hold a
  // fixture migration set named by it: same tag, same digest.
  const publish = async (slug: string, version: string, id: string, migrationTag?: string) => {
    const migrations = migrationTag === undefined ? null : [{ moduleId: 'fixture', version: '0001-fixture', sql: `-- ${migrationTag}` }];
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version,
      manifestDigest: 'm',
      permissionDigest: 'p',
      migrationDigest: migrations ? await migrationDigestOf({ doClasses: [], migrations }) : 'g',
      deploymentRef: `${slug}-${id.toLowerCase()}`,
      ...(migrations ? { manifestJson: JSON.stringify({ migrations }) } : {}),
    });
  };

  /** The reads of a tenant's narrowed control plane, answered by the real directory in `host`. */
  const planeOf = (tenant: TenantId) =>
    ({
      deploymentSnapshots: async () => null,
      listVerticals: async () => (await host.admin.listVerticals(staff)).filter((v) => v.ownerTenant === tenant),
      listVersions: (slug: string) => host.admin.listVersions(staff, slug),
      listChannels: (slug: string) => host.admin.listChannels(staff, slug),
      listVersionsPage: async (slug: string, page: { limit: number; cursor?: string; order?: 'asc' | 'desc' }) => {
        const entries = await host.admin.listVersions(staff, slug, page);
        return { entries, nextCursor: entries.length >= page.limit ? entries[entries.length - 1]!.id : null };
      },
    }) as unknown as TenantNarrowedControlPlane;

  it('lists only the tenant’s own verticals, shaped with channels and newest-first versions', async () => {
    // acme owns `helpdesk` (two versions, dev pinned to the newer); a platform vertical
    // (owner null) and another tenant's vertical must NOT appear for acme.
    await host.admin.registerVertical(staff, { slug: 'helpdesk', name: 'Helpdesk', source: 'cli', ownerTenant: acme });
    await host.admin.registerVertical(staff, { slug: 'callout', name: 'Callout', source: 'builtin' }); // platform
    await host.admin.registerVertical(staff, { slug: 'billing', name: 'Billing', source: 'cli', ownerTenant: other });

    const v1 = ulid();
    const v2 = ulid();
    await publish('helpdesk', '0.1.0', v1);
    await publish('helpdesk', '0.2.0', v2);
    await host.admin.admitVersion(staff, v2);
    await host.admin.promoteVersion(staff, 'helpdesk', 'prod', v2);

    const mine = await listDeploymentsFromCp(planeOf(acme));
    expect(mine.map((d) => d.slug)).toEqual(['helpdesk']); // not callout, not billing
    const hd = mine[0]!;
    expect(hd.displaySlug).toBe('helpdesk');
    expect(hd.versions.map((v) => v.id)).toEqual([v2]);
    // No in-place serve ran (host.admin.promoteVersion moves the pointer only), so
    // servingVersionId stays null (#321 advances it only after a successful serve).
    expect(hd.channels).toContainEqual({ channel: 'prod', versionId: v2, servingVersionId: null });

    // The other tenant sees only its own.
    expect((await listDeploymentsFromCp(planeOf(other))).map((d) => d.slug)).toEqual(['billing']);
  });

  it('per-app: a PLATFORM vertical (not tenant-owned) shows its versions + the prod one it runs', async () => {
    // The per-app Deployments tab keys by the app's vertical SLUG, not ownership — so an app
    // running a platform vertical (owner null, which the tenant-level list hides) still sees
    // which version it runs. This is the "am I on 0.0.9?" question.
    await host.admin.registerVertical(staff, { slug: 'meridian', name: 'Meridian', source: 'builtin' });
    const v9 = ulid();
    const v10 = ulid();
    await publish('meridian', '0.0.9', v9);
    await publish('meridian', '0.0.10', v10);
    await host.admin.admitVersion(staff, v9);
    await host.admin.admitVersion(staff, v10);
    await host.admin.promoteVersion(staff, 'meridian', 'prod', v9); // prod is still 0.0.9

    const dep = await verticalDeploymentFromCp(planeOf(acme), 'meridian');
    expect(dep.versions.map((v) => v.version)).toEqual(['0.0.10', '0.0.9']); // newest first
    // The app runs the PROD version — 0.0.9 — even though 0.0.10 exists but wasn't promoted.
    const prod = dep.channels.find((c) => c.channel === 'prod');
    expect(dep.versions.find((v) => v.id === prod?.versionId)?.version).toBe('0.0.9');
  });

  it('per-app deployments page: newest-first keyset pages, schemaChange intact across the page boundary', async () => {
    // Three versions, the newest with a DIFFERENT migration digest — so the page cut
    // falls exactly where schemaChange needs the (overfetched) predecessor in hand.
    await host.admin.registerVertical(staff, { slug: 'meridian', name: 'Meridian', source: 'builtin' });
    const v1 = ulid();
    const v2 = ulid();
    const v3 = ulid();
    await publish('meridian', '0.1.0', v1, 'g');
    await publish('meridian', '0.2.0', v2, 'g');
    await publish('meridian', '0.3.0', v3, 'g2'); // differs from its predecessor's 'g'
    await host.admin.admitVersion(staff, v3);
    await host.admin.promoteVersion(staff, 'meridian', 'prod', v3);

    const p1 = await verticalDeploymentPageFromCp(planeOf(acme), 'meridian', { limit: 2 });
    expect(p1.versions.map((v) => v.id)).toEqual([v3, v2]); // newest first
    expect(p1.nextCursor).toBe(v2); // more exist — the cursor is the last row's id
    // 0.3.0 crossed a migration boundary (g → g2); 0.2.0 did not — its predecessor
    // (0.1.0) sits on the NEXT page, and the overfetch still saw it.
    expect(p1.versions.map((v) => v.schemaChange)).toEqual([true, false]);
    // The single channel rides every page complete (never paged).
    expect(p1.channels).toContainEqual({ channel: 'prod', versionId: v3, servingVersionId: null });

    const p2 = await verticalDeploymentPageFromCp(planeOf(acme), 'meridian', { limit: 2, cursor: p1.nextCursor! });
    expect(p2.versions.map((v) => v.id)).toEqual([v1]);
    expect(p2.versions[0]!.schemaChange).toBe(false); // the first version — nothing precedes it
    expect(p2.nextCursor).toBeNull(); // short page — the walk is done
  });

  it('refuses to treat a slug the tenant does not own as promotable', async () => {
    await host.admin.registerVertical(staff, { slug: 'helpdesk', name: 'Helpdesk', source: 'cli', ownerTenant: acme });
    await host.admin.registerVertical(staff, { slug: 'billing', name: 'Billing', source: 'cli', ownerTenant: other });

    expect((await assertOwnedFromCp(planeOf(acme), 'helpdesk')).slug).toBe('helpdesk');
    // billing is other's — not in acme's deployments, so a promote attempt is refused.
    await expect(assertOwnedFromCp(planeOf(acme), 'billing')).rejects.toThrow(expect.objectContaining({ code: 'not_found', message: "vertical 'billing' is not one of your deployments" }));
  });
});

/**
 * The catalog only advertises verticals the running mode can actually provision — so the
 * marketplace never offers an install that always fails (the Meridian-in-connected-mode gap).
 */
describe('catalog availability — registry-driven (marketplace-publish.md §3)', () => {
  // availableCatalog reads the registry now: a vertical shows if it's PUBLISHED (`listed`) or
  // OWNED by the caller's tenant (private). No hardcoded CATALOG gate.
  const row = (slug: string, listed: boolean, ownerTenant: string | null): Vertical =>
    ({ slug, name: slug, source: 'cli', ownerTenant, listed, createdAt: '2026-01-01T00:00:00.000Z' } as unknown as Vertical);
  const registry: Vertical[] = [
    row('published', true, null),
    row('theirs-published', true, 'other'),
    row('mine-private', false, 'me'),
    row('theirs-private', false, 'other'),
  ];

  it('shows PUBLISHED verticals to anyone, regardless of owner', () => {
    const slugs = availableCatalog(registry, { tenantId: 'me' }).map((v) => v.slug);
    expect(slugs).toContain('published');
    expect(slugs).toContain('theirs-published');
  });

  it("shows the caller's OWN private vertical, hides another tenant's", () => {
    const slugs = availableCatalog(registry, { tenantId: 'me' }).map((v) => v.slug);
    expect(slugs).toContain('mine-private');
    expect(slugs).not.toContain('theirs-private');
  });

  it('an anonymous caller (no tenant) sees only published verticals', () => {
    const slugs = availableCatalog(registry, { tenantId: null }).map((v) => v.slug).sort();
    expect(slugs).toEqual(['published', 'theirs-published']);
  });

  it('carries the grouping flags the New-app page splits on (owned / listed)', () => {
    // One registry, two lenses: `listed && !owned` renders under Marketplace,
    // `owned` under "Your verticals" (badged Published when both).
    const byS = Object.fromEntries(availableCatalog(registry, { tenantId: 'me' }).map((v) => [v.slug, v]));
    expect(byS['published']).toMatchObject({ owned: false, listed: true, source: 'cli' });
    expect(byS['mine-private']).toMatchObject({ owned: true, listed: false });
  });

  it('a first-party entry reads as listed unless flagged not-yet-connected', () => {
    // `listed: e.connected !== false` — a bundled-but-undeployed entry stays private (would 501
    // on install in connected mode); a deployed one is published to everyone.
    const listedFor = (connected?: boolean) =>
      builtinRegistration('x', { name: 'X', entitlements: [], ownerGrants: [], ...(connected === undefined ? {} : { connected }) }).listed;
    expect(listedFor(false)).toBe(false);
    expect(listedFor(true)).toBe(true);
    expect(listedFor(undefined)).toBe(true);
  });
});
