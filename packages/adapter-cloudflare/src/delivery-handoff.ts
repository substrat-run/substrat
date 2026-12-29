/**
 * K-74: a scope's handoff state on the Durable Object — what it keeps between commits in storage KV
 * (`DELIVERY_HANDOFF_KEY`), and the retry decision its alarm runs on. The decision is here, with no
 * I/O, so a test runs it on its own clock, as `scope-wake.ts` does for the wake.
 */
import { HANDOFF_RETRY_MS, retryAfter, type DeliveryMode, type HandoffMarks } from '@substrat-run/kernel';

/** The storage key. Storage KV, never SQL: dumps and module SQL cannot see it. */
export const DELIVERY_HANDOFF_KEY = 'delivery-handoff';

export interface HandoffState {
  /** The scope's ids, as the commit that last handed off knew them: what the alarm retries under. */
  tenantId?: string;
  scopeId?: string;
  /**
   * #3639 (D-83): the named environment whose broker the scope hands off to. Absent: production's,
   * `<tenant>/<app>`, as every state written before it. A scope's environment never changes, so a
   * write that does not name it keeps the one stored (`mergeHandoff`), and the erasure finds the
   * broker the scope's messages went to after the mode went off.
   */
  environment?: string;
  /** The greatest id the broker acknowledged, per kind. Absent: ask the broker (`marks`). */
  marks?: HandoffMarks;
  /** Handoffs failed in a row, for the back-off. */
  retries?: number;
  /** Epoch ms the alarm retries at. Absent: nothing to retry. */
  due?: number;
}

/** After a failed handoff: keep what is known, count the failure, and say when to retry. */
export function handoffAfterFailure(
  prior: HandoffState | null,
  marks: HandoffMarks | undefined,
  now: number,
  ids?: { tenantId: string; scopeId: string; environment?: string },
): HandoffState {
  const retries = (prior?.retries ?? 0) + 1;
  const known = marks ?? prior?.marks;
  const tenantId = ids?.tenantId ?? prior?.tenantId;
  const scopeId = ids?.scopeId ?? prior?.scopeId;
  const environment = ids?.environment ?? prior?.environment;
  return {
    ...(tenantId && scopeId ? { tenantId, scopeId } : {}),
    ...(environment ? { environment } : {}),
    ...(known ? { marks: known } : {}),
    retries,
    due: now + retryAfter(HANDOFF_RETRY_MS, retries),
  };
}

/** How many batches one handoff hands off before it leaves the rest to its retry. */
export const HANDOFF_ROUNDS = 20;

/**
 * The retry a handoff stores before its first broker call, and when it stops at its round limit: the
 * first step of the back-off, the retries it has counted so far unchanged. An object reset while the
 * call is out leaves it for the alarm.
 */
export function handoffPending(
  prior: HandoffState | null,
  marks: HandoffMarks | undefined,
  now: number,
  ids: { tenantId: string; scopeId: string; environment?: string },
): HandoffState {
  const known = marks ?? prior?.marks;
  const environment = ids.environment ?? prior?.environment;
  return {
    tenantId: ids.tenantId,
    scopeId: ids.scopeId,
    ...(environment ? { environment } : {}),
    ...(known ? { marks: known } : {}),
    ...(prior?.retries ? { retries: prior.retries } : {}),
    due: now + HANDOFF_RETRY_MS[0]!,
  };
}

/** Do two sets of marks say the same thing? */
export function sameMarks(a: HandoffMarks | undefined, b: HandoffMarks | undefined): boolean {
  return (a?.event ?? '') === (b?.event ?? '') && (a?.intent ?? '') === (b?.intent ?? '');
}

/** Is a retry due at `now`? */
export function handoffDue(state: HandoffState | null, now: number): boolean {
  return state?.due !== undefined && state.due <= now;
}

/**
 * The state to store: `next`, with each mark the greater of it and what `fresh` (read just now)
 * holds, since another commit's handoff may have stored a later one meanwhile. A mark never moves
 * backwards, and no marks are invented where neither side has any.
 */
export function mergeHandoff(fresh: HandoffState | null, next: HandoffState): HandoffState {
  const marks: HandoffMarks = { ...(fresh?.marks ?? {}) };
  for (const [kind, mark] of Object.entries(next.marks ?? {}) as [keyof HandoffMarks, string][]) {
    if (marks[kind] === undefined || mark > marks[kind]!) marks[kind] = mark;
  }
  const { marks: _drop, ...rest } = next;
  // #3639: the environment is the scope's for life; a write that does not name it keeps the stored one.
  const environment = next.environment ?? fresh?.environment;
  const kept = environment ? { ...rest, environment } : rest;
  return fresh?.marks || next.marks ? { ...kept, marks } : kept;
}

/**
 * Does `stored` (read just now) already say what `next` says, so that writing it would change nothing?
 * Never for a state that names a retry: a pending handoff is always stored. Marks that are absent (ask
 * the broker) are told from marks that are empty (it holds none).
 */
export function handoffUnchanged(stored: HandoffState | null, next: HandoffState): boolean {
  if (!stored || next.due !== undefined) return false;
  const fields = new Set([...Object.keys(stored), ...Object.keys(next)] as (keyof HandoffState)[]);
  return [...fields].every((field) =>
    field === 'marks' ? !!stored.marks === !!next.marks && sameMarks(stored.marks, next.marks) : stored[field] === next[field],
  );
}

/**
 * A5 (#3471): the delivery mode the control plane last told this scope (`wake.broker` on its
 * wake's answer), in storage KV under its own key, so a mode change never races the marks a handoff
 * merges. Absent: off, and nothing is handed off.
 */
export const DELIVERY_MODE_KEY = 'delivery-mode';

export interface DeliveryModeState {
  /**
   * Live. A state a scope stored before K-74 may say `shadow` (and carry the comparison window's
   * `start`): read as off, so it hands off nothing, and going live from it seeds again.
   */
  mode: 'live' | 'shadow';
  /**
   * #3639 (D-83): the named environment the control plane told this scope it belongs to
   * (`wake.brokerEnvironment`), whose broker it hands off to. Absent: production's.
   */
  environment?: string;
  /**
   * A6 (#3472): the control plane said the lake is the broker's for this scope (`wake.brokerLake`),
   * so its events handed off live are also owed the lake receiver. Only ever beside `live`.
   */
  lake?: true;
  /**
   * K-74: the control plane said the scope's events go to its app's relay as well
   * (`wake.brokerRelay`), so its events handed off live are also owed the relay. Only ever beside `live`.
   */
  relay?: true;
  /**
   * D-90 (§5): the scope's queued peer calls are the broker's to deliver itself, so each `peer-invoke`
   * intent handed off live is owed the peer receiver. Only ever beside `live`.
   */
  peer?: true;
}

/**
 * The mode state after the control plane answered `mode`. Off clears it. Going live from off (or
 * from a shadow state stored before K-74) seeds: the handoff starts at what the scope holds now
 * (`seed`), so nothing committed while it was not live is handed off.
 */
export function deliveryModeAfter(
  prior: DeliveryModeState | null,
  mode: DeliveryMode,
  seed: () => HandoffMarks,
  /** #3639: the named environment the answer named, or undefined for production. */
  environment?: string,
  /** A6 (#3472): the answer said the lake is the broker's (`wake.brokerLake`). Kept only beside live. */
  lake?: boolean,
  /** K-74: the answer said the relay is owed the scope's events (`wake.brokerRelay`). Kept only beside live. */
  relay?: boolean,
  /** D-90 (§5): the broker delivers the scope's queued peer calls itself. Kept only beside live. */
  peer?: boolean,
): { next: DeliveryModeState | null; seeded: HandoffMarks | null } {
  if (mode === 'off') return { next: null, seeded: null };
  const env = environment ? { environment } : {};
  const owned = {
    ...(lake === true ? { lake: true as const } : {}),
    ...(relay === true ? { relay: true as const } : {}),
    ...(peer === true ? { peer: true as const } : {}),
  };
  if (prior?.mode === 'live') {
    if (prior.environment === environment && prior.lake === owned.lake && prior.relay === owned.relay && prior.peer === owned.peer) {
      return { next: prior, seeded: null };
    }
    return { next: { mode, ...env, ...owned }, seeded: null };
  }
  return { next: { mode, ...env, ...owned }, seeded: seed() };
}
