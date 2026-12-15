/**
 * One scheduled pass at a time, and each cron slot once (#4189).
 *
 * A cron slot can be delivered again after its pass finished, together with a later slot: in ten days
 * of prod, eleven slots started two passes at once. Two passes read the same pending work and both do
 * it, and not all of it is safe to do twice: mail is sent before its intent is settled.
 *
 * The claim is one key in one instance of the drain object's class, so it needs no table and no class
 * of its own. It goes with the pass, which K-69 removes.
 */

/**
 * How long a claim holds without being released. A pass that exhausts its isolate never releases, so
 * this has to end before the next slot, fifteen minutes on, with room for a slot that starts late.
 * The longest pass seen ran under eleven minutes.
 */
export const SCHEDULED_PASS_CLAIM_MS = 13 * 60_000;

/** The instance that holds the claim, which no scope's drain object can be named. */
export const SCHEDULED_PASS_OBJECT = 'scheduled-pass';

export interface ScheduledPassState {
  /** The newest slot a pass was started for, epoch ms. Null until a claim names one. */
  slot: number | null;
  /** The pass running now, and when its claim stops holding. Null when none is. */
  running: { holder: string; until: number } | null;
}

/** `claimed`, or why not: the slot (or a newer one) already had its pass, or one is running. */
export type ScheduledPassClaim = 'claimed' | 'slot-already-ran' | 'pass-running';

export interface ScheduledPassClaims {
  claimScheduledPass(holder: string, slot: number | null): Promise<ScheduledPassClaim>;
  releaseScheduledPass(holder: string): Promise<void>;
}

/**
 * What a claim is answered, and the state after it. A slot older than the newest one started counts as
 * run: the pass reads what is pending now, so the newer pass did what the older one would have.
 */
export function decideScheduledPass(
  state: ScheduledPassState | undefined,
  ask: { holder: string; slot: number | null; now: number },
): { claim: ScheduledPassClaim; state: ScheduledPassState } {
  const held = state ?? { slot: null, running: null };
  if (ask.slot !== null && held.slot !== null && ask.slot <= held.slot) return { claim: 'slot-already-ran', state: held };
  if (held.running && ask.now < held.running.until) return { claim: 'pass-running', state: held };
  return {
    claim: 'claimed',
    state: { slot: ask.slot ?? held.slot, running: { holder: ask.holder, until: ask.now + SCHEDULED_PASS_CLAIM_MS } },
  };
}

/**
 * Claim the pass for `scheduledTime`: what releases it, or null when this delivery is to do nothing,
 * which is said in one line. Everything the platform owes rides this pass, so a claim that cannot be
 * asked for (the object unbound or unreachable) runs it, as every delivery did before.
 */
export async function claimScheduledPass(
  claims: ScheduledPassClaims | undefined,
  scheduledTime: number | undefined,
): Promise<{ release(): Promise<void> } | null> {
  if (!claims) return { release: async () => {} };
  const holder = crypto.randomUUID();
  const slot = typeof scheduledTime === 'number' && Number.isFinite(scheduledTime) ? scheduledTime : null;
  try {
    const claim = await claims.claimScheduledPass(holder, slot);
    if (claim !== 'claimed') {
      console.log(JSON.stringify({ scheduledPass: 'skipped', reason: claim, slot: slot === null ? null : new Date(slot).toISOString() }));
      return null;
    }
  } catch (err) {
    console.error('scheduled pass: the claim could not be asked for; the pass runs without it', err);
  }
  return {
    release: () =>
      claims.releaseScheduledPass(holder).catch((err: unknown) => {
        console.error('scheduled pass: the claim was not released; it ends by itself', err);
      }),
  };
}
