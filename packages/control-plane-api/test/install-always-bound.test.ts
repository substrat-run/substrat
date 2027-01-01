import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type PlatformRequest } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { provisionOnPlane } from '../src/app-install.js';
import { bindServedVersion } from '../src/bind-served-version.js';
import { createControlPlaneApi, DEV_ACTOR_HEADER, provisionSiblingHandler, provisionTenantHandler, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { deploymentRefFor } from '../src/deploy.js';
import { TenantPlane } from '../src/tenant-plane.js';

/** A new install has a version on record before it is active, whichever path made it. */
describe('a new install is bound to the version its script serves', () => {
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
  /** An app of its own per case, with two admitted versions, serving the first in place unless told otherwise. */
  const app = async (served = true) => {
    const slug = `app-${ulid().toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug, name: 'App', source: 'cli' });
    const version = async (label: string) => {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: label, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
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
    const tenantInstall = (slug: string) => {
      const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
      const req = request('provision-tenant', {
        tenant: { id: at.t, slug: `t-${at.t.toLowerCase()}`, name: 'Customer' },
        instance: { vertical: slug, scopeId: at.s, owner, slug: 'main', name: 'Main' },
        entitlements: [],
      });
      const { client, seated } = deployment();
      const pass = () => provisionTenantHandler({ host, actor: staff, resolveVerticalForScope: async () => client } as never)(
        { tenantId: T, scopeId: scopeId.parse(ulid()), vertical: 'manager' } as never, req);
      return { ...at, seated, pass };
    };

    it('binds an install that inherited its script when it was recorded', async () => {
      const { slug, v1, ref } = await app();
      const i = tenantInstall(slug);
      expect(await i.pass()).toMatchObject({ status: 'done' });
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'active', servingRef: ref, verticalVersionId: v1 });
    });

    it('leaves it provisioning while the bind fails, and the next pass binds it', async () => {
      const { slug, v1 } = await app();
      const i = tenantInstall(slug);
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory is unavailable'));
      try {
        expect(await i.pass()).toMatchObject({ status: 'pending' });
      } finally {
        bind.mockRestore();
      }
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'provisioning', verticalVersionId: null });
      expect(await i.pass()).toMatchObject({ status: 'done' });
      expect(await rowOf(i.s, i.t)).toMatchObject({ status: 'active', verticalVersionId: v1 });
    });

    it('leaves a scope that was moved onto another app while it was being bound', async () => {
      const [{ slug }, other] = [await app(), await app()];
      const i = tenantInstall(slug);
      const real = host.admin.bindScopeVersion.bind(host.admin);
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
        await real(staff, i.t, i.s, other.v1, { servingRef: other.ref });
        return real(...args);
      });
      try {
        await i.pass();
      } finally {
        bind.mockRestore();
      }
      expect(await rowOf(i.s, i.t)).toMatchObject({ vertical: other.slug, servingRef: other.ref, verticalVersionId: other.v1 });
    });

    it.each(['while it is seated', 'between a failed pass and the next', 'as it is activated', 'as it is activated, and the first look for it fails'])(
      'records the version of a release that lands %s', async (when) => {
        const { slug, v2 } = await app();
        const parent = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: T, scopeId: parent, vertical: slug });
        await host.admin.activateScope(staff, T, parent);
        const { client } = deployment();
        const seat = client.provisionInstance;
        let down = when === 'between a failed pass and the next';
        client.provisionInstance = async (...args) => {
          if (down) throw new ControlPlaneError(503, 'not now');
          if (when === 'while it is seated') await serve(slug, v2);
          return seat(...args);
        };
        const req = request('provision-sibling', { slug: `s-${ulid().toLowerCase()}`, name: 'Second', owner });
        const pass = async () => {
          const outcome = await provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => client })({ tenantId: T, scopeId: parent, vertical: slug } as never, req);
          req.result = outcome.result ?? null;
          return outcome;
        };
        const second = async () => rowOf(scopeId.parse((req.result as { scopeId: string }).scopeId));
        if (down) {
          expect(await pass()).toMatchObject({ status: 'pending' });
          // Nothing ran in it, so nothing says it did.
          expect(await second()).toMatchObject({ status: 'provisioning', verticalVersionId: null });
          down = false;
          await serve(slug, v2);
        }
        const activate = host.admin.activateScope.bind(host.admin);
        const spies = [];
        if (when.startsWith('as it is activated')) {
          spies.push(vi.spyOn(host.admin, 'activateScope').mockImplementationOnce(async (...args) => {
            await serve(slug, v2);
            await activate(...args);
            if (when.endsWith('fails')) spies.push(vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory is unavailable')));
          }));
        }
        try {
          if (when.endsWith('fails')) expect(await pass()).toMatchObject({ status: 'pending' });
          expect(await pass()).toMatchObject({ status: 'done' });
        } finally {
          spies.forEach((spy) => spy.mockRestore());
        }
        expect(await second()).toMatchObject({ status: 'active', verticalVersionId: v2 });
      });

    it('binds a sibling, and leaves the unbound install beside it as it was', async () => {
      const { slug, v1 } = await app();
      const parent = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: T, scopeId: parent, vertical: slug });
      await host.admin.activateScope(staff, T, parent);
      const { client } = deployment();
      const outcome = await provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => client })(
        { tenantId: T, scopeId: parent, vertical: slug } as never, request('provision-sibling', { slug: `s-${ulid().toLowerCase()}`, name: 'Second', owner }));
      expect(outcome).toMatchObject({ status: 'done' });
      expect(await rowOf(scopeId.parse((outcome.result as { scopeId: string }).scopeId))).toMatchObject({ status: 'active', verticalVersionId: v1 });
      expect((await rowOf(parent))?.verticalVersionId).toBeNull();
    });
  });

  it('binds the version a release put there while it was being bound', async () => {
    const { slug, v2 } = await app();
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: slug });
    const real = host.admin.bindScopeVersion.bind(host.admin);
    const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
      await serve(slug, v2);
      return real(...args);
    });
    try {
      expect(await bindServedVersion(host.admin, staff, (await rowOf(s))!)).toMatchObject({ verticalVersionId: v2 });
    } finally {
      bind.mockRestore();
    }
    expect(await rowOf(s)).toMatchObject({ status: 'provisioning', verticalVersionId: v2 });
  });

  it('binds a scope on an earlier major to what that major runs', async () => {
    const { slug, v1, v2 } = await app(false);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: slug });
    await host.admin.setScopeServingRef(staff, T, s, `${slug}-major-1`);
    const admin = {
      verticalServing: async () => ({ ref: `${slug}-serving`, versionId: v2, doClasses: [], migrationTag: 'v1', earlier: [{ ref: `${slug}-major-1`, versionId: v1 }] }),
      bindScopeVersion: host.admin.bindScopeVersion.bind(host.admin),
      getScopeRecord: host.admin.getScopeRecord.bind(host.admin),
    };
    await bindServedVersion(admin, staff, (await rowOf(s))!);
    expect(await rowOf(s)).toMatchObject({ servingRef: `${slug}-major-1`, verticalVersionId: v1 });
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

    it('binds once the app is seated, and names the version in its answer', async () => {
      const { slug, v1, v2, ref } = await app();
      const { client, seated } = deployment(ref);
      const s = await recorded(slug);
      const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory is unavailable'));
      try {
        expect((await instance(plane(client), slug, s)).status).toBe(503);
      } finally {
        bind.mockRestore();
      }
      const res = await instance(plane(client), slug, s);
      expect(res.status).toBe(201);
      const answer = await res.json();
      expect(answer).toMatchObject({ scopeId: s, boundVersionId: v1 });
      expect(answer).not.toHaveProperty('notBound');
      expect(seated).toEqual([s, s]);
      expect(await rowOf(s)).toMatchObject({ status: 'provisioning', verticalVersionId: v1 });
      // Asked again after a release, it follows it.
      await serve(slug, v2);
      expect(await (await instance(plane(client), slug, s)).json()).toMatchObject({ boundVersionId: v2 });
    });

    it('leaves no version on an install whose app was never seated, so a delete takes it for empty', async () => {
      const { slug, ref } = await app();
      const s = await recorded(slug);
      const { client } = deployment(ref);
      client.provisionInstance = async () => { throw new ControlPlaneError(501, 'not now'); };
      expect((await instance(plane(client), slug, s)).status).toBe(501);
      expect(await rowOf(s)).toMatchObject({ status: 'provisioning', verticalVersionId: null });
    });

    it('the activation follows a release it crossed, and moves no install that was active already', async () => {
      const { slug, v1, v2, ref } = await app();
      const api = plane(deployment(ref).client);
      const s = await recorded(slug);
      await instance(api, slug, s);
      const activate = host.admin.activateScope.bind(host.admin);
      const spy = vi.spyOn(host.admin, 'activateScope').mockImplementationOnce(async (...args) => {
        await serve(slug, v2);
        return activate(...args);
      });
      const path = `/tenants/${T}/scopes/${s}/activate`;
      expect((await send(api, path).finally(() => spy.mockRestore())).status).toBe(200);
      expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v2 });
      await serve(slug, v1);
      expect((await send(api, path)).status).toBe(200);
      expect((await rowOf(s))?.verticalVersionId).toBe(v2);
    });

    it('records script and version of an install its app began to serve after it was recorded, only where it runs there', async () => {
      const { slug, v1, ref } = await app(false);
      const [there, elsewhere] = [await recorded(slug), await recorded(slug)];
      await serve(slug, v1);
      expect(await (await instance(plane(deployment(ref).client), slug, there)).json()).toMatchObject({ boundVersionId: v1 });
      expect(await rowOf(there)).toMatchObject({ servingRef: ref, verticalVersionId: v1 });
      expect(await (await instance(plane(deployment('another-script').client), slug, elsewhere)).json()).toMatchObject({ boundVersionId: null });
      expect((await rowOf(elsewhere))?.servingRef ?? null).toBeNull();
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

    /** The app install, over the real routes, with the version's bind failing as often as told. */
    const install = (slug: string, client: VerticalClient, s: ScopeId, failing: { binds: number }) => {
      const api = plane(client);
      const cp = new TenantPlane({
        baseUrl: 'http://plane',
        credential: 'unused',
        tenantId: T,
        fetch: async (url, init) => {
          const path = new URL(String(url)).pathname;
          if (path.endsWith('/version') && failing.binds-- > 0) return new Response('{}', { status: 503 });
          return api.request(String(url).slice('http://plane'.length), { ...init, headers });
        },
      });
      return provisionOnPlane(cp, { appScopeId: s, verticalSlug: slug, name: `I ${s.slice(-8)}`, owner });
    };

    it.each(['in place', 'per version'] as const)('an app install served %s is not active until it is bound, and another attempt finishes it', async (served) => {
      const { slug, v1, ref } = await app(served === 'in place');
      await host.admin.promoteVersion(staff, slug, 'prod', v1);
      const s = scopeId.parse(ulid());
      const { client } = deployment(served === 'in place' ? ref : deploymentRefFor(slug, v1));
      await expect(install(slug, client, s, { binds: 1 })).rejects.toThrow();
      expect((await rowOf(s))?.status).toBe('provisioning');
      await install(slug, client, s, { binds: 0 });
      expect(await rowOf(s)).toMatchObject({ status: 'active', verticalVersionId: v1 });
    });
  });
});
