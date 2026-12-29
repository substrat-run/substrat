/**
 * K-74 on the Durable Object: the shared handoff suite over `BrokerScopeDO` and `TestDeliveryBrokerDO`
 * (test/worker.ts), the retry decision on its own clock, and what only this adapter decides: a script
 * with no broker bound hands off nothing, a failed handoff is retried from the scope's alarm, and a
 * broker holding nothing arms nothing.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { dataSubjectId, errorCodeOf, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { deliveryBrokerContractSuite } from '@substrat-run/contract-tests';
import { VerticalClient } from '@substrat-run/control-plane-api';
import { BROKER_HELD_RETENTION_MS, HANDOFF_RETRY_MS, brokerName, ulid, webCryptoSecretBox, type BrokerMessage } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { BROKER_FAILED_PASSES_KEY, BROKER_FAILED_PASS_RETRY_MS } from '../src/delivery-broker-do.js';
import { DELIVERY_HANDOFF_KEY, handoffAfterFailure, handoffDue, handoffPending, handoffUnchanged, mergeHandoff, sameMarks, type HandoffState } from '../src/delivery-handoff.js';
import { CloudflareScopeHost } from './test-host.js';
import { tallyRows } from '../scope-facets/fixture/row-tally.js';
import { DELIVERY_BROKER_APP, deliveryBrokerTest, type TestDeliveryBrokerDO } from './worker.js';

const brokerStub = (ns: DurableObjectNamespace, t: TenantId) => ns.get(ns.idFromName(brokerName(t, DELIVERY_BROKER_APP)));

/** One delivery pass of the tenant's recording broker, driven by the suite (`TestDeliveryBrokerDO.drive`). */
const drive = (t: TenantId) =>
  runInDurableObject(brokerStub(env.TEST_DELIVERY_BROKER, t), (instance) => (instance as unknown as TestDeliveryBrokerDO).drive());

/** Bring a scope's handoff retry to now, as the clock would, and run the alarm it armed. */
const fireHandoffRetry = async (ns: DurableObjectNamespace, s: ScopeId) => {
  const stub = ns.get(ns.idFromName(s));
  await runInDurableObject(stub, async (_i, state) => {
    const h = await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY);
    if (h?.due !== undefined) await state.storage.put(DELIVERY_HANDOFF_KEY, { ...h, due: Date.now() - 1 });
  });
  await runDurableObjectAlarm(stub);
};

deliveryBrokerContractSuite('adapter-cloudflare', async () => {
  const state = deliveryBrokerTest();
  state.received.length = 0;
  state.refusals = 0;
  state.failures = 0;
  state.refused.length = 0;
  state.erasureRefusals = 0;
  state.rejections = 0;
  return {
    host: new CloudflareScopeHost({
      scope: env.BROKER_SCOPE,
      controlPlane: env.CONTROL_PLANE,
      // #3484: the erasure cases probe the subject's key, which a host seals under its SecretBox.
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    }),
    received: () => state.received,
    refuseHandoffs: (n) => void (state.refusals = n),
    failDeliveries: (n) => void (state.failures = n),
    retryHandoffs: (_t, s) => fireHandoffRetry(env.BROKER_SCOPE, s),
    deliverDue: (t) => drive(t),
    refusedHandoffs: () => state.refused,
    lateHandoff: async (t, messages) =>
      void (await runInDurableObject(brokerStub(env.TEST_DELIVERY_BROKER, t), (instance) =>
        (instance as unknown as TestDeliveryBrokerDO).lateHandOff([...messages]),
      )),
    refuseErasures: (n) => void (state.erasureRefusals = n),
    rejectDeliveries: (n) => void (state.rejections = n),
    stored: (t) =>
      runInDurableObject(brokerStub(env.TEST_DELIVERY_BROKER, t), async (_i, s) =>
        (s.storage.sql.exec(
          `SELECT m.id, m.scope_id, m.body, group_concat(d.last_error, ' ') AS last_error
              FROM broker_messages m LEFT JOIN broker_deliveries d ON d.message_id = m.id GROUP BY m.id ORDER BY m.id`,
        ).toArray() as {
          id: string;
          scope_id: string;
          body: string;
          last_error: string | null;
        }[]).map((r) => ({ id: r.id, scopeId: r.scope_id, body: r.body, lastError: r.last_error })),
      ),
    cleanup: async () => {},
  };
});

describe('the handoff retry decision (delivery-handoff.ts)', () => {
  const NOW = Date.parse('2026-11-27T10:00:00Z');

  it('backs off on HANDOFF_RETRY_MS, keeping the marks it knew', () => {
    let state: HandoffState | null = { marks: { event: 'A' } };
    const waits: number[] = [];
    for (let i = 0; i < HANDOFF_RETRY_MS.length + 1; i++) {
      state = handoffAfterFailure(state, undefined, NOW);
      waits.push(state.due! - NOW);
    }
    expect(waits).toEqual([...HANDOFF_RETRY_MS, HANDOFF_RETRY_MS.at(-1)]);
    expect(state!.marks).toEqual({ event: 'A' });
    expect(handoffDue(state, state!.due! - 1)).toBe(false);
    expect(handoffDue(state, state!.due!)).toBe(true);
    expect(handoffDue(null, NOW)).toBe(false);
  });

  it('stores a retry before the broker call: the first step, its ids, the count so far', () => {
    const ids = { tenantId: 'T', scopeId: 'S' };
    expect(handoffPending(null, { event: 'A' }, NOW, ids)).toEqual({ ...ids, marks: { event: 'A' }, due: NOW + HANDOFF_RETRY_MS[0]! });
    expect(handoffPending({ retries: 2, marks: { intent: 'X' } }, undefined, NOW, ids)).toEqual({
      ...ids,
      marks: { intent: 'X' },
      retries: 2,
      due: NOW + HANDOFF_RETRY_MS[0]!,
    });
    expect(sameMarks({ event: 'A' }, { event: 'A' })).toBe(true);
    expect(sameMarks({ event: 'A' }, { event: 'B' })).toBe(false);
    expect(sameMarks(undefined, {})).toBe(true);
  });

  it('never moves a mark backwards, and invents none', () => {
    expect(mergeHandoff({ marks: { event: 'B', intent: 'X' } }, { marks: { event: 'A' } }).marks).toEqual({ event: 'B', intent: 'X' });
    expect(mergeHandoff({ marks: { event: 'A' } }, { marks: { event: 'B' } }).marks).toEqual({ event: 'B' });
    expect(mergeHandoff(null, { retries: 1, due: NOW })).toEqual({ retries: 1, due: NOW });
    // #3639: a scope's environment is its own for life: a write that does not name it keeps it.
    expect(mergeHandoff({ environment: 'staging', marks: { event: 'A' } }, { tenantId: 'T', scopeId: 'S', marks: { event: 'B' } })).toEqual({
      tenantId: 'T',
      scopeId: 'S',
      environment: 'staging',
      marks: { event: 'B' },
    });
    expect(handoffAfterFailure({ environment: 'staging' }, undefined, NOW).environment).toBe('staging');
  });

  it('is stored again unless every field stored already says the same, and always while a retry is named', () => {
    const state: HandoffState = { tenantId: 'T', scopeId: 'S', marks: { event: 'A' } };
    expect(handoffUnchanged(state, { ...state, marks: { event: 'A' } })).toBe(true);
    const differs: [HandoffState | null, HandoffState][] = [
      [null, state],
      [state, { ...state, marks: { event: 'B' } }],
      [state, { ...state, marks: { event: 'A', intent: 'X' } }],
      [state, { ...state, environment: 'staging' }],
      [{ ...state, retries: 1 }, state],
      [{ ...state, due: NOW }, state],
      [{ ...state, due: NOW }, { ...state, due: NOW }],
      // No marks asks the broker; empty marks say it holds none.
      [{ tenantId: 'T', scopeId: 'S' }, { tenantId: 'T', scopeId: 'S', marks: {} }],
    ];
    for (const [stored, next] of differs) expect(handoffUnchanged(stored, next), JSON.stringify([stored, next])).toBe(false);
  });
});

describe('the broker on the Durable Object (K-74)', () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());

  const scopeOn = async (ns: DurableObjectNamespace) => {
    const host = new CloudflareScopeHost({ scope: ns, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `broker-${t.slice(-6).toLowerCase()}`, name: 'Broker' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: DELIVERY_BROKER_APP });
    await host.admin.activateScope(staff, t, s);
    return { t, s, stub: await host.getScope(alice, t, s), object: ns.get(ns.idFromName(s)) };
  };

  it('a script with no broker bound hands off nothing and keeps no handoff state', async () => {
    const { stub, object } = await scopeOn(env.UNBROKERED_SCOPE);
    await stub.invoke('test/emit-event', {});
    const kept = await runInDurableObject(object, async (_i, state) => state.storage.get(DELIVERY_HANDOFF_KEY));
    expect(kept).toBeUndefined();
  });

  it('a refused handoff arms the scope alarm, and the alarm hands it off', async () => {
    const test = deliveryBrokerTest();
    const { t, s, stub, object } = await scopeOn(env.BROKER_SCOPE);
    test.refusals = 1;
    await stub.invoke('test/emit-event', {});
    const armed = await runInDurableObject(object, async (_i, state) => ({
      handoff: await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY),
      alarm: await state.storage.getAlarm(),
    }));
    expect(armed.handoff).toMatchObject({ retries: 1 });
    expect(armed.alarm).not.toBeNull();

    await fireHandoffRetry(env.BROKER_SCOPE, s);
    await drive(t);
    expect(test.received.filter((m: BrokerMessage) => m.scopeId === s).map((m) => m.kind)).toEqual(['event']);
    const settled = await runInDurableObject(object, async (_i, state) => state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY));
    expect(settled?.due).toBeUndefined();
    expect(settled?.marks?.event).toBeDefined();
  });

  it('a handoff refused for hours runs out of no attempts: the last wait repeats, the row stays, and the next answer takes it', async () => {
    const test = deliveryBrokerTest();
    const { t, s, stub, object } = await scopeOn(env.BROKER_SCOPE);
    test.refusals = 1;
    await stub.invoke('test/emit-event', {});
    // 500 refusals at the last wait are more than three days of a broker that takes nothing.
    await runInDurableObject(object, async (_i, state) => {
      const h = await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY);
      await state.storage.put(DELIVERY_HANDOFF_KEY, { ...h, retries: 500 });
    });
    test.refusals = 1;
    const before = Date.now();
    await fireHandoffRetry(env.BROKER_SCOPE, s);
    const refused = await runInDurableObject(object, async (_i, state) => ({
      handoff: await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY),
      alarm: await state.storage.getAlarm(),
      rows: state.storage.sql.exec('SELECT id FROM _substrat_outbox').toArray().length,
    }));
    expect(refused.handoff?.retries).toBe(501);
    expect(refused.handoff!.due! - before).toBeGreaterThanOrEqual(HANDOFF_RETRY_MS.at(-1)!);
    expect(refused.alarm).toBeLessThanOrEqual(refused.handoff!.due!);
    expect(refused.rows).toBe(1);

    await fireHandoffRetry(env.BROKER_SCOPE, s);
    await drive(t);
    expect(test.received.filter((m: BrokerMessage) => m.scopeId === s)).toHaveLength(1);
    expect((await runInDurableObject(object, async (_i, state) => state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)))?.due).toBeUndefined();
  });

  const stateOf = (object: DurableObjectStub) =>
    runInDurableObject(object, async (_i, state) => ({
      handoff: await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY),
      alarm: await state.storage.getAlarm(),
    }));
  /** End the object where it would next store its handoff state after `rounds` acknowledged rounds; answers the batches the broker took. */
  const cutAfter = async (object: DurableObjectStub, rounds: number) => {
    const accepted: string[][] = (deliveryBrokerTest().accepted = []);
    await runInDurableObject(object, (instance, state) => {
      const it = instance as unknown as { keepHandoff(next: HandoffState): Promise<void> };
      const keep = it.keepHandoff.bind(it);
      it.keepHandoff = async (next) => {
        if (accepted.length >= rounds) state.abort('cut after the acknowledgement');
        return keep(next);
      };
    });
    return accepted;
  };

  it('an object that ends after the acknowledgement and before it stores it hands the same event off again, delivered once', async () => {
    const test = deliveryBrokerTest();
    const { t, s, stub, object } = await scopeOn(env.BROKER_SCOPE);
    const handed = await cutAfter(object, 1);
    await expect(() => stub.invoke('test/emit-event', {})).rejects.toThrow();
    expect(handed).toHaveLength(1);

    const again = env.BROKER_SCOPE.get(env.BROKER_SCOPE.idFromName(s));
    const cut = await stateOf(again);
    expect(cut.handoff?.marks?.event).toBeUndefined();
    expect(cut.handoff?.due).toBeDefined();
    expect(cut.alarm).not.toBeNull();
    expect(cut.alarm!).toBeLessThanOrEqual(cut.handoff!.due!);

    await fireHandoffRetry(env.BROKER_SCOPE, s);
    expect(handed).toEqual([handed[0], handed[0]]);
    await drive(t);
    expect(test.received.filter((m: BrokerMessage) => m.scopeId === s).map((m) => m.id)).toEqual(handed[0]);
    expect((await stateOf(again)).handoff).toEqual({ tenantId: t, scopeId: s, marks: { event: handed[0]![0] } });
  });

  it('a backlog of two batches stores the first one\'s mark before it hands off the second', async () => {
    const { s, stub, object } = await scopeOn(env.BROKER_SCOPE);
    const handed = await cutAfter(object, 2);
    // `HANDOFF_BATCH` rows a batch, which the kernel keeps to itself.
    await expect(() => stub.invoke('test/emit-burst', { entityId: 'x', count: 51 })).rejects.toThrow();
    expect(handed.map((ids) => ids.length)).toEqual([50, 1]);
    const { handoff } = await stateOf(env.BROKER_SCOPE.get(env.BROKER_SCOPE.idFromName(s)));
    expect(handoff?.marks?.event).toBe(handed[0]!.at(-1));
    expect(handoff?.due).toBeDefined();
  });

  it('on a live scope a read writes no row, one event\'s write stores the state twice, and a state lost under the object is stored again', async () => {
    const { t, s, stub, object } = await scopeOn(env.SHADOW_BROKER_SCOPE);
    // Live by its mode, with the lake, as the control plane tells a scope.
    await (object as unknown as { applyDeliveryMode(...a: unknown[]): Promise<boolean> }).applyDeliveryMode(t, s, 'live', undefined, true);
    await stub.invoke('note/init', {});
    await stub.invoke('note/add', { id: ulid() });
    const rows = async (work: () => Promise<unknown>) => {
      const tally = await runInDurableObject(object, (_i, state) => tallyRows(state.storage));
      await work();
      return runInDurableObject(object, () => {
        tally.stop();
        return tally.read();
      });
    };
    expect(
      await rows(async () => {
        for (let i = 0; i < 50; i++) await stub.invoke('note/list', {});
      }),
    ).toEqual({});

    const write = await rows(() => stub.invoke('note/add', { id: ulid() }));
    expect(write['(kv)']).toBe(2);
    expect(Object.values(write).reduce((n, v) => n + v, 0)).toBeLessThanOrEqual(13);

    const { handoff } = await stateOf(object);
    await runInDurableObject(object, (_i, state) => state.storage.delete(DELIVERY_HANDOFF_KEY));
    await stub.invoke('note/list', {});
    expect((await stateOf(object)).handoff).toEqual(handoff);
    expect(handoff).toMatchObject({ tenantId: t, scopeId: s });
  });

  it('an alarm another user of it fired first re-arms the handoff retry at its own time', async () => {
    const { t, s, object } = await scopeOn(env.BROKER_SCOPE);
    const due = Date.now() + 60_000;
    // The state another user's alarm finds: the retry stored, no alarm left armed (it just fired).
    const armed = await runInDurableObject(object, async (instance, state) => {
      await state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, retries: 1, due });
      await state.storage.deleteAlarm();
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
      return state.storage.getAlarm();
    });
    expect(armed).toBe(due);
  });

  it('a pass that throws still re-arms the broker, after a wait that doubles, and the next pass that runs through delivers', async () => {
    const test = deliveryBrokerTest();
    const { t, stub } = await scopeOn(env.BROKER_SCOPE);
    let broker = brokerStub(env.TEST_DELIVERY_BROKER, t);
    const received = test.received.length;
    await stub.invoke('test/emit-event', {});
    const throwOnce = async () => {
      await runInDurableObject(broker, async (_i, state) => state.storage.deleteAlarm());
      test.passThrows = 1;
      const before = Date.now();
      // The throw is still thrown: the runtime sees the alarm fail.
      await expect(() => drive(t)).rejects.toThrow('the pass threw');
      const alarm = await runInDurableObject(broker, async (_i, state) => state.storage.getAlarm());
      return { before, alarm };
    };
    const first = await throwOnce();
    expect(first.alarm).not.toBeNull();
    expect(first.alarm!).toBeGreaterThanOrEqual(first.before + BROKER_FAILED_PASS_RETRY_MS);
    // A handoff meanwhile does not bring the retry forward.
    await stub.invoke('test/emit-event', {});
    expect(await runInDurableObject(broker, async (_i, state) => state.storage.getAlarm())).toBe(first.alarm);
    const second = await throwOnce();
    expect(second.alarm!).toBeGreaterThanOrEqual(second.before + 2 * BROKER_FAILED_PASS_RETRY_MS);
    // Evicted between tries: the count is in storage, so the next wait doubles again rather than start over.
    await expect(() => runInDurableObject(broker, (_i, state) => state.abort('evicted'))).rejects.toThrow();
    broker = brokerStub(env.TEST_DELIVERY_BROKER, t);
    const third = await throwOnce();
    expect(third.alarm!).toBeGreaterThanOrEqual(third.before + 4 * BROKER_FAILED_PASS_RETRY_MS);
    const kept = await runInDurableObject(broker, (_i, state) => state.storage.get(BROKER_FAILED_PASSES_KEY));
    // Both messages are still due, and the next pass that runs through delivers them, reading and writing no count.
    await drive(t);
    expect(test.received.length).toBe(received + 2);
    expect(await runInDurableObject(broker, (_i, state) => state.storage.get(BROKER_FAILED_PASSES_KEY))).toEqual(kept);
    // A pass that throws after one that ran through starts again at the first wait: its count is one.
    await throwOnce();
    expect(await runInDurableObject(broker, (_i, state) => state.storage.get(BROKER_FAILED_PASSES_KEY))).toMatchObject({ n: 1 });
  });

  it('a broker with no receiver holds what it accepts, under one prune alarm; one holding nothing arms nothing', async () => {
    const { t, stub } = await scopeOn(env.HOLDING_BROKER_SCOPE);
    const broker = brokerStub(env.HOLDING_DELIVERY_BROKER, t);
    expect(await runInDurableObject(broker, async (_i, state) => state.storage.getAlarm())).toBeNull();

    const before = Date.now();
    await stub.invoke('test/emit-event', {});
    const held = await runInDurableObject(broker, async (_i, state) => ({
      rows: state.storage.sql
        .exec('SELECT COUNT(*) AS n FROM broker_messages m WHERE NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = m.id)')
        .one().n,
      alarm: await state.storage.getAlarm(),
    }));
    expect(held.rows).toBe(1);
    expect(held.alarm).toBeGreaterThanOrEqual(before + BROKER_HELD_RETENTION_MS);
  });

  // The app's door holds the broker as an RPC stub, where any property read answers a remote method:
  // vertical-host's own suite hands it a plain object, which cannot tell the two apart.
  it('resends and discards a dead letter through the app\'s door, on the stub the platform binds', async () => {
    const test = deliveryBrokerTest();
    const { t, s, stub } = await scopeOn(env.BROKER_SCOPE);
    const secret = 'broker-door-secret';
    const app = new Hono<{ Bindings: Record<string, unknown> }>();
    mountPlatformSurface(app, { platformSecret: () => secret, hostFor: () => ({}) as VerticalScopeHost, roles: [], ownerRoleKey: 'admin' });
    const bindings = { SUBSTRAT_DELIVERY_BROKER: env.TEST_DELIVERY_BROKER, SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP };
    const door = new VerticalClient({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init), bindings)) as typeof fetch,
      platformSecret: secret,
    });
    const dead = async () => (((await door.brokerDeadLetters(t, {}, false)) as { entries: { messageId: string }[] }).entries).map((e) => e.messageId);
    const delivered = () => test.received.filter((m: BrokerMessage) => m.scopeId === s).map((m) => m.id);

    test.rejections = 2;
    await stub.invoke('test/emit-event', {});
    await stub.invoke('test/emit-event', {});
    await drive(t);
    const [first, second, ...more] = await dead();
    expect(more).toEqual([]);

    expect(await door.moveBrokerDeadLetter(t, 'resend', { messageId: first! })).toEqual({ moved: 1 });
    await drive(t);
    expect(delivered()).toEqual([first]);

    expect(await door.moveBrokerDeadLetter(t, 'discard', { messageId: second! })).toEqual({ moved: 1 });
    await drive(t);
    expect(await dead()).toEqual([]);
    expect(delivered()).toEqual([first]);
  });

  // Between two objects a throw keeps its text only, so the code is read back from it (`brokerErrorOf`).
  it('being moved, answers staff and an erasure `unavailable`, and the person is erased when asked again', async () => {
    const { t, s, stub } = await scopeOn(env.BROKER_SCOPE);
    const subject = dataSubjectId.parse(ulid());
    await stub.invoke('test/emit-event', { subject, secret: 'erased-after-the-move' });
    const bodies = () =>
      runInDurableObject(brokerStub(env.TEST_DELIVERY_BROKER, t), (_i, state) => JSON.stringify(state.storage.sql.exec('SELECT body FROM broker_messages').toArray()));
    expect(await bodies()).toContain('erased-after-the-move');
    const app = new Hono<{ Bindings: Record<string, unknown> }>();
    mountPlatformSurface(app, { platformSecret: () => 'secret', hostFor: () => ({}) as VerticalScopeHost, roles: [], ownerRoleKey: 'admin' });
    const bindings = { SUBSTRAT_DELIVERY_BROKER: env.TEST_DELIVERY_BROKER, SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP };
    const door = new VerticalClient({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init), bindings)) as typeof fetch,
      platformSecret: 'secret',
    });
    const host = new CloudflareScopeHost({ scope: env.BROKER_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    const state = deliveryBrokerTest();
    state.moving = true;
    try {
      await expect(door.brokerDeadLetters(t, {}, false)).rejects.toMatchObject({ status: 503 });
      const refused = await host.admin.shredSubject(staff, t, s, subject).then(() => null, (err: unknown) => err);
      expect(errorCodeOf(refused)).toBe('unavailable');
      expect(await bodies()).toContain('erased-after-the-move');
    } finally {
      state.moving = false;
    }
    await host.admin.shredSubject(staff, t, s, subject);
    expect(await bodies()).not.toContain('erased-after-the-move');
  });
});
