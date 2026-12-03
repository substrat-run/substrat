/**
 * #3474 on the Durable Object: the broker's exact counts (`broker-counts.ts` in the kernel) shipped to
 * the lake through a Pipelines stream, bound as `SUBSTRAT_BROKER_LAKE` on the app's script. Unbound,
 * nothing is shipped: the counts are kept in the broker, bounded, and the lake has none of them.
 * Nothing binds it yet; binding the stream is the rollout's step.
 *
 * A Pipelines `send` resolves once the stream has the records, which is what `BrokerLakeSink.ship`
 * requires before the counts are marked shipped.
 */
import { BROKER_DELIVERY_LAKE_BINDING, BROKER_LAKE_BINDING, type BrokerDeliveryEventSink, type BrokerLakeSink } from '@substrat-run/kernel';

/** The part of a Pipelines binding the broker uses. */
export interface PipelineLike {
  send(records: object[]): Promise<void>;
}

/** The stream an env binds for broker counts, or null. Read structurally: the env is the app's. */
export function brokerLakeStream(env: unknown): PipelineLike | null {
  const p = (env as Record<string, unknown> | null | undefined)?.[BROKER_LAKE_BINDING];
  return p && typeof (p as PipelineLike).send === 'function' ? (p as PipelineLike) : null;
}

/** A sink sending each batch of count rows to `stream`. */
export function pipelineBrokerLakeSink(stream: PipelineLike): BrokerLakeSink {
  return { ship: (rows) => stream.send(rows.map((r) => ({ ...r }))) };
}

/**
 * #3472: the stream an env binds for the broker's own delivery events (retries, pauses, dead
 * letters), `SUBSTRAT_BROKER_DELIVERY_LAKE`, or null. Unbound, the broker records none of them.
 * Nothing binds it yet; binding the stream is the rollout's step, as for the counts.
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
