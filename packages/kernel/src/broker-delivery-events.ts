/**
 * #3472 (rfc/broker-and-tenant-isolation.md §9.2, K-74): the delivery broker's own delivery events —
 * a retry, a slow-down, a dead letter and what became of it, a receiver's pause starting and ending —
 * shipped to the lake on a stream of their own (`scripts/lake/broker-delivery-stream-schema.generated.json`,
 * derived from the table below by `tools/lake-schema-emit.mjs`).
 *
 * Analytics Engine already sees each of these steps (`broker-telemetry.ts`), sampled and fire and
 * forget, which is enough for an alarm. The lake keeps the record: each event is written into the
 * broker's own SQLite in the transaction that made the decision, so a decision that commits has its
 * event and one that rolls back has none, and it leaves the broker only once the stream has it.
 *
 * **Off unless a lake is bound.** A store records nothing unless it is opened with
 * `deliveryEvents: true`, which the Durable Object does only when the app's script binds
 * `SUBSTRAT_BROKER_DELIVERY_LAKE`. The uploader binds it only behind the control plane's
 * `BROKER_DELIVERY_LAKE_STREAM`, which names the stream with its schema's identity and is unset by
 * default (`brokerDeliveryLakeReadiness` in control-plane-api).
 *
 * **Never content.** Ids the platform mints (tenant, scope, message, trace), the channel, the
 * receiver's name, enumerated steps and outcomes, the attempt count, the receiver's HTTP status and
 * the wait the broker chose. No body, no event type, no error text, no principal: nothing a subject
 * erasure would have to reach, and nothing to seal (the events stream's payload sealing, #3464, has
 * no payload to act on here).
 *
 * **Shipped, then dropped.** At most `BROKER_DELIVERY_EVENT_SHIP_BATCH` rows per ship, oldest first,
 * deleted once the sink resolves. A sink that throws deletes nothing, so the rows go again (at least
 * once: the lake's key is `(tenant_id, app, environment, seq)`, and a duplicate is the same row). A
 * row never shipped is dropped at `BROKER_DELIVERY_EVENT_MAX_MS`, so a stream that stays down
 * bounds the broker too. Its table is step 6 of `broker-schema.ts`.
 */
import { PRODUCTION_ENVIRONMENT } from '@substrat-run/contracts';
import type { BrokerSql } from './delivery-broker.js';

// Web-standard, present in every runtime the kernel runs in; the kernel's lib carries no DOM types.
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/**
 * The Pipelines stream binding a broker ships its delivery events through, on the app's script. No
 * binding, no events: the store records none.
 */
export const BROKER_DELIVERY_LAKE_BINDING = 'SUBSTRAT_BROKER_DELIVERY_LAKE';

/** What happened to a delivery, as an event names it. */
export type BrokerDeliveryEventStep = 'retry' | 'dead-letter' | 'pause-start' | 'pause-end';

/** The outcomes each step carries: enumerated, so no free text reaches the lake. */
export type BrokerDeliveryEventOutcome =
  /** retry: the attempt failed and the next is scheduled (`wait_ms`). */
  | 'scheduled'
  /** retry: the receiver asked to slow down; nothing spent (`wait_ms`). */
  | 'slowed'
  /** dead-letter: the delivery stopped being retried, by its attempts, a refusal or its time to live. */
  | 'dead'
  /** dead-letter: a person resent it, or discarded it; or it expired unresent. */
  | 'resent'
  | 'discarded'
  | 'expired'
  /** pause-start (`wait_ms`: the pause's length) / pause-end. */
  | 'paused'
  | 'resumed';

export const BROKER_DELIVERY_EVENT_STEPS: readonly BrokerDeliveryEventStep[] = ['retry', 'dead-letter', 'pause-start', 'pause-end'];

/** Rows one ship carries; a larger backlog follows in the next. ~400 bytes each, far under one request. */
export const BROKER_DELIVERY_EVENT_SHIP_BATCH = 500;
/** After a ship that failed, how long before the next is tried. */
export const BROKER_DELIVERY_EVENT_RETRY_MS = 60_000;
/** A row never shipped is dropped this long after it was recorded: the dead letter's own retention. */
export const BROKER_DELIVERY_EVENT_MAX_MS = 14 * 86_400_000;

/**
 * One delivery event as the stream takes it: the field names and types of the generated schema,
 * `at` in epoch ms, `bytes` the record's own UTF-8 size without that field (as the events sink
 * measures it). `environment` is null for production's broker.
 */
export interface BrokerDeliveryEventRecord {
  seq: number;
  at: number;
  tenant_id: string;
  app: string;
  environment: string | null;
  scope_id: string;
  channel: string;
  receiver: string;
  message_id: string;
  trace_id: string | null;
  step: BrokerDeliveryEventStep;
  outcome: BrokerDeliveryEventOutcome;
  attempts: number;
  status: number | null;
  wait_ms: number | null;
  bytes: number;
}

/**
 * Where a broker's delivery events go: a Pipelines stream on the Durable Object, a recorder in a test.
 * `ship` MUST be durable before it resolves: a resolved ship is what deletes the rows.
 */
export interface BrokerDeliveryEventSink {
  ship(records: BrokerDeliveryEventRecord[]): Promise<void>;
}

const iso = (at: number): string => new Date(at).toISOString();

/**
 * Record one event about one delivery, in the caller's transaction. `from` is a `FROM … WHERE …`
 * over `broker_messages m` (and, where the caller needs it, `broker_deliveries d`) naming the
 * deliveries the event is about; nothing matched, nothing recorded.
 */
export function recordDeliveryEvents(
  sql: BrokerSql,
  ev: {
    step: BrokerDeliveryEventStep;
    outcome: BrokerDeliveryEventOutcome;
    /** The receiver, or an SQL column (`d.receiver`) when `from` spans several. */
    receiver: string | { column: string };
    /** The attempts, or an SQL column. */
    attempts: number | { column: string };
    status?: number | null;
    waitMs?: number | null;
    now: number;
  },
  from: string,
  ...params: unknown[]
): void {
  const receiver = typeof ev.receiver === 'string' ? '?' : ev.receiver.column;
  const attempts = typeof ev.attempts === 'number' ? '?' : ev.attempts.column;
  const head = [
    iso(ev.now),
    ...(typeof ev.receiver === 'string' ? [ev.receiver] : []),
    ev.step,
    ev.outcome,
    ...(typeof ev.attempts === 'number' ? [ev.attempts] : []),
    ev.status ?? null,
    ev.waitMs ?? null,
  ];
  sql.run(
    `INSERT INTO broker_delivery_events
       (at, tenant_id, scope_id, channel, receiver, message_id, trace_id, step, outcome, attempts, status, wait_ms)
     SELECT ?, m.tenant_id, m.scope_id, m.kind, ${receiver}, m.id, m.trace_id, ?, ?, ${attempts}, ?, ? ${from}`,
    ...head,
    ...params,
  );
}

interface EventRow {
  seq: number; at: string; tenant_id: string; scope_id: string; channel: string; receiver: string; message_id: string;
  trace_id: string | null; step: BrokerDeliveryEventStep; outcome: BrokerDeliveryEventOutcome; attempts: number;
  status: number | null; wait_ms: number | null;
}

const byteLength = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** The rows the lake does not have yet, oldest first, as records of one app's broker. */
export function unshippedDeliveryEvents(
  sql: BrokerSql,
  app: string,
  environment?: string,
  limit = BROKER_DELIVERY_EVENT_SHIP_BATCH,
): BrokerDeliveryEventRecord[] {
  const named = environment && environment !== PRODUCTION_ENVIRONMENT ? environment : null;
  return sql
    .all<EventRow>(
      `SELECT seq, at, tenant_id, scope_id, channel, receiver, message_id, trace_id, step, outcome, attempts, status, wait_ms
         FROM broker_delivery_events ORDER BY seq LIMIT ?`,
      limit,
    )
    .map((r) => {
      const record = {
        seq: Number(r.seq),
        at: Date.parse(r.at),
        tenant_id: r.tenant_id,
        app,
        environment: named,
        scope_id: r.scope_id,
        channel: r.channel,
        receiver: r.receiver,
        message_id: r.message_id,
        trace_id: r.trace_id,
        step: r.step,
        outcome: r.outcome,
        attempts: Number(r.attempts),
        status: r.status === null ? null : Number(r.status),
        wait_ms: r.wait_ms === null ? null : Number(r.wait_ms),
      };
      return { ...record, bytes: byteLength(record) };
    });
}

/**
 * Ship one batch of what the lake does not have, and drop it. A sink that throws drops nothing: the
 * rows go again at the next ship. Returns how many rows went.
 */
export async function shipBrokerDeliveryEvents(
  sql: BrokerSql,
  sink: BrokerDeliveryEventSink,
  app: string,
  environment?: string,
): Promise<number> {
  const records = unshippedDeliveryEvents(sql, app, environment);
  const last = records[records.length - 1];
  if (!last) return 0;
  await sink.ship(records);
  // Rows recorded while the ship was in flight have a greater seq: they stay for the next.
  sql.run('DELETE FROM broker_delivery_events WHERE seq <= ?', last.seq);
  return records.length;
}

/** When the oldest unshipped event was recorded (epoch ms): a ship is due from then. Null with none. */
export function nextDeliveryEventShipAt(sql: BrokerSql): number | null {
  const row = sql.all<{ at: string | null }>('SELECT MIN(at) AS at FROM broker_delivery_events')[0];
  return row?.at == null ? null : Date.parse(row.at);
}

/** Drop rows never shipped within `BROKER_DELIVERY_EVENT_MAX_MS`. Run in the store's prune. */
export function pruneBrokerDeliveryEvents(sql: BrokerSql, now: number): void {
  sql.run('DELETE FROM broker_delivery_events WHERE at < ?', iso(now - BROKER_DELIVERY_EVENT_MAX_MS));
}
