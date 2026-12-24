import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type ScopeSignIn } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { heldManifest } from './held-manifest.js';

/**
 * #3134 part 4: the issuer scopes a version declares are part of its permission surface. A promote
 * that moves them is refused unacknowledged, like any other change to that surface; acknowledged, it
 * settles the machine client of each install it moved in the same request, so a narrowing (or a
 * rollback to fewer scopes) is taken from the client at the promote itself.
 */
describe("a promote that moves an app's issuer scopes (#3134, part 4)", () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const team = tenantId.parse(ulid());
  const issuerScope = scopeId.parse(ulid());
  const pin = `team-${ulid().slice(-6).toLowerCase()}`;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  /** The K-67 record per scope; the SQLite host records none of its own. */
  const records = new Map<string, ScopeSignIn>();
  /** What the issuer holds: one client per app scope. */
  const clients = new Map<string, { clientId: string; scopes: string[] }>();
  const delivered: Array<{ key: string; value: string }> = [];

  const issuer = {
    ensureMachineClient: async (input: { appScopeId: string; scopes: string[] }) => {
      const had = clients.get(input.appScopeId);
      clients.set(input.appScopeId, { clientId: had?.clientId ?? 'mc-1', scopes: input.scopes });
      return { clientId: 'mc-1', ...(had ? {} : { clientSecret: 'machine-secret' }), scopes: input.scopes, withheld: [] };
    },
    removeMachineClient: async (input: { appScopeId: string }) => {
      const had = clients.get(input.appScopeId);
      clients.delete(input.appScopeId);
      return { removed: had?.clientId ?? null };
    },
  } as unknown as VerticalClient;
  const deployment = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null }),
    configureInstance: async (input: { entries: Array<{ key: string; value: string }> }) => void delivered.push(...input.entries),
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-promote-machine-client-'));
    host = new SqliteScopeHost({ dir });
    // The SQLite host keeps no K-67 record; the hosted one does. The settle reads it here.
    Object.assign(host.admin, { scopeSignIn: async (_a: unknown, _t: unknown, s: ScopeId) => records.get(s) ?? null });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      verticals: { 'team-auth': issuer },
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
    });
    await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
    await host.admin.createTenant(staff, { id: team, slug: pin, name: 'Team' });
    await host.provisionScope(staff, { tenantId: team, scopeId: issuerScope, vertical: 'team-auth' });
    await host.admin.activateScope(staff, team, issuerScope);
    await host.admin.bindHostname(staff, { hostname: 'login.team.test', tenantId: team, scopeId: issuerScope, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'login.team.test', 'active');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (version: string, issuerScopes: string[] | undefined, copy: string[] | null | undefined = issuerScopes) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [], ...(copy ? { issuerScopes: copy } : {}) },
    ...(issuerScopes ? { issuerScopes } : {}),
  });
  const push = async (m: object) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(m as Record<string, unknown>)));
    fd.set('tenant', pin);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    return app.request('/verticals/desk/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
  };
  const pushed = async (m: object): Promise<{ id: string; verticalSlug: string }> => {
    const res = await push(m);
    if (res.status >= 300) throw new Error(await res.text());
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId ?? null;
  const promote = async (slug: string, versionId: string, acknowledged = true) => {
    const base = await prodOf(slug);
    const read = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations${base ? `?base=${base}` : ''}`, { headers: auth });
    const { review } = (await read.json()) as { review: unknown };
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ versionId, acknowledge: acknowledged ? { permissionChange: true, review } : {} }),
    });
    return { status: res.status, text: await res.text() };
  };

  it('a push whose issuer scopes have no copy in the registry is refused, so they cannot move unseen', async () => {
    const res = await push(manifest('0.0.1', ['read:users'], null));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('registry.issuerScopes');
  });

  it('a narrowing needs the acknowledgement, then reaches the client at the promote; a rollback widens it back', async () => {
    const v1 = await pushed(manifest('0.1.0', ['read:users', 'users:provision']));
    const slug = v1.verticalSlug;
    expect((await promote(slug, v1.id)).status).toBe(200);
    const install = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: team, scopeId: install, vertical: slug });
    await host.admin.activateScope(staff, team, install);
    await host.admin.bindScopeVersion(staff, team, install, v1.id);
    records.set(install, { issuer: 'https://login.team.test', clientId: 'sign-in' });
    clients.set(install, { clientId: 'mc-1', scopes: ['read:users', 'users:provision'] });

    const v2 = await pushed(manifest('0.2.0', ['read:users']));
    const refused = await promote(slug, v2.id, false);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).toContain('permission surface');
    expect(clients.get(install)!.scopes).toEqual(['read:users', 'users:provision']);

    const narrowed = await promote(slug, v2.id);
    expect(narrowed.status, narrowed.text).toBe(200);
    expect(clients.get(install)!.scopes).toEqual(['read:users']);
    expect(JSON.parse(narrowed.text).machineClients).toEqual({
      settled: [{ tenantId: team, scopeId: install, outcome: { status: 'ensured', issuerScopeId: issuerScope, clientId: 'mc-1', scopes: ['read:users'], withheld: [], delivered: false } }],
      failed: [],
    });
    expect(narrowed.text).not.toContain('machine-secret');
    expect(delivered).toEqual([]);

    // A rollback is a promote of the earlier version: acknowledged the same way, and settled the same way.
    const rolledBack = await promote(slug, v1.id);
    expect(rolledBack.status, rolledBack.text).toBe(200);
    expect(clients.get(install)!.scopes).toEqual(['read:users', 'users:provision']);
  });
});
