import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  ControlPlaneError,
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  reconcileEnvironmentScope,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * D-83: a named environment's scope is seated with what the version it serves declares, its peers no
 * further than the app's install holds them. A clean-room environment was never seated at all, so a call
 * from the same-named environment of a peer app was answered 403, and `substrat scope provision` on it
 * was refused 409 (no owner of record) because the plane did not say the scope was an environment's.
 *
 * The deployment is a fake that answers as the real one does: an owner of record for the install alone,
 * 409 for any other scope's reconcile. Its environment seat goes through the real client over a fetch
 * that answers as vertical-host does, or, for packages that predate the route, as Hono's plain-text miss.
 */
describe("a named environment's scope is seated, its peers bounded by the install (D-83)", () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const OWNER = '01JZ00000000000000000000OW';
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let t: ReturnType<typeof tenantId.parse>;
  let install: ScopeId;
  let versionId: string;
  /** Every reconcile the deployment was asked for. */
  let reconciled: Parameters<VerticalClient['reconcileInstance']>[0][];
  /** Every environment seat the deployment carried out: what its scopes hold. */
  let seated: Parameters<VerticalClient['seatEnvironment']>[0][];
  /** What the install's deployment answers for its peers; `held` absent is a deployment built before it. */
  let installPeers: { vertical: string; calls: 'on' | 'off' | 'ungranted'; held?: string[] }[];
  /** Set to answer as a deployment whose packages predate the bounded seat. */
  let predates = false;

  const seatOver = new VerticalClient({
    platformSecret: 'secret',
    fetch: (async (url: string, init: RequestInit) => {
      if (new URL(url).pathname !== '/internal/environment-seat') throw new Error(`unexpected ${url}`);
      if (predates) return new Response('404 Not Found', { status: 404 });
      const body = JSON.parse(init.body as string) as Parameters<VerticalClient['seatEnvironment']>[0];
      seated.push(body);
      return Response.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: null, peerCapped: true });
    }) as typeof fetch,
  });

  const deployment = {
    ...NO_SERVICE_ACCOUNTS,
    reconcileInstance: async (input: Parameters<VerticalClient['reconcileInstance']>[0]) => {
      reconciled.push(input);
      if (input.scopeId === install) return { tenantId: input.tenantId, scopeId: input.scopeId, owner: OWNER };
      throw new ControlPlaneError(409, `no owner of record for scope ${input.scopeId} — cannot reconcile; re-run the full install`);
    },
    seatEnvironment: (input: Parameters<VerticalClient['seatEnvironment']>[0]) => seatOver.seatEnvironment(input),
    peerGrantsStatus: async ({ scopeId: s }: { scopeId: ScopeId }) => {
      if (s !== install) throw new Error(`only the install's peers are read, not ${s}`);
      return installPeers;
    },
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: null }),
    restoreScope: async (_t: string, _s: string, tables: ScopeDumpTable[]) => ({ tables: tables.length }),
    configureInstance: async () => undefined,
    loadMarker: async () => 'unfenced',
    wipeCarriedCopy: async () => 'unfenced',
    keptCopy: async () => null,
    deleteScope: async () => undefined,
  } as unknown as VerticalClient;

  const deps = () => ({ admin: host.admin, actor: staff, deploymentFor: async () => ({ client: deployment, via: 'bound-version' as const }) });
  const call = (path: string, init: RequestInit = {}) => app.request(path, { headers, ...init });

  /** A named environment `name` over a clean-room preview: no source, its version bound. */
  const environment = async (name: string) => {
    const s = await cleanRoom(name);
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical: 'desk', name });
    return (await host.admin.getScopeRecord(staff, t, s))!;
  };
  /** A clean-room preview under `tag`: no source, its version bound. */
  const cleanRoom = async (tag: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'desk', kind: 'preview', slug: previewScopeSlug('desk', tag) });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-environment-peer-seat-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: deployment },
      platformBaseDomains: ['global.substrat.run'],
    });
    t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.registerVertical(staff, { slug: 'desk', name: 'desk', source: 'cli', ownerTenant: t });
    versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: 'desk', version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, versionId);
    install = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: install, vertical: 'desk' });
    await host.admin.activateScope(staff, t, install);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    reconciled = [];
    seated = [];
    predates = false;
    installPeers = [
      { vertical: 'acme/ledger', calls: 'on', held: ['doc:read'] },
      { vertical: 'acme/notes', calls: 'off', held: [] },
      { vertical: 'acme/old', calls: 'ungranted', held: [] },
    ];
  });

  it("`scope provision` on a clean-room environment seats it ownerless, its peers only as the install holds them", async () => {
    const staging = (await environment('staging')).id;
    const res = await call(`/tenants/${t}/scopes/${staging}/provision`, { method: 'POST' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(reconciled).toEqual([]);
    // A peer the install holds switched off, or not at all, is no part of the cap; and an environment
    // given no connections of its own is handed no sealing keys.
    expect(seated).toEqual([expect.objectContaining({ scopeId: staging, peerCap: { 'acme/ledger': ['doc:read'] } })]);
    expect(seated[0]).not.toHaveProperty('connectionKeys');

    // Twin: the install itself is reconciled as before, and never seated as an environment.
    seated = [];
    expect((await call(`/tenants/${t}/scopes/${install}/provision`, { method: 'POST' })).status).toBe(200);
    expect(reconciled).toEqual([expect.objectContaining({ scopeId: install, ownerless: 'seat' })]);
    expect(reconciled[0]).not.toHaveProperty('environment');
    expect(seated).toEqual([]);
  });

  it('a clean-room environment is seated when its name is defined, and again on every push to it', async () => {
    const push = () => call('/verticals/desk/previews', { method: 'POST', body: JSON.stringify({ tag: 'qa', versionId, empty: true, ttlHours: null }) });
    const created = await push();
    expect(created.status, await created.clone().text()).toBe(201);
    const { scopeId: qa } = (await created.json()) as { scopeId: ScopeId };
    // A preview no environment names yet is seated as nothing.
    expect(seated).toEqual([]);

    const seat = expect.objectContaining({ scopeId: qa, peerCap: { 'acme/ledger': ['doc:read'] } });
    const defined = await call('/verticals/desk/environments', { method: 'POST', body: JSON.stringify({ name: 'qa' }) });
    expect(defined.status).toBe(201);
    expect(await defined.json()).not.toHaveProperty('notes');
    expect(seated).toEqual([seat]);

    const again = await push();
    expect(again.status, await again.clone().text()).toBeLessThan(300);
    expect(((await again.json()) as { notes: string[] }).notes.join(' ')).not.toMatch(/could not be seated/);
    expect(seated).toEqual([seat, seat]);
    expect(reconciled).toEqual([]);
  });

  it('refuses a scope that is no named environment, and a deployment whose packages predate the bound', async () => {
    const plain = await cleanRoom('pr-12');
    await expect(reconcileEnvironmentScope(deps(), (await host.admin.getScopeRecord(staff, t, plain))!)).rejects.toThrow(/no named environment/);
    await expect(reconcileEnvironmentScope(deps(), (await host.admin.getScopeRecord(staff, t, install))!)).rejects.toThrow(/no named environment/);
    expect(seated).toEqual([]);
  });

  it('asks a deployment whose packages predate the bounded seat for no seat at all, so its environment holds nothing', async () => {
    predates = true;
    const dev = await environment('dev');
    await expect(reconcileEnvironmentScope(deps(), dev)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/predate an environment's bounded peer seat/) });
    const res = await call(`/tenants/${t}/scopes/${dev.id}/provision`, { method: 'POST' });
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/predate an environment's bounded peer seat/);
    // Not the reconcile either, which a released deployment answers by seating every declared peer.
    expect(reconciled).toEqual([]);
    expect(seated).toEqual([]);
  });

  // Last: it leaves the app with a second install.
  it('seats no peer when the install answers no held keys, or there is no single install to bound it by', async () => {
    const uat = await environment('uat');
    // A deployment built before `held`: the install's `on` reads as holding nothing.
    installPeers = [{ vertical: 'acme/ledger', calls: 'on' }];
    await reconcileEnvironmentScope(deps(), uat);
    // A second install: which one bounds the environment is not known, so neither does.
    const second = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: second, vertical: 'desk' });
    await host.admin.activateScope(staff, t, second);
    installPeers = [{ vertical: 'acme/ledger', calls: 'on', held: ['doc:read'] }];
    await reconcileEnvironmentScope(deps(), uat);
    expect(seated.map((r) => r.peerCap)).toEqual([{}, {}]);
  });
});
