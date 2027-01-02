import { environmentName, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { deliveryModeOf, type DeliveryMode } from '@substrat-run/kernel';
import { SCOPE_PROMPT_BOUND_MS, boundedCall, type ScopePrompt } from './scope-prompt.js';

/**
 * A scope that has work for the platform wakes itself (K-69, no scheduled walk over tenants;
 * rfc/tenant-scale.md §7.4, step 4).
 *
 * Two kinds of work leave a scope only when the platform comes for them: its pending platform
 * intents (`_substrat_platform_requests`) and its outbox rows not yet shipped to the lake
 * (`_substrat_outbox.drained_at IS NULL`). Until now the control plane's `*\/15` pass walked every
 * active scope to look, 96 times a day, whether the scope had any. Here the scope asks instead: after
 * a commit leaves work of either kind, it arms its alarm, and the alarm asks the control plane to
 * drain it (`/internal/drain-scope`, the router's kick, #3388's per-scope drain object). While the
 * work stays, the alarm stays armed, backing off to the pass's own cadence. A scope with nothing
 * pending arms nothing, so an idle scope costs no request at all (D-79, idle tenant costs storage only).
 *
 * The control plane's answer says, per phase, who owns the work right now: `scope` (the phase is the
 * scopes' and its pass only checks: the intents wherever it binds the drain object) or `pass` (the
 * pass still drains it, as it always has: the hosted control plane answers so for the lake, in code).
 * A phase the pass owns gets the commit's kick and no retries:
 * an intent's attempt ceiling is counted in drains and calibrated to the pass's cadence, and two
 * drivers would spend it twice as fast. A control plane that predates the answer is read as `pass`.
 * A scope that is suspended or archived, or whose tenant is suspended, is answered `pass` too: nothing runs its
 * intents until it is back, and its drain object at the control plane then does.
 *
 * This module is the decision, with no I/O of its own: the scope object hands it what it found
 * (`WakeWork`) and how to reach the control plane (`kick`), and stores what it returns.
 */

/** How long after a commit that enqueued an intent the scope asks for a drain. */
export const SCOPE_WAKE_INTENTS_DELAY_MS = 2_000;

/**
 * How long after a commit that left undrained events the scope asks for the lake drain. Shipping
 * coalesces within it: a busy scope ships at most once per window, and an event reaches the lake
 * within it, where the pass took up to 15 minutes. Proposed default; the owner's choice.
 */
export const SCOPE_WAKE_EVENTS_DELAY_MS = 5 * 60_000;

/**
 * The gaps between a scope's looks while its work stays, once the control plane owns nothing for it
 * or a kick was lost: one, two, four and eight minutes, then the pass's 15 for as long as it lasts.
 * Each look checks first and asks only if the work is still there.
 */
export const SCOPE_WAKE_BACKOFF_MS: readonly number[] = [60_000, 2 * 60_000, 4 * 60_000, 8 * 60_000, 15 * 60_000];

/**
 * K-74: how long a scope whose lake its broker owns leaves a young event to the broker before it asks the
 * control plane to ship it itself: the control plane's own hold (`BROKER_LIVE_HOLD_MS`, held equal by a test
 * there). An ask before it ships nothing, so the scope waits for the oldest undrained event to reach it.
 */
export const SCOPE_WAKE_LAKE_HOLD_MS = 10 * 60_000;

/**
 * K-74: the longest a scope of a lake its broker owns goes without an answer, and the gap between asks that left the
 * same oldest event: the pass's hold plus the commit window, which is the cadence a scope asked at before, so it
 * never asks more often than it did.
 */
export const SCOPE_WAKE_LAKE_ASK_EVERY_MS = 65 * 60_000;

/** How long a scope leaves its lake shipping to the pass once the control plane says the pass owns it. */
export const SCOPE_WAKE_PASS_HOLD_MS = 60 * 60_000;

export type WakePhase = 'intents' | 'events';

/**
 * What the scope found after a commit: two reads by index, a row or two each. Every commit pays
 * them, so neither scans: the intent table has no index on its status, and the newest id by primary
 * key says whether anything was enqueued since the scope last asked.
 */
export interface CommitWork {
  /** The newest intent's id, whatever its status, or null when the scope has none. */
  newestIntent: string | null;
  /** Any outbox row this scope emitted that has not been shipped. */
  undrainedEvents: boolean;
}

/** What the scope found at its alarm, which also asks whether any intent is still pending. */
export interface WakeWork extends CommitWork {
  pendingIntents: boolean;
  /**
   * K-74: set only where the scope's lake is its broker's and it holds an undrained event: the oldest one's id
   * and the instant it reaches the broker's hold (epoch ms). Before it, asking for the lake ships nothing; and
   * asking again while the same event is still the oldest ships nothing more, since the ask that could ship it has
   * been made (a row the lake refuses stays the oldest for good).
   */
  lake?: { oldest: string; youngUntil: number };
  /** K-74: whether the broker owns this scope's lake, said on its own so that a look with nothing undrained does not read as `not owned`. */
  lakeOwned?: boolean;
}

/** Who owns a phase's work, as the control plane answered (`scope`), or the pass still does. */
export type WakeOwner = 'scope' | 'pass';

/** The control plane's answer to a scope's kick. Null: the kick did not land. */
export interface WakeAnswer {
  platformRequests?: WakeOwner;
  events?: WakeOwner;
  /**
   * A5 (#3471): the delivery mode the control plane holds for this scope's tenant. Absent (a control
   * plane from before it): unchanged. A control plane from before K-74 may say `shadow`: read as `off`.
   */
  broker?: DeliveryMode;
  /**
   * #3639 (D-83): the named environment whose broker the scope hands off to, answered only to a
   * kick saying it can name one (`brokerEnvironments`). Absent: production's.
   */
  brokerEnvironment?: string;
  /**
   * A6 (#3472): the lake is the broker's for this scope's events (`DELIVERY_BROKER_LAKE`), so its
   * events handed off live are also owed the lake receiver. Taken only with `broker: 'live'`.
   */
  brokerLake?: true;
  /**
   * K-74: the scope's events go to its app's relay as well (`DELIVERY_BROKER_RELAY`), so its events
   * handed off live are also owed the relay subscription. Taken only with `broker: 'live'`.
   */
  brokerRelay?: true;
  /**
   * D-90 (§5): the broker delivers the scope's queued peer calls itself (`DELIVERY_BROKER_PEER`), so each
   * `peer-invoke` intent handed off live is owed the peer receiver. Taken only with `broker: 'live'`.
   */
  brokerPeer?: true;
  /** K-74: the control plane's answer to a scope's ask for its outbox prune. Absent: a control plane that does not know the ask. */
  pruneHandOff?: { granted: { versionId: string; retentionDays: number; acknowledged?: { at: string; upTo: number } } } | { refused: string };
}

/** The body a scope's kick carries — the router kick's, with `events` and its source. */
export interface WakeKick {
  tenantId: TenantId;
  scopeId: ScopeId;
  platformRequests: boolean;
  events: boolean;
  source: 'scope';
  /**
   * #3639: this scope hands off to the broker of the environment its answer names. A control plane
   * tells a named environment's scope a mode only on a kick that says so: a scope from before would
   * hand off to production's broker.
   */
  brokerEnvironments: true;
  /**
   * K-74: run what is pending now, held for no broker. A live tenant's young intents are its broker's
   * to ask for, and a scope that has only just heard that it is live told no broker of the ones it holds.
   */
  broker?: true;
  /** This store was loaded by a move and not opened yet (`MoveAwaits`): open the one the scope is routed to. Sent alone. */
  awaits?: true;
  /**
   * K-74: the scope's ask for its outbox prune, over the app's door only: `cannot` says why it will not delete itself (the
   * pass then keeps it), else its version and what its alarm has deleted and not had acknowledged. Sent with
   * `platformRequests: false, events: false`, written out.
   */
  prune?: { cannot: string } | { versionId: string; report?: { count: number; through: string; at: string; upTo: number } };
}

/** What a scope keeps between its wakes, in its own storage (`SCOPE_WAKE_KEY`). */
export interface ScopeWakeState {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** Epoch ms each phase is next looked at. Absent: nothing due. */
  due: Partial<Record<WakePhase, number>>;
  /** Looks that found the phase's work still there, for the back-off. */
  retries: Partial<Record<WakePhase, number>>;
  /** The newest intent the scope's alarm has already looked at: a commit adding none newer asks nothing. */
  intentsMark?: string;
  /** Epoch ms until which lake shipping is left to the pass (`SCOPE_WAKE_PASS_HOLD_MS`). */
  eventsHeldUntil?: number;
  /**
   * K-74: the last answered ask for the lake: when, and which event was then the oldest undrained one. Kept
   * (under this same key) for `SCOPE_WAKE_LAKE_ASK_EVERY_MS`: it is what lets a scope of a lake its broker owns
   * wait out a young event, and wait between asks that left the same oldest event, with at most one ask an
   * hour in either case — the hour is also how long a scope can go without hearing a switch (relay, peer calls).
   */
  lakeAsked?: { at: number; oldest: string | null };
}

/** The storage key a scope keeps its wake under. Storage KV, never SQL: dumps and module SQL cannot see it. */
export const SCOPE_WAKE_KEY = 'scope-wake';

const backoff = (retries: number): number =>
  SCOPE_WAKE_BACKOFF_MS[Math.min(Math.max(retries, 1), SCOPE_WAKE_BACKOFF_MS.length) - 1]!;

const blank = (ids: { tenantId: TenantId; scopeId: ScopeId }): ScopeWakeState => ({
  tenantId: ids.tenantId,
  scopeId: ids.scopeId,
  due: {},
  retries: {},
});

/**
 * After a commit: what to arm. Returns the new state, or `null` when nothing changes (the common
 * case on a busy scope: its wake is already armed, or it has nothing pending).
 *
 * An intent wakes the scope only when it is NEWER than what a kick already asked for. A pending
 * intent that keeps failing is the back-off's to retry, never every commit's: the drain spends one
 * of its attempts each time it runs it.
 */
export function wakeAfterCommit(
  prior: ScopeWakeState | null,
  ids: { tenantId: TenantId; scopeId: ScopeId },
  work: CommitWork,
  now: number,
): ScopeWakeState | null {
  const freshIntent =
    work.newestIntent !== null && (prior?.intentsMark === undefined || work.newestIntent > prior.intentsMark);
  const intentsAt = now + SCOPE_WAKE_INTENTS_DELAY_MS;
  const wantsIntents = freshIntent && !(prior?.due.intents !== undefined && prior.due.intents <= intentsAt);
  const held = prior?.eventsHeldUntil !== undefined && prior.eventsHeldUntil > now;
  const wantsEvents = work.undrainedEvents && prior?.due.events === undefined && !held;
  if (!wantsIntents && !wantsEvents) return null;
  const next: ScopeWakeState = prior
    ? { ...prior, due: { ...prior.due }, retries: { ...prior.retries } }
    : blank(ids);
  if (wantsIntents) {
    next.due.intents = intentsAt;
    delete next.retries.intents;
  }
  if (wantsEvents) next.due.events = now + SCOPE_WAKE_EVENTS_DELAY_MS;
  return next;
}

/** Whether two records say the same, whatever order their keys were written in. */
export function sameWakeState(a: ScopeWakeState, b: ScopeWakeState | null): boolean {
  const ordered = (value: unknown): unknown =>
    value !== null && typeof value === 'object'
      ? Object.entries(value).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => [k, ordered(v)])
      : value;
  return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
}

/** The instant the scope's alarm should fire for its wake, or null when nothing is due. */
export function wakeDueAt(state: ScopeWakeState | null): number | null {
  if (!state) return null;
  const times = Object.values(state.due).filter((t): t is number => typeof t === 'number');
  return times.length ? Math.min(...times) : null;
}

/**
 * The alarm: look at each due phase, ask for what is still there, and say when to look again.
 * Returns the state to keep, or `null` when nothing is left to keep (delete it).
 *
 * `probe` runs only when a phase is due, and `kick` only when a due phase still has work.
 */
export async function runWake(
  state: ScopeWakeState,
  now: number,
  probe: () => WakeWork,
  kick: (body: WakeKick) => Promise<WakeAnswer | null>,
): Promise<ScopeWakeState | null> {
  const next: ScopeWakeState = { ...state, due: { ...state.due }, retries: { ...state.retries } };
  const due = (p: WakePhase) => next.due[p] !== undefined && next.due[p]! <= now;
  if (!due('intents') && !due('events')) return settled(next, now);
  const work = probe();
  // K-74: a young event of a lake the broker owns is the broker's to ship: look again when it is old enough.
  // Waited out, with no ask, while the last answer is under an hour old and either the oldest event is young or it
  // is the one the last ask left: at an hour the ask is made anyway, so the scope hears every switch within it.
  let waitUntil: number | undefined;
  if (due('events') && work.undrainedEvents && work.lake) {
    const last = state.lakeAsked;
    const lastAskEnds = last !== undefined && last.at <= now ? last.at + SCOPE_WAKE_LAKE_ASK_EVERY_MS : undefined;
    if (lastAskEnds !== undefined && lastAskEnds > now) {
      if (work.lake.youngUntil > now) waitUntil = Math.min(work.lake.youngUntil, lastAskEnds);
      else if (last!.oldest === work.lake.oldest) waitUntil = lastAskEnds;
    } else if (work.lake.youngUntil > now && last === undefined) {
      // Never asked: the wait starts the hour the scope may go without an answer, so a scope whose events the
      // broker always ships first still asks (and hears any switch) within an hour of its first look.
      waitUntil = work.lake.youngUntil;
      next.lakeAsked = { at: now, oldest: null };
    }
  }
  // A scope whose lake is not (any longer) its broker's has no use for the record.
  if (work.lakeOwned === false && next.lakeAsked !== undefined && due('events')) delete next.lakeAsked;
  const lakeYoung = waitUntil !== undefined;
  const asks = {
    intents: due('intents') && work.pendingIntents,
    events: due('events') && work.undrainedEvents && !lakeYoung,
  };
  if (lakeYoung) next.due.events = waitUntil!;
  // Looked at: a later commit wakes the scope only for an intent newer than this, settled or not.
  // Advanced whatever the kick's fate, since a pending intent's retries are the back-off's, not a commit's.
  if (due('intents') && work.newestIntent !== null) next.intentsMark = work.newestIntent;
  // A due phase whose work is gone is done: a drain from elsewhere (the router's kick, the pass) took it.
  for (const p of ['intents', 'events'] as const) {
    if (due(p) && !asks[p] && !(p === 'events' && lakeYoung)) {
      delete next.due[p];
      delete next.retries[p];
    }
  }
  if (!asks.intents && !asks.events) return settled(next, now);
  const answer = await kick({
    tenantId: state.tenantId,
    scopeId: state.scopeId,
    platformRequests: asks.intents,
    events: asks.events,
    source: 'scope',
    brokerEnvironments: true,
  }).catch(() => null);
  const owner = (p: WakePhase): WakeOwner | 'lost' =>
    answer === null ? 'lost' : ((p === 'intents' ? answer.platformRequests : answer.events) ?? 'pass');
  if (asks.events && answer !== null && work.lake) next.lakeAsked = { at: now, oldest: work.lake.oldest };
  for (const p of ['intents', 'events'] as const) {
    if (!asks[p]) continue;
    const o = owner(p);
    if (o === 'pass') {
      // The pass drains it, as it always has. No retries from here, which would spend an intent's
      // attempts twice as fast or ship an event the pass is shipping too.
      delete next.due[p];
      delete next.retries[p];
      if (p === 'events') next.eventsHeldUntil = now + SCOPE_WAKE_PASS_HOLD_MS;
      continue;
    }
    // `scope`: the drain is on its way; look again later and ask once more if the work is still
    // there. `lost`: the kick never landed, so nothing was spent; ask again on the same back-off.
    const retries = (next.retries[p] ?? 0) + 1;
    next.retries[p] = retries;
    next.due[p] = now + backoff(retries);
    if (p === 'events' && o === 'scope') delete next.eventsHeldUntil;
  }
  return settled(next, now);
}

/**
 * What the alarm stores after its kick, keeping what a commit registered while the kick was out.
 *
 * The alarm reads the state (`read`), awaits the control plane, and builds `next` from that read.
 * The object takes other calls during the await, so a commit may have stored a phase in the
 * meantime (`fresh`). Writing `next` as it stands would drop it, and the wake it asked for with it.
 * So a phase whose due time in `fresh` differs from the one the alarm read was set meanwhile, and is
 * kept: the earlier of it and `next`'s. A newer intent mark is kept too.
 *
 * A commit that found the look the alarm was running for stored nothing, so nothing of it shows here:
 * the object judges what it holds once more where a commit was noted meanwhile (`wakeAfterCommit` over this result).
 */
export function keepRegisteredMeanwhile(
  read: ScopeWakeState,
  next: ScopeWakeState | null,
  fresh: ScopeWakeState | null,
): ScopeWakeState | null {
  if (!fresh) return next;
  const meanwhile = (['intents', 'events'] as const).filter((p) => fresh.due[p] !== undefined && fresh.due[p] !== read.due[p]);
  const newerMark = fresh.intentsMark !== undefined && (next?.intentsMark === undefined || fresh.intentsMark > next.intentsMark);
  if (meanwhile.length === 0 && !newerMark) return next;
  const merged: ScopeWakeState = next
    ? { ...next, due: { ...next.due }, retries: { ...next.retries } }
    : { tenantId: fresh.tenantId, scopeId: fresh.scopeId, due: {}, retries: {} };
  for (const p of meanwhile) {
    const theirs = fresh.due[p]!;
    merged.due[p] = merged.due[p] === undefined ? theirs : Math.min(merged.due[p]!, theirs);
  }
  if (newerMark) merged.intentsMark = fresh.intentsMark;
  return merged;
}

/** Drop what no longer says anything; null when the whole state says nothing. */
function settled(state: ScopeWakeState, now: number): ScopeWakeState | null {
  if (state.eventsHeldUntil !== undefined && state.eventsHeldUntil <= now) delete state.eventsHeldUntil;
  const keeps = wakeDueAt(state) !== null || state.eventsHeldUntil !== undefined || state.intentsMark !== undefined || state.lakeAsked !== undefined;
  if (!keeps) return null;
  // A mark with nothing armed is still worth keeping: without it the next commit would ask again for
  // an intent a kick already covered. It is one short string.
  return state;
}

/**
 * The kick, over the ask the script can make (`scopePromptOf`), as the scope sweeper's kick goes. Null
 * when the call did not land or the answer was not a 2xx; an answer without `wake` (a control plane
 * that predates it) reads as `{}`, which `runWake` takes as the pass owning both phases.
 */
export async function kickControlPlane(
  ask: ScopePrompt,
  body: WakeKick,
  timeoutMs: number = SCOPE_PROMPT_BOUND_MS,
): Promise<WakeAnswer | null> {
  // The scope's alarm awaits this before its retries, its purge and its prune, so a control plane that never answers
  // would hold all of them for the runtime's own limit.
  return boundedCall(timeoutMs, async (signal) => kickAnswerOf(await ask(body, signal)));
}

async function kickAnswerOf(res: Response): Promise<WakeAnswer | null> {
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const answer = (await res.json().catch(() => ({}))) as {
    wake?: {
      platformRequests?: unknown;
      events?: unknown;
      broker?: unknown;
      brokerEnvironment?: unknown;
      brokerLake?: unknown;
      brokerRelay?: unknown;
      brokerPeer?: unknown;
    };
    pruneHandOff?: unknown;
  };
  const pruneHandOff = pruneHandOffOf(answer.pruneHandOff);
  const ownerOf = (v: unknown): WakeOwner | undefined => (v === 'scope' || v === 'pass' ? v : undefined);
  const wake = answer.wake ?? {};
  const platformRequests = ownerOf(wake.platformRequests);
  const events = ownerOf(wake.events);
  const pruneOnly = pruneHandOff ? { pruneHandOff } : {};
  const broker = deliveryModeOf(wake.broker);
  // #3639: an environment's name, never production's; anything else is not a name, and a mode it
  // came with is not taken either, so a malformed answer never sends to production's broker instead.
  const named = wake.brokerEnvironment === undefined ? undefined : environmentName.safeParse(wake.brokerEnvironment);
  if (named && !named.success) {
    return { ...(platformRequests ? { platformRequests } : {}), ...(events ? { events } : {}), ...pruneOnly };
  }
  return {
    ...pruneOnly,
    ...(platformRequests ? { platformRequests } : {}),
    ...(events ? { events } : {}),
    ...(broker ? { broker } : {}),
    ...(named?.success ? { brokerEnvironment: named.data } : {}),
    // A6: only a literal true, and only beside live: anything else leaves the lake to the drain.
    ...(broker === 'live' && wake.brokerLake === true ? { brokerLake: true as const } : {}),
    // K-74: the same for the relay — anything but a literal true beside live owes it nothing.
    ...(broker === 'live' && wake.brokerRelay === true ? { brokerRelay: true as const } : {}),
    // D-90 (§5): the same for the broker's own peer delivery — anything else leaves peer calls to the drain.
    ...(broker === 'live' && wake.brokerPeer === true ? { brokerPeer: true as const } : {}),
  };
}

/** K-74: the answer to a scope's prune ask, taken only in its exact shape; anything else is no answer. */
function pruneHandOffOf(v: unknown): WakeAnswer['pruneHandOff'] | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as { granted?: unknown; refused?: unknown };
  if (typeof o.refused === 'string') return { refused: o.refused.slice(0, 300) };
  const g = o.granted as { versionId?: unknown; retentionDays?: unknown; acknowledged?: unknown } | undefined;
  if (!g || typeof g.versionId !== 'string' || !Number.isInteger(g.retentionDays) || (g.retentionDays as number) < 1) return undefined;
  const a = g.acknowledged as { at?: unknown; upTo?: unknown } | undefined;
  const acknowledged = a && typeof a.at === 'string' && Number.isInteger(a.upTo) ? { at: a.at, upTo: a.upTo as number } : undefined;
  return { granted: { versionId: g.versionId, retentionDays: g.retentionDays as number, ...(acknowledged ? { acknowledged } : {}) } };
}
