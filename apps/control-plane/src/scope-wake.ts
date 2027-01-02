/**
 * K-69 (no scheduled walk over tenants), step 4, first phase (rfc/tenant-scale.md §7.4, §12): the
 * platform-intent drain is driven by each scope's own wake (`scope-wake.ts` in adapter-cloudflare),
 * and the `*\/15` pass only checks that nothing was left.
 *
 * Who owns each phase is decided here, in code, and read from no setting:
 * - The platform-intent drain is the scopes' wherever this deployment binds the drain object
 *   (`PLATFORM_DRAIN_KICK`). It ran behind `SCOPE_WAKE_PHASES=platform-requests` in production from
 *   2026-12-11, and that switch was removed after the wait with no rollback.
 * - The lake drain is the pass's ({@link LAKE_DRAIN_OWNER}). A scope's own kick for its lake is
 *   answered `pass` and ships nothing, and the pass ships every scope's events, as it always has;
 *   but under `LAKE_PASS_NET=on` (#3540 c), for a scope the pass leaves outside its own hour, the answer
 *   is `scope` while its drain can ship (`lakeBackstopAsk` in the control plane), so the scope asks again
 *   on its back-off until nothing is left, and `pass` again when only rows the lake
 *   refuses remain (`LAKE_REFUSED_ONLY_KEY`).
 *   `SCOPE_WAKE_PHASES` named whether the scopes owned it (`events`); it is no longer read, so nothing
 *   depends on a value no one can read back. The lake leaves the pass per install through its broker
 *   instead (K-74, A6: `DELIVERY_BROKER_LAKE`), which never read this switch.
 *
 * The intent phase, which the scopes own:
 * - a scope's kick is answered `scope`, so the scope keeps looking on its back-off while the work
 *   stays, and its per-scope drain object (`PlatformDrainKickDO`) drains the phase;
 * - the pass's phase runs in check mode: work younger than `SCOPE_WAKE_CHECK_GRACE_MS` is left to
 *   its scope and counted `held`; older work is drained here as before and counted `rescued`, since
 *   that scope's wake did not come (a lost alarm, a drain that keeps failing). What the check
 *   found is the `scope-wake-check` log line of every pass.
 *
 * #3461: an intent is held only where the hold can delay it and never fail an operation. That is,
 * where the scope's own wake has asked for a drain since the intent was requested (its drain object
 * remembers the ask, `SCOPE_WAKE_KICK`): that drain runs every pending intent, and the wake keeps
 * asking while one stays. An intent no such ask covers (a vertical on an adapter that does not wake
 * itself, whose intents made outside a router-served request wait for the pass) is drained here as
 * before check mode, and counted `unwoken`. And never in a scope already holding half the pending
 * cap (`PLATFORM_REQUEST_HOLD_CEILING`), counted `crowded`: `ctx.requestPlatform` refuses at the
 * cap, and a hold must not be what fills it.
 *
 * The pass's walk is unchanged in this phase. The due index it would be replaced by is noted and
 * compared behind `INTENT_DRAIN_NET=compare` (#3540, `intent-drain-net.ts` in control-plane-api): each
 * selected scope's drain object notes its oldest pending intent, and the pass logs what a read of the
 * index would have found beside its walk. `on` replaces the walk's intent half for the apps it names: the pass
 * asks only the scopes the index lists overdue past the grace (`platformRequestsLeftToNet`).
 */

/**
 * Who ships a scope's events to the lake: the scheduled pass, every scope, every `*\/15`. Not a
 * setting. Handing it to the scopes' own wakes is a code change, and it would first need what #3461
 * gave the intents: a scope on an adapter that does not wake itself would otherwise have its events
 * held for the check's hour before the pass rescued them. A scope whose lake its broker owns (A6) is
 * shipped by its drain object whoever this names. Under `LAKE_PASS_NET=on` a scope the pass leaves outside its
 * own hour is asked for by its own wake instead (see the header).
 */
export const LAKE_DRAIN_OWNER = 'pass';

/**
 * How old work must be before the pass, in check mode, takes it from its scope: an hour, the
 * overdue bound K-69 proposes for the safety net. A scope's own wake looks again within 15 minutes at
 * the most (its back-off's cap), so an hour is several missed looks, not one slow one.
 */
export const SCOPE_WAKE_CHECK_GRACE_MS = 60 * 60_000;

/**
 * #3461: the name the drain route adds to a kick's wants when the kick is a scope's own wake asking
 * for its intents (`source: 'scope'`). The scope's drain object stores when, under
 * {@link SCOPE_WOKE_AT_KEY}, and runs the kick as it runs any other.
 */
export const SCOPE_WAKE_KICK = 'scope-wake';

/**
 * In a kick's `wants`, beside `intents`: the scope was told to stop asking (it is held, or its tenant is), so its
 * drain object owns what waits in it. Kept with the ask while the scope is held; the drain that runs it once the
 * scope is back comes back by itself for what it left pending, as the scope's own wake would have.
 */
export const RETURNED_KICK = 'returned';

/** #3461: the storage key of the scope's drain object that holds its wake's last ask (ISO 8601). */
export const SCOPE_WOKE_AT_KEY = 'scope-woke-at';

/**
 * D-90 (§5): when the scope's drain object last asked the app's broker which of the scope's overdue queued
 * peer calls it holds, kept across its windows, and how long until it asks again: a target away for a day
 * leaves calls overdue at every pass, all of them the broker's.
 */
export const PEER_BROKER_ASKED_AT_KEY = 'peer-broker-asked-at';
export const PEER_BROKER_ASK_MS = 10 * 60_000;
/** The most calls a drain object takes this way at a time; the rest follow as these settle. */
export const PEER_TAKEN_MAX = 100;

/** Events one kicked lake drain ships for a scope; a full batch runs again at the window's end. */
export const SCOPE_WAKE_EVENT_BATCH = 200;

/**
 * #4364: in a kick's `wants`, beside `events`: the scheduled pass shipped a full batch of this scope
 * and leaves the rest to the scope's drain object, which then ships whoever owns the phase, one batch
 * a run, until one comes back short.
 */
export const LAKE_BACKLOG_KICK = 'lake-backlog';

/**
 * #3540 (c): the storage key of the scope's drain object that exists while the lake's last run found only rows
 * it refuses (nothing shipped, nothing held): the scope's own ask is then answered `pass`, since asking again
 * ships nothing. Written when such a run begins (and logged once), removed by the next run that ships or holds.
 */
export const LAKE_REFUSED_ONLY_KEY = 'lake-refused-only';

/** #4364: the storage key of the scope's drain object that holds when it last worked on a handed-over backlog (ISO 8601). */
export const LAKE_BACKLOG_AT_KEY = 'lake-backlog-at';

/**
 * #4364: how long after that the scope's lake is still the object's. The pass reads a scope's events
 * before it asks who ships them, so the answer has to cover a batch the object stamped in between:
 * minutes more than a read takes. Below the 15 minutes between passes, so a hand-over that died
 * costs one pass, and the next ships the scope itself.
 */
export const LAKE_BACKLOG_LEASE_MS = 10 * 60_000;

/** Who owns each phase, as a scope's kick is answered (`WakeAnswer` in adapter-cloudflare). */
export interface ScopeWakeAnswer {
  platformRequests: 'scope' | 'pass';
  events: typeof LAKE_DRAIN_OWNER;
}

/**
 * The answer to a scope's kick. The intent drain is the scope's wherever this deployment can run it
 * from the scope's drain object (the object bound); otherwise the pass keeps it, and the scope asks no
 * more. The lake drain is the pass's ({@link LAKE_DRAIN_OWNER}), so a scope that asked for it
 * leaves it to the pass for the hour its adapter holds it (`SCOPE_WAKE_PASS_HOLD_MS`), except where the
 * route answers `scope` for it under `LAKE_PASS_NET=on`.
 */
export function scopeWakeAnswerOf(can: { kick: boolean }): ScopeWakeAnswer {
  return {
    platformRequests: can.kick ? 'scope' : 'pass',
    events: LAKE_DRAIN_OWNER,
  };
}

/** What the intent phase's check found across one pass (K-69). */
export interface IntentCheckTally {
  /** Scopes with intents younger than the grace, left to their own wake. */
  held: number;
  heldIntents: number;
  /**
   * Scopes whose wake had asked about an intent and still left it pending past the grace, so the
   * pass ran it (#3461: before, any intent the pass ran, which mostly counted older adapters).
   */
  rescued: number;
  rescuedIntents: number;
  /** The first {@link RESCUED_SCOPES_NAMED} of them, by id, so a scope rescued pass after pass can be found. */
  rescuedScopes: string[];
  /**
   * #3461: scopes with intents no ask of their own wake covered, run by the pass as before check
   * mode. Mostly verticals on an adapter that does not wake itself: what has to reach about zero
   * before the pass's walk can go.
   */
  unwoken: number;
  unwokenIntents: number;
  /** #3461: scopes near the pending cap, whose young intents the pass ran instead of holding. */
  crowded: number;
  crowdedIntents: number;
}

/** The parts of a scope's drain report the tally reads (`PlatformDrainReport` in control-plane-api). */
export interface IntentCheckReport {
  leftToScope?: number;
  overdue?: number;
  unwoken?: number;
  crowded?: number;
}

/** How many rescued scopes the check line names. */
export const RESCUED_SCOPES_NAMED = 10;

/** A counter the pass's intent drain adds each scope's answer to; `scopeId` names it if the pass rescued it. */
export function intentCheckTally(): IntentCheckTally & { add(r: IntentCheckReport, scopeId?: string): void } {
  const tally = {
    held: 0,
    heldIntents: 0,
    rescued: 0,
    rescuedIntents: 0,
    rescuedScopes: [] as string[],
    unwoken: 0,
    unwokenIntents: 0,
    crowded: 0,
    crowdedIntents: 0,
    add(r: IntentCheckReport, scopeId?: string) {
      const count = (n: number | undefined, scopes: 'held' | 'rescued' | 'unwoken' | 'crowded') => {
        if (!n) return;
        tally[scopes] += 1;
        tally[`${scopes}Intents`] += n;
      };
      count(r.leftToScope, 'held');
      count(r.overdue, 'rescued');
      if (r.overdue && scopeId !== undefined && tally.rescuedScopes.length < RESCUED_SCOPES_NAMED) tally.rescuedScopes.push(scopeId);
      count(r.unwoken, 'unwoken');
      count(r.crowded, 'crowded');
    },
  };
  return tally;
}

/**
 * The `scope-wake-check` log line's fields, or null when the intent phase is not in check mode (no
 * drain object bound). Written on every pass it is checked, zeros included: a run of zeros is the
 * evidence the safety net can replace the phase, and a missing line would read as no evidence. It
 * carries no lake count: the pass ships the lake itself ({@link LAKE_DRAIN_OWNER}), so nothing is held.
 */
export function scopeWakeCheckLogOf(intents: IntentCheckTally | null): Record<string, unknown> | null {
  if (!intents) return null;
  return {
    platformRequests: {
      held: intents.held,
      heldIntents: intents.heldIntents,
      rescued: intents.rescued,
      rescuedIntents: intents.rescuedIntents,
      // Only when there is one: the line of a pass with none reads as it always did.
      ...(intents.rescuedScopes.length > 0 ? { rescuedScopes: intents.rescuedScopes } : {}),
      unwoken: intents.unwoken,
      unwokenIntents: intents.unwokenIntents,
      crowded: intents.crowded,
      crowdedIntents: intents.crowdedIntents,
    },
  };
}
