/**
 * K-74 on the pure host: the shared handoff suite over `InProcessDeliveryBroker`, plus what only this
 * adapter decides — that a host given no broker hands off nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import {
  brokerRelayContractSuite,
  contractTestBareOps,
  createRelayTestNetwork,
  deliveryBrokerContractSuite,
  orderedSenderMod,
  RELAY_RECEIVER,
  RELAY_SENDER,
  RELAY_UNBROKERED,
  relayReceiverMod,
  relaySenderMod,
  setUpRelayScopes,
  type RelayBrokerHandle,
  type RelayTestNetwork,
} from '@substrat-run/contract-tests';
import { brokerName, DeliveryFailure, previewScopeSlug, relayScopeEnds, ulid, webCryptoSecretBox, type BrokerMessage, type DeliveryBroker } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

const bareHost = (options: ConstructorParameters<typeof SqliteScopeHost>[0]) => {
  const host = new SqliteScopeHost(options);
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return host;
};

deliveryBrokerContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-'));
  const received: BrokerMessage[] = [];
  let refusals = 0;
  let failures = 0;
  let erasureRefusals = 0;
  let rejections = 0;
  const refused: BrokerMessage[][] = [];
  const brokers = new Map<string, InProcessDeliveryBroker>();
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      b = new InProcessDeliveryBroker({
        // On a file, so the suite can read what it stores off its own tables (`stored`).
        file: join(dir, `broker-${tenant}.sqlite`),
        // Every retry due at once: the suite runs passes back to back, on no clock of its own. In
        // order per the sender's key (#3488).
        policy: { backoff: { initialMs: 0 }, jitter: 0, ordered: true },
        receiver: {
          async deliver(m) {
            if (failures > 0) {
              failures--;
              throw new Error('receiver down');
            }
            if (rejections > 0) {
              rejections--;
              // Its text echoes the payload, as a receiver's error can.
              throw new DeliveryFailure(`receiver refused ${m.body}`, { permanent: true });
            }
            received.push(m);
          },
        },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  // The broker as a scope reaches it, refusing on request as an unreachable one would.
  const reached = (tenant: string): DeliveryBroker => ({
    handOff: async (messages) => {
      if (refusals > 0) {
        refusals--;
        refused.push([...messages]);
        throw new Error('broker unreachable');
      }
      return brokerOf(tenant).handOff(messages);
    },
    marks: (t, s) => brokerOf(tenant).marks(t, s),
    eraseSubject: async (target) => {
      if (erasureRefusals > 0) {
        erasureRefusals--;
        throw new Error('broker unreachable');
      }
      return brokerOf(tenant).eraseSubject(target);
    },
  });
  const host = bareHost({
    dir,
    deliveryBroker: ({ tenantId: t }) => reached(t),
    // #3484: the erasure cases probe the subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)),
  });
  host.registerModule(orderedSenderMod);
  return {
    host,
    received: () => received,
    refuseHandoffs: (n) => void (refusals = n),
    failDeliveries: (n) => void (failures = n),
    retryHandoffs: (t, s) => host.retryHandoffs(t, s),
    deliverDue: async (t: TenantId) => void (await brokerOf(t).deliverDue()),
    refusedHandoffs: () => refused,
    lateHandoff: async (t, messages) => void (await brokerOf(t).handOff(messages)),
    refuseErasures: (n) => void (erasureRefusals = n),
    rejectDeliveries: (n) => void (rejections = n),
    stored: async (t) => {
      brokerOf(t);
      const db = new Database(join(dir, `broker-${t}.sqlite`), { readonly: true });
      try {
        return (db.prepare(
          `SELECT m.id, m.scope_id, m.body, group_concat(d.last_error, ' ') AS last_error
              FROM broker_messages m LEFT JOIN broker_deliveries d ON d.message_id = m.id GROUP BY m.id ORDER BY m.id`,
        ).all() as {
          id: string;
          scope_id: string;
          body: string;
          last_error: string | null;
        }[]).map((r) => ({ id: r.id, scopeId: r.scope_id, body: r.body, lastError: r.last_error }));
      } finally {
        db.close();
      }
    },
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

describe("a named environment's broker after a restart (#3639): adapter-sqlite", () => {
  it('erases from the broker the environment handed off to, after it was taken back to no effects and the host restarted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-env-'));
    const brokers = new Map<string, InProcessDeliveryBroker>();
    const fileOf = (name: string) => join(dir, `broker-${name.replace(/[/@]/g, '_')}.sqlite`);
    const brokerFor = ({ tenantId: t, environment }: { tenantId: string; environment: string }) => {
      const name = brokerName(t, 'broker-vertical', environment);
      let b = brokers.get(name);
      if (!b) brokers.set(name, (b = new InProcessDeliveryBroker({ file: fileOf(name) })));
      return b;
    };
    const open = () => bareHost({ dir, deliveryBroker: brokerFor, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const [install, staging] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
    const env = { tenantId: t, vertical: 'broker-vertical', name: 'staging' };
    const bodies = (name: string) => {
      const db = new Database(fileOf(name), { readonly: true });
      try {
        return (db.prepare('SELECT body FROM broker_messages').all() as { body: string }[]).map((r) => r.body).join('\n');
      } finally {
        db.close();
      }
    };
    try {
      const first = open();
      await first.admin.createTenant(staff, { id: t, slug: 'env-restart', name: 'Env restart' });
      await first.provisionScope(staff, { tenantId: t, scopeId: install, vertical: 'broker-vertical' });
      await first.admin.activateScope(staff, t, install);
      await first.provisionScope(staff, {
        tenantId: t,
        scopeId: staging,
        vertical: 'broker-vertical',
        kind: 'preview',
        slug: previewScopeSlug('broker-vertical', 'staging'),
        forkedFrom: install,
        forkedAt: new Date().toISOString(),
      });
      await first.admin.activateScope(staff, t, staging);
      await first.admin.defineEnvironment(staff, env);
      await first.admin.setEnvironmentEffects(staff, env, 'own-connections');
      const subject = ulid();
      await (await first.getScope(principalId.parse(ulid()), t, staging)).invoke('test/emit-event', { subject, secret: 'erased-staging' });
      expect(bodies(brokerName(t, 'broker-vertical', 'staging'))).toContain('erased-staging');
      await first.admin.setEnvironmentEffects(staff, env, 'none');
      await first.close();

      const second = open();
      try {
        await second.admin.shredSubject(staff, t, staging, dataSubjectId.parse(subject));
        expect(bodies(brokerName(t, 'broker-vertical', 'staging'))).not.toContain('erased-staging');
      } finally {
        await second.close();
      }
    } finally {
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('delivery broker off (K-74): adapter-sqlite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-off-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('a host given no broker hands off nothing, and retrying is a no-op', async () => {
    const host = bareHost({ dir });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'broker-off', name: 'Broker Off' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
    await host.admin.activateScope(staff, t, s);
    const stub = await host.getScope(principalId.parse(ulid()), t, s);
    await stub.invoke('test/emit-event', {});
    await expect(host.retryHandoffs(t, s)).resolves.toBeUndefined();
    await host.close();
  });
});

describe('the in-process broker (K-74)', () => {
  it('stores a repeated handoff once, acknowledges it again, and keeps the marks', async () => {
    const broker = new InProcessDeliveryBroker();
    const m: BrokerMessage = {
      id: ulid(),
      kind: 'event',
      tenantId: 't',
      scopeId: 's',
      type: 'x.happened',
      body: '{}',
      committedAt: '2026-11-27T10:00:00.000Z',
    };
    expect(await broker.handOff([m])).toEqual({ acked: [m.id] });
    expect(await broker.handOff([m])).toEqual({ acked: [m.id] });
    expect(broker.pending()).toBe(1);
    expect(await broker.marks('t', 's')).toEqual({ event: m.id });
    broker.close();
  });

  const message = (): BrokerMessage => ({
    id: ulid(),
    kind: 'event',
    tenantId: 't',
    scopeId: 's',
    type: 'x',
    body: '{}',
    committedAt: '2026-11-28T10:00:00.000Z',
  });

  it('runs overlapping delivery passes one at a time, so a message reaches the receiver once', async () => {
    const delivered: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const broker = new InProcessDeliveryBroker({
      receiver: {
        async deliver(m) {
          await gate;
          delivered.push(m.id);
        },
      },
    });
    const m = message();
    await broker.handOff([m]);
    const first = broker.deliverDue();
    const second = broker.deliverDue();
    release();
    await Promise.all([first, second]);
    expect(delivered).toEqual([m.id]);
    broker.close();
  });

  it('makes the rows it held without a receiver due once it is opened with one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-held-'));
    const file = join(dir, 'broker.sqlite');
    const m = message();
    const holding = new InProcessDeliveryBroker({ file });
    await holding.handOff([m]);
    holding.close();
    const delivered: string[] = [];
    const delivering = new InProcessDeliveryBroker({ file, receiver: { deliver: async (x) => void delivered.push(x.id) } });
    expect(await delivering.deliverDue()).toMatchObject({ delivered: 1 });
    expect(delivered).toEqual([m.id]);
    delivering.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('after its last delivery, still says when the delivered row is to be pruned', async () => {
    let now = Date.parse('2026-11-28T10:00:00Z');
    const broker = new InProcessDeliveryBroker({ now: () => now, receiver: { deliver: async () => {} } });
    await broker.handOff([{ id: ulid(), kind: 'event', tenantId: 't', scopeId: 's', type: 'x', body: '{}', committedAt: '2026-11-28T10:00:00.000Z' }]);
    const delivered = now;
    const pass = await broker.deliverDue();
    expect(pass).toMatchObject({ delivered: 1, failed: 0 });
    // The row is kept for a duplicate handoff to find, and the pass says when its bound runs out.
    expect(pass.nextAt).toBeGreaterThan(delivered);
    now = pass.nextAt!;
    // At that moment the row is pruned, and a broker holding nothing has no next wake.
    expect(await broker.deliverDue()).toEqual({ delivered: 0, failed: 0, deadLettered: 0, nextAt: null });
    broker.close();
  });
});

/** The sending and receiving apps' brokers over `network`'s router, as the shared suite drives them. */
const relayBrokers = (network: RelayTestNetwork) => {
  const brokers = new Map<string, InProcessDeliveryBroker>();
  for (const app of [RELAY_SENDER, RELAY_RECEIVER]) {
    // Every retry due at once, the relay subscription's and the relay's own: the suite runs passes
    // back to back, on its own clock.
    const seams = network.seamsFor(app);
    const broker = new InProcessDeliveryBroker({
      now: seams.now,
      relay: { ...seams, retryMs: [0], policy: { backoff: { initialMs: 0 }, jitter: 0 }, importPolicy: { backoff: { initialMs: 0 }, jitter: 0 } },
    });
    brokers.set(app, broker);
    network.attach(app, (envelope) => broker.acceptRelayed(envelope));
  }
  network.attach(RELAY_UNBROKERED, null);
  const handle = (app: string): RelayBrokerHandle => {
    const b = brokers.get(app)!;
    return {
      handOff: (m, options) => b.handOff(m, options),
      request: (r) => b.request(r),
      reply: (r) => b.reply(r),
      waitOf: (id) => b.waitOf(id),
      relayHops: (id) => b.relayHops(id),
      deadLetters: async () => b.deadLetters(),
      pass: async () => void (await b.deliverDue()),
    };
  };
  return { handle, close: () => brokers.forEach((b) => b.close()) };
};

brokerRelayContractSuite('adapter-sqlite', async () => {
  const network = createRelayTestNetwork();
  const { handle, close } = relayBrokers(network);
  return { network, broker: handle, cleanup: async () => close() };
});

// #3492: the same suite over real scopes. Two deployments over one directory, the sending app's
// and the receiving app's, each broker relaying through its own host's ends.
brokerRelayContractSuite(
  'adapter-sqlite',
  async () => {
    const network = createRelayTestNetwork();
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-relay-'));
    const sender = new SqliteScopeHost({ dir });
    sender.registerModule(relaySenderMod);
    const receiver = new SqliteScopeHost({ dir });
    receiver.registerModule(relayReceiverMod);
    const scopes = await setUpRelayScopes(
      { tenantId: network.tenantId, senderScope: network.scopes[RELAY_SENDER]!, receiverScope: network.scopes[RELAY_RECEIVER]! },
      { sender, receiver },
    );
    const actor = platformActorId.parse(ulid());
    network.useEnds(RELAY_SENDER, relayScopeEnds(sender.relayScopeDoors(actor)));
    // The receiving app's host code takes a request and answers it later, as the suite does.
    network.useEnds(RELAY_RECEIVER, relayScopeEnds(receiver.relayScopeDoors(actor, async () => {})));
    const { handle, close } = relayBrokers(network);
    return {
      network,
      broker: handle,
      scopes,
      cleanup: async () => {
        close();
        await sender.close();
        await receiver.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  { scopes: true },
);
