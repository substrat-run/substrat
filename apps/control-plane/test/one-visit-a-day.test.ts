import { env } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { readScopeVisits } from '@substrat-run/control-plane-api';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import { SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (#3540): how often the scheduled pass calls ONE idle scope in a day, counted through the real scheduled handler at
 * each of its 96 times. The scope's lake is its broker's and its version carries the push mark, so both nets can leave it.
 * Counted: every call into its deployment, and every kick of its drain object, whose run reads the scope. The gauge reads
 * in the pass here (no due-work object bound), so its calls are in the count; hosted, the tenant's alarm makes them
 * moments later. With both settings unset the count is what main did before one visit a day.
 */
const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const app = `acme/one-visit-${tenant.toLowerCase().slice(-10)}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PRUNE_HOUR = 9;
/** Midnight, some days ahead of the real clock: no alarm of a real object runs by itself. */
const FIRST_DAY = Math.ceil(Date.now() / DAY) * DAY + 2 * DAY;
let scope = scopeId.parse(ulid());
while (outboxPruneHour(scope) !== PRUNE_HOUR) scope = scopeId.parse(ulid());
const hostOf = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIRST_DAY - DAY);
  await warmControlPlane(env.CONTROL_PLANE);
  const host = hostOf();
  const versionId = ulid();
  await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
  await host.admin.registerVertical(staff, { slug: app, name: app, source: 'cli', ownerTenant: tenant });
  await host.admin.publishVersion(staff, {
    id: versionId, verticalSlug: app, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`, permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `one-visit-${versionId.toLowerCase()}`,
    manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true, platformLakePruneHandOff: true, platformLakePruneJudged: true }),
  });
  await host.admin.setVerticalServing(staff, app, { versionId, ref: 'one-visit', doClasses: [], migrationTag: 'v1' });
  await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: app });
  await host.admin.activateScope(staff, tenant, scope);
});
afterEach(() => void vi.restoreAllMocks());
afterAll(() => void vi.useRealTimers());

/** The passes at `times`; what each called in the scope, by path (`kick` for its drain object). */
async function passes(times: readonly number[], settings: Record<string, unknown>) {
  const calls: { at: number; path: string }[] = [];
  const real = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
  const passObject = real.idFromName(SCHEDULED_PASS_OBJECT);
  const b = {
    ...env,
    DIRECTORY_BACKUPS: undefined,
    TENANT_DUE_WORK: undefined,
    WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
    SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
    DELIVERY_BROKER_LAKE: `${tenant}:${app}`,
    ...settings,
    PLATFORM_DRAIN_KICK: {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => (id.equals(passObject) ? real.get(id) : { kick: async () => (calls.push({ at: Date.now(), path: 'kick' }), 'ran'), scopeWokeAt: async () => null }),
    },
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          const path = pathname.replace('/internal/', '');
          calls.push({ at: Date.now(), path });
          if (path === 'platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
          if (path === 'undrained-events') return Response.json([]);
          if (path === 'scope-object-id') return Response.json({ objectId: 'a'.repeat(64) });
          if (path === 'lifecycle') return Response.json({ applied: true, changed: false, lifecycle: ((await request.json()) as { lifecycle: unknown }).lifecycle, tenantRecorded: true });
          if (path === 'database-size') return Response.json({ bytes: 4096 });
          if (path === 'prune-drained') {
            const body = (await request.json()) as Record<string, unknown>;
            return Response.json(body.handOff ? { pruned: 0, handedOver: true } : { pruned: 0, ...(body.alarmCompare ? { alarm: { state: 'ran' } } : {}) });
          }
          return new Response('not here', { status: 404 });
        },
      }),
    },
  };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const time of times) {
    vi.setSystemTime(time);
    await worker.scheduled({ scheduledTime: time } as ScheduledController, b as never);
  }
  const byPath: Record<string, number> = {};
  for (const c of calls) byPath[c.path] = (byPath[c.path] ?? 0) + 1;
  return { byPath, visits: new Set(calls.map((c) => c.at)).size, at: [...new Set(calls.map((c) => c.at))] };
}
const LAKE = { LAKE_PASS_NET: `on:${app}`, LAKE_PASS_NET_COMPARED_SINCE: new Date(FIRST_DAY - 20 * DAY).toISOString().slice(0, 10) };
const INTENTS = { INTENT_DRAIN_NET: `on:${app}` };
const BOTH = { ...INTENTS, ...LAKE };
const at = (day: number, hour: number, minute = 0) => FIRST_DAY + day * DAY + hour * HOUR + minute * MINUTE;
/** The passes of one day where the count can change: its first and last, the scope's own hour, and the ones on each side of it. */
const around = (day: number) => [at(day, 0), at(day, 8, 45), at(day, 9), at(day, 9, 15), at(day, 9, 30), at(day, 9, 45), at(day, 10), at(day, 23, 45)];
const GAUGE = { 'database-size': 1, 'attachment-size': 1 };
/** What each setting calls in the scope, where every one of `n` passes calls what the nets do not leave out. */
const expected = (n: number) => ({
  neither: { visits: n, byPath: { kick: n, 'prune-drained': n, 'platform-requests': n, ...GAUGE } },
  intents: { visits: n, byPath: { kick: n, 'prune-drained': n, 'platform-requests': 1, ...GAUGE } },
  lake: { visits: n, byPath: { kick: 1, 'prune-drained': 1, 'platform-requests': n, ...GAUGE } },
  both: { visits: 1, byPath: { kick: 1, 'prune-drained': 1, 'platform-requests': 1, ...GAUGE } },
});
/** Every pass takes a slot of its own, later than the last one's: each case has days of its own. */
let day = 0;
const settled = async (settings: Record<string, unknown>) => {
  await passes([at(day, 9)], settings);
  return ++day;
};

// About 20 real passes: near the 2 s budget, and the two counts are the change's whole claim.
it('unset, calls an idle scope on every pass as before; with both nets on, calls it on one pass a day', async () => {
  for (const [name, settings] of [['neither', {}], ['both', BOTH]] as const) {
    const today = await settled(settings);
    const { visits, byPath, at: when } = await passes(around(today), settings);
    expect({ visits, byPath }, name).toEqual(expected(8)[name]);
    if (name === 'both') expect(when).toEqual([at(today, 9)]);
    day = today + 1;
  }
}, 30_000);

it('a scope whose hour had no pass is late for staff from the 30th hour, and no longer once its next hour visited it', async () => {
  const today = await settled(BOTH);
  const late = async (now: number) => (await readScopeVisits(hostOf().admin, staff, now))!.named.filter((n) => n.scopeId === scope).map((n) => n.why);
  // No pass in its hour today. The next one looks at it once, and its canary waits for tomorrow's hour.
  const { byPath } = await passes([at(today, 8, 45), at(today, 10), at(today, 10, 15)], BOTH);
  expect(byPath).toEqual({ kick: 1, 'prune-drained': 1 });
  expect(await late(at(today, 14, 59))).toEqual([]);
  expect(await late(at(today, 15, 1))).toEqual(['not-tried']);
  expect((await passes([at(today + 1, 9)], BOTH)).byPath).toMatchObject({ 'platform-requests': 1, 'database-size': 1 });
  expect(await late(at(today + 1, 9, 1))).toEqual([]);
  day = today + 2;
}, 30_000);

/**
 * The whole day of 96 passes, each setting; about 15 s a setting, so not in the gate:
 * `SUBSTRAT_PROBE_IDLE_SCOPE_DAY=1 vitest run test/one-visit-a-day.test.ts`.
 */
declare const __PROBE_IDLE_SCOPE_DAY__: boolean;
it.skipIf(!__PROBE_IDLE_SCOPE_DAY__).each([['neither', {}], ['intents', INTENTS], ['lake', LAKE], ['both', BOTH]] as const)('probe: a day of 96 passes, nets on: %s', async (name, settings) => {
  const today = await settled(settings);
  const { visits, byPath } = await passes(Array.from({ length: 96 }, (_, i) => at(today, 0) + i * 15 * MINUTE), settings);
  day = today + 1;
  expect({ visits, byPath }).toEqual(expected(96)[name]);
}, 120_000);
