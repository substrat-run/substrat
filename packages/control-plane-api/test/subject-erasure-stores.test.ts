import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, UNSAFE_allowAllChecker, webCryptoSecretBox, type ScopeStoreRunner } from '@substrat-run/kernel';
import {
  dataSubjectId,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type StoreDriverRegistration,
  type SubjectShredReceipt,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { storePersonActors } from '@substrat-run/contracts';
import { fakeStoreDriver, platformOver } from './helpers/store-fakes.js';
import { expectOwed } from './helpers/owed.js';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  unreachablePlatformScopeStores,
  UNSAFE_devPlatformActorAuth,
  type PlatformScopeStores,
  type VerticalClient,
} from '../src/index.js';

/**
 * Subject erasure and scope stores, failing closed (#2242).
 *
 * The control plane destroys the subject key once the scope's stores answer. It calls them
 * itself, signed, through the store script (#2207); the vertical is never asked. An empty
 * answer is therefore a claim that nothing is held, and the control plane must not make it
 * when it cannot tell: a version it cannot name refuses (503), since it cannot say which
 * bindings to erase. Every case below reads the key back after the request: kept
 * means a retry can still converge, destroyed means the erasure is final.
 *
 * Gated on the store-driver registry: with no driver registered no deployment can hold a store,
 * and erasure proceeds as it did before stores existed. The hosted registry holds graph.
 */
describe('subject erasure reaches scope stores, failing closed (#2242)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const graph: StoreDriverRegistration = {
    driver: 'graph',
    isolationBasis: { kind: 'writtenInRepo' },
    dumpPageMaxBytes: 900_000,
  };
  const redactOnly = {
    // Keeps nobody's sign-in records.
    signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
    listScopeTables: async () => [],
    readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
    redactSubject: async () => ({
      events: 0,
      intents: 0,
      jobRuns: 0,
      idempotencyResults: 0,
      intentIds: [],
      vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] },
    }),
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-shred-stores-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'stores-co', name: 'Stores Co' });
    await host.admin.registerVertical(staff, { slug: 'docs', name: 'docs', source: 'cli' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A scope on vertical `docs` with one sealed payload, and a probe that reads whether its key survives. */
  const sealedScope = async (vertical = 'docs') => {
    const s = scopeId.parse(ulid());
    const subject = dataSubjectId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    const [sealed] = await host.admin.sealSubjectPayloads(staff, t, s, [{ subjectId: subject, plaintext: 'pii' }]);
    const keyKept = async () =>
      (await host.admin.openSubjectPayloads(staff, t, s, [{ subjectId: subject, sealed: sealed! }]))[0] === 'pii';
    return { s, subject, keyKept };
  };

  /** A scope nothing routes and no slug resolves, reached only through a retained copy: no deployment to ask. */
  const unservedScope = async (vertical?: string) => {
    const scope = await sealedScope(vertical);
    const ref = `docs-copy-${scope.s.toLowerCase()}`;
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, scope.s, ref, move, { role: 'destination' });
    await host.admin.settleScopeScriptCopy(staff, t, scope.s, ref, move, 'retained');
    return { ...scope, ref };
  };

  /** The platform's store caller: records each erase, and fails while `fail()` says so. */
  const platformStores = (fail: () => boolean = () => false, erased = 1) => {
    const asked: string[] = [];
    const caller: PlatformScopeStores = {
      ...unreachablePlatformScopeStores(),
      eraseSubject: async ({ scopeId: scope, subjectId: who, stores }) => {
        asked.push(`${scope}/${who}`);
        if (fail()) throw new ControlPlaneError(503, 'store unavailable');
        return stores.map((store) => ({ binding: store.binding, erased }));
      },
    };
    return { caller, asked };
  };

  const shred = (api: ReturnType<typeof createControlPlaneApi>, s: ScopeId, subject: string) =>
    api.request(`/tenants/${t}/scopes/${s}/subjects/${subject}/shred`, { method: 'POST', headers: auth });

  const bySlug = (platformScopeStores: PlatformScopeStores, storeDrivers?: readonly StoreDriverRegistration[]) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { docs: redactOnly as unknown as VerticalClient },
      resolveVerticalRef: async () => undefined,
      platformScopeStores,
      ...(storeDrivers ? { storeDrivers } : {}),
    });

  const publish = async (scopeStores?: unknown[], slug = 'docs', deployed = true) => {
    const id = ulid();
    const ref = deployed ? `${slug}-${id.toLowerCase()}` : null;
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: `1.0.${id.toLowerCase()}`,
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: ref,
      manifestJson: JSON.stringify({
        version: '1.0.0',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        ...(scopeStores ? { scopeStores } : {}),
      }),
    });
    await host.admin.admitVersion(staff, id);
    return { id, ref };
  };
  /** Its own vertical (#2286): erasure reaches every binding any version of it declared. */
  const ownVertical = async () => {
    const slug = `own-${ulid().toLowerCase().slice(-10)}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    return slug;
  };
  const stores = [{ binding: 'GRAPH', driver: 'graph' }];
  /** A vertical one version of which declares GRAPH, a version no scope below runs (#2394). */
  const declaringVertical = async () => {
    const slug = await ownVertical();
    await publish(stores, slug);
    return slug;
  };

  describe('no store driver registered: nothing can hold a store, erasure proceeds', () => {
    it('no store is asked, and the key is destroyed', async () => {
      const { s, subject, keyKept } = await sealedScope();
      const { caller, asked } = platformStores(() => {
        throw new Error('should not be asked');
      });
      const res = await shred(bySlug(caller, []), s, subject);
      expect(res.status).toBe(200);
      expect(((await res.json()) as SubjectShredReceipt).storeErasures).toEqual([]);
      expect(asked).toEqual([]);
      expect(await keyKept()).toBe(false);
    });

    it('a scope with no deployment to ask still erases, and the key is destroyed', async () => {
      const { s, subject, keyKept, ref } = await unservedScope();
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        resolveVerticalRef: async (r) => (r === ref ? (redactOnly as unknown as VerticalClient) : undefined),
        platformScopeStores: unreachablePlatformScopeStores(),
        storeDrivers: [],
      });
      expect((await shred(api, s, subject)).status).toBe(200);
      expect(await keyKept()).toBe(false);
    });
    // Not asked is not "nothing held": a host whose stores sit with it erases them in the
    // finalize, as its direct shred does, so the orchestrated route must not hand it `[]`.
    it('behind the orchestrated route, a host with co-located stores still erases them', async () => {
      const ownDir = mkdtempSync(join(tmpdir(), 'cp-shred-colocated-'));
      const asked: string[] = [];
      const runner: ScopeStoreRunner = {
        driver: 'counter',
        async start() {},
        async stop() {},
        async invoke(_address, request) {
          if (request.operation === 'substrat.erase') {
            asked.push(String(Reflect.get(request.input as object, 'subjectId')));
            return { result: { erased: 1 } };
          }
          return { result: { bytes: 0 } };
        },
      };
      const own = new SqliteScopeHost({
        dir: ownDir,
        checker: UNSAFE_allowAllChecker,
        secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(6)),
        scopeStores: { runners: [{ binding: 'GRAPH', runner }] },
      });
      try {
        const tenant = tenantId.parse(ulid());
        const s = scopeId.parse(ulid());
        const subject = dataSubjectId.parse(ulid());
        await own.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
        await own.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: 'docs' });
        await own.admin.activateScope(staff, tenant, s);
        const api = createControlPlaneApi({
          host: own,
          authenticate: UNSAFE_devPlatformActorAuth(),
          verticals: { docs: redactOnly as unknown as VerticalClient },
          resolveVerticalRef: async () => undefined,
          storeDrivers: [],
        });
        const res = await api.request(`/tenants/${tenant}/scopes/${s}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
        expect(res.status).toBe(200);
        expect(((await res.json()) as SubjectShredReceipt).storeErasures).toEqual([{ binding: 'GRAPH', erased: 1 }]);
        expect(asked).toEqual([subject]);
      } finally {
        await own.close();
        rmSync(ownDir, { recursive: true, force: true });
      }
    });
  });

  describe('a store driver registered: a deployment that may hold a store is asked, or the key is kept', () => {
    // Stricter than asking the vertical (#2207): with no version to read, the control plane
    // cannot say which bindings to erase, so it refuses rather than guess an empty list, where a
    // version of the scope's vertical declared a store. Where none ever did, no store can hold the
    // subject, and the erasure proceeds (#2394).
    for (const [registry, drivers] of [['an injected', [graph]], ['the default', undefined]] as const) {
      it(`with ${registry} registry, a scope with no bound version and no pin, beside a declared store, is a version unknown: 503, and the key is kept`, async () => {
        const { s, subject, keyKept } = await sealedScope(await declaringVertical());
        const { caller, asked } = platformStores();
        const res = await shred(bySlug(caller, drivers), s, subject);
        await expectOwed(res, 503);
        expect(asked).toEqual([]);
        expect(await keyKept()).toBe(true);
      });

      it(`with ${registry} registry, a scope with no bound version and no pin, in a vertical that never declared a store, is erased, and the key is destroyed`, async () => {
        const { s, subject, keyKept } = await sealedScope();
        const { caller, asked } = platformStores();
        const res = await shred(bySlug(caller, drivers), s, subject);
        expect(res.status).toBe(200);
        expect(((await res.json()) as SubjectShredReceipt).storeErasures).toEqual([]);
        expect(asked).toEqual([]);
        expect(await keyKept()).toBe(false);
      });
    }

    const unservedErasure = async (vertical?: string) => {
      const { s, subject, keyKept, ref } = await unservedScope(vertical);
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        storeDrivers: [graph],
        resolveVerticalRef: async (r) => (r === ref ? (redactOnly as unknown as VerticalClient) : undefined),
        platformScopeStores: unreachablePlatformScopeStores(),
      });
      return { status: (await shred(api, s, subject)).status, keyKept: await keyKept() };
    };

    it('a scope with no deployment to ask, beside a declared store, stops the erasure with 503, and the key is kept', async () => {
      expect(await unservedErasure(await declaringVertical())).toEqual({ status: 202, keyKept: true });
    });

    it('a scope with no deployment to ask, in a vertical that never declared a store, still erases, and the key is destroyed', async () => {
      expect(await unservedErasure()).toEqual({ status: 200, keyKept: false });
    });

    describe('a bound version decides by its manifest', () => {
      /** `'default'` passes no `storeDrivers`, so the control plane runs `STORE_DRIVERS` (#2394). */
      const bound = async (
        scopeStores?: unknown[],
        platform = platformStores(),
        drivers: 'default' | readonly StoreDriverRegistration[] = [graph],
      ) => {
        const slug = await ownVertical();
        const scope = await sealedScope(slug);
        const version = await publish(scopeStores, slug);
        await host.admin.bindScopeVersion(staff, t, scope.s, version.id);
        const api = createControlPlaneApi({
          host,
          authenticate: UNSAFE_devPlatformActorAuth(),
          ...(drivers === 'default' ? {} : { storeDrivers: drivers }),
          resolveVerticalRef: async (r) => (r === version.ref ? (redactOnly as unknown as VerticalClient) : undefined),
          platformScopeStores: platform.caller,
        });
        return { ...scope, api, asked: platform.asked };
      };

      // 'default' is the registry a hosted control plane runs: `STORE_DRIVERS`, which holds graph.
      for (const drivers of [[graph], 'default'] as const) {
        it(`with ${drivers === 'default' ? 'the default' : 'an injected'} registry, a version that declares no store is not asked, and the key is destroyed`, async () => {
          const { s, subject, keyKept, api, asked } = await bound(undefined, platformStores(), drivers);
          const res = await shred(api, s, subject);
          expect(res.status).toBe(200);
          expect(asked).toEqual([]);
          expect(await keyKept()).toBe(false);
        });
      }

      // The hosted graph driver's `substrat.erase` is not implemented yet: its `{ erased: 0 }` is not an erasure.
      for (const drivers of [[{ ...graph, erasure: 'pending' as const }], 'default'] as const) {
        it(`with ${drivers === 'default' ? 'the default' : 'an injected'} registry, a store whose driver cannot erase yet refuses (501): no store is asked, and the key is kept`, async () => {
          const { s, subject, keyKept, api, asked } = await bound(stores, platformStores(), drivers);
          const res = await shred(api, s, subject);
          await expectOwed(res, 501);
          expect(await res.text()).toContain("501: a store's driver cannot erase a subject yet");
          expect(asked).toEqual([]);
          expect(await keyKept()).toBe(true);
        });
      }

      // Erasure reaches every binding any version of the vertical declared (#2286), so a
      // binding that exists only on the bound version is still erased. A pointer naming
      // another script is a version unknown.
      const onServingScript = async (opts: { boundStores?: unknown[]; servedStores?: unknown[]; pointerRef?: string }) => {
        // Its own vertical: a serving pointer is the vertical's, and would reroute later binds.
        const slug = `served-${ulid().toLowerCase().slice(-10)}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
        const scope = await sealedScope(slug);
        const boundVersion = await publish(opts.boundStores, slug);
        const servedVersion = await publish(opts.servedStores, slug);
        await host.admin.bindScopeVersion(staff, t, scope.s, boundVersion.id);
        const servingRef = `${slug}-serving`;
        await host.admin.setVerticalServing(staff, slug, {
          ref: opts.pointerRef ?? servingRef,
          versionId: servedVersion.id,
          doClasses: ['ScopeDO'],
          migrationTag: 'v1',
        });
        await host.admin.setScopeServingRef(staff, t, scope.s, servingRef);
        const platform = platformStores();
        const api = createControlPlaneApi({
          host,
          authenticate: UNSAFE_devPlatformActorAuth(),
          storeDrivers: [graph],
          // The bound version's own script is asked too: the scope was bound to it before it was put on the serving one.
          resolveVerticalRef: async (r) => ([servingRef, opts.pointerRef, boundVersion.ref].includes(r) ? (redactOnly as unknown as VerticalClient) : undefined),
          platformScopeStores: platform.caller,
        });
        const status = (await shred(api, scope.s, scope.subject)).status;
        return { status, asked: platform.asked, expected: [`${scope.s}/${scope.subject}`], keyKept: await scope.keyKept() };
      };
      it('on the serving script, every binding any version of the vertical declared is erased (#2286)', async () => {
        const served = await onServingScript({ servedStores: stores });
        expect(served).toEqual({ status: 200, asked: served.expected, expected: served.expected, keyKept: false });
        // The served version declares none and the bound one GRAPH: a version of the vertical
        // declared GRAPH, so its object may hold the subject, and it is erased too.
        const boundOnly = await onServingScript({ boundStores: stores });
        expect(boundOnly).toEqual({ status: 200, asked: boundOnly.expected, expected: boundOnly.expected, keyKept: false });
        // Neither declares one: nothing is asked.
        const none = await onServingScript({});
        expect(none).toEqual({ status: 200, asked: [], expected: none.expected, keyKept: false });
      });

      // Stricter than asking (#2207): a version unknown names no binding to erase, so it refuses
      // where a version of the vertical declared one (the bound version here, which the pin does
      // not run). Where none did, there is no store to erase, and the erasure proceeds (#2394).
      it('on the serving script, a pointer naming another script is a version unknown: 503, and the key is kept', async () => {
        const other = await onServingScript({ pointerRef: 'docs-elsewhere', boundStores: stores });
        expect(other).toEqual({ status: 202, asked: [], expected: other.expected, keyKept: true });
        const none = await onServingScript({ pointerRef: 'docs-elsewhere' });
        expect(none).toEqual({ status: 200, asked: [], expected: none.expected, keyKept: false });
      });

      it('a store erase that fails stops the erasure before the key, and a retry then destroys it', async () => {
        let fail = true;
        const { s, subject, keyKept, api, asked } = await bound(stores, platformStores(() => fail, 0));
        const refused = await shred(api, s, subject);
        await expectOwed(refused, 503);
        expect(await keyKept()).toBe(true);
        // The retry: the store already erased what it held, and says so with a zero.
        fail = false;
        const retried = await shred(api, s, subject);
        expect(retried.status).toBe(200);
        expect(((await retried.json()) as SubjectShredReceipt).storeErasures).toEqual([{ binding: 'GRAPH', erased: 0 }]);
        expect(asked).toEqual([`${s}/${subject}`, `${s}/${subject}`]);
        expect(await keyKept()).toBe(false);
      });

      it('a version that declares a store, with no route to the store script, stops the erasure (503), and the key is kept', async () => {
        const { s, subject, keyKept, api } = await bound(stores, { caller: unreachablePlatformScopeStores(), asked: [] });
        await expectOwed(await shred(api, s, subject), 503);
        expect(await keyKept()).toBe(true);
      });

      it('a binding added while the stores are erased keeps the key (#2285)', async () => {
        const slug = await ownVertical();
        const scope = await sealedScope(slug);
        const version = await publish(stores, slug);
        await host.admin.bindScopeVersion(staff, t, scope.s, version.id);
        const caller: PlatformScopeStores = {
          ...unreachablePlatformScopeStores(),
          eraseSubject: async () => {
            const added = await publish([{ binding: 'GRAPH', driver: 'graph' }, { binding: 'NOTES', driver: 'graph' }], slug);
            await host.admin.bindScopeVersion(staff, t, scope.s, added.id);
            return [{ binding: 'GRAPH', erased: 1 }];
          },
        };
        const api = createControlPlaneApi({
          host,
          authenticate: UNSAFE_devPlatformActorAuth(),
          storeDrivers: [graph],
          resolveVerticalRef: async (r) => (r === version.ref ? (redactOnly as unknown as VerticalClient) : undefined),
          platformScopeStores: caller,
        });
        const res = await shred(api, scope.s, scope.subject);
        await expectOwed(res, 412);
        expect(await scope.keyKept()).toBe(true);
      });

      /**
       * The direct arm (#2285): no script to redact through, so the host's own shred runs, and it
       * takes the same claim the orchestrated finalize takes. `move` runs while the stores are erased.
       */
      const direct = async (move: (s: ScopeId, slug: string) => Promise<void>) => {
        const slug = await ownVertical();
        const scope = await sealedScope(slug);
        const version = await publish([{ binding: 'GRAPH', driver: 'graph' }], slug, false);
        await host.admin.bindScopeVersion(staff, t, scope.s, version.id);
        const caller: PlatformScopeStores = {
          ...unreachablePlatformScopeStores(),
          eraseSubject: async ({ stores }) => {
            await move(scope.s, slug);
            return stores.map((store) => ({ binding: store.binding, erased: 1 }));
          },
        };
        const api = createControlPlaneApi({
          host,
          authenticate: UNSAFE_devPlatformActorAuth(),
          storeDrivers: [graph],
          platformScopeStores: caller,
        });
        return { ...scope, res: await shred(api, scope.s, scope.subject) };
      };

      it('on the direct arm, a bind that adds a binding while the stores are erased keeps the key (#2285)', async () => {
        const { res, keyKept } = await direct(async (s, slug) => {
          const added = await publish([{ binding: 'GRAPH', driver: 'graph' }, { binding: 'NOTES', driver: 'graph' }], slug, false);
          await host.admin.bindScopeVersion(staff, t, s, added.id);
        });
        await expectOwed(res, 412);
        expect(await keyKept()).toBe(true);
      });

      it('on the direct arm, an erasure nothing moved under destroys the key, and moves the epoch a bind compares', async () => {
        const { s, res, keyKept } = await direct(async () => undefined);
        expect(res.status).toBe(200);
        expect(await keyKept()).toBe(false);
        expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(1);
      });

      it('a promote onto the same serving script that adds a binding keeps the key (#2285)', async () => {
        const slug = `moved-${ulid().toLowerCase().slice(-10)}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
        const scope = await sealedScope(slug);
        const served = await publish(stores, slug);
        const servingRef = `${slug}-serving`;
        await host.admin.bindScopeVersion(staff, t, scope.s, served.id);
        await host.admin.setVerticalServing(staff, slug, {
          ref: servingRef, versionId: served.id, doClasses: ['ScopeDO'], migrationTag: 'v1',
        });
        await host.admin.setScopeServingRef(staff, t, scope.s, servingRef);
        const caller: PlatformScopeStores = {
          ...unreachablePlatformScopeStores(),
          eraseSubject: async () => {
            const next = await publish([{ binding: 'GRAPH', driver: 'graph' }, { binding: 'NOTES', driver: 'graph' }], slug);
            await host.admin.setVerticalServing(staff, slug, {
              ref: servingRef, versionId: next.id, doClasses: ['ScopeDO'], migrationTag: 'v1',
            });
            return [{ binding: 'GRAPH', erased: 1 }];
          },
        };
        const api = createControlPlaneApi({
          host,
          authenticate: UNSAFE_devPlatformActorAuth(),
          storeDrivers: [graph],
          resolveVerticalRef: async (r) => (r === servingRef || r === served.ref ? (redactOnly as unknown as VerticalClient) : undefined),
          platformScopeStores: caller,
        });
        const res = await shred(api, scope.s, scope.subject);
        await expectOwed(res, 412);
        expect(await scope.keyKept()).toBe(true);
      });

      // Injected only: the hosted graph driver's erasure is pending, so the default registry refuses
      // here (501, above) until it erases.
      it('with an injected registry, a version that declares a store is asked', async () => {
        const { s, subject, keyKept, api, asked } = await bound([{ binding: 'GRAPH', driver: 'graph' }], platformStores());
        const res = await shred(api, s, subject);
        expect(res.status).toBe(200);
        expect(asked).toEqual([`${s}/${subject}`]);
        expect(((await res.json()) as SubjectShredReceipt).storeErasures).toEqual([{ binding: 'GRAPH', erased: 1 }]);
        expect(await keyKept()).toBe(false);
      });

      describe("K-67: an erasure naming the person's sign-ins asks every store for their actors", () => {
        /** Bytes 0..31 and 32..63: the newest key first, as the control plane holds them. */
        const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
        const NEXT = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8';
        const signIns = [{ issuer: 'https://auth.example.test', sub: 'user-1' }];
        /** A scope bound to a version declaring GRAPH, erased through the real signed caller over a fake driver. */
        const erasure = async (storeActorKeys?: () => Promise<readonly string[] | undefined>) => {
          const slug = await ownVertical();
          const scope = await sealedScope(slug);
          const version = await publish(stores, slug);
          await host.admin.bindScopeVersion(staff, t, scope.s, version.id);
          const driver = fakeStoreDriver();
          const api = createControlPlaneApi({
            host,
            authenticate: UNSAFE_devPlatformActorAuth(),
            storeDrivers: [graph],
            resolveVerticalRef: async (r) => (r === version.ref ? (redactOnly as unknown as VerticalClient) : undefined),
            platformScopeStores: platformOver(driver),
            ...(storeActorKeys ? { storeActorKeys } : {}),
          });
          const send = (body: unknown) =>
            api.request(`/tenants/${t}/scopes/${scope.s}/subjects/${scope.subject}/shred`, { method: 'POST', headers: auth, body: typeof body === 'string' ? body : JSON.stringify(body) });
          return { ...scope, driver, send };
        };

        it('finds the person under every held key, and hands each store those actors beside the subject', async () => {
          const { subject, keyKept, driver, send } = await erasure(async () => [NEXT, KEY]);
          expect((await send({ signIns })).status).toBe(200);
          const actors = await storePersonActors([NEXT, KEY], signIns[0]!.issuer, signIns[0]!.sub);
          expect(driver.calls.filter((call) => call.operation === 'substrat.erase').map((call) => call.input)).toEqual([{ subjectId: subject, actors }]);
          expect(await keyKept()).toBe(false);
        });

        it.each<[string, (() => Promise<readonly string[] | undefined>) | undefined, unknown, number]>([
          ['a sign-in where no key is held (the default)', undefined, { signIns }, 503],
          ['a sign-in where the key list is empty', async () => [], { signIns }, 503],
          ['a sign-in where the key list cannot be used', async () => Promise.reject(new Error('unusable')), { signIns }, 503],
          ['a sign-in whose issuer is not a URL', async () => [KEY], { signIns: [{ issuer: 'not a url', sub: 'user-1' }] }, 400],
          ['an empty sign-in list', async () => [KEY], { signIns: [] }, 400],
          ['a field it does not take', async () => [KEY], { signIns, subjects: [] }, 400],
          ['a body that is not JSON (a sign-in list cut short)', async () => [KEY], `{"signIns":[{"issuer":"${signIns[0]!.issuer}","sub":"${signIns[0]!.sub}"}]`, 400],
          ['a body of whitespace alone', async () => [KEY], ' \n', 400],
        ])('refuses %s before anything is erased, and the key is kept', async (_name, keys, body, status) => {
          const { keyKept, driver, send } = await erasure(keys);
          expect((await send(body)).status).toBe(status);
          expect(driver.callsOf('substrat.erase')).toBe(0);
          expect(await keyKept()).toBe(true);
        });

        describe("an erasure naming no sign-in finds the person's own: the recorded issuer, and each login the app binds to them", () => {
          const ISSUER = 'https://auth.example.test';
          let recorded: { issuer: string; clientId: string } | null = null;
          /** The one scope `recorded` is the record of, or every scope's. */
          let recordedAt: ScopeId | null = null;
          // The pure host records no sign-in (the hosted directory does): stand its read in.
          beforeAll(() => void Object.assign(host.admin, { scopeSignIn: async (_a: unknown, _t: unknown, s: ScopeId) => (recordedAt === null || recordedAt === s ? recorded : null) }));
          afterEach(() => void (recordedAt = null));
          afterAll(() => void delete (host.admin as { scopeSignIn?: unknown }).scopeSignIn);

          /** A scope bound to a version declaring GRAPH, whose deployment answers `logins` for the subject. */
          const found = async (
            logins: () => Promise<string[]>,
            keys: () => Promise<readonly string[] | undefined> = async () => [NEXT, KEY],
            /** The scope becomes a child of another, the one scope a sign-in is recorded for. */
            child = false,
          ) => {
            const slug = await ownVertical();
            const scope = await sealedScope(slug);
            const version = await publish(stores, slug);
            await host.admin.bindScopeVersion(staff, t, scope.s, version.id);
            const parent = child ? (await sealedScope(slug)).s : null;
            if (parent) {
              await host.admin.bindScopeVersion(staff, t, parent, version.id);
              recordedAt = parent;
              // A host that declares no scope types links nothing: stand the directory's link in.
              const read = host.admin.getScopeRecord.bind(host.admin);
              vi.spyOn(host.admin, 'getScopeRecord').mockImplementation(async (actor, tenant, s) => {
                const record = await read(actor, tenant, s);
                return record && s === scope.s ? { ...record, parentScopeId: parent } : record;
              });
            }
            const driver = fakeStoreDriver();
            const asked: unknown[] = [];
            const deployment = { ...redactOnly, personLogins: async (input: unknown) => (asked.push(input), logins()) };
            const api = createControlPlaneApi({
              host,
              authenticate: UNSAFE_devPlatformActorAuth(),
              storeDrivers: [graph],
              resolveVerticalRef: async (r) => (r === version.ref ? (deployment as unknown as VerticalClient) : undefined),
              platformScopeStores: platformOver(driver),
              storeActorKeys: keys,
            });
            const res = await shred(api, scope.s, scope.subject);
            vi.restoreAllMocks();
            const erased = driver.calls.filter((call) => call.operation === 'substrat.erase').map((call) => call.input);
            return { ...scope, parent, status: res.status, asked, erased };
          };

          it('hands every store the actor of each login under every held key, at the issuer the directory records', async () => {
            recorded = { issuer: ISSUER, clientId: 'app' };
            const { s, subject, status, asked, erased, keyKept } = await found(async () => ['user-1', 'user-2']);
            expect(status).toBe(200);
            expect(asked).toEqual([{ tenantId: t, scopeId: s, principal: subject }]);
            const actors = [...(await storePersonActors([NEXT, KEY], ISSUER, 'user-1')), ...(await storePersonActors([NEXT, KEY], ISSUER, 'user-2'))];
            expect(erased).toEqual([{ subjectId: subject, actors }]);
            expect(await keyKept()).toBe(false);
          });

          it("finds them at a child scope's parent, whose sign-in the router signs the child's store calls under (K-64)", async () => {
            recorded = { issuer: ISSUER, clientId: 'app' };
            const { subject, parent, status, asked, erased, keyKept } = await found(async () => ['user-1'], undefined, true);
            expect(status).toBe(200);
            expect(asked).toEqual([{ tenantId: t, scopeId: parent, principal: subject }]);
            expect(erased).toEqual([{ subjectId: subject, actors: await storePersonActors([NEXT, KEY], ISSUER, 'user-1') }]);
            expect(await keyKept()).toBe(false);
          });

          it.each<[string, { issuer: string; clientId: string } | null, (() => Promise<readonly string[] | undefined>) | undefined, string[]]>([
            ['no sign-in recorded for the scope', null, undefined, ['user-1']],
            ['no key held', { issuer: ISSUER, clientId: 'app' }, async () => undefined, ['user-1']],
            ['no login bound to the subject', { issuer: ISSUER, clientId: 'app' }, undefined, []],
          ])('with %s, erases by the subject alone, as before', async (_name, signIn, keys, logins) => {
            recorded = signIn;
            const { subject, status, erased, keyKept } = await found(async () => logins, keys);
            expect(status).toBe(200);
            expect(erased).toEqual([{ subjectId: subject }]);
            expect(await keyKept()).toBe(false);
          });

          it.each([false, true])('refuses before anything is erased when the deployment cannot say who the person signs in as (a child scope: %s)', async (child) => {
            recorded = { issuer: ISSUER, clientId: 'app' };
            const { status, erased, keyKept } = await found(async () => {
              throw new ControlPlaneError(501, "the deployment predates reading a person's logins");
            }, undefined, child);
            expect(status).toBe(202);
            expect(erased).toEqual([]);
            expect(await keyKept()).toBe(true);
          });
        });
      });
    });
  });
});
