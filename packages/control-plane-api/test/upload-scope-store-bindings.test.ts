import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import {
  platformActorId,
  scopeStoreScriptName,
  STORE_DRIVER_PLATFORM_REPOSITORY,
  STORE_DRIVERS,
  storeDriverReleaseDigest,
  tenantId,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import {
  createWfpUploader,
  createScopeStoreEnsurer,
  deploymentRefFor,
  STORE_RELEASE_VAR,
  DEV_ACTOR_HEADER,
  runStoreDriverRollout,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type ControlPlaneApiOptions,
} from '../src/index.js';

/**
 * L1 (RFC scope-stores §10.7) at the call sites (#2210): with a driver registered, neither upload
 * `api.ts` sends for a vertical that declares a scope store, the per-version push or the serving
 * upload, carries a `SUBSTRAT_STORE_*` binding. Driven through the real routes and the real
 * uploader (`createWfpUploader`, Cloudflare stubbed at `fetch`), so the bindings asserted are the
 * ones in the multipart metadata Cloudflare would be sent. A binding added beside either call
 * fails here, not only one added inside `verticalUploadBindings`.
 */
describe('a vertical upload carries no scope-store binding, and its store script goes first (#2210)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let bare: ReturnType<typeof createControlPlaneApi>;
  let unregistered: ReturnType<typeof createControlPlaneApi>;
  let hosted: ReturnType<typeof createControlPlaneApi>;
  let asReviewed: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };

  /** Cloudflare, as far as these uploads reach it: scripts PUT and their settings read back. */
  const scripts = new Map<string, { name: string; text?: string }[]>();
  const puts: { url: string; script: string; meta: Record<string, any> }[] = [];
  let failStorePut = false;
  /** Runs once a store script's PUT has gone through. */
  let afterStorePut: (() => Promise<void>) | undefined;

  const release = {
    entry: 'driver_counter/store.py',
    sourceCommit: 'f'.repeat(40),
    modules: [{ name: 'driver_counter/store.py', content: new TextEncoder().encode('class Store:\n    pass\n') }],
  };
  let rolledOut: typeof release | undefined = release;
  /** Bytes stored for graph that no person approved. */
  const unapproved = {
    ...release,
    modules: [{ name: 'driver_counter/store.py', content: new TextEncoder().encode('class Store:\n    unreviewed = True\n') }],
  };

  /**
   * One test driver, handed to the control plane and the store uploader as their registry
   * (`storeDrivers`, `drivers`). The reviewed `STORE_DRIVERS` is never written to. The release above
   * is recorded and approved in the directory, which is what makes it runnable (D-65).
   */
  const testDriver: StoreDriverRegistration = { driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 };
  let releaseSha: string;

  beforeAll(async () => {
    releaseSha = await storeDriverReleaseDigest(release);
    const caller = await generateScopeStoreKeyPair();
    const platform = await generateScopeStoreKeyPair();
    dir = mkdtempSync(join(tmpdir(), 'cp-upload-scope-store-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.recordStoreDriverRelease(staff, { driver: 'graph', sha256: releaseSha, sourceCommit: release.sourceCommit });
    await host.admin.approveStoreDriverRelease(staff, {
      driver: 'graph',
      sha256: releaseSha,
      reason: 'Reviewed the release bundle',
      sourceReferences: [{ repository: STORE_DRIVER_PLATFORM_REPOSITORY, commit: release.sourceCommit }],
      isolationReview: {},
      schema: 0,
      className: 'Store',
      operations: ['read'],
    });
    const common = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      storeDrivers: [testDriver],
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
    };
    app = createControlPlaneApi({
      ...common,
      // The approvals are the ones the push read from the directory under its hold.
      ensureScopeStores: ({ approvals, ...input }) => createScopeStoreEnsurer({
        accountId: 'acct',
        namespace: 'ns',
        apiToken: 'tok',
        callerPublicKeys: [caller.publicKey],
        platformPublicKeys: [platform.publicKey],
        drivers: [testDriver],
        approvals,
        loadRelease: async ({ sha256 }) => (sha256 === undefined || sha256 === releaseSha ? rolledOut : undefined),
      })(input),
    });
    // A control plane with no store uploader configured.
    bare = createControlPlaneApi(common);
    // A control plane whose registry holds no driver.
    unregistered = createControlPlaneApi({ ...common, storeDrivers: [] });
    // The hosted registration (graph under D-67), naming the verticals below as ones it serves, and
    // handed bytes no person approved.
    const servingTests = STORE_DRIVERS.map((driver) => ({ ...driver, verticals: ['store-hosted-422/crm', 'store-hosted-409/crm', 'raw-unapproved'] }));
    const hostedEnsurer = (drivers?: readonly StoreDriverRegistration[]): ControlPlaneApiOptions['ensureScopeStores'] =>
      ({ approvals, ...input }) => createScopeStoreEnsurer({
        accountId: 'acct',
        namespace: 'ns',
        apiToken: 'tok',
        callerPublicKeys: [caller.publicKey],
        platformPublicKeys: [platform.publicKey],
        ...(drivers ? { drivers } : {}),
        approvals,
        loadRelease: async () => (rolledOut ? unapproved : undefined),
      })(input);
    hosted = createControlPlaneApi({ ...common, storeDrivers: servingTests, ensureScopeStores: hostedEnsurer(servingTests) });
    // The hosted registry exactly as reviewed (`STORE_DRIVERS`), which names no vertical yet.
    const { storeDrivers: _injected, ...hostedCommon } = common;
    asReviewed = createControlPlaneApi({ ...hostedCommon, ensureScopeStores: hostedEnsurer() });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => {
    scripts.clear();
    failStorePut = false;
    afterStorePut = undefined;
    rolledOut = release;
    vi.unstubAllGlobals();
  });

  const scriptOf = (url: string) => decodeURIComponent(url.split('/scripts/')[1]!.split('/')[0]!);
  function stubCloudflare() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        const script = url.includes('/scripts/') ? scriptOf(url) : '';
        if (url.endsWith('/settings') && (init?.method ?? 'GET') === 'GET') {
          const bindings = scripts.get(script);
          return bindings ? Response.json({ result: { bindings } }) : new Response('{}', { status: 404 });
        }
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const meta = JSON.parse(await (init.body.get('metadata') as File).text());
          puts.push({ url, script, meta });
          if (failStorePut && script.startsWith('substrat-store-')) return new Response('{}', { status: 500 });
          scripts.set(script, meta.bindings ?? []);
          if (script.startsWith('substrat-store-')) await afterStorePut?.();
        }
        return new Response('{}', { status: 200 });
      }),
    );
  }

  const OWN = [
    { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
    { type: 'kv_namespace', name: 'CACHE', id: 'kv-1' },
  ];
  const push = (tenant: string, to = app) => {
    const fd = new FormData();
    fd.set(
      'manifest',
      JSON.stringify({
        version: '0.1.0',
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: OWN,
        scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
        digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      }),
    );
    fd.set('tenant', tenant);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    return to.request('/verticals/crm/deploy', { method: 'POST', headers: auth, body: fd });
  };
  const putTo = (script: string) => [...puts].reverse().find((p) => p.script === script);
  const names = (meta: Record<string, any> | undefined): string[] =>
    ((meta?.['bindings'] ?? []) as { name: string }[]).map((b) => b.name);
  const tenantIds = new Map<string, string>();
  const tenant = async (slug: string) => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug, name: slug });
    tenantIds.set(slug, id);
    return slug;
  };
  const failuresOf = async (vertical: string) => {
    // The recorder is fire-and-forget: let its write settle before reading.
    await new Promise((r) => setTimeout(r, 20));
    return host.admin.listOpsFailures(staff, { vertical });
  };

  it('the per-version push and the serving upload send the vertical’s bindings and no store binding', async () => {
    stubCloudflare();
    const res = await push(await tenant('store-upload'));
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, verticalSlug } = (await res.json()) as { id: string; verticalSlug: string };

    const promoted = await app.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: id }),
    });
    expect(promoted.status, await promoted.clone().text()).toBe(200);

    for (const script of [deploymentRefFor(verticalSlug, id), stableDeploymentRefFor(verticalSlug)]) {
      const sent = names(putTo(script)?.meta);
      expect(sent.filter((name) => name.startsWith('SUBSTRAT_STORE_')), script).toEqual([]);
      // RFC wire-signing step 2: this control plane is given no rollout (`wireUpload`), so no key
      // list, audience or state reaches either upload, and the deployment stays legacy-only
      // (upload-wire-keys.test.ts holds the rollouts that give them).
      expect(sent.filter((name) => name.startsWith('SUBSTRAT_WIRE_')), script).toEqual([]);
      // The twin: the vertical's own declared bindings are in that same upload.
      expect(sent, script).toEqual(expect.arrayContaining(['SCOPE', 'CACHE']));
    }
  });

  it('a push and a serve each start the store-script retention’s clock again (D-70, option 1)', async () => {
    stubCloudflare();
    const t = await tenant('store-quiet');
    const store = scopeStoreScriptName(`${t}/crm`, 'graph');
    const quiet = () => host.admin.storeScriptQuiet(staff, { scriptName: store });
    await host.admin.noteStoreScriptQuiet(staff, { scriptName: store, driver: 'graph', vertical: `${t}/crm` });
    const res = await push(t);
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, verticalSlug } = (await res.json()) as { id: string; verticalSlug: string };
    expect([verticalSlug, await quiet()]).toEqual([`${t}/crm`, null]);
    await host.admin.noteStoreScriptQuiet(staff, { scriptName: store, driver: 'graph', vertical: verticalSlug });
    const promoted = await app.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: id }),
    });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    expect(await quiet()).toBeNull();
  });

  it('uploads the store script before the vertical, once, at the release rolled out', async () => {
    stubCloudflare();
    const before = puts.length;
    const res = await push(await tenant('store-order'));
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, verticalSlug } = (await res.json()) as { id: string; verticalSlug: string };
    const store = scopeStoreScriptName(verticalSlug, 'graph');
    expect(puts.slice(before).map((p) => p.script)).toEqual([store, deploymentRefFor(verticalSlug, id)]);
    expect(putTo(store)!.meta.bindings).toEqual(
      expect.arrayContaining([{ type: 'plain_text', name: STORE_RELEASE_VAR, text: releaseSha }]),
    );

    // A serve puts the store script in place first too: with it gone, the promote re-creates it
    // before the serving upload. (A script already built from the same inputs is left alone;
    // store-script.test.ts holds that.)
    scripts.delete(store);
    const served = puts.length;
    const promoted = await app.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: id }),
    });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    expect(puts.slice(served).map((p) => p.script)).toEqual([store, stableDeploymentRefFor(verticalSlug)]);
  });

  it('a failed store upload stops the push before the vertical is uploaded, and is recorded', async () => {
    stubCloudflare();
    failStorePut = true;
    const before = puts.length;
    const res = await push(await tenant('store-fails'));
    expect(res.status).toBe(502);
    const sent = puts.slice(before).map((p) => p.script);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^substrat-store-graph-/);
    expect(await failuresOf('store-fails/crm')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'deploy.store-upload',
          stage: 'store-upload',
          status: 502,
          tenantId: tenantIds.get('store-fails'),
        }),
      ]),
    );
  });

  it('a failed store upload stops a promote before the serving upload, and is recorded for the owner', async () => {
    stubCloudflare();
    const res = await push(await tenant('store-serve-fails'));
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, verticalSlug } = (await res.json()) as { id: string; verticalSlug: string };
    // The script is gone and its upload now fails: the promote must not serve without it.
    scripts.delete(scopeStoreScriptName(verticalSlug, 'graph'));
    failStorePut = true;
    const before = puts.length;
    const promoted = await app.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: id }),
    });
    expect(promoted.ok, await promoted.clone().text()).toBe(false);
    const sent = puts.slice(before).map((p) => p.script);
    expect(sent).toEqual([scopeStoreScriptName(verticalSlug, 'graph')]);
    expect(sent).not.toContain(stableDeploymentRefFor(verticalSlug));
    expect(await failuresOf(verticalSlug)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'serve.store-upload',
          stage: 'store-upload',
          status: 502,
          tenantId: tenantIds.get('store-serve-fails'),
        }),
      ]),
    );
  });

  it('a driver with no release rolled out is refused (409) before any upload, and is recorded', async () => {
    stubCloudflare();
    rolledOut = undefined;
    const before = puts.length;
    const res = await push(await tenant('store-unreleased'));
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/no release rolled out/);
    expect(puts.length).toBe(before);
    expect(await failuresOf('store-unreleased/crm')).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'store-upload', status: 409 })]),
    );
  });

  it('a push waits out a rollout of its driver (409), naming no other vertical, and holds nothing after (#2300)', async () => {
    stubCloudflare();
    const rollout = ulid();
    expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: rollout, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    const before = puts.length;
    const res = await push(await tenant('store-held'));
    expect(res.status).toBe(409);
    const body = await res.text();
    expect(body).toMatch(/driver 'graph' is being rolled out; try again/);
    // The vertical asking is the only one a push answer names.
    expect(body).not.toMatch(/store-order|store-fails|store-upload\/|acme/);
    expect(puts.length).toBe(before);
    expect(await failuresOf('store-held/crm')).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'store-upload', status: 409 })]),
    );
    await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: rollout });
    const retried = await push('store-held');
    expect(retried.status, await retried.clone().text()).toBe(201);
    // The push let its shared hold go: a rollout can hold the driver now.
    expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: rollout, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: rollout });
  });

  it('a control plane with no store uploader refuses the push (501) and uploads nothing', async () => {
    stubCloudflare();
    const before = puts.length;
    const res = await push(await tenant('store-bare'), bare);
    expect(res.status).toBe(501);
    expect(await res.text()).toMatch(/uploads no store script/);
    expect(puts.length).toBe(before);
    expect(await failuresOf('store-bare/crm')).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'store-upload', status: 501 })]),
    );
  });

  // The hosted registry admits the declaration; what is missing is a release to run. Nothing is
  // uploaded and no version is published, so no scope of the vertical can come to hold a store.
  for (const [what, released, status, refusal] of [
    ['release bytes no person approved', true, 422, /has no live approval/],
    ['no release at all', false, 409, /no release rolled out/],
  ] as const) {
    it(`with the hosted registry, a push of graph with ${what} is refused (${status}) before anything is uploaded`, async () => {
      stubCloudflare();
      if (!released) rolledOut = undefined;
      const before = puts.length;
      const slug = await tenant(`store-hosted-${status}`);
      const res = await push(slug, hosted);
      expect(res.status).toBe(status);
      expect(await res.text()).toMatch(refusal);
      expect(puts.length).toBe(before);
      expect(await host.admin.listVersions(staff, `${slug}/crm`)).toEqual([]);
    });
  }

  // The raw publish of a version row (`POST /verticals/:slug/versions`) records its store bindings for
  // the vertical's whole lifecycle, so it puts the store scripts in place first, as a push does.
  const publish = async (to: typeof app, slug: string) => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const id = ulid();
    return to.request(`/verticals/${slug}/versions`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        verticalSlug: slug,
        version: '0.1.0',
        manifestDigest: 'm1',
        permissionDigest: 'p1',
        migrationDigest: 'g1',
        deploymentRef: `${slug}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({
          version: '0.1.0',
          entry: 'worker.js',
          compatibilityDate: '2025-01-01',
          scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
          digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        }),
      }),
    });
  };
  it('a raw version publish that declares graph puts its store script first, and with no approved release publishes nothing', async () => {
    stubCloudflare();
    const before = puts.length;
    const refused = await publish(hosted, 'raw-unapproved');
    expect(refused.status).toBe(422);
    expect(await refused.text()).toMatch(/has no live approval/);
    expect(puts.length).toBe(before);
    expect(await host.admin.listVersions(staff, 'raw-unapproved')).toEqual([]);
    expect(await host.admin.verticalScopeStores(staff, 'raw-unapproved')).toEqual([]);
    // The twin: with an approved release rolled out, the script goes up and the version is published.
    const published = await publish(app, 'raw-approved');
    expect(published.status, await published.clone().text()).toBe(201);
    expect(putTo(scopeStoreScriptName('raw-approved', 'graph'))?.meta).toBeDefined();
  });

  // #2816: a rollout started after the store script went up and before the version records its
  // stores would walk a fleet without this vertical and leave its script on the previous release.
  // The rollout runs for real, against the same directory, at the moment the publish starts.
  for (const [via, send] of [
    ['a push', async () => [await push(await tenant('store-gap')), 'store-gap/crm'] as const],
    ['a raw version publish', async () => [await publish(app, 'raw-gap'), 'raw-gap'] as const],
  ] as const) {
    it(`a rollout that starts between ${via}'s store upload and its publish waits (409), and walks the vertical after`, async () => {
      stubCloudflare();
      const rollout = () =>
        runStoreDriverRollout({
          admin: host.admin, actor: staff, registration: testDriver, sha256: releaseSha, action: 'rollout',
          ensure: async () => true,
          ensureCanary: async () => { throw new Error('a refused rollout reaches no canary'); },
          callCanary: async () => undefined,
        });
      const rollouts = (await host.admin.storeDriverState(staff, 'graph')).rollouts.length;
      const real = host.admin.publishVersion.bind(host.admin);
      let inGap: unknown;
      const spy = vi.spyOn(host.admin, 'publishVersion').mockImplementationOnce(async (...args) => {
        inGap = await rollout().then(() => 'ran', (e: unknown) => e);
        return real(...args);
      });
      try {
        const [res, slug] = await send();
        expect(res.status, await res.clone().text()).toBe(201);
        expect(inGap).toMatchObject({ status: 409, message: expect.stringMatching(/is being rolled out or an app declaring it is being pushed/) });
        expect((await host.admin.storeDriverState(staff, 'graph')).rollouts).toHaveLength(rollouts);
        // The push let its hold go, and the next rollout's walk names the vertical.
        const page = await host.admin.storeDriverRolloutPending(staff, { driver: 'graph', sha256: releaseSha, action: 'rollout', limit: 300 });
        expect(page.verticals.map((v) => v.vertical)).toContain(slug);
      } finally {
        spy.mockRestore();
      }
    });
  }

  // #2816: the hold has to be live when the version is recorded, or a rollout could have walked
  // without it. Its row is gone once the store script is up (as an expired one is dropped), so the
  // renew before the record refuses, nothing is published, and the same label goes through after.
  for (const [via, send] of [
    ['a push', async () => [await push('store-lapse'), 'store-lapse/crm'] as const],
    ['a raw version publish', async () => [await publish(app, 'raw-lapse'), 'raw-lapse'] as const],
  ] as const) {
    it(`${via} whose store hold lapsed before its version was recorded is refused (409), and publishes nothing`, async () => {
      stubCloudflare();
      if (!tenantIds.has('store-lapse')) await tenant('store-lapse');
      const holds = vi.spyOn(host.admin, 'holdStoreDriver');
      afterStorePut = async () => {
        const [, taken] = holds.mock.calls.find(([, input]) => input.mode === 'shared')!;
        await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: taken.holder });
      };
      try {
        const [res, slug] = await send();
        expect(res.status).toBe(409);
        expect(await res.text()).toMatch(/hold on scope store driver 'graph' lapsed before the version was recorded/);
        expect(await host.admin.listVersions(staff, slug)).toEqual([]);
      } finally {
        holds.mockRestore();
        afterStorePut = undefined;
      }
      const [retried] = await send();
      expect(retried.status, await retried.clone().text()).toBe(201);
    });
  }

  // D-67's narrow first use, held by the registration: graph serves only the verticals it names.
  it('with the hosted registry as reviewed, a push of graph from a vertical it does not name is refused (403) before anything is uploaded', async () => {
    stubCloudflare();
    const before = puts.length;
    const slug = await tenant('store-unnamed');
    const res = await push(slug, asReviewed);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/driver 'graph' does not serve app 'store-unnamed\/crm'/);
    expect(puts.length).toBe(before);
    expect(await host.admin.listVersions(staff, `${slug}/crm`)).toEqual([]);
  });

  it('with no driver registered, the same push is refused before anything is uploaded', async () => {
    stubCloudflare();
    const before = puts.length;
    const res = await push(await tenant('store-refused'), unregistered);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/not registered/);
    expect(puts.length).toBe(before);
  });
});
