import {
  storedScopeLifecycle,
  substratError,
  type SubstratError,
  type LifecycleDelivery,
  type LifecycleRevision,
  type ScopeLifecycle,
  type StoredScopeLifecycle,
} from '@substrat-run/contracts';
import { isWriteStatement } from './carried-copy.js';
import type { ScopedSql } from './scope-host.js';
import type { SwitchSql } from './system-switch.js';

/**
 * A scope's lifecycle, held in the scope's own storage (#1713).
 *
 * A CP-less hosted vertical has no directory. The router refuses a suspended scope's requests
 * (#1730), but a deployment's own timer, retries and background work never pass the router, so
 * the deployment needs the lifecycle in storage it can read. The platform pushes it on every
 * transition (`/internal/lifecycle`), and its heal sweep re-pushes any scope whose last delivered
 * state differs from the directory. That way a missed push converges instead of failing open.
 *
 * One `_substrat_meta` row, as JSON. No row means `active`: a scope this has never reached, and
 * every scope from before it, runs as it always did.
 *
 * Deliveries are ordered by the directory's revisions, never by a clock (`supersedes`): two
 * transitions' deliveries can overlap, and the later transition's must win whichever lands last.
 *
 * The row travels with a dump onto the same scope (a carry onto a new version lands in a fresh
 * store). A load keeps the NEWER of the store's row and the dump's (`lifecycleAfterLoad`), so a
 * restore of a backup taken before a suspension does not lift it. A copy (a fork, a snapshot, a
 * preview) never takes the source's row: it has a directory row of its own, and its own pushes.
 */
const SCOPE_LIFECYCLE_KEY = 'scope_lifecycle';

/**
 * The one statement that stores a delivered lifecycle, with its key written in. A delivery changes
 * what the store may run and none of its data, so the scope DO lets this statement through its
 * bookkeeping path without advancing the write revision a carry fences on (`isLifecycleWrite`),
 * as it does the copy marker. The key is a literal so that path cannot write any other row.
 */
export const WRITE_LIFECYCLE_SQL = `INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('${SCOPE_LIFECYCLE_KEY}', ?)`;

/** Whether a statement is `WRITE_LIFECYCLE_SQL`, whitespace aside. */
export const isLifecycleWrite = (sql: string): boolean => sql.trim().replace(/\s+/g, ' ') === WRITE_LIFECYCLE_SQL;

/** The stored lifecycle, or null when none was delivered. A row that does not parse reads as none. */
export function readLifecycle(sql: SwitchSql): StoredScopeLifecycle | null {
  const row = sql.all('SELECT value FROM _substrat_meta WHERE key = ?', SCOPE_LIFECYCLE_KEY)[0];
  return row ? parseLifecycle(row.value) : null;
}

/** A stored or dumped value as a lifecycle, or null when it is absent or does not parse. */
export function parseLifecycle(value: unknown): StoredScopeLifecycle | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = storedScopeLifecycle.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What a lifecycle held before revisions existed counts as: older than every revisioned one. */
const UNREVISED: LifecycleRevision = { epoch: -1, scope: -1, tenant: -1 };

/**
 * Whether `next` replaces `current`. A newer epoch always does: it is a later history of the
 * directory (a restore), whose counters may be lower than the ones the replaced history reached.
 * Within one epoch, `next` must be strictly newer on at least one counter and older on neither.
 * An equal revision is the same directory state delivered again, and refused, so that no two
 * deliveries can tie. Counters that disagree (newer on one, older on the other) cannot come from
 * one directory read and are refused too.
 */
function supersedes(next: StoredScopeLifecycle, current: StoredScopeLifecycle | null): boolean {
  if (current === null) return true;
  const n = next.revision ?? UNREVISED;
  const c = current.revision ?? UNREVISED;
  if (n.epoch !== c.epoch) return n.epoch > c.epoch;
  return n.scope >= c.scope && n.tenant >= c.tenant && (n.scope > c.scope || n.tenant > c.tenant);
}

/**
 * Store a delivered lifecycle, unless the store already holds one as new or newer. `applied` says whether
 * this delivery is now the stored state, and `changed` whether the gate's answer moved with it.
 */
export function writeLifecycle(sql: SwitchSql, next: ScopeLifecycle): LifecycleDelivery {
  const current = readLifecycle(sql);
  if (!supersedes(next, current)) return { applied: false, changed: false, lifecycle: current! };
  sql.run(WRITE_LIFECYCLE_SQL, JSON.stringify(next));
  const changed = (lifecycleRefusal(current) === null) !== (lifecycleRefusal(next) === null);
  return { applied: true, changed, lifecycle: next };
}

/**
 * The row a load leaves (#1713): the store's own when the load is a copy, otherwise the newer of
 * the store's and the dump's. Null means no row.
 */
export function lifecycleAfterLoad(
  before: StoredScopeLifecycle | null,
  dumped: StoredScopeLifecycle | null,
  copy: boolean,
): StoredScopeLifecycle | null {
  if (copy || dumped === null) return before;
  return supersedes(dumped, before) ? dumped : before;
}

/**
 * Settle the row after a load replaced `_substrat_meta` wholesale (#1713): `lifecycleAfterLoad` of
 * the row read before the load (`before`) and the one the dump brought, put in place or removed.
 */
export function settleLifecycleAfterLoad(sql: SwitchSql, before: StoredScopeLifecycle | null, copy: boolean): void {
  const keep = lifecycleAfterLoad(before, readLifecycle(sql), copy);
  if (keep) sql.run(WRITE_LIFECYCLE_SQL, JSON.stringify(keep));
  else sql.run('DELETE FROM _substrat_meta WHERE key = ?', SCOPE_LIFECYCLE_KEY);
}

/**
 * THE lifecycle gate (#1713): null when the scope may run, or the refusal's message. Both halves must be
 * `active`, the tenant judged first, exactly as the directory's `scopeAccessRefusal` judges them,
 * so a CP-less deployment and a CP-backed one refuse the same scope in the same words. No stored
 * lifecycle passes.
 */
export function lifecycleRefusal(
  state: Pick<ScopeLifecycle, 'scope' | 'tenant'> | null,
  ids?: { tenantId: string; scopeId: string },
): string | null {
  if (!state) return null;
  if (state.tenant !== 'active') return `tenant not active (status: ${state.tenant})${ids ? `: ${ids.tenantId}` : ''}`;
  if (state.scope !== 'active') return `scope not active (status: ${state.scope})${ids ? `: ${ids.scopeId}` : ''}`;
  return null;
}

/**
 * #2541: the refusal text of a deployment-side read that takes a bare scope id when the deployment
 * holds no such scope: never provisioned here, reaped, or a copy a carry wiped. Both adapters throw
 * it as `conflict`, not `not_found`: over `/internal` a 404 means "this deployment predates the
 * route", and the platform reads it as exactly that.
 */
export const scopeNotHeldRefusal = (scopeId: string): string =>
  `scope ${scopeId} is not held by this deployment: it was never provisioned here, was reaped, or was carried away`;

/**
 * The refusal text of a door that will not hold a (tenant, scope) pair (K-3): the same words for a
 * scope that does not exist, one of another tenant, and one whose store records no tenant (#2035).
 * Deployed verticals answer these words, and the platform's intent drain recognises them (#4140),
 * so they do not change.
 */
export const unknownScopeRefusal = (tenantId: string, scopeId: string): string =>
  `unknown scope for tenant: (${tenantId}, ${scopeId})`;

/**
 * The directory's record of what a deployment last acknowledged, compared with the directory's
 * own lifecycle by the heal sweep: the statuses AND the full revision, so a restore that left the
 * statuses as they were still reads as drift, and the scope is brought onto the new epoch. Never
 * `at`, so a re-read of an unchanged directory is not drift. A lifecycle stored before revisions
 * has none, and reads as drift against any directory.
 */
export const lifecycleReceipt = (state: Pick<StoredScopeLifecycle, 'scope' | 'tenant' | 'revision'>): string =>
  `${state.scope}/${state.tenant}` +
  (state.revision ? `@${state.revision.epoch}.${state.revision.scope}.${state.revision.tenant}` : '');

/**
 * D-88 (owner, 2026-12-21): when the delivered pause lapses, if the scope is paused at `now`, or
 * null. A pause that has lapsed, or none delivered, runs the scope as before; so does a value that
 * does not read as a time, since the pause fails open wherever it is read.
 */
export function pausedUntilAt(state: Pick<ScopeLifecycle, 'pausedUntil'> | null, now: Date): string | null {
  const until = state?.pausedUntil;
  if (!until) return null;
  const ms = Date.parse(until);
  return Number.isFinite(ms) && ms > now.getTime() ? until : null;
}

/**
 * Why a paused or held scope runs no background work, or null. The pause (`pausedUntilAt`) is judged
 * first, since it also refuses writes; then D-88's serving hold (`heldUntil`, #4280), judged the same
 * way, which holds the background doors only: the router refuses the held team's traffic itself.
 */
export function backgroundPauseRefusal(
  state: Pick<ScopeLifecycle, 'pausedUntil' | 'heldUntil'> | null,
  now: Date,
  ids?: { tenantId: string; scopeId: string },
): string | null {
  const of = ids ? ` (${ids.tenantId}, ${ids.scopeId})` : '';
  const until = pausedUntilAt(state, now);
  if (until !== null) return `background work is paused until ${until}: the team's free allowance for the month is used and no card is on file${of}`;
  const held = pausedUntilAt(state?.heldUntil ? { pausedUntil: state.heldUntil } : null, now);
  if (held === null) return null;
  return `background work is held until ${held}: the team's month reached its serving limit and no card is on file${of}`;
}

/** The reason a write refused by the pause carries, the change gate's own (`payment_required`). */
export const ALLOWANCE_PAUSE_REASON = 'payment_required';

/**
 * The refusal of one write while the scope is paused (`pausedUntilAt`): `forbidden` with the change
 * gate's reason, so an app and the studio read the two alike. Reads are never refused.
 */
export function allowancePauseWriteRefusal(verb: string, until: string): SubstratError {
  return substratError(
    'forbidden',
    `${verb} is refused until ${until}: this app is read-only while its team's free allowance for the month is used ` +
      'and no card is on file. Reads keep working and nothing is deleted; adding a card lifts it.',
    { reason: ALLOWANCE_PAUSE_REASON },
  );
}

/**
 * A module's `ctx.sql` while its scope is paused (D-88): every read as before, and every statement
 * that can change the store (`isWriteStatement`, which over-counts an unknown statement rather
 * than let it past) refused before it runs.
 */
export function pausedSql(inner: ScopedSql, until: string): ScopedSql {
  const judge = (sql: string): void => {
    if (isWriteStatement(sql)) throw allowancePauseWriteRefusal('a write through ctx.sql', until);
  };
  return {
    query: (sql, params) => {
      judge(sql);
      return inner.query(sql, params);
    },
    exec: (sql, params) => {
      judge(sql);
      return inner.exec(sql, params);
    },
  };
}
