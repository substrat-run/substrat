import type { PlatformRequestId, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ClaimIntent, PlatformRequestOutcome } from '@substrat-run/control-plane-api';

/**
 * Where an intent is claimed before its handler runs (`oncePerIntent`): the scope's own drain object,
 * which the pass, a router kick, a scope wake and a broker kick can all reach. The platform's own
 * object and not the scope's row, so it holds for an app on any bundle and adds no column.
 */

/**
 * How long a claim holds without being ended: longer than one mail with its attachments takes, shorter
 * than the fifteen minutes to the next pass, which then runs what a dead drain left.
 */
export const INTENT_CLAIM_MS = 5 * 60_000;

/** How long a done intent's outcome is kept: a settle can fail for as long as the app does not answer. */
export const INTENT_DONE_KEPT_MS = 7 * 24 * 60 * 60_000;

/** Storage keys of the drain object, one per intent. Ids are ULIDs, so they list oldest first. */
export const INTENT_CLAIM_PREFIX = 'intent:';

/** Old claims one claim removes, so the object stays small without a timer of its own. */
export const INTENT_CLAIM_PRUNE = 20;

export interface IntentClaimState {
  at: number;
  /** The drain that runs it. */
  holder: string;
  /** What it came to, once done. Ids only: no address and no message. */
  done?: PlatformRequestOutcome;
}

export type IntentClaimAnswer = { state: 'claimed' } | { state: 'running' } | { state: 'done'; outcome: PlatformRequestOutcome };

export function decideIntentClaim(held: IntentClaimState | undefined, now: number): IntentClaimAnswer {
  if (held?.done) return { state: 'done', outcome: held.done };
  if (held && now < held.at + INTENT_CLAIM_MS) return { state: 'running' };
  return { state: 'claimed' };
}

/** What the drain object answers. `holder` names one attempt, so an old one cannot end a newer claim. */
export interface IntentClaims {
  claimIntent(id: PlatformRequestId, holder: string): Promise<IntentClaimAnswer>;
  endIntent(id: PlatformRequestId, holder: string, done: PlatformRequestOutcome | null): Promise<void>;
}

/**
 * The claim `oncePerIntent` asks for. Where it cannot be asked (the object unbound or unreachable) the
 * intent runs without one, as every intent did before: a mail sent twice beats a mail never sent.
 */
export function claimIntentAt(claimsOf: (tenantId: TenantId, scopeId: ScopeId) => IntentClaims | undefined): ClaimIntent {
  return async (ctx, request) => {
    const unclaimed = { state: 'claimed' as const, end: async () => {} };
    const claims = claimsOf(ctx.tenantId, ctx.scopeId);
    if (!claims) return unclaimed;
    const holder = crypto.randomUUID();
    let answer: IntentClaimAnswer;
    try {
      answer = await claims.claimIntent(request.id, holder);
    } catch (err) {
      console.error('platform drain: an intent could not be claimed; it runs without a claim', err);
      return unclaimed;
    }
    if (answer.state !== 'claimed') return answer;
    return {
      state: 'claimed',
      end: (done) =>
        claims.endIntent(request.id, holder, done).catch((err: unknown) => {
          console.error('platform drain: a claim was not ended; it ends by itself', err);
        }),
    };
  };
}
