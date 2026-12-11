import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type DrainedEvent } from '@substrat-run/contracts';
import { runPlatformSweep, ulid, type EventSink } from '@substrat-run/kernel';
import { eventDrainBacklogFor } from '../src/worker.js';
import { LAKE_BACKLOG_AT_KEY, LAKE_BACKLOG_LEASE_MS } from '../src/scope-wake.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #4364: a scope with more events than one pass ships. The pass ships one batch and hands the rest to
 * the scope's real drain object, which ships a batch a run until one comes back short. Both ship into
 * `lake`, so an event shipped twice is an event there twice.
 */
describe('a lake backlog the pass hands to the scope drain object (#4364)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const kicks = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
  const backlog = eventDrainBacklogFor({ PLATFORM_DRAIN_KICK: kicks } as never)!;
  let lake: string[] = [];
  let s = scopeId.parse(ulid());

  const sink: EventSink = {
    ship: async (_scope, events: DrainedEvent[]) => {
      lake.push(...events.map((e) => e.id));
      return { ref: 'lake' };
    },
  };
  const pass = async () => (await runPlatformSweep(host, { actor: staff, sweepers: {}, eventSink: sink, eventDrainBacklog: backlog } as never)).eventDrain;

  /** Events of the scope's own, planted in one statement. */
  const plant = async (count: number) => {
    const ids = Array.from({ length: count }, () => ulid());
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), async (_o, state) => {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class)
         SELECT value, 'test.happened', 1, '2026-12-10T10:00:00.000Z', ?, ?, ?, 'thing', 'x1', 'none' FROM json_each(?)`,
        t, s, JSON.stringify(ulid()), JSON.stringify(ids),
      );
    });
    return ids;
  };
  const object = () => kicks.get(kicks.idFromName(kickCoalescerName(t, s)));
  /** Waits before the object's batch lands, so a test can act while it is in flight. */
  let gate: Promise<void> | undefined;
  let inFlight = 0;
  const stream = {
    send: async (rows: { id: string }[]) => {
      inFlight += 1;
      await gate;
      lake.push(...rows.map((r) => r.id));
    },
  };
  const ageHold = () =>
    runInDurableObject(object(), (_o, { storage }) => storage.put(LAKE_BACKLOG_AT_KEY, new Date(Date.now() - LAKE_BACKLOG_LEASE_MS).toISOString()));
  /** Runs the object, each run at once rather than at its window's end, until it has nothing left to do. */
  const untilQuiet = () =>
    vi.waitFor(
      async () => {
        const state = await runInDurableObject(object(), async (_o, { storage }) => {
          const held = await storage.get<{ dirty: boolean }>('state');
          if (held) await storage.put('state', { ...held, lastStartedAt: 0 });
          return held;
        });
        if (state) await runDurableObjectAlarm(object());
        expect(state).toBeUndefined();
      },
      { timeout: 10_000, interval: 20 },
    );

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    await host.admin.createTenant(staff, { id: t, slug: `lake-${t.toLowerCase()}`, name: 'Lake' });
  });
  beforeEach(async () => {
    lake = [];
    gate = undefined;
    inFlight = 0;
    s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme/crm' });
    await host.admin.activateScope(staff, t, s);
    await runInDurableObject(object(), (o) => {
      const self = o as unknown as { env: object };
      self.env = { ...self.env, SUBSTRAT_OUTBOX_STREAM: stream };
    });
  });
  // The pass walks every scope here: what a test left unshipped would be in the next one's counts.
  afterEach(() =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_o, state) => {
      state.storage.sql.exec("UPDATE _substrat_outbox SET drained_at = '2026-12-10T11:00:00.000Z' WHERE drained_at IS NULL");
    }),
  );

  it('is empty after one pass and the object’s runs, each event shipped once', async () => {
    const ids = await plant(450);
    expect(await pass()).toMatchObject({ shipped: 200, incomplete: 1, behindSince: '2026-12-10T10:00:00.000Z' });
    await untilQuiet();
    expect(lake).toEqual(ids);
  });

  it('is left to the object by a pass that reads what the object is shipping', async () => {
    const ids = await plant(450);
    let land = () => {};
    gate = new Promise((resolve) => (land = resolve));
    await pass();
    await vi.waitFor(() => expect(inFlight).toBe(1), { timeout: 5_000 });
    // However long this batch takes: the hold it renewed as it started has run out.
    await ageHold();
    expect(await pass()).toMatchObject({ shipped: 0, incomplete: 0, backlogRunning: 1 });
    expect(lake).toHaveLength(200);
    land();
    await untilQuiet();
    expect(lake).toEqual(ids);
  });

  it('is not shipped over and over when the scope stamps nothing of a batch', async () => {
    const ids = await plant(450);
    let land = () => {};
    gate = new Promise((resolve) => (land = resolve));
    await pass();
    await vi.waitFor(() => expect(inFlight).toBe(1), { timeout: 5_000 });
    // The scope answers that it stamped none, as one whose rows are somewhere else does.
    const restore = await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (o) => {
      let proto = Object.getPrototypeOf(o) as { markEventsDrained: () => Promise<number> };
      while (!Object.hasOwn(proto, 'markEventsDrained')) proto = Object.getPrototypeOf(proto) as typeof proto;
      const real = proto.markEventsDrained;
      proto.markEventsDrained = async () => 0;
      return () => void (proto.markEventsDrained = real);
    });
    try {
      land();
      await untilQuiet();
    } finally {
      restore();
    }
    expect(lake).toEqual(ids.slice(0, 400));
  });

  it('is the pass’s again once the object has been quiet for its lease', async () => {
    const first = await plant(200);
    await pass();
    await untilQuiet();
    // Just finished: the pass may have read before the object stamped, so the object takes these too.
    const second = await plant(5);
    expect(await pass()).toMatchObject({ shipped: 0, backlogRunning: 1 });
    await untilQuiet();
    const third = await plant(5);
    await ageHold();
    expect(await pass()).toMatchObject({ shipped: 5, incomplete: 0 });
    expect(lake).toEqual([...first, ...second, ...third]);
    expect(await runInDurableObject(object(), (_o, { storage }) => storage.list().then((m) => m.size))).toBe(0);
  });
});
