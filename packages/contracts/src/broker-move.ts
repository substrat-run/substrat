import { z } from 'zod';
import { environmentName } from './environments.js';
import { scopeId, tenantId } from './ids.js';

/**
 * Track B, step B (broker RFC §6.2, #3466): one delivery broker moved between its two forms, and the way back
 * for one whose move into the facet turned out wrong. Staff ask the platform; the platform asks the broker's
 * own deployment, on one door. What a call means and when it is refused is the broker's
 * (adapter-cloudflare's `broker-mover.ts`); what the platform holds, reads and writes around it is
 * control-plane-api's `broker-move-door.ts`.
 */

/** The door on an app's deployment. */
export const BROKER_MOVE_PATH = '/internal/broker/move';

/** What a move is given where staff name no limit, and the most they may name. Both chosen, neither measured on a deployed object. */
export const BROKER_MOVE_USUAL = { rows: 1_000, bytes: 1_000_000 } as const;
export const BROKER_MOVE_MOST = { rows: 20_000, bytes: 10_000_000 } as const;

const count = z.number().int().nonnegative();
export const brokerForm = z.enum(['object', 'facet']);

/** One erased person, as a broker is told of them. Ids and an instant: no content. */
export const brokerErasure = z.object({ tenantId: z.string().min(1), scopeId: z.string().min(1), subjectId: z.string().min(1), at: z.string().min(1) }).strict();
export type BrokerErasureRef = z.infer<typeof brokerErasure>;
const counters = z.array(z.object({ name: z.string().min(1), seq: count }));

/** One day's count of a broker (kernel's `BrokerCountDay`): ids, a channel and an outcome. */
const countDay = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), tenantId: z.string().min(1), scopeId: z.string().min(1),
    channel: z.string().min(1), receiver: z.string(), outcome: z.string().min(1), n: count, shipped: count,
  })
  .strict();
export type BrokerCountRef = z.infer<typeof countDay>;

/** What the deployment's door is asked. No part of it but `to` and the limit comes from a person. */
export const brokerMoveCall = z.discriminatedUnion('do', [
  z.object({ do: z.literal('state') }).strict(),
  z.object({ do: z.literal('ask'), to: brokerForm, peerCalls: z.boolean(), limit: z.object({ rows: count, bytes: count }).strict(), lastMoment: count }).strict(),
  z.object({ do: z.literal('scopes') }).strict(),
  z.object({ do: z.literal('shut') }).strict(),
  // `since`: of the `shut` whose loss was accepted. Shut again meanwhile, the broker refuses.
  z.object({ do: z.literal('put-back'), since: count }).strict(),
  z.object({ do: z.literal('undo'), bookmark: z.string().min(1) }).strict(),
  z.object({ do: z.literal('cancel'), erasures: z.array(brokerErasure) }).strict(),
  // `counts` only to a broker whose `shut` answered with them: an older one refuses a word it does not know.
  z.object({ do: z.literal('open'), erasures: z.array(brokerErasure), counters, counts: z.array(countDay).optional() }).strict(),
]);
export type BrokerMoveCall = z.infer<typeof brokerMoveCall>;
export const brokerMoveRequest = z.object({ tenantId, environment: environmentName.optional(), call: brokerMoveCall }).strict();
export type BrokerMoveRequest = z.infer<typeof brokerMoveRequest>;

/** How the broker stands. Read loosely: a newer broker may say more. */
export const brokerMoveState = z.object({
  form: brokerForm,
  moving: z.object({ to: brokerForm, deadline: count, attempts: count }).nullable(),
  last: z
    .object({
      to: brokerForm,
      result: z.enum(['moved', 'given up', 'put back']),
      why: z.string().nullable(),
      rows: count, bytes: count, attempts: count, askedAt: count, endedAt: count, stoppedMs: count,
      point: z.object({ bookmark: z.string(), deadline: count, switchedAt: count }).optional(),
    })
    .nullable(),
  shut: z.object({ why: z.string(), since: count, next: z.enum(['put back, or cancel', 'open again']) }).nullable(),
});
export type BrokerMoveStanding = z.infer<typeof brokerMoveState>;
export const brokerScopesAnswer = z.array(z.object({ tenantId, scopeId }));
export const brokerShutAnswer = z.object({ since: count, bookmark: z.string().min(1), undo: z.string().min(1), counters, erased: z.array(brokerErasure), taken: z.array(z.string().min(1)), counts: z.array(countDay).optional() });
export type BrokerShutAnswer = z.infer<typeof brokerShutAnswer>;

/** A move, as staff ask for it. A limit is whole or absent: one number of the two would leave the other without any. */
export const brokerMoveAsk = z
  .object({
    to: brokerForm,
    limit: z.object({ rows: count.min(1).max(BROKER_MOVE_MOST.rows), bytes: count.min(1).max(BROKER_MOVE_MOST.bytes) }).strict().default(BROKER_MOVE_USUAL),
  })
  .strict();
export type BrokerMoveAsk = z.input<typeof brokerMoveAsk>;

/** The other staff calls, in the order they are made. */
export const brokerMoveStep = z.enum(['shut', 'put-back', 'open', 'cancel', 'undo']);
export type BrokerMoveStep = z.infer<typeof brokerMoveStep>;

/**
 * What `put-back` is asked with, and refused without. `losesTaken`: how many messages the facet took since the move
 * and still holds, as `shut` read them; a recovery restores none.
 */
export const brokerPutBackAsk = z.object({ losesTaken: count }).strict();
export type BrokerPutBackAsk = z.infer<typeof brokerPutBackAsk>;

/** How many ids a row keeps of the messages taken since the switch; `taken` is the number the facet still held, as a settled one is dropped in time. */
export const BROKER_TAKEN_KEPT = 1_000;

/** How many of the daily counts since the switch a row keeps, the newest days first. */
export const BROKER_COUNTS_KEPT = 1_000;

/** What `shut` read, as the admin log keeps it. No list of people: how many, and those the directory does not know, of which none is expected. */
export const brokerShutRow = z
  .object({
    /** When the broker was shut: the same over a second `shut`, another after a `cancel`. */
    since: count,
    bookmark: z.string().min(1),
    undo: z.string().min(1),
    counters,
    erased: count,
    missing: z.array(brokerErasure),
    taken: count,
    takenIds: z.array(z.string().min(1)).max(BROKER_TAKEN_KEPT),
    /** Absent where the broker is of a version that does not say. */
    counts: z.array(countDay).max(BROKER_COUNTS_KEPT).optional(),
    /** How many more there were. */
    countsLeft: count.optional(),
  })
  .strict();
export type BrokerShutRow = z.infer<typeof brokerShutRow>;

/**
 * One staff call, as the admin log keeps it, twice: `asked` before the broker is, and then how it ended. A row
 * `asked` with no second one is a call nobody knows the end of. The platform reads these rows again: which
 * hold a move took, and what `shut` read.
 */
export const brokerMoveAudit = z
  .object({
    tenantId,
    /** The instance it was asked through. */
    scopeId,
    app: z.string().min(1),
    environment: environmentName.optional(),
    script: z.string().min(1),
    /** Of both rows of one call. */
    call: z.string().min(1).max(64),
    step: z.enum(['move', ...brokerMoveStep.options]),
    outcome: z.enum(['asked', 'done', 'refused', 'unanswered']),
    reason: z.string().max(500).optional(),
    to: brokerForm.optional(),
    limit: z.object({ rows: count, bytes: count }).strict().optional(),
    /** The last moment the move was given, in epoch milliseconds. */
    lastMoment: count.optional(),
    /** Of a `put-back`: what staff said it loses. */
    accepted: brokerPutBackAsk.optional(),
    report: brokerShutRow.optional(),
  })
  .strict();
export type BrokerMoveAudit = z.infer<typeof brokerMoveAudit>;

/** What staff read, and what each staff call answers with. */
export const brokerMoveView = z.object({
  app: z.string(),
  environment: z.string().nullable(),
  script: z.string(),
  form: brokerForm,
  moving: brokerMoveState.shape.moving,
  last: brokerMoveState.shape.last.unwrap().omit({ point: true }).nullable(),
  /** Whether the object kept where it can be put back to, and the point is not too old (30 days). */
  recoveryPoint: z.boolean(),
  shut: brokerMoveState.shape.shut,
  /** Who keeps uploads off the script: a move, a broker being put back, or nobody. */
  held: z.enum(['move', 'shut', 'no']),
  /** What the standing `shut` read, in numbers. */
  read: z.object({ erased: count, missingInDirectory: count, taken: count }).nullable(),
  /** What a person has to know before the next call. */
  notes: z.array(z.string()),
});
export type BrokerMoveView = z.infer<typeof brokerMoveView>;
