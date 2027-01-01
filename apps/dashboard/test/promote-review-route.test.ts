import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, migrationDigestOf, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';
import type { PromotionReview } from '../src/promotion-review.js';
import { classifyRefusal, planPermission, promoteWithCheckpoint, type Acks, type Checkpoint, type PromoteReviewWire, type SentAcks } from '../web/src/lib/promote-review.js';

/**
 * `GET /api/teams/:teamId/deployments/:slug/promote-review` and the dialog's logic against the REAL gate
 * (#1677). Same harness as `deployments-role-gate.test.ts` — the worker driven the way a
 * request reaches it, the control plane behind the service binding the real
 * `createControlPlaneApi` over a SQLite host — except that nothing about the promote is
 * faked here: the gate that refuses is the adapter's own `promoteVersion`, so the refusal
 * text `classifyRefusal` reads is the text production throws, not a copy of it.
 */

const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

// Compile-time: what the worker answers is assignable to what the web reads. The two are
// declared apart (the bundles never import each other), and this is the line that fails when
// one side moves without the other.
export const REVIEW_WIRE_AGREES: (r: PromotionReview) => PromoteReviewWire = (r) => r;

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());
const SLUG = 'acme/hr';

const registryOf = (extra: string[] = []) => ({
  permissions: [
    { key: 'hr:read', description: 'Read people', declaredBy: ['hr'] },
    ...extra.map((key) => ({ key, description: `The ${key} permission`, declaredBy: ['hr'] })),
  ],
  roles: [{ key: 'admin', permissions: ['hr:read', ...extra], source: 'vertical' }],
  entityGrants: [],
});

describe('the promote review and the checkpoint against the real gate (#1677)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  let env: Record<string, unknown>;
  /** Set per test to make the plane misbehave on a path. */
  let sabotage: ((path: string) => Response | Promise<Response> | undefined) | null;
  /** Every request handed to the plane, so teardown can wait for the ones a failed route left behind. */
  let inFlight: Array<Response | Promise<Response>>;

  const subs = { owner: 'sub-owner', viewer: 'sub-viewer' } as const;
  const v = { v1: ulid(), v2: ulid(), v3: ulid(), v4: ulid(), old: ulid(), s1: ulid(), s2: ulid(), noSql: ulid() };
  const INIT = { moduleId: 'hr', version: '0001-init', sql: 'CREATE TABLE person (id TEXT PRIMARY KEY);' };
  const ADD = { moduleId: 'hr', version: '0002-salary', sql: 'ALTER TABLE person ADD COLUMN salary TEXT;' };

  /**
   * #2339: the platform derives a version's migration digest from the migrations it carries, so
   * `digests.m` names a migration set rather than being sent as is. With no SQL, the sets differ
   * by their Durable-Object classes. A version that carries no migrations stores a digest of its
   * own; `migDigest` is what each version's digest is, for the refusals that name them.
   */
  const DO_CLASSES: Record<string, string[]> = { 'mig-3': ['HrDO'], 'mig-4': ['HrDO', 'ExportDO'] };
  const migDigest = new Map<string, string>();
  async function publish(
    id: string,
    version: string,
    digests: { p: string; m: string },
    registry: ReturnType<typeof registryOf> | null,
    // New-CLI shape by default: `[]` ships no SQL. `null` leaves the field off, as a version
    // pushed before migrations were carried.
    migrations: { moduleId: string; version: string; sql: string }[] | null = [],
  ) {
    const doClasses = DO_CLASSES[digests.m] ?? [];
    const migrationDigest = registry && migrations ? await migrationDigestOf({ doClasses, migrations }) : digests.m;
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: SLUG,
      version,
      manifestDigest: `manifest-${version}`,
      permissionDigest: digests.p,
      migrationDigest,
      deploymentRef: null,
      ...(registry
        ? {
            manifestJson: JSON.stringify({
              version,
              entry: 'index.js',
              compatibilityDate: '2026-07-01',
              doClasses,
              registry,
              digests: { manifest: `manifest-${version}`, permission: digests.p, migration: migrationDigest },
              ...(migrations ? { migrations } : {}),
            }),
          }
        : {}),
    });
    migDigest.set(id, (await host.admin.getVersion(staff, id, SLUG))!.migrationDigest);
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-promote-review-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    sabotage = null;
    inFlight = [];

    const owner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'review', name: 'Review' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    await link(subs.viewer, viewer);

    await host.admin.registerVertical(staff, { slug: SLUG, name: 'HR', source: 'cli', ownerTenant: tenant });
    // v1 → v2 moves the permission digest only; v1 → v3 the migration digest only; v4 both.
    await publish(v.v1, '1.0.0', { p: 'perm-1', m: 'mig-1' }, registryOf());
    await publish(v.v2, '1.1.0', { p: 'perm-2', m: 'mig-1' }, registryOf(['hr:admin']));
    await publish(v.v3, '1.2.0', { p: 'perm-1', m: 'mig-3' }, registryOf());
    await publish(v.v4, '2.0.0', { p: 'perm-4', m: 'mig-4' }, registryOf(['hr:admin', 'hr:export']));
    await publish(v.old, '0.1.0', { p: 'perm-0', m: 'mig-0' }, null); // pushed before D-39: no registry
    // s1 → s2 adds one SQL migration: once two versions pushed by a CLI older than 0.38.0, whose
    // digest covered only the Durable-Object classes (#1754, #1949). #2339: the platform derives
    // the digest now, so the gate sees this change too; the dialog still asks from the SQL first.
    await publish(v.s1, '3.0.0', { p: 'perm-1', m: 'mig-1' }, registryOf(), [INIT]);
    await publish(v.s2, '3.1.0', { p: 'perm-1', m: 'mig-1' }, registryOf(), [INIT, ADD]);
    // Same digests as v1, and no SQL carried (an older CLI, or over the cap). #2339: such a version's
    // stored digest equals no other's, so the gate now refuses it too; the dialog still asks first.
    await publish(v.noSql, '3.2.0', { p: 'perm-1', m: 'mig-1' }, registryOf(), null);

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '') + u.search;
          const bad = sabotage?.(u.pathname.replace(/^\/api/, ''));
          if (bad) return bad;
          const answer = plane.request(path, init);
          inFlight.push(answer);
          return answer;
        },
      },
    };
  });

  afterEach(async () => {
    // A sabotaged read fails the route while its sibling reads are still on their way to the
    // plane; let them land before the database they read is closed under them.
    await Promise.allSettled(inFlight);
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (sub: string | null, path: string) =>
    app.request(path, { method: 'GET', headers: sub ? { cookie: `sb_session=${sub}` } : {} }, env);
  const reviewPath = (versionId: string, slug = SLUG) => `/api/teams/${tenant}/deployments/${encodeURIComponent(slug)}/promote-review?versionId=${versionId}`;
  const promoteTo = async (id: string, ack?: SentAcks) => {
    const shown = ack && !ack.review ? (await (await get(subs.owner, reviewPath(id))).json()) as PromoteReviewWire : null;
    return host.admin.promoteVersion(staff, SLUG, 'prod', id, ack && shown?.review ? { ...ack, review: shown.review } : ack);
  };
  const prod = async () => (await host.admin.listChannels(staff, SLUG)).find((c) => c.channel === 'prod')?.versionId ?? null;

  describe('the route', () => {
    it('answers the serving registry against the incoming one — to a viewer too, reads being open', async () => {
      await promoteTo(v.v1);
      const res = await get(subs.viewer, reviewPath(v.v2));
      expect(res.status).toBe(200);
      const body = (await res.json()) as PromoteReviewWire;
      expect(body.serving).toEqual({ versionId: v.v1, version: '1.0.0' });
      expect(body.incoming).toEqual({ versionId: v.v2, version: '1.1.0' });
      expect(body.servingRegistry!.permissions.map((p) => p.key)).toEqual(['hr:read']);
      expect(body.incomingRegistry!.permissions.map((p) => p.key)).toEqual(['hr:read', 'hr:admin']);
    });

    it('a first promotion has nothing serving, and nothing to diff', async () => {
      const body = (await (await get(subs.owner, reviewPath(v.v1))).json()) as PromoteReviewWire;
      expect(body).toEqual({
        serving: null,
        incoming: { versionId: v.v1 },
        servingRegistry: null,
        incomingRegistry: null,
        migrations: null,
        classes: null,
        needs: null,
        exportBreaks: null,
        review: { base: null, digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
      });
    });

    it('carries the binding the migrations read answered beside its diff (#2333)', async () => {
      await promoteTo(v.v1);
      const body = (await (await get(subs.owner, reviewPath(v.v3))).json()) as PromoteReviewWire;
      expect(body.review).toEqual({ base: v.v1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
      // The gate takes it: it describes what the host would apply.
      await promoteTo(v.v3, { migrationChange: true, review: body.review! });
      expect(await prod()).toBe(v.v3);
    });

    it('a version pushed before registries were kept reads as null — the answer, not a failure', async () => {
      await promoteTo(v.v1);
      const body = (await (await get(subs.owner, reviewPath(v.old))).json()) as PromoteReviewWire;
      expect(body.incomingRegistry).toBeNull();
      expect(body.servingRegistry).not.toBeNull();
      expect(planPermission(body)).toEqual({ kind: 'unverifiable', why: 'incoming-has-no-registry' });
    });

    it('is refused without a session, without a version, and for a vertical the team does not own', async () => {
      expect((await get(null, reviewPath(v.v2))).status).toBe(401);
      expect((await get(subs.owner, `/api/teams/${tenant}/deployments/${encodeURIComponent(SLUG)}/promote-review`)).status).toBe(400);
      await host.admin.registerVertical(staff, { slug: 'other/billing', name: 'Billing', source: 'cli', ownerTenant: tenantId.parse(ulid()) });
      expect((await get(subs.owner, reviewPath(v.v2, 'other/billing'))).status).toBe(404);
    });

    // The point of the route existing at all: the lenient reads the Permissions tab uses
    // would answer 200 with a null registry here, and null means "cannot diff".
    describe('a read that failed FAILS the route — it never degrades to a null registry', () => {
      it('the registry read answering 500', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => (p.endsWith('/registry') ? Response.json({ error: 'boom' }, { status: 500 }) : undefined);
        const res = await get(subs.owner, reviewPath(v.v2));
        expect(res.status).toBe(500);
      });
      it('the registry read never reaching the plane', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => {
          if (p.endsWith('/registry')) throw new Error('connection reset');
          return undefined;
        };
        const res = await get(subs.owner, reviewPath(v.v2));
        expect(res.status).toBe(502);
      });
      it('the registry read answering an empty body', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => (p.endsWith('/registry') ? new Response('not json', { status: 200 }) : undefined);
        expect((await get(subs.owner, reviewPath(v.v2))).status).toBeGreaterThanOrEqual(500);
      });
      it('the migrations read answering 500', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => (p.endsWith('/migrations') ? Response.json({ error: 'boom' }, { status: 500 }) : undefined);
        expect((await get(subs.owner, reviewPath(v.v2))).status).toBe(500);
      });
      it('the migrations read answering an empty body', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => (p.endsWith('/migrations') ? new Response('not json', { status: 200 }) : undefined);
        expect((await get(subs.owner, reviewPath(v.v2))).status).toBeGreaterThanOrEqual(500);
      });
      it('the channel read failing — which would otherwise read as "nothing serves yet", a first promotion', async () => {
        await promoteTo(v.v1);
        sabotage = (p) => (p.endsWith('/channels') ? Response.json({ error: 'boom' }, { status: 500 }) : undefined);
        expect((await get(subs.owner, reviewPath(v.v2))).status).toBe(500);
      });
    });
  });

  describe('the gate’s own refusal is what the dialog reads', () => {
    it('permission: the adapter’s message classifies, with its digest pair', async () => {
      await promoteTo(v.v1);
      const e = await promoteTo(v.v2).then(
        () => null,
        (err: Error) => err,
      );
      expect(classifyRefusal(e!.message)).toEqual({ kind: 'permission', digests: 'perm-1 → perm-2' });
    });
    it('migrations: likewise', async () => {
      await promoteTo(v.v1);
      const e = await promoteTo(v.v3).then(
        () => null,
        (err: Error) => err,
      );
      expect(classifyRefusal(e!.message)).toEqual({ kind: 'migration', digests: `${migDigest.get(v.v1)} → ${migDigest.get(v.v3)}` });
    });
  });

  describe('the checkpoint, end to end', () => {
    // As the dashboard's own `call` does: a non-2xx REJECTS, it is never handed on as a body.
    const review = async (id: string) => {
      const res = await get(subs.owner, reviewPath(id));
      if (!res.ok) throw new Error(`${res.status}`);
      return (await res.json()) as PromoteReviewWire;
    };
    /** The gate is the host's own; what it was sent is what a spy on it records — the flags, the binding apart. */
    const sentAcks: Array<Acks | undefined> = [];
    /** #2333: the review binding each promote carried. */
    const sentReviews: Array<SentAcks['review']> = [];
    const drive = (id: string, ...answers: Array<Acks | null>) => {
      sentAcks.length = 0;
      sentReviews.length = 0;
      const shown: Checkpoint[] = [];
      return {
        shown,
        run: () =>
          promoteWithCheckpoint({
            review: () => review(id),
            promote: (ack) => {
              const { review: bound, ...flags } = ack ?? {};
              sentAcks.push(Object.keys(flags).length > 0 ? flags : undefined);
              sentReviews.push(bound);
              return promoteTo(id, ack);
            },
            ask: async (c) => {
              shown.push(c);
              return answers[shown.length - 1] ?? null;
            },
          }),
      };
    };

    it('refuses a first-release waiver after prod moves and drops the tick on reread', async () => {
      const shown: Checkpoint[] = [];
      const sent: Array<SentAcks | undefined> = [];
      const outcome = await promoteWithCheckpoint({
        review: () => review(v.v1),
        promote: async (ack) => {
          sent.push(ack);
          if (sent.length === 1) throw Object.assign(new Error('copy failed'), { body: { reason: 'pre_promote_copy_failed' } });
          await host.admin.promoteVersion(staff, SLUG, 'prod', v.v1, ack);
        },
        ask: async (checkpoint) => {
          shown.push(checkpoint);
          if (shown.length > 1) return null;
          await promoteTo(v.v2);
          return { withoutCopy: true };
        },
      });
      expect(outcome).toBe('cancelled');
      expect(sent[1]).toMatchObject({ withoutCopy: true, review: { base: null } });
      expect(shown[1]).toMatchObject({ reviewMoved: true, acknowledged: {} });
      expect(await prod()).toBe(v.v2);
    });

    it('no change → no dialog, and the same request as before', async () => {
      await promoteTo(v.v1);
      const d = drive(v.v1);
      expect(await d.run()).toBe('promoted');
      expect(d.shown).toEqual([]);
      expect(sentAcks).toEqual([undefined]);
      expect(sentReviews[0]?.base).toBe(v.v1);
    });

    it('permission-only → the diff, one tick, permissionChange alone; the channel moves', async () => {
      await promoteTo(v.v1);
      const d = drive(v.v2, { permissionChange: true, migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(d.shown).toHaveLength(1);
      expect(d.shown[0]!.permission).toMatchObject({ kind: 'diff', diff: { addedKeys: ['hr:admin'] } });
      expect(sentAcks).toEqual([{ permissionChange: true }]);
      expect(await prod()).toBe(v.v2);
    });

    it('permission-only, not ticked → nothing promoted', async () => {
      await promoteTo(v.v1);
      expect(await drive(v.v2, {}).run()).toBe('cancelled');
      expect(await prod()).toBe(v.v1);
    });

    it('migration-only → the class is named and asked for up front, migrationChange alone', async () => {
      await promoteTo(v.v1);
      const d = drive(v.v3, { migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(d.shown).toHaveLength(1);
      expect(d.shown[0]!.permission).toBeNull();
      // v3 adds no SQL: its digest moved on a Durable-Object class, which the review itself says.
      expect(d.shown[0]!.migration).toEqual({
        digests: null,
        classes: { known: true, added: ['HrDO'], removed: [], relisted: false },
        sql: { baseline: 'version', added: [], changed: [], total: 0, truncated: false },
        enforced: true,
      });
      expect(sentAcks).toEqual([{ migrationChange: true }]);
      expect(await prod()).toBe(v.v3);
    });

    it('both → one dialog, each ticked on its own; one tick alone promotes nothing', async () => {
      await promoteTo(v.v1);
      expect(await drive(v.v4, { permissionChange: true }).run()).toBe('cancelled');
      expect(await prod()).toBe(v.v1);
      expect(sentAcks).toEqual([]);

      const d = drive(v.v4, { permissionChange: true, migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(sentAcks).toEqual([{ permissionChange: true, migrationChange: true }]);
      expect(await prod()).toBe(v.v4);
    });

    it('a version with no registry needs the tick, and the gate agrees it was needed', async () => {
      await promoteTo(v.v1);
      expect(await drive(v.old, null).run()).toBe('cancelled');
      expect(await prod()).toBe(v.v1);
      // Nothing carried, so both kinds are asked about up front: the SQL is "not available",
      // never "unchanged".
      const d = drive(v.old, { permissionChange: true, migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(d.shown).toHaveLength(1);
      expect(d.shown[0]!.permission).toEqual({ kind: 'unverifiable', why: 'incoming-has-no-registry' });
      expect(d.shown[0]!.migration).toMatchObject({ sql: null, enforced: true, classes: { known: false, unrecorded: 'incoming' } });
      expect(await prod()).toBe(v.old);
    });

    it('SQL-only → the added migrations are shown and asked for before the gate is reached, migrationChange alone', async () => {
      await promoteTo(v.s1);
      // The dialog asks from the SQL before the gate is reached (#2339: which now refuses it too) …
      const declined = drive(v.s2, {});
      expect(await declined.run()).toBe('cancelled');
      expect(declined.shown[0]!.migration).toMatchObject({ enforced: true, sql: { baseline: 'version', added: [ADD], changed: [] } });
      expect(sentAcks).toEqual([]);
      expect(await prod()).toBe(v.s1);

      // … so the dialog is what asks, and a tick is what promotes.
      const d = drive(v.s2, { migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(sentAcks).toEqual([{ migrationChange: true }]);
      expect(await prod()).toBe(v.s2);
    });

    it('no SQL carried → still asked, as "not available", before the gate is reached', async () => {
      await promoteTo(v.v1);
      const declined = drive(v.noSql, {});
      expect(await declined.run()).toBe('cancelled');
      expect(declined.shown[0]!.migration).toMatchObject({ digests: null, sql: null, enforced: true });
      expect(sentAcks).toEqual([]);
      expect(await prod()).toBe(v.v1);

      const d = drive(v.noSql, { migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(sentAcks).toEqual([{ migrationChange: true }]);
    });

    it('a review that could not be read blocks the promote, with the plane unreachable', async () => {
      await promoteTo(v.v1);
      sabotage = (p) => (p.endsWith('/registry') ? Response.json({ error: 'boom' }, { status: 500 }) : undefined);
      const d = drive(v.v2, { permissionChange: true });
      await expect(d.run()).rejects.toBeDefined();
      expect(sentAcks).toEqual([]);
      expect(d.shown).toEqual([]);
      expect(await prod()).toBe(v.v1);
    });

    it('every promote carries the review it answers (#2333)', async () => {
      await promoteTo(v.v1);
      const d = drive(v.v4, { permissionChange: true, migrationChange: true });
      expect(await d.run()).toBe('promoted');
      expect(sentReviews).toHaveLength(1);
      expect(sentReviews.every((r) => r !== undefined && r.base === v.v1)).toBe(true);
      // Read again now that v4 serves, a review names another base — the one each send did not.
      const read = (await (await get(subs.owner, reviewPath(v.v3))).json()) as PromoteReviewWire;
      expect(read.review?.base).toBe(v.v4);
    });

    it('prod moving between the review and the acknowledgement: refused, read again, asked again from scratch (#2333)', async () => {
      await promoteTo(v.v1);
      let moved = false;
      const shown: Checkpoint[] = [];
      sentReviews.length = 0;
      const outcome = await promoteWithCheckpoint({
        review: () => review(v.v4),
        promote: (ack) => {
          sentReviews.push(ack?.review);
          return promoteTo(v.v4, ack);
        },
        ask: async (c) => {
          shown.push(c);
          // While the person reads the first review, someone else promotes v2.
          if (!moved) {
            moved = true;
            await promoteTo(v.v2, { permissionChange: true });
          }
          return { permissionChange: true, migrationChange: true };
        },
      });
      expect(outcome).toBe('promoted');
      expect(shown[0]!.reviewMoved).toBeUndefined();
      // The second is the review over v2, said to be one, with nothing carried over from the first.
      expect(shown[1]!.reviewMoved).toBe(true);
      expect(shown[1]!.acknowledged).toEqual({});
      expect(shown).toHaveLength(2);
      expect(sentReviews.map((r) => r?.base)).toEqual([v.v1, v.v2]);
      expect(await prod()).toBe(v.v4);
    });

    it('declining the re-asked review promotes nothing (#2333)', async () => {
      await promoteTo(v.v1);
      let round = 0;
      const outcome = await promoteWithCheckpoint({
        review: () => review(v.v4),
        promote: (ack) => promoteTo(v.v4, ack),
        ask: async () => {
          if (round++ === 0) {
            await promoteTo(v.v2, { permissionChange: true });
            return { permissionChange: true, migrationChange: true };
          }
          return null;
        },
      });
      expect(outcome).toBe('cancelled');
      expect(await prod()).toBe(v.v2);
    });
  });

  describe('the worker relays a review refusal with its reason (#2333)', () => {
    const post = (body: unknown) =>
      app.request(
        `/api/teams/${tenant}/deployments/${encodeURIComponent(SLUG)}/promote`,
        { method: 'POST', headers: { cookie: `sb_session=${subs.owner}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
        env,
        { waitUntil: () => undefined, passThroughOnException: () => undefined },
      );

    it('a stale binding is a 412 the dialog can tell apart; a current one promotes', async () => {
      await promoteTo(v.v1);
      const shown = ((await (await get(subs.owner, reviewPath(v.v3))).json()) as PromoteReviewWire).review!;
      await promoteTo(v.v2, { permissionChange: true });
      const stale = await post({ channel: 'prod', versionId: v.v3, acknowledge: { permissionChange: true, migrationChange: true, review: shown } });
      expect(stale.status).toBe(412);
      const problem = (await stale.json()) as { reason?: string; detail?: string };
      expect(problem.reason).toBe('promote_review_stale');
      expect(classifyRefusal(problem.detail ?? '', problem.reason)).toEqual({ kind: 'review-moved' });
      expect(await prod()).toBe(v.v2);

      const again = ((await (await get(subs.owner, reviewPath(v.v3))).json()) as PromoteReviewWire).review!;
      const ok = await post({ channel: 'prod', versionId: v.v3, acknowledge: { permissionChange: true, migrationChange: true, review: again } });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ promoted: true });
      expect(await prod()).toBe(v.v3);
    });

    it('a migration acknowledgement with no binding is refused with its own reason', async () => {
      await promoteTo(v.v1);
      const res = await post({ channel: 'prod', versionId: v.v3, acknowledge: { migrationChange: true } });
      expect(res.status).toBe(412);
      expect(((await res.json()) as { reason?: string }).reason).toBe('promote_review_unbound');
    });

    it('a safety copy that failed reaches the dialog as that, with its sentence (K-79)', async () => {
      const said = 'nothing was changed: the safety copy of install s1 could not be taken (reference r1)';
      sabotage = (p) =>
        p.endsWith('/promote') ? Response.json({ error: said, detail: said, code: 'precondition_failed', reason: 'pre_promote_copy_failed' }, { status: 412 }) : undefined;
      const res = await post({ channel: 'prod', versionId: v.v1 });
      expect(res.status).toBe(412);
      const problem = (await res.json()) as { reason?: string; detail?: string };
      expect(classifyRefusal(problem.detail ?? '', problem.reason)).toEqual({ kind: 'copy-failed', summary: said });
    });

    it('a safety copy that would be skipped reaches the dialog with every install it names (K-79)', async () => {
      const said = 'nothing was changed: no safety copy can be taken of install s1';
      const copySkipped = [{ scopeId: 's1', reason: 'its script serves a copy that holds none of its data' }];
      sabotage = (p) =>
        p.endsWith('/promote') ? Response.json({ error: said, detail: said, code: 'precondition_failed', reason: 'pre_promote_copy_skipped', copySkipped }, { status: 412 }) : undefined;
      const res = await post({ channel: 'prod', versionId: v.v1 });
      expect(res.status).toBe(412);
      const problem = (await res.json()) as { reason?: string; detail?: string; copySkipped?: unknown };
      expect(classifyRefusal(problem.detail ?? '', problem.reason, problem.copySkipped)).toEqual({ kind: 'copy-skipped', summary: said, installs: copySkipped });
    });

    it('installs with no safety copy reach the dialog in counts, and the ones left held reach the page (K-79)', async () => {
      const said = 'nothing was changed: no safety copy is taken of 2 installs in 1 team it migrates';
      const noCopy = { installs: 2, teams: 1 };
      sabotage = (p) =>
        p.endsWith('/promote') ? Response.json({ error: said, detail: said, code: 'precondition_failed', reason: 'pre_promote_no_copy', noCopy }, { status: 412 }) : undefined;
      const res = await post({ channel: 'prod', versionId: v.v1 });
      expect(res.status).toBe(412);
      const problem = (await res.json()) as { reason?: string; detail?: string; noCopy?: unknown };
      expect(classifyRefusal(problem.detail ?? '', problem.reason, undefined, problem.noCopy)).toEqual({ kind: 'no-copy', counts: noCopy });

      const heldInstalls = { suspended: 0, archived: 1, otherTeams: 0 };
      sabotage = (p) => (p.endsWith('/promote') ? Response.json({ heldInstalls }) : undefined);
      const ok = await post({ channel: 'prod', versionId: v.v1 });
      expect(await ok.json()).toEqual({ promoted: true, heldInstalls });

      const warnings = ['This version keeps sign-in somewhere else.'];
      sabotage = (p) => (p.endsWith('/promote') ? Response.json({ warnings }) : undefined);
      expect(await (await post({ channel: 'prod', versionId: v.v1 })).json()).toEqual({ promoted: true, warnings });
    });

    it('a viewer cannot promote, bound or not', async () => {
      await promoteTo(v.v1);
      const shown = ((await (await get(subs.viewer, reviewPath(v.v3))).json()) as PromoteReviewWire).review!;
      const res = await app.request(
        `/api/teams/${tenant}/deployments/${encodeURIComponent(SLUG)}/promote`,
        { method: 'POST', headers: { cookie: `sb_session=${subs.viewer}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'prod', versionId: v.v3, acknowledge: { migrationChange: true, review: shown } }) },
        env,
      );
      expect(res.status).toBe(403);
      expect(await prod()).toBe(v.v1);
    });
  });
});
