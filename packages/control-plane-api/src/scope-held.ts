import type { ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isScopeNotHeld, type VerticalClient } from './vertical-client.js';

/**
 * What the app that serves an archived scope says it holds of it, asked before the scope is brought back: a
 * deletion that wiped the data and then failed leaves the scope archived over nothing. Only `held` (a
 * migration ledger, and a table of the app's own) is a scope worth bringing back. The last three never say
 * that there is nothing: the app gave another refusal, did not answer, or is not there to ask.
 */
export type HeldAnswer = 'held' | 'empty' | 'not-held' | 'refused' | 'no-answer' | 'no-deployment';

/** Within a person's request, waiting for the unarchive. */
const DEADLINE_MS = 10_000;

export async function askWhetherHeld(client: Pick<VerticalClient, 'appliedMigrations' | 'listScopeTables'> | undefined, scopeId: ScopeId): Promise<HeldAnswer> {
  if (!client) return 'no-deployment';
  try {
    if ((await client.appliedMigrations(scopeId, { deadlineMs: DEADLINE_MS })).length === 0) return 'empty';
    return (await client.listScopeTables(scopeId)).some((t) => !t.name.startsWith('_substrat_')) ? 'held' : 'empty';
  } catch (e) {
    if (isScopeNotHeld(e, scopeId)) return 'not-held';
    return e instanceof ControlPlaneError && ![502, 503, 504].includes(e.status) ? 'refused' : 'no-answer';
  }
}

/** Each answer but `held`, in the words of the refusal it is. `retry`: asking again may answer otherwise. */
export const NOT_HELD: Record<Exclude<HeldAnswer, 'held'>, { says: string; retry: boolean }> = {
  empty: { says: 'the app holds none of its data any more: its storage has no migration on record, or no table of the app’s own', retry: false },
  'not-held': { says: 'the app answers that it does not hold it', retry: false },
  refused: { says: 'the app refused to say whether it still holds its data', retry: true },
  'no-answer': { says: 'the app did not answer whether it still holds its data', retry: true },
  'no-deployment': { says: 'no deployment is bound that could say whether its data is still there', retry: true },
};
