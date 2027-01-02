import { substratError } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

/**
 * A family moves whole (K-64): a parent and its children run on one script, so a write that can change the script
 * of one of them is judged against the others in the step that writes it, where the rows are.
 *
 * The script of a scope is its `servingRef`, else its version's own. The store that holds a team's scopes may hold no
 * versions, so it resolves no script: the host works out whether the script changes, from the pair the caller read, and
 * the store compares the pairs of the scope, its parent and its children with what was named.
 */

/** What names the script a scope runs on. */
export interface ScopePair {
  servingRef: string | null;
  verticalVersionId: string | null;
}

/** A child as its parent's mover judged it. */
export interface FamilyChild extends ScopePair {
  id: string;
  status: string;
}

/** What a caller judged of a scope's family before it writes the scope's script. What is left out is taken as not there. */
export interface ScopeFamily {
  /** The scope itself as the caller read it. Left out: as the host reads it. */
  own?: ScopePair;
  /** A child's parent. */
  parent?: ScopePair;
  /** Every child that is provisioning, active or suspended. */
  children?: readonly FamilyChild[];
}

/** {@link ScopeFamily} as the host hands it to the store. */
export interface NamedFamily extends ScopeFamily {
  own: ScopePair;
  /** The write leaves the scope on the script it is on: its family is not judged, its own pair is. */
  sameScript: boolean;
}

/**
 * Whether the store judged the family in the step that wrote. `not_judged` is a store from before this rule: the write
 * stands, and the caller says that nobody looked.
 */
export interface ScopeMoved {
  family: 'judged' | 'not_judged';
}

/** What a store answers for a write it judged. One from before the rule answers `true`. */
export const FAMILY_JUDGED = 'judged';
export type FamilyAnswer = boolean | typeof FAMILY_JUDGED;
export const scopeMovedOf = (answer: unknown): ScopeMoved => ({ family: answer === FAMILY_JUDGED ? 'judged' : 'not_judged' });

const FAMILY_REASON = 'scope_family';

const familyRefusal = (message: string): Error => substratError('conflict', message, { reason: FAMILY_REASON });

/** What to do about a child that keeps its parent where it is. */
export const CHILD_WAYS = 'Make it active, or archive it, then ask again';

/** The refusal of a child made active on another script than its parent's. */
export const childApartRefusal = (scopeId: string, parentScopeId: string): Error =>
  familyRefusal(`scope ${scopeId} is on another script than its parent ${parentScopeId}, so it was not made active. Ask again once both are on one script`);

interface PairRow {
  scope_id: string;
  status: string;
  serving_ref: string | null;
  vertical_version_id: string | null;
}

const pairOf = (row: PairRow): ScopePair => ({ servingRef: row.serving_ref ?? null, verticalVersionId: row.vertical_version_id ?? null });

export const samePair = (a: ScopePair, b: ScopePair): boolean => a.servingRef === b.servingRef && a.verticalVersionId === b.verticalVersionId;

const PAIR_COLUMNS = 'scope_id, status, serving_ref, vertical_version_id';
/** With the tenant, which is what the table is indexed by. */
const childrenIn = (sql: SwitchSql, tenantId: string, scopeId: string): PairRow[] =>
  sql.all(`SELECT ${PAIR_COLUMNS} FROM scopes WHERE tenant_id = ? AND parent_scope_id = ? AND status IN ('provisioning', 'active', 'suspended') ORDER BY scope_id`, tenantId, scopeId) as unknown as PairRow[];

/** Whether a write leaves the script as it is, as far as the pairs alone say so. */
const plainlySame = (from: ScopePair, to: ScopePair): boolean =>
  to.servingRef === null ? samePair(from, to) : from.servingRef === to.servingRef;

/**
 * Judge a write of a scope's pair, in the transaction that writes it. Null admits it, and `moved` says that the scope
 * is not what the caller read any more. A caller from before this rule names nothing, and is judged as naming nobody.
 */
export function scopeFamilyRefusalIn(
  sql: SwitchSql, scopeId: string, set: { servingRef?: string | null; versionId?: string }, named: NamedFamily | undefined,
): Error | 'moved' | null {
  const row = sql.all(`SELECT ${PAIR_COLUMNS}, tenant_id, parent_scope_id FROM scopes WHERE scope_id = ?`, scopeId)[0] as unknown as
    | (PairRow & { tenant_id: string; parent_scope_id: string | null })
    | undefined;
  if (!row) return null; // the write finds no row either
  const from = pairOf(row);
  if (named && !samePair(named.own, from)) return 'moved';
  const to: ScopePair = {
    servingRef: set.servingRef === undefined ? from.servingRef : set.servingRef,
    verticalVersionId: set.versionId ?? from.verticalVersionId,
  };
  if (named?.sameScript || plainlySame(from, to)) return null;
  if (row.parent_scope_id !== null && !parentAsNamedIn(sql, scopeId, named?.parent)) {
    return familyRefusal(`scope ${scopeId} is a child of ${row.parent_scope_id}, and that one is not where this move found it. Nothing was written. Ask again`);
  }
  for (const child of childrenIn(sql, row.tenant_id, scopeId)) {
    if (child.status === 'provisioning') {
      return familyRefusal(`the child ${child.scope_id} of scope ${scopeId} is still being set up, so the scope was not moved. ${CHILD_WAYS}`);
    }
    const judged = named?.children?.find((c) => c.id === child.scope_id);
    if (!judged || judged.status !== child.status || !samePair(judged, pairOf(child))) {
      return familyRefusal(
        `the child ${child.scope_id} of scope ${scopeId} is ${child.status} and ${judged ? 'changed while the scope was being moved' : 'this move did not look at it'}. ` +
          'Nothing was written. Ask again',
      );
    }
  }
  return null;
}

/** Whether a child's parent is where the caller read it. True for a scope that is nobody's child. */
function parentAsNamedIn(sql: SwitchSql, scopeId: string, parent: ScopePair | undefined): boolean {
  const held = sql.all(
    'SELECT p.scope_id, p.status, p.serving_ref, p.vertical_version_id FROM scopes s JOIN scopes p ON p.scope_id = s.parent_scope_id WHERE s.scope_id = ?', scopeId,
  )[0] as unknown as PairRow | undefined;
  return held === undefined || (parent !== undefined && samePair(parent, pairOf(held)));
}

/**
 * Whether a scope about to be made active for the first time, and its parent, are where the caller read them: judged
 * in the transaction that makes it active. A child whose parent is not named is not.
 */
export function activationAsNamedIn(sql: SwitchSql, scopeId: string, named: ScopeFamily | undefined): boolean {
  if (named?.own) {
    const row = sql.all(`SELECT ${PAIR_COLUMNS} FROM scopes WHERE scope_id = ?`, scopeId)[0] as unknown as PairRow | undefined;
    if (row && !samePair(named.own, pairOf(row))) return false;
  }
  return parentAsNamedIn(sql, scopeId, named?.parent);
}
