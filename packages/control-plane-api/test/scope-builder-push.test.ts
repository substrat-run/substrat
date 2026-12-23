import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  BUILDER_LOGIN_FIELD,
  BUILT_FOR_SCOPE_HEADER,
  STUDIO_BUILDER_ANSWER_TTL_MS,
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  appContractsOf,
  migrationDigestOf,
  platformActorId,
  scopeId,
  studioBuilderInput,
  studioBuilderOutput,
  tenantId,
  z,
  type EmittedAppContracts,
  type SourceBuildService,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, createControlPlaneApi, mintScopeBuilderToken, scopeBuilderTokenAuth, UNSAFE_devPlatformActorAuth, type ControlPlaneApiOptions } from '../src/index.js';
import { STILL_MAY_BUILD_RETRY_MS, STILL_MAY_BUILD_TRIES } from '../src/studio-builder.js';

/**
 * D-94: a person the app holding a scope let build pushes with a scope-builder credential, and the
 * control plane holds the bounds: only a plugin, only uses the app serving the scope offers, only
 * an app recorded as built for that scope, no other app named, and only the deploy routes. The first push records the
 * scope on the app. The source build is a fake whose manifest carries the model's contracts.
 */
const CONTRACT = '@acme/shop.hooks@1';
const hookInput = z.object({ orderId: z.string() });
const hookOutput = z.object({ ok: z.boolean() });
const HOST_VERSION = 'v-host';

const hostModel = appContractsOf(
  {
    'shop/on-order': { input: hookInput, output: hookOutput },
    'shop/may-build': { input: studioBuilderInput, output: studioBuilderOutput },
  },
  {
    offers: {
      [CONTRACT]: { operations: { onOrder: 'shop/on-order' } },
      [STUDIO_BUILDER_CONTRACT]: { operations: { [STUDIO_BUILDER_MEMBER]: 'shop/may-build' } },
    },
  },
);
const LOGIN = { issuer: 'https://login.acme.test', sub: 'owner-1', verifiedEmail: 'owner@corner.test' };
const pluginModel = (contract = CONTRACT): EmittedAppContracts =>
  appContractsOf({}, { plugin: true, uses: { [contract]: { operations: { onOrder: { input: hookInput, output: hookOutput } } } } });

describe('a scope builder’s push (D-94)', () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const store = scopeId.parse(ulid());
  const secret = 'scope-builder-test';
  const deploy = vi.fn(async () => {});
  const record = vi.fn<SourceBuildService['record']>(async () => null);
  let model: EmittedAppContracts | null;
  let calls: string[];
  let imports: { from: string; type: string; schemaVersion: number; declaredBy: string[] }[];
  let now: number;
  let built: () => Promise<unknown>;
  /** The app's answer to whether the person may build, asked before the publish (#4443). */
  const ask = vi.fn<NonNullable<ControlPlaneApiOptions['askStudioBuilder']>>();

  /** Said once a build is published or ended, which a newer one of the same app waits for (#4443). */
  const over = vi.fn<NonNullable<SourceBuildService['over']>>();

  const build = vi.fn<SourceBuildService['build']>(async (_tenant, _slug, input) => {
    await built();
    const form = new FormData();
    form.set('manifest', JSON.stringify({
      version: input.version, entry: 'worker.js', compatibilityDate: '2026-06-01',
      doClasses: [], bindings: [], migrations: [],
      calls,
      registry: { permissions: [], roles: [], entityGrants: [], imports },
      digests: { manifest: 'manifest', permission: 'permission', migration: await migrationDigestOf({ doClasses: [], migrations: [] }) },
      ...(model ? { model: { entities: {}, ...model } } : {}),
      build: { id: 'build-1', projectId: 'project-1', revision: 'a'.repeat(40), toolchain: 'pinned-toolchain' },
    }));
    form.set('worker.js', new Blob(['export default {fetch(){return new Response("built")}}'], { type: 'application/javascript+module' }), 'worker.js');
    return { form, projectId: 'project-1', revision: 'a'.repeat(40), dataLoss: { status: 'passed', authored: 0 }, usage: { buildId: 'build-1', ms: 1 } };
  });

  const token = (scope = store, at = now) =>
    mintScopeBuilderToken(secret, { tenantId: tenant, tenantSlug: 'acme', scopeId: scope, ...LOGIN }, at, STUDIO_BUILDER_ANSWER_TTL_MS);
  const push = async (slug: string, version: string, credential?: string) =>
    app.request(`/verticals/${slug}/deploy`, {
      method: 'POST',
      headers: { 'x-service-token': credential ?? (await token()), 'content-type': 'application/json' },
      body: JSON.stringify({ version, revision: 'a'.repeat(40) }),
    });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'scope-builder-push-'));
    host = new SqliteScopeHost({ dir: root });
    now = Date.now();
    model = pluginModel();
    calls = ['acme/shop'];
    imports = [];
    built = async () => {};
    build.mockClear(); deploy.mockClear(); record.mockClear();
    over.mockReset(); over.mockResolvedValue(undefined);
    ask.mockReset(); ask.mockResolvedValue({ allowed: true });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'acme/shop', name: 'Shop', source: 'cli', ownerTenant: tenant });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: store, vertical: 'acme/shop' });
    await host.admin.activateScope(staff, tenant, store);
    // The directory records no version for a scope provisioned here; the host app runs HOST_VERSION.
    const scopeRecord = host.admin.getScopeRecord.bind(host.admin);
    vi.spyOn(host.admin, 'getScopeRecord').mockImplementation(async (a, t, s) => {
      const found = await scopeRecord(a, t, s);
      return found ? { ...found, verticalVersionId: HOST_VERSION } : found;
    });
    const manifestOf = host.admin.versionManifest.bind(host.admin);
    vi.spyOn(host.admin, 'versionManifest').mockImplementation(async (a, slug, v) =>
      v === HOST_VERSION ? JSON.stringify({ model: hostModel }) : manifestOf(a, slug, v));
    Object.assign(host.admin, { scopeSignIn: async () => ({ issuer: LOGIN.issuer, clientId: 'shop-client' }) });
    app = createControlPlaneApi({
      host,
      askStudioBuilder: ask,
      stillMayBuildRetryMs: 1,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: scopeBuilderTokenAuth(secret, staff, () => now),
      sourceBuilds: { build, over, projects: vi.fn(), record, changes: vi.fn() },
      deployVertical: deploy,
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('publishes a plugin bound to the app serving the scope, records the scope, and takes a later push of it', async () => {
    const first = await push('board', '1.0.0');
    expect(first.status, await first.clone().text()).toBe(201);
    // D-84: the registry row carries the plugin mark the install catalog asks the preflight by.
    expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'acme/board')).toMatchObject({ builtForScope: store, plugin: true });
    expect((await push('board', '1.0.1')).status).toBe(201);
    expect(deploy).toHaveBeenCalledTimes(2);
    // Built from the scope's own studio workspace, never the tenant's, and followed there too.
    expect(build.mock.calls.map((call) => call[4])).toEqual([store, store]);
    expect((await app.request('/verticals/board/deploy/b1', { headers: { 'x-service-token': await token() } })).status).toBe(404);
    expect(record).toHaveBeenCalledWith(tenant, 'b1', store);
  });

  it('accepts a build that asks to be, and judges its release within the scope’s bounds when the builder hands it over (D-66)', async () => {
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'build-1' }));
    app = createControlPlaneApi({
      host, askStudioBuilder: ask, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: scopeBuilderTokenAuth(secret, staff, () => now),
      sourceBuilds: { build, projects: vi.fn(), record, changes: vi.fn(), accept }, deployVertical: deploy,
    });
    const accepted = await app.request('/verticals/board/deploy', {
      method: 'POST',
      headers: { 'x-service-token': await token(), 'content-type': 'application/json', prefer: 'respond-async' },
      body: JSON.stringify({ version: '1.0.0', revision: 'a'.repeat(40) }),
    });
    expect(accepted.status, await accepted.clone().text()).toBe(202);
    expect(accept.mock.calls[0]!.slice(0, 2)).toEqual([tenant, 'acme/board']);
    expect(accept.mock.calls[0]![3]).toEqual({ actor: staff, builtForScope: store, login: LOGIN });
    expect(build).not.toHaveBeenCalled();

    // The builder's own call, as staff, naming the scope the build was accepted for.
    const handOver = async (slug = 'acme/board', login: unknown = LOGIN) => {
      const { form, ...result } = await build(tenant, slug, { version: '1.0.0' } as never);
      form.set('buildResult', JSON.stringify(result));
      form.set('tenant', tenant);
      if (login) form.set(BUILDER_LOGIN_FIELD, JSON.stringify(login));
      return app.request(`/verticals/${encodeURIComponent(slug)}/builds/build-1/release`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, [BUILT_FOR_SCOPE_HEADER]: store }, body: form,
      });
    };
    model = null;
    expect((await handOver()).status).toBe(403);
    model = pluginModel();
    expect((await handOver('acme/shop')).status).toBe(403);
    // #4443: a build that names nobody to ask about, one the app now says no to, and one it does not answer for.
    // The last is the builder's to hand over again, so it is asked about once here; the others are over.
    expect((await handOver('acme/board', null)).status).toBe(403);
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce({ allowed: false });
    const refused = await handOver();
    expect([refused.status, ((await refused.json()) as { detail: string }).detail]).toEqual([403, expect.stringMatching(/you may no longer build here/)]);
    ask.mockRejectedValueOnce(new Error(`no answer for ${LOGIN.verifiedEmail}`));
    expect((await handOver()).status).toBe(503);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(deploy).not.toHaveBeenCalled();
    const published = await handOver();
    expect(published.status, await published.clone().text()).toBe(201);
    expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'acme/board')?.builtForScope).toBe(store);
  });

  it('asks the app again before a waited-for build is published, about the login the app was first asked about (#4443)', async () => {
    built = async () => { expect(ask).not.toHaveBeenCalled(); };
    ask.mockResolvedValueOnce({ allowed: false });
    const refused = await push('board', '1.0.0');
    expect([refused.status, ((await refused.json()) as { detail: string }).detail]).toEqual([403, expect.stringMatching(/you may no longer build here.*nothing was published/)]);
    expect(deploy).not.toHaveBeenCalled();
    expect(ask.mock.calls.map(([scope, operation, input]) => [scope.id, operation, input])).toEqual([[store, 'shop/may-build', { ...LOGIN, scopeId: store }]]);
    built = async () => {};
    // An answer a later try gets is the answer; the version is free, since nothing was published.
    ask.mockRejectedValueOnce(new Error('down'));
    expect((await push('board', '1.0.0')).status).toBe(201);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('publishes nothing when the app does not answer, after as many tries as a hand-over has, and names nobody in what it says (#4443)', async () => {
    expect([STILL_MAY_BUILD_TRIES, STILL_MAY_BUILD_RETRY_MS]).toEqual([5, 30_000]);
    const said: unknown[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => void said.push(line));
    ask.mockRejectedValue(new Error(`no answer for ${LOGIN.sub} (${LOGIN.verifiedEmail}) at ${LOGIN.issuer}`));
    const unanswered = await push('board', '1.0.0');
    expect(unanswered.status).toBe(503);
    expect(ask).toHaveBeenCalledTimes(STILL_MAY_BUILD_TRIES);
    expect(deploy).not.toHaveBeenCalled();
    // Formatted as a console does: JSON leaves out an Error's message and stack.
    const text = inspect([said, await unanswered.text(), await host.admin.listOpsFailures(staff, {})], { depth: null, maxStringLength: null, maxArrayLength: null });
    expect(text).toContain('could not say whether you may still build here');
    for (const named of Object.values(LOGIN)) expect(text).not.toContain(named);
  });

  it('says a waited-for build is over once it is published or ended, and not while the app is asked (#4443)', async () => {
    const order: string[] = [];
    over.mockImplementation(async (...build) => { order.push(`over ${build.join(' ')}`); throw new Error('the builder is down'); });
    deploy.mockImplementation(async () => { order.push('publish'); });
    ask.mockImplementation(async () => {
      order.push('ask');
      if (order.length === 1) throw new Error('down');
      return { allowed: order.length < 4 };
    });
    const said = `over ${tenant} build-1 ${store}`;
    // The builder not taking it changes no answer.
    expect((await push('board', '1.0.0')).status).toBe(201);
    expect((await push('board', '1.0.1')).status).toBe(403);
    expect(order).toEqual(['ask', 'ask', 'publish', said, 'ask', said]);
    deploy.mockReset(); deploy.mockResolvedValue(undefined);
  });

  it('starts no build for an app that is not theirs, since a build saves its source', async () => {
    await host.admin.registerVertical(staff, { slug: 'acme/board', name: 'Board', source: 'cli', ownerTenant: tenant, builtForScope: scopeId.parse(ulid()) });
    expect([(await push('shop', '1.0.0')).status, (await push('board', '1.0.0')).status]).toEqual([403, 403]);
    // Nor for a scope that is not open any more: its source would be kept for a place that is gone.
    await host.admin.archiveScope(staff, tenant, store);
    expect((await push('till', '1.0.0')).status).toBe(403);
    expect(build).not.toHaveBeenCalled();
  });

  it('publishes nothing into an app its tenant registered while the bundle was uploading', async () => {
    deploy.mockImplementationOnce(async () => {
      await host.admin.registerVertical(staff, { slug: 'acme/board', name: 'acme/board', source: 'cli', ownerTenant: tenant });
    });
    expect((await push('board', '1.0.0')).status).toBe(409);
    expect(deploy).toHaveBeenCalledTimes(1);
    expect(await host.admin.listVersions(staff, 'acme/board')).toEqual([]);
  });

  it.each([
    ['an app that is not a plugin', () => { model = null; return push('board', '1.0.0'); }, 403],
    ['a use the app serving the scope does not offer', () => { model = pluginModel('@acme/other.hooks@1'); return push('board', '1.0.0'); }, 403],
    ['a call to another app of the tenant', () => { calls = ['acme/shop', 'crm']; return push('board', '1.0.0'); }, 403],
    ['an event taken by name, from the host app too', () => { imports = [{ from: 'acme/shop', type: 'shop.ordered', schemaVersion: 1, declaredBy: ['@acme/board'] }]; return push('board', '1.0.0'); }, 403],
    ['an app registered to somebody else while it was built', async () => {
      built = () => host.admin.registerVertical(staff, { slug: 'acme/board', name: 'Board', source: 'cli', ownerTenant: tenant });
      return push('board', '1.0.0');
    }, 403],
    ['an expired credential', async () => push('board', '1.0.0', await token(store, now - STUDIO_BUILDER_ANSWER_TTL_MS)), 401],
    ['a route beyond the deploy', async () => app.request('/verticals', { headers: { 'x-service-token': await token() } }), 403],
  ])('refuses %s, publishing nothing', async (_name, attempt, status) => {
    expect((await attempt()).status).toBe(status);
    expect(deploy).not.toHaveBeenCalled();
  });
});
