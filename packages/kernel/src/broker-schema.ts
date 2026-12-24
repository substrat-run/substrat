/**
 * The delivery broker's own tables (K-74), as ordered steps. Not spine: no scope holds them, and
 * module code never reaches them. Both adapters' brokers open the same `BrokerStore` over their own
 * SQLite, so this list is the one schema both run.
 *
 * **Append only.** A broker that already ran a step never runs it again, and a step is never edited
 * once it merged: `broker_schema` records how many have run, and the store runs the rest, each in
 * its own transaction, when it opens. A new column or table is a new step at the end. A step written
 * in a branch that another merges before is renumbered by moving it to the end, exactly as a
 * decision record is.
 *
 * Step 1 is A1's tables as #3483 shipped them, `IF NOT EXISTS`, so a broker opened before the steps
 * existed (it has the tables and no `broker_schema`) runs it as a no-op and continues at step 2.
 */
import type { BrokerSql } from './delivery-broker.js';

/** One step: statements run in order, in one transaction. */
export interface BrokerSchemaStep {
  /** Who added it, for the reader: the issue it came with. */
  readonly by: string;
  readonly statements: readonly string[];
}

export const BROKER_SCHEMA: readonly BrokerSchemaStep[] = [
  {
    by: '#3467 (A1): messages and the handoff marks',
    statements: [
      `CREATE TABLE IF NOT EXISTS broker_messages (
         id TEXT PRIMARY KEY,
         kind TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         type TEXT NOT NULL,
         body TEXT NOT NULL,
         committed_at TEXT NOT NULL,
         received_at INTEGER NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         next_at INTEGER,
         last_error TEXT,
         delivered_at INTEGER
       )`,
      'CREATE INDEX IF NOT EXISTS broker_messages_due ON broker_messages (next_at) WHERE next_at IS NOT NULL',
      `CREATE TABLE IF NOT EXISTS broker_marks (
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         mark TEXT NOT NULL,
         PRIMARY KEY (tenant_id, scope_id, kind)
       )`,
    ],
  },
  {
    by: '#3470 (A4): a delivery per (message, receiver), a breaker per receiver, the ordering key',
    statements: [
      // The sender's ordering key (RFC §4.5). NULL: the message is unordered at every receiver.
      'ALTER TABLE broker_messages ADD COLUMN ordering_key TEXT',
      // One row per (message, receiver) the message is for. A message with none is held: the broker
      // had no receiver when it arrived. The message row keeps the content; this keeps the fate.
      `CREATE TABLE broker_deliveries (
         message_id TEXT NOT NULL,
         receiver TEXT NOT NULL,
         -- the message's ordering key when this receiver's subscription asks for order, else NULL
         lane TEXT,
         -- 'pending' | 'delivered' | 'dead' | 'discarded' | 'expired'
         state TEXT NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         -- pending: epoch ms of the next attempt. NULL in every other state
         next_at INTEGER,
         last_error TEXT,
         -- the receiver's HTTP status on the last failure, when it gave one
         last_status INTEGER,
         -- dead: when the broker gave up on it
         dead_at INTEGER,
         -- delivered, discarded, expired: when it settled
         settled_at INTEGER,
         -- how many times a dead letter was resent
         resends INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (message_id, receiver)
       )`,
      "CREATE INDEX broker_deliveries_due ON broker_deliveries (next_at) WHERE state = 'pending'",
      // A lane's head: the lowest message id still pending or dead, per (receiver, lane).
      `CREATE INDEX broker_deliveries_lane ON broker_deliveries (receiver, lane, message_id)
         WHERE lane IS NOT NULL AND state IN ('pending', 'dead')`,
      "CREATE INDEX broker_deliveries_dead ON broker_deliveries (dead_at) WHERE state = 'dead'",
      // The pause per receiver (circuit breaker) and its slow-down (429, Retry-After).
      `CREATE TABLE broker_receivers (
         receiver TEXT PRIMARY KEY,
         -- consecutive failures that count toward the pause; a success or a refusal resets it
         failures INTEGER NOT NULL DEFAULT 0,
         -- 1 while paused: once blocked_until passes, the next send is the one probe
         open INTEGER NOT NULL DEFAULT 0,
         -- the pause now in force, which a failed probe grows
         pause_ms INTEGER,
         -- epoch ms before which nothing is sent: a pause, or a slow-down
         blocked_until INTEGER
       )`,
      // A1's single receiver becomes the subscription named 'default'; its state moves over.
      `INSERT INTO broker_deliveries (message_id, receiver, state, attempts, next_at, last_error, settled_at)
         SELECT id, 'default',
                CASE WHEN delivered_at IS NOT NULL THEN 'delivered' ELSE 'pending' END,
                attempts,
                CASE WHEN delivered_at IS NULL THEN next_at END,
                last_error,
                delivered_at
           FROM broker_messages WHERE delivered_at IS NOT NULL OR next_at IS NOT NULL`,
      'DROP INDEX broker_messages_due',
      'ALTER TABLE broker_messages DROP COLUMN attempts',
      'ALTER TABLE broker_messages DROP COLUMN next_at',
      'ALTER TABLE broker_messages DROP COLUMN last_error',
      'ALTER TABLE broker_messages DROP COLUMN delivered_at',
    ],
  },
  {
    by: '#3484: subject erasure, the tombstone a late handoff is screened against',
    statements: [
      // One row per erased (tenant, scope, subject), kept for good (`broker-erasure.ts`).
      `CREATE TABLE broker_erased_subjects (
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         subject_id TEXT NOT NULL,
         erased_at TEXT NOT NULL,
         PRIMARY KEY (tenant_id, scope_id, subject_id)
       )`,
    ],
  },
  {
    by: '#3469 (A3): broker to broker, and request-reply',
    // The relay's tables (`broker-relay.ts`). None is the store's, and the store reads none of them.
    // - broker_relay_hops: the sending side of an event, one row per (message, receiving app). The
    //   row with app = '' records that the subscribers were resolved, so a retry asks only when not.
    // - broker_relay_outgoing: the requests and replies this broker originates (no outbox row has them).
    // - broker_relay_inbox: what another app's broker relayed here, once per (calling app, id). A
    //   reply settles as it arrives; refusal keeps why one was refused, so a repeat is answered alike.
    // - broker_waits: who waits for which request, until when, and what they were handed.
    statements: [
      `CREATE TABLE broker_relay_hops (
         message_id TEXT NOT NULL,
         app TEXT NOT NULL,
         -- owed | accepted | no-broker | refused | unexported
         state TEXT NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         last_error TEXT,
         updated_at INTEGER NOT NULL,
         PRIMARY KEY (message_id, app)
       )`,
      `CREATE TABLE broker_relay_outgoing (
         id TEXT PRIMARY KEY,
         kind TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         to_app TEXT NOT NULL,
         type TEXT NOT NULL,
         body TEXT NOT NULL,
         committed_at TEXT NOT NULL,
         request_id TEXT,
         deadline INTEGER,
         -- due | accepted | no-broker | refused | abandoned
         state TEXT NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         next_at INTEGER,
         last_error TEXT,
         created_at INTEGER NOT NULL,
         settled_at INTEGER
       )`,
      'CREATE INDEX broker_relay_outgoing_due ON broker_relay_outgoing (next_at) WHERE next_at IS NOT NULL',
      `CREATE TABLE broker_relay_inbox (
         caller_app TEXT NOT NULL,
         id TEXT NOT NULL,
         kind TEXT NOT NULL,
         -- the envelope as the router handed it, its message's body within: content erasure reaches
         envelope_body TEXT NOT NULL,
         received_at INTEGER NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         -- epoch ms of the next delivery to the scope, NULL once settled
         next_at INTEGER,
         last_error TEXT,
         refusal TEXT,
         settled_at INTEGER,
         PRIMARY KEY (caller_app, id)
       )`,
      'CREATE INDEX broker_relay_inbox_due ON broker_relay_inbox (next_at) WHERE next_at IS NOT NULL',
      `CREATE TABLE broker_waits (
         request_id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         to_app TEXT NOT NULL,
         resume TEXT NOT NULL,
         deadline INTEGER NOT NULL,
         -- waiting | answered | expired
         state TEXT NOT NULL,
         reason TEXT,
         reply_id TEXT,
         -- the paired reply, its body within: content erasure reaches
         reply_body TEXT,
         settled_at INTEGER,
         resume_attempts INTEGER NOT NULL DEFAULT 0,
         resume_next_at INTEGER,
         resume_error TEXT,
         resumed_at INTEGER
       )`,
      `CREATE INDEX broker_waits_waiting ON broker_waits (deadline) WHERE state = 'waiting'`,
      'CREATE INDEX broker_waits_resume ON broker_waits (resume_next_at) WHERE resume_next_at IS NOT NULL',
    ],
  },
  {
    by: '#3471 (A5): the mode a message was handed off under, the shadow recorder and its windows',
    // `broker-modes.ts`. Ids, types and times only: no table here holds a message's body. K-74: the
    // recorder and its comparison are gone; nothing writes the two tables, and `ShadowLeftovers`
    // prunes what the recorder left until a later step drops them.
    statements: [
      // 'shadow' | 'live', or NULL for a handoff that named no mode (every receiver, as A1–A4).
      // Which receivers a held message is owed when receivers appear is read from it.
      'ALTER TABLE broker_messages ADD COLUMN handoff_mode TEXT',
      // One row per message the recorder got: the message row without its body, and when.
      `CREATE TABLE broker_shadow_records (
         message_id TEXT PRIMARY KEY,
         kind TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         type TEXT NOT NULL,
         committed_at TEXT NOT NULL,
         received_at INTEGER NOT NULL,
         recorded_at INTEGER NOT NULL
       )`,
      'CREATE INDEX broker_shadow_records_scope ON broker_shadow_records (scope_id, kind, message_id)',
      'CREATE INDEX broker_shadow_records_age ON broker_shadow_records (recorded_at)',
      // Where each scope's comparison window starts: the marks its handoff was seeded at.
      `CREATE TABLE broker_shadow_starts (
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         start_after TEXT NOT NULL,
         started_at INTEGER NOT NULL,
         PRIMARY KEY (tenant_id, scope_id, kind)
       )`,
    ],
  },
  {
    by: '#3474: the trace a message was committed under, and the exact counts the lake keeps',
    statements: [
      // The W3C trace id (#3386) of the request whose commit handed the message off, when the
      // handoff ran inside it, and the invocation that wrote the outbox row (#1525's
      // correlation, which joins to the trace through the invocation's own line). Ids only.
      'ALTER TABLE broker_messages ADD COLUMN trace_id TEXT',
      'ALTER TABLE broker_messages ADD COLUMN invocation_id TEXT',
      // Exact counts per UTC day (`broker-counts.ts`): `n` counted, `shipped_n` of it in the lake.
      `CREATE TABLE broker_count_days (
         day TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         channel TEXT NOT NULL,
         -- '' for a count that is not about a receiver (received)
         receiver TEXT NOT NULL,
         -- received | delivered | retried | dead | resent | discarded | expired
         outcome TEXT NOT NULL,
         n INTEGER NOT NULL DEFAULT 0,
         shipped_n INTEGER NOT NULL DEFAULT 0,
         -- epoch ms the count last moved: when it is due to ship
         updated_at INTEGER NOT NULL,
         PRIMARY KEY (day, tenant_id, scope_id, channel, receiver, outcome)
       )`,
      'CREATE INDEX broker_count_days_unshipped ON broker_count_days (updated_at) WHERE n > shipped_n',
    ],
  },
  {
    by: "#3488: the sender's time to live, and whether a repeat is safe",
    statements: [
      // Epoch ms the sender's time to live ends, from the commit. NULL: none declared, so the message
      // lives until the broker's own bounds. A pending delivery past it goes to dead letter.
      'ALTER TABLE broker_messages ADD COLUMN expires_at INTEGER',
      // 0 when the sender declared a repeat unsafe, 1 when it declared one safe, NULL when it said
      // nothing (safe). Carried to the receiver and the dead-letter view.
      'ALTER TABLE broker_messages ADD COLUMN repeat_safe INTEGER',
      'CREATE INDEX broker_messages_expiry ON broker_messages (expires_at) WHERE expires_at IS NOT NULL',
    ],
  },
  {
    by: "#3472: the broker's own delivery events, queued for the lake's delivery stream",
    // `broker-delivery-events.ts`. The lake's stream schema is derived from this table
    // (`tools/lake-schema-emit.mjs`), so a column added here is a stream schema change.
    statements: [
      `CREATE TABLE broker_delivery_events (
         -- the order recorded in; with the broker's (tenant, app, environment), the lake's key
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         -- ISO 8601, when the decision was made
         at TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         scope_id TEXT NOT NULL,
         -- the message's kind: event | intent
         channel TEXT NOT NULL,
         receiver TEXT NOT NULL,
         message_id TEXT NOT NULL,
         trace_id TEXT,
         -- retry | dead-letter | pause-start | pause-end
         step TEXT NOT NULL,
         -- scheduled | slowed | dead | resent | discarded | expired | paused | resumed
         outcome TEXT NOT NULL,
         attempts INTEGER NOT NULL,
         -- the receiver's HTTP status, where it answered one
         status INTEGER,
         -- retry: until the next attempt; pause-start: the pause's length
         wait_ms INTEGER
       )`,
    ],
  },
  {
    by: 'K-74: keep an unsafe attempt through a broker restart',
    statements: [
      'ALTER TABLE broker_deliveries ADD COLUMN attempt_started INTEGER NOT NULL DEFAULT 0',
      'CREATE INDEX broker_deliveries_started ON broker_deliveries (message_id, receiver) WHERE attempt_started = 1',
    ],
  },
  {
    by: 'K-74: a wake reads the pending work, not the history',
    // A broker keeps each settled message a day, and each settled relay row as long. Until this step
    // the prune, the next wake and the state read found what was settled or held by walking every
    // message and delivery, on every handoff and every alarm. Each is now a seek on its own index.
    //
    // The two stamps are kept by triggers, not by the store's code: an app's broker keeps its storage
    // across versions, and a backout runs a kernel from before this step over a store that already
    // ran it. That kernel knows neither column, so only what the database does itself keeps them true.
    statements: [
      // 1 while the message is owed no delivery (held), 0 once it is owed one.
      'ALTER TABLE broker_messages ADD COLUMN held INTEGER',
      // When its last delivery settled (the greatest `settled_at`), once none is pending or dead;
      // NULL while one is. The prune and the wake read only this.
      'ALTER TABLE broker_messages ADD COLUMN settled_at INTEGER',
      `UPDATE broker_messages SET held = CASE
         WHEN EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = broker_messages.id) THEN 0 ELSE 1 END`,
      `UPDATE broker_messages SET settled_at = (SELECT MAX(d.settled_at) FROM broker_deliveries d WHERE d.message_id = broker_messages.id)
        WHERE held = 0
          AND NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = broker_messages.id AND d.state IN ('pending', 'dead'))`,
      'CREATE INDEX broker_messages_held ON broker_messages (received_at) WHERE held = 1',
      'CREATE INDEX broker_messages_settled ON broker_messages (settled_at) WHERE settled_at IS NOT NULL',
      // A message stored without the stamp (by a kernel from before this step) starts held; the store's
      // own insert says which it is, and writes nothing more.
      `CREATE TRIGGER broker_messages_held_unstamped AFTER INSERT ON broker_messages WHEN NEW.held IS NULL
       BEGIN
         UPDATE broker_messages SET held = 1 WHERE id = NEW.id;
       END`,
      // Owed a delivery: no longer held. Writes only a message that was.
      `CREATE TRIGGER broker_deliveries_owed AFTER INSERT ON broker_deliveries
       BEGIN
         UPDATE broker_messages SET held = 0 WHERE id = NEW.message_id AND held IS NOT 0;
       END`,
      // A delivery settling (delivered, discarded, expired) stamps its message once its last open one has.
      `CREATE TRIGGER broker_deliveries_settled AFTER UPDATE OF state ON broker_deliveries
         WHEN OLD.state IN ('pending', 'dead') AND NEW.state NOT IN ('pending', 'dead')
       BEGIN
         UPDATE broker_messages SET settled_at = (SELECT MAX(d.settled_at) FROM broker_deliveries d WHERE d.message_id = NEW.message_id)
          WHERE id = NEW.message_id AND settled_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = NEW.message_id AND d.state IN ('pending', 'dead'));
       END`,
      // An open delivery dropped (the retired shadow receiver's): its message is held, if that was its
      // last, or settled, if the rest are. The prune drops only settled deliveries, so it fires none.
      `CREATE TRIGGER broker_deliveries_dropped AFTER DELETE ON broker_deliveries WHEN OLD.state IN ('pending', 'dead')
       BEGIN
         UPDATE broker_messages SET held = 1
          WHERE id = OLD.message_id AND NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = OLD.message_id);
         UPDATE broker_messages SET settled_at = (SELECT MAX(d.settled_at) FROM broker_deliveries d WHERE d.message_id = OLD.message_id)
          WHERE id = OLD.message_id AND settled_at IS NULL
            AND EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = OLD.message_id)
            AND NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = OLD.message_id AND d.state IN ('pending', 'dead'));
       END`,
      // The relay's settled rows, each by the time its retention counts from.
      'CREATE INDEX broker_relay_outgoing_settled ON broker_relay_outgoing (settled_at) WHERE next_at IS NULL',
      'CREATE INDEX broker_relay_inbox_settled ON broker_relay_inbox (settled_at) WHERE next_at IS NULL',
      'CREATE INDEX broker_waits_resumed ON broker_waits (resumed_at) WHERE resumed_at IS NOT NULL',
      "CREATE INDEX broker_relay_hops_settled ON broker_relay_hops (updated_at) WHERE state != 'owed'",
    ],
  },
];

/** Run the steps a broker's database has not run yet, each in one transaction. */
export function migrateBrokerStore(sql: BrokerSql): void {
  sql.run('CREATE TABLE IF NOT EXISTS broker_schema (version INTEGER NOT NULL)');
  const row = sql.all<{ version: number }>('SELECT version FROM broker_schema')[0];
  const ran = Number(row?.version ?? 0);
  if (!row) sql.run('INSERT INTO broker_schema (version) VALUES (0)');
  for (let i = ran; i < BROKER_SCHEMA.length; i++) {
    sql.transaction(() => {
      for (const statement of BROKER_SCHEMA[i]!.statements) sql.run(statement);
      sql.run('UPDATE broker_schema SET version = ?', i + 1);
    });
  }
}
