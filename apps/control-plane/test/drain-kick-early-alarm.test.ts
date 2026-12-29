/**
 * The drain kick (`PlatformDrainKickDO`) hands the runtime's alarm argument on to the coalescer it extends, so an
 * alarm that fires before its time by the object's clock still sets its next one later than the time it runs for.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PLATFORM_DRAIN_KICK_WINDOW_MS } from '../src/constants.js';
import type { PlatformDrainKickDO } from '../src/worker.js';

const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;

it('an alarm fired before its time re-arms the window end after the time it runs for', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const stub = drains.get(drains.idFromName(kickCoalescerName(t, s)));
  const { scheduled, armed } = await runInDurableObject(stub, async (instance, state) => {
    const now = Date.now();
    // The window ends 100 ms from now, and the alarm runs for 500 ms from now: fired early, it finds the window open.
    await state.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: now - PLATFORM_DRAIN_KICK_WINDOW_MS + 100, dirty: true });
    const scheduledTime = now + 500;
    await (instance as unknown as PlatformDrainKickDO).alarm({ scheduledTime, retryCount: 0 } as AlarmInvocationInfo);
    return { scheduled: scheduledTime, armed: await state.storage.getAlarm() };
  });
  expect(armed).toBeGreaterThan(scheduled);
  await runInDurableObject(stub, async (_i, state) => {
    await state.storage.deleteAlarm();
    await state.storage.deleteAll();
  });
});
