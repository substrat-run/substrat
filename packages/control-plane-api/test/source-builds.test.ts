import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { BUILD_ID_HEADER, BUILT_FOR_SCOPE_HEADER, KEEPS_PLACE_HEADER, PLATFORM_BUILD_ADMISSION_NOTE, PUSHED_BY_HEADER, migrationDigestOf, permissionDigestOf, platformActorId, tenantId, type SourceBuildRecord, type SourceBuildService, type TeamBillingAllowance } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PAYMENT_REQUIRED_REASON } from '../src/billing-allowance.js';
import { submittedSourceBytes } from '../src/source-builds.js';
import { BUILD_TOKEN_TTL_MS, buildTokenAuth, createControlPlaneApi, DEV_ACTOR_HEADER, firstBuilderAuth, mintPushToken, mintTenantToken, tenantTokenAuth, pushActorFor, pushTokenBuilderAuth, sourceBuildService, UNSAFE_devPlatformActorAuth } from '../src/index.js';

describe('platform source releases', () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const secret = 'source-build-test';
  const build = vi.fn<SourceBuildService['build']>();
  const projects = vi.fn<SourceBuildService['projects']>();
  const record = vi.fn<SourceBuildService['record']>();
  const changes = vi.fn<SourceBuildService['changes']>();
  const deploy = vi.fn(async () => {});
  const pusher = { actor: staff };
  const revision = 'a'.repeat(40);
  let builderHeaders: Record<string, string>;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'source-release-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    build.mockReset(); projects.mockReset(); record.mockReset(); deploy.mockClear();
    build.mockImplementation(async (_tenant, _slug, input) => {
      const form = new FormData();
      form.set('manifest', JSON.stringify({
        version: input.version, entry: 'worker.js', compatibilityDate: '2026-06-01',
        doClasses: [], bindings: [], migrations: [],
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'manifest', permission: await permissionDigestOf({ permissions: [], roles: [], entityGrants: [] }), migration: await migrationDigestOf({ doClasses: [], migrations: [] }) },
        build: { id: 'build-1', projectId: 'project-1', revision, toolchain: 'pinned-toolchain' },
      }));
      form.set('worker.js', new Blob(['export default {fetch(){return new Response("built")}}'], { type: 'application/javascript+module' }), 'worker.js');
      return { form, projectId: 'project-1', revision, dataLoss: { status: 'passed', authored: 0 }, usage: { buildId: 'build-1', ms: 90_000 } };
    });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes }, deployVertical: deploy,
    });
    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    builderHeaders = { 'x-service-token': token, 'content-type': 'application/json' };
  });
  afterEach(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });
  const push = (input: unknown, headers = builderHeaders) => app.request('/verticals/demo/deploy', { method: 'POST', headers, body: JSON.stringify(input) });

  it('advertises the source-only protocol to authenticated clients', async () => {
    const response = await app.request('/verticals?limit=1', { headers: builderHeaders });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-substrat-platform-features')?.split(',')).toContain('source-builds');
  });

  it('meters a built release under its tenant and vertical, and deploys when the meter cannot write (#2946)', async () => {
    const window = { tenantId: tenant, since: '2000-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z', limit: 10 };
    expect((await push({ version: '1.0.0', revision })).status).toBe(201);
    expect(await host.admin.listTenantBuildUsage(platformActorId.parse(ulid()), window)).toEqual([{ vertical: 'acme/demo', builds: 1, ms: 90_000 }]);

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const meter = vi.spyOn(host.admin, 'recordBuildUsage').mockRejectedValue(new Error('directory unavailable'));
    expect((await push({ version: '1.0.1', revision })).status).toBe(201);
    expect(meter).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('source-build.usage-unrecorded', { buildId: 'build-1' }, expect.any(Error));
    log.mockRestore();
  });

  it('builds for the authenticated owner and publishes the resulting release through the existing admission path', async () => {
    const response = await push({ version: '1.0.0', revision });
    expect(response.status, await response.clone().text()).toBe(201);
    expect(build).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ revision }), expect.any(String), undefined);
    expect(deploy).toHaveBeenCalledOnce();
    const result = await response.json();
    expect(result).toMatchObject({ verticalSlug: 'acme/demo', admission: 'admitted', revision, projectId: 'project-1', dataLoss: { status: 'passed' } });
    const stored = await host.admin.versionManifest(staff, 'acme/demo', result.id);
    expect(JSON.parse(stored!).build).toEqual({ id: 'build-1', projectId: 'project-1', revision, toolchain: 'pinned-toolchain' });
  });

  it('warns a push whose app holds over 60 MB of heap once loaded, and publishes it all the same', async () => {
    let startupHeapMB: unknown;
    const service = sourceBuildService({
      async fetch(request) {
        const { request: input } = (await request.json()) as { request: { version: string; revision: string } };
        const { form, ...result } = await build(tenant, 'acme/demo', input as never);
        form.set('buildResult', JSON.stringify({ ...result, startupHeapMB }));
        return new Response(form);
      },
    }, 'token');
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: service, deployVertical: deploy,
    });
    let patch = 0;
    const warningsAt = async (heapMB: unknown) => {
      startupHeapMB = heapMB;
      const response = await push({ version: `1.0.${patch++}`, revision });
      expect(response.status, await response.clone().text()).toBe(201);
      return ((await response.json()) as { warnings?: string[] }).warnings;
    };
    expect(await warningsAt(77.4)).toEqual([expect.stringMatching(/holds 77 MB of JavaScript heap once it is loaded.*10021.*first use/)]);
    expect(await warningsAt(60)).toBeUndefined();
    // A builder that measured nothing, or answered something that is no size, costs no release.
    expect(await warningsAt(undefined)).toBeUndefined();
    expect(await warningsAt('much')).toBeUndefined();
  });

  it('hands the build the body it received and no parsed snapshot, so a push holds its snapshot once', async () => {
    const body = '{ "snapshot": { "files": [{ "path": "package.json", "base64": "e30=", "executable": false }] }, "version": "1.0.0" }';
    const response = await app.request('/verticals/demo/deploy', { method: 'POST', headers: builderHeaders, body });
    expect(response.status, await response.clone().text()).toBe(201);
    expect(build).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.0', snapshot: undefined }), body, undefined);
  });

  it('rejects old module uploads and malformed source before invoking a build', async () => {
    const old = await app.request('/verticals/demo/deploy', { method: 'POST', headers: { 'x-service-token': builderHeaders['x-service-token']! }, body: new FormData() });
    expect(old.status).toBe(415);
    expect((await push({ version: '1.0.0', revision: 'main' })).status).toBe(400);
    expect(build).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });

  it('refuses a foreign tenant pin before any source or build side effect', async () => {
    expect((await push({ version: '1.0.0', revision, tenant: 'another-team' })).status).toBe(403);
    expect(build).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });

  it('keeps a fully qualified tenant slug intact for the builder service’s staff call', async () => {
    const response = await app.request('/verticals/acme%2Fdemo/deploy', {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify({ version: '1.0.0', revision, tenant }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    expect(build).toHaveBeenCalledWith(tenant, 'acme/demo', expect.anything(), expect.any(String), undefined);
    expect((await response.json()).verticalSlug).toBe('acme/demo');
  });

  it('sends the whole request to the build service once and refuses a release built from another revision', async () => {
    const sent: Array<{ url: string; tenant: string | null; body: unknown }> = [];
    const service = sourceBuildService({
      async fetch(request) {
        sent.push({ url: request.url, tenant: request.headers.get('x-substrat-tenant'), body: await request.json() });
        const form = new FormData();
        form.set('buildResult', JSON.stringify({ projectId: 'project-1', revision: 'b'.repeat(40), dataLoss: { status: 'skipped', why: 'test' } }));
        return new Response(form);
      },
    }, 'token');
    const input = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    await expect(service.build(tenant, 'acme/demo', input)).rejects.toThrow(/did not build the requested source revision/);
    expect(sent).toEqual([{ url: 'https://builder/internal/build', tenant, body: { slug: 'acme/demo', request: input } }]);
  });

  it('names the scope a build is for to the build service, and none for any other build (D-94)', async () => {
    const sent: Array<string | null> = [];
    const keeping: string[] = [];
    const service = sourceBuildService({
      async fetch(request) {
        sent.push(request.headers.get(BUILT_FOR_SCOPE_HEADER));
        if (request.headers.has(KEEPS_PLACE_HEADER)) keeping.push(new URL(request.url).pathname);
        return new Response(null, { status: 404 });
      },
    }, 'token');
    const scalars = { version: '1.0.0', allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    const body = () => new Blob(['{}']).stream();
    const scope = ulid();
    await service.record(tenant, 'b1', scope);
    await service.build(tenant, 'acme/demo', { ...scalars, revision }, undefined, scope).catch(() => undefined);
    await service.buildStream!(tenant, 'acme/demo', scalars, body(), scope).catch(() => undefined);
    await service.record(tenant, 'b1');
    await service.build(tenant, 'acme/demo', { ...scalars, revision }).catch(() => undefined);
    // A builder from before it answers 404, which is no failure: it kept no place.
    await service.over!(tenant, 'b1', scope);
    expect(sent).toEqual([scope, scope, scope, null, null, scope]);
    // Only a scope's build is asked about before its publish, so only it keeps its place (#4443).
    expect(keeping).toEqual(['/internal/build', '/internal/build']);
  });

  it('asks about and removes the workspace of the scope it is given, and fails on a builder that cannot yet (D-94)', async () => {
    const sent: Array<[string, string, string | null]> = [];
    let answer = 204;
    const service = sourceBuildService({
      async fetch(request) {
        sent.push([request.method, request.url, request.headers.get(BUILT_FOR_SCOPE_HEADER)]);
        return answer === 204 ? new Response(null, { status: 204 }) : Response.json({ detail: 'a turn is running' }, { status: answer });
      },
    }, 'token');
    const scope = ulid();
    const studio = service.scopeWorkspace!;
    await studio.assertIdle(tenant, scope);
    await studio.remove(tenant, scope);
    expect(sent).toEqual([['GET', 'https://builder/internal/workspace', scope], ['DELETE', 'https://builder/internal/workspace', scope]]);
    // A builder from before the route may hold the workspace: read as none, the reap would leave it for good.
    answer = 404;
    await expect(studio.assertIdle(tenant, scope)).rejects.toMatchObject({ status: 502 });
    await expect(studio.remove(tenant, scope)).rejects.toMatchObject({ status: 502 });
    answer = 409;
    await expect(studio.remove(tenant, scope)).rejects.toMatchObject({ status: 409, message: 'a turn is running' });
    await sourceBuildService(undefined, undefined).scopeWorkspace!.remove(tenant, scope);
  });

  it('forwards a received request as it came, inside the envelope, rather than serialising the parsed one again', async () => {
    const bodies: string[] = [];
    const service = sourceBuildService({
      async fetch(request) {
        bodies.push(await request.text());
        const form = new FormData();
        form.set('buildResult', JSON.stringify({ projectId: 'project-1', revision, dataLoss: { status: 'skipped', why: 'test' } }));
        return new Response(form);
      },
    }, 'token');
    const received = `{ "revision": "${revision}",  "version": "1.0.0" }`;
    const input = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    await expect(service.build(tenant, 'acme/demo', input, received)).resolves.toMatchObject({ revision });
    expect(bodies).toEqual([`{"slug":"acme/demo","request":${received}}`]);
  });

  it('answers 502 with a plain sentence when the build service drops the connection, and logs why', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = sourceBuildService({ fetch: async () => { throw new Error('Network connection lost.'); } }, 'token');
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: service, deployVertical: deploy,
    });
    const response = await push({ version: '1.0.0', revision });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ detail: 'the build service connection failed before it answered' });
    expect(log).toHaveBeenCalledWith('source-build.connection-failed', { tenantId: tenant, detail: 'Network connection lost.' });
    log.mockRestore();
  });

  it('files what stopped a build for staff alone, under one reference, and answers the sentence (#2931)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sentence = 'the build service stopped before it answered';
    const service = sourceBuildService({
      fetch: async () => Response.json({ detail: sentence, diagnostic: 'Error: Network connection lost. [retryable]' }, { status: 502 }),
    }, 'token');
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: service, deployVertical: deploy,
    });
    const response = await push({ version: '1.0.0', revision });
    expect(response.status).toBe(502);
    const answer = await response.text();
    expect(answer).toContain(sentence);
    expect(answer).not.toContain('Network connection lost');

    const rows = (await host.admin.listOpsFailures(staff, {})).filter((r) => r.operation === 'deploy.build');
    expect(rows).toHaveLength(2);
    const tenantRow = rows.find((r) => r.tenantId === tenant)!;
    const staffRow = rows.find((r) => r.tenantId === null)!;
    expect(tenantRow).toMatchObject({ message: sentence, stage: 'interrupted', vertical: 'acme/demo', status: 502 });
    expect(staffRow.message).toContain('Network connection lost. [retryable]');
    expect(staffRow.reference).toBe(tenantRow.reference);
    log.mockRestore();
  });

  it('reads a build record for staff, and for nobody else (#2931)', async () => {
    const kept = { buildId: 'b1', slug: null, outcome: 'interrupted' as const, steps: [], interruption: 'why' };
    record.mockImplementation(async (_tenant, id) => (id === 'b1' ? kept : null));
    const read = (id: string, headers: Record<string, string>) => app.request(`/builder-builds/${tenant}/${id}`, { headers });
    const asStaff = { [DEV_ACTOR_HEADER]: staff };

    const found = await read('b1', asStaff);
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(kept);
    expect(record).toHaveBeenCalledWith(tenant, 'b1', undefined);
    expect((await read('b2', asStaff)).status).toBe(404);
    expect((await read('b1', builderHeaders)).status).toBe(403);
  });

  it('reads a build to its own team alone, without what is staff\'s (#2957)', async () => {
    const signing = 'tenant-token-test';
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(signing, staff),
      sourceBuilds: { build, projects, record, changes }, deployVertical: deploy,
    });
    const at = '2026-12-20T10:00:00.000Z';
    record.mockImplementation(async (_tenant, id) => (id === 'failed'
      ? { buildId: id, slug: 'acme/demo', outcome: 'failed', detail: 'the test script failed', steps: [
          { step: 'clone the repository', startedAt: at, commands: [{ command: 'git fetch the-remote', exitCode: 0, ms: 20 }] },
          { step: "run the project's checks", startedAt: at, commands: [{ command: 'pnpm run typecheck', exitCode: 0, ms: 30, output: '' }, { command: 'pnpm run test', exitCode: 1, ms: 40, output: 'expected 3, got 4' }] },
        ] }
      : id === 'reset' ? { buildId: id, slug: null, outcome: 'interrupted', steps: [], detail: 'runtime text', interruption: 'runtime text' } : null));
    const credential = { 'x-service-token': await mintTenantToken(signing, { tenantId: tenant }) };
    const read = (of: string, id: string) => app.request(`/tenants/${of}/builds/${id}`, { headers: credential });

    expect(await (await read(tenant, 'failed')).json()).toEqual({
      buildId: 'failed', slug: 'acme/demo', outcome: 'failed', startedAt: at, detail: 'the test script failed', version: null,
      steps: [
        // The platform's own work on the repository: how long it took, and no command.
        { step: 'clone the repository', startedAt: at, ms: 20, failed: false, commands: [] },
        { step: "run the project's checks", startedAt: at, ms: 70, failed: true, commands: [
          { command: 'pnpm run typecheck', exitCode: 0, ms: 30, output: '' },
          { command: 'pnpm run test', exitCode: 1, ms: 40, output: 'expected 3, got 4' },
        ] },
      ],
    });
    expect(await (await read(tenant, 'reset')).text()).not.toContain('runtime text');
    expect((await read(tenant, 'none')).status).toBe(404);
    expect((await read(tenantId.parse(ulid()), 'failed')).status).toBe(403);
  });

  it('accepts a pinned revision or submitted source for staff alone, answers its id at once, and builds nothing while it waits (#2951)', async () => {
    let ids = 0;
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: `b${++ids}` }));
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy,
      // The snapshot below is 4 bytes of base64: exactly at the bound.
      acceptedSourceBytesMax: 4,
    });
    const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
    const submit = (body: unknown, headers: Record<string, string> = asStaff) =>
      app.request('/verticals/demo/builds', { method: 'POST', headers, body: JSON.stringify(body) });

    const accepted = await submit({ version: '1.0.0', revision, tenant: 'acme' });
    expect(accepted.status, await accepted.clone().text()).toBe(202);
    expect(await accepted.json()).toEqual({ buildId: 'b1', tenantId: tenant, slug: 'acme/demo', record: `/builder-builds/${tenant}/b1` });
    expect(accept).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ revision, version: '1.0.0' }), pusher);

    // Submitted source is accepted the same way, and reaches the builder whole: it keeps the tree.
    const snapshot = { files: [{ path: 'package.json', base64: 'e30=' }], directory: '.' };
    const submitted = await submit({ version: '1.0.1', snapshot, tenant: 'acme' });
    expect(submitted.status, await submitted.clone().text()).toBe(202);
    expect(await submitted.json()).toMatchObject({ buildId: 'b2', slug: 'acme/demo' });
    expect(accept).toHaveBeenLastCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.1', snapshot: { files: [{ path: 'package.json', base64: 'e30=', executable: false }], directory: '.' } }), pusher);
    // One file more is over the bound, counted across files: no waiting caller to build it for, so it is refused.
    const over = { files: [...snapshot.files, { path: 'a.json', base64: 'e30=' }], directory: '.' };
    const refused = await submit({ version: '1.0.1', snapshot: over, tenant: 'acme' });
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/8 bytes, more than the 4 a build is accepted for/) });

    expect((await submit({ version: '1.0.0', revision, snapshot, tenant: 'acme' })).status).toBe(400);
    expect((await submit({ version: '1.0.0', revision })).status).toBe(400);
    expect((await submit({ version: '1.0.0', revision, tenant: 'nobody' })).status).toBe(404);
    expect((await submit({ version: '1.0.0', snapshot, tenant: 'acme' }, builderHeaders)).status).toBe(403);
    expect(accept).toHaveBeenCalledTimes(2);
    expect(build).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });

  it('starts with a build credential the one build it names, recorded as the tenant\'s CI, and nothing else (D-66)', async () => {
    let at = Date.now();
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    const signing = 'tenant-token-test';
    const plane = (extra: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(secret), buildTokenAuth(signing, () => at)),
      authenticateTenantService: tenantTokenAuth(signing, staff), tenantTokenSecret: signing,
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy, ...extra,
    });
    app = plane();
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'Other' });
    const post = (path: string, body: unknown, headers: Record<string, string>) =>
      app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const asStaff = { [DEV_ACTOR_HEADER]: staff };
    const ask = { tenantId: tenant, vertical: 'demo', revision, version: '1.0.0', buildId: ulid() };

    const minted = await post('/build-tokens', ask, asStaff);
    expect(minted.status, await minted.clone().text()).toBe(201);
    const credential = { 'x-service-token': ((await minted.json()) as { token: string }).token };
    const asTenant = { 'x-service-token': await mintTenantToken(signing, { tenantId: tenant }) };
    // Only the platform's own credential asks for one: no tenant's, no CI's, and not a build's own.
    for (const headers of [credential, asTenant, builderHeaders]) expect((await post('/build-tokens', ask, headers)).status).toBe(403);
    // The asker names the build, with an id of the platform's shape.
    for (const buildId of [undefined, 'b1']) expect((await post('/build-tokens', { ...ask, buildId }, asStaff)).status).toBe(400);
    // The tenant's own credential still starts no build.
    expect((await post('/verticals/demo/builds', { version: '1.0.0', revision, tenant }, asTenant)).status).toBe(403);

    const start = (body: object, slug = 'demo') => post(`/verticals/${slug}/builds`, { version: '1.0.0', revision, tenant, ...body }, credential);
    const refused: [string, Response][] = [
      ['another commit', await start({ revision: 'b'.repeat(40) })],
      ['another version', await start({ version: '1.0.1' })],
      ['submitted source', await start({ revision: undefined, snapshot: { files: [{ path: 'package.json', base64: 'e30=' }], directory: '.' } })],
      ['another app', await start({}, 'second')],
      ['another tenant', await start({ tenant: other })],
      ['a waiver', await start({ allowFork: true })],
      ['a deploy', await post('/verticals/demo/deploy', { version: '1.0.0', revision }, credential)],
      ['a release hand-over', await post('/verticals/demo/builds/b1/release', {}, credential)],
      ['a promote', await post('/verticals/demo/channels/prod/promote', {}, credential)],
      ['a read', await app.request('/verticals', { headers: credential })],
    ];
    expect(refused.filter(([, r]) => r.status !== 403).map(([what, r]) => `${what}: ${r.status}`)).toEqual([]);
    expect(accept).not.toHaveBeenCalled();

    const started = await start({});
    expect(started.status, await started.clone().text()).toBe(202);
    expect(accept).toHaveBeenCalledExactlyOnceWith(tenant, 'acme/demo', expect.objectContaining({ revision, version: '1.0.0' }), { actor: await pushActorFor(tenant), buildId: ask.buildId });

    // Used again within its minutes it names the same build, which the builder accepts once, and the
    // same version. Another credential names the build it was asked for: a redelivered push's the same.
    expect((await start({})).status).toBe(202);
    const next = ulid();
    for (const buildId of [ask.buildId, next]) {
      const again = { 'x-service-token': ((await (await post('/build-tokens', { ...ask, buildId }, asStaff)).json()) as { token: string }).token };
      expect((await post('/verticals/demo/builds', { version: '1.0.0', revision, tenant }, again)).status).toBe(202);
    }
    expect(accept.mock.calls.map(([, , , push]) => push.buildId)).toEqual([ask.buildId, ask.buildId, ask.buildId, next]);
    accept.mockClear();

    // A team past its allowance with no card is refused here as on a deploy.
    const over = { month: '2026-12', allowanceUsd: '5', usedUsd: '6', overUsd: '1' } as TeamBillingAllowance;
    app = plane({ billingGate: 'on', billingGateCache: { read: async () => over } });
    const paused = await start({});
    expect([paused.status, ((await paused.json()) as { reason?: string }).reason]).toEqual([403, PAYMENT_REQUIRED_REASON]);
    expect(accept).not.toHaveBeenCalled();
    // Staff are not paused by it, and name no build: the builder does, as before.
    expect((await post('/verticals/demo/builds', { version: '1.0.0', revision, tenant }, asStaff)).status).toBe(202);
    expect(accept).toHaveBeenCalledExactlyOnceWith(tenant, 'acme/demo', expect.anything(), { actor: staff });

    at = Date.now() + BUILD_TOKEN_TTL_MS;
    expect((await start({})).status).toBe(401);
  });

  it('accepts a deploy at once when its client asks, and builds while it waits when it cannot (#2951)', async () => {
    const asked = { ...builderHeaders, prefer: 'respond-async, wait=5' };
    // Nothing to accept with: the preference is ignored and the deploy answers as it always has.
    const ignored = await push({ version: '1.0.0', revision }, asked);
    expect(ignored.status, await ignored.clone().text()).toBe(201);
    expect(ignored.headers.get('preference-applied')).toBeNull();

    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy, acceptedSourceBytesMax: 4,
    });
    build.mockClear(); deploy.mockClear();
    const accepted = await push({ version: '1.0.1', revision }, asked);
    expect(accepted.status, await accepted.clone().text()).toBe(202);
    expect(accepted.headers.get('preference-applied')).toBe('respond-async');
    expect(await accepted.json()).toEqual({ buildId: 'b1', slug: 'acme/demo', status: '/verticals/acme%2Fdemo/deploy/b1' });
    expect(accept).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ revision, version: '1.0.1' }), { actor: await pushActorFor(tenant) });
    // A pin is judged before anything is accepted, as it is before a build.
    expect((await push({ version: '1.0.2', revision, tenant: 'other' }, asked)).status).toBe(403);
    // Staff acting for a workspace are told where to read it with the workspace named.
    const staffAccepted = await push({ version: '1.0.2', revision, tenant: 'acme' }, { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json', prefer: 'respond-async' });
    expect(await staffAccepted.json()).toMatchObject({ status: `/verticals/acme%2Fdemo/deploy/b1?tenantId=${tenant}` });
    expect(accept).toHaveBeenCalledTimes(2);
    expect(build).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
    // Asked for nothing, it still builds while its caller waits.
    expect((await push({ version: '1.0.3', revision })).status).toBe(201);
  });

  it('refuses a deploy whose client does not ask to have the build accepted, once the waited-for path is retired (D-66)', async () => {
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    const plane = (extra: Partial<Parameters<typeof createControlPlaneApi>[0]>) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy, ...extra,
    });
    // The switch is off by default: a client that does not ask is still built for while it waits.
    const log = vi.spyOn(console, 'log');
    const lines = () => log.mock.calls.map(([l]) => (typeof l === 'string' && l.startsWith('{') ? JSON.parse(l) : null)).filter((l) => l?.substrat === 'deploy-build');
    app = plane({});
    expect((await push({ version: '1.0.0', revision })).status).toBe(201);

    app = plane({ waitedDeploys: 'refuse' });
    build.mockClear();
    const refused = await push({ version: '1.0.1', revision });
    expect(refused.status).toBe(426);
    const detail = ((await refused.json()) as { detail?: string }).detail;
    expect(detail).toContain('0.89.0');
    expect(detail).toContain('SUBSTRAT_ASYNC_BUILD');
    expect(detail).toContain('Prefer: respond-async');
    expect(detail).toContain('STUDIO_ASYNC_BUILD');
    expect(build).not.toHaveBeenCalled();
    // The refusal is its own line, not a build that waited: the retirement is counted on `waited`.
    expect(lines().map((l) => l.build)).toEqual(['waited', 'refused']);
    // A client that asks is accepted as before, and one that asks but cannot be accepted (no builder
    // able to keep the source) is still built for rather than refused for what it did right.
    expect((await push({ version: '1.0.2', revision }, { ...builderHeaders, prefer: 'respond-async' })).status).toBe(202);
    app = plane({ waitedDeploys: 'refuse', sourceBuilds: { build, projects, record, changes } });
    expect((await push({ version: '1.0.3', revision }, { ...builderHeaders, prefer: 'respond-async' })).status).toBe(201);
    log.mockRestore();
  });

  it('writes one line per deploy build, accepted or waited for, naming the client that asked (D-66)', async () => {
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy,
    });
    const log = vi.spyOn(console, 'log');
    const lines = () => log.mock.calls.map(([l]) => (typeof l === 'string' && l.startsWith('{') ? JSON.parse(l) : null)).filter((l) => l?.substrat === 'deploy-build');
    try {
      expect((await push({ version: '1.0.0', revision }, { ...builderHeaders, prefer: 'respond-async', 'x-substrat-deploy-client': 'cli/0.42.0' })).status).toBe(202);
      // A CLI released before the header waits and names nobody.
      expect((await push({ version: '1.0.1', revision })).status).toBe(201);
      expect(lines()).toEqual([
        { message: 'deploy-build accepted by cli 0.42.0', substrat: 'deploy-build', build: 'accepted', asked: true, client: 'cli', clientVersion: '0.42.0', vertical: 'acme/demo', tenantId: tenant },
        { message: 'deploy-build waited by unnamed', substrat: 'deploy-build', build: 'waited', asked: false, client: 'unnamed', clientVersion: null, vertical: 'acme/demo', tenantId: tenant },
      ]);
      // The staff logs route's search is a case-sensitive substring match on `message` (cf-observability's
      // `includes` filter), so each outcome and the client are found by it, and no other line is.
      const found = (search: string) => lines().filter((l) => typeof l.message === 'string' && l.message.includes(search));
      expect(found('deploy-build waited')).toHaveLength(1);
      expect(found('cli 0.42.0')).toHaveLength(1);
      expect(found('deploy-build')).toHaveLength(2);
    } finally {
      log.mockRestore();
    }
  });

  it('accepts submitted source up to the bound, and builds a larger snapshot while its caller waits', async () => {
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept }, deployVertical: deploy, acceptedSourceBytesMax: 4,
    });
    const asked = { ...builderHeaders, prefer: 'respond-async' };
    const file = { path: 'package.json', base64: 'e30=' };
    const atBound = await push({ version: '1.0.0', snapshot: { files: [file], directory: '.' } }, asked);
    expect(atBound.status, await atBound.clone().text()).toBe(202);
    expect(accept).toHaveBeenCalledTimes(1);
    expect(build).not.toHaveBeenCalled();

    // One file more, and the preference is ignored: the tree builds and the version is answered.
    const over = await push({ version: '1.0.1', snapshot: { files: [file, { ...file, path: 'a.json' }], directory: '.' } }, asked);
    expect(over.status, await over.clone().text()).toBe(201);
    expect(over.headers.get('preference-applied')).toBeNull();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('follows an accepted deploy for the tenant that pushed it, as a waited-for deploy would have answered (#2951)', async () => {
    const published = await (await push({ version: '1.0.0', revision })).json() as { id: string; deploymentRef: string };
    const base = { slug: 'acme/demo', steps: [{ step: 'install', startedAt: 't', commands: [{ command: 'pnpm i', exitCode: 1, ms: 1, output: 'secret-ish' }] }] };
    const records: Record<string, SourceBuildRecord> = {
      queued: { buildId: 'queued', ...base, outcome: 'building' },
      handing: { buildId: 'handing', ...base, outcome: 'built' },
      done: { buildId: 'done', ...base, outcome: 'built', published: { versionId: published.id, admission: 'admitted', dataLoss: { status: 'passed', authored: 0 }, warnings: ['surface gone'] } },
      broke: { buildId: 'broke', ...base, outcome: 'failed', detail: 'platform build failed: install (build broke)' },
      lost: { buildId: 'lost', ...base, outcome: 'interrupted', interruption: 'Error: runtime words' },
      other: { buildId: 'other', ...base, slug: 'acme/elsewhere', outcome: 'building' },
    };
    record.mockImplementation(async (_tenant, id) => records[id] ?? null);
    const follow = async (id: string, headers: Record<string, string> = builderHeaders, query = '') => {
      const response = await app.request(`/verticals/demo/deploy/${id}${query}`, { headers });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };

    expect(await follow('queued')).toEqual({ status: 200, body: { state: 'building', buildId: 'queued' } });
    expect(await follow('handing')).toEqual({ status: 200, body: { state: 'publishing', buildId: 'handing' } });
    const done = await follow('done');
    expect(done.body).toMatchObject({
      state: 'published', buildId: 'done',
      release: { id: published.id, verticalSlug: 'acme/demo', version: '1.0.0', admission: 'admitted', deploymentRef: published.deploymentRef, dataLoss: { status: 'passed', authored: 0 }, warnings: ['surface gone'] },
    });
    expect(await follow('broke')).toEqual({ status: 200, body: { state: 'failed', buildId: 'broke', detail: 'platform build failed: install (build broke)' } });
    // Neither a step's output nor the runtime's own words leave the record.
    const lost = await follow('lost');
    expect(lost.body).toEqual({ state: 'failed', buildId: 'lost', detail: 'the build stopped before it finished and was not started again (build lost)' });
    expect(JSON.stringify([done, lost])).not.toMatch(/secret-ish|runtime words/);
    expect(record).toHaveBeenCalledWith(tenant, 'queued', undefined);
    // Another vertical's build, or none, reads as no build.
    expect((await follow('other')).status).toBe(404);
    expect((await follow('missing')).status).toBe(404);
    // Staff name the workspace; nobody else reads it.
    const asStaff = { [DEV_ACTOR_HEADER]: staff };
    expect((await follow('queued', asStaff)).status).toBe(400);
    expect(await app.request(`/verticals/${encodeURIComponent('acme/demo')}/deploy/queued?tenantId=${tenant}`, { headers: asStaff }).then((r) => r.json())).toEqual({ state: 'building', buildId: 'queued' });
  });

  it('publishes an accepted build\'s release through the deploy path once, meters it once, and answers a repeat with that version (#2951)', async () => {
    const window = { tenantId: tenant, since: '2000-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z', limit: 10 };
    const asStaff = { [DEV_ACTOR_HEADER]: staff };
    // The body the builder hands over: the release, its build result, and what the build was accepted for.
    const handOver = async (opts: { buildId?: string; builtBy?: string; headers?: Record<string, string>; tenant?: string } = {}) => {
      const { form, ...result } = await build(tenant, 'acme/demo', { version: '1.0.0', revision } as never);
      if (opts.builtBy) {
        const manifest = JSON.parse(form.get('manifest') as string);
        form.set('manifest', JSON.stringify({ ...manifest, build: { ...manifest.build, id: opts.builtBy } }));
        result.usage = { ...result.usage!, buildId: opts.builtBy };
      }
      form.set('buildResult', JSON.stringify({ ...result, startupHeapMB: 77.4 }));
      form.set('tenant', opts.tenant ?? tenant);
      form.set('requestedVersion', '1.0.0');
      return app.request(`/verticals/${encodeURIComponent('acme/demo')}/builds/${opts.buildId ?? 'build-1'}/release`, { method: 'POST', headers: opts.headers ?? asStaff, body: form });
    };

    const first = await handOver();
    expect(first.status, await first.clone().text()).toBe(201);
    const published = await first.json();
    // Handed over by a person on staff, not the builder's service: it waits for an approval of its bytes (D-84).
    expect(published).toMatchObject({ verticalSlug: 'acme/demo', version: '1.0.0', admission: 'pending', revision, projectId: 'project-1' });
    expect(deploy).toHaveBeenCalledOnce();
    expect(JSON.parse((await host.admin.versionManifest(staff, 'acme/demo', published.id))!).build.id).toBe('build-1');

    expect(published.warnings).toEqual([expect.stringMatching(/holds 77 MB/)]);

    // The builder repeats a hand-over whose answer it lost: the same version and startup warning, no second upload or bill.
    const again = await handOver();
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: published.id, admission: 'pending', replayed: true, warnings: published.warnings });
    expect(deploy).toHaveBeenCalledOnce();
    expect(await host.admin.listTenantBuildUsage(staff, window)).toEqual([{ vertical: 'acme/demo', builds: 1, ms: 90_000 }]);

    // A second build of the same label (a command run again) is told so, with nothing uploaded.
    const rebuilt = await handOver({ buildId: 'build-2', builtBy: 'build-2' });
    expect([rebuilt.status, await rebuilt.json()]).toEqual([409, expect.objectContaining({
      code: 'conflict', detail: expect.stringContaining(`already published, by another build (version id ${published.id})`),
    })]);
    expect(deploy).toHaveBeenCalledOnce();

    expect((await handOver({ headers: { 'x-service-token': builderHeaders['x-service-token']! } })).status).toBe(403);
    expect((await handOver({ buildId: 'another-build' })).status).toBe(400);
    expect((await handOver({ tenant: 'nobody' })).status).toBe(404);
    expect(deploy).toHaveBeenCalledOnce();
  });

  describe('a push with no owning tenant, the platform\'s own app, is accepted under the platform name (D-66)', () => {
    const asked = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json', prefer: 'respond-async' };
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'build-1' }));
    const serving = (acceptor = accept) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes, accept: acceptor }, deployVertical: deploy, serviceActor: staff,
    });
    const handOver = async (opts: { tenant?: string; headers?: Record<string, string>; slug?: string; version?: string } = {}) => {
      const { form, ...result } = await build(tenant, 'demo', { version: opts.version ?? '1.0.0', revision } as never);
      form.set('buildResult', JSON.stringify(result));
      form.set('tenant', opts.tenant ?? 'platform');
      return app.request(`/verticals/${encodeURIComponent(opts.slug ?? 'demo')}/builds/build-1/release`, {
        method: 'POST', headers: opts.headers ?? { [DEV_ACTOR_HEADER]: staff, [PUSHED_BY_HEADER]: staff }, body: form,
      });
    };

    it('accepts the push, is followed under the platform name, and its release is published unmetered and unowned', async () => {
      app = serving();
      accept.mockClear(); build.mockClear();
      const accepted = await push({ version: '1.0.0', revision }, asked);
      expect(accepted.status, await accepted.clone().text()).toBe(202);
      expect(await accepted.json()).toEqual({ buildId: 'build-1', slug: 'demo', status: '/verticals/demo/deploy/build-1?tenantId=platform' });
      expect(accept).toHaveBeenCalledWith('platform', 'demo', expect.objectContaining({ revision }), { actor: staff });
      expect(build).not.toHaveBeenCalled();

      const released = await handOver();
      expect(released.status, await released.clone().text()).toBe(201);
      expect(await released.json()).toMatchObject({ verticalSlug: 'demo', version: '1.0.0', admission: 'admitted' });
      expect(deploy).toHaveBeenCalledOnce();
      expect(await host.admin.listTenantBuildUsage(staff, { tenantId: tenant, since: '2000-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z', limit: 10 })).toEqual([]);
      // The app is registered now, owned by no workspace, and its next release is handed over the same way.
      expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'demo')?.ownerTenant).toBeNull();
      const again = await handOver({ version: '1.0.1' });
      expect(again.status, await again.clone().text()).toBe(201);
    });

    it('refuses the hand-over of such a build to anyone but the build service naming the staff push it was accepted for', async () => {
      app = serving();
      const before = deploy.mock.calls.length;
      // A person on staff handing a release over under the platform name.
      expect((await handOver({ headers: { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()), [PUSHED_BY_HEADER]: staff } })).status).toBe(403);
      // The build service, naming nobody, or a build kept for a scope.
      expect((await handOver({ headers: { [DEV_ACTOR_HEADER]: staff } })).status).toBe(403);
      expect((await handOver({ headers: { [DEV_ACTOR_HEADER]: staff, [PUSHED_BY_HEADER]: staff, [BUILT_FOR_SCOPE_HEADER]: ulid() } })).status).toBe(403);
      // A tenant's own token is no staff at all.
      expect((await handOver({ headers: { 'x-service-token': builderHeaders['x-service-token']! } })).status).toBe(403);
      // An app a tenant owns is theirs: the platform name no longer reaches it.
      expect((await push({ version: '1.0.0', revision })).status).toBe(201);
      expect((await handOver({ slug: 'acme/demo' })).status).toBe(403);
      expect(deploy.mock.calls.length).toBe(before + 1);
    });

    it('is followed under the platform name by staff, and by nobody else', async () => {
      app = serving();
      // The builder keeps the build under 'platform'; a tenant's own object holds none of it.
      record.mockReset();
      record.mockImplementation(async (name, id) => (name === 'platform' && id === 'queued' ? { buildId: 'queued', slug: 'demo', steps: [], outcome: 'building' } : null));
      const follow = async (headers: Record<string, string>, query = '?tenantId=platform') => {
        const response = await app.request(`/verticals/demo/deploy/queued${query}`, { headers });
        return { status: response.status, body: await response.json() as Record<string, unknown> };
      };
      expect(await follow({ [DEV_ACTOR_HEADER]: staff })).toEqual({ status: 200, body: { state: 'building', buildId: 'queued' } });
      expect(record).toHaveBeenCalledWith('platform', 'queued', undefined);
      // A member of a tenant reads its own workspace whatever the query names: nothing under the platform name.
      record.mockClear();
      expect((await follow(builderHeaders)).status).toBe(404);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(tenant, 'queued', undefined);
    });

    it('is never reached by a tenant: its pushes, pinned or not, are kept under its own id', async () => {
      app = serving();
      accept.mockClear();
      const asked = { ...builderHeaders, prefer: 'respond-async' };
      expect((await push({ version: '1.0.0', revision, tenant: 'platform' }, asked)).status).toBe(403);
      expect((await push({ version: '1.0.1', revision }, asked)).status).toBe(202);
      expect(accept).toHaveBeenCalledOnce();
      expect(accept).toHaveBeenCalledWith(tenant, 'acme/demo', expect.anything(), expect.anything());
      // Staff naming a workspace push for it, not for the platform.
      expect((await push({ version: '1.0.2', revision, tenant: 'acme' }, { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json', prefer: 'respond-async' })).status).toBe(202);
      expect(accept).toHaveBeenLastCalledWith(tenant, 'acme/demo', expect.anything(), expect.anything());
    });
  });

  it.each([
    ['the builder', true],
    ['a person on staff', false],
  ])('a release handed over by %s is recorded as the pusher’s only when the service names them', async (_who, service) => {
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes }, deployVertical: deploy, ...(service ? { serviceActor: staff } : {}),
    });
    const pushedBy = platformActorId.parse(await pushActorFor(tenant));
    const { form, ...result } = await build(tenant, 'acme/demo', { version: '1.0.0', revision } as never);
    form.set('buildResult', JSON.stringify(result));
    form.set('tenant', tenant);
    const released = await app.request(`/verticals/${encodeURIComponent('acme/demo')}/builds/build-1/release`, {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, [PUSHED_BY_HEADER]: pushedBy }, body: form,
    });
    expect(released.status, await released.clone().text()).toBe(201);
    const rows = await host.admin.auditLog(staff, { action: ['registerVertical', 'publishVersion'], limit: 10 });
    expect(rows.map((r) => r.actor)).toEqual(service ? [pushedBy, pushedBy] : [staff, staff]);
  });

  // Owner decision 2026-12-21 (#3612, plugin-listing Q3): the platform's
  // own build of a revision is admitted, listed app or not, and goes to a listed app's prod; a release a
  // person hands over, staff included, waits for an approval of its exact bytes.
  it.each([
    ['the builder', 'admitted', true, PLATFORM_BUILD_ADMISSION_NOTE, 200],
    ['a person on staff', 'pending', false, null, 409],
  ] as const)('a listed app’s release handed over by %s lands %s', async (_who, admission, service, note, promoted) => {
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects, record, changes }, deployVertical: deploy,
      // What the archive script gives back: the very modules the build produced.
      fetchVerticalModules: async () => {
        const { form: built } = await build(tenant, 'acme/demo', { version: '1.0.0', revision } as never);
        const modules = [];
        for (const [name, value] of built.entries()) {
          if (typeof value === 'string') continue;
          modules.push({ name, content: new Uint8Array(await value.arrayBuffer()), contentType: value.type });
        }
        return modules;
      },
      ...(service ? { serviceActor: staff } : {}),
    });
    const handOver = async (version: string, buildId: string) => {
      const { form, ...result } = await build(tenant, 'acme/demo', { version, revision } as never);
      const manifest = JSON.parse(form.get('manifest') as string);
      form.set('manifest', JSON.stringify({ ...manifest, version, build: { ...manifest.build, id: buildId } }));
      form.set('buildResult', JSON.stringify({ ...result, usage: { ...result.usage!, buildId } }));
      form.set('tenant', tenant);
      return app.request(`/verticals/${encodeURIComponent('acme/demo')}/builds/${buildId}/release`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: form,
      });
    };
    // The first release registers the app; staff then list it, and the release under test is the next.
    expect((await handOver('1.0.0', 'build-1')).status).toBe(201);
    await host.admin.setVerticalListed(staff, 'acme/demo', true);
    const released = await handOver('1.0.1', 'build-2');
    expect(released.status, await released.clone().text()).toBe(201);
    const { id } = (await released.json()) as { id: string };
    expect(await host.admin.getVersion(staff, id)).toMatchObject({ admission, admissionNote: note });
    const promote = await app.request(`/verticals/${encodeURIComponent('acme/demo')}/channels/prod/promote`, {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: id }),
    });
    expect(promote.status, await promote.clone().text()).toBe(promoted);
  });

  it('sends an accepted build to the builder once, and holds its answer to the contract (#2951)', async () => {
    const sent: Array<{ url: string; tenant: string | null; scope?: string; pushedBy: string | null; body: unknown }> = [];
    const answering = (response: () => Response) => sourceBuildService({
      async fetch(request) {
        const scope = request.headers.get(BUILT_FOR_SCOPE_HEADER) ?? undefined;
        sent.push({ url: request.url, tenant: request.headers.get('x-substrat-tenant'), ...(scope ? { scope } : {}), pushedBy: request.headers.get(PUSHED_BY_HEADER), body: await request.json() });
        return response();
      },
    }, 'token');
    const input = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    await expect(answering(() => Response.json({ buildId: 'b1' }, { status: 202 })).accept!(tenant, 'acme/demo', input, pusher)).resolves.toEqual({ buildId: 'b1' });
    expect(sent).toEqual([{ url: 'https://builder/internal/builds', tenant, pushedBy: staff, body: { slug: 'acme/demo', request: input } }]);
    // The id a build credential carries goes along (D-66); without one the builder names the build.
    const named: (string | null)[] = [];
    const naming = sourceBuildService({ async fetch(request) { named.push(request.headers.get(BUILD_ID_HEADER)); return Response.json({ buildId: 'b1' }, { status: 202 }); } }, 'token');
    await naming.accept!(tenant, 'acme/demo', input, pusher);
    await naming.accept!(tenant, 'acme/demo', input, { ...pusher, buildId: '01M6R10KTYPSD5MNDWBTFKEBK0' });
    expect(named).toEqual([null, '01M6R10KTYPSD5MNDWBTFKEBK0']);
    // One for a scope (D-94) goes to a path a builder that would lose the scope does not have.
    sent.length = 0;
    await answering(() => Response.json({ buildId: 'b1' }, { status: 202 })).accept!(tenant, 'acme/demo', input, { ...pusher, builtForScope: 'scope-1', login: { issuer: 'https://login.acme.test', sub: 'owner-1', verifiedEmail: null } });
    expect(sent.map((s) => [s.url, s.scope, s.pushedBy])).toEqual([['https://builder/internal/scope-builds', 'scope-1', staff]]);
    // Whom the app is asked about again goes in the body: a header's value can reach a log (#4443).
    expect(sent[0]!.body).toMatchObject({ login: { sub: 'owner-1' } });
    await expect(answering(() => Response.json({ detail: 'an accepted build pins a revision' }, { status: 400 })).accept!(tenant, 'acme/demo', input, pusher)).rejects.toThrow(/pins a revision/);
    // A builder from before #2951 has no such route; one that answers 200 did not accept anything.
    await expect(answering(() => new Response(null, { status: 404 })).accept!(tenant, 'acme/demo', input, pusher)).rejects.toMatchObject({ status: 404 });
    await expect(answering(() => Response.json({ buildId: 'b1' })).accept!(tenant, 'acme/demo', input, pusher)).rejects.toMatchObject({ status: 502 });
    await expect(answering(() => Response.json({}, { status: 202 })).accept!(tenant, 'acme/demo', input, pusher)).rejects.toThrow(/shape this control plane does not know/);
    // Submitted source goes whole in the request, and a builder's refusal to keep it is relayed as its own.
    const submitted = { ...input, revision: undefined, snapshot: { files: [{ path: 'package.json', base64: 'e30=', executable: false }], directory: '.' } };
    sent.length = 0;
    await expect(answering(() => Response.json({ buildId: 'b2' }, { status: 202 })).accept!(tenant, 'acme/demo', submitted, pusher)).resolves.toEqual({ buildId: 'b2' });
    expect(sent[0]!.body).toEqual({ slug: 'acme/demo', request: JSON.parse(JSON.stringify(submitted)) });
    await expect(answering(() => Response.json({ detail: 'the submitted source is too large to keep' }, { status: 413 })).accept!(tenant, 'acme/demo', submitted, pusher)).rejects.toMatchObject({ status: 413, message: expect.stringMatching(/too large to keep/) });
  });

  it('keeps what stopped an accept for staff: a dropped connection, and the runtime text a builder sends beside its sentence (#2931)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const input = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    const dropped = sourceBuildService({ fetch: async () => { throw new Error('Network connection lost.'); } }, 'token');
    await expect(dropped.accept!(tenant, 'acme/demo', input, pusher)).rejects.toMatchObject({
      status: 502, message: 'the build service connection failed before it answered', diagnostic: 'Network connection lost.',
    });
    const sentence = 'the build service stopped before it said whether it accepted the build (build b1)';
    const stopped = (status: number) => sourceBuildService({ fetch: async () => Response.json({ detail: sentence, diagnostic: 'Error: SQLITE_FULL' }, { status }) }, 'token');
    // Any 5xx is the control plane's 502, as an accept's failure always was.
    await expect(stopped(500).accept!(tenant, 'acme/demo', input, pusher)).rejects.toMatchObject({ status: 502, message: sentence, diagnostic: 'Error: SQLITE_FULL' });
    log.mockRestore();
  });

  it.each([
    ['the staff route', 'build.accept', 'interrupted'],
    ['a deploy whose client asked for an answer at once', 'deploy.build', 'accept-interrupted'],
  ])('files what stopped an accept through %s for staff alone, and answers the sentence (#2931)', async (_route, operation, stage) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sentence = 'the build service stopped before it said whether it accepted the build (build b1)';
    const service = sourceBuildService({
      fetch: async () => Response.json({ detail: sentence, diagnostic: 'Error: Network connection lost. [retryable]' }, { status: 502 }),
    }, 'token');
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: service, deployVertical: deploy,
    });
    const response = operation === 'build.accept'
      ? await app.request('/verticals/demo/builds', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, body: JSON.stringify({ version: '1.0.0', revision, tenant: 'acme' }) })
      : await push({ version: '1.0.0', revision }, { ...builderHeaders, prefer: 'respond-async' });
    expect(response.status).toBe(502);
    const answer = await response.text();
    expect(answer).toContain(sentence);
    expect(answer).not.toContain('Network connection lost');

    const rows = (await host.admin.listOpsFailures(staff, {})).filter((r) => r.operation === operation);
    expect(rows).toHaveLength(2);
    const tenantRow = rows.find((r) => r.tenantId === tenant)!;
    const staffRow = rows.find((r) => r.tenantId === null)!;
    expect(tenantRow).toMatchObject({ message: sentence, stage, vertical: 'acme/demo', status: 502 });
    expect(tenantRow.message).not.toContain('Network connection lost');
    expect(staffRow.message).toContain('Network connection lost. [retryable]');
    expect(staffRow.reference).toBe(tenantRow.reference);
    log.mockRestore();
  });

  it('holds what the builder answers for a record to the contract (#2931)', async () => {
    const answer = (response: Response) => sourceBuildService({ fetch: async () => response }, 'token').record(tenant, 'a/b');
    await expect(answer(Response.json({ outcome: 'lost' }))).rejects.toThrow(/shape this control plane does not know/);
    await expect(answer(new Response(null, { status: 404 }))).resolves.toBeNull();
  });

  it('relays the versions the builder builds with, and a builder that cannot say as a 404 (#3503)', async () => {
    const read = (service: SourceBuildService) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret), sourceBuilds: service,
    }).request('/source-builds/toolchain', { headers: builderHeaders });
    const versions = { cli: '0.63.0', contracts: '0.215.0' };
    const known = await read({ build, projects, record, changes, toolchain: async () => versions });
    expect(known.status).toBe(200);
    expect(known.headers.get('x-substrat-platform-features')?.split(',')).toContain('source-builder-toolchain');
    expect(await known.json()).toEqual(versions);
    // An older builder answers 404 for the route it does not have; an older service has no method.
    const old = sourceBuildService({ fetch: async () => new Response(null, { status: 404 }) }, 'token');
    expect((await read(old)).status).toBe(404);
    const none = await read({ build, projects, record, changes });
    expect(none.status).toBe(404);
    expect(none.headers.get('x-substrat-platform-features')?.split(',')).not.toContain('source-builder-toolchain');
    const garbled = sourceBuildService({ fetch: async () => Response.json({ cli: 1 }) }, 'token');
    await expect(garbled.toolchain!()).rejects.toThrow(/shape this control plane does not know/);
  });

  it('relays the files the builder holds, and a builder that lists none as a 404 (#4196)', async () => {
    const read = (service: SourceBuildService) => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret), sourceBuilds: service,
    }).request('/source-builds/held-files', { headers: builderHeaders });
    const held = { id: 'i1', files: ['a'.repeat(64)] };
    const listed = await read(sourceBuildService({ fetch: async (input) => {
      expect(new URL(input instanceof Request ? input.url : String(input)).pathname).toBe('/internal/held-files');
      return Response.json(held);
    } }, 'token'));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual(held);
    // Switched off or older: the builder answers 404; a service from before has no method at all.
    expect((await read(sourceBuildService({ fetch: async () => new Response(null, { status: 404 }) }, 'token'))).status).toBe(404);
    expect((await read({ build, projects, record, changes })).status).toBe(404);
    const garbled = sourceBuildService({ fetch: async () => Response.json({ files: ['x'] }) }, 'token');
    await expect(garbled.heldFiles!()).rejects.toThrow(/shape this control plane does not know/);
    // A held file is not kept with an accepted build's snapshot, so the accept bound counts none of it.
    expect(submittedSourceBytes({ version: '1', snapshot: { directory: '.', files: [
      { path: 'package.json', base64: 'e30=', executable: false }, { path: 'big.ts', sha256: 'a'.repeat(64), executable: false },
    ] } } as never)).toBe(4);
  });

  it('gives builders only their own project catalogue', async () => {
    projects.mockResolvedValue(Response.json({ projects: [] }));
    const response = await app.request('/projects?tenant=foreign', { headers: builderHeaders });
    expect(response.status).toBe(200);
    expect(projects).toHaveBeenCalledWith(tenant, expect.any(Request));
  });
});
