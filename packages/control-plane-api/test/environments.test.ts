import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ENVIRONMENT_CONTRACT_BINDINGS_WAIT, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type AppEnvironmentView, type ScopeDumpTable } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * An app's environments over the control plane's API (D-83, #3530 step 3): production is listed
 * first with no step by anyone, a pinned preview is named one, and the preview routes keep an
 * environment's preview pinned and refuse to reap it from under its name.
 */
describe('an app\'s environments over the API (D-83)', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const prod = scopeId.parse(ulid());
  const staging = scopeId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let versionId: string;

  const fakeVertical = {
    exportScope: async (): Promise<ScopeDumpTable[]> => [],
    ...NO_SERVICE_ACCOUNTS,
    restoreScope: async (_t: string, _s: string, tables: ScopeDumpTable[]) => ({ tables: tables.length }),
    deleteScope: async () => undefined,
  } as unknown as VerticalClient;

  const call = (path: string, init: RequestInit = {}) => app.request(path, { headers, ...init });
  const environments = async () => (await (await call('/verticals/desk/environments')).json()) as AppEnvironmentView[];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-environments-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.registerVertical(staff, { slug: 'desk', name: 'desk', source: 'cli', ownerTenant: t });
    versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: 'desk', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, versionId);
    // The install, provisioned as it is today, and a pinned preview tagged `staging` beside it.
    await host.provisionScope(staff, { tenantId: t, scopeId: prod, vertical: 'desk' });
    await host.admin.activateScope(staff, t, prod);
    await host.provisionScope(staff, { tenantId: t, scopeId: staging, vertical: 'desk', kind: 'preview', slug: 'desk--staging' });
    await host.admin.activateScope(staff, t, staging);
    await host.admin.bindScopeVersion(staff, t, staging, versionId);
    await host.admin.bindHostname(staff, {
      hostname: 'desk-acme--staging.global.substrat.run', tenantId: t, scopeId: staging, surface: 'app', region: null, canonical: true,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists production alone for an app that runs today, names a pinned preview, and refuses production', async () => {
    expect((await environments()).map((e) => [e.name, e.production, e.scopeIds])).toEqual([['prod', true, [prod]]]);

    const define = (name: string) => call('/verticals/desk/environments', { method: 'POST', body: JSON.stringify({ name }) });
    expect((await define('staging')).status).toBe(201);
    expect((await define('staging')).status).toBe(200);
    expect((await define('prod')).status).toBe(400);
    expect((await define('nothing')).status).toBe(404);

    const [first, second] = await environments();
    expect(first).toMatchObject({ name: 'prod', versionId: null, hostname: null });
    expect(second).toMatchObject({
      name: 'staging', production: false, scopeIds: [staging], versionId,
      hostname: 'desk-acme--staging.global.substrat.run', url: 'https://desk-acme--staging.global.substrat.run',
    });
  });

  it('gives a named environment connections of its own, as a choice, and refuses production and a bad body (#3530 step 6)', async () => {
    const effects = (name: string, body: unknown) => call(`/verticals/desk/environments/${name}/effects`, { method: 'PUT', body: JSON.stringify(body) });
    expect((await environments()).find((e) => e.name === 'staging')?.effects).toBe('none');
    expect(await (await effects('staging', { effects: 'own-connections' })).json()).toEqual({ name: 'staging', effects: 'own-connections', changed: true, before: 'none' });
    expect(await host.admin.connectionReach(staff, t, staging)).toBe('own');
    expect((await environments()).find((e) => e.name === 'staging')?.effects).toBe('own-connections');
    expect((await effects('prod', { effects: 'none' })).status).toBe(404);
    expect((await effects('nothing', { effects: 'own-connections' })).status).toBe(404);
    expect((await effects('staging', { effects: 'everything' })).status).toBe(400);
    expect(await (await effects('staging', { effects: 'none' })).json()).toMatchObject({ changed: true, before: 'own-connections' });
    expect(await host.admin.connectionReach(staff, t, staging)).toBe('none');
    expect(await host.admin.connectionReach(staff, t, prod)).toBe('all');
  });

  it('answers connector calls from recordings only on a plane switched to, and lets an environment leave it on any (D-93 Q4)', async () => {
    const on = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      environmentRecordedConnections: true,
    });
    const choose = (api: typeof app, effects: string) =>
      api.request('/verticals/desk/environments/staging/effects', { headers, method: 'PUT', body: JSON.stringify({ effects }) });
    expect((await choose(app, 'recorded-connections')).status).toBe(422);
    expect((await environments()).find((e) => e.name === 'staging')?.effects).toBe('none');
    expect((await choose(on, 'recorded-connections')).status).toBe(200);
    expect((await environments()).find((e) => e.name === 'staging')?.effects).toBe('recorded-connections');
    expect(await (await choose(app, 'none')).json()).toMatchObject({ changed: true, before: 'recorded-connections' });
  });

  it('keeps a scrubbed connector recording for a named environment, and refuses production, a raw one and a bad provider (D-93 Q3)', async () => {
    const recording = { version: 1, scrubbed: true, calls: [{ request: { method: 'GET', url: 'https://box.example/me', headers: {}, body: null }, response: { status: 200, headers: {}, body: null } }] };
    const at = (name: string, provider = 'acme.box') => `/verticals/desk/environments/${name}/connector-recordings/${provider}`;
    const put = (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify({ recording: body }) });
    const held = async () => (await environments()).find((e) => e.name === 'staging')?.connectorRecordings;

    expect((await put(at('staging'), { ...recording, scrubbed: false })).status).toBe(400);
    expect((await put(at('staging', 'Acme'), recording)).status).toBe(400);
    expect((await put(at('prod'), recording)).status).toBe(404);
    expect(await held()).toBeUndefined();

    expect(await (await put(at('staging'), recording)).json()).toEqual({ name: 'staging', provider: 'acme.box', recorded: true, calls: 1, changed: true });
    expect(await held()).toEqual(['acme.box']);
    expect(await (await call(at('staging'), { method: 'DELETE' })).json()).toEqual({ name: 'staging', provider: 'acme.box', recorded: false, changed: true });
    expect(await held()).toBeUndefined();
  });

  it('pairs a named environment with another of a target app only on a plane switched to, and undoes one on any (D-83, #3530)', async () => {
    const on = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      environmentPeerPairs: true,
    });
    const path = '/verticals/desk/environments/staging/peer-pairs/acme/ledger';
    const pair = (api: typeof app, environment: string) => api.request(path, { headers, method: 'PUT', body: JSON.stringify({ environment }) });
    const peerPairs = async () => (await environments()).find((e) => e.name === 'staging')?.peerPairs;

    // Off: refused, and the environment stays paired by name.
    expect((await pair(app, 'qa')).status).toBe(422);
    expect(await peerPairs()).toBeUndefined();

    // On: paired, with the target's tenant-qualified name taken whole; production is never a pair.
    expect(await (await pair(on, 'qa')).json()).toEqual({ name: 'staging', target: 'acme/ledger', pair: 'qa', changed: true, before: null });
    expect(await peerPairs()).toEqual({ 'acme/ledger': 'qa' });
    expect((await pair(on, 'prod')).status).toBe(400);

    // Undone on the plane that is off.
    expect(await (await app.request(path, { headers, method: 'DELETE' })).json()).toEqual({ name: 'staging', target: 'acme/ledger', pair: null, changed: true, before: 'qa' });
    expect(await peerPairs()).toBeUndefined();
  });

  // D-83 with D-89, fail closed: a plane whose tenants' reconciles do not run from their alarms binds an
  // environment for no contract, and defining one of an app taking part in a contract binding says why.
  it('says that an environment\'s contract bindings wait for the switch, only on a plane without it and only for a bound app', async () => {
    const on = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      environmentContractBindings: true,
    });
    const preview = async (name: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'desk', kind: 'preview', slug: `desk--${name}` });
      await host.admin.activateScope(staff, t, s);
    };
    // This plane has no deployment to seat a preview with, so each answer also says that; only the wait is asked.
    const waits = async (api: typeof app, name: string) =>
      ((await (await api.request('/verticals/desk/environments', { headers, method: 'POST', body: JSON.stringify({ name }) })).json()) as { notes?: string[] })
        .notes?.includes(ENVIRONMENT_CONTRACT_BINDINGS_WAIT) ?? false;
    for (const name of ['qa', 'uat', 'dev']) await preview(name);
    try {
      // Not bound for a contract: nothing to say.
      expect(await waits(app, 'qa')).toBe(false);
      await host.admin.setPeerBinding(staff, t, prod, 'desk', prod, ['@acme/orders@1']);
      expect(await waits(app, 'uat')).toBe(true);
      expect(await waits(on, 'dev')).toBe(false);
    } finally {
      // The next case lists this app's environments: leave none of these behind.
      await host.admin.setPeerBinding(staff, t, prod, 'desk', null);
      for (const name of ['qa', 'uat', 'dev']) await call(`/verticals/desk/environments/${name}`, { method: 'DELETE' });
    }
  });

  it('keeps an environment\'s preview pinned and unreaped until the name is taken off', async () => {
    const withTtl = await call('/verticals/desk/previews', {
      method: 'POST', body: JSON.stringify({ tag: 'staging', versionId, empty: true, ttlHours: 24 }),
    });
    expect(withTtl.status).toBe(409);
    expect((await call('/verticals/desk/previews/staging', { method: 'DELETE' })).status).toBe(409);
    expect((await host.admin.getScopeRecord(staff, t, staging))?.expiresAt).toBeNull();

    expect(await (await call('/verticals/desk/environments/staging', { method: 'DELETE' })).json()).toEqual({ removed: true });
    expect((await environments()).map((e) => e.name)).toEqual(['prod']);
    expect(await (await call('/verticals/desk/previews/staging', { method: 'DELETE' })).json()).toMatchObject({ deleted: staging });
  });
});
