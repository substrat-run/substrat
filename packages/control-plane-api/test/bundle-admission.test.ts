import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { AUTO_ADMISSION_NOTE, PLATFORM_BUILD_ADMISSION_NOTE, platformActorId, tenantId, type VerticalVersion } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  BUNDLE_NOT_ADMITTED_REASON,
  bundleDigestOf,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  PLATFORM_ENTRY_MODULE,
  UNSAFE_devPlatformActorAuth,
  type VerticalBundle,
} from '../src/index.js';
import {
  PLATFORM_BROKER_FACET_MODULE, PLATFORM_HOST_DATA_MODULE, PLATFORM_HOST_MODULE, PLATFORM_PASSES_MODULE, PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_MODULE,
} from '@substrat-run/contracts';
import { ownReservedModule, PLATFORM_IDENTITY_MODULE, PLATFORM_MODULES, reservedModuleName } from '../src/platform-entry.js';
import { ScriptMissingError } from '../src/wfp.js';

/**
 * #3612 (plugin-listing.md §4): a listed release is admitted on the bytes the control plane stores.
 * Through the real deploy, admit, promote and listing routes over the pure host, with the runtime's
 * archive read-back faked. One door, built with no option: the switch that once held this rule is
 * gone (removed once TEST and production had run with it on), so leaving a setting out cannot turn it off.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const SOURCE = 'export default { fetch() { return new Response("ok") } }';
const module = (name: string, source: string, contentType = 'application/javascript+module') =>
  ({ name, content: enc(source), contentType });

describe('a release admitted on the bytes the control plane stores (#3612)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  const deployVertical = vi.fn(async (_ref: string, _bundle: VerticalBundle) => {});
  /** What the runtime gives back from a version's archive script. */
  let readBack: VerticalBundle['modules'] = [];
  const readArchive = vi.fn(async (_ref: string) => readBack);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-bundle-admission-'));
    host = new SqliteScopeHost({ dir });
    const common = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical,
      fetchVerticalModules: readArchive,
    };
    api = createControlPlaneApi(common);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A staff push pinned to a workspace: the app is that tenant's, private until listed. */
  const pushOf = (workspace: string, name: string, version: string, extra: VerticalBundle['modules'] = []) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'reported-by-the-push', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    }));
    fd.set('tenant', workspace);
    fd.set('worker.js', new Blob([SOURCE], { type: 'application/javascript+module' }), 'worker.js');
    for (const m of extra) fd.set(m.name, new Blob([new Uint8Array(m.content)], { type: m.contentType }), m.name);
    return api.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
  };
  const push = async (workspace: string, name: string, version: string): Promise<VerticalVersion> => {
    const res = await pushOf(workspace, name, version);
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as VerticalVersion;
  };
  /** A tenant's app, pushed once and admitted by its owner (D-36); listed by staff when asked. */
  const tenantApp = async (listed: boolean) => {
    const workspace = `ws-${ulid().toLowerCase()}`;
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: workspace, name: workspace });
    const name = `app-${ulid().toLowerCase()}`;
    const first = await push(workspace, name, '0.1.0');
    if (listed) await host.admin.setVerticalListed(staff, first.verticalSlug, true);
    return { workspace, name, slug: first.verticalSlug, first };
  };
  const promote = (slug: string, versionId: string) =>
    api.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId }),
    });
  const list = (slug: string) =>
    api.request(`/verticals/${encodeURIComponent(slug)}/listing`, { method: 'POST', headers: json, body: JSON.stringify({ listed: true }) });
  const listedNow = async (slug: string) => (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.listed;
  const admit = (slug: string, versionId: string) =>
    api.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/admit`, { method: 'POST', headers: auth });
  const prodOf = async (slug: string) =>
    (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId ?? null;

  it('the digest is the module bytes alone: platform modules, part order and content types do not move it, one byte does', async () => {
    const own = [module('worker.js', SOURCE), module('lib/util.js', 'export const x = 1;')];
    const base = await bundleDigestOf(own);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    // What the runtime gives back: its own order, its own content types, and the uploader's modules.
    expect(await bundleDigestOf([
      module(PLATFORM_ENTRY_MODULE, 'export default {}'),
      module(PLATFORM_IDENTITY_MODULE, 'export default {}'),
      module('lib/util.js', 'export const x = 1;', 'application/javascript'),
      module('worker.js', SOURCE, 'text/javascript'),
    ])).toBe(base);
    expect(await bundleDigestOf([module('worker.js', `${SOURCE} `), own[1]!])).not.toBe(base);
    // A byte moved across the boundary between a name and its content is another bundle.
    expect(await bundleDigestOf([module('worker.j', `s${SOURCE}`), own[1]!])).not.toBe(base);
  });

  it('a push stores the digest of the bytes received, beside the one it reported; staff admission records it with who', async () => {
    const { workspace, name, slug } = await tenantApp(true);
    const v = await push(workspace, name, '0.2.0');
    expect(v.bundleDigest).toBe(await bundleDigestOf([module('worker.js', SOURCE)]));
    expect(v.manifestDigest).toBe('reported-by-the-push');
    // A platform build, listed app or not: admitted on publish, noted as one.
    expect([v.admission, v.admissionNote]).toEqual(['admitted', PLATFORM_BUILD_ADMISSION_NOTE]);

    const res = await admit(slug, v.id);
    expect(res.status, await res.clone().text()).toBe(200);
    const [line] = (await host.admin.auditLog(staff, { action: 'admitVersion' })).filter(
      (e) => (e.after as { versionId?: string } | null)?.versionId === v.id,
    );
    expect(line).toMatchObject({ actor: staff, after: { admission: 'admitted', versionId: v.id, bundleDigest: v.bundleDigest } });
  });

  const CHANGED = [module(PLATFORM_ENTRY_MODULE, 'export default {}'), module('worker.js', `${SOURCE}// changed`)];

  it('a promote of a version whose bytes read back are not the stored ones is refused before the channel moves, and recorded as an operational failure', async () => {
    // Any app's: bytes that are not the stored ones are never right, listed or not.
    const { slug, first } = await tenantApp(false);
    readBack = CHANGED;
    deployVertical.mockClear();
    const res = await promote(slug, first.id);
    expect(res.status, await res.clone().text()).toBe(409);
    const said = (await res.json()) as { reason?: string; error?: string };
    expect(said.reason).toBe(BUNDLE_NOT_ADMITTED_REASON);
    expect(said.error).toContain('nothing was promoted');
    // Judged before anything moves: the channel still names nothing.
    expect(await prodOf(slug)).toBeNull();
    expect(deployVertical).not.toHaveBeenCalled();
    // The failure row is written in flight, beside the answer.
    await vi.waitFor(async () => {
      const failures = await host.admin.listOpsFailures(staff, { vertical: slug, operation: 'deploy.bundle-admission' });
      expect(failures).toHaveLength(1);
    });
  });

  it('the serve judges the bytes again: a script that changed after the promote judged it is not uploaded', async () => {
    const { slug, first } = await tenantApp(false);
    readBack = CHANGED;
    readArchive.mockImplementationOnce(async () => [module('worker.js', SOURCE)]);
    deployVertical.mockClear();
    const res = await promote(slug, first.id);
    expect(res.status, await res.clone().text()).toBe(502);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('a promote of a version whose script cannot be read is refused before the channel moves, and goes through once it can', async () => {
    const { slug, first } = await tenantApp(false);
    readBack = [module('worker.js', SOURCE)];
    readArchive.mockRejectedValueOnce(new Error('unreachable'));
    const res = await promote(slug, first.id);
    expect(res.status).toBe(503);
    const said = await res.text();
    expect(said).toContain('nothing was promoted. Try again');
    expect(said).not.toContain('unreachable');
    expect(await prodOf(slug)).toBeNull();
    // Nothing changed and the next try may read it, so no operational failure is filed.
    expect(await host.admin.listOpsFailures(staff, { vertical: slug })).toEqual([]);
    expect((await promote(slug, first.id)).status).toBe(200);
    expect(await prodOf(slug)).toBe(first.id);
  });

  it('a promote of a version whose script is gone says to push again, and files one failure', async () => {
    const { slug, first } = await tenantApp(false);
    readArchive.mockRejectedValueOnce(new ScriptMissingError('gone'));
    const res = await promote(slug, first.id);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('is missing; nothing was promoted. Push the app again');
    expect(await prodOf(slug)).toBeNull();
    expect(await host.admin.listOpsFailures(staff, { vertical: slug })).toHaveLength(1);
  });

  it('a promote of a version the platform holds no manifest of is refused before the channel moves', async () => {
    const { slug, first } = await tenantApp(false);
    vi.spyOn(host.admin, 'versionManifest').mockResolvedValue(null);
    const res = await promote(slug, first.id);
    vi.restoreAllMocks();
    expect([res.status, await res.text()]).toEqual([502, expect.stringContaining('nothing was promoted. Push the app again')]);
    expect(await prodOf(slug)).toBeNull();
  });

  it('an app is listed only while the bytes of the version on prod are the stored ones', async () => {
    const { slug, first } = await tenantApp(false);
    readBack = [module('worker.js', SOURCE)];
    expect((await promote(slug, first.id)).status).toBe(200);
    readBack = CHANGED;
    const refused = await list(slug);
    expect(refused.status, await refused.clone().text()).toBe(409);
    expect(((await refused.json()) as { reason?: string }).reason).toBe(BUNDLE_NOT_ADMITTED_REASON);
    expect(await listedNow(slug)).toBe(false);
    readBack = [module('worker.js', SOURCE)];
    expect((await list(slug)).status).toBe(200);
    expect(await listedNow(slug)).toBe(true);
  });

  it('a name the platform reserves is one name in every spelling; the modules a push sends under names of the platform are not reserved', () => {
    for (const name of PLATFORM_MODULES) {
      for (const spelled of [name, `./${name}`, `/${name}`, `lib/../${name}`, `.\\${name}`, name.toUpperCase()]) {
        expect(reservedModuleName(['worker.js', spelled]), spelled).toBe(spelled);
      }
    }
    expect(reservedModuleName([
      'worker.js', `lib/${PLATFORM_ENTRY_MODULE}`, PLATFORM_PASSES_MODULE, PLATFORM_SCOPE_FACET_MODULE, PLATFORM_BROKER_FACET_MODULE,
      PLATFORM_ROUTES_FACET_MODULE, PLATFORM_HOST_MODULE, PLATFORM_HOST_DATA_MODULE,
    ])).toBeUndefined();
  });

  it('a push that carries a module under a name the platform reserves is refused, and nothing is stored', async () => {
    const { workspace, name, slug, first } = await tenantApp(false);
    deployVertical.mockClear();
    const res = await pushOf(workspace, name, '0.2.0', [module(`./${PLATFORM_ENTRY_MODULE}`, 'export default {}')]);
    expect(res.status).toBe(422);
    expect(await res.text()).toContain(`'./${PLATFORM_ENTRY_MODULE}' is a name the platform reserves`);
    expect(deployVertical).not.toHaveBeenCalled();
    expect((await host.admin.listVersions(staff, slug)).map((v) => v.id)).toEqual([first.id]);
  });

  it('a stored version with a module of its own under a reserved name is not promoted; one that read back with the uploader’s is', async () => {
    const usual = await tenantApp(true);
    // Wrapped by the platform's entry, which its script therefore gives back.
    readBack = [module(PLATFORM_ENTRY_MODULE, 'export default {}'), module('worker.js', SOURCE)];
    deployVertical.mockClear();
    const wrapped = await promote(usual.slug, usual.first.id);
    expect(wrapped.status, await wrapped.clone().text()).toBe(200);
    expect(deployVertical).toHaveBeenCalledOnce();

    const { slug, first } = await tenantApp(true);
    // Writes the invocation line with no platform stamp, so the platform's entry does not wrap it.
    const source = `console.log({ substrat: 'invocation' }); ${SOURCE}`;
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: `0.0.${id.toLowerCase()}`,
      manifestDigest: 'm0',
      permissionDigest: 'p1',
      migrationDigest: 'g1',
      deploymentRef: deploymentRefFor(slug, id),
      manifestJson: await host.admin.versionManifest(staff, slug, first.id),
      bundleDigest: await bundleDigestOf([module('worker.js', source)]),
    });
    expect((await admit(slug, id)).status).toBe(200);
    readBack = [module('worker.js', source), module(PLATFORM_ENTRY_MODULE, 'export const own = 1;')];
    deployVertical.mockClear();
    const refused = await promote(slug, id);
    expect(refused.status, await refused.clone().text()).toBe(409);
    expect(await prodOf(slug)).toBeNull();
    expect(await refused.text()).toContain(`carries '${PLATFORM_ENTRY_MODULE}', a name the platform reserves`);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('a reserved name in another spelling is the app’s own in any stored bundle, one the platform’s entry wraps too', () => {
    const wrapped = [module('worker.js', SOURCE), module(PLATFORM_ENTRY_MODULE, 'export default {}')];
    expect(ownReservedModule({ entry: 'worker.js', modules: wrapped })).toBeUndefined();
    const spelled = `./${PLATFORM_ENTRY_MODULE}`;
    expect(ownReservedModule({ entry: 'worker.js', modules: [...wrapped, module(spelled, 'export const own = 1;')] })).toBe(spelled);
  });

  it.each([
    // From before the platform's entry: the app writes its own line, and its script holds its modules alone.
    ['pushed before the platform’s entry', `console.log({ substrat: 'invocation' }); ${SOURCE}`, []],
    ['wrapped by an earlier release', SOURCE, [module(PLATFORM_ENTRY_MODULE, 'export { default } from "./worker.js"; // an earlier one')]],
  ])('an old version with no digest is uploaded again: %s', async (_what, source, added) => {
    const { slug, first } = await tenantApp(false);
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: `0.0.${id.toLowerCase()}`,
      manifestDigest: 'm0',
      permissionDigest: 'p1',
      migrationDigest: 'g1',
      deploymentRef: deploymentRefFor(slug, id),
      manifestJson: await host.admin.versionManifest(staff, slug, first.id),
    });
    await host.admin.admitVersion(staff, id);
    readBack = [...added, module('worker.js', source)];
    deployVertical.mockClear();
    const res = await promote(slug, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(deployVertical).toHaveBeenCalledOnce();
  });

  it('a digest named in a JSON publish is never stored: the version waits, and its admission and promote are refused', async () => {
    const { slug, first } = await tenantApp(true);
    const id = ulid();
    const res = await api.request(`/verticals/${encodeURIComponent(slug)}/versions`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        id,
        verticalSlug: slug,
        version: `0.0.${id.toLowerCase()}`,
        manifestDigest: 'm0',
        permissionDigest: 'p1',
        migrationDigest: 'g1',
        deploymentRef: deploymentRefFor(slug, id),
        // A real digest of real bytes, named by the caller: the control plane did not take it here.
        bundleDigest: first.bundleDigest,
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    expect((await host.admin.getVersion(staff, id, slug))?.bundleDigest ?? null).toBeNull();
    expect((await host.admin.getVersion(staff, id, slug))?.admission).toBe('pending');

    expect((await admit(slug, id)).status).toBe(409);
    const vouched = (await host.admin.auditLog(staff, { action: 'admitVersion' })).filter(
      (e) => (e.after as { versionId?: string } | null)?.versionId === id,
    );
    expect(vouched).toEqual([]);
    readBack = [module('worker.js', SOURCE)];
    deployVertical.mockClear();
    expect((await promote(slug, id)).status).toBe(409);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('a platform build is admitted, noted as one; a version whose bytes no build produced waits and is admitted by nobody (owner decision 2026-12-21)', async () => {
    const { workspace, name, slug, first } = await tenantApp(false);
    // A push is a source build here: the platform built these bytes. A private app no longer self-admits.
    const built = await push(workspace, name, '0.2.0');
    expect([first.admissionNote, built.admission, built.admissionNote]).toEqual([PLATFORM_BUILD_ADMISSION_NOTE, 'admitted', PLATFORM_BUILD_ADMISSION_NOTE]);
    expect(first.admissionNote).not.toBe(AUTO_ADMISSION_NOTE);
    // Staff may still vouch for it by hand, which clears the note.
    expect((await admit(slug, built.id)).status).toBe(200);
    expect((await host.admin.getVersion(staff, built.id))?.admissionNote ?? null).toBeNull();

    const id = ulid();
    const registered = await api.request(`/verticals/${encodeURIComponent(slug)}/versions`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        id, verticalSlug: slug, version: `0.0.${id.toLowerCase()}`, manifestDigest: 'm0', permissionDigest: 'p1',
        migrationDigest: 'g1', deploymentRef: deploymentRefFor(slug, id),
      }),
    });
    expect(registered.status, await registered.clone().text()).toBe(201);
    expect(((await registered.json()) as VerticalVersion).admission).toBe('pending');
    const refused = await admit(slug, id);
    expect([refused.status, ((await refused.json()) as { reason?: string }).reason]).toEqual([409, BUNDLE_NOT_ADMITTED_REASON]);
  });

  it('a listed app’s version pushed before the digest is refused at admission, promote and listing', async () => {
    const { slug, first } = await tenantApp(true);
    // Pushed before the control plane took a digest: the same row, with none.
    const early = ulid();
    await host.admin.publishVersion(staff, {
      id: early,
      verticalSlug: slug,
      version: `0.0.${early.toLowerCase()}`,
      manifestDigest: 'm0',
      permissionDigest: 'p1',
      migrationDigest: 'g1',
      deploymentRef: first.deploymentRef,
      manifestJson: await host.admin.versionManifest(staff, slug, first.id),
    });
    readBack = [module('worker.js', SOURCE)];

    const refused = await admit(slug, early);
    expect(refused.status).toBe(409);
    // Judged on the version's own app: a path naming another app does not get it admitted.
    expect((await admit((await tenantApp(false)).slug, early)).status).toBe(409);
    expect(((await refused.json()) as { reason?: string }).reason).toBe(BUNDLE_NOT_ADMITTED_REASON);

    deployVertical.mockClear();
    const held = await promote(slug, early);
    expect(held.status).toBe(409);
    expect(await prodOf(slug)).toBeNull();
    expect(deployVertical).not.toHaveBeenCalled();

    // Prod runs the version pushed before the digest (served before the rule held), then the app is unlisted.
    await host.admin.admitVersion(staff, early);
    await host.admin.promoteVersion(staff, slug, 'prod', early);
    await host.admin.setVerticalListed(staff, slug, false);
    const unlisted = await list(slug);
    expect(unlisted.status).toBe(409);
    expect(((await unlisted.json()) as { reason?: string }).reason).toBe(BUNDLE_NOT_ADMITTED_REASON);
    expect(await listedNow(slug)).toBe(false);
  });
});
