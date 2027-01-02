/**
 * A held scope's own wake is answered `pass` (not yours now), so it stops asking, and its drain object owns
 * what waits in it: it runs when the scope, or its tenant, is brought back, and comes back for what fails then.
 * Each case runs both sides on one clock: the scope's look (`runWake`) and its drain object's alarm.
 */
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { kickControlPlane, runWake, wakeAfterCommit, wakeDueAt, type ScopeWakeState } from '../../../packages/adapter-cloudflare/dist/scope-wake.js';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { DRAIN_KICK_LATER_TRY_MS, KICK_LATER_TRY } from '../src/constants.js';
import { BROKER_KICK } from '../src/delivery-broker-switch.js';
import { RETURNED_KICK } from '../src/scope-wake.js';
import worker, { PlatformDrainKickDO, drainScopeAnswer, hostFor, kickPlatformDrain } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const staff = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
let slug = '';

/** The scope's side: its pending request, its wake, and when each side acted (ms since the case began). */
let request: Record<string, unknown> | undefined;
let wake: ScopeWakeState | null = null;
let failures = 0;
/** What the scope's store answers the list while a move holds it, and how often it was asked then. */
let refusal: { status: number; reason: string } | undefined;
let refused = 0;
let began = 0;
/** What the next kicks meet in place of their drain object, each once. */
const lostTo: Error[] = [];
let stubs = 0;
let taken = 0;
/** What each kick asked for, a lost one included. */
const wanted: unknown[] = [];
const warned: unknown[][] = [];
const asks: number[] = [];
const tries: number[] = [];
/** When each drain object's alarm is set for, held here so that the case's clock fires it. */
const alarms = new Map<string, number>();

/** One call into a scope's drain object, its alarm taken off the runtime's clock and onto the case's. */
async function inObject<T>(name: string, call: (object: PlatformDrainKickDO) => Promise<T>): Promise<T> {
  return runInDurableObject(drains.get(drains.idFromName(name)), async (_i, ctx) => {
    const standing = alarms.get(name);
    if (standing !== undefined) await ctx.storage.setAlarm(standing);
    const answer = await call(new PlatformDrainKickDO(ctx, bindings() as never));
    const next = await ctx.storage.getAlarm();
    await ctx.storage.deleteAlarm();
    if (next === null) alarms.delete(name);
    else alarms.set(name, next);
    return answer;
  });
}

/** The directory, out of reach for what a request's own run writes as long as `failures` says. */
const failingDirectory = {
  idFromName: (name: string) => env.CONTROL_PLANE.idFromName(name),
  get: (id: DurableObjectId) => new Proxy(env.CONTROL_PLANE.get(id), {
    get: (stub, key) => key === 'recordSweepRun' && failures > 0
      ? async () => { failures -= 1; throw new Error('the directory did not answer (test)'); }
      : (...args: unknown[]) => (Reflect.get(stub, key) as unknown as (...a: unknown[]) => unknown)(...args),
  }),
};

const bindings = (): Record<string, unknown> => ({
  ...env,
  CONTROL_PLANE: failingDirectory,
  WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
  PLATFORM_DRAIN_KICK: {
    idFromName: (name: string) => name,
    get: (name: string) => {
      stubs += 1;
      return { kick: async (...args: Parameters<PlatformDrainKickDO['kick']>) => {
        wanted.push(args[2]);
        const lost = lostTo.shift();
        if (lost) throw lost;
        const answer = await inObject(name, (o) => o.kick(...args));
        taken += 1;
        return answer;
      } };
    },
  },
  [KICK_LATER_TRY]: 50,
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    const asked = new Request(input as string, init);
    const { pathname } = new URL(asked.url);
    if (pathname === '/internal/platform-requests') {
      if (refusal) {
        refused += 1;
        return Response.json({ type: 'about:blank', title: 'x', detail: 'x', ...refusal }, { status: refusal.status, headers: { 'content-type': 'application/problem+json' } });
      }
      return Response.json({ requests: request ? [request] : [], next: null, pending: request ? 1 : 0 });
    }
    if (pathname === '/internal/platform-requests/settle') {
      tries.push(Date.now() - began);
      const outcome = (await asked.json()) as { status: string; error?: string };
      request = outcome.status === 'pending' ? { ...request, attempts: (request!.attempts as number) + 1, lastError: outcome.error } : undefined;
      return Response.json({ ok: true });
    }
    if (pathname === '/internal/platform-requests/retry') return Response.json({ moved: true });
    return new Response('not here', { status: 404 });
  } }) },
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  slug = `held-${ulid().toLowerCase()}`;
  const versionId = ulid();
  await host().admin.registerVertical(staff, { slug, name: 'Held', source: 'cli' });
  await host().admin.publishVersion(staff, { id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
  await host().admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
});
beforeEach(() => {
  for (const say of ['error', 'log'] as const) vi.spyOn(console, say).mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation((...line: unknown[]) => void warned.push(line));
  warned.length = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  began = Date.now();
  request = undefined;
  wake = null;
  failures = 0;
  lostTo.length = 0;
  stubs = 0;
  taken = 0;
  refusal = undefined;
  refused = 0;
  asks.length = 0;
  tries.length = 0;
  alarms.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function installed(activate = true): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host().admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  if (activate) await host().admin.activateScope(staff, t, s);
  return { t, s };
}

/** A commit leaves one request pending, and the scope arms its wake for it. */
function leavesARequest(t: TenantId, s: ScopeId): void {
  const at = new Date().toISOString();
  request = { id: ulid(), kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'failed', error: 'x', at }] }, requestedBy: { system: 'x' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at, settledAt: null };
  wake = wakeAfterCommit(wake, { tenantId: t, scopeId: s }, { newestIntent: request.id as string, undrainedEvents: false }, Date.now());
}

/** Both sides, each alarm in its turn, for `ms` of the case's clock. */
async function passes(t: TenantId, s: ScopeId, ms: number): Promise<void> {
  const until = Date.now() + ms;
  const name = kickCoalescerName(t, s);
  for (;;) {
    const scopeAt = wakeDueAt(wake) ?? Infinity;
    const objectAt = alarms.get(name) ?? Infinity;
    const next = Math.min(scopeAt, objectAt);
    if (next > until) break;
    vi.setSystemTime(Math.max(next, Date.now()));
    if (objectAt <= scopeAt) {
      alarms.delete(name);
      await inObject(name, (o) => o.alarm({ scheduledTime: objectAt, retryCount: 0 } as AlarmInvocationInfo));
      continue;
    }
    wake = await runWake(
      wake!,
      Date.now(),
      () => ({ newestIntent: (request?.id as string | undefined) ?? null, undrainedEvents: false, pendingIntents: request !== undefined }),
      async (body) => {
        asks.push(Date.now() - began);
        return kickControlPlane(async (b) => drainScopeAnswer(bindings() as never, b), body);
      },
    );
  }
  vi.setSystemTime(until);
}

const admin = () => hostFor(bindings() as never).admin;
const CASES = [
  // The record the ask is judged on says it, so the first answer is the last.
  ['an archived scope', 1, (t: TenantId, s: ScopeId) => admin().archiveScope(staff, t, s), (t: TenantId, s: ScopeId) => admin().unarchiveScope(staff, t, s)],
  ['a suspended scope', 1, (t: TenantId, s: ScopeId) => admin().suspendScope(staff, t, s), (t: TenantId, s: ScopeId) => admin().unsuspendScope(staff, t, s)],
  // Its scope's record says active. The first ask's drain reads the tenant, and the second ask hears it.
  ['a scope of a suspended tenant', 2, (t: TenantId) => admin().setTenantStatus(staff, t, 'suspended'), (t: TenantId) => admin().setTenantStatus(staff, t, 'active')],
] as const;

it.each(CASES)('%s with a pending request stops asking, and its return runs the request', async (_name, heard, hold, bringBack) => {
  const { t, s } = await installed();
  await hold(t, s);
  leavesARequest(t, s);
  await passes(t, s, 30 * HOUR);
  expect({ asks: asks.length, tries }).toEqual({ asks: heard, tries: [] });
  const back = Date.now() - began;
  await bringBack(t, s);
  await passes(t, s, MINUTE);
  expect({ asks: asks.length, tries: tries.length, left: request }).toEqual({ asks: heard, tries: 1, left: undefined });
  expect(tries[0]! - back).toBeLessThanOrEqual(5_000);
});

it.each(CASES)('%s whose request fails its first tries after the return gets its next looks within minutes', async (_name, heard, hold, bringBack) => {
  const { t, s } = await installed();
  await hold(t, s);
  leavesARequest(t, s);
  await passes(t, s, HOUR);
  failures = 2;
  await bringBack(t, s);
  await passes(t, s, 10 * MINUTE);
  expect({ asks: asks.length, tries: tries.length, left: request }).toEqual({ asks: heard, tries: 3, left: undefined });
  // Nothing is left, so nothing comes back.
  await passes(t, s, 2 * HOUR);
  expect({ tries: tries.length, alarms: alarms.size }).toEqual({ tries: 3, alarms: 0 });
});

it('an active scope keeps asking for a request that fails, and its drain object adds no try of its own', async () => {
  const { t, s } = await installed();
  failures = 3;
  leavesARequest(t, s);
  await passes(t, s, HOUR);
  // Two seconds after the commit, then one, two and four minutes on; the last look finds nothing.
  expect(asks.map((at) => Math.round(at / MINUTE))).toEqual([0, 1, 3, 7]);
  expect({ tries: tries.length, left: request, alarms: alarms.size }).toEqual({ tries: 4, left: undefined, alarms: 0 });
});

it('a scope still being provisioned keeps asking, since its activation kicks nothing, and its request runs after it', async () => {
  const { t, s } = await installed(false);
  leavesARequest(t, s);
  await passes(t, s, 5 * MINUTE);
  expect({ asks: asks.length, tries }).toEqual({ asks: 3, tries: [] });
  await admin().activateScope(staff, t, s);
  await passes(t, s, 5 * MINUTE);
  expect({ asks: asks.length, tries: tries.length, left: request }).toEqual({ asks: 4, tries: 1, left: undefined });
});

/** What the runtime throws for a drain object it reset under load. */
const overloaded = () => Object.assign(new Error('storage operation exceeded timeout'), { overloaded: true, durableObjectReset: true });

it('a lost kick is not tried again at once, and the line says what was asked and what runs it next', async () => {
  const { t, s } = await installed();
  lostTo.push(overloaded());
  expect(await kickPlatformDrain(bindings() as never, { tenantId: t, scopeId: s }, ['intents', BROKER_KICK])).toBe('lost');
  expect(stubs).toBe(1);
  expect(warned).toEqual([[
    expect.stringMatching(/^platform drain kick lost; what waits runs at the scope's own next ask/),
    expect.objectContaining({ scopeId: s, wants: ['intents', BROKER_KICK], reason: 'storage operation exceeded timeout' }),
  ]]);
});

it('a held scope whose kick is lost is not told to stop: it asks again, and stops once the kick is taken', async () => {
  const { t, s } = await installed();
  await admin().archiveScope(staff, t, s);
  leavesARequest(t, s);
  lostTo.push(overloaded());
  await passes(t, s, HOUR);
  expect(asks.length).toBe(2);
  await admin().unarchiveScope(staff, t, s);
  await passes(t, s, MINUTE);
  expect({ asks: asks.length, tries: tries.length, left: request }).toEqual({ asks: 2, tries: 1, left: undefined });
});

it('a return whose kick is lost is answered without waiting, and its request runs from the one later try', async () => {
  expect(DRAIN_KICK_LATER_TRY_MS).toBe(15_000);
  const { t, s } = await installed();
  await admin().archiveScope(staff, t, s);
  leavesARequest(t, s);
  await passes(t, s, HOUR);
  stubs = 0;
  taken = 0;
  wanted.length = 0;
  lostTo.push(overloaded());
  await admin().unarchiveScope(staff, t, s);
  expect({ stubs, taken }).toEqual({ stubs: 1, taken: 0 });
  await vi.waitFor(() => expect({ stubs, taken }).toEqual({ stubs: 2, taken: 1 }));
  expect(wanted).toEqual([['intents', RETURNED_KICK], ['intents', RETURNED_KICK]]);
  await passes(t, s, MINUTE);
  expect({ asks: asks.length, tries: tries.length, left: request, lost: warned.length }).toEqual({ asks: 1, tries: 1, left: undefined, lost: 1 });
});

it('a failed request staff make pending again is kicked once more later when its kick is lost', async () => {
  const { t, s } = await installed();
  lostTo.push(overloaded());
  const ctx = createExecutionContext();
  const answer = await worker.fetch(new Request(`https://cp.test/api/tenants/${t}/scopes/${s}/redrive`, {
    method: 'POST',
    headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
    body: JSON.stringify({ intentId: ulid() }),
  }), bindings() as never, ctx);
  expect(await answer.json()).toEqual({ moved: true });
  await waitOnExecutionContext(ctx);
  await vi.waitFor(() => expect({ stubs, taken }).toEqual({ stubs: 2, taken: 1 }));
});

it.each([
  // Asked for once: read then, and at each quarter of the hour.
  ['not opened for an hour', { status: 409, reason: 'scope_moved' }, HOUR, 4],
  ['still for the seconds its route changes', { status: 503, reason: 'scope_moving' }, 50_000, 2],
] as const)('a request in a store a move holds (%s) is no failed try, and runs within seconds of the ask the store then makes', async (_name, answer, ms, lists) => {
  const { t, s } = await installed();
  refusal = answer;
  leavesARequest(t, s);
  wake = null;
  await drainScopeAnswer(bindings() as never, { tenantId: t, scopeId: s, platformRequests: true });
  await passes(t, s, ms);
  expect({ refused, tries, attempts: request?.attempts }).toEqual({ refused: lists, tries: [], attempts: 0 });
  refusal = undefined;
  failures = 1;
  // As the store does when it is opened (`wakeForLoadedWork`).
  const opened = Date.now() - began;
  wake = wakeAfterCommit(null, { tenantId: t, scopeId: s }, { newestIntent: request!.id as string, undrainedEvents: false }, Date.now());
  await passes(t, s, MINUTE);
  // Its first try fails as any may, and the next comes within the minute.
  expect({ tries: tries.length, left: request }).toEqual({ tries: 2, left: undefined });
  expect(tries[0]! - opened).toBeLessThanOrEqual(5_000);
});
