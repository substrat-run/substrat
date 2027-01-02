import { createControlPlaneApi } from './setup/build-fixtures.js';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SCOPE_FACET_MODULE,
  platformActorId,
  scopeId,
  tenantId,
  type DeploymentWireAuthInput,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, stableDeploymentRefFor, UNSAFE_devPlatformActorAuth, type VerticalBundle } from '../src/index.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-64 (#4187): a deployment's capability record never names a platform host the script does not run.
 * The router believes a store proof's confirmation, for an app `STORE_PROOF_ATTESTED` names, only while
 * the record names a trusted host build, and the per-app serving script is re-uploaded in place by every
 * promote and backout. So an upload that drops (or changes) the host the record names writes the record
 * without it BEFORE it sends anything, and refuses when that write fails; a new host is named only after
 * the upload. Through the real push and promote routes over the pure host's directory; the uploader is a
 * spy that keeps what each script was sent, which the serving upload reads back.
 */
const HOST_TEXT = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; globalThis[Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")]; export default {}`;
const DIGEST = createHash('sha256').update(HOST_TEXT).digest('hex');

describe('the platform host a capability record names follows the code a serving script runs (K-64, #4187)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  /** Every upload and every record write, in the order they happened. */
  const log: string[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-platform-host-record-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      scopeFacetApps: 'all', brokerFacetApps: 'all',
      routesFacets: true,
      platformHost: true,
      deployVertical: async (ref: string, bundle: VerticalBundle) => {
        log.push(`upload ${ref}`);
        sent.set(ref, bundle.modules);
      },
      fetchVerticalModules: async (ref: string) => sent.get(ref) ?? [],
    });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const watchWrites = (fail?: (input: DeploymentWireAuthInput) => boolean) => {
    const write = host.admin.recordWireAuth!.bind(host.admin);
    vi.spyOn(host.admin, 'recordWireAuth').mockImplementation(async (actor, input) => {
      log.push(`record ${input.deploymentRef} ${input.record.platformHost ? 'host' : 'none'}`);
      if (fail?.(input)) throw new Error('directory unavailable');
      return write(actor, input);
    });
  };
  const blob = (text: string, type: string) => new Blob([text], { type });
  const push = async (tenant: string, onHost: boolean): Promise<string> => {
    const fd = new FormData();
    const manifest = await heldManifest({
      version: `0.1.${ulid().toLowerCase()}`,
      entry: onHost ? PLATFORM_HOST_MODULE : 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    });
    fd.set('manifest', JSON.stringify(manifest));
    fd.set('tenant', tenant);
    if (onHost) {
      fd.set(PLATFORM_HOST_MODULE, blob(HOST_TEXT, 'application/javascript+module'), PLATFORM_HOST_MODULE);
      fd.set(PLATFORM_HOST_DATA_MODULE, blob(JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION }), 'text/plain'), PLATFORM_HOST_DATA_MODULE);
      fd.set(PLATFORM_SCOPE_FACET_MODULE, blob('export class ScopeFacet {}', 'text/plain'), PLATFORM_SCOPE_FACET_MODULE);
      fd.set(PLATFORM_ROUTES_FACET_MODULE, blob('export default {}', 'text/plain'), PLATFORM_ROUTES_FACET_MODULE);
    } else {
      fd.set('worker.js', blob('export default { fetch() { return new Response("ok") } }', 'application/javascript+module'), 'worker.js');
    }
    const res = await app.request('/verticals/crm/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const promote = (slug: string, versionId: string) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
  const promoted = async (slug: string, versionId: string) => {
    const res = await promote(slug, versionId);
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const recordOf = async (slug: string, ref: string) =>
    (await host.admin.listWireAuth!(staff, { reach: { fleet: true }, verticalSlug: slug, deploymentRef: ref, limit: 1 }))[0]?.record;
  /** An app whose serving script runs v1 on the platform host, and an own-entry v2 pushed beside it. */
  const world = async (name: string) => {
    const tenant = `${name}-${ulid().toLowerCase().slice(-6)}`;
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: tenant, name: tenant });
    const slug = `${tenant}/crm`;
    const serving = stableDeploymentRefFor(slug);
    const onHost = await push(tenant, true);
    await promoted(slug, onHost);
    const own = await push(tenant, false);
    return { tenant, slug, serving, onHost, own };
  };
  const since = (mark: number, ref: string) => log.slice(mark).filter((line) => line.endsWith(ref) || line.includes(` ${ref} `));

  it('a promote onto the app\'s own entry withdraws the host before the upload, and a backout names it again only after', async () => {
    const { slug, serving, onHost, own } = await world('ph-order');
    expect((await recordOf(slug, serving))?.platformHost).toEqual({ digest: DIGEST });

    watchWrites();
    let mark = log.length;
    await promoted(slug, own);
    expect(since(mark, serving)).toEqual([`record ${serving} none`, `upload ${serving}`, `record ${serving} none`]);
    expect((await recordOf(slug, serving))?.platformHost).toBeUndefined();

    // The backout serves v1 again in place: nothing to withdraw, and the host is named after the upload.
    mark = log.length;
    await promoted(slug, onHost);
    expect(since(mark, serving)).toEqual([`upload ${serving}`, `record ${serving} host`]);
    expect((await recordOf(slug, serving))?.platformHost).toEqual({ digest: DIGEST });
  });

  it('refuses the promote with nothing sent when the record cannot be written without the host', async () => {
    const { slug, serving, onHost, own } = await world('ph-fail');
    watchWrites((input) => input.deploymentRef === serving && input.record.platformHost === undefined);
    const mark = log.length;
    const res = await promote(slug, own);
    // The promote answers a serving upload that did not happen as it answers every failed upload.
    expect(res.status).toBe(502);
    expect(await res.text()).toMatch(/could not be written without the platform host it names/);
    expect(since(mark, serving)).toEqual([`record ${serving} none`]);
    expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(onHost);
    // Nothing was sent, so the script still runs the host its record names.
    expect((await recordOf(slug, serving))?.platformHost).toEqual({ digest: DIGEST });
  });

  it('refuses the promote with nothing sent when the record cannot be read', async () => {
    const { slug, serving, onHost, own } = await world('ph-unread');
    const list = host.admin.listWireAuth!.bind(host.admin);
    vi.spyOn(host.admin, 'listWireAuth').mockImplementation(async (actor, filter) => {
      if (filter.deploymentRef === serving) throw new Error('directory unavailable');
      return list(actor, filter);
    });
    const mark = log.length;
    const res = await promote(slug, own);
    // The promote answers a serving upload that did not happen as it answers every failed upload.
    expect(res.status).toBe(502);
    expect(await res.text()).toMatch(/could not be read/);
    expect(since(mark, serving)).toEqual([]);
    expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(onHost);
  });

  it('a refusal at the last check before the upload leaves the host on record: the script still runs it', async () => {
    const { tenant, slug, serving, own } = await world('ph-refused');
    const t = (await host.admin.listTenants(staff)).find((x) => x.slug === tenant)!.id;
    const real = host.admin.promoteVersion.bind(host.admin);
    vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...args) => {
      const moved = await real(...args);
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t, s);
      await host.admin.setScopeServingRef(staff, t, s, serving);
      return moved;
    });
    watchWrites();
    const mark = log.length;
    const res = await promote(slug, own);
    expect(res.status, await res.clone().text()).toBe(409);
    expect(since(mark, serving)).toEqual([]);
    expect((await recordOf(slug, serving))?.platformHost).toEqual({ digest: DIGEST });
  });

  it('a lost write after an upload onto the host leaves the record naming no host', async () => {
    const { slug, serving, onHost, own } = await world('ph-lost');
    await promoted(slug, own);
    watchWrites((input) => input.deploymentRef === serving && input.record.platformHost !== undefined);
    await promoted(slug, onHost);
    // The upload is done and its record write was swallowed, as every upload's is: the record claims less.
    expect((await recordOf(slug, serving))?.platformHost).toBeUndefined();
  });
});
