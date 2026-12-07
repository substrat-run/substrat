/**
 * K-69 (rfc/tenant-scale.md §7.5): the promote warm-up's object steps through its list from its alarm,
 * a batch a link (`src/reconcile-warmup.ts`). Driven on the real object's storage with the plan and
 * the wake supplied, so what is asserted is the chain; who is woken is `reconcileWarmupPlan`'s suite.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  reconcileWarmupName,
  startReconcileWarmup,
  stepReconcileWarmup,
  type ReconcileWarmupConfig,
} from '../src/reconcile-warmup.js';
import { reconcileWarmupStarterFor } from '../src/worker.js';

const T = tenantId.parse(ulid());
const targets = Array.from({ length: 5 }, () => ({ tenantId: T, scopeId: scopeId.parse(ulid()) }));

// Every alarm is armed an hour ahead, so the object's own alarm never steps the chain under the test.
const later = () => Date.now() + 3_600_000;

function object(vertical: string) {
  const ns = Reflect.get(env, 'RECONCILE_WARMUP') as DurableObjectNamespace;
  return ns.get(ns.idFromName(reconcileWarmupName(vertical)));
}

describe('ReconcileWarmupDO (K-69)', () => {
  it('plans from its alarm, wakes a batch a link, counts a lost wake, and ends with one line', async () => {
    const woken: string[] = [];
    const config: ReconcileWarmupConfig<unknown> = {
      plan: async () => ({ targets, idle: 2 }),
      wake: async (_env, t) => {
        woken.push(t.scopeId);
        if (t.scopeId === targets[1]!.scopeId) throw new Error('unreachable');
        return t.scopeId === targets[3]!.scopeId ? 'lost' : 'woken';
      },
      batch: 2,
      gapMs: 500,
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runInDurableObject(object('chain'), async (_instance, state) => {
      const at = later();
      await startReconcileWarmup(state.storage, 'chain', 'v2', new Date(at));
      expect(await state.storage.getAlarm()).toBe(at);

      const planned = await stepReconcileWarmup(state.storage, env, config, () => at);
      expect(planned).toMatchObject({ phase: 'warming', total: 5, idle: 2, cursor: 0 });
      expect(woken).toEqual([]);

      const links: Awaited<ReturnType<typeof stepReconcileWarmup>>[] = [];
      for (let i = 0; i < 3; i++) links.push(await stepReconcileWarmup(state.storage, env, config, () => at + i));
      expect(links.map((l) => [l?.phase, l?.cursor])).toEqual([['warming', 2], ['warming', 4], ['done', 5]]);
      expect(await state.storage.getAlarm()).toBe(at + 1 + 500);
      expect(woken).toEqual(targets.map((t) => t.scopeId));
      expect(links[2]).toMatchObject({ woken: 3, lost: 2 });
      expect(await stepReconcileWarmup(state.storage, env, config)).toBeNull();
      await state.storage.deleteAlarm();
    });
    expect(log).toHaveBeenCalledWith('reconcile-warmup', expect.objectContaining({ vertical: 'chain', total: 5, woken: 3, lost: 2, idle: 2 }));
    log.mockRestore();
  });

  it('a later promote replaces a warm-up in progress, and a plan that skips wakes nobody', async () => {
    await runInDurableObject(object('again'), async (_instance, state) => {
      await startReconcileWarmup(state.storage, 'again', 'v2', new Date(later()));
      let config: ReconcileWarmupConfig<unknown> = {
        // The newer promote lands while this link reads its plan.
        plan: async () => {
          await startReconcileWarmup(state.storage, 'again', 'v3', new Date(later()));
          return { targets, idle: 0 };
        },
        wake: async () => 'woken',
      };
      expect(await stepReconcileWarmup(state.storage, env, config)).toBeNull();
      const wake = vi.fn(async () => 'woken' as const);
      config = { plan: async () => ({ targets: [], idle: 0, skipped: 'no report' }), wake };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect(await stepReconcileWarmup(state.storage, env, config)).toMatchObject({ versionId: 'v3', phase: 'done', total: 0, skipped: 'no report' });
      log.mockRestore();
      expect(wake).not.toHaveBeenCalled();
      await state.storage.deleteAlarm();
    });
  });

  it('is started by a promote only when switched on, with the on-wake handler and both objects bound', () => {
    const bound = {
      RECONCILE_WARMUP: Reflect.get(env, 'RECONCILE_WARMUP') as DurableObjectNamespace,
      PLATFORM_DRAIN_KICK: Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace,
    };
    expect(reconcileWarmupStarterFor({ ...bound })).toBeUndefined();
    expect(reconcileWarmupStarterFor({ ...bound, PROVISION_RECONCILE_WARMUP: 'on', PROVISION_RECONCILE_ON_WAKE: 'off' })).toBeUndefined();
    expect(reconcileWarmupStarterFor({ PROVISION_RECONCILE_WARMUP: 'on' })).toBeUndefined();
    expect(reconcileWarmupStarterFor({ ...bound, PROVISION_RECONCILE_WARMUP: 'on' })).toBeTypeOf('function');
  });
});
