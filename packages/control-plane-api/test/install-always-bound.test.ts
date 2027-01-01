import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type PlatformRequest } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { provisionOnPlane } from '../src/app-install.js';
import { activateInstall, activationOf } from '../src/activate-install.js';
import { createControlPlaneApi, DEV_ACTOR_HEADER, provisionSiblingHandler, provisionTenantHandler, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { deploymentRefFor } from '../src/deploy.js';
import { TenantPlane } from '../src/tenant-plane.js';
import { heldVersion } from './held-manifest.js';

/** No app in this file publishes an earlier major, so there is no script to ask. `move-source-changed.test.ts` holds the question. */
const askEarlierMajors = null;

/** A new install gets its version with its activation, whichever path made it: no version while it never started, none active without. */
describe('a new install is activated on the version its script serves', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const T = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-bound-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: T, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'manager', name: 'Manager', source: 'builtin', entitlements: [] });
    await host.admin.setVerticalTenantProvisioner(staff, 'manager', true);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const serve = (slug: string, versionId: string, extra: object = {}) =>
    host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses: [], migrationTag: 'v1', ...extra });
  /** An app of its own per case, with two admitted versions, serving the first in place unless told otherwise. `held`: with the manifest a promote from one to the other reads. */
  const app = async (served = true, held = false) => {
    const slug = `app-${ulid().toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug, name: 'App', source: 'cli' });
    const version = async (label: string) => {
      const id = ulid();
      const input = { id, verticalSlug: slug, version: label, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) };
      await host.admin.publishVersion(staff, held ? await heldVersion({ ...input, manifestJson: JSON.stringify({
        version: label, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: ['ScopeDO'], migrations: [], calls: [], digests: { manifest: 'm', permission: 'p', migration: 'g' },
      }) }) : input);
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const [v1, v2] = [await version('1.0.0'), await version('1.1.0')];
    if (served) await serve(slug, v1);
    return { slug, v1, v2, ref: `${slug}-serving` };
  };
  const rowOf = (s: ScopeId, t = T) => host.admin.getScopeRecord(staff, t, s);

  /** A deployment that seats whatever it is asked to, and says what it was asked. */
  const deployment = (scriptRef?: string) => {
    const seated: string[] = [];
    const client = {
      ...(scriptRef ? { scriptRef } : {}),
      ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
      provisionInstance: async (input: { scopeId: string }) => (seated.push(input.scopeId), { tenantId: T, scopeId: input.scopeId, owner }),
    } as unknown as VerticalClient;
    return { client, seated };
  };

  describe('through the drain', () => {
    const request = (kind: string, payload: unknown): PlatformRequest =>
      ({ id: ulid(), kind, payload, status: 'pending', attempts: 0, requestedAt: new Date().toISOString(), settledAt: null, lastError: null, result: null }) as unknown as PlatformRequest;
    const tenantInstall = (slug: string, during?: () => Promise<unknown>) => {
      const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
      const req = request('provision-tenant', {
        tenant: { id: at.t, slug: `t-${at.t.toLowerCase()}`, name: 'Customer' },
        instance: { vertical: slug, scopeId: at.s, owner, slug: 'main', name: 'Main' },
        entitlements: [],
      });
      const { client, seated } = deployment();
      const seat = client.provisionInstance;
      client.provisionInstance = async (...args) => (await during?.(), seat(...args));
      const pass = () => provisionTenantHandler({ askEarlierMajors, host, actor: staff, resolveVerticalForScope: async () => client } as never)(
        { tenantId: T, scopeId: scopeId.parse(ulid()), vertical: 'manager' } as never, req);
      return { ...at, seated, pass };
    };

    it('binds an install that inherited its script when it was recorded', async () => {
      const { slug, v1, ref } = await app();
      const i = tenantInstall(slug);
      expect(await i.pass()).toMatchObject({ status: 'done' });
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'active', servingRef: ref, verticalVersionId: v1 });
    });

    it('leaves it provisioning with no version while the activation fails, and the next pass finishes it', async () => {
      const { slug, v1 } = await app();
      const i = tenantInstall(slug);
      const activate = vi.spyOn(host.admin, 'activateScope').mockRejectedValueOnce(new Error('the directory is unavailable'));
      try {
        expect(await i.pass()).toMatchObject({ status: 'pending' });
      } finally {
        activate.mockRestore();
      }
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'provisioning', verticalVersionId: null });
      expect(await i.pass()).toMatchObject({ status: 'done' });
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'active', verticalVersionId: v1 });
    });

    it('leaves a scope that was moved onto another app while it was seated', async () => {
      const [{ slug }, other] = [await app(), await app()];
      const i = tenantInstall(slug, () => host.admin.bindScopeVersion(staff, i.t, i.s, other.v1, { servingRef: other.ref }));
      expect(await i.pass()).toMatchObject({ status: 'pending' });
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'provisioning', vertical: other.slug, servingRef: other.ref, verticalVersionId: other.v1 });
    });

    it.each(['while it is seated', 'between a failed pass and the next'])('seats an install again on the version of a release that lands %s', async (when) => {
      const { slug, v2 } = await app();
      const parent = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: T, scopeId: parent, vertical: slug });
      await host.admin.activateScope(staff, T, parent);
      const { client, seated } = deployment();
      const seat = client.provisionInstance;
      client.provisionInstance = async (...args) => {
        if (when.startsWith('between')) throw new ControlPlaneError(503, 'not now');
        await serve(slug, v2);
        return seat(...args);
      };
      const req = request('provision-sibling', { slug: `s-${ulid().toLowerCase()}`, name: 'Second', owner });
      const pass = async () => {
        const outcome = await provisionSiblingHandler({ askEarlierMajors, host, actor: staff, resolveVerticalForScope: async () => client })({ tenantId: T, scopeId: parent, vertical: slug } as never, req);
        req.result = outcome.result ?? null;
        return outcome;
      };
      const second = async () => rowOf(scopeId.parse((req.result as { scopeId: string }).scopeId));
      // A lost race is asked for again, in words that say so.
      const again = when.startsWith('between') ? 'not now' : 'could not be activated. Send this again';
      expect(await pass()).toMatchObject({ status: 'pending', error: expect.stringContaining(again) });
      // No version says it started, and no old one says what it runs.
      expect(await second()).toMatchObject({ status: 'provisioning', verticalVersionId: null });
      const before = seated.length;
      client.provisionInstance = seat;
      await serve(slug, v2);
      expect(await pass()).toMatchObject({ status: 'done' });
      expect(seated).toHaveLength(before + 1);
      expect(await second()).toMatchObject({ status: 'active', verticalVersionId: v2 });
    });

    it('binds a sibling, and leaves the unbound install beside it as it was', async () => {
      const { slug, v1 } = await app();
      const parent = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: T, scopeId: parent, vertical: slug });
      await host.admin.activateScope(staff, T, parent);
      const { client } = deployment();
      const outcome = await provisionSiblingHandler({ askEarlierMajors, host, actor: staff, resolveVerticalForScope: async () => client })(
        { tenantId: T, scopeId: parent, vertical: slug } as never, request('provision-sibling', { slug: `s-${ulid().toLowerCase()}`, name: 'Second', owner }));
      expect(outcome).toMatchObject({ status: 'done' });
      expect(await rowOf(scopeId.parse((outcome.result as { scopeId: string }).scopeId))).toMatchObject({ status: 'active', verticalVersionId: v1 });
      expect((await rowOf(parent))?.verticalVersionId).toBeNull();
    });
  });

  it('reads again what a release changed under an activation', async () => {
    const { slug, v2 } = await app();
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: slug });
    const real = host.admin.activateScope.bind(host.admin);
    const activate = vi.spyOn(host.admin, 'activateScope').mockImplementationOnce(async (...args) => {
      await serve(slug, v2);
      return real(...args);
    });
    try {
      await activateInstall(host.admin, staff, T, s);
      expect(activate).toHaveBeenCalledTimes(2);
    } finally {
      activate.mockRestore();
    }
    expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v2 });
  });

  it('activates a scope on an earlier major on what that major runs', async () => {
    const { slug, v1, v2 } = await app(false);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: slug });
    await host.admin.setScopeServingRef(staff, T, s, `${slug}-major-1`);
    const admin = {
      verticalServing: async () => ({ ref: `${slug}-serving`, versionId: v2, doClasses: [], migrationTag: 'v1', earlier: [{ ref: `${slug}-major-1`, versionId: v1 }] }),
      activateScope: host.admin.activateScope.bind(host.admin),
      getScopeRecord: host.admin.getScopeRecord.bind(host.admin),
    };
    expect(await activationOf(admin, staff, (await rowOf(s))!)).not.toHaveProperty('expectedServing');
    await activateInstall(admin, staff, T, s);
    expect(await rowOf(s)).toMatchObject({ status: 'active', servingRef: `${slug}-major-1`, verticalVersionId: v1 });
  });

  describe('through the instances route', () => {
    const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
    const plane = (client: VerticalClient) =>
      createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVertical: async () => client, resolveVerticalRef: async () => client });
    const send = (api: ReturnType<typeof plane>, path: string, body: object = {}) => api.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
    const recorded = async (slug: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: slug });
      return s;
    };
    const instance = (api: ReturnType<typeof plane>, slug: string, s: ScopeId) =>
      send(api, `/verticals/${slug}/instances`, { tenantId: T, scopeId: s, owner, slug: 'main', name: 'Main' });

    it('says that the version comes with the activation, which records what the script serves by then, and moves no install in use', async () => {
      const { slug, v1, v2, ref } = await app();
      const { client, seated } = deployment(ref);
      const api = plane(client);
      const s = await recorded(slug);
      const res = await instance(api, slug, s);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ scopeId: s, boundVersionId: null, notBound: expect.stringContaining('recorded when it is activated') });
      expect(seated).toEqual([s]);
      expect(await rowOf(s)).toMatchObject({ status: 'provisioning', verticalVersionId: null });
      await serve(slug, v2);
      const path = `/tenants/${T}/scopes/${s}/activate`;
      expect((await send(api, path)).status).toBe(200);
      // No receipt: the app was seated before the release, so the sweep reconciles it once.
      expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v2, provisionedVersionId: null });
      await serve(slug, v1);
      expect((await send(api, path)).status).toBe(200);
      expect((await rowOf(s))?.verticalVersionId).toBe(v2);
      expect(await (await instance(api, slug, s)).json()).not.toHaveProperty('notBound');
    });

    it('records the script of an install its app began to serve after it was recorded, only where it runs there', async () => {
      const { slug, v1, ref } = await app(false);
      const [there, elsewhere] = [await recorded(slug), await recorded(slug)];
      await serve(slug, v1);
      const api = plane(deployment(ref).client);
      await instance(api, slug, there);
      expect(await rowOf(there)).toMatchObject({ servingRef: ref, verticalVersionId: null });
      await send(api, `/tenants/${T}/scopes/${there}/activate`);
      expect(await rowOf(there)).toMatchObject({ status: 'active', servingRef: ref, verticalVersionId: v1 });
      await instance(plane(deployment('another-script').client), slug, elsewhere);
      expect((await rowOf(elsewhere))?.servingRef ?? null).toBeNull();
    });

    it('sets up no install in a script an earlier move of it took its data to', async () => {
      const { slug, v1, ref } = await app(false);
      const s = await recorded(slug);
      await serve(slug, v1);
      await host.admin.recordScopeScriptCopy(staff, T, s, ref, ulid(), { role: 'destination', loadStamp: ulid() });
      const { client, seated } = deployment(ref);
      const res = await instance(plane(client), slug, s);
      expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ detail: expect.stringContaining('is not set up there without it') })]);
      expect([seated, (await rowOf(s))?.servingRef ?? null]).toEqual([[], null]);
    });

    it('restores no install that was archived before it ever started, and one an earlier build left without a version as before', async () => {
      const { slug, ref } = await app();
      const api = plane(deployment(ref).client);
      const [never, ran] = [await recorded(slug), await recorded(slug)];
      await host.admin.activateScope(staff, T, ran);
      for (const s of [never, ran]) await host.admin.archiveScope(staff, T, s);
      const refused = await send(api, `/tenants/${T}/scopes/${never}/unarchive`);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ detail: expect.stringContaining('Install the app again') });
      expect((await rowOf(never))?.status).toBe('archived');
      expect((await send(api, `/tenants/${T}/scopes/${ran}/unarchive`)).status).toBe(200);
      expect(await rowOf(ran)).toMatchObject({ status: 'active', verticalVersionId: null });
    });

    it('says an app that serves no version has none to bind', async () => {
      const { slug } = await app(false);
      const s = await recorded(slug);
      expect(await (await instance(plane(deployment().client), slug, s)).json()).toMatchObject({
        boundVersionId: null, notBound: expect.stringContaining('no record of a version'),
      });
    });

    it('rebinds no install in use: its answer names the bind that does, and that bind works', async () => {
      const { slug, v1, ref } = await app();
      const api = plane(deployment(ref).client);
      const s = await recorded(slug);
      await host.admin.activateScope(staff, T, s);
      expect(await (await instance(api, slug, s)).json()).toMatchObject({ boundVersionId: null, notBound: expect.stringContaining(`substrat scope bind ${s}`) });
      expect((await rowOf(s))?.verticalVersionId).toBeNull();
      // Adopting the script it is on already records nothing.
      expect(await (await send(api, `/tenants/${T}/scopes/${s}/adopt-serving`)).json()).toMatchObject({ alreadyAdopted: true });
      expect((await rowOf(s))?.verticalVersionId).toBeNull();
      expect((await send(api, `/tenants/${T}/scopes/${s}/version`, { versionId: v1 })).status).toBe(200);
      expect(await rowOf(s)).toMatchObject({ servingRef: ref, verticalVersionId: v1 });
    });

    /** The app install, over the real routes, with the channel read, the version's bind or the activation failing where told. */
    const install = (slug: string, client: VerticalClient, s: ScopeId, failing?: '/channels' | '/version' | '/activate', more: object = {}) => {
      const api = plane(client);
      const cp = new TenantPlane({
        baseUrl: 'http://plane',
        credential: 'unused',
        tenantId: T,
        fetch: async (url, init) => {
          const path = new URL(String(url)).pathname;
          if (failing && path.endsWith(failing)) return new Response('{}', { status: 503 });
          return api.request(String(url).slice('http://plane'.length), { ...init, headers });
        },
      });
      return provisionOnPlane(cp, { appScopeId: s, verticalSlug: slug, name: `I ${s.slice(-8)}`, owner, ...more });
    };

    it.each([
      ['in place', '/version'], ['per version', '/version'], ['per version', '/channels'],
    ] as const)('an app install served %s is not active while %s fails, and another attempt finishes it', async (served, failing) => {
      const { slug, v1, ref } = await app(served === 'in place');
      await host.admin.promoteVersion(staff, slug, 'prod', v1);
      const s = scopeId.parse(ulid());
      const { client } = deployment(served === 'in place' ? ref : deploymentRefFor(slug, v1));
      await expect(install(slug, client, s, failing)).rejects.toThrow();
      expect((await rowOf(s))?.status).toBe('provisioning');
      await install(slug, client, s);
      expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v1 });
    });

    it('an app install bound and not activated comes up on what its script serves by the next attempt', async () => {
      const { slug, v1, v2, ref } = await app(true, true);
      await host.admin.promoteVersion(staff, slug, 'prod', v1);
      const s = scopeId.parse(ulid());
      const { client } = deployment(ref);
      await expect(install(slug, client, s, '/activate')).rejects.toThrow();
      expect(await rowOf(s)).toMatchObject({ status: 'provisioning', verticalVersionId: v1 });
      await serve(slug, v2);
      await host.admin.promoteVersion(staff, slug, 'prod', v2);
      await install(slug, client, s);
      expect(await rowOf(s)).toMatchObject({ status: 'active', servingRef: ref, verticalVersionId: v2 });
    });

    it('an install in use whose later steps are sent again keeps its version, whatever prod names by now', async () => {
      const { slug, v1, v2 } = await app(false, true);
      await host.admin.promoteVersion(staff, slug, 'prod', v1);
      const s = scopeId.parse(ulid());
      const { client, seated } = deployment(deploymentRefFor(slug, v1));
      await install(slug, client, s);
      await host.admin.promoteVersion(staff, slug, 'prod', v2);
      const binds = vi.spyOn(host.admin, 'bindScopeVersion');
      try {
        await install(slug, client, s, undefined, { alreadyProvisioned: true });
        expect(binds).not.toHaveBeenCalled();
      } finally {
        binds.mockRestore();
      }
      expect(seated).toEqual([s]);
      expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v1 });
    });
  });
});
