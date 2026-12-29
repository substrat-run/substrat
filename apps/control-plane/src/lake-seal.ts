import type { PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { secretBoxFor } from './secret-box.js';

/**
 * #3464 (K-37 limit 6, K-74): the drain seals each event's personal data under its subject's key on the
 * way to the lake, always (`drainScopeEvents`). A control plane with no wrapping key refuses every seal,
 * so a batch carrying personal data ships and stamps nothing and its scope's lake waits, never clear for
 * want of a key. This file says so to staff, since the key itself cannot be read back.
 */

/**
 * Whether this control plane holds a wrapping key of the right size. Neither its id nor the canary is
 * checked: whether it is the directory's key is the canary preflight's answer. Without one, the lake is
 * not being written.
 */
export function lakeHoldsWrappingKey(env: { SECRET_BOX_KEY?: string; SECRET_BOX_KEY_ID?: string }): boolean {
  try {
    return secretBoxFor(env) !== undefined;
  } catch {
    // A key that does not decode to 32 bytes seals nothing either.
    return false;
  }
}

/** The ops-failure row a lake without its key is told by, and what the day's dedupe reads. */
export const LAKE_WITHOUT_KEY_OPERATION = 'sweep.lake-seal';

/**
 * Tells staff, once a UTC day, that the lake waits for its wrapping key: a row in the ledger, which the
 * failure digest mails. The pass's own `event-drain` errors name only the scopes the pass ships itself;
 * one that ships from its drain object logs its failure and nothing more. With a key held, or no lake
 * stream, it reads and writes nothing. Two passes at once can each write the day's row. Never throws.
 */
export async function reportLakeWithoutKey(
  env: Parameters<typeof lakeHoldsWrappingKey>[0] & { SUBSTRAT_OUTBOX_STREAM?: unknown },
  opts: {
    admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
    actor: PlatformActorId;
    now?: () => Date;
  },
): Promise<void> {
  if (!env.SUBSTRAT_OUTBOX_STREAM || lakeHoldsWrappingKey(env)) return;
  const operation = LAKE_WITHOUT_KEY_OPERATION;
  const since = `${(opts.now ?? (() => new Date()))().toISOString().slice(0, 10)}T00:00:00.000Z`;
  try {
    if ((await opts.admin.listOpsFailures(opts.actor, { operation, since, limit: 1 })).length > 0) return;
    await opts.admin.recordOpsFailure({
      actor: opts.actor,
      operation,
      code: null,
      message:
        'the lake waits: this control plane holds no usable wrapping key, so no event with personal data is shipped. ' +
        'Its events stay in each scope\'s outbox, which grows until the key is back; none is lost.',
    });
  } catch (err) {
    console.error('lake: the missing wrapping key was not recorded', err instanceof Error ? err.message : String(err));
  }
}
