import {
  HANDOFF_RETRY_MS,
  advanceMarks,
  deliveryModeOf,
  retryAfter,
  type BrokerMessage,
  type DeliveryMode,
  type HandOffAnswer,
  type HandOffOptions,
  type HandoffMarks,
} from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';

/**
 * The issuer's intent journal handed to the delivery broker (#3695, K-74).
 *
 * A kernel scope hands its intents to its app's broker after each commit, under the mode the
 * control plane told it on its wake. auth-server runs no kernel scope host and has no wake, so this
 * is the same handoff over its own journal (`platform-requests.ts`), with two differences, each
 * deliberate:
 *
 *  - **Metadata only.** A message carries the row's id, its kind and when it was written. The
 *    handoff's read never selects `payload`, so the address, the subject and the link or code a mail
 *    carries stay in the journal, and the live receiver asks the platform to drain the row.
 *  - **Live only, and only when negotiated.** Live needs the platform's issuer-mail binding and an
 *    explicit pending-read opt-in, for production's broker. Until then the issuer hands off nothing:
 *    the drain delivers its mail as it always did. The mode is told on the drain's pending read
 *    (`?broker=`), since there is no wake to tell it on; a read that names none (a control plane
 *    from before) leaves the mode as it was, and one that says shadow (also from before) is off.
 *
 * Everything else is the kernel's rule. Going live starts past the journal's newest row
 * (`liveAfter`), so mail written before is the drain's. Marks advance only over what the broker
 * acknowledged, and a handoff is idempotent by id at the broker, so a retry after a lost
 * acknowledgement stores nothing twice. A retry is stored before the first broker call, and the
 * issuer's alarm runs it on the kernel's back-off (`HANDOFF_RETRY_MS`).
 */

/** Storage KV keys, never SQL: a dump of the issuer neither carries them nor needs to. */
export const DELIVERY_MODE_KEY = 'delivery-mode';
export const DELIVERY_HANDOFF_KEY = 'delivery-handoff';

/** The modes the platform tells (`deliveryOfScope`). */
export type ToldDeliveryMode = DeliveryMode;
/** What a pending read's `?broker=` names: live, or off (a control plane from before may say shadow, read as off). */
export const toldDeliveryModeOf = (v: unknown): ToldDeliveryMode | undefined => deliveryModeOf(v);

/**
 * The issuer's mode while it is on. Absent means off. A mode stored before K-74 retired shadow may
 * also carry `start` and `startPending`, which nothing reads any more.
 */
export interface IssuerDeliveryMode {
  /** The named environment whose broker it is on for. Absent: production's. */
  environment?: string;
  /** Only mail newer than this journal id is owed to the live receiver. Empty means no older mail. Absent: not live, nothing handed off. */
  liveAfter?: string;
}

/**
 * The mode after the platform told `told`. Off clears it. On, it is live only for production's
 * broker with the issuer-mail binding: going live fences at the journal's newest row (`seed`), and
 * staying live keeps the fence.
 */
export function deliveryModeAfter(
  prior: IssuerDeliveryMode | null,
  told: ToldDeliveryMode,
  environment: string | undefined,
  seed: () => HandoffMarks,
  issuerMailLive = false,
): IssuerDeliveryMode | null {
  if (told === 'off') return null;
  const live = issuerMailLive && environment === undefined;
  if (prior && prior.environment === environment && (prior.liveAfter !== undefined) === live) return prior;
  return { ...(environment ? { environment } : {}), ...(live ? { liveAfter: seed().intent ?? '' } : {}) };
}

/** The journal's newest row, as a handoff mark: where a window that starts now begins. */
export function journalMarks(sql: SqlExec): HandoffMarks {
  const newest = sql.exec('SELECT max(id) AS id FROM platform_request').toArray()[0]?.id;
  return typeof newest === 'string' && newest !== '' ? { intent: newest } : {};
}

/** How many rows one handoff round reads. */
export const ISSUER_HANDOFF_BATCH = 100;
/** How many rounds one handoff runs before it leaves the rest to its retry. */
export const ISSUER_HANDOFF_ROUNDS = 20;

/**
 * The journal's rows past `after`, as broker messages carrying ids, kind and time alone. The read
 * names its columns, and `payload` is not one of them.
 */
export function handoffBatch(
  sql: SqlExec,
  ids: { tenantId: string; scopeId: string },
  after: HandoffMarks,
  limit = ISSUER_HANDOFF_BATCH,
): BrokerMessage[] {
  return sql
    .exec('SELECT id, kind, requested_at FROM platform_request WHERE id > ? ORDER BY id LIMIT ?', after.intent ?? '', limit)
    .toArray()
    .map((r) => {
      const meta = { id: String(r.id), kind: String(r.kind), requestedAt: String(r.requested_at) };
      return {
        id: meta.id,
        kind: 'intent',
        tenantId: ids.tenantId,
        scopeId: ids.scopeId,
        type: meta.kind,
        body: JSON.stringify(meta),
        committedAt: meta.requestedAt,
      };
    });
}

/** What the issuer keeps between handoffs. */
export interface IssuerHandoffState {
  /** The greatest id the broker acknowledged. Absent: ask the broker (`marks`). */
  marks?: HandoffMarks;
  /** Handoffs failed in a row, for the back-off. */
  retries?: number;
  /** Epoch ms the alarm retries at. Absent: nothing to retry. */
  due?: number;
}

/** The broker as the issuer reaches it: the two calls of `DeliveryBrokerRpc` it makes. */
export interface IssuerBroker {
  handOff(messages: BrokerMessage[], options?: HandOffOptions): Promise<HandOffAnswer>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
}

/** Where a handoff keeps its state and its mode: the issuer object's storage KV, or a test's map. */
export interface HandoffStorage {
  getMode(): Promise<IssuerDeliveryMode | null>;
  putMode(mode: IssuerDeliveryMode | null): Promise<void>;
  getState(): Promise<IssuerHandoffState | null>;
  putState(state: IssuerHandoffState): Promise<void>;
  /** Make sure the object wakes by `at` to retry. */
  armBy(at: number): Promise<void>;
}

/** What one handoff did. */
export type HandoffOutcome = 'off' | 'drained' | 'more' | 'failed';

/**
 * Hand the journal's new rows to the broker, past the stored marks, and keep the marks it
 * acknowledged. Never throws: a failure is stored as a retry on the back-off and armed.
 */
export async function handOffJournal(
  sql: SqlExec,
  ids: { tenantId: string; scopeId: string },
  broker: IssuerBroker | null,
  storage: HandoffStorage,
  now: () => number,
): Promise<HandoffOutcome> {
  const mode = await storage.getMode();
  if (mode?.liveAfter === undefined || !broker) {
    // Off, not live, or no broker bound: nothing is owed, and a retry left from before is dropped.
    const prior = await storage.getState();
    if (prior?.due !== undefined) await storage.putState(prior.marks ? { marks: prior.marks } : {});
    return 'off';
  }
  const stored = await storage.getState();
  let marks = stored?.marks;
  try {
    marks ??= await broker.marks(ids.tenantId, ids.scopeId);
    // Never below the fence: mail written before live went on is the drain's.
    marks = fenced(marks, mode.liveAfter);
    // Durable before the first send: an object reset while the call is out leaves the alarm a retry.
    // A later back-off deadline already stored stays.
    const due = Math.max(stored?.due ?? 0, now() + HANDOFF_RETRY_MS[0]!);
    const pending: IssuerHandoffState = { marks, ...(stored?.retries ? { retries: stored.retries } : {}), due };
    await storage.putState(pending);
    await storage.armBy(pending.due!);
    for (let round = 0; round < ISSUER_HANDOFF_ROUNDS; round++) {
      // The pending read can renegotiate while an acknowledgement is in flight: a batch selected
      // after it uses the new fence, and one no longer live hands off nothing.
      const current = await storage.getMode();
      if (current?.liveAfter === undefined) {
        await storage.putState({ marks });
        return 'off';
      }
      // This call holds the original environment's broker. The armed retry will get the new one.
      if (current.environment !== mode.environment) return 'more';
      marks = fenced(marks, current.liveAfter);
      const batch = handoffBatch(sql, ids, marks);
      if (batch.length === 0) {
        await storage.putState({ marks });
        return 'drained';
      }
      const options: HandOffOptions = { mode: 'live' };
      const answer = await broker.handOff(batch, options);
      const next = advanceMarks(marks, batch, answer);
      if ((next.intent ?? '') === (marks.intent ?? '')) throw new Error('the broker acknowledged none of the handoff');
      marks = next;
      await storage.putState({ ...pending, marks });
    }
    // The round limit with work left: continue on the first step of the back-off.
    const more = { marks, due: now() + HANDOFF_RETRY_MS[0]! };
    await storage.putState(more);
    await storage.armBy(more.due);
    return 'more';
  } catch (error) {
    const retries = (stored?.retries ?? 0) + 1;
    const failed: IssuerHandoffState = { ...(marks ? { marks } : {}), retries, due: now() + retryAfter(HANDOFF_RETRY_MS, retries) };
    await storage.putState(failed);
    await storage.armBy(failed.due!);
    console.error('auth-server: delivery handoff failed; the alarm retries it', error);
    return 'failed';
  }
}

/** The marks raised to the live fence, never lowered. */
const fenced = (marks: HandoffMarks, liveAfter: string): HandoffMarks =>
  liveAfter > (marks.intent ?? '') ? { ...marks, intent: liveAfter } : marks;

/**
 * What a request that may owe the broker a handoff (a mail written, the mode told) does: when the
 * retry is armed for, and whether a handoff runs now. A failed handoff's back-off holds: until its
 * `due`, only the alarm hands off, so neither drain reads nor written mail call a broker that just
 * failed, and the deadline is never pulled in. Otherwise a retry is armed on the back-off's first
 * step, keeping an earlier one, and the handoff runs now.
 */
export function armedHandoff(state: IssuerHandoffState | null, now: number): { due: number; runNow: boolean } {
  if ((state?.retries ?? 0) > 0 && state?.due !== undefined && state.due > now) {
    return { due: state.due, runNow: false };
  }
  const first = now + HANDOFF_RETRY_MS[0]!;
  return { due: state?.due !== undefined && state.due < first ? state.due : first, runNow: true };
}

/** Is a retry due at `now`? */
export const handoffDue = (state: IssuerHandoffState | null, now: number): boolean => state?.due !== undefined && state.due <= now;
