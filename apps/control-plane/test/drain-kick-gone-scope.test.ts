/**
 * A scope's drain object (`PlatformDrainKickDO`) ends with its scope. A run that finds the scope reaped drops
 * what it was asked for, its alarm and everything it stored; any other scope's ask is kept and tried again, and
 * so is one whose record could not be read.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PLATFORM_DRAIN_KICK_WINDOW_MS } from '../src/constants.js';
import { BROKER_KICK } from '../src/delivery-broker-switch.js';
import { LAKE_BACKLOG_KICK, SCOPE_WAKE_KICK } from '../src/scope-wake.js';
import { PlatformDrainKickDO } from '../src/worker.js';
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
  PLATFORM_SECRET: 'test-secret',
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

async function scopeAs(status: 'active' | 'archived' | 'reaped'): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await host().admin.activateScope(staff, t, s);
  if (status !== 'active') await host().admin.archiveScope(staff, t, s);
  if (status === 'reaped') await host().admin.reapScope(staff, t, s, { force: true } as never);
  return s;
}

/** An object that has failed many times in a row and holds everything one keeps, its next run due now. */
const LOOPING = { dirty: true, wants: ['intents'], failures: 40 };
/** A broker's ask, which comes back as the object's own return rather than as a failed ask. */
const RETURNING = { dirty: false, wants: [], later: { at: 1, wants: ['intents', BROKER_KICK], returns: 9 } };
async function runDue(s: ScopeId, state: Record<string, unknown>, over?: Record<string, unknown>) {
  return runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, ctx) => {
    const now = Date.now();
    const drain = new PlatformDrainKickDO(ctx, bindings(over) as never);
    await drain.claimIntent(ulid() as never, 'holder');
    await drain.kick(t, s, ['events', LAKE_BACKLOG_KICK, SCOPE_WAKE_KICK]);
    await ctx.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: now - KICK_FAILED_PASS_MAX_MS, ...state });
    await ctx.storage.setAlarm(now + 60_000);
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
  // It can be restored with its data, so what it was asked for still stands.
  ['an archived scope', 'archived', undefined],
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

it('a new kick for a scope whose drain keeps failing is served at the next window, not at the end of the step', async () => {
  const s = await scopeAs('active');
  await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, ctx) => {
    const now = Date.now();
    await ctx.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: now, ...LOOPING });
    await ctx.storage.setAlarm(now + KICK_FAILED_PASS_MAX_MS);
    await new PlatformDrainKickDO(ctx, bindings() as never).kick(t, s, ['intents']);
    expect(await ctx.storage.getAlarm()).toBeLessThanOrEqual(now + PLATFORM_DRAIN_KICK_WINDOW_MS);
    await ctx.storage.deleteAlarm();
    await ctx.storage.deleteAll();
  });
});
