/**
 * The idle day's clock and world, shared by the scope as one object (`idle-day.test.ts`) and as a facet
 * (`facet-day.test.ts`), so the two are counted the same way. What is counted, and what is not, is in
 * `idle-day.test.ts`.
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
import { expect, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { WIRE_ENVELOPE_HEADER } from '@substrat-run/contracts/wire-signing';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import deployBindings from '../../wrangler.deploy.json?raw';
import wranglerSource from '../../wrangler.jsonc?raw';
import { Meter, type Tally } from './meter.js';
import * as main from './worker.js';
import worker, { app, appEnvOf, IDLE_APP, track, world, type ScopeForm } from './worker.js';

export interface Budget {
  objects: Record<string, Tally>;
  calls: Record<string, number>;
  /** Judged only where it is given (`facet-day.test.ts`). */
  requests?: Record<string, number>;
}

/** The one install of the world. */
export interface Installed {
  tenant: TenantId;
  scope: ScopeId;
  owner: PrincipalId;
}

/** The app's one object for all its scopes' rewind holds (`SWITCH_HOLDS_NAME`), of the scope's own class. */
const SWITCH_HOLDS = 'app switch holds';

/** The classes this world has objects of, under the name the table gives them. A class not here keeps its own. */
const NAMES: Record<string, string> = {
  ControlPlaneDO: 'directory',
  DirectoryRegistryDO: 'directory: registry',
  TenantDirectoryDO: 'directory: tenant object',
  AppInstallIndexDO: 'directory: install index',
  IdleScopeDO: 'app scope',
  IdleSupervisedScopeDO: 'app supervisor',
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

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Far ahead of the real clock, so no alarm fires by itself. */
export const MIDNIGHT = Date.parse('2031-03-04T00:00:00.000Z');
/** The install's own work is done in the hour before the first counted one. */
export const INSTALLED = MIDNIGHT - HOUR;
/** Where each counted hour starts: the routine, then the once-a-day work. */
export const COUNTED = [MIDNIGHT, INSTALLED + DAY];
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
  ['IdleSupervisedScopeDO', 'APP_SCOPE_SUPERVISED'],
  ['IdleSweeperDO', 'APP_SWEEPER'],
]);

export const meter = new Meter();
export const bindings = env as unknown as Record<string, unknown>;
const classOf = new Map<string, string>();

/** Wait for what was started and not awaited. */
export async function settle(): Promise<void> {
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
    // A facet goes from memory with its supervisor. The test runtime's eviction leaves it loaded, so it is ended first.
    if (owner === 'app supervisor') {
      await runInDurableObject(stubOf(owner, id), (_i, state) =>
        (state as unknown as { facets: { abort(name: string, reason: unknown): void } }).facets.abort('scope', new Error('idle day: evicted')),
      );
    }
    try {
      await evictDurableObject(stubOf(owner, id));
    } catch (err) {
      if (!String(err).includes('not currently running')) throw err;
    }
  }
}

let lastInstant = 0;
let keepScript = false;
/**
 * The app's script isolate goes with its objects: what it learnt is gone, among it which scopes a facet serves
 * (`servingScopeStub` keeps that by the namespace object it was given), so it asks the object form's object again.
 * The dearer of two cases: Cloudflare may keep an isolate for longer (`keepScript`).
 */
function startScript(): void {
  const real = bindings.APP_SCOPE_SUPERVISED as DurableObjectNamespace;
  const held = { idFromName: (name: string) => real.idFromName(name), get: (id: DurableObjectId) => real.get(id) } as DurableObjectNamespace;
  world.supervised = () => held;
}

/** Something a person does at a time of the hour. */
export interface Use {
  at: number;
  act: () => Promise<unknown>;
}

/** Run every cron tick and alarm from `from` up to `until`, and each of `uses` at its time, one instant at a time. */
export async function run(from: number, until: number, uses: readonly Use[] = []): Promise<void> {
  const waiting = [...uses];
  for (let cursor = from; ; ) {
    const tick = Math.min(...crons.map((c) => Math.ceil(cursor / c.everyMs) * c.everyMs));
    const alarm = Math.min(...[...meter.pendingAlarms.values()].map((a) => a.at));
    const at = Math.max(cursor, Math.min(tick, alarm, waiting[0]?.at ?? Infinity));
    if (at >= until) return;
    vi.setSystemTime(at);
    await evictIdle(at);
    if (!keepScript && at - lastInstant >= IDLE_EVICT_MS) startScript();
    lastInstant = at;
    while (waiting[0] && waiting[0].at <= at) {
      await waiting.shift()!.act();
      await settle();
    }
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

/** The platform and the one installed app, its scope in `form`, an hour before the first counted hour. */
export async function install(form: ScopeForm, opts: { keepScript?: boolean } = {}): Promise<Installed> {
  keepScript = opts.keepScript === true;
  world.form = form;
  startScript();
  const directory = () => (bindings.CONTROL_PLANE as DurableObjectNamespace).get((bindings.CONTROL_PLANE as DurableObjectNamespace).idFromName('control-plane'));

  const exported = Object.entries(main as Record<string, unknown>).filter(
    (e): e is [string, { prototype: object }] => typeof e[1] === 'function' && (e[1] as { prototype?: unknown }).prototype instanceof DurableObject,
  );
  const nameOf = new Map<unknown, string>(exported.map(([cls, value]) => [value, NAMES[cls] ?? cls]));
  for (const [cls, value] of exported) {
    classOf.set(NAMES[cls] ?? cls, cls);
    meter.patchClass(value, (constructor, id) => {
      const name = nameOf.get(constructor)!;
      return name === 'app scope' && !scopeId.safeParse(id.name).success ? SWITCH_HOLDS : name;
    }, DurableObject.prototype);
  }
  classOf.set(SWITCH_HOLDS, 'IdleScopeDO');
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
        // The platform's entry, which a deployed app has in front of it, hands the app its own value on a signed call.
        if (request.headers.has(WIRE_ENVELOPE_HEADER)) request.headers.set(PLATFORM_SECRET_HEADER, bindings.PLATFORM_SECRET as string);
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
  world.facet = (supervisor, { statements, calls }) => {
    meter.add('app facet', supervisor, statements);
    for (const name of calls) meter.call(name);
  };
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
  const owner = principalId.parse(ulid());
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
      body: JSON.stringify({ tenantId: tenant, scopeId: scope, owner }),
    }),
    appEnvOf(bindings),
    createExecutionContext(),
  );
  expect(provisioned.status, await provisioned.clone().text()).toBe(201);
  await settle();
  return { tenant, scope, owner };
}

/** Put the clock, the bindings and the storages back. */
export function endDays(): void {
  meter.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

/** Every number over its budget, and every one under it, by name. */
export function judge(budget: Budget) {
  const { objects, calls } = meter;
  const over: string[] = [];
  const under: string[] = [];
  const one = (name: string, actual: number, most: number) => {
    if (actual > most) over.push(`${name}: ${actual}, budget ${most}`);
    if (actual < most) under.push(`${name}: ${most} → ${actual}`);
  };
  for (const owner of new Set([...Object.keys(budget.objects), ...objects.keys()])) {
    const actual = objects.get(owner);
    const most = budget.objects[owner];
    for (const column of ['read', 'written', 'alarms', 'wakes'] as const) {
      one(`${owner}, ${column}`, actual?.[column] ?? 0, most?.[column] ?? 0);
    }
  }
  for (const name of new Set([...Object.keys(budget.calls), ...calls.keys()])) one(name, calls.get(name) ?? 0, budget.calls[name] ?? 0);
  if (budget.requests) {
    for (const owner of new Set([...Object.keys(budget.requests), ...meter.requests.keys()])) {
      one(`${owner}, requests`, meter.requests.get(owner) ?? 0, budget.requests[owner] ?? 0);
    }
  }
  return { over, under };
}

/** The statements behind a number that grew, most rows first. */
export function behind(over: string[]): string {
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

/** Everything counted since the last `clear`, by name. */
export function measured() {
  const sorted = <V>(map: Map<string, V>) => Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
  return { objects: sorted(meter.objects), calls: sorted(meter.calls), requests: sorted(meter.requests) };
}
