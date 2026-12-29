/**
 * D-79: a tenant at rest costs storage only, held as numbers. An app nobody uses, on the code as it is:
 * both of the control plane's crons at every tick `wrangler.jsonc` gives them, every alarm any object sets,
 * and the app's own sweeper and scope. An object that belongs to one tenant, app or scope is evicted once
 * idle, so its next wake pays its constructor. The clock is faked and nothing is timed: every number is a
 * count.
 *
 * `BUDGET` is what it costs today. A change that makes any number larger fails here. A smaller one passes
 * and prints what to lower.
 *
 * To lower a budget, in the change that made the number smaller: `pnpm build`, then
 * `pnpm --filter @substrat-run/control-plane exec vitest run -c vitest.idle-day.config.ts`. The output
 * lists each smaller number as `name: budget → measured` (in CI it is also a warning on the run). Write the
 * measured number into `BUDGET`. A missing entry counts as 0, so delete a call that reached 0, and an
 * object whose four numbers all did. Lower it after merging main, so the number holds both changes.
 *
 * Counted: two hours, not a day (`COUNTED`). The hour after the install has the routine, and the clock
 * jumps to the hour a day after the install, when the once-a-day work is due. Nothing is multiplied: a
 * number is what those two hours did. The window was chosen by counting a whole day hour by hour, where
 * the other hours repeated the routine. A scope prunes its outbox at an hour of the day hashed from its id,
 * so the id is fixed to one that prunes in the second hour (`SCOPE_ID`). Not seen with two hours: work tied
 * to another hour of the day; the directory's routine counts moving by a few per cent over its first hours;
 * and the daily pass has two hours of history to work through here, not a day's.
 *
 * Switches: production's, as its deploy configuration states them. The control plane gets the top-level
 * `vars` of `wrangler.jsonc` (workerd reads the file) and the pipelines of `wrangler.deploy.json`. A switch
 * those leave out is off, among them the ones only `env.test` turns on, and so is one set as a secret. The
 * app gets what an upload binds on every script: `SUBSTRAT_PURGE_DUE=event`, `SUBSTRAT_CADENCE_DUE=alarm`,
 * the supplied sweeper and the drain prompt; no `SUBSTRAT_READ_SIGNALS`.
 *
 * Not measured (D-79). Local workerd has no figure for duration, CPU, memory, stored bytes, the edge, what
 * a binding costs behind a call, or the rows a D1 statement reads. This suite leaves out the number of
 * requests between Durable Objects, the start of the shared platform objects (`SHARED`), a delivery broker
 * (the app sends and receives no events and none is supplied), and whatever runs only with a production
 * secret. Eviction is its assumption too: it drops an object after the idle time Cloudflare documents, which
 * workerd does not do on a faked clock. The app's entry is a stand-in (`worker.ts`): of
 * `tools/platform-entry-emit.mts` it follows the sweeper's interval and option names, so another change to
 * that emitter is not seen. The meter does not count `getAlarm` or `deleteAll`.
 */
import {
  createExecutionContext,
  env,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { DurableObject } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import deployBindings from '../../wrangler.deploy.json?raw';
import wranglerSource from '../../wrangler.jsonc?raw';
import { Meter, type Tally } from './meter.js';
import * as main from './worker.js';
import worker, { app, appEnvOf, IDLE_APP, suppliedSweeper, track, world } from './worker.js';

/**
 * The two counted hours, per Durable Object class and per call that leaves the platform's own code.
 * `read`/`written` are rows, `alarms` alarms fired, `wakes` instants in which an object did anything.
 * A fleet of one tenant, one app and one scope; the platform's own fixed work is in these numbers too.
 */
const BUDGET: { objects: Record<string, Tally>; calls: Record<string, number> } = {
  objects: {
    'app scope':       { read:   4362, written:  202, alarms: 13, wakes: 137 },
    'app sweeper':     { read:    144, written:   84, alarms: 60, wakes:  60 },
    'directory':       { read: 53_990, written: 1026, alarms:  0, wakes:  17 },
    'drain kick':      { read:    124, written:  172, alarms: 24, wakes:  64 },
    'due index':       { read:     61, written:   27, alarms:  0, wakes:   9 },
    'tenant due work': { read:     11, written:    9, alarms:  1, wakes:   2 },
  },
  calls: {
    'cron */15 * * * *': 8,
    'cron */3 * * * *': 40,
    'platform to app: GET /internal/attachment-size': 1,
    'platform to app: GET /internal/database-size': 1,
    'platform to app: GET /internal/platform-requests': 32,
    'platform to app: GET /internal/undrained-events': 8,
    'platform to app: POST /internal/platform-requests/route-due': 12,
    'platform to app: POST /internal/platform-requests/settle': 13,
    'platform to app: POST /internal/prune-drained': 8,
    'app to platform: drain prompt': 12,
    'app schedule idle/daily': 1,
    'AUTH_DB.all': 40,
    'DIRECTORY_BACKUPS.get': 1,
    'DIRECTORY_BACKUPS.list': 10,
    'DIRECTORY_BACKUPS.put': 11,
    'DIRECTORY_LAKE_STREAM.send': 8,
    'SCOPE_BACKUPS.list': 8,
    'REVIEW_SOURCES.list': 8,
    'PLATFORM_OBJECT_WORK.writeDataPoint': 248,
  },
};

/** The classes this world has objects of, under the name the table gives them. A class not here keeps its own. */
const NAMES: Record<string, string> = {
  ControlPlaneDO: 'directory',
  DirectoryRegistryDO: 'directory: registry',
  TenantDirectoryDO: 'directory: tenant object',
  AppInstallIndexDO: 'directory: install index',
  IdleScopeDO: 'app scope',
  IdleSweeperDO: 'app sweeper',
  PlatformDrainKickDO: 'drain kick',
  TenantDueIndexDO: 'due index',
  TenantDueWorkDO: 'tenant due work',
};

/**
 * The platform's objects every tenant shares. In a fleet others keep them in memory, so their start is no
 * tenant's cost and they stay loaded here. Every other object, one per tenant, app or scope, is evicted
 * once idle, and pays its constructor again. A class not named here is treated as one of those.
 */
const SHARED = new Set(['directory', 'directory: registry', 'due index']);
/** How long workerd leaves an idle object that can hibernate before it drops it from memory. */
const IDLE_EVICT_MS = 10_000;

declare const __AUTH_DDL__: string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Far ahead of the real clock, so no alarm fires by itself. */
const MIDNIGHT = Date.parse('2031-03-04T00:00:00.000Z');
/** The install's own work is done in the hour before the first counted one. */
const INSTALLED = MIDNIGHT - HOUR;
/** Where each counted hour starts: the routine, then the once-a-day work. */
const COUNTED = [MIDNIGHT, INSTALLED + DAY];
/** Not drawn: its outbox prune hour is 23, the second counted hour, so every run holds the same prune. */
const SCOPE_ID = '01J0000000000000000000001V';

const crons = (() => {
  const list = /"triggers":\s*\{\s*"crons":\s*\[([^\]]*)\]/.exec(wranglerSource);
  if (!list) throw new Error('idle day: no crons in wrangler.jsonc');
  return [...list[1]!.matchAll(/"([^"]+)"/g)].map(([, cron]) => {
    const step = /^\*\/(\d+) \* \* \* \*$/.exec(cron!);
    if (!step) throw new Error(`idle day: teach the suite the cron '${cron}'`);
    return { cron: cron!, everyMs: Number(step[1]) * MINUTE };
  });
})();

/** Binding name → class, for every Durable Object the world binds: what an alarm is fired through. */
const bindingOf = new Map<string, string>([
  ...[...wranglerSource.matchAll(/\{\s*"name":\s*"([A-Z_]+)",\s*"class_name":\s*"(\w+)"/g)].map((m) => [m[2]!, m[1]!] as const),
  ['IdleScopeDO', 'APP_SCOPE'],
  ['IdleSweeperDO', 'APP_SWEEPER'],
]);

const meter = new Meter();
const bindings = env as unknown as Record<string, unknown>;
const classOf = new Map<string, string>();

/** Wait for what was started and not awaited. */
async function settle(): Promise<void> {
  do {
    await Promise.all(world.pending.splice(0));
    await scheduler.wait(0);
  } while (world.pending.length > 0);
  meter.settle();
}

function stubOf(owner: string, id: DurableObjectId): DurableObjectStub {
  const binding = bindingOf.get(classOf.get(owner)!);
  if (!binding) throw new Error(`idle day: no binding known for the class behind '${owner}'`);
  return (bindings[binding] as DurableObjectNamespace).get(id);
}

/** Drop from memory what has been idle long enough by `at`. */
async function evictIdle(at: number): Promise<void> {
  for (const [key, { owner, id, at: last }] of meter.live) {
    if (SHARED.has(owner) || at - last < IDLE_EVICT_MS) continue;
    meter.live.delete(key);
    try {
      await evictDurableObject(stubOf(owner, id));
    } catch (err) {
      if (!String(err).includes('not currently running')) throw err;
    }
  }
}

/** Run every cron tick and alarm from `from` up to `until`, one instant at a time. */
async function run(from: number, until: number): Promise<void> {
  for (let cursor = from; ; ) {
    const tick = Math.min(...crons.map((c) => Math.ceil(cursor / c.everyMs) * c.everyMs));
    const alarm = Math.min(...[...meter.pendingAlarms.values()].map((a) => a.at));
    const at = Math.max(cursor, Math.min(tick, alarm));
    if (at >= until) return;
    vi.setSystemTime(at);
    await evictIdle(at);
    if (at === tick) {
      for (const { cron, everyMs } of crons) {
        if (at % everyMs !== 0) continue;
        meter.call(`cron ${cron}`);
        const ctx = createExecutionContext();
        await worker.scheduled({ cron, scheduledTime: at } as ScheduledController, env as never, ctx);
        await waitOnExecutionContext(ctx);
        await settle();
      }
    }
    for (let round = 0; ; round++) {
      await settle();
      const due = [...meter.pendingAlarms].filter(([, a]) => a.at <= at);
      if (due.length === 0) break;
      if (round === 20) throw new Error(`idle day: an alarm keeps re-arming for now: ${due.map(([key]) => key).join(', ')}`);
      for (const [key, { owner, id }] of due) {
        meter.firing(key, owner);
        if (!(await runDurableObjectAlarm(stubOf(owner, id)))) throw new Error(`idle day: ${owner}'s alarm was gone before it was run`);
      }
    }
    meter.endInstant();
    cursor = at + 1;
  }
}

beforeAll(async () => {
  const directory = () => (bindings.CONTROL_PLANE as DurableObjectNamespace).get((bindings.CONTROL_PLANE as DurableObjectNamespace).idFromName('control-plane'));

  const exported = Object.entries(main as Record<string, unknown>).filter(
    (e): e is [string, { prototype: object }] => typeof e[1] === 'function' && (e[1] as { prototype?: unknown }).prototype instanceof DurableObject,
  );
  const nameOf = new Map<unknown, string>(exported.map(([cls, value]) => [value, NAMES[cls] ?? cls]));
  for (const [cls, value] of exported) {
    classOf.set(NAMES[cls] ?? cls, cls);
    meter.patchClass(value, (constructor) => nameOf.get(constructor)!, DurableObject.prototype);
  }
  await runInDurableObject(directory(), (_i, state) => meter.patchStorage(state.storage));

  // Every binding that leaves the isolate is counted, the pipelines a production deploy adds among them.
  for (const { binding } of (JSON.parse(deployBindings) as { pipelines: { binding: string }[] }).pipelines) {
    bindings[binding] = { send: async () => {} };
  }
  for (const [name, value] of Object.entries(bindings)) {
    if (name.startsWith('__') || name === 'DISPATCH' || typeof value !== 'object' || value === null) continue;
    if ((value as object).constructor?.name === 'DurableObjectNamespace') continue;
    bindings[name] = meter.binding(name, value as object);
  }
  // The platform reaches the app as it does in production: by name, through dispatch, over HTTP.
  bindings.DISPATCH = {
    get: () => ({
      fetch: (input: string | Request, init?: RequestInit) => {
        const request = new Request(input as string, init);
        const path = new URL(request.url).pathname.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>');
        meter.call(`platform to app: ${request.method} ${path}`);
        const ctx = createExecutionContext();
        return track(
          (async () => {
            const answer = await app.fetch(request, appEnvOf(bindings), ctx);
            await waitOnExecutionContext(ctx);
            return answer;
          })(),
        );
      },
    }),
  };
  world.call = (name) => meter.call(name);
  vi.stubGlobal('fetch', async (input: string | Request) => {
    meter.call(`fetch ${new URL(input instanceof Request ? input.url : input).host}`);
    return new Response('idle day: nothing answers', { status: 503 });
  });

  const d1 = bindings.AUTH_DB as D1Database;
  const statements = __AUTH_DDL__.replace(/--.*$/gm, '').split(';').filter((sql) => sql.trim());
  await d1.batch(statements.map((sql) => d1.prepare(sql)));

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(INSTALLED);

  const staff = platformActorId.parse(ulid());
  const host = new CloudflareScopeHost({
    scope: bindings.SCOPE as DurableObjectNamespace,
    controlPlane: bindings.CONTROL_PLANE as DurableObjectNamespace,
  });
  const tenant = tenantId.parse(ulid());
  const scope = scopeId.parse(SCOPE_ID);
  expect(outboxPruneHour(scope), 'the prune runs in a counted hour').toBe(new Date(COUNTED[1]!).getUTCHours());
  const version = ulid();
  await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
  await host.admin.registerVertical(staff, { slug: IDLE_APP, name: 'Idle', source: 'cli', ownerTenant: tenant });
  await host.admin.publishVersion(staff, {
    id: version, verticalSlug: IDLE_APP, version: `1.0.${version.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
    migrationDigest: 'g', deploymentRef: 'idle-v1', manifestJson: JSON.stringify({}),
  });
  await host.admin.setVerticalServing(staff, IDLE_APP, { versionId: version, ref: 'idle-serving', doClasses: [], migrationTag: 'v1' });
  await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: IDLE_APP });
  await host.admin.activateScope(staff, tenant, scope);
  await host.admin.bindHostname(staff, { hostname: 'idle.substrat.run', tenantId: tenant, scopeId: scope, surface: 'default', region: 'eu', canonical: true });
  const provisioned = await app.fetch(
    new Request('https://idle/internal/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: bindings.PLATFORM_SECRET as string },
      body: JSON.stringify({ tenantId: tenant, scopeId: scope, owner: principalId.parse(ulid()) }),
    }),
    appEnvOf(bindings),
    createExecutionContext(),
  );
  expect(provisioned.status, await provisioned.clone().text()).toBe(201);
  await settle();
}, 120_000);

afterAll(() => {
  meter.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every number over its budget, and every one under it, by name. */
function judge(objects: Map<string, Tally>, calls: Map<string, number>) {
  const over: string[] = [];
  const under: string[] = [];
  const one = (name: string, actual: number, budget: number) => {
    if (actual > budget) over.push(`${name}: ${actual}, budget ${budget}`);
    if (actual < budget) under.push(`${name}: ${budget} → ${actual}`);
  };
  for (const owner of new Set([...Object.keys(BUDGET.objects), ...objects.keys()])) {
    const actual = objects.get(owner);
    const budget = BUDGET.objects[owner];
    for (const column of ['read', 'written', 'alarms', 'wakes'] as const) {
      one(`${owner}, ${column}`, actual?.[column] ?? 0, budget?.[column] ?? 0);
    }
  }
  for (const name of new Set([...Object.keys(BUDGET.calls), ...calls.keys()])) one(name, calls.get(name) ?? 0, BUDGET.calls[name] ?? 0);
  return { over, under };
}

/** The statements behind a number that grew, most rows first. */
function behind(over: string[]): string {
  return [...new Set(over.map((line) => line.split(',')[0]!))]
    .flatMap((owner) =>
      [...meter.statements]
        .filter(([key]) => key.startsWith(`${owner}: `))
        .sort(([, a], [, b]) => b.read + b.written - (a.read + a.written))
        .slice(0, 8)
        .map(([key, rows]) => `${rows.read}r ${rows.written}w  ${key.slice(0, 180)}`),
    )
    .join('\n');
}

// Three hours of ticks are run one instant at a time, so this is over the two seconds a workerd test is
// allowed. The counts do not depend on how long it takes.
describe('an app nobody uses (D-79)', () => {
  it('reads, writes, wakes and calls no more than its budget', async ({ annotate }) => {
    // The supplied sweeper is built with these options; a new one there has to be mirrored in this world.
    expect(suppliedSweeper.options).toEqual(['intervalMs', 'scriptPulse', 'sleepToNet', 'versionId']);
    const quiet = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'info')];
    for (const spy of quiet) spy.mockImplementation(() => {});

    await run(INSTALLED, MIDNIGHT);
    meter.counting = true;
    meter.statements.clear();
    for (const from of COUNTED) await run(from, from + HOUR);
    meter.counting = false;
    for (const spy of quiet) spy.mockRestore();

    // Both hours happened, the daily work among them: a meter that counts nothing would be under every budget.
    expect(meter.calls.get('app schedule idle/daily')).toBe(1);
    for (const owner of ['app scope', 'directory']) expect(meter.objects.get(owner)?.read ?? 0, owner).toBeGreaterThan(0);

    const sorted = <V>(map: Map<string, V>) => Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
    const measured = { objects: sorted(meter.objects), calls: sorted(meter.calls) };
    console.log(`idle day: ${JSON.stringify(measured, null, 2)}`);
    const { over, under } = judge(meter.objects, meter.calls);
    if (under.length > 0) {
      const ask = `The idle app costs less than its budget. Lower BUDGET in apps/control-plane/test/idle-day/idle-day.test.ts:\n${under.join('\n')}`;
      console.log(ask);
      await annotate(ask, 'warning');
    }
    expect(
      over,
      `An app nobody uses got more expensive. D-79: a change that adds a cost at rest says so in its PR, with the cost at 100,000 tenants, and needs the owner's approval before BUDGET is raised.\n${over.join('\n')}\n\n${behind(over)}`,
    ).toEqual([]);
  }, 180_000);
});
