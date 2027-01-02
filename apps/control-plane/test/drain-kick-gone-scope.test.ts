/**
 * A scope's drain object (`PlatformDrainKickDO`) ends with its scope. A run that finds the scope reaped drops
 * what it was asked for, its alarm and everything it stored. One that finds it archived or suspended leaves its
 * app alone, keeps the ask and looks again a day on, or at once when the scope is brought back. Any other
 * scope's ask is kept and tried again, and so is one whose record could not be read.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { HELD_SCOPE_REST_MS, PLATFORM_DRAIN_KICK_WINDOW_MS } from '../src/constants.js';
import { BROKER_KICK } from '../src/delivery-broker-switch.js';
import { LAKE_BACKLOG_KICK, RETURNED_KICK, SCOPE_WAKE_KICK } from '../src/scope-wake.js';
import { PlatformDrainKickDO, hostFor } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/** The longest step between two tries of a failed ask. */
const KICK_FAILED_PASS_MAX_MS = 15 * 60_000;
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
let slug = '';
/** What the scope's deployment was asked. */
const asked: string[] = [];
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;

/** The control plane's bindings, with a deployment that refuses every call, as it does for a scope it no longer holds. */
const bindings = (over: Record<string, unknown> = {}) => ({
  ...env,
  WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    asked.push(new URL(new Request(input as string, init).url).pathname);
    return Response.json({ error: 'no such scope' }, { status: 404 });
  } }) },
  ...over,
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  slug = `gone-${ulid().toLowerCase()}`;
  const versionId = ulid();
  await host().admin.registerVertical(staff, { slug, name: 'Gone', source: 'cli' });
  await host().admin.publishVersion(staff, { id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
  await host().admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await host().admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
});
beforeEach(() => {
  asked.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function scopeAs(status: 'active' | 'suspended' | 'archived' | 'reaped'): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await host().admin.activateScope(staff, t, s);
  if (status === 'suspended') await host().admin.suspendScope(staff, t, s);
  if (status === 'archived' || status === 'reaped') await host().admin.archiveScope(staff, t, s);
  if (status === 'reaped') await host().admin.reapScope(staff, t, s, { force: true } as never);
  return s;
}

/** An object that has failed many times in a row and holds everything one keeps, its next run due now. */
const LOOPING = { dirty: true, wants: ['intents'], failures: 40 };
/** A broker's ask, which comes back as the object's own return rather than as a failed ask. */
const RETURNING = { dirty: false, wants: [], later: { at: 1, wants: ['intents', BROKER_KICK], returns: 9 } };
async function runDue(s: ScopeId, state: Record<string, unknown>, over?: Record<string, unknown>, standing = true) {
  return runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, ctx) => {
    const now = Date.now();
    const drain = new PlatformDrainKickDO(ctx, bindings(over) as never);
    await drain.claimIntent(ulid() as never, 'holder');
    await drain.kick(t, s, ['events', LAKE_BACKLOG_KICK, SCOPE_WAKE_KICK]);
    await ctx.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: now - KICK_FAILED_PASS_MAX_MS, ...state });
    // None stands while an alarm runs, and one set since does: the object that ends must take it along.
    if (standing) await ctx.storage.setAlarm(now + 60_000);
    else await ctx.storage.deleteAlarm();
    await drain.alarm({ scheduledTime: now, retryCount: 0 } as AlarmInvocationInfo);
    const after = { alarm: await ctx.storage.getAlarm(), keys: [...(await ctx.storage.list()).keys()], state: await ctx.storage.get<Record<string, unknown>>('state'), now };
    await ctx.storage.deleteAlarm();
    await ctx.storage.deleteAll();
    return after;
  });
}

it.each([
  ['a failed ask tried again', LOOPING],
  ['a return the object makes on its own', RETURNING],
  ['an ask that joins a lake backlog', { ...LOOPING, wants: ['events', 'intents', LAKE_BACKLOG_KICK, BROKER_KICK] }],
])('a reaped scope ends its drain object on %s: no alarm, nothing stored, its app not called', async (_name, state) => {
  const after = await runDue(await scopeAs('reaped'), state);
  expect({ alarm: after.alarm, keys: after.keys, asked }).toEqual({ alarm: null, keys: [], asked: [] });
});

it('a lake backlog alone, whose shipment fails, ends the object of a reaped scope and no other', async () => {
  const state = { dirty: true, wants: ['events', LAKE_BACKLOG_KICK] };
  const over = { SUBSTRAT_OUTBOX_STREAM: { send: async () => {} } };
  const gone = await runDue(await scopeAs('reaped'), state, over);
  expect({ alarm: gone.alarm, keys: gone.keys }).toEqual({ alarm: null, keys: [] });
  expect((await runDue(await scopeAs('active'), state, over)).keys).toContain('scope-woke-at');
});

it.each([
  ['an active scope', 'active', undefined],
  ['a reaped scope whose record cannot be read', 'reaped', { CONTROL_PLANE: { idFromName: () => 'x', get: () => { throw new Error('the directory did not answer'); } } }],
] as const)('%s keeps its ask, tried again no later than the longest step', async (_name, status, over) => {
  const s = await scopeAs(status);
  const failed = await runDue(s, LOOPING, over);
  expect(failed.state).toMatchObject({ dirty: true, wants: LOOPING.wants, failures: 41 });
  const returned = await runDue(s, RETURNING, over);
  expect(returned.state).toMatchObject({ later: { wants: RETURNING.later.wants, returns: 10 } });
  for (const after of [failed, returned]) {
    expect(after.alarm).toBeGreaterThan(after.now);
    expect(after.alarm).toBeLessThanOrEqual(Date.now() + KICK_FAILED_PASS_MAX_MS);
  }
});

it.each([
  ['archived', 'unarchiveScope'],
  ['suspended', 'unsuspendScope'],
] as const)('one that is %s keeps its ask without a call to its app, looked at a day on, and %s runs it at once', async (status, bringBack) => {
  const s = await scopeAs(status);
  for (const state of [LOOPING, RETURNING]) {
    const after = await runDue(s, state, undefined, false);
    expect(asked).toEqual([]);
    expect(after.state).toMatchObject({ dirty: true, wants: state === LOOPING ? ['intents', RETURNED_KICK] : expect.arrayContaining(['intents', BROKER_KICK, RETURNED_KICK]) });
    expect(after.state).not.toHaveProperty('failures');
    expect(after.state).not.toHaveProperty('later');
    expect(after.alarm! - after.now).toBeGreaterThan(HELD_SCOPE_REST_MS - 60_000);
  }
  // The object rests, and the control plane's own host brings the scope back.
  const stub = drains.get(drains.idFromName(kickCoalescerName(t, s)));
  await runInDurableObject(stub, async (_i, ctx) => {
    await ctx.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: Date.now(), dirty: true, wants: ['intents', BROKER_KICK], restsUntil: Date.now() + HELD_SCOPE_REST_MS });
    await ctx.storage.setAlarm(Date.now() + HELD_SCOPE_REST_MS);
  });
  const heldRecord = await hostFor(bindings() as never).admin.getScopeRecord(staff, t, s);
  expect(heldRecord?.status).toBe(status);
  await hostFor(bindings() as never).admin[bringBack](staff, t, s);
  await runInDurableObject(stub, async (_i, ctx) => {
    const kicked = await ctx.storage.get<Record<string, unknown>>('state');
    expect(kicked).toMatchObject({ dirty: true, wants: [BROKER_KICK, 'intents', RETURNED_KICK] });
    expect(await ctx.storage.getAlarm()).toBeLessThanOrEqual(Date.now() + PLATFORM_DRAIN_KICK_WINDOW_MS);
    await ctx.storage.put('state', { ...kicked, lastStartedAt: 1 });
    asked.length = 0;
    const object = new PlatformDrainKickDO(ctx, bindings() as never);
    // A request that read the scope just before it came back may kick after: its old record does not hold the scope.
    await object.kick(t, s, ['intents'], heldRecord);
    await object.alarm({ scheduledTime: Date.now(), retryCount: 0 } as AlarmInvocationInfo);
    await ctx.storage.deleteAlarm();
    await ctx.storage.deleteAll();
  });
  expect(asked).toContain('/internal/platform-requests');
});
