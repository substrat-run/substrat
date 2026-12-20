import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { runPlatformSweep, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import {
  DEV_ACTOR_HEADER,
  reconcileOutcomeOf,
  stableDeploymentRefFor,
  switchCarryFor,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';

/**
 * #4795: a grant or revoke writes the directory, and a deployed scope's gate reads the copy its last
 * reconcile left. The deployment here is a stand-in that keeps that copy: the keys each reconcile
 * hands it, replacing what it held.
 */
describe("an entitlement change reaches the tenant's installs", () => {
  const SECRET = 'entitlement-converge-secret';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const otherTenant = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let install: ScopeId;
  let other: ScopeId;

  const copy = new Map<string, string[]>();
  let down = false;
  const deployment = new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (_url: unknown, init?: RequestInit) => {
      if (down) return new Response('unreachable', { status: 503 });
      const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string; entitlements: { entitlementKey: string }[] };
      copy.set(body.scopeId, body.entitlements.map((e) => e.entitlementKey));
      return Response.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: null });
    }) as typeof fetch,
  });
  /** One sweep, and which installs it found due. */
  const sweep = async (): Promise<string[]> => {
    const due: string[] = [];
    await runPlatformSweep(host, {
      actor: staff,
      fetch: (() => Promise.reject(new Error('unused'))) as never,
      sweepers: {},
      drainRetries: false,
      runSchedules: false,
      reconcileMigrations: false,
      gcSnapshots: false,
      reconcileScopeFn: async (tenant, scope) => {
        due.push(scope);
        const node = { tenantId: tenant, scopeId: scope };
        const entitlements = await host.admin.listEntitlements(staff, tenant);
        const answer = await deployment.reconcileInstance({ ...node, entitlements, ...(await switchCarryFor(host.admin, staff, node)) });
        return reconcileOutcomeOf(undefined, answer, entitlements);
      },
    });
    return due;
  };
  /** A request, and what it left running past its response. */
  const request = async (path: string, method: 'PUT' | 'DELETE') => {
    const after: Promise<unknown>[] = [];
    const res = await app.request(path, { method, headers: asStaff }, {}, {
      waitUntil: (work: Promise<unknown>) => void after.push(work),
      passThroughOnException: () => {},
    } as never);
    expect(res.status, await res.clone().text()).toBe(200);
    await Promise.all(after);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-entitlement-converge-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalRef: async () => deployment,
    });
    const slug = 'shelf';
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: otherTenant, slug: 'tenant-a', name: 'Tenant A' });
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t, listed: true });
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: 'shelf-v1',
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-01-01', doClasses: ['ScopeDO'], calls: [],
        digests: { manifest: 'm', permission: 'p', migration: 'g' }, model: { entities: {} },
      }),
    });
    await host.admin.admitVersion(staff, version).catch(() => undefined);
    const ref = stableDeploymentRefFor(slug);
    await host.admin.setVerticalServing(staff, slug, { ref, versionId: version, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const installFor = async (tenant: TenantId) => {
      await host.admin.grantEntitlement(staff, tenant, slug);
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug });
      await host.admin.activateScope(staff, tenant, id);
      await host.admin.setScopeServingRef(staff, tenant, id, ref);
      await host.admin.bindScopeVersion(staff, tenant, id, version);
      return id;
    };
    install = await installFor(t);
    other = await installFor(otherTenant);
    await sweep();
    expect(await sweep()).toEqual([]);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('by the sweep, whatever wrote the change, and until it lands', async () => {
    // Written straight to the directory, as a drained intent and a payment standing write it.
    await host.admin.grantEntitlement(staff, t, 'reports');
    expect(await sweep()).toEqual([install]);
    expect(copy.get(install)).toEqual(['reports', 'shelf']);
    expect(await sweep()).toEqual([]);

    down = true;
    await host.admin.revokeEntitlement(staff, t, 'reports');
    expect(await sweep()).toEqual([install]);
    expect(copy.get(install)).toEqual(['reports', 'shelf']);
    down = false;
    expect(await sweep()).toEqual([install]);
    expect(copy.get(install)).toEqual(['shelf']);
    expect(await sweep()).toEqual([]);
    expect(copy.get(other)).toEqual(['shelf']);
  });

  it('at once from the grant and revoke routes, and not for a write that changes nothing', async () => {
    await request(`/tenants/${t}/entitlements/seats`, 'PUT');
    expect(copy.get(install)).toEqual(['seats', 'shelf']);
    await request(`/tenants/${t}/entitlements/seats`, 'DELETE');
    expect(copy.get(install)).toEqual(['shelf']);
    // The receipt is the sweep's own, so it does not repeat the work.
    expect(await sweep()).toEqual([]);

    copy.clear();
    await request(`/tenants/${t}/entitlements/shelf`, 'PUT');
    expect([...copy]).toEqual([]);
  });
});
