/**
 * A5 (#3471), K-74 on the Durable Object: the shared mode suite through the platform's broker wiring
 * (`ShadowDeliveryBrokerDO`, test/worker.ts), and what only this adapter has: the class the uploader
 * supplies, forwarding to the broker the bundle's `defineScopeDO` registered, whose live receiver
 * makes a real call to the control plane; and the mode as the wake's answer carries it, where a
 * control plane from before that still says shadow is read as off.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_PENDING_PLATFORM_REQUESTS, PLATFORM_BROKER_SWEEP_HANDOFF_MARK, PLATFORM_DELIVERY_BROKER_KEY, PROVISION_RECONCILE_KIND, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerModeContractSuite, listMod, type DriveHandler } from '@substrat-run/contract-tests';
import { setAlarmAfterRunning } from '@substrat-run/kernel/alarm';
import { brokerName, CONNECTOR_DISPATCH_REQUESTED_BY, MAX_PENDING_CONNECTOR_DISPATCHES, ulid, webCryptoSecretBox, type DeliveryMode } from '@substrat-run/kernel';
import { scopePromptOf } from '../src/scope-prompt.js';
import { kickControlPlane } from '../src/scope-wake.js';
import { CloudflareScopeHost } from './test-host.js';
import { brokerShadowTest, DELIVERY_BROKER_APP, ScopeDO, SHADOW_WAKE_VERSION, SUPPLIED_CONTROL_PLANE_URL, type ShadowDeliveryBrokerDO, type SuppliedDeliveryBrokerDO } from './worker.js';

const brokerOf = (ns: DurableObjectNamespace, t: TenantId, environment?: string) =>
  ns.get(ns.idFromName(brokerName(t, DELIVERY_BROKER_APP, environment)));
const scopeOf = (ns: DurableObjectNamespace, s: ScopeId) =>
  ns.get(ns.idFromName(s)) as unknown as {
    applyDeliveryMode(t: TenantId, s: ScopeId, mode: DeliveryMode, environment?: string, lake?: boolean): Promise<void>;
  };
/** Each message the broker stores: its id, scope and body, in id order. */
const storedIn = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec('SELECT id, scope_id, body FROM broker_messages ORDER BY id').toArray() as { id: string; scope_id: string; body: string }[]).map(
      (r) => ({ id: r.id, scopeId: r.scope_id, body: r.body }),
    ),
  );
const storedIdsIn = async (stub: DurableObjectStub) => (await storedIn(stub)).map((m) => m.id);

brokerModeContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SHADOW_BROKER_SCOPE,
    controlPlane: env.CONTROL_PLANE,
    // #3639: the environment's erasure case destroys a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  let drive: DriveHandler = async () => 'not-live';
  return {
    host,
    applyMode: (t, s, mode, environment, lake) => scopeOf(env.SHADOW_BROKER_SCOPE, s).applyDeliveryMode(t, s, mode, environment, lake),
    // The pass, then the asks it made, answered outside the broker (test/worker.ts says why).
    deliverDue: async (t, environment) => {
      await runInDurableObject(brokerOf(env.SHADOW_DELIVERY_BROKER, t, environment), (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
      for (const ask of brokerShadowTest().asks.splice(0)) await drive(ask);
    },
    setDrive: (handler) => void (drive = handler),
    stored: (t, environment) => storedIn(brokerOf(env.SHADOW_DELIVERY_BROKER, t, environment)),
    // The lake receiver's asks, recorded in the order the broker made them (test/worker.ts).
    lakeDelivered: async (t) => brokerShadowTest().lakeAsks.filter((a) => a.ask.tenantId === t).map((a) => a.ask.eventId),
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
  const answerControlPlane = (mode = 'live') =>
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

  it('forwards to the broker this bundle registered, whose live receiver asks the control plane', async () => {
    answerControlPlane();
    const { t, s } = await fresh();
    const broker = brokerOf(env.SUPPLIED_DELIVERY_BROKER, t);
    await scopeOf(env.SUPPLIED_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'live');
    const owned = await raise(t, s);
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(asked).toEqual([{ tenantId: t, scopeId: s, platformRequests: true, events: false, broker: true }]);
    expect(await storedIdsIn(broker)).toEqual([owned]);
    // Declined: handed back to the drain, and settled at the broker, so it is never asked twice.
    await runInDurableObject(broker, (i) => (i as unknown as SuppliedDeliveryBrokerDO).drive());
    expect(asked).toHaveLength(1);
  });

  it('hands its wake\'s time to the broker it forwards to, so a set inside the pass comes after it', async () => {
    answerControlPlane();
    const { t, s } = await fresh();
    const broker = brokerOf(env.SUPPLIED_DELIVERY_BROKER, t);
    await scopeOf(env.SUPPLIED_BROKER_SCOPE, s).applyDeliveryMode(t, s, 'live');
    await raise(t, s);
    const { scheduled, floors } = await runInDurableObject(broker, async (i, state) => {
      // What a set made during the forwarded pass would write for a time already due, read at each statement.
      // The probe's own set is recorded, never written; the broker's sets go through.
      const floors: number[] = [];
      const storage = state.storage as unknown as { setAlarm: (t: number) => Promise<void> };
      const setAlarm = storage.setAlarm;
      let probing = false;
      storage.setAlarm = function (this: unknown, t: number) {
        if (!probing) return setAlarm.call(this, t);
        floors.push(t);
        return Promise.resolve();
      };
      const sql = state.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
      const exec = sql.exec;
      sql.exec = function (this: unknown, ...a: unknown[]) {
        probing = true;
        void setAlarmAfterRunning(state.storage, 0);
        probing = false;
        return exec.apply(this, a);
      };
      const scheduled = Date.now() + 500;
      try {
        await (i as unknown as SuppliedDeliveryBrokerDO).drive({ scheduledTime: scheduled, retryCount: 0, isRetry: false });
      } finally {
        sql.exec = exec;
        storage.setAlarm = setAlarm;
      }
      return { scheduled, floors };
    });
    expect(floors.length).toBeGreaterThan(0);
    expect(Math.min(...floors)).toBe(scheduled + 1);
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

describe('the on-wake provision reconcile, live (#3704)', () => {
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
    await scopeOf(env.SHADOW_WAKE_SCOPE, s).applyDeliveryMode(t, s, 'live');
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
    expect(await storedIdsIn(broker)).toEqual(asked);
  });

  it("a scope whose only write is its sweeper's report hands that intent to the broker (K-74)", async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `sweep-${t.slice(-6).toLowerCase()}`, name: 'Sweep' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
    await host.admin.activateScope(staff, t, s);
    await scopeOf(env.SHADOW_WAKE_SCOPE, s).applyDeliveryMode(t, s, 'live');
    const scope = env.SHADOW_WAKE_SCOPE.get(env.SHADOW_WAKE_SCOPE.idFromName(s)) as unknown as {
      enqueueSweepRuns(payload: string, requestedBy: string): Promise<string | null>;
    };
    const report = await scope.enqueueSweepRuns(JSON.stringify({ version: null, entries: [] }), JSON.stringify({ kind: 'system' }));
    expect(report).not.toBeNull();
    const broker = brokerOf(env.SHADOW_DELIVERY_BROKER, t);
    await runInDurableObject(broker, (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
    expect(await storedIdsIn(broker)).toEqual([report]);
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
      // D-90 (§5): the broker's own peer delivery, the same way: a literal true beside live, and nothing otherwise.
      { wake: { broker: 'live', brokerPeer: true } },
      { wake: { broker: 'shadow', brokerPeer: true } },
      { wake: { broker: 'live', brokerPeer: 'yes' } },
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
    // K-74: shadow is gone, and a control plane from before that still says it is read as off.
    expect(await kick()).toEqual({ broker: 'off', brokerEnvironment: 'staging' });
    expect(await kick()).toEqual({ platformRequests: 'pass' });
    expect(await kick()).toEqual({ broker: 'live', brokerLake: true, brokerRelay: true });
    expect(await kick()).toEqual({ broker: 'off' });
    expect(await kick()).toEqual({ broker: 'live' });
    expect(await kick()).toEqual({ broker: 'live', brokerPeer: true });
    expect(await kick()).toEqual({ broker: 'off' });
    expect(await kick()).toEqual({ broker: 'live' });
  });
});

/**
 * B18, #4183: a lifted scope refuses at nothing, so a connector backlog past the 256-row ceiling it
 * used to stop at neither holds a delivery back nor refuses a module's `ctx.requestPlatform`.
 * Routing exists on this adapter alone. The backlog is planted in one SQL batch.
 */
describe('a broker-live scope refuses at nothing beside a connector backlog, and only where the switch names its app (B18, #4183)', () => {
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

  /**
   * The twin an app not yet moved needs: `BROKER_SCOPE`'s class binds the platform's broker but not
   * `SUBSTRAT_INTENT_CAPS`, which is a live production scope of a script uploaded before the uploader
   * bound it, or of the issuer whose mail the broker carries. Both of today's caps hold there exactly: a routed delivery waits for room, and the
   * module's intent is refused with the message it always had.
   */
  it('keeps both caps, as they always read, in a live scope whose script carries no intent-caps binding', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const host = new CloudflareScopeHost({ scope: env.BROKER_SCOPE });
    host.registerConnector('signer', 'test.order-placed', async () => undefined, { provider: 'signer' });
    await host.provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
    await scopeOf(env.BROKER_SCOPE, s).applyDeliveryMode(t, s, 'live');
    const stub = env.BROKER_SCOPE.get(env.BROKER_SCOPE.idFromName(s));
    await runInDurableObject(stub, (_i, state: DurableObjectState) => {
      const plant = (kind: string, requestedBy: string, n: number) => {
        for (let i = 0; i < n; i++) {
          state.storage.sql.exec(
            `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
             VALUES (?, ?, '{}', ?, NULL, 'pending', 0, ?)`,
            ulid(),
            kind,
            requestedBy,
            new Date().toISOString(),
          );
        }
      };
      plant('connector:signer', CONNECTOR_DISPATCH_REQUESTED_BY, MAX_PENDING_CONNECTOR_DISPATCHES);
      plant('provision-sibling', JSON.stringify(owner), MAX_PENDING_PLATFORM_REQUESTS);
    });

    const scope = await host.getScope(owner, t, s);
    await scope.invoke('ordered/place', { orderId: ulid() });
    expect(await host.drainDue(t, s)).toMatchObject({ attempted: 0, routedToPlatform: 0, awaitingRoom: 1, deadLettered: 0 });
    await expect(() => scope.invoke('platform/request', { kind: 'provision-sibling', payload: {} })).rejects.toThrow(
      `too many pending platform requests (${MAX_PENDING_PLATFORM_REQUESTS}); retry once some have drained`,
    );
    const held = await runInDurableObject(stub, (_i, state: DurableObjectState) =>
      state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_platform_requests WHERE status = 'pending'`).one().n);
    expect(held).toBe(MAX_PENDING_CONNECTOR_DISPATCHES + MAX_PENDING_PLATFORM_REQUESTS);
  });
});
