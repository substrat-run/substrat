/**
 * K-69 (no scheduled walk over tenants), step 4, first phase (rfc/tenant-scale.md §7.4, §12): the
 * platform-intent drain and the lake drain are driven by each scope's own wake
 * (`scope-wake.ts` in adapter-cloudflare), and the `*\/15` pass only checks that nothing was left.
 *
 * The platform-intent drain is the scopes' wherever this deployment binds the drain object
 * (`PLATFORM_DRAIN_KICK`), with no switch: `SCOPE_WAKE_PHASES=platform-requests` ran in production from
 * 2026-12-11 and its switch was removed after the wait with no rollback. One switch, `SCOPE_WAKE_PHASES`,
 * still names whether the scopes own the lake drain too (`events`); unset, the pass drains the lake for
 * every scope and a scope's kick ships nothing. The word `platform-requests` is still accepted, and
 * changes nothing, so a value set before the removal reads the same.
 *
 * A phase the scopes own:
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
 * The pass's walk is unchanged in this phase: replacing it with the safety net's query over a due
 * index is the next PR, once the `rescued` counts have been watched.
 */

/** The phase `SCOPE_WAKE_PHASES` can still hand to the scopes: the lake drain. */
export interface ScopeWakePhases {
  events: boolean;
}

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

/** #3461: the storage key of the scope's drain object that holds its wake's last ask (ISO 8601). */
export const SCOPE_WOKE_AT_KEY = 'scope-woke-at';

/** Events one kicked lake drain ships for a scope; a full batch runs again at the window's end. */
export const SCOPE_WAKE_EVENT_BATCH = 200;

/**
 * #4364: in a kick's `wants`, beside `events`: the scheduled pass shipped a full batch of this scope
 * and leaves the rest to the scope's drain object, which then ships whoever owns the phase, one batch
 * a run, until one comes back short.
 */
export const LAKE_BACKLOG_KICK = 'lake-backlog';

/** #4364: the storage key of the scope's drain object that holds when it last worked on a handed-over backlog (ISO 8601). */
export const LAKE_BACKLOG_AT_KEY = 'lake-backlog-at';

/**
 * #4364: how long after that the scope's lake is still the object's. The pass reads a scope's events
 * before it asks who ships them, so the answer has to cover a batch the object stamped in between:
 * minutes more than a read takes. Below the 15 minutes between passes, so a hand-over that died
 * costs one pass, and the next ships the scope itself.
 */
export const LAKE_BACKLOG_LEASE_MS = 10 * 60_000;

/**
 * `SCOPE_WAKE_PHASES` → whether the scopes own the lake drain. `platform-requests` is accepted and
 * changes nothing: that phase is the scopes' with no switch. A word it does not know is warned about
 * and ignored, so a typo leaves the lake with the pass, which is the safe side.
 */
export function scopeWakePhasesOf(raw: string | undefined): ScopeWakePhases {
  const phases: ScopeWakePhases = { events: false };
  for (const word of (raw ?? '').split(',').map((w) => w.trim()).filter(Boolean)) {
    if (word === 'events') phases.events = true;
    else if (word !== 'platform-requests') {
      console.warn(`SCOPE_WAKE_PHASES: '${word}' is not events; ignored, the lake drain stays with the pass`);
    }
  }
  return phases;
}

/** Who owns each phase, as a scope's kick is answered (`WakeAnswer` in adapter-cloudflare). */
export interface ScopeWakeAnswer {
  platformRequests: 'scope' | 'pass';
  events: 'scope' | 'pass';
}

/**
 * The answer to a scope's kick. The intent drain is the scope's wherever this deployment can run it
 * from the scope's drain object (the object bound). The lake drain is the scope's only when the switch
 * names it too, and the lake sink is bound and a vertical reachable. Otherwise the pass keeps a phase,
 * and the scope asks no more.
 */
export function scopeWakeAnswerOf(phases: ScopeWakePhases, can: { kick: boolean; ship: boolean }): ScopeWakeAnswer {
  return {
    platformRequests: can.kick ? 'scope' : 'pass',
    events: phases.events && can.kick && can.ship ? 'scope' : 'pass',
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

/** A counter the pass's intent drain adds each scope's answer to. */
export function intentCheckTally(): IntentCheckTally & { add(r: IntentCheckReport): void } {
  const tally = {
    held: 0,
    heldIntents: 0,
    rescued: 0,
    rescuedIntents: 0,
    unwoken: 0,
    unwokenIntents: 0,
    crowded: 0,
    crowdedIntents: 0,
    add(r: IntentCheckReport) {
      const count = (n: number | undefined, scopes: 'held' | 'rescued' | 'unwoken' | 'crowded') => {
        if (!n) return;
        tally[scopes] += 1;
        tally[`${scopes}Intents`] += n;
      };
      count(r.leftToScope, 'held');
      count(r.overdue, 'rescued');
      count(r.unwoken, 'unwoken');
      count(r.crowded, 'crowded');
    },
  };
  return tally;
}

/**
 * The `scope-wake-check` log line's fields, or null when no phase is in check mode. Written on every
 * pass a phase is checked, zeros included: a run of zeros is the evidence the safety net can replace
 * the phase, and a missing line would read as no evidence.
 */
export function scopeWakeCheckLogOf(
  intents: IntentCheckTally | null,
  events: { held: number; heldEvents: number; rescued: number } | null | undefined,
): Record<string, unknown> | null {
  if (!intents && !events) return null;
  return {
    ...(intents
      ? {
          platformRequests: {
            held: intents.held,
            heldIntents: intents.heldIntents,
            rescued: intents.rescued,
            rescuedIntents: intents.rescuedIntents,
            unwoken: intents.unwoken,
            unwokenIntents: intents.unwokenIntents,
            crowded: intents.crowded,
            crowdedIntents: intents.crowdedIntents,
          },
        }
      : {}),
    ...(events ? { events } : {}),
  };
}
