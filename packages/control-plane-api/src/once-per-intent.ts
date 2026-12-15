import type { PlatformRequest } from '@substrat-run/contracts';
import type { PlatformRequestContext, PlatformRequestHandler, PlatformRequestOutcome } from './platform-drain.js';

/**
 * One drain at a time per intent, for a kind whose effect nothing undoes or recognises a second time:
 * a mail. Two drains can read the same pending row (a scheduled pass beside a kick's), and the settle's
 * compare-and-set picks whose outcome is kept, after both have sent. So the intent is claimed before
 * its handler runs, at a place every drain of the scope asks.
 *
 * The outcome of a done intent is kept there too, written before the settle. A drain that read the row
 * before it was settled, and the next one after a settle that was lost, answer with it and send nothing.
 *
 * **Still at least once.** A claim ends by itself, so a drain that dies between the provider's answer
 * and the write of it leaves an intent the next drain runs again: sent twice, never lost. No provider
 * here takes a key that would close that gap.
 */
export type IntentClaim =
  /** This drain runs it. `end` with the outcome when it is done, with null when it may be tried again. */
  | { state: 'claimed'; end(done: PlatformRequestOutcome | null): Promise<void> }
  /** Another drain is running it. */
  | { state: 'running' }
  /** It ran: what it came to. */
  | { state: 'done'; outcome: PlatformRequestOutcome };

export type ClaimIntent = (ctx: Pick<PlatformRequestContext, 'tenantId' | 'scopeId'>, request: Pick<PlatformRequest, 'id'>) => Promise<IntentClaim>;

export function oncePerIntent(claim: ClaimIntent, handler: PlatformRequestHandler): PlatformRequestHandler {
  return async (ctx, request) => {
    const held = await claim(ctx, request);
    if (held.state === 'running') return { status: 'deferred' };
    if (held.state === 'done') return held.outcome;
    let done: PlatformRequestOutcome | null = null;
    try {
      const outcome = await handler(ctx, request);
      // Only a done one is kept: a refusal's prose can quote the person, and belongs in the scope's own
      // row, where an erasure reaches it.
      if (outcome.status === 'done') done = outcome;
      return outcome;
    } finally {
      await held.end(done);
    }
  };
}
