import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ACCESS_SUMMARY_METHOD, ulid, type KeptAccessSummary } from '@substrat-run/kernel';
import { PLATFORM_SWEEP_ACTOR } from '@substrat-run/control-plane-api';
import worker, { PlatformDrainKickDO } from '../src/worker.js';
import { PASS_SUMMARY_DEAD_MS, PASS_SUMMARY_PREFIX, SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-73 through the real scheduled handler: every host a pass builds joins its one access-log row, and
 * only those. The access log's own shipping is left out (no `DIRECTORY_BACKUPS`), since a pass that
 * ships it also prunes the rows this counts.
 */
const staff = platformActorId.parse(ulid());
const auditor = platformActorId.parse(ulid());
const plain = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
const claims = () => drains.get(drains.idFromName(SCHEDULED_PASS_OBJECT));
const rowsOf = (actor: typeof staff) => plain().admin.accessLog(auditor, { actor, limit: 500 });
const paramsOf = (row: { params: string | null }) => JSON.parse(row.params!) as { since: string; unfinished?: true; scopes: number; reads: Record<string, number> };

const tenant = tenantId.parse(ulid());
const slug = `app-${tenant.toLowerCase()}`;
let served: ScopeId;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = plain();
  const versionId = ulid();
  await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
  await host.admin.registerVertical(staff, { slug, name: 'App', source: 'cli' });
  await host.admin.publishVersion(staff, {
    id: versionId, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}',
  });
  await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await host.admin.registerVertical(staff, { slug: `${slug}-unserved`, name: 'Unserved', source: 'cli' });
  const provision = async (input: object) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, ...input } as never);
    await host.admin.activateScope(staff, tenant, s);
    return s;
  };
  // The three kinds of scope a pass resolves differently: by its serving script, by nothing it can
  // reach, and by its bound version (a fork).
  served = await provision({ vertical: slug, kind: 'served' });
  await provision({ vertical: `${slug}-unserved`, kind: 'unserved' });
  const fork = await provision({ vertical: slug, kind: 'preview', slug: 'pv', forkedFrom: served, forkedAt: new Date().toISOString() });
  await host.admin.bindScopeVersion(staff, tenant, fork, versionId);
});
afterEach(() => void vi.restoreAllMocks());

const bindings = (during: (path: string) => Promise<void> = async () => {}) => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  DISPATCH: {
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const { pathname } = new URL(new Request(input as string, init).url);
        await during(pathname);
        if (pathname === '/internal/platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
        if (pathname === '/internal/undrained-events') return Response.json([]);
        if (pathname === '/internal/prune-drained') return Response.json({ pruned: 0 });
        return new Response('not here', { status: 404 });
      },
    }),
  },
});
const pass = (b: object) => worker.scheduled({} as ScheduledController, b as never);

it('writes one row for everything the pass read, and leaves every other read its own', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let others = 0;
  // Read during the pass, through hosts of their own: a person, and the platform outside the pass.
  const b = bindings(async (path) => {
    if (path !== '/internal/platform-requests' || others++) return;
    await plain().admin.getTenant(staff, tenant);
    await plain().admin.getTenant(PLATFORM_SWEEP_ACTOR, tenant);
  });
  const before = (await rowsOf(staff)).length;
  await pass(b);

  expect((await rowsOf(staff)).slice(before).map((r) => [r.method, r.tenantId])).toEqual([['getTenant', tenant]]);
  const rows = await rowsOf(PLATFORM_SWEEP_ACTOR);
  expect(rows.map((r) => r.method).sort()).toEqual(['getTenant', ACCESS_SUMMARY_METHOD].sort());
  const params = paramsOf(rows.find((r) => r.method === ACCESS_SUMMARY_METHOD)!);
  expect(params.unfinished).toBeUndefined();
  expect(params.scopes).toBe(3);
  // The reads that used to be a row each: the drain's scope, and the event drain's scope, and what
  // resolving a scope with no serving script takes. The drain's tenant is read only for a scope that
  // lists an intent (K-73), and these list none.
  expect(params.reads).toMatchObject({
    getScopeRecord: expect.any(Number), getVersion: expect.any(Number), verticalServing: expect.any(Number), readUndrainedEvents: 2,
  });
  expect(params.reads.getTenant).toBeUndefined();

  // A kicked drain is outside the pass (K-73, "Not covered"): its reads are still a row each.
  await runInDurableObject(drains.get(drains.idFromName(`kicked-${served}`)), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, b as never);
    await drain.kick(tenant, served, ['intents']);
    await state.storage.setAlarm(Date.now() + 60_000);
    await drain.alarm!();
  });
  const kicked = (await rowsOf(PLATFORM_SWEEP_ACTOR)).length - rows.length;
  // Its scope's record at least; its tenant only where it lists an intent.
  expect(kicked).toBeGreaterThanOrEqual(1);
});

it("counts the drain's tenant read where a scope lists an intent (K-73)", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const summaryIds = async () => new Set((await rowsOf(PLATFORM_SWEEP_ACTOR)).filter((r) => r.method === ACCESS_SUMMARY_METHOD).map((r) => r.id));
  const before = await summaryIds();
  let listings = 0;
  const at = new Date().toISOString();
  // The first listing holds one intent, as a pulse leaves it; every later one is empty.
  const listed = {
    ...bindings(),
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const { pathname } = new URL(new Request(input as string, init).url);
          if (pathname === '/internal/platform-requests' && listings++ === 0) {
            return Response.json({ requests: [{ id: ulid(), kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'skipped', at }] }, requestedBy: { system: 'scope-sweeper' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at, settledAt: null }], next: null, pending: 1 });
          }
          if (pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
          return (bindings().DISPATCH.get() as { fetch: (i: string | Request, n?: RequestInit) => Promise<Response> }).fetch(input, init);
        },
      }),
    },
  };
  await pass(listed);
  const rows = (await rowsOf(PLATFORM_SWEEP_ACTOR)).filter((r) => r.method === ACCESS_SUMMARY_METHOD && !before.has(r.id));
  expect(rows).toHaveLength(1);
  expect(paramsOf(rows[0]!).reads.getTenant).toBe(1);
});

it('writes the row of a pass that died, once it can no longer be running, and says it is unfinished', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const summaries = async () => (await rowsOf(PLATFORM_SWEEP_ACTOR)).filter((r) => r.method === ACCESS_SUMMARY_METHOD).map(paramsOf);
  const already = (await summaries()).length;
  // A pass stopped inside its first drain call: nothing after it runs, its `finally` included.
  let stopped!: () => void;
  const reached = new Promise<void>((r) => { stopped = r; });
  let resume!: () => void;
  const held = new Promise<void>((r) => { resume = r; });
  const dying = pass(bindings(async () => { stopped(); await held; }));
  await reached;

  const change = (edit: (k: KeptAccessSummary) => KeptAccessSummary) =>
    runInDurableObject(claims(), async (_i, state) => {
      const kept = await state.storage.list<KeptAccessSummary>({ prefix: PASS_SUMMARY_PREFIX });
      for (const [key, k] of kept) await state.storage.put(key, edit(k));
      await state.storage.delete(SCHEDULED_PASS_OBJECT); // the claim has run out
      return [...kept.values()];
    });
  expect(await change((k) => k)).toHaveLength(1);

  // It may still be running, so the next pass leaves it.
  await pass(bindings());
  expect(await summaries()).toHaveLength(already + 1);

  const since = new Date(Date.now() - PASS_SUMMARY_DEAD_MS).toISOString();
  await change((k) => ({ ...k, since }));
  await pass(bindings());
  const now = await summaries();
  expect(now).toHaveLength(already + 3);
  expect(now.filter((s) => s.unfinished)).toHaveLength(1);
  expect(await change((k) => k)).toEqual([]);

  resume();
  await dying;
});
