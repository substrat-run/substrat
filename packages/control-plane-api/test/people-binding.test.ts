import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * K-63, target §4: an install binds a dependent to its master. Notes takes its people from Todo
 * (`people: { master: 'todo' }` on its running version), and the install records WHICH Todo, as
 * the Notes scope's peer binding for `todo`: the binding the router's peer resolution reads for
 * the person question. What matters is what is never done: a second master install, or a bound
 * one going away, never moves a dependent to another master's people.
 */
describe('the install binding a dependent to its master (K-63)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const newTenant = async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `people-${t.toLowerCase()}`, name: 'People' });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    expect(minted.status).toBe(201);
    const headers = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    return { t, headers };
  };
  const install = async (t: TenantId, vertical: string, manifest: object): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${vertical}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.bindScopeVersion(staff, t, s, id);
    return s;
  };
  const todo = (t: TenantId) => install(t, 'todo', { calls: ['notes'] });
  const notes = (t: TenantId) => install(t, 'notes', { calls: ['todo'], people: { master: 'todo' } });
  const bind = async (t: TenantId, s: ScopeId, headers: Record<string, string>, chosen?: string) => {
    const res = await app.request(`/tenants/${t}/scopes/${s}/people-master`, {
      method: 'POST', headers, ...(chosen ? { body: JSON.stringify({ targetScopeId: chosen }) } : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-people-binding-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
    });
    for (const slug of ['todo', 'notes']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("binds the tenant's one master install, audited, and keeps it when a second master is installed", async () => {
    const { t, headers } = await newTenant();
    const master = await todo(t);
    const dependent = await notes(t);
    // The tenant's choice alone: staff may read a binding, never make one.
    expect((await bind(t, dependent, asStaff)).status).toBe(403);

    expect(await bind(t, dependent, headers)).toEqual({
      status: 200,
      body: { outcome: 'bound', master: 'todo', targetScopeId: master, changed: true, operationId: expect.any(String) },
    });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, invalidated: false });
    const log = await app.request(`/admin-log?tenantId=${t}&scopeId=${dependent}&action=setPeerBinding`, { headers: asStaff });
    expect(((await log.json()) as { entries: { after: { phase: string } }[] }).entries.map((r) => r.after.phase)).toEqual(['intent', 'applied']);

    // A second Todo would make slug resolution ambiguous; the binding is what keeps Notes' master.
    await todo(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'kept', master: 'todo', targetScopeId: master });
    // The master itself declares no master, and a run on it writes nothing.
    expect((await bind(t, master, headers)).body).toEqual({ outcome: 'no-master' });
    expect(await host.admin.peerBindings(staff, t, master)).toEqual([]);
  });

  it('never moves a dependent whose master went away to the master installed after it', async () => {
    const { t, headers } = await newTenant();
    const first = await todo(t);
    const dependent = await notes(t);
    await bind(t, dependent, headers);
    await host.admin.archiveScope(staff, t, first);
    await todo(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'bound-unavailable', master: 'todo', targetScopeId: first });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: first, invalidated: true });
  });

  it('binds nothing when the tenant has no master install, or several to choose between', async () => {
    const { t, headers } = await newTenant();
    const dependent = await notes(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'not-installed', master: 'todo' });

    const a = await todo(t);
    const b = await todo(t);
    const answer = (await bind(t, dependent, headers)).body;
    expect(answer).toMatchObject({ outcome: 'ambiguous', master: 'todo' });
    expect([...(answer.candidates as string[])].sort()).toEqual([a, b].sort());
    expect(await host.admin.peerBindings(staff, t, dependent)).toEqual([]);
  });

  it("binds the master install the tenant chose among several, refuses one that is not a live install of it, and keeps a held binding over a choice", async () => {
    const { t, headers } = await newTenant();
    const dependent = await notes(t);
    const a = await todo(t);
    const b = await todo(t);
    const other = await install(t, 'notes', { calls: ['todo'] });

    // A choice naming no install of the master is refused, writing nothing, and not as 404,
    // which the dashboard reads as a control plane without the route.
    for (const wrong of [other, scopeId.parse(ulid())]) {
      const refused = await bind(t, dependent, headers, wrong);
      expect(refused.status).toBe(409);
      expect(refused.body.detail).toEqual(expect.stringMatching(/not a live install of 'todo'/));
    }
    expect(await host.admin.peerBindings(staff, t, dependent)).toEqual([]);

    expect(await bind(t, dependent, headers, b)).toEqual({
      status: 200,
      body: { outcome: 'bound', master: 'todo', targetScopeId: b, changed: true, operationId: expect.any(String) },
    });
    // The held binding is the tenant's earlier choice: a later one does not replace it.
    expect((await bind(t, dependent, headers, a)).body).toEqual({ outcome: 'kept', master: 'todo', targetScopeId: b });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: b });
  });
});
