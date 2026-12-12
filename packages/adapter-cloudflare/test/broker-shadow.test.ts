/**
 * A5 (#3471) on the Durable Object: the shared shadow-and-switch suite through the platform's broker
 * wiring (`ShadowDeliveryBrokerDO`, test/worker.ts), and what only this adapter has: the class the
 * uploader supplies, forwarding to the broker the bundle's `defineScopeDO` registered, whose live
 * receiver makes a real call to the control plane, and in shadow makes none; the mode as the wake's
 * answer carries it; and, opt-in, what shadow costs in rows written per message.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_BROKER_SWEEP_HANDOFF_MARK, PLATFORM_DELIVERY_BROKER_KEY, PROVISION_RECONCILE_KIND, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerShadowContractSuite, listMod, type DriveHandler } from '@substrat-run/contract-tests';
import {
  BrokerStore,
  brokerName,
  CONNECTOR_DISPATCH_REQUESTED_BY,
  LIVE_RECEIVER,
  messagesOf,
  runDeliveryPass,
  SHADOW_RECEIVER,
  ShadowRecorder,
  ulid,
  webCryptoSecretBox,
  type BrokerSql,
  type DeliveryMode,
} from '@substrat-run/kernel';
import { scopePromptOf } from '../src/scope-prompt.js';
import { kickControlPlane } from '../src/scope-wake.js';
import { CloudflareScopeHost } from './test-host.js';
import { brokerShadowTest, DELIVERY_BROKER_APP, ScopeDO, SHADOW_WAKE_VERSION, SUPPLIED_CONTROL_PLANE_URL, type ShadowDeliveryBrokerDO, type SuppliedDeliveryBrokerDO } from './worker.js';

declare const __PROBE_BROKER_SHADOW__: boolean;

const brokerOf = (ns: DurableObjectNamespace, t: TenantId, environment?: string) =>
  ns.get(ns.idFromName(brokerName(t, DELIVERY_BROKER_APP, environment)));
const scopeOf = (ns: DurableObjectNamespace, s: ScopeId) =>
  ns.get(ns.idFromName(s)) as unknown as {
    applyDeliveryMode(t: TenantId, s: ScopeId, mode: DeliveryMode, environment?: string): Promise<void>;
  };
const recordedIn = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec('SELECT message_id FROM broker_shadow_records ORDER BY message_id').toArray() as { message_id: string }[]).map(
      (r) => r.message_id,
    ),
  );

brokerShadowContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SHADOW_BROKER_SCOPE,
    controlPlane: env.CONTROL_PLANE,
    // #3639: the environment's erasure case destroys a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  let drive: DriveHandler = async () => 'not-live';
  return {
    host,
    applyMode: (t, s, mode, environment) => scopeOf(env.SHADOW_BROKER_SCOPE, s).applyDeliveryMode(t, s, mode, environment),
    // The pass, then the asks it made, answered outside the broker (test/worker.ts says why).
    deliverDue: async (t, environment) => {
      await runInDurableObject(brokerOf(env.SHADOW_DELIVERY_BROKER, t, environment), (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
      for (const ask of brokerShadowTest().asks.splice(0)) await drive(ask);
    },
    setDrive: (handler) => void (drive = handler),
    recorded: (t, environment) => recordedIn(brokerOf(env.SHADOW_DELIVERY_BROKER, t, environment)),
    stored: (t, environment) =>
      runInDurableObject(brokerOf(env.SHADOW_DELIVERY_BROKER, t, environment), (_i, state) =>
        (state.storage.sql.exec('SELECT scope_id, body FROM broker_messages ORDER BY id').toArray() as { scope_id: string; body: string }[]).map(
          (r) => ({ scopeId: r.scope_id, body: r.body }),
        ),
      ),
    comparison: (t, filter) =>
      (brokerOf(env.SHADOW_DELIVERY_BROKER, t) as unknown as { deliveryComparison(o: { graceMs: number }): Promise<never> }).deliveryComparison({
        graceMs: 0,
        ...filter,
      }),
    cleanup: async () => {},
  };
});

describe('the supplied broker class (A5)', () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SUPPLIED_BROKER_SCOPE, controlPlane: env.CONTROL_PLANE });
  const realFetch = globalThis.fetch;
  const asked: unknown[] = [];

  const fresh = async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `supplied-${t.slice(-6).toLowerCase()}`, name: 'Supplied' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: DELIVERY_BROKER_APP });
    await host.admin.activateScope(staff, t, s);
    return { t, s };
  };
  const raise = async (t: TenantId, s: ScopeId) =>
    (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
  /** Every call to the control plane is answered here, as one that no longer holds the tenant live. */
  const answerControlPlane = (mode = 'shadow') =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== SUPPLIED_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.broker === true) {
        asked.push(body);
        return Response.json({ broker: 'declined' });
      }
      return Response.json({ wake: { broker: mode } });
    });

  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
  });

  it('forwards to the broker this bundle registered; in shadow it calls nothing outside, live it asks the control plane', async () => {
    answerControlPlane();
    const { t, s } = await fresh();
    const broker = brokerOf(env.SUPPLIED_DELIVERY_BROKER, t);
    await scopeOf(env.SUPPLIED_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'shadow');
    const shadowed = await raise(t, s);
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(await recordedIn(broker)).toEqual([shadowed]);
    expect(asked).toEqual([]);

    await scopeOf(env.SUPPLIED_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'live');
    const owned = await raise(t, s);
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(asked).toEqual([{ tenantId: t, scopeId: s, platformRequests: true, events: false, broker: true }]);
    expect(await recordedIn(broker)).toEqual([shadowed, owned].sort());
    // Declined: handed back to the drain, and settled at the broker, so it is never asked twice.
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(asked).toHaveLength(1);
  });

  it('drives the first intent when the control plane is live and the scope last learned shadow', async () => {
    answerControlPlane('live');
    const { t, s } = await fresh();
    const broker = brokerOf(env.SUPPLIED_DELIVERY_BROKER, t);
    await scopeOf(env.SUPPLIED_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'shadow');

    // The control plane now holds new intents for the broker, but the scope has not woken
    // since the switch. No second invoke or scope alarm may be needed to hand off this intent.
    const first = await raise(t, s);
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(await recordedIn(broker)).toEqual([first]);
    expect(asked).toEqual([{ tenantId: t, scopeId: s, platformRequests: true, events: false, broker: true }]);
  });

  it('says why when the bundle registered no broker, rather than holding anything', async () => {
    const slot = globalThis as unknown as Record<symbol, unknown>;
    const key = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
    const registered = slot[key];
    delete slot[key];
    try {
      const stub = brokerOf(env.SUPPLIED_DELIVERY_BROKER, tenantId.parse(ulid())) as unknown as { marks(t: string, s: string): Promise<unknown> };
      await expect(() => stub.marks('t', 's')).rejects.toThrow(/predates/);
    } finally {
      slot[key] = registered;
    }
  });
});

describe('the on-wake provision reconcile in shadow (#3704)', () => {
  const staff = platformActorId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SHADOW_WAKE_SCOPE, controlPlane: env.CONTROL_PLANE });
  host.registerModule(listMod);
  const setVersion = (v: string | undefined) => {
    (globalThis as Record<symbol, string | undefined>)[SHADOW_WAKE_VERSION] = v;
  };
  afterEach(() => setVersion(undefined));

  it('a scope that wakes on a new version and commits nothing hands its reconcile ask to the broker', async () => {
    setVersion('01JSHADOWV1000000000000000');
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `reconcile-${t.slice(-6).toLowerCase()}`, name: 'Reconcile' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
    await host.admin.activateScope(staff, t, s);
    const scope = env.SHADOW_WAKE_SCOPE.get(env.SHADOW_WAKE_SCOPE.idFromName(s));
    await scopeOf(env.SHADOW_WAKE_SCOPE, s).applyDeliveryMode(t, s, 'shadow');
    // The scope's intent mint, a minute ahead. Handed off alone, the ask moves the broker's mark to
    // its id, so it must come from this mint: an id from any other sorts below this floor, and a later
    // intent from this mint could sort below the mark and never be handed off.
    const floor = await runInDurableObject(scope, (i) => (i as unknown as { mintIntentId(now?: number): string }).mintIntentId(Date.now() + 60_000));

    // The promote, then a wake by no invoke: the migration pass writes the ask, and nothing commits.
    setVersion('01JSHADOWV2000000000000000');
    await (scope as unknown as { retryMigrations(): Promise<number | null> }).retryMigrations();
    const asked = await runInDurableObject(scope, (_i, state) =>
      (state.storage.sql.exec(`SELECT id FROM _substrat_platform_requests WHERE kind = ?`, PROVISION_RECONCILE_KIND).toArray() as {
        id: string;
      }[]).map((r) => r.id),
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]! > floor).toBe(true);

    const broker = brokerOf(env.SHADOW_DELIVERY_BROKER, t);
    await runInDurableObject(broker, (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
    expect(await recordedIn(broker)).toEqual(asked);
  });

  it("a scope whose only write is its sweeper's report hands that intent to the broker (K-74)", async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `sweep-${t.slice(-6).toLowerCase()}`, name: 'Sweep' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
    await host.admin.activateScope(staff, t, s);
    await scopeOf(env.SHADOW_WAKE_SCOPE, s).applyDeliveryMode(t, s, 'shadow');
    const scope = env.SHADOW_WAKE_SCOPE.get(env.SHADOW_WAKE_SCOPE.idFromName(s)) as unknown as {
      enqueueSweepRuns(payload: string, requestedBy: string): Promise<string | null>;
    };
    const report = await scope.enqueueSweepRuns(JSON.stringify({ version: null, entries: [] }), JSON.stringify({ kind: 'system' }));
    expect(report).not.toBeNull();
    const broker = brokerOf(env.SHADOW_DELIVERY_BROKER, t);
    await runInDurableObject(broker, (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
    expect(await recordedIn(broker)).toEqual([report]);
  });

  it('names the handoff by the mark the push route reads to let a version leave the drain (G, #3473)', () => {
    // The control plane records `platformBrokerSweepHandOff` only for a bundle carrying this name; a
    // rename here would keep every later version on the drain, with nothing else going red.
    expect(typeof Reflect.get(ScopeDO.prototype, PLATFORM_BROKER_SWEEP_HANDOFF_MARK)).toBe('function');
  });
});

describe('the delivery mode on the wake answer (A5)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the tenant’s mode off the control plane’s answer, and nothing it does not know', async () => {
    const answers = [
      { wake: { platformRequests: 'pass', broker: 'live' } },
      { wake: { broker: 'everything' } },
      { wake: {} },
      // #3639: a named environment's broker; a name that is not one (production's included) takes the mode with it.
      { wake: { broker: 'shadow', brokerEnvironment: 'staging' } },
      { wake: { platformRequests: 'pass', broker: 'shadow', brokerEnvironment: 'prod' } },
      // K-74: the lake and the relay, each a literal true beside live, and nothing otherwise.
      { wake: { broker: 'live', brokerLake: true, brokerRelay: true } },
      { wake: { broker: 'shadow', brokerLake: true, brokerRelay: true } },
      { wake: { broker: 'live', brokerRelay: 'yes' } },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(answers.shift()));
    const kick = () =>
      kickControlPlane(
        scopePromptOf({ CONTROL_PLANE_URL: 'https://control-plane.mode.test', PLATFORM_SECRET: 's' })!,
        { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), platformRequests: true, events: false, source: 'scope', brokerEnvironments: true },
      );
    expect(await kick()).toEqual({ platformRequests: 'pass', broker: 'live' });
    expect(await kick()).toEqual({});
    expect(await kick()).toEqual({});
    expect(await kick()).toEqual({ broker: 'shadow', brokerEnvironment: 'staging' });
    expect(await kick()).toEqual({ platformRequests: 'pass' });
    expect(await kick()).toEqual({ broker: 'live', brokerLake: true, brokerRelay: true });
    expect(await kick()).toEqual({ broker: 'shadow' });
    expect(await kick()).toEqual({ broker: 'live' });
  });
});

// Opt-in (`SUBSTRAT_PROBE_BROKER_SHADOW=1`): the rows the broker writes per message in shadow, on a real
// Durable Object's SQLite, through the store's own statements: the handoff's accept (one message per
// handoff, the worst case), the pass that records it, and the prunes past both retentions.
it.runIf(__PROBE_BROKER_SHADOW__)('probe: rows written per message in shadow and live', async () => {
  const N = 50;
  const stub = env.SHADOW_DELIVERY_BROKER.get(env.SHADOW_DELIVERY_BROKER.idFromName(`probe-${ulid()}`));
  const report = await runInDurableObject(stub, async (_i, state) => {
    const counted = { rows: 0 };
    const sql: BrokerSql = {
      run: (q, ...p) => void (counted.rows += state.storage.sql.exec(q, ...p).rowsWritten),
      all: <T>(q: string, ...p: unknown[]) => {
        const c = state.storage.sql.exec(q, ...p);
        const rows = c.toArray() as T[];
        counted.rows += c.rowsWritten;
        return rows;
      },
      transaction: <T>(fn: () => T) => state.storage.transactionSync(fn),
    };
    const measure = async (mode: 'shadow' | 'live', kind: 'event' | 'intent') => {
      let now = Date.now();
      const store = new BrokerStore(sql, { subscriptions: [{ name: SHADOW_RECEIVER }, { name: LIVE_RECEIVER }], now: () => now });
      const recorder = new ShadowRecorder(sql);
      const receivers = { [SHADOW_RECEIVER]: recorder.receiver(() => now), [LIVE_RECEIVER]: { deliver: async () => {} } };
      const phase = { accept: 0, pass: 0, prune: 0 };
      for (let i = 0; i < N; i++) {
        const m = messagesOf(kind, [{ id: ulid(), type: 't', kind: 't', occurred_at: new Date(now).toISOString(), requested_at: new Date(now).toISOString() }], {
          tenantId: 't',
          scopeId: 's',
        });
        counted.rows = 0;
        store.accept(m, now, { mode });
        phase.accept += counted.rows;
        counted.rows = 0;
        await runDeliveryPass(store, receivers, () => now);
        phase.pass += counted.rows;
      }
      now += 9 * 24 * 60 * 60_000;
      counted.rows = 0;
      store.prune(now);
      recorder.prune(now);
      phase.prune += counted.rows;
      return { accept: phase.accept / N, pass: phase.pass / N, prune: phase.prune / N };
    };
    return {
      shadowEvent: await measure('shadow', 'event'),
      shadowIntent: await measure('shadow', 'intent'),
      liveIntent: await measure('live', 'intent'),
    };
  });
  console.log(JSON.stringify({ probe: 'broker-shadow-rows-per-message', N, ...report }));
  expect(report.shadowEvent.accept).toBeGreaterThan(0);
});

/**
 * B18, #4183: a lifted scope refuses at nothing, so a connector backlog past the 256-row ceiling it
 * used to stop at neither holds a delivery back nor refuses a module's `ctx.requestPlatform`.
 * Routing exists on this adapter alone. The backlog is planted in one SQL batch.
 */
describe('a broker-live scope refuses at nothing beside a connector backlog (B18, #4183)', () => {
  it('routes a delivery and admits a module intent past the ceiling it used to stop at', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    // No control plane binding: the hosted shape, which routes a connector delivery as an intent.
    const host = new CloudflareScopeHost({ scope: env.SHADOW_BROKER_SCOPE });
    host.registerConnector('signer', 'test.order-placed', async () => undefined, { provider: 'signer' });
    await host.provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    await scopeOf(env.SHADOW_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'live');
    const formerCeiling = 256;
    await runInDurableObject(env.SHADOW_BROKER_SCOPE.get(env.SHADOW_BROKER_SCOPE.idFromName(s)), (_i, state: DurableObjectState) => {
      for (let i = 0; i < formerCeiling; i++) {
        state.storage.sql.exec(
          `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
           VALUES (?, 'connector:signer', '{}', ?, NULL, 'pending', 0, ?)`,
          ulid(),
          CONNECTOR_DISPATCH_REQUESTED_BY,
          new Date().toISOString(),
        );
      }
    });

    const scope = await host.getScope(owner, t, s);
    // The delivery after commit is routed beside the backlog, rather than left due for want of room:
    // a later drain finds nothing waiting.
    await scope.invoke('ordered/place', { orderId: ulid() });
    const report = await host.drainDue(t, s);
    expect(report).toMatchObject({ attempted: 0, routedToPlatform: 0, deadLettered: 0 });
    expect(report).not.toHaveProperty('awaitingRoom');
    const routed = await runInDurableObject(env.SHADOW_BROKER_SCOPE.get(env.SHADOW_BROKER_SCOPE.idFromName(s)), (_i, state: DurableObjectState) =>
      state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_platform_requests WHERE kind = 'connector:signer'`).one().n);
    expect(routed).toBe(formerCeiling + 1);
    // The module's own intent is admitted too.
    await expect(scope.invoke<string>('platform/request', { kind: 'provision-sibling', payload: {} })).resolves.toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
