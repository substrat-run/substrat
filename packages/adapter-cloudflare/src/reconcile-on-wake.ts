/**
 * K-69 (no scheduled walk over tenants), step 5 of rfc/tenant-scale.md §7.5: the scope's half of
 * the on-wake provision reconcile.
 *
 * A promote re-uploads the serving script in place (K-33), so every scope runs the new code from
 * its next wake, and its migration pass runs on that wake (`ensureMigrations`). What the code
 * cannot do from inside the scope is the provision reconcile (#1172): it needs the platform's
 * directory (entitlements, identity links, connection grants, the receipt), which a sandboxed
 * vertical never reaches. So the scope ASKS, once per version, through the road a sandbox-clean
 * scope already has upward: an intent in its own platform-intent journal
 * (docs/architecture/platform-intents.md). The scope's own wake (step 4, `scope-wake.ts`) is armed
 * when the ask is written, so its alarm asks for the drain within seconds whatever request woke the
 * scope (#3435: a wake whose requests committed nothing used to wait for the next pass). The
 * router's kick after a committed invoke still drains it sooner when there is one, and the pass is
 * the backstop. The handler decides from the directory, with the batched pass's own rule
 * (`provisionReconcileTarget`), and does nothing when the receipt already matches.
 *
 * The scope remembers what it asked for in `_substrat_meta` (`RECONCILE_ASKED_KEY`, and the ask
 * itself in `RECONCILE_ASK_KEY`), in the same transaction as the intent row, so asking is once per version, not once per wake: a scope evicted
 * and revived a hundred times a day writes one row per promote. Nothing here may fail the
 * migration pass it runs after: a scope that cannot ask stays on the batched pass, which is still
 * running (step 5 keeps it until the count has been watched through several promotes).
 *
 * Once per version, unless the answer did not cover the version (`reaskDue`). The settled ask is in
 * the scope's own journal, so a later wake reads it without asking anyone. Two answers do not cover
 * what the scope runs, and on either the next wake asks again:
 *
 * - **The ask gave up** (`failed`, at the drain's attempt ceiling or on a terminal refusal). The
 *   batched pass used to be the only thing that reached that scope again on that version.
 * - **The answer named another version.** A promote uploads the script first and writes the serving
 *   pointer after, so a scope can wake on the new code while the directory still names the old
 *   version. A drain in that window answers `up-to-date` for the old one, and a scope that took
 *   that as done would never ask for the version it runs. The same holds for an earlier ask a
 *   later promote leaned on (one pending ask is enough, below) when it settled before the pointer
 *   moved.
 *
 * Each version is asked at most `RECONCILE_ASKS_PER_VERSION` times. An answer that keeps missing
 * (a directory that cannot name what the scope runs) is left to the batched pass after that,
 * instead of an intent on every wake.
 */
import {
  MAX_PENDING_PLATFORM_REQUESTS,
  PROVISION_RECONCILE_KIND,
  platformRequestId,
  provisionReconcileResult,
} from '@substrat-run/contracts';
import { IS_COPY_SQL, MODULE_INTENT_ROOM_PARAMS, MODULE_INTENT_ROOM_SQL } from '@substrat-run/kernel';
import { tableExists } from './table-exists.js';

/** The `_substrat_meta` key holding the version this scope last asked a reconcile for. */
export const RECONCILE_ASKED_KEY = 'reconcile_asked_for';

/**
 * The `_substrat_meta` key holding the ask the scope last wrote or leaned on, as JSON
 * `{ id, asks }`: the intent's id, and how many asks the version in `RECONCILE_ASKED_KEY` has had.
 * Read by primary key on every wake, so the never-pruned journal is never scanned to find it.
 */
export const RECONCILE_ASK_KEY = 'reconcile_ask';

/** How many asks one version gets before a scope leaves it to the batched pass. */
export const RECONCILE_ASKS_PER_VERSION = 3;

/** Who a `provision-reconcile` intent is requested by: the scope's host, never a person. */
export const RECONCILE_ON_WAKE_REQUESTED_BY = JSON.stringify({ system: 'reconcile-on-wake' });

/** What one wake did, for the caller's signal and a test's assertion. */
export type ReconcileOnWake =
  /** An intent was written: the response that woke the scope should flag a drain. */
  | 'requested'
  /** Already asked for this version (or for an earlier one still pending), and the answer covers it or the version's asks are spent: nothing written. */
  | 'asked'
  /** A first provision: the platform's own provision marks the receipt; recorded, nothing asked. */
  | 'first-provision'
  /** A preview or a fork (#2005): nothing reconciles a copy, so it asks for nothing. */
  | 'copy'
  /** The journal is at its cap: nothing written, asked again on the next wake. */
  | 'full'
  /** No version identity (local dev, a test host): nothing to compare. */
  | 'no-version'
  /** There is something to write and the caller said it may not yet (`mayWrite`): nothing written. */
  | 'would-write';

/** The slice of the object's SQL handle this reads and writes. */
export interface WakeSql {
  exec(sql: string, ...bindings: unknown[]): { toArray(): unknown[] };
}

/**
 * Ask for a reconcile if this wake is the first on `version`. `upgrade` is whether the scope held
 * applied migrations before the pass that just succeeded: a scope with none is being provisioned,
 * and its provision runs the hook and writes the receipt itself.
 *
 * Synchronous on purpose, and called with no `await` between the reads and the writes, so the
 * check, the intent and the key land in one of the object's implicit transactions and two
 * requests racing to wake the scope cannot both ask (the object runs one at a time).
 *
 * `mintId` is the scope's own intent mint. #3704 hands the ask to the delivery broker on its own,
 * which moves the broker's mark to the ask's id, and a handoff reads only ids above the mark. An id
 * from any other mint can sort above an intent the scope mints in the same millisecond, which
 * would then never be handed off.
 */
export function reconcileOnWake(
  sql: WakeSql,
  version: string | null | undefined,
  upgrade: boolean,
  now: string,
  mintId: () => string,
  /**
   * B18: the scope's caps are lifted (`intentCapsLifted`): the ask never waits for room, since the
   * drain reads the scope's pending intents in pages (#4183).
   */
  capsLifted = false,
  /** False in a facet's call whose supervisor has armed no alarm yet: answers `would-write` before the first write. */
  mayWrite = true,
): ReconcileOnWake {
  if (!version) return 'no-version';
  const asked = (sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, RECONCILE_ASKED_KEY).toArray()[0] as
    | { value: string }
    | undefined)?.value;
  if (asked === version && (!upgrade || !reaskDue(sql, version))) return 'asked';
  if (!mayWrite) return 'would-write';
  const again = asked === version;
  const setMeta = (key: string, value: string) =>
    sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, key, value);
  const remember = (ask?: AskRecord) => {
    setMeta(RECONCILE_ASKED_KEY, version);
    if (ask) setMeta(RECONCILE_ASK_KEY, JSON.stringify(ask));
  };
  if (!upgrade) {
    remember();
    return 'first-provision';
  }
  if (hasTable(sql, '_substrat_copy_origin') && sql.exec(IS_COPY_SQL).toArray().length > 0) return 'copy';
  // One pending ask is enough whatever version it named: the handler reconciles against what the
  // scope runs when it is drained, not against the payload. Leaned on, it is the ask a later wake
  // reads the answer of, and not one of this version's asks.
  const pending = sql
    .exec(`SELECT id FROM _substrat_platform_requests WHERE kind = ? AND status = 'pending' LIMIT 1`, PROVISION_RECONCILE_KIND)
    .toArray()[0] as { id: string } | undefined;
  if (pending) {
    remember({ id: pending.id, asks: again ? (lastAsk(sql)?.asks ?? 0) : 0 });
    return 'asked';
  }
  // The shared journal's room (platform-intents.md): a wake never takes the last slot a vertical's
  // own intent needs by more than one, and never writes past the cap.
  const payload = JSON.stringify({ wokeOn: version });
  if (!capsLifted) {
    const held = (
      sql
        .exec(MODULE_INTENT_ROOM_SQL, ...MODULE_INTENT_ROOM_PARAMS)
        .toArray()[0] as { c: number }
    ).c;
    if (held >= MAX_PENDING_PLATFORM_REQUESTS) return 'full';
  }
  const id = platformRequestId.parse(mintId());
  sql.exec(
    `INSERT INTO _substrat_platform_requests
       (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
     VALUES (?, ?, ?, ?, NULL, 'pending', 0, ?)`,
    id,
    PROVISION_RECONCILE_KIND,
    payload,
    RECONCILE_ON_WAKE_REQUESTED_BY,
    now,
  );
  remember({ id, asks: again ? (lastAsk(sql)?.asks ?? 0) + 1 : 1 });
  return 'requested';
}

interface AskRecord {
  id: string;
  asks: number;
}

function lastAsk(sql: WakeSql): AskRecord | null {
  const raw = (sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, RECONCILE_ASK_KEY).toArray()[0] as { value: string } | undefined)
    ?.value;
  const v = parseJson(raw ?? null) as Partial<AskRecord> | null;
  return v && typeof v.id === 'string' && typeof v.asks === 'number' ? { id: v.id, asks: v.asks } : null;
}

/**
 * Whether a scope that already asked for `version` should ask again: the ask it last wrote or leaned
 * on is settled, and either gave up or was answered for a version other than `version`, and `version`
 * has not had `RECONCILE_ASKS_PER_VERSION` asks yet. A failure the platform marked `cannot-reconcile`
 * for `version` itself (#4137) is not asked again: only another version can change its answer. A pending ask, an answer for `version`, a
 * switched-off handler and a scope that is not an install all say no, and so does a scope that has
 * no record of its ask (it recorded the version at its provision, or before this rule).
 */
export function reaskDue(sql: WakeSql, version: string): boolean {
  const ask = lastAsk(sql);
  if (!ask || ask.asks >= RECONCILE_ASKS_PER_VERSION) return false;
  const row = sql.exec(`SELECT status, result FROM _substrat_platform_requests WHERE id = ?`, ask.id).toArray()[0] as
    | { status: string; result: string | null }
    | undefined;
  if (!row || row.status === 'pending') return false;
  if (row.status === 'failed') {
    // #4137: refused for a reason no retry on this version lifts: the same code would meet the same refusal.
    const answer = provisionReconcileResult.safeParse(parseJson(row.result));
    if (answer.success && answer.data.outcome === 'cannot-reconcile' && answer.data.versionId === version) return false;
  }
  if (row.status === 'done') {
    const answer = provisionReconcileResult.safeParse(parseJson(row.result));
    if (!answer.success || !('versionId' in answer.data)) return false;
    if (answer.data.versionId === version) return false;
  }
  return true;
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hasTable(sql: WakeSql, name: string): boolean {
  return tableExists(sql, name);
}
