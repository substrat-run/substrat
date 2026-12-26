import { DELIVER_LOGOUT_KIND, PEER_INVOKE_KIND, type OpsFailureEntry, type ScopeId } from '@substrat-run/contracts';
import type { OpsFailureFilter, OpsFailureInput } from '@substrat-run/kernel';
import { CONNECT_LINK_SEND_RETRY_MAX_MS } from './connect-link-intent.js';
import { EMAIL_QUOTA_WAIT_MS } from './email-intent.js';
import { LOGOUT_RETRY_MAX_MS } from './logout-intent.js';
import {
  allowancePauseHolds,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  PEER_PROCESS_FOLLOW_MAX_MS,
  type StaleIntentKind,
} from './platform-drain.js';
import { RELAY_INTENT_RETRY_MAX_MS } from './relay-intents.js';

/**
 * A platform request that stays pending long past anything its kind waits for is filed once for staff, so
 * a request that never drains is seen rather than holding a place in its scope's queue unnoticed. This
 * module says how long is too long, per kind, and files it. It never settles, retries or drops the
 * request: what becomes of it is decided by whoever reads the row.
 *
 * Each threshold is the longest a request of the kind legitimately waits, plus {@link STALE_INTENT_MARGIN_MS}.
 */

/** What every threshold adds to the longest legitimate wait, so a request that ends on time is never filed. */
export const STALE_INTENT_MARGIN_MS = 24 * 60 * 60_000;

/**
 * Every kind not named in {@link STALE_INTENT_AFTER_MS_BY_KIND}. The longest such a request waits is the
 * drain's attempt ceiling at the widest spacing a handler asks between attempts (a connect link's mail or
 * a relay write backs off to 30 minutes; a scope's own wake asks at least every 15), or a mail held for
 * the platform's daily quota, whichever is longer. Every other wait (a consent request until it expires,
 * a held lease, a throttle) is shorter. A handler that throws counts attempts the same way.
 */
export const STALE_INTENT_AFTER_MS =
  Math.max(MAX_PLATFORM_REQUEST_ATTEMPTS * Math.max(CONNECT_LINK_SEND_RETRY_MAX_MS, RELAY_INTENT_RETRY_MAX_MS), EMAIL_QUOTA_WAIT_MS) +
  STALE_INTENT_MARGIN_MS;

/**
 * The kinds that legitimately wait longer than {@link STALE_INTENT_AFTER_MS}:
 *
 * - a sign-out backs off to an hour between attempts, up to the attempt ceiling;
 * - a queued call into another app may first spend the default wait reaching it, and then follow the
 *   process it started for as long as a process may hold, without counting attempts.
 */
export const STALE_INTENT_AFTER_MS_BY_KIND: Readonly<Record<string, number>> = {
  [DELIVER_LOGOUT_KIND]: MAX_PLATFORM_REQUEST_ATTEMPTS * LOGOUT_RETRY_MAX_MS + STALE_INTENT_MARGIN_MS,
  [PEER_INVOKE_KIND]: STALE_INTENT_AFTER_MS + PEER_PROCESS_FOLLOW_MAX_MS,
};

/** How long a request of `kind` may wait, from when it was requested, before it is filed. */
export function staleIntentAfterMs(kind: string): number {
  return STALE_INTENT_AFTER_MS_BY_KIND[kind] ?? STALE_INTENT_AFTER_MS;
}

/**
 * The most characters of a request's kind a staff row carries. Module code chooses the kind, and the stored
 * row is decoded with no length bound of its own, so the row holds a bounded, printable form of it.
 */
export const STALE_INTENT_KIND_CHARS = 64;

/** The kind as a staff row shows it: control characters replaced, at most {@link STALE_INTENT_KIND_CHARS}. */
export function shownIntentKind(kind: string): string {
  // eslint-disable-next-line no-control-regex
  const printable = [...kind.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?')];
  return printable.length > STALE_INTENT_KIND_CHARS ? `${printable.slice(0, STALE_INTENT_KIND_CHARS).join('')}…` : printable.join('');
}

/** The ledger operation a stale kind is filed under. Under `intent.`, beside the drain's other rows. */
export const staleIntentOperation = (kind: string): string => `intent.stale.${shownIntentKind(kind)}`;

/** How many remembered filings a {@link StaleIntentsFiled} keeps before it starts over. */
export const STALE_INTENTS_REMEMBERED = 1_000;

/**
 * What one isolate remembers the ledger already holds, keyed by scope, kind and the oldest request's time,
 * to spare the ledger read on the next drain of the same stuck scope. A cache only: an entry is added after
 * the ledger answered, and the ledger decides.
 */
export type StaleIntentsFiled = Set<string>;

const hours = (ms: number): string => `${Math.floor(ms / 3_600_000)} hours`;

/**
 * File the stale kinds one drain reported ({@link PlatformDrainReport.stale}) as ONE staff ops failure per
 * scope and kind, not one per drain: a kind is filed only when the ledger holds no row of its operation in
 * the scope since its oldest pending request was requested. So a stall is filed once however many drains
 * see it; once its requests have drained, the next request that waits too long is a new stall and is filed
 * again. The row says the kind, when the oldest was requested, how long ago, and how many wait, and has no
 * tenant, since a tenant-attributed row is readable by that tenant and this is the platform's to act on.
 *
 * A kind the allowance pause holds is not filed while the team is paused: it waits for the pause, which
 * has no bound of its own. It reads nothing when `stale` is empty, and never throws: a drain is never
 * failed by its reporter.
 */
export async function fileStaleIntents(input: {
  list: (filter: OpsFailureFilter) => Promise<OpsFailureEntry[]>;
  record: (entry: Omit<OpsFailureInput, 'actor'>) => Promise<unknown>;
  scope: { scopeId: ScopeId; vertical: string | null; versionId?: string | null };
  stale: readonly StaleIntentKind[] | undefined;
  filed: StaleIntentsFiled;
  /** The team's allowance pause, when the drain had one to ask. */
  pausedUntil?: () => Promise<string | null>;
  now?: () => Date;
}): Promise<void> {
  const { scope } = input;
  const current = new Set((input.stale ?? []).map((k) => `${scope.scopeId}|${k.kind}|${k.oldestAt}`));
  for (const key of input.filed) if (key.startsWith(`${scope.scopeId}|`) && !current.has(key)) input.filed.delete(key);
  if (!input.stale?.length) return;
  if (input.filed.size > STALE_INTENTS_REMEMBERED) input.filed.clear();
  const now = (input.now ?? (() => new Date()))().getTime();
  for (const k of input.stale) {
    const key = `${scope.scopeId}|${k.kind}|${k.oldestAt}`;
    if (input.filed.has(key)) continue;
    try {
      if (allowancePauseHolds(k.kind) && input.pausedUntil && (await input.pausedUntil()) !== null) continue;
      const operation = staleIntentOperation(k.kind);
      const filed = await input.list({ scopeId: scope.scopeId, operation, since: k.oldestAt, limit: 1 });
      if (filed.length === 0) {
        await input.record({
          operation,
          stage: 'stale',
          tenantId: null,
          scopeId: scope.scopeId,
          vertical: scope.vertical,
          version: scope.versionId ?? null,
          origin: 'platform',
          code: 'unavailable',
          message:
            `${k.waiting} platform request${k.waiting === 1 ? '' : 's'} of kind '${shownIntentKind(k.kind)}' pending in this scope; ` +
            `the oldest was requested at ${k.oldestAt}, ${hours(now - Date.parse(k.oldestAt))} ago, past the ` +
            `${hours(staleIntentAfterMs(k.kind))} its kind waits at most. Nothing was settled or dropped.`,
        });
      }
      input.filed.add(key);
    } catch (err) {
      console.warn(JSON.stringify({
        event: 'stale-intents.file-failed',
        scopeId: scope.scopeId,
        kind: k.kind,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }
}
