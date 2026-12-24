/**
 * K-74: a broker's prune and wake read each message's own stamps (`held`, `settled_at`) rather than
 * walking every delivery kept. A broker opened before the schema step that adds them already holds
 * rows: the step must stamp each as the walk would have judged it, or a settled message is kept past
 * its bound, or one still owed is pruned. The rows read per wake are held in workerd
 * (adapter-cloudflare's broker-wake-rows.test.ts); this is what the stamps decide.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BROKER_SCHEMA } from '../src/broker-schema.js';
import { BrokerStore, type BrokerSql } from '../src/delivery-broker.js';
import { BROKER_TIMING } from '../src/delivery-policy.js';

const NOW = Date.parse('2026-11-28T10:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function open(): { db: DatabaseSync; sql: BrokerSql } {
  const db = new DatabaseSync(':memory:');
  const sql: BrokerSql = {
    run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
    all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
    // The store's transactions here never fail, and node:sqlite nests none: run them inline.
    transaction: (fn) => fn(),
  };
  return { db, sql };
}

describe('the stamps a wake reads, on a broker opened before them', () => {
  it('stamps what each message was, prunes only what is settled past its bound, and stamps what settles after', () => {
    const { db, sql } = open();
    // The broker as it stood before the step: every step but the last.
    sql.run('CREATE TABLE broker_schema (version INTEGER NOT NULL)');
    sql.run('INSERT INTO broker_schema (version) VALUES (?)', BROKER_SCHEMA.length - 1);
    for (const step of BROKER_SCHEMA.slice(0, -1)) for (const s of step.statements) sql.run(s);

    const message = (id: string, receivedAt: number) =>
      sql.run(
        `INSERT INTO broker_messages (id, kind, tenant_id, scope_id, type, body, committed_at, received_at)
         VALUES (?, 'event', 't', 's', 'thing.done', '{}', '2026-11-26T00:00:00Z', ?)`,
        id,
        receivedAt,
      );
    const delivery = (id: string, receiver: string, state: string, at: number) =>
      sql.run(
        `INSERT INTO broker_deliveries (message_id, receiver, state, next_at, dead_at, settled_at) VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        receiver,
        state,
        state === 'pending' ? at : null,
        state === 'dead' ? at : null,
        state === 'delivered' ? at : null,
      );
    // Settled at both receivers two days ago: past its bound.
    message('A-old', NOW - 2 * DAY);
    delivery('A-old', 'live', 'delivered', NOW - 2 * DAY);
    delivery('A-old', 'lake', 'delivered', NOW - 2 * DAY + 5);
    // Settled at one receiver long ago, still owed at the other: kept, whatever its first settle.
    message('B-open', NOW - 2 * DAY);
    delivery('B-open', 'live', 'delivered', NOW - 2 * DAY);
    delivery('B-open', 'lake', 'pending', NOW + HOUR);
    // A dead letter inside its retention: kept.
    message('C-dead', NOW - 2 * DAY);
    delivery('C-dead', 'live', 'delivered', NOW - 2 * DAY);
    delivery('C-dead', 'lake', 'dead', NOW - HOUR);
    // Settled an hour ago: kept until its day is up.
    message('D-recent', NOW - HOUR);
    delivery('D-recent', 'live', 'delivered', NOW - HOUR);
    // Held: owed nothing when it arrived.
    message('E-held', NOW - HOUR);

    // A broker with no receiver: E-held stays held, and the step's stamps are read as they are.
    const store = new BrokerStore(sql, { subscriptions: [], now: () => NOW });
    const stamps = () =>
      Object.fromEntries(
        (db.prepare('SELECT id, held, settled_at FROM broker_messages ORDER BY id').all() as { id: string; held: number | null; settled_at: number | null }[]).map(
          (r) => [r.id, { held: r.held, settledAt: r.settled_at }],
        ),
      );
    expect(stamps()).toEqual({
      'A-old': { held: null, settledAt: NOW - 2 * DAY + 5 },
      'B-open': { held: null, settledAt: null },
      'C-dead': { held: null, settledAt: null },
      'D-recent': { held: null, settledAt: NOW - HOUR },
      'E-held': { held: 1, settledAt: null },
    });
    // The next wake is the oldest settled message's bound, and the prune at it takes that one only.
    expect(store.nextWakeAt()).toBe(NOW - 2 * DAY + 5 + BROKER_TIMING.deliveredRetentionMs);
    store.prune(NOW);
    expect(Object.keys(stamps())).toEqual(['B-open', 'C-dead', 'D-recent', 'E-held']);
    expect(db.prepare("SELECT COUNT(*) AS n FROM broker_deliveries WHERE message_id = 'A-old'").get()).toEqual({ n: 0 });

    // A message's last open delivery settling stamps it, at that settle; one still open elsewhere does not.
    store.delivered('B-open', 'lake', NOW + 10);
    store.discard('C-dead', 'lake', NOW + 20);
    expect(stamps()['B-open']).toEqual({ held: null, settledAt: NOW + 10 });
    expect(stamps()['C-dead']).toEqual({ held: null, settledAt: NOW + 20 });
    expect(store.pending()).toBe(1);

    // Opened again with receivers, the held message is owed to each and is no longer held.
    const owing = new BrokerStore(sql, { subscriptions: [{ name: 'live' }, { name: 'lake' }], now: () => NOW });
    expect(stamps()['E-held']).toEqual({ held: null, settledAt: null });
    expect(owing.pending()).toBe(1);
    expect(owing.stats()).toMatchObject({ depth: 1, oldestAt: NOW - HOUR });
  });
});
