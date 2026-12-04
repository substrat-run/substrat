import {
  HANDOFF_RETRY_MS,
  advanceMarks,
  retryAfter,
  type BrokerMessage,
  type DeliveryWitness,
  type HandOffAnswer,
  type HandOffOptions,
  type HandoffMarks,
} from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';

/**
 * The issuer's intent journal beside the delivery broker, in shadow (#3695, K-74 A5).
 *
 * A kernel scope hands its intents to its app's broker after each commit, under the mode the
 * control plane told it on its wake. auth-server runs no kernel scope host and has no wake, so it
 * did neither, and its deployment answered the staff comparison 501. This is the same handoff over
 * its own journal (`platform-requests.ts`), with three differences, each deliberate:
 *
 *  - **Metadata only.** A message carries the row's id, its kind and when it was written, which is
 *    all the comparison reads (`ShadowRecorder` copies no body either). The handoff's read never
 *    selects `payload`, so the address, the subject and the link or code a mail carries stay in
 *    the journal, for the drain that sends it. A kernel scope's message carries the whole row.
 *  - **Shadow unless negotiated.** Live needs the platform's issuer-mail binding and an explicit
 *    pending-read opt-in. The live receiver asks the issuer for status and the platform to drain.
 *  - **The mode is told on the drain's pending read** (`?broker=`), since there is no wake to tell it
 *    on. A read that names none (a control plane from before) leaves the mode as it was.
 *
 * Everything else is the kernel's rule. Going on from off starts the comparison window at the
 * journal's newest row, so nothing written while it was off is handed off; the broker is told that
 * start until it has acknowledged a handoff carrying it. Marks advance only over what the broker
 * acknowledged, and a handoff is idempotent by id at the broker, so a retry after a lost
 * acknowledgement stores nothing twice. A retry is stored before the first broker call, and the
 * issuer's alarm runs it on the kernel's back-off (`HANDOFF_RETRY_MS`).
 */

/** Storage KV keys, never SQL: a dump of the issuer neither carries them nor needs to. */
export const DELIVERY_MODE_KEY = 'delivery-mode';
export const DELIVERY_HANDOFF_KEY = 'delivery-handoff';

/** The modes the platform tells (`deliveryOfScope`). */
export type ToldDeliveryMode = 'off' | 'shadow' | 'live';
export const isToldDeliveryMode = (v: unknown): v is ToldDeliveryMode => v === 'off' || v === 'shadow' || v === 'live';

/** The issuer's mode while it is on. Absent means off. */
export interface IssuerDeliveryMode {
  /** The journal's newest id when the mode went on: the comparison window starts after it. */
  start: HandoffMarks;
  /** The broker has not yet acknowledged a handoff carrying `start`. */
  startPending?: true;
  /** The named environment whose broker it hands off to. Absent: production's. */
  environment?: string;
  /** Only mail newer than this journal id is owed to the live receiver. Empty means no older mail. */
  liveAfter?: string;
}

/**
 * The mode after the platform told `told`. Off clears it. Going on from off seeds the window's start
 * from the journal (`seed`); staying on (shadow ⇄ live) keeps the window and takes the environment.
 */
export function deliveryModeAfter(
  prior: IssuerDeliveryMode | null,
  told: ToldDeliveryMode,
  environment: string | undefined,
  seed: () => HandoffMarks,
  issuerMailLive = false,
): IssuerDeliveryMode | null {
  if (told === 'off') return null;
  const env = environment ? { environment } : {};
  const live = told === 'live' && issuerMailLive && environment === undefined;
  if (prior) {
    if (prior.environment === environment && (prior.liveAfter !== undefined) === live) return prior;
    const { environment: _was, liveAfter: _after, ...rest } = prior;
    return { ...rest, ...env, ...(live ? { liveAfter: seed().intent ?? '' } : {}) };
  }
  const start = seed();
  return { start, startPending: true, ...env, ...(live ? { liveAfter: start.intent ?? '' } : {}) };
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

/**
 * The drain's half of the comparison, from the journal itself: each row past `after`, written before
 * `before` (and at or after `since`), and when the drain settled it — null while it is pending. The
 * kernel's `witnessQueries` over the issuer's table: the drain writes `settled_at`, nothing else does.
 */
export function journalWitness(sql: SqlExec, after: HandoffMarks, before: string, limit: number, since?: string): DeliveryWitness[] {
  return sql
    .exec(
      `SELECT id, requested_at, CASE WHEN status = 'pending' THEN NULL ELSE settled_at END AS delivered_at
         FROM platform_request
        WHERE id > ? AND requested_at < ?${since === undefined ? '' : ' AND requested_at >= ?'}
        ORDER BY id LIMIT ?`,
      after.intent ?? '',
      before,
      ...(since === undefined ? [] : [since]),
      limit,
    )
    .toArray()
    .map((r) => ({
      id: String(r.id),
      kind: 'intent' as const,
      committedAt: String(r.requested_at),
      deliveredAt: r.delivered_at == null ? null : String(r.delivered_at),
    }));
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
  if (!mode || !broker) {
    // Off, or no broker bound: nothing is owed, and a retry left from before is dropped.
    const prior = await storage.getState();
    if (prior?.due !== undefined) await storage.putState(prior.marks ? { marks: prior.marks } : {});
    return 'off';
  }
  const stored = await storage.getState();
  let marks = stored?.marks;
  try {
    marks ??= await broker.marks(ids.tenantId, ids.scopeId);
    // Never below the window's start: what was written while the mode was off is not handed off.
    if ((mode.start.intent ?? '') > (marks.intent ?? '')) marks = { ...marks, intent: mode.start.intent! };
    // Durable before the first send: an object reset while the call is out leaves the alarm a retry.
    // A later back-off deadline already stored stays: a run inside it (the window's start) does not
    // shorten it.
    const due = Math.max(stored?.due ?? 0, now() + HANDOFF_RETRY_MS[0]!);
    const pending: IssuerHandoffState = { marks, ...(stored?.retries ? { retries: stored.retries } : {}), due };
    await storage.putState(pending);
    await storage.armBy(pending.due!);
    for (let round = 0; round < ISSUER_HANDOFF_ROUNDS; round++) {
      // The pending read can renegotiate while an acknowledgement is in flight. A batch
      // selected after that read has to use the new fence, or a shadow batch can skip live mail.
      const current = await storage.getMode();
      if (!current) {
        await storage.putState({ marks });
        return 'off';
      }
      // This call holds the original environment's broker. The armed retry will get the new one.
      if (current.environment !== mode.environment) return 'more';
      if ((current.start.intent ?? '') > (marks.intent ?? '')) marks = { ...marks, intent: current.start.intent! };
      const startPending = current.startPending === true;
      const batch = handoffBatch(sql, ids, marks);
      // Do not turn mail already owed to the drain into a live delivery at the cutover.
      const after = current.liveAfter;
      const live = after !== undefined && (marks.intent ?? '') >= after;
      const sent = after !== undefined && !live ? batch.filter((message) => message.id <= after) : batch;
      const options: HandOffOptions = {
        mode: live ? 'live' : 'shadow',
        ...(startPending ? { start: { tenantId: ids.tenantId, scopeId: ids.scopeId, after: current.start } } : {}),
      };
      // The older rows may have been cleared. Advance to the fence without hiding the new ones.
      if (sent.length === 0 && batch.length > 0 && after !== undefined) {
        marks = { ...marks, intent: after };
        continue;
      }
      if (sent.length === 0 && !startPending) {
        await storage.putState({ marks });
        return 'drained';
      }
      const answer = await broker.handOff(sent, options);
      if (startPending) await startAcknowledged(storage, current);
      if (sent.length === 0) {
        await storage.putState({ marks });
        return 'drained';
      }
      const next = advanceMarks(marks, sent, answer);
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

/** The broker took the window's start: stop sending it, unless the mode went on again meanwhile. */
async function startAcknowledged(storage: HandoffStorage, sent: IssuerDeliveryMode): Promise<void> {
  const fresh = await storage.getMode();
  if (!fresh?.startPending || fresh.start.intent !== sent.start.intent) return;
  const { startPending: _done, ...rest } = fresh;
  await storage.putMode(rest);
}

/**
 * What a request that may owe the broker a handoff (a mail written, the mode told) does: when the
 * retry is armed for, and whether a handoff runs now. A failed handoff's back-off holds: until its
 * `due`, only the alarm hands off, so neither drain reads nor written mail call a broker that just
 * failed, and the deadline is never pulled in. The one exception is the window's start, which runs
 * at once while `startPending` is set, so the comparison window opens when shadow goes on.
 * Otherwise a retry is armed on the back-off's first step, keeping an earlier one, and the
 * handoff runs now.
 */
export function armedHandoff(
  state: IssuerHandoffState | null,
  mode: IssuerDeliveryMode,
  now: number,
): { due: number; runNow: boolean } {
  if ((state?.retries ?? 0) > 0 && state?.due !== undefined && state.due > now) {
    return { due: state.due, runNow: mode.startPending === true };
  }
  const first = now + HANDOFF_RETRY_MS[0]!;
  return { due: state?.due !== undefined && state.due < first ? state.due : first, runNow: true };
}

/** Is a retry due at `now`? */
export const handoffDue = (state: IssuerHandoffState | null, now: number): boolean => state?.due !== undefined && state.due <= now;
