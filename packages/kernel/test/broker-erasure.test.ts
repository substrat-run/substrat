/**
 * #3484: a subject's erasure reaching the delivery broker's stored messages, at the store both
 * adapters share. The contract suite (`delivery-broker-suite.ts`) drives the same through a real
 * scope's erasure on each adapter; this file holds what only the store can be made to show: every
 * stored state (dead letters included), an erasure landing inside a delivery pass, and the
 * fail-closed reads.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SWEEP_RUNS_KIND } from '@substrat-run/contracts';
import { BROKER_CONTENT_COLUMNS } from '../src/broker-erasure.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { ulid } from '../src/ulid.js';

const T = 'tenant-a';
const S = 'scope-a';
const ALICE = ulid();
const BOB = ulid();
const AT = '2026-11-28T10:00:00.000Z';
const NOW = Date.parse(AT);

const open = (): { db: DatabaseSync; sql: BrokerSql } => {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    db,
    sql: {
      run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
      all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
      // Nests, as `BrokerSql` requires: a savepoint per level.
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
    },
  };
};

/** A store with one receiver, `default`, that never pauses within a test. */
const delivering = (sql: BrokerSql) =>
  new BrokerStore(sql, { subscriptions: [{ name: 'default' }], timing: { pauseAfterFailures: 1_000 }, now: () => NOW });

/** An outbox row as the scope's handoff reads it. */
const event = (subject: string | null, secret: string, scope = S): BrokerMessage =>
  messagesOf(
    'event',
    [
      {
        id: ulid(),
        type: 'thing.happened',
        subject_id: subject,
        pii_class: subject ? 'pseudonymous' : 'none',
        payload: JSON.stringify({ secret }),
        occurred_at: AT,
      },
    ],
    { tenantId: T, scopeId: scope },
  )[0]!;

/** An intent journal row as the handoff reads it. */
const intent = (kind: string, payload: unknown): BrokerMessage =>
  messagesOf('intent', [{ id: ulid(), kind, payload: JSON.stringify(payload), requested_at: AT }], { tenantId: T, scopeId: S })[0]!;

/** Each message's body, and every receiver's error text about it. */
const stored = (db: DatabaseSync) =>
  db
    .prepare(
      `SELECT m.id, m.body, group_concat(d.last_error, ' ') AS last_error
         FROM broker_messages m LEFT JOIN broker_deliveries d ON d.message_id = m.id GROUP BY m.id ORDER BY m.id`,
    )
    .all() as { id: string; body: string; last_error: string | null }[];

describe('subject erasure in the broker store (#3484)', () => {
  it('rewrites every copy of the subject in every state, dead letters included, and nothing else', async () => {
    const { db, sql } = open();
    const store = delivering(sql);
    const delivered = event(ALICE, 'alice-delivered');
    const retrying = event(ALICE, 'alice-retrying');
    const dead = event(ALICE, 'alice-dead');
    const due = event(ALICE, 'alice-due');
    // A connector delivery's intent carries the whole event, as the spine's journal row does.
    const carried = intent('connector:acme', { subjectId: ALICE, piiClass: 'pseudonymous', payload: { secret: 'alice-carried' } });
    const sweep = intent(SWEEP_RUNS_KIND, { entries: [{ error: `failed for ${ALICE}: alice-swept` }] });
    const bobs = event(BOB, 'bob-keeps');
    // The spine spares an unclassified event even when it names the subject, so its copy is spared.
    const unclassified = { ...event(null, `mentions ${ALICE}`) };
    store.accept([delivered, retrying, dead, due, carried, sweep, bobs, unclassified], NOW);
    store.delivered(delivered.id, 'default', NOW);
    store.failed(retrying.id, 'default', { kind: 'retry', error: 'receiver said: alice-retrying is invalid' }, NOW);
    // A refusal the receiver does not retry: dead-lettered at once (#3470).
    expect(store.failed(dead.id, 'default', { kind: 'fail', error: 'rejected alice-dead' }, NOW)).toBe('dead');
    // …and a broker with no receiver, holding.
    const held = open();
    const holding = new BrokerStore(held.sql, { subscriptions: [], now: () => NOW });
    const parked = event(ALICE, 'alice-held');
    holding.accept([parked], NOW);

    const target = { tenantId: T, scopeId: S, subjectId: ALICE, at: AT };
    expect(store.eraseSubject(target)).toEqual({ messages: 6 });
    expect(holding.eraseSubject(target)).toEqual({ messages: 1 });

    const after = stored(db);
    for (const row of [...after, ...stored(held.db)]) {
      expect(`${row.body} ${row.last_error ?? ''}`).not.toMatch(/alice-/);
    }
    const byId = new Map(after.map((r) => [r.id, r]));
    expect(JSON.parse(byId.get(due.id)!.body)).toMatchObject({ id: JSON.parse(due.body).id, subject_id: ALICE, payload: null });
    expect(byId.get(retrying.id)!.last_error).toMatch(/redacted by subject erasure/);
    expect(byId.get(dead.id)!.last_error).toMatch(/redacted by subject erasure/);
    expect(byId.get(bobs.id)!.body).toBe(bobs.body);
    expect(byId.get(unclassified.id)!.body).toBe(unclassified.body);
    // A retry, and a dead letter resent, deliver what the store now holds.
    expect(store.resend(dead.id, undefined, NOW)).toBe(1);
    const got: BrokerMessage[] = [];
    await runDeliveryPass(store, { default: { deliver: async (m) => void got.push(m) } }, () => NOW + 60 * 60_000);
    expect(got.map((m) => m.id)).toEqual(expect.arrayContaining([retrying.id, dead.id]));
    for (const m of got) expect(m.body).not.toMatch(/alice-/);
    // Idempotent: a re-run finds nothing left to rewrite.
    expect(store.eraseSubject(target)).toEqual({ messages: 0 });
  });

  it("shows no erased subject's content in the dead-letter view, even for a body that reached storage unscreened (#3474)", () => {
    const { db, sql } = open();
    const store = delivering(sql);
    const erased = event(ALICE, 'alice-dead');
    const kept = event(BOB, 'bob-dead');
    store.accept([erased, kept], NOW);
    for (const m of [erased, kept]) store.failed(m.id, 'default', { kind: 'fail', error: 'rejected' }, NOW);
    store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
    // A row some later path stored without the screen: the read's own screen is what catches it.
    const planted = event(ALICE, 'alice-planted');
    db.prepare(
      `INSERT INTO broker_messages (id, kind, tenant_id, scope_id, type, body, committed_at, received_at) VALUES (?, 'event', ?, ?, ?, ?, ?, ?)`,
    ).run(planted.id, T, S, planted.type, planted.body, AT, NOW);
    db.prepare(`INSERT INTO broker_deliveries (message_id, receiver, state, attempts, dead_at) VALUES (?, 'default', 'dead', 1, ?)`).run(planted.id, NOW);

    const view = store.deadLetters({ content: true }, NOW);
    expect(view.map((d) => d.messageId).sort()).toEqual([erased.id, kept.id, planted.id].sort());
    expect(JSON.stringify(view)).not.toMatch(/alice-/);
    expect(view.find((d) => d.messageId === kept.id)!.body).toBe(kept.body);
    // Without content, no body at all.
    expect(store.deadLetters({}, NOW).every((d) => d.body === undefined)).toBe(true);
  });

  it('refuses an erased subject at a late handoff, storing it redacted and still acknowledging it', () => {
    const { db, sql } = open();
    const store = new BrokerStore(sql, { subscriptions: [], now: () => NOW });
    // Read by the scope before its spine was redacted, arriving after the broker's erasure.
    const stale = event(ALICE, 'alice-late');
    const otherScope = event(ALICE, 'alice-elsewhere', 'scope-b');
    store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
    expect(store.accept([stale, otherScope], NOW)).toEqual({ acked: [stale.id, otherScope.id] });
    const rows = new Map(stored(db).map((r) => [r.id, r.body]));
    expect(JSON.parse(rows.get(stale.id)!)).toMatchObject({ subject_id: ALICE, payload: null });
    // Erasure is per scope: the same subject in another scope was not asked for.
    expect(rows.get(otherScope.id)).toBe(otherScope.body);
  });

  it('delivers the rest of a pass redacted when an erasure lands while it runs', async () => {
    const { sql } = open();
    const store = delivering(sql);
    const first = event(ALICE, 'alice-first');
    const second = event(ALICE, 'alice-second');
    store.accept([first, second], NOW);
    const got: BrokerMessage[] = [];
    await runDeliveryPass(
      store,
      {
        default: {
          async deliver(m) {
            got.push(m);
            // The erasure interleaves while the receiver is awaited, as it can on the Durable Object.
            if (got.length === 1) store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
          },
        },
      },
      () => NOW,
    );
    expect(got.map((m) => m.id)).toEqual([first.id, second.id]);
    expect(got[1]!.body).not.toMatch(/alice-/);
  });

  it('fails closed: a body it cannot read is replaced whole, and an unreadable tombstone refuses the handoff', () => {
    const { db, sql } = open();
    const store = new BrokerStore(sql, { subscriptions: [], now: () => NOW });
    const garbled: BrokerMessage = { ...event(ALICE, 'x'), body: `not json ${ALICE} alice-garbled` };
    store.accept([garbled], NOW);
    expect(store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT })).toEqual({ messages: 1 });
    expect(stored(db)[0]!.body).not.toMatch(/alice-/);
    expect(store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT })).toEqual({ messages: 0 });

    db.exec('DROP TABLE broker_erased_subjects');
    expect(() => store.accept([event(BOB, 'bob')], NOW)).toThrow();
  });

  it('names every broker column that keeps a body, payload or error in BROKER_CONTENT_COLUMNS', () => {
    const { db, sql } = open();
    delivering(sql);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((t) => t.name);
    const holding = tables.flatMap((table) =>
      (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as { name: string }[])
        .filter((c) => /body|payload|error/.test(c.name))
        .map((c) => `${table}.${c.name}`),
    );
    expect(holding.sort()).toEqual(BROKER_CONTENT_COLUMNS.map((c) => `${c.table}.${c.column}`).sort());
  });
});
