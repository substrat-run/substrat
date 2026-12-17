import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { runPlatformSweep, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import {
  DEV_ACTOR_HEADER,
  reconcileOutcomeOf,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  switchCarryFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';

/**
 * App contracts step 5b: whatever moved a contract binding while the offering install could not be
 * told, its receipt names another list than the directory holds, so the sweep reconciles it and only
 * it. The offering app's deployment is a stand-in that records the list each reconcile hands it, as
 * its markers would follow it.
 */
describe('a contract binding the offering install was not told of is delivered by the sweep', () => {
  const SECRET = 'contract-binding-converge-secret';
  const PERSON = '@substrat/identity.person@1';
  const TITLES = '@shelf/titles@1';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asTenant: Record<string, string>;
  let shelf: ScopeId;
  let label: ScopeId;
  /** A plugin as `label` is, which also takes its people from `shelf`. */
  let badge: ScopeId;
  let installed: (slug: string, model: Record<string, unknown>, more?: Record<string, unknown>) => Promise<ScopeId>;
  let member: { input: object; output: object };

  /** The contracts each install was last handed, by the calling install. */
  const door = new Map<string, Record<string, string[]>>();
  let down = false;
  const deployment = new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (_url: unknown, init?: RequestInit) => {
      if (down) return new Response('unreachable', { status: 503 });
      const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string; contractBindings: { callerScopeId: string; contracts: string[] }[] };
      door.set(body.scopeId, Object.fromEntries(body.contractBindings.map((b) => [b.callerScopeId, b.contracts])));
      return Response.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: null, contractBindings: { bound: 0, unbound: 0 } });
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
        const answer = await deployment.reconcileInstance({ ...node, ...(await switchCarryFor(host.admin, staff, node)) });
        return reconcileOutcomeOf(undefined, answer, await host.admin.listEntitlements(staff, tenant));
      },
    });
    return due;
  };
  const bind = async () =>
    (await (await app.request(`/tenants/${t}/scopes/${label}/contract-bindings`, { method: 'POST', headers: asTenant, body: '{}' })).json()) as {
      bindings: { written: unknown; seated: { outcome: string } }[];
    };
  const pick = async (targetScopeId: ScopeId | null) => {
    const res = await app.request(`/tenants/${t}/scopes/${label}/peer-bindings`, {
      method: 'PUT', headers: asTenant, body: JSON.stringify({ vertical: 'shelf', targetScopeId }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-contract-converge-'));
    host = new SqliteScopeHost({
      dir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['store'] }, { name: 'store', modules: [] }] },
    });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      resolveVerticalRef: async () => deployment,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };

    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    member = { input: shape, output: shape };
    installed = async (slug: string, model: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t, listed: true });
      const version = ulid();
      await host.admin.publishVersion(staff, {
        id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${slug}-v1`, // Whole, since a reconcile reads the version's reviewed shapes off it.
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-01-01', doClasses: ['ScopeDO'], calls: [],
          digests: { manifest: `m-${slug}`, permission: 'p', migration: 'g' }, model: { entities: {}, ...model }, ...more,
        }),
      });
      await host.admin.admitVersion(staff, version).catch(() => undefined);
      const ref = stableDeploymentRefFor(slug);
      await host.admin.setVerticalServing(staff, slug, { ref, versionId: version, doClasses: ['ScopeDO'], migrationTag: 'v1' });
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug });
      await host.admin.activateScope(staff, t, id);
      await host.admin.setScopeServingRef(staff, t, id, ref);
      await host.admin.bindScopeVersion(staff, t, id, version);
      return id;
    };
    shelf = await installed('shelf', {
      offers: {
        [PERSON]: { operations: { resolve: { operation: 'shelf/resolve', ...member } } },
        [TITLES]: { operations: { page: { operation: 'shelf/page', ...member } } },
      },
    });
    const plugin = { plugin: true, uses: { [PERSON]: { operations: { resolve: member } } } };
    label = await installed('label', plugin);
    badge = await installed('badge', plugin, { calls: ['shelf'], people: { master: 'shelf' } });
    await sweep();
    expect(await sweep()).toEqual([]);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('after a first seat that failed, a resumed caller, an install archived and back, and a binding made again on the panel', async () => {
    const handed = () => door.get(shelf);
    const bound = { [label]: [PERSON] };

    // The first seat fails: the row is written, and the binding is delivered by the next pass, once.
    down = true;
    expect((await bind()).bindings).toMatchObject([{ written: { app: 'shelf' }, seated: { outcome: 'pending', reason: 'failed' } }]);
    down = false;
    expect(await sweep()).toEqual([shelf]);
    expect(handed()).toEqual(bound);
    expect(await sweep()).toEqual([]);
    // Asked again, the route seats what it holds, though nothing is written.
    door.clear();
    expect((await bind()).bindings).toMatchObject([{ written: null, seated: { outcome: 'applied' } }]);
    expect(handed()).toEqual(bound);

    // Suspended, the caller keeps its place in the list, whoever reconciles the offering install meanwhile.
    await host.admin.suspendScope(staff, t, label);
    expect(await sweep()).toEqual([]);
    await host.admin.unsuspendScope(staff, t, label);

    // Archived, it goes; back, it is bound again.
    await host.admin.archiveScope(staff, t, label);
    expect(await sweep()).toEqual([shelf]);
    expect(handed()).toEqual({});
    await host.admin.unarchiveScope(staff, t, label);
    expect(await sweep()).toContain(shelf);
    expect(handed()).toEqual(bound);

    // The offering install archived and back: the row naming it stopped working, so its door lets go,
    // and binding again is what makes it work.
    await host.admin.archiveScope(staff, t, shelf);
    await host.admin.unarchiveScope(staff, t, shelf);
    expect(await sweep()).toContain(shelf);
    expect(handed()).toEqual({});
    await bind();
    expect(handed()).toEqual(bound);

    // Cleared and picked again on the peers panel, with the install unreachable both times. The pick
    // names an install, and binds what the app uses: not every contract that install offers.
    down = true;
    await pick(null);
    await pick(shelf);
    expect(await host.admin.peerBinding(staff, t, label, 'shelf')).toMatchObject({ targetScopeId: shelf, contracts: [PERSON] });
    await pick(null);
    down = false;
    expect(await sweep()).toEqual([shelf]);
    expect(handed()).toEqual({});
    await pick(shelf);
    expect(handed()).toEqual(bound);
    expect(await sweep()).toEqual([]);
  });

  it('a plugin whose people come from the app is refused a store of it by name and on the panel, and nothing is written (D-94)', async () => {
    const store = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: store, vertical: 'shelf', scopeType: 'store', parentScopeId: shelf });
    await host.admin.activateScope(staff, t, store);
    const home = (await host.admin.getScopeRecord(staff, t, shelf))!;
    await host.admin.setScopeServingRef(staff, t, store, home.servingRef!);
    await host.admin.bindScopeVersion(staff, t, store, home.verticalVersionId!);
    const refused = async (method: string, path: string, body: object) => {
      const res = await app.request(`/tenants/${t}/scopes/${badge}/${path}`, { method, headers: asTenant, body: JSON.stringify(body) });
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('people_at_home_scope')]);
    };
    await refused('POST', 'contract-bindings', { host: store });
    await refused('PUT', 'peer-bindings', { vertical: 'shelf', targetScopeId: store });
    expect(await host.admin.peerBindings(staff, t, badge)).toEqual([]);
    // The twin: the same store hosts a plugin that takes no people from the app.
    await host.admin.setPeerBinding(staff, t, label, 'shelf', null);
    const bound = await app.request(`/tenants/${t}/scopes/${label}/contract-bindings`, { method: 'POST', headers: asTenant, body: JSON.stringify({ host: store }) });
    expect(bound.status, await bound.clone().text()).toBe(200);
    expect((await host.admin.peerBindings(staff, t, label)).map((b) => b.targetScopeId)).toEqual([store]);
  });

  it("leaves an optional use unbound where its one fitting install would take a contract another app's row holds (D-89)", async () => {
    const reader = await installed('reader', { uses: { [TITLES]: { optional: true, operations: { page: member } } } }, { calls: ['shelf'] });
    await host.admin.setPeerBinding(staff, t, reader, 'label', label, [TITLES]);
    const held = await host.admin.peerBindings(staff, t, reader);

    const res = await app.request(`/tenants/${t}/scopes/${reader}/contract-bindings`, { method: 'POST', headers: asTenant, body: '{}' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await host.admin.peerBindings(staff, t, reader)).toEqual(held);
  });
});
