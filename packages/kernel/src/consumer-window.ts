/**
 * Which events a scope's module consumers are handed after a call: the recent ones, with the whole outbox
 * walked once a day. Both scope hosts read through this.
 *
 * The tail of every call used to look for undelivered events among all kept events of each consumed type,
 * so a call, a scheduled run and a plain read alike read about two rows per kept event and consumer, and a
 * scope's reads grew with its history. Almost every event is delivered by the tail of the call that
 * emitted it; the look further back is the net under a tail that never ran.
 *
 * The bound is the executor drains' own (`executor-first-window.ts`, whose header argues why it misses
 * nothing), with one stamp and one mark for all of the scope's consumers together. They hold for them all
 * because a pass that ends leaves no event without its journal row: a module consumer is tried once, and
 * what it throws on is dead-lettered. So nothing old waits here, and a pass that did not end writes neither.
 *
 * Their key names every consumer they were computed from. A version that adds one, or a scope of a type
 * that runs others, has a key of its own and walks everything first, so a new consumer is handed the kept
 * events emitted here as it always was; the replaced set's two keys stay, unread, until a load. The key
 * sits under the executor stamps' prefix, so a load clears it, no dump carries it, and its write is
 * bookkeeping. Nothing else has to clear it: a module consumer's dead letter is never handed on again.
 */
import {
  type ExecutorWalkStamps,
  firstAttemptAfter,
  firstAttemptBound,
  markEdge,
  moveDeliveredMark,
  settleFirstAttemptWalk,
  stampFloor,
} from './executor-first-window.js';

/** One module's consumer of one event type. */
export interface ModuleConsumer {
  readonly moduleId: string;
  readonly eventType: string;
}

/** The delivery the consumers' stamp and mark are kept under: every consumer, in an order of its own. */
const consumerWalkId = (consumers: readonly ModuleConsumer[]): string =>
  `consumers:${consumers.map((c) => `${c.moduleId}>${c.eventType}`).sort().join(',')}`;

/**
 * The events one consumer is owed, oldest first: emitted here, after the pass's bound, with no journal
 * row of its module. Parameters: the event type, `ConsumerPass.after`, the module.
 */
const CONSUMER_OWED_SQL = `SELECT * FROM _substrat_outbox o
  WHERE o.type = ? AND ${firstAttemptAfter('o.')}
    AND NOT EXISTS (SELECT 1 FROM _substrat_deliveries d WHERE d.event_id = o.id AND d.consumer_module = ?)
  ORDER BY o.id`;

/** One pass over a scope's consumers, in rounds until a round delivers nothing. */
export interface ConsumerPass {
  /**
   * The id a round reads after. Only the first round of the day's walk reads everything: it leaves every
   * event it read with its row, so a later round looks for what the consumers emitted since.
   */
  after(round: number): string;
  /** The first event a consumer was owed in a round (its id). */
  found(id: string): void;
  /** Every round has run and the last delivered nothing: the stamp and the mark move. Never called for a pass cut short. */
  ended(): void;
}

function consumerPass(stamps: ExecutorWalkStamps, consumers: readonly ModuleConsumer[], now: number): ConsumerPass {
  const bound = firstAttemptBound(stamps, consumerWalkId(consumers), '*', now);
  const later = bound.after > markEdge(now) ? bound.after : markEdge(now);
  let oldest: string | null = null;
  return {
    after: (round) => (round === 0 ? bound.after : later),
    found: (id) => {
      if (oldest === null || id < oldest) oldest = id;
    },
    ended: () => {
      // Found or not, every event has its row now, so the walk stands. An event older than the stamp it
      // replaces is the one case kept out: that stamp was untrue, so it is logged and the next pass walks.
      const missed = bound.stampedAt !== null && oldest !== null && oldest < stampFloor(bound.stampedAt);
      settleFirstAttemptWalk(stamps, bound, missed ? oldest : null);
      if (!(bound.full && missed)) moveDeliveredMark(stamps, bound, null);
    },
  };
}

/** The consumers' walk as the scope hosts use it, gathered so the kernel index carries one name for it (#1978). */
export const consumerWalks = {
  /** One pass over a scope's consumers, bounded by its stamp and mark. */
  pass: consumerPass,
  /** What one consumer is owed after the pass's bound. */
  owedSql: CONSUMER_OWED_SQL,
  /** The delivery its stamp and mark are kept under (`executorWalks.key`, with the type `*`). */
  id: consumerWalkId,
} as const;
