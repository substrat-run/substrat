import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId, type GithubCheckRunsRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintPushToken, pushActorFor, pushTokenBuilderAuth, UNSAFE_devPlatformActorAuth, type ControlPlaneApiOptions } from '../src/index.js';

/**
 * `POST /source/github-check-runs` (#2957): the builder's report of a platform build, written to the
 * tenant's own GitHub connection. The GitHub half is a stub of the injected writer; it is driven
 * against a fake GitHub in apps/control-plane's suite.
 */
describe('a platform build reported to GitHub as check runs', () => {
  let root: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const acme = tenantId.parse(ulid());
  const secret = 'check-runs-test';
  const githubCheckRuns = vi.fn<NonNullable<ControlPlaneApiOptions['githubCheckRuns']>>();
  const body: GithubCheckRunsRequest = {
    tenantId: acme, owner: 'acme-org', repo: 'garden', headSha: 'c'.repeat(40),
    runs: [{ stage: 'build', externalId: 'B1:build', status: 'in_progress', title: 'Building', summary: 'Platform build B1 is running.' }],
  };
  const post = (app: ReturnType<typeof createControlPlaneApi>, headers: Record<string, string>, payload: unknown = body) =>
    app.request('/source/github-check-runs', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const api = (withWriter = true) => createControlPlaneApi({
    host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
    platformBaseDomains: ['global.substrat.run'], ...(withWriter ? { githubCheckRuns } : {}),
  });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'github-check-runs-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    githubCheckRuns.mockReset();
    githubCheckRuns.mockResolvedValue({ outcome: 'reported', runs: [{ stage: 'build', id: 7, action: 'created' }] });
  });
  afterEach(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });

  it('writes through the tenant’s connection to the owner, and answers what GitHub did', async () => {
    const openConnection = vi.spyOn(host.admin, 'openConnection').mockResolvedValue({ secret: { installationId: '42' } } as never);
    const res = await post(api(), { [DEV_ACTOR_HEADER]: staff });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'reported', runs: [{ stage: 'build', id: 7, action: 'created' }] });
    expect(openConnection).toHaveBeenCalledWith(acme, 'dashboard', 'github', 'acme-org');
    expect(githubCheckRuns).toHaveBeenCalledWith({ ...body, installationId: '42' });
  });

  it('refuses a builder’s token, a tenant with no connection, a malformed report, and a control plane without the writer', async () => {
    const token = await mintPushToken(secret, { actor: await pushActorFor(acme), tenantId: acme, tenantSlug: 'acme' });
    expect((await post(api(), { 'x-service-token': token })).status).toBe(403);
    vi.spyOn(host.admin, 'openConnection').mockResolvedValue(null as never);
    expect((await post(api(), { [DEV_ACTOR_HEADER]: staff })).status).toBe(404);
    expect((await post(api(), { [DEV_ACTOR_HEADER]: staff }, { ...body, runs: [{ ...body.runs[0], status: 'completed' }] })).status).toBe(400);
    expect((await post(api(false), { [DEV_ACTOR_HEADER]: staff })).status).toBe(501);
    expect(githubCheckRuns).not.toHaveBeenCalled();
  });
});
