/**
 * #3474 on the Durable Object: the broker's exact counts (`broker-counts.ts` in the kernel) shipped to
 * the lake through a Pipelines stream, bound as `SUBSTRAT_BROKER_LAKE` on the app's script. Unbound,
 * nothing is shipped: the counts are kept in the broker, bounded, and the lake has none of them.
 * Nothing binds it yet; binding the stream is the rollout's step.
 *
 * A Pipelines `send` resolves once the stream has the records, which is what `BrokerLakeSink.ship`
 * requires before the counts are marked shipped.
 *
 * The stream is the directory's (`scripts/lake/directory-stream-schema.generated.json`): a count is a
 * directory-outbox-shaped row, dataset `broker_count_days`. So each row is sent in that stream's
 * shape, as `createPipelinesDirectoryLakeSink` sends the directory's own: snake_case fields, `at` and
 * `captured_at` in epoch ms (a day's `at` is its UTC midnight), `row` as the object it is, no `seq`
 * (a count is never queued in the directory's outbox), and `bytes`, the row's size without itself.
 */
import {
  BROKER_DELIVERY_LAKE_BINDING,
  BROKER_LAKE_BINDING,
  type BrokerDeliveryEventSink,
  type BrokerLakeRow,
  type BrokerLakeSink,
} from '@substrat-run/kernel';

/** The part of a Pipelines binding the broker uses. */
export interface PipelineLike {
  send(records: object[]): Promise<void>;
}

/** The stream an env binds for broker counts, or null. Read structurally: the env is the app's. */
export function brokerLakeStream(env: unknown): PipelineLike | null {
  const p = (env as Record<string, unknown> | null | undefined)?.[BROKER_LAKE_BINDING];
  return p && typeof (p as PipelineLike).send === 'function' ? (p as PipelineLike) : null;
}

/** One count row as the directory stream takes it. Throws on a time that is not one, so the row stays unshipped. */
export function brokerCountStreamRecord(r: BrokerLakeRow): Record<string, unknown> {
  const at = Date.parse(r.at);
  const capturedAt = Date.parse(r.capturedAt);
  if (Number.isNaN(at) || Number.isNaN(capturedAt)) {
    throw new Error(`broker lake sink: ${r.dataset} ${r.rowKey} has an unreadable time (at ${r.at}, captured ${r.capturedAt})`);
  }
  const row = {
    seq: null,
    dataset: r.dataset,
    row_key: r.rowKey,
    tenant_id: r.tenantId,
    scope_id: r.scopeId,
    at,
    kind: r.kind,
    actor: r.actor,
    captured_at: capturedAt,
    row: JSON.parse(r.row) as unknown,
  };
  return { ...row, bytes: new TextEncoder().encode(JSON.stringify(row)).length };
}

/**
 * A sink sending each batch of count rows to `stream`, in the directory stream's shape. One batch is
 * at most `BROKER_COUNT_SHIP_BATCH` rows of a few hundred bytes, one request. Every row is shaped
 * before any is sent, so a row that cannot be leaves the whole batch unshipped, to go again.
 */
export function pipelineBrokerLakeSink(stream: PipelineLike): BrokerLakeSink {
  return {
    ship: async (rows) => {
      const records = rows.map(brokerCountStreamRecord);
      await stream.send(records);
    },
  };
}

/**
 * #3472: the stream an env binds for the broker's own delivery events (retries, pauses, dead
 * letters), `SUBSTRAT_BROKER_DELIVERY_LAKE`, or null. Unbound, or bound to anything without `send`,
 * the broker records none of them. The uploader binds it only behind the control plane's
 * `BROKER_DELIVERY_LAKE_STREAM`, unset by default (#3472).
 */
export function brokerDeliveryLakeStream(env: unknown): PipelineLike | null {
  const p = (env as Record<string, unknown> | null | undefined)?.[BROKER_DELIVERY_LAKE_BINDING];
  return p && typeof (p as PipelineLike).send === 'function' ? (p as PipelineLike) : null;
}

/**
 * A sink sending each batch of delivery events to `stream`, as the kernel shaped them: the field
 * names and types of `scripts/lake/broker-delivery-stream-schema.generated.json`. One batch is at most
 * `BROKER_DELIVERY_EVENT_SHIP_BATCH` rows of a few hundred bytes, one request.
 */
export function pipelineBrokerDeliveryEventSink(stream: PipelineLike): BrokerDeliveryEventSink {
  return { ship: (records) => stream.send(records.map((r) => ({ ...r }))) };
}
