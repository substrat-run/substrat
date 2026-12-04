import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';

/**
 * #3684: the staff shadow comparison narrowed to one scope and a batch window, through the control
 * plane. The scope must be the tenant's, of the app, and of the environment asked for, or nothing is
 * asked of any deployment. The deployment is reached through a real `VerticalClient`, so a deployment
 * from before #3684, which ignores the filters and answers the whole app, is refused rather than shown
 * as filtered. The deployment's door is vertical-host's `delivery-comparison.test.ts`; the comparison
 * itself is the kernel's and the shared broker-shadow suite's.
 */
describe('/delivery-broker/comparison narrowed to a scope and a batch window (#3684)', () => {
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const shop = 'acme/shop';
  const install = scopeId.parse(ulid());
  const earlierMajor = scopeId.parse(ulid());
  const staging = scopeId.parse(ulid());
  const qa = scopeId.parse(ulid());
  const otherApp = scopeId.parse(ulid());
  const otherTenant = scopeId.parse(ulid());

  /** Every query the deployment was sent, and how it answers: naming the filters it applied, or (before #3684) none. */
  const asked: URLSearchParams[] = [];
  const servingRefs: string[] = [];
  let current = true;
  const deployment = new VerticalClient({
    platformSecret: 'secret',
    fetch: (async (input: RequestInfo | URL) => {
      const q = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).searchParams;
      asked.push(q);
      const filter = { ...(q.get('scopeId') ? { scopeId: q.get('scopeId') } : {}), ...(q.get('since') ? { since: q.get('since') } : {}) };
      return Response.json({
        tenantId: q.get('tenantId'),
        app: 'shop',
        ...(q.get('environment') ? { environment: q.get('environment') } : {}),
        scopes: 1,
        ...(current && Object.keys(filter).length ? { filter } : {}),
      });
    }) as unknown as typeof fetch,
  });

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const read = (query: string) => app.request(`/delivery-broker/comparison?tenantId=${A}&vertical=${shop}${query}`, { headers: asStaff });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-delivery-comparison-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => deployment,
      resolveVerticalRef: async (ref) => {
        servingRefs.push(ref);
        return deployment;
      },
    });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    const scope = async (tenant: typeof A, id: typeof install, vertical: string, preview?: string) => {
      await host.provisionScope(staff, {
        tenantId: tenant,
        scopeId: id,
        vertical,
        ...(preview ? { kind: 'preview' as const, slug: previewScopeSlug(vertical, preview), forkedFrom: install, forkedAt: new Date().toISOString() } : {}),
      });
      await host.admin.activateScope(staff, tenant, id);
    };
    await scope(A, install, shop);
    await scope(A, earlierMajor, shop);
    await host.admin.setScopeServingRef(staff, A, install, 'shop-current-major');
    await host.admin.setScopeServingRef(staff, A, earlierMajor, 'shop-earlier-major');
    await scope(A, staging, shop, 'staging');
    await scope(A, qa, shop, 'qa');
    await scope(A, otherApp, 'acme/other');
    await scope(B, otherTenant, shop);
    await host.admin.defineEnvironment(staff, { tenantId: A, vertical: shop, name: 'staging' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks for one scope of the install and the bound as an instant, and answers what the deployment named', async () => {
    asked.length = 0;
    const res = await read(`&scopeId=${install}&since=2026-12-01T10:00:00%2B01:00`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ filter: { scopeId: install, since: '2026-12-01T09:00:00.000Z' } });
    expect(asked.map((q) => [q.get('scopeId'), q.get('since'), q.get('environment')])).toEqual([[install, '2026-12-01T09:00:00.000Z', null]]);

    // A named environment's own scope, through that environment's broker.
    asked.length = 0;
    expect((await read(`&environment=staging&scopeId=${staging}`)).status).toBe(200);
    expect(asked.map((q) => [q.get('scopeId'), q.get('environment')])).toEqual([[staging, 'staging']]);
  });

  it('resolves each named production scope through its own serving script', async () => {
    servingRefs.length = 0;
    expect((await read(`&scopeId=${install}`)).status).toBe(200);
    expect((await read(`&scopeId=${earlierMajor}`)).status).toBe(200);
    expect(servingRefs).toEqual(['shop-current-major', 'shop-earlier-major']);
  });

  it("refuses a scope that is not this tenant's, this app's or this environment's, and asks no deployment", async () => {
    asked.length = 0;
    for (const query of [
      `&scopeId=${otherTenant}`,
      `&scopeId=${otherApp}`,
      `&scopeId=${ulid()}`,
      // A preview is no scope of production's broker, and an install none of an environment's.
      `&scopeId=${qa}`,
      `&scopeId=${staging}`,
      `&environment=staging&scopeId=${install}`,
    ]) {
      const res = await read(query);
      expect(res.status, query).toBe(404);
    }
    expect(asked).toEqual([]);
  });

  it('refuses, 501, a deployment from before the filters, and passes the unfiltered read and its page as before', async () => {
    current = false;
    try {
      for (const query of [`&scopeId=${install}`, '&since=2026-12-01T09:00:00Z']) {
        const res = await read(query);
        expect(res.status, query).toBe(501);
        expect(await res.text()).toContain('#3684');
      }
      asked.length = 0;
      const res = await read(`&cursor=${install}`);
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('filter');
      expect([...asked[0]!.keys()].sort()).toEqual(['cursor', 'tenantId']);
    } finally {
      current = true;
    }
  });

  it('refuses, 400, a bound that is no instant and a cursor beside a scope', async () => {
    asked.length = 0;
    for (const query of ['&since=2026-12-01', '&since=last-tuesday', `&scopeId=${install}&cursor=${install}`, '&scopeId=not-a-scope']) {
      expect((await read(query)).status, query).toBe(400);
    }
    expect(asked).toEqual([]);
  });
});
