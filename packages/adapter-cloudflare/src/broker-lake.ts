/**
 * #3474 on the Durable Object: the broker's exact counts (`broker-counts.ts` in the kernel) shipped to
 * the lake through a Pipelines stream, bound as `SUBSTRAT_BROKER_LAKE` on the app's script. Unbound,
 * nothing is shipped: the counts are kept in the broker, bounded, and the lake has none of them.
 * Nothing binds it yet; binding the stream is the rollout's step.
 *
 * A Pipelines `send` resolves once the stream has the records, which is what `BrokerLakeSink.ship`
 * requires before the counts are marked shipped.
 */
import { BROKER_LAKE_BINDING, type BrokerLakeSink } from '@substrat-run/kernel';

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
