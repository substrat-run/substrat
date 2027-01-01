import { adminAction } from '@substrat-run/contracts';

const KNOWN_ACTIONS: ReadonlySet<string> = new Set(adminAction.options);

/**
 * `auditLog`'s condition on the action, one for both adapters. The names are written into the
 * statement: a list bound as JSON is a table of its own, and every name read out of it counts as
 * rows read, on every call. Only a name of the platform's own list (`adminAction`) is ever written;
 * a list holding any other string is bound whole, as one JSON array (#1776: one parameter, whatever
 * its length), so nothing a caller sent becomes SQL.
 *
 * `narrowed` says the read also names a tenant, a scope, an actor or an app. The `+` then keeps the
 * action out of the choice of index, so the read stays on that filter's own index, as it does with
 * a bound list. Without it a single written name looks as selective as a tenant.
 */
export function adminActionCondition(actions: readonly string[], narrowed: boolean): { sql: string; params: string[] } {
  if (!actions.every((a) => KNOWN_ACTIONS.has(a))) {
    return { sql: 'action IN (SELECT value FROM json_each(?))', params: [JSON.stringify(actions)] };
  }
  return { sql: `${narrowed ? '+' : ''}action IN (${[...new Set(actions)].map((a) => `'${a}'`).join(', ')})`, params: [] };
}
