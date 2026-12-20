import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { migrationDigestOf, platformActorId, tenantId, type SourceBuildService } from '@substrat-run/contracts';
import { MODEL_CATALOG } from '@substrat-run/model-providers';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintPushToken, pushActorFor, pushTokenBuilderAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { modelDefaultRefusal, storedModelSettings } from '../src/model-default.js';

/**
 * D-102: a model setting's declared default must be a model the catalog lists for the setting's
 * purpose. The control plane checks it on every path that records a version (the push a CLI, the
 * dashboard and the studio make through `/deploy`, an accepted build's hand-over, and the version
 * route), before anything is uploaded or recorded, on the route that registers an app with its settings,
 * whose settings an install form and an app's environment offer, and again at admit. Listing and reading
 * a recorded version run no check.
 */
const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
const CHAT = MODEL_CATALOG.find((entry) => entry.purpose === 'chat' && entry.status === 'active')!.id;
const NOW = Date.UTC(2026, 11, 12, 12);
const setting = (over: Record<string, unknown>) => ({ key: 'MODEL', kind: 'model', description: 'A model', required: false, secret: false, ...over });

describe('a model setting’s declared default (D-102)', () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const secret = 'model-default-test';
  const revision = 'a'.repeat(40);
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const deploy = vi.fn(async () => {});
  /** The env-spec the next build declares. */
  let envSpec: unknown[] = [];
  let builderHeaders: Record<string, string>;

  const build = vi.fn<SourceBuildService['build']>(async (_tenant, _slug, input) => {
    const form = new FormData();
    form.set('manifest', JSON.stringify({
      version: input.version, entry: 'worker.js', compatibilityDate: '2026-06-01',
      doClasses: [], bindings: [], migrations: [],
      registry: { permissions: [], roles: [], entityGrants: [] },
      digests: { manifest: 'manifest', permission: 'permission', migration: await migrationDigestOf({ doClasses: [], migrations: [] }) },
      build: { id: 'build-1', projectId: 'project-1', revision, toolchain: 'pinned-toolchain' },
      envSpec,
    }));
    form.set('worker.js', new Blob(['export default {fetch(){return new Response("built")}}'], { type: 'application/javascript+module' }), 'worker.js');
    return { form, projectId: 'project-1', revision, dataLoss: { status: 'passed', authored: 0 }, usage: { buildId: 'build-1', ms: 1_000 } };
  });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'cp-model-default-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    deploy.mockClear();
    build.mockClear();
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
    });
    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    builderHeaders = { 'x-service-token': token, 'content-type': 'application/json' };
  });
  afterEach(async () => {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** `substrat push`: the source goes to `/deploy`, which builds it and publishes the release. */
  const push = (declared: unknown[], version = `1.0.${ulid().toLowerCase()}`) => {
    envSpec = declared;
    return app.request('/verticals/demo/deploy', { method: 'POST', headers: builderHeaders, body: JSON.stringify({ version, revision }) });
  };
  const detailOf = async (res: Response) => ((await res.json()) as { detail?: string }).detail ?? '';
  const recorded = async () => (await host.admin.listVersions(staff, 'acme/demo', { limit: 50, order: 'desc' })).map((v) => v.version);

  describe('through /deploy, the route the CLI, the dashboard and the studio push through', () => {
    it('refuses an embedding default the catalog does not list, before anything is uploaded or recorded', async () => {
      const res = await push([setting({ key: 'EMBEDDING_MODEL', purpose: 'embeddings', default: 'cloudflare:@cf/unlisted/embedder' })], '1.0.0');
      expect(res.status).toBe(400);
      const text = await detailOf(res);
      expect(text).toContain("A model setting's declared default is refused: the embeddings model setting 'EMBEDDING_MODEL' declares the default 'cloudflare:@cf/unlisted/embedder'");
      expect(text).toContain(`for embeddings settings: ${BGE_M3}`);
      expect(text).toContain('because the CLI cannot');
      expect(text).not.toContain('names no purpose');
      expect(build).toHaveBeenCalledOnce();
      expect(deploy).not.toHaveBeenCalled();
      expect(await recorded()).toEqual([]);
    });

    it('refuses a chat default the catalog does not list, and says a setting that names no purpose is a chat setting', async () => {
      const res = await push([setting({ default: 'cloudflare:@cf/unlisted/chatter' })]);
      expect(res.status).toBe(400);
      const text = await detailOf(res);
      expect(text).toContain("the chat model setting 'MODEL' declares the default 'cloudflare:@cf/unlisted/chatter'");
      expect(text).toContain(`for chat settings: ${CHAT}`);
      expect(text).toContain('A model setting that names no purpose is a chat setting.');
      expect(deploy).not.toHaveBeenCalled();
    });

    it('refuses a chat default that is an embedding model, and an embedding default that is a chat model', async () => {
      const chatWithEmbedding = await push([setting({ default: BGE_M3 })]);
      expect(chatWithEmbedding.status).toBe(400);
      expect(await detailOf(chatWithEmbedding)).toContain(`the chat model setting 'MODEL' declares the default '${BGE_M3}'`);
      const embeddingWithChat = await push([setting({ purpose: 'embeddings', default: CHAT })]);
      expect(embeddingWithChat.status).toBe(400);
      expect(await detailOf(embeddingWithChat)).toContain(`the embeddings model setting 'MODEL' declares the default '${CHAT}'`);
      expect(deploy).not.toHaveBeenCalled();
      expect(await recorded()).toEqual([]);
    });

    it('names every refused setting, and the catalog’s ids once per purpose at the end', async () => {
      const text = await detailOf(await push([
        setting({ key: 'A', default: 'x:a' }),
        setting({ key: 'B', default: 'x:b' }),
        setting({ key: 'C', purpose: 'embeddings', default: 'x:c' }),
      ]));
      expect(text).toContain("'A' declares the default 'x:a'");
      expect(text).toContain("'B' declares the default 'x:b'");
      expect(text).toContain("'C' declares the default 'x:c'");
      expect(text.split('for chat settings:').length).toBe(2);
      expect(text.split('for embeddings settings:').length).toBe(2);
      expect(text.indexOf('for chat settings:')).toBeGreaterThan(text.indexOf("'C' declares"));
    });

    it('publishes listed defaults, a model setting with none or an empty one, and a setting that is not a model setting whatever its default', async () => {
      const res = await push([
        setting({ key: 'CHAT_MODEL', default: CHAT }),
        setting({ key: 'EMBEDDING_MODEL', purpose: 'embeddings', default: BGE_M3 }),
        setting({ key: 'NO_DEFAULT', purpose: 'embeddings' }),
        setting({ key: 'EMPTY_DEFAULT', default: '' }),
        { key: 'GREETING', description: 'Words', required: false, secret: false, default: 'cloudflare:@cf/unlisted/anything' },
      ], '2.0.0');
      expect(res.status, await res.clone().text()).toBe(201);
      expect(deploy).toHaveBeenCalledOnce();
      expect(await recorded()).toEqual(['2.0.0']);
    });
  });

  it('refuses an accepted build’s release on its hand-over, before anything is uploaded or recorded', async () => {
    envSpec = [setting({ purpose: 'embeddings', default: CHAT })];
    const { form, ...result } = await build(tenant, 'acme/demo', { version: '1.0.0', revision } as never);
    form.set('buildResult', JSON.stringify(result));
    form.set('tenant', tenant);
    form.set('requestedVersion', '1.0.0');
    const res = await app.request(`/verticals/${encodeURIComponent('acme/demo')}/builds/build-1/release`, { method: 'POST', headers: asStaff, body: form });
    expect(res.status).toBe(400);
    expect(await detailOf(res)).toContain(`the embeddings model setting 'MODEL' declares the default '${CHAT}'`);
    expect(deploy).not.toHaveBeenCalled();
    expect(await recorded()).toEqual([]);
  });

  it('refuses on the version route too, and records nothing', async () => {
    await host.admin.registerVertical(staff, { slug: 'assist', name: 'Assist', source: 'cli' });
    const id = ulid();
    const res = await app.request('/verticals/assist/versions', {
      method: 'POST',
      headers: { ...asStaff, 'content-type': 'application/json' },
      body: JSON.stringify({
        id, verticalSlug: 'assist', version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
          envSpec: [setting({ purpose: 'embeddings', default: 'cloudflare:@cf/unlisted/embedder' })],
        }),
      }),
    });
    expect(res.status).toBe(400);
    expect(await detailOf(res)).toContain("the embeddings model setting 'MODEL' declares the default 'cloudflare:@cf/unlisted/embedder'");
    expect(await host.admin.getVersion(staff, id)).toBeFalsy();
  });

  it('refuses on the register route too, and keeps the settings a registration already holds', async () => {
    const register = (declared: unknown[]) =>
      app.request('/verticals', {
        method: 'POST',
        headers: { ...asStaff, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: 'assist', name: 'Assist', source: 'cli', envSpec: declared }),
      });
    const registered = async () => (await host.admin.listVerticals(staff)).find((v) => v.slug === 'assist')?.envSpec;
    const refused = await register([setting({ purpose: 'embeddings', default: CHAT })]);
    expect(refused.status).toBe(400);
    expect(await detailOf(refused)).toContain(`the embeddings model setting 'MODEL' declares the default '${CHAT}'`);
    expect(await registered()).toBeUndefined();
    const listed = [setting({ purpose: 'embeddings', default: BGE_M3 })];
    expect((await register(listed)).status).toBe(201);
    // A registration that refreshes the settings is held to the same rule, and leaves them as they were.
    const again = await register([setting({ default: 'cloudflare:@cf/unlisted/chat' })]);
    expect(again.status).toBe(400);
    expect(await detailOf(again)).toContain("the chat model setting 'MODEL' declares the default 'cloudflare:@cf/unlisted/chat'");
    expect(await registered()).toEqual([expect.objectContaining({ key: 'MODEL', purpose: 'embeddings', default: BGE_M3 })]);
  });

  describe('at admit', () => {
    /** A version recorded with no check of the host's own, as one recorded before the catalog stopped listing its default is. */
    const recordedWith = async (declared: unknown) => {
      await host.admin.registerVertical(staff, { slug: 'assist', name: 'Assist', source: 'cli' });
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'assist', version: id.toLowerCase(), manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({
          version: id.toLowerCase(), entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
          envSpec: declared,
        }),
      });
      return id;
    };
    const admit = (id: string) => app.request(`/verticals/assist/versions/${id}/admit`, { method: 'POST', headers: asStaff });

    it('refuses a version whose default the catalog no longer lists, and listing and reading it run no check', async () => {
      const id = await recordedWith([setting({ default: 'cloudflare:@cf/retired/model' })]);
      const listed = await app.request('/verticals/assist/versions', { headers: asStaff });
      expect(listed.status).toBe(200);
      expect(((await listed.json()) as { entries: { id: string }[] }).entries.map((v) => v.id)).toContain(id);
      expect((await app.request(`/verticals/assist/versions/${id}/registry`, { headers: asStaff })).status).toBe(200);
      expect((await app.request(`/verticals/assist/versions/${id}/schedules`, { headers: asStaff })).status).toBe(200);

      const refused = await admit(id);
      expect(refused.status).toBe(400);
      expect(await detailOf(refused)).toContain("the chat model setting 'MODEL' declares the default 'cloudflare:@cf/retired/model'");
      expect((await host.admin.getVersion(staff, id))?.admission).toBe('pending');
    });

    it('checks every model setting it can read, though another setting fails today’s full parse', async () => {
      const id = await recordedWith([
        { key: 'GREETING', purpose: 'embeddings' },
        setting({ key: 'EMBEDDING_MODEL', purpose: 'embeddings', default: CHAT }),
      ]);
      const refused = await admit(id);
      expect(refused.status).toBe(400);
      expect(await detailOf(refused)).toContain(`the embeddings model setting 'EMBEDDING_MODEL' declares the default '${CHAT}'`);
    });

    it('refuses, fail-closed, a version whose settings cannot be read at all', async () => {
      for (const declared of [[42, setting({ default: CHAT })], [setting({ default: 7 })], { MODEL: CHAT }]) {
        const refused = await admit(await recordedWith(declared));
        expect(refused.status, JSON.stringify(declared)).toBe(400);
        expect(await detailOf(refused)).toContain("The version's model settings cannot be read");
      }
    });

    it('admits a version whose defaults are listed', async () => {
      const admitted = await admit(await recordedWith([setting({ default: CHAT }), setting({ key: 'EMBEDDING_MODEL', purpose: 'embeddings', default: BGE_M3 })]));
      expect(admitted.status, await admitted.clone().text()).toBe(200);
      expect(((await admitted.json()) as { admission: string }).admission).toBe('admitted');
    });

    it('answers 404 for a version it does not hold', async () => {
      expect((await admit(ulid())).status).toBe(404);
    });
  });
});

describe('modelDefaultRefusal', () => {
  it('answers null for no settings, a model setting with no default or an empty one, and a listed default', () => {
    expect(modelDefaultRefusal(undefined, NOW)).toBeNull();
    expect(modelDefaultRefusal([setting({})], NOW)).toBeNull();
    expect(modelDefaultRefusal([setting({ default: '' })], NOW)).toBeNull();
    expect(modelDefaultRefusal([setting({ default: CHAT }), setting({ key: 'E', purpose: 'embeddings', default: BGE_M3 })], NOW)).toBeNull();
  });

  it('refuses a purpose the catalog does not know', () => {
    expect(modelDefaultRefusal([setting({ purpose: 'images', default: CHAT })], NOW)).toContain("the model setting 'MODEL' names the purpose 'images'");
  });
});

describe('storedModelSettings', () => {
  it('reads a stored manifest leniently, setting by setting, for the fields the check needs', () => {
    expect(storedModelSettings(null)).toEqual({ ok: true, envSpec: [] });
    expect(storedModelSettings(JSON.stringify({ version: '1' }))).toEqual({ ok: true, envSpec: [] });
    expect(storedModelSettings(JSON.stringify({ envSpec: [{ key: 'GREETING', purpose: 'embeddings' }, setting({ default: CHAT })] }))).toEqual({
      ok: true,
      envSpec: [{ key: 'GREETING', purpose: 'embeddings' }, { key: 'MODEL', kind: 'model', default: CHAT }],
    });
  });

  it('refuses what it cannot read: a manifest that is not JSON, an envSpec that is not a list, a setting with no key or a field of the wrong type', () => {
    expect(storedModelSettings('{not json')).toMatchObject({ ok: false, refusal: expect.stringContaining('not JSON') });
    expect(storedModelSettings(JSON.stringify({ envSpec: {} }))).toMatchObject({ ok: false, refusal: expect.stringContaining('not a list') });
    expect(storedModelSettings(JSON.stringify({ envSpec: [setting({}), { kind: 'model' }, setting({ purpose: 3 })] }))).toMatchObject({
      ok: false,
      refusal: expect.stringContaining('envSpec[1], envSpec[2] are not a setting'),
    });
  });
});
