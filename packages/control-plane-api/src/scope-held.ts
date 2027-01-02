import type { HeldScopeUnverified, ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isRouteMiss, isScopeNotHeld, type VerticalClient } from './vertical-client.js';

/**
 * What the app that serves an archived scope says it holds of it, asked before the scope is brought back: a
 * deletion that wiped the data and then failed leaves the scope archived over nothing. `held` (a migration
 * ledger, and a table of the app's own) is a scope worth bringing back; `empty` and `not-held` are not. The
 * others (`HeldScopeUnverified`) never say that there is nothing, so a person may go on past them.
 */
export type HeldAnswer = 'held' | 'empty' | 'not-held' | HeldScopeUnverified;

/** Within a person's request, waiting for the unarchive. */
const DEADLINE_MS = 10_000;

/** `noMigrations`: whether the app is known to have none, so that an empty ledger is all it ever had and nothing is lost. */
export async function askWhetherHeld(
  client: Pick<VerticalClient, 'appliedMigrations' | 'listScopeTables'> | undefined,
  scopeId: ScopeId,
  noMigrations: () => Promise<boolean>,
): Promise<HeldAnswer> {
  if (!client) return 'no-deployment';
  let ledger: number;
  try {
    ledger = (await client.appliedMigrations(scopeId, { deadlineMs: DEADLINE_MS })).length;
    if (ledger > 0) return (await client.listScopeTables(scopeId)).some((t) => !t.name.startsWith('_substrat_')) ? 'held' : 'empty';
  } catch (e) {
    if (isScopeNotHeld(e, scopeId)) return 'not-held';
    if (!(e instanceof ControlPlaneError) || [502, 503, 504].includes(e.status)) return 'no-answer';
    return isRouteMiss(e) ? 'too-old' : 'refused';
  }
  return (await noMigrations()) ? 'held' : 'empty';
}

const NOTHING = 'There is nothing to bring back, and trying again does not change that. A backup of it, if one was taken, restores into a new scope of the tenant';

/** The answers nothing goes past, in the words of the refusal each is. */
export const NOTHING_HELD: Record<'empty' | 'not-held', string> = {
  empty: `the app holds none of its data: its storage has no migration on record, or no table of the app’s own. ${NOTHING}`,
  'not-held': `the app answers that it does not hold it. ${NOTHING}`,
};

/** Why nobody could say whether the data is there, and what may change that. */
export const UNVERIFIED: Record<HeldScopeUnverified, { says: string; next: string }> = {
  refused: { says: 'the app refused to say', next: 'Redeploy the app if it is old, then try again' },
  'too-old': {
    says: 'the app runs a version from before it could say',
    next: 'Asking that version again does not change it: only a newer version of the app can say',
  },
  'no-answer': { says: 'the app did not answer', next: 'Try again' },
  'no-deployment': { says: 'no deployment is bound that could say', next: 'Deploy the app if it is gone, then try again' },
};

/**
 * The spine tables whose rows say a scope holds state: adapter-cloudflare's `HOLDS_DATA_TABLES`, the
 * set a scope object judges itself by. Any other spine row can be in a store that merely woke.
 */
export const SPINE_DATA_TABLES: ReadonlySet<string> = new Set(['_substrat_migrations', '_substrat_tuples', '_substrat_outbox', '_substrat_schedule_state']);

/** Whether any row in these dumped tables says the scope they are of holds state, its modules' own included. */
export const holdsScopeData = (tables: readonly { name: string; rows: readonly unknown[] }[]): boolean =>
  holdsData(tables.map((t) => ({ name: t.name, rows: t.rows.length })));

/** {@link holdsScopeData}, of tables that were counted rather than dumped. */
export const holdsData = (tables: readonly { name: string; rows: number }[]): boolean =>
  tables.some((t) => t.rows > 0 && (!t.name.startsWith('_substrat_') || SPINE_DATA_TABLES.has(t.name)));

/**
 * The other spine tables an erasure redacts a person in, or that name what they uploaded. A store that merely woke may
 * have a row in one: the wake itself can ask for a `provision-reconcile` in `_substrat_platform_requests`. An erasure
 * sent there for that row alone finds nothing of the person.
 */
export const SPINE_PAYLOAD_TABLES: ReadonlySet<string> = new Set([
  '_substrat_platform_requests', '_substrat_job_runs', '_substrat_job_steps', '_substrat_idempotency', '_substrat_attachments', '_substrat_source_uploads',
]);

/**
 * Whether a store holds data of a scope, as its own table counts say, a row in a table of `also` included. One that
 * answers that it does not hold the scope holds none.
 */
export async function storeHoldsData(
  holder: Pick<VerticalClient, 'listScopeTables'>, scopeId: ScopeId, retry: <T>(fn: () => Promise<T>) => Promise<T>,
  also: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  try {
    const tables = (await retry(() => holder.listScopeTables(scopeId))).map((t) => ({ name: t.name, rows: t.rowCount }));
    return holdsData(tables) || tables.some((t) => t.rows > 0 && also.has(t.name));
  } catch (e) {
    if (isScopeNotHeld(e, scopeId)) return false;
    throw e;
  }
}
