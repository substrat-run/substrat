/**
 * A tenant's own egress policy per app (D-91's answer 4), as the directory holds it: one JSON object on the
 * tenant's row (`tenants.egress_policies`), from the app's registered name to its policy, NULL when the
 * tenant narrowed nothing. Per (tenant, app), so every install, preview and named environment of the app
 * answers one policy, and it outlives an install removed and made again. It goes when the tenant is reaped,
 * and when the app is deleted (`deleteVertical`): a name freed there can be another app's next, and that app
 * starts with no list.
 *
 * On the tenant's row because the gate's directory read (`gatedCaller`) already joins that row: a call
 * through the gate reads the policy at no extra request and no extra row.
 */
import { egressPolicyAnswerOf, egressPolicyToStore, sameEgressPolicy, substratError, type EgressPolicyAnswer, type EgressTenantPolicy } from '@substrat-run/contracts';

function policiesOf(column: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(column);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The policy the column holds for `vertical`. A column that is no object is `'unreadable'` for every app. */
export function egressPolicyIn(column: string | null, vertical: string): EgressPolicyAnswer {
  if (column === null) return null;
  const all = policiesOf(column);
  if (all === null) return 'unreadable';
  return Object.hasOwn(all, vertical) ? egressPolicyAnswerOf(all[vertical]) : null;
}

/** Whether the column holds an entry for `vertical`, readable or not: one the app's deletion takes away. */
export function egressPolicyHeld(column: string | null, vertical: string): boolean {
  const all = column === null ? null : policiesOf(column);
  return all !== null && Object.hasOwn(all, vertical);
}

/** One write judged on the column as it stands: what to store, and what the app held before. */
export interface EgressPolicyWrite {
  changed: boolean;
  before: EgressPolicyAnswer;
  column: string | null;
}

/**
 * The column after `policy` is set for `vertical` (null, or one that narrows nothing, takes it away). An
 * unreadable entry for this app is replaced. A column that is no object is refused: replacing it would
 * drop every other app's narrowing with nobody asking for it.
 *
 * `carriedFrom` names the app a move copies the policy from. It is then written only while that app still
 * holds exactly it and this one holds none, or the same: the caller judged both before, and either may have
 * been saved since.
 */
export function egressPolicyWrite(column: string | null, vertical: string, policy: EgressTenantPolicy | null, carriedFrom?: string): EgressPolicyWrite {
  const all = column === null ? {} : policiesOf(column);
  if (all === null) {
    throw substratError('conflict', "this team's stored lists of outside hosts cannot be read as a whole, so no app's list can be saved or cleared. Nothing was changed");
  }
  const before = egressPolicyIn(column, vertical);
  const next = policy === null ? null : egressPolicyToStore(policy);
  if (carriedFrom !== undefined) {
    if (!sameEgressPolicy(egressPolicyIn(column, carriedFrom), next)) {
      throw substratError('conflict', `the list of outside hosts for '${carriedFrom}' changed while the install was being moved. Nothing was moved; try again`);
    }
    if (before !== null && !sameEgressPolicy(before, next)) {
      throw substratError('conflict', `a list of outside hosts was saved for '${vertical}' while the install was being moved. Nothing was moved; try again`);
    }
    if (before !== null) return { changed: false, before, column };
  }
  if (before !== 'unreadable' && JSON.stringify(before) === JSON.stringify(next)) return { changed: false, before, column };
  const { [vertical]: _, ...rest } = all;
  const after = next === null ? rest : { ...rest, [vertical]: next };
  return { changed: true, before, column: Object.keys(after).length === 0 ? null : JSON.stringify(after) };
}
