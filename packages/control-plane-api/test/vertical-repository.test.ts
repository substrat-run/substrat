import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  mintPushToken,
  mintTenantToken,
  pushActorFor,
  pushTokenBuilderAuth,
  SERVICE_TOKEN_HEADER,
  sourceBuildService,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * `/tenants/:tenantId/verticals/:slug/repository` (#2953): the dashboard's CI setup names the
 * connected GitHub repository as a vertical's project repository. The tenant credential reaches
 * only its own tenant's verticals, and the builder is a fake behind the real service transport,
 * so the internal wire is the one the control plane parses.
 */
describe('a vertical’s project repository', () => {
  const TENANT_SECRET = 'repository-tenant-secret';
  const PUSH_SECRET = 'repository-push-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const acme = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const garden = { owner: 'acme-org', repo: 'garden', branch: 'main', directory: 'apps/garden' };
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asAcme: Record<string, string>;
  let asBuilder: Record<string, string>;
  const asked: { tenant: string | null; method: string; url: string; body: unknown }[] = [];
  /** What the fake builder answers next: a status code, or the association result. */
  let answer: { status: number; body: unknown };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'vertical-repository-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'Other' });
    // Under acme's prefix but another team's: the registry, not the slug, decides.
    await host.admin.registerVertical(staff, { slug: 'acme/foreign', name: 'foreign', source: 'cli', ownerTenant: other });
    await host.admin.registerVertical(staff, { slug: 'acme/live', name: 'live', source: 'cli', ownerTenant: acme });
    const builder = sourceBuildService({
      async fetch(request) {
        const url = new URL(request.url);
        asked.push({
          tenant: request.headers.get('x-substrat-tenant'), method: request.method, url: `${url.pathname}${url.search}`,
          body: request.method === 'PUT' ? await request.json() : null,
        });
        return Response.json(answer.body, { status: answer.status });
      },
    }, 'token');
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: pushTokenBuilderAuth(PUSH_SECRET),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
      sourceBuilds: builder,
    });
    asAcme = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: acme }) };
    asBuilder = { [SERVICE_TOKEN_HEADER]: await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(acme), tenantId: acme, tenantSlug: 'acme' }) };
  });
  afterAll(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => {
    asked.length = 0;
    answer = { status: 200, body: { outcome: 'created', status: { state: 'github', projectId: 'P1', ...garden } } };
  });

  const associate = (headers: Record<string, string>, slug: string, tenant = acme, body: unknown = garden) =>
    app.request(`/tenants/${tenant}/verticals/${encodeURIComponent(slug)}/repository`, {
      method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });

  it('names the connected repository for a vertical not pushed yet, and reads it back, in the team’s own builder', async () => {
    const res = await associate(asAcme, 'acme/garden');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual(answer.body);
    answer = { status: 200, body: { outcome: 'unchanged', status: { state: 'github', projectId: 'P1', ...garden } } };
    const read = await app.request(`/tenants/${acme}/verticals/${encodeURIComponent('acme/live')}/repository`, { headers: asAcme });
    expect(read.status).toBe(200);
    expect(asked).toEqual([
      { tenant: acme, method: 'PUT', url: '/internal/project-repository', body: { slug: 'acme/garden', association: garden } },
      { tenant: acme, method: 'GET', url: '/internal/project-repository?slug=acme%2Flive', body: null },
    ]);
  });

  it('passes on which hosted project the owner chose to replace, and the builder’s answer to it (D-66)', async () => {
    answer = { status: 200, body: { outcome: 'repointed', status: { state: 'github', projectId: 'P2', ...garden } } };
    const res = await associate(asAcme, 'acme/live', acme, { ...garden, replaces: 'P2' });
    expect(await res.json()).toEqual(answer.body);
    expect(asked).toEqual([{ tenant: acme, method: 'PUT', url: '/internal/project-repository', body: { slug: 'acme/live', association: { ...garden, replaces: 'P2' } } }]);
  });

  it.each([
    ['another team’s vertical under its prefix', () => associate(asAcme, 'acme/foreign'), 403],
    ['an unregistered vertical outside its prefix', () => associate(asAcme, 'other/new'), 403],
    ['another tenant’s path', () => associate(asAcme, 'other/new', other), 403],
    ['the CLI’s builder credential', () => associate(asBuilder, 'acme/garden'), 403],
    ['a repository that is no GitHub name', () => associate(asAcme, 'acme/garden', acme, { ...garden, owner: 'a/b' }), 400],
  ])('refuses %s before asking the builder', async (_, call, status) => {
    expect((await call()).status).toBe(status);
    expect(asked).toEqual([]);
  });

  it('relays the builder’s refusal, and one from before #2953 as not built yet', async () => {
    answer = { status: 409, body: { detail: 'GitHub repository access refused (404); check the team connection and repository permissions' } };
    const refused = await associate(asAcme, 'acme/garden');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/access refused/) });
    answer = { status: 404, body: { detail: 'not found' } };
    expect((await associate({ [DEV_ACTOR_HEADER]: staff }, 'acme/garden')).status).toBe(501);
  });
});
