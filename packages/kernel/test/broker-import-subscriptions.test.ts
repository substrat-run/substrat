/**
 * K-74's receiver's half, the two rules no shared suite reaches because each needs a broker reopened
 * over the same database: an import the running version no longer declares, and an event an earlier
 * broker kept in its inbox to deliver on the relay's schedule (the handover step).
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { scopeMovingRefusal, type RelayEnvelope } from '@substrat-run/contracts';
import {
  BrokerRelay,
  IMPORT_SUBSCRIPTION,
  importSubscription,
  importSubscriptionsOf,
  RELAY_SUBSCRIPTION,
  relayedMessageId,
  SCOPE_MOVING_WAIT_MS,
  type RelayImport,
} from '../src/broker-relay.js';
import { BrokerStore, runDeliveryPass, type BrokerSql } from '../src/delivery-broker.js';
import { DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';

const NOW = Date.parse('2026-12-06T10:00:00.000Z');
const FROM = 'billing';
const TYPE = 'invoice.paid';
const DECLARED: RelayImport[] = [{ from: FROM, type: TYPE, delivery: { attempts: 3 } }];

const sqlOf = (db: DatabaseSync): BrokerSql => {
  let depth = 0;
  return {
    run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
    all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
    transaction: <R>(fn: () => R): R => {
      const sp = `sp${depth++}`;
      db.exec(`SAVEPOINT ${sp}`);
      try {
        const out = fn();
        db.exec(`RELEASE ${sp}`);
        return out;
      } catch (err) {
        db.exec(`ROLLBACK TO ${sp}`);
        db.exec(`RELEASE ${sp}`);
        throw err;
      } finally {
        depth--;
      }
    },
  };
};

const envelope = (id = ulid()): RelayEnvelope =>
  ({
    tenantId: 'tenant-a',
    caller: { app: FROM, scopeId: 'scope-billing', actor: 'app' },
    target: { app: 'crm', scopeId: 'scope-crm' },
    message: { id, kind: 'event', scopeId: 'scope-billing', type: TYPE, body: { event: { id } }, committedAt: new Date(NOW).toISOString() },
  }) as unknown as RelayEnvelope;

/** One deployed version's broker over `sql`: the relay, the store with its import subscriptions, and what reached the scope. */
const opened = (sql: BrokerSql, imports: readonly RelayImport[], deliver: (e: RelayEnvelope) => Promise<void>) => {
  let store: BrokerStore | null = null;
  const relay = new BrokerRelay(sql, {
    store: () => store!,
    imports,
    now: () => NOW,
    retryMs: [0],
    log: () => {},
    router: { subscribers: async () => [], forward: async () => ({ outcome: 'accepted', duplicate: false }) },
    exports: { exportOne: async () => ({ outcome: 'unexported' }) },
    local: { deliver },
    resume: { resume: async () => {} },
  });
  const specs = importSubscriptionsOf(imports, { backoff: { initialMs: 0 }, jitter: 0 });
  store = new BrokerStore(sql, { subscriptions: [{ name: RELAY_SUBSCRIPTION }, ...specs], now: () => NOW });
  const receivers = { [RELAY_SUBSCRIPTION]: relay.receiver(), ...Object.fromEntries(specs.map((s) => [s.name, relay.importReceiver()])) };
  return { relay, store, pass: () => runDeliveryPass(store!, receivers, () => NOW) };
};

describe("K-74's receiver's half, across a broker reopened over its own database", () => {
  it('waits out a move that holds the receiving scope, as no attempt of an event that is never repeated', async () => {
    const once: RelayImport[] = [{ from: FROM, type: TYPE, delivery: { attempts: 1, repeatSafe: false } }];
    const reached: string[] = [];
    let moving = true;
    const broker = opened(sqlOf(new DatabaseSync(':memory:')), once, async (e) => {
      if (moving) throw scopeMovingRefusal();
      reached.push(e.message.id);
    });
    const sent = envelope();
    broker.relay.accept(sent);
    await broker.pass();
    expect(broker.store.deadLetters({}, NOW)).toEqual([]);
    moving = false;
    await runDeliveryPass(broker.store, { [importSubscription(FROM, TYPE)]: broker.relay.importReceiver() }, () => NOW + SCOPE_MOVING_WAIT_MS);
    expect(reached).toEqual([sent.message.id]);
  });

  it('moves what a dropped import left open to the undeclared subscription, where it is delivered or resent', async () => {
    const sql = sqlOf(new DatabaseSync(':memory:'));
    const pending = envelope();
    const refused = envelope();
    // The version that declares the import: one event refused for good, one not yet attempted.
    const v1 = opened(sql, DECLARED, async (e) => {
      if (e.message.id === refused.message.id) throw new DeliveryFailure('the door refused it', { permanent: true });
    });
    v1.relay.accept(refused);
    await v1.pass();
    v1.relay.accept(pending);
    expect(v1.store.deadLetters({}, NOW).map((d) => d.receiver)).toEqual([importSubscription(FROM, TYPE)]);

    // The next version imports nothing: both rows follow to the subscription it still has.
    const reached: string[] = [];
    const v2 = opened(sql, [], async (e) => void reached.push(e.message.id));
    expect(await v2.pass()).toMatchObject({ delivered: 1 });
    expect(reached).toEqual([pending.message.id]);
    const dead = v2.store.deadLetters({}, NOW);
    expect(dead.map((d) => [d.messageId, d.receiver])).toEqual([[relayedMessageId(FROM, refused.message.id), IMPORT_SUBSCRIPTION]]);
    expect(v2.store.resend(dead[0]!.messageId, IMPORT_SUBSCRIPTION, NOW)).toBe(1);
    await v2.pass();
    expect(reached).toEqual([pending.message.id, refused.message.id]);
  });

  it("hands an event an earlier broker kept in its inbox to the store, under the import's subscription", async () => {
    const sql = sqlOf(new DatabaseSync(':memory:'));
    const reached: string[] = [];
    const broker = opened(sql, DECLARED, async (e) => void reached.push(e.message.id));
    // As a broker from before the receiver's half stored it: due from the inbox, on the relay's schedule.
    const kept = envelope();
    sql.run(
      `INSERT INTO broker_relay_inbox (caller_app, id, kind, envelope_body, received_at, next_at, refusal, settled_at)
       VALUES (?, ?, 'event', ?, ?, ?, NULL, NULL)`,
      FROM,
      kept.message.id,
      JSON.stringify(kept),
      NOW,
      NOW,
    );
    // The relay's pass delivers nothing itself: it hands the event over, and the store delivers it.
    expect(await broker.relay.pass()).toMatchObject({ delivered: 0, failed: 0 });
    expect(reached).toEqual([]);
    expect(await broker.pass()).toMatchObject({ delivered: 1 });
    expect(reached).toEqual([kept.message.id]);
    // A repeat of it from the router is answered as the first, and stores nothing twice.
    expect(broker.relay.accept(kept)).toEqual({ outcome: 'accepted', duplicate: true });
    expect(await broker.pass()).toMatchObject({ delivered: 0 });
  });
});
