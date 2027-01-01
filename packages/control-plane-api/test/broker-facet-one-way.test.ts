import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { brokerScriptHoldKey } from '../src/broker-script-hold.js';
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
  /** The same host behind a plane whose scope-facets switch is off. */
  let appOff: ReturnType<typeof createControlPlaneApi>;
  const uploads: string[] = [];
  const deletes: string[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();
  /** What the next upload meets, once. */
  let onUpload: (() => Promise<void>) | undefined;
  const take = (ref: string, holder: string) => host.admin.holdStoreDriver(staff, { driver: brokerScriptHoldKey(ref), holder, mode: 'exclusive', ttlMs: 60_000 });
  const hold = async (ref: string) => {
    const holder = ulid();
    expect(await take(ref, holder)).toBe(true);
    return { release: () => host.admin.releaseStoreDriverHold(staff, { driver: brokerScriptHoldKey(ref), holder }) };
  };
  const deployment = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: null }),
    databaseSize: async () => 1024,
    ...NO_SERVICE_ACCOUNTS,
    restoreScope: async () => ({ tables: 0 }),
    snapshotScope: async () => ({ tables: 0 }),
    seatEnvironment: async () => undefined,
    configureInstance: async () => undefined,
    listScopeTables: async () => [],
    loadMarker: async () => 'unfenced',
    wipeCarriedCopy: async () => 'unfenced',
    keptCopy: async () => null,
    deleteScope: async () => undefined,
  } as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-facet-one-way-'));
    host = new SqliteScopeHost({ dir });
    const shared = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async (ref: string, bundle: VerticalBundle) => {
        const asked = onUpload;
        onUpload = undefined;
        await asked?.();
        uploads.push(ref);
        sent.set(ref, bundle.modules);
      },
      fetchVerticalModules: async (ref: string) => sent.get(ref) ?? [],
      deleteVerticalScript: async (ref: string) => {
        deletes.push(ref);
        return { deleted: true };
      },
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
      platformBaseDomains: ['global.substrat.run'],
    };
    app = createControlPlaneApi({ ...shared, scopeFacets: true });
    appOff = createControlPlaneApi(shared);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const blob = (text: string, type: string) => new Blob([text], { type });
  const push = async (
    tenant: string,
    broker: boolean | 'plain',
    version = `0.1.${ulid().toLowerCase()}`,
    on = app,
    status = 201,
  ): Promise<string> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', tenant);
    const text = broker === 'plain' ? 'export default { fetch() { return new Response("ok") } }' : broker ? SUPERVISED_BROKER : SCOPES_ONLY;
    fd.set('worker.js', blob(text, 'application/javascript+module'), 'worker.js');
    if (broker !== 'plain') fd.set(PLATFORM_SCOPE_FACET_MODULE, blob('export class ScopeFacet {}', 'text/plain'), PLATFORM_SCOPE_FACET_MODULE);
    if (broker === true) fd.set(PLATFORM_BROKER_FACET_MODULE, blob('export class BrokerFacet {}', 'text/plain'), PLATFORM_BROKER_FACET_MODULE);
    const res = await on.request('/verticals/desk/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(status);
    return status === 201 ? ((await res.json()) as { id: string }).id : '';
  };
  const recorded = async (slug: string, versionId: string) =>
    storedDeployManifest.parse(JSON.parse((await host.admin.versionManifest(staff, slug, versionId))!)).platformBrokerFacet;
  /** As a version pushed before the record, or through an older control plane: its stored manifest holds none. */
  const forgetRecord = (versionId: string) => {
    const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
    const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(versionId) as { manifest_json: string };
    const { platformBrokerFacet: _, ...rest } = JSON.parse(manifest_json) as Record<string, unknown>;
    db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify(rest), versionId);
  };
  const promote = (slug: string, versionId: string, on = app) =>
    on.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId }) });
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

  it('judges a backout to a version whose push recorded nothing from its bundle, before the channel moves', async () => {
    const { tenant, slug } = await tenantFor('one-way-old');
    const scopesOnly = await push(tenant, false);
    const broker = await push(tenant, true);
    const brokerOld = await push(tenant, true);
    expect((await promote(slug, scopesOnly)).status).toBe(200);
    expect((await promote(slug, broker)).status).toBe(200);
    forgetRecord(scopesOnly);
    forgetRecord(brokerOld);

    const before = uploads.length;
    const back = await promote(slug, scopesOnly);
    expect(back.status, await back.clone().text()).toBe(422);
    expect(((await back.json()) as { error: string }).error).toContain(`cannot upload version ${scopesOnly} to '${stableDeploymentRefFor(slug)}': version ${broker}, which it runs now`);
    expect(uploads.length).toBe(before);
    expect((await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId).toBe(broker);

    // One with no record whose bundle keeps the broker behind the supervisor is served as any other.
    expect((await promote(slug, brokerOld)).status).toBe(200);
    expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(brokerOld);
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

  it('with the scope-facets switch off, no new version reaches a script whose brokers are supervised', async () => {
    const { tenant, slug } = await tenantFor('one-way-off');
    const broker = await push(tenant, true);
    const brokerAgain = await push(tenant, true);
    expect((await promote(slug, broker)).status).toBe(200);
    // Off: a version that keeps the broker facet is refused at push, and one without it at the serve.
    await push(tenant, true, undefined, appOff, 422);
    const plain = await push(tenant, 'plain', undefined, appOff);
    const before = uploads.length;
    const back = await promote(slug, plain, appOff);
    expect(back.status, await back.clone().text()).toBe(422);
    expect(((await back.json()) as { error: string }).error).toContain(`version ${broker}, which it runs now`);
    expect(uploads.length).toBe(before);
    // A version accepted while it was on is still served.
    expect((await promote(slug, brokerAgain, appOff)).status).toBe(200);
  });

  /** #3466: a script whose broker is being moved, or is shut, as another request holds it. */
  describe('while its broker is being moved or is shut', () => {
    it('a promote is refused before the channel moves, and one that runs keeps a move out until it ends', async () => {
      const { tenant, slug } = await tenantFor('held');
      const [scopesOnly, broker, next] = [await push(tenant, false), await push(tenant, true), await push(tenant, true)];
      const ref = stableDeploymentRefFor(slug);
      const channel = async () => (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;
      // Held or not, a script that never ran the facet takes a version without it: its broker cannot move.
      const early = await hold(ref);
      expect((await promote(slug, scopesOnly)).status).toBe(200);
      await early.release();
      expect((await promote(slug, broker)).status).toBe(200);

      const move = await hold(ref);
      for (const versionId of [next, broker]) {
        const before = uploads.length;
        const back = await promote(slug, versionId);
        expect([back.status, ((await back.json()) as { detail: string }).detail]).toEqual([409, expect.stringMatching(/^the promote of .* is being moved, or is shut until the platform's staff open it/)]);
        expect([uploads.length, await channel()]).toEqual([before, broker]);
      }
      await move.release();

      // Asked for from inside the upload: the promote and the upload each hold the script.
      let during: boolean | undefined;
      onUpload = async () => void (during = await take(ref, ulid()));
      expect((await promote(slug, next)).status).toBe(200);
      expect(during).toBe(false);
      await (await hold(ref)).release();
    });

    it('an upload nobody heard the end of keeps its hold, and no other upload is kept out by it', async () => {
      const { tenant, slug } = await tenantFor('unheard');
      const [broker, next] = [await push(tenant, true), await push(tenant, true)];
      expect((await promote(slug, broker)).status).toBe(200);
      onUpload = async () => Promise.reject(new Error('the connection was lost'));
      expect((await promote(slug, next)).status).toBe(502);
      expect(await take(stableDeploymentRefFor(slug), ulid())).toBe(false);
      expect((await promote(slug, broker)).status).toBe(200);
    });

    it('its app and its environment are refused their deletion whole', async () => {
      const { tenant, id: t, slug } = await tenantFor('held-gone');
      const broker = await push(tenant, true);
      expect((await promote(slug, broker)).status).toBe(200);
      const base = `/verticals/${encodeURIComponent(slug)}`;
      const stage = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
      await host.admin.activateScope(staff, t, stage);
      await host.admin.bindScopeVersion(staff, t, stage, broker);
      await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) });
      const serve = await app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: broker }) });
      expect(serve.status, await serve.clone().text()).toBe(200);
      // Held until the serve is recorded, not only while it uploads.
      const record = host.admin.setEnvironmentServing.bind(host.admin);
      let during: boolean | undefined;
      const recording = vi.spyOn(host.admin, 'setEnvironmentServing').mockImplementation(async (...asked) => {
        during = await take(asked[2].ref, ulid());
        return record(...asked);
      });
      expect((await app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: broker }) })).status).toBe(200);
      recording.mockRestore();
      expect(during).toBe(false);
      const environments = async () => (await (await app.request(`${base}/environments`, { headers: auth })).json()) as AppEnvironmentView[];
      const ref = (await environments()).find((e) => e.name === 'staging')!.serving!.ref;
      const drop = (path: string) => app.request(path, { method: 'DELETE', headers: auth });

      const env = await hold(ref);
      expect((await drop(`${base}/environments/staging?deleteData=true`)).status).toBe(409);
      expect((await host.admin.getScopeRecord(staff, t, stage))?.status).toBe('active');
      await env.release();
      const gone = await drop(`${base}/environments/staging?deleteData=true`);
      expect([gone.status, deletes.includes(ref)], await gone.clone().text()).toEqual([200, true]);
      // Its own hold ended with it.
      await (await hold(ref)).release();

      const held = await hold(stableDeploymentRefFor(slug));
      expect((await drop(base)).status).toBe(409);
      expect(await host.admin.listVersions(staff, slug)).toHaveLength(1);
      await held.release();
      expect((await drop(base)).status).toBe(200);
    });
  });

  // Last: it lists the app, so a later push of the same name elsewhere would be a fork.
  it('refuses an environment serve before it deletes the script of a major the environment left', async () => {
    const { tenant, id: t, slug } = await tenantFor('env-left');
    const v5 = await push(tenant, false, '5.0.0');
    await host.admin.setVerticalListed(staff, slug, true);
    const v6 = await push(tenant, true, '6.0.0');
    const v61 = await push(tenant, false, '6.1.0');
    const v62 = await push(tenant, true, '6.2.0');
    forgetRecord(v61);
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const stage = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, v5);
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const serve = (versionId: string) => app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId }) });
    const named = async () => ((await (await app.request(`${base}/environments`, { headers: auth })).json()) as AppEnvironmentView[]).find((e) => e.name === 'staging')!;
    expect((await serve(v5)).status).toBe(200);
    const ref5 = (await named()).serving!.ref;
    const moved = await serve(v6);
    expect(moved.status, await moved.clone().text()).toBe(200);
    // The major left behind is due for deletion: its rollback point and the move's copy are gone.
    const snapshot = (await host.admin.listScopes(staff, { tenantId: t, vertical: slug })).find((x) => x.forkedFrom === stage);
    if (snapshot) expect((await app.request(`/tenants/${t}/scopes/${snapshot.id}`, { method: 'DELETE', headers: auth })).status).toBe(200);
    for (const copy of await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: stage })) {
      if (copy.scriptRef === ref5 && copy.state !== 'done') await host.admin.settleScopeScriptCopy(staff, t, stage, ref5, copy.moveId, 'done');
    }
    // Nor does the ledger name it for a living scope, which would keep it too.
    const directory = (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory;
    directory.prepare('DELETE FROM scope_script_copies WHERE scope_id = ? AND script_ref = ?').run(stage, ref5);

    const back = await serve(v61);
    expect(back.status, await back.clone().text()).toBe(422);
    expect(deletes).not.toContain(ref5);
    expect((await named()).earlierMajors).toEqual([expect.objectContaining({ ref: ref5 })]);
    // Nor does one refused because the broker on the script it would upload to is being moved.
    const held = await hold((await named()).serving!.ref);
    const before = uploads.length;
    expect((await serve(v62)).status).toBe(409);
    expect([deletes.includes(ref5), uploads.length]).toEqual([false, before]);
    await held.release();
    // The next serve that is not refused deletes it.
    expect((await serve(v62)).status).toBe(200);
    expect(deletes).toContain(ref5);
  });

});
