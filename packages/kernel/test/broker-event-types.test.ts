/**
 * K-74: a subscription that carries only some event types (`BrokerSubscriptionSpec.eventTypes`, the
 * pure host's relay edges) is owed nothing else — so a message it never carries can hold none of
 * its ordered lanes and fill none of its dead letters — on a handoff and on a reopen's backfill alike,
 * while an unfiltered receiver beside it is owed everything, as before: there, an expired head
 * dead-letters and stops its ordered lane, which is what the filter spares the edge.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BrokerStore, runDeliveryPass, type BrokerMessage, type BrokerSql, type BrokerSubscriptionSpec } from '../src/delivery-broker.js';

const T = 'tenant-a';
const S = 'scope-a';
const AT = Date.parse('2026-12-05T10:00:00.000Z');

const open = (): BrokerSql => {
  const db = new DatabaseSync(':memory:');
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

const message = (id: string, kind: BrokerMessage['kind'], type: string, extra: Partial<BrokerMessage> = {}): BrokerMessage => ({
  id,
  kind,
  tenantId: T,
  scopeId: S,
  type,
  body: JSON.stringify({ id, type }),
  committedAt: new Date(AT).toISOString(),
  key: 'k1',
  ...extra,
});

// One ordering key, in id order: an unrelated event that expires before the first pass, an intent
// whose type text is the subscribed type, then the subscribed event.
const unrelated = message('01-unrelated', 'event', 'crm.noted', { expiresAt: AT + 1 });
const intent = message('02-intent', 'intent', 'crm.signed');
const subscribed = message('03-subscribed', 'event', 'crm.signed');

const SUBSCRIPTIONS: BrokerSubscriptionSpec[] = [
  { name: 'edge', policy: { ordered: true }, eventTypes: ['crm.signed'] },
  { name: 'none', eventTypes: [] },
  { name: 'hook', policy: { ordered: true } },
];

describe('a subscription that carries only some event types (K-74)', () => {
  it.each([
    ['handed off to it', (sql: BrokerSql) => new BrokerStore(sql, { subscriptions: SUBSCRIPTIONS, now: () => AT })],
    [
      'held before it existed, and owed on reopen',
      (sql: BrokerSql) => {
        // A store with no receivers holds what it accepts; reopened with them, it owes what it held.
        new BrokerStore(sql, { subscriptions: [], now: () => AT }).accept([unrelated, intent, subscribed], AT);
        return new BrokerStore(sql, { subscriptions: SUBSCRIPTIONS, now: () => AT });
      },
    ],
  ])('is owed only its types, %s, so its lane carries the subscribed event', async (how, build) => {
    const sql = open();
    const store = build(sql);
    if (how === 'handed off to it') store.accept([unrelated, intent, subscribed], AT);
    const got: Record<string, string[]> = { edge: [], none: [], hook: [] };
    const receivers = Object.fromEntries(
      Object.keys(got).map((name) => [name, { deliver: async (m: BrokerMessage) => void got[name]!.push(m.id) }]),
    );
    const later = AT + 60_000;
    for (let i = 0; i < 3; i++) await runDeliveryPass(store, receivers, () => later);

    expect(got).toEqual({ edge: [subscribed.id], none: [], hook: [] });
    const deadAt = (receiver: string) => store.deadLetters({ receiver }, later).map((d) => d.messageId);
    expect(deadAt('edge')).toEqual([]);
    expect(deadAt('none')).toEqual([]);
    // The unfiltered receiver on the same key is owed the expired event, as before: it dead-letters
    // at the head and the lane stays stopped behind it, the intent and the subscribed event waiting.
    expect(deadAt('hook')).toEqual([unrelated.id]);
  });
});
