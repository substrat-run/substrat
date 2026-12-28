import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SCOPE_FACET_MODULE,
  platformActorId,
  scopeId,
  storedDeployManifest,
  tenantId,
  type AppEnvironmentView,
} from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, stableDeploymentRefFor, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * scope-facets.md §8: pushing a version that serves its broker through the supervisor is a one-way step for
 * the app. The push records it (`platformBrokerFacet`), and an upload that would put a version without the
 * broker facet on a script whose current version has it is refused, naming both versions: the broker class
 * as an object refuses every broker a supervisor served. Through the real push, promote and environment
 * serve routes over the pure host; the uploader keeps what each script was sent, which a serve reads back.
 */
const SCOPES_ONLY = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default { fetch() { return new Response("ok") } }`;
const SUPERVISED_BROKER =
  `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")]; globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; ` +
  `globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; export default { fetch() { return new Response("ok") } }`;

describe('a supervised broker is a one-way step for the script that runs it (scope-facets.md §8)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const uploads: string[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();
  const deployment = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: null }),
    databaseSize: async () => 1024,
    ...NO_SERVICE_ACCOUNTS,
    restoreScope: async () => ({ tables: 0 }),
    configureInstance: async () => undefined,
    loadMarker: async () => 'unfenced',
    wipeCarriedCopy: async () => 'unfenced',
    keptCopy: async () => null,
    deleteScope: async () => undefined,
  } as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-facet-one-way-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      scopeFacets: true,
      deployVertical: async (ref: string, bundle: VerticalBundle) => {
        uploads.push(ref);
        sent.set(ref, bundle.modules);
      },
      fetchVerticalModules: async (ref: string) => sent.get(ref) ?? [],
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
      platformBaseDomains: ['global.substrat.run'],
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const blob = (text: string, type: string) => new Blob([text], { type });
  const push = async (tenant: string, broker: boolean): Promise<string> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version: `0.1.${ulid().toLowerCase()}`,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', tenant);
    fd.set('worker.js', blob(broker ? SUPERVISED_BROKER : SCOPES_ONLY, 'application/javascript+module'), 'worker.js');
    fd.set(PLATFORM_SCOPE_FACET_MODULE, blob('export class ScopeFacet {}', 'text/plain'), PLATFORM_SCOPE_FACET_MODULE);
    if (broker) fd.set(PLATFORM_BROKER_FACET_MODULE, blob('export class BrokerFacet {}', 'text/plain'), PLATFORM_BROKER_FACET_MODULE);
    const res = await app.request('/verticals/desk/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const recorded = async (slug: string, versionId: string) =>
    storedDeployManifest.parse(JSON.parse((await host.admin.versionManifest(staff, slug, versionId))!)).platformBrokerFacet;
  const promote = (slug: string, versionId: string) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId }) });
  const tenantFor = async (name: string) => {
    const tenant = `${name}-${ulid().toLowerCase().slice(-6)}`;
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug: tenant, name: tenant });
    return { tenant, id, slug: `${tenant}/desk` };
  };

  it('records it at push, and refuses a promote of a version without it onto the script, naming both versions', async () => {
    const { tenant, slug } = await tenantFor('one-way');
    const scopesOnly = await push(tenant, false);
    const broker = await push(tenant, true);
    const brokerAgain = await push(tenant, true);
    expect(await recorded(slug, scopesOnly)).toBe(false);
    expect(await recorded(slug, broker)).toBe(true);

    // Before the broker runs there, the script takes either.
    expect((await promote(slug, scopesOnly)).status).toBe(200);
    expect((await promote(slug, broker)).status).toBe(200);
    const serving = stableDeploymentRefFor(slug);

    const before = uploads.length;
    const back = await promote(slug, scopesOnly);
    expect(back.status, await back.clone().text()).toBe(422);
    const error = ((await back.json()) as { error: string }).error;
    expect(error).toContain(`cannot upload version ${scopesOnly} to '${serving}': version ${broker}, which it runs now`);
    expect(error).toContain('a one-way step for the app');
    expect(uploads.length).toBe(before);
    expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(broker);
    // Refused before anything moved: the channel still names what the script runs.
    expect((await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId).toBe(broker);

    // Another version that keeps the broker behind the supervisor is served as any other.
    expect((await promote(slug, brokerAgain)).status).toBe(200);
    expect(uploads.at(-1)).toBe(serving);
  });

  it('refuses the same at an environment serve, where the script the environment runs has it', async () => {
    const { tenant, id: t, slug } = await tenantFor('env-one-way');
    const scopesOnly = await push(tenant, false);
    const broker = await push(tenant, true);
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const stage = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, broker);
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const serve = (versionId: string) => app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId }) });

    const first = await serve(broker);
    expect(first.status, await first.clone().text()).toBe(200);
    const environment = ((await (await app.request(`${base}/environments`, { headers: auth })).json()) as AppEnvironmentView[]).find((e) => e.name === 'staging')!;
    const ref = environment.serving!.ref;

    const before = uploads.length;
    const back = await serve(scopesOnly);
    expect(back.status).toBe(422);
    expect(((await back.json()) as { error: string }).error).toContain(`cannot upload version ${scopesOnly} to '${ref}': version ${broker}, which it runs now`);
    expect(uploads.length).toBe(before);
  });
});
