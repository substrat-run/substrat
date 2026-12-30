/**
 * A person erased in a scope is marked erased in every script that keeps the scope's sign-in records: the one the
 * scope runs on, where their login, seat and invite would otherwise still let them in, and every other one a live
 * copy-ledger entry names, which holds what it had when the scope left it.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { isNamelessSnapshot, scriptKeepsNoSignInStore } from './scope-copy-cleanup.js';
import { SignInRecordsRefused, type SignInRecords, type SignInRows } from './sign-in-records.js';
import type { VerticalClient } from './vertical-client.js';

export interface SignInMarks {
  admin: Pick<HostAdmin, 'auditLog' | 'getVersion' | 'getScopeRecord' | 'verticalServing' | 'listEnvironments' | 'versionManifest'>;
  actor: PlatformActorId;
}

/** Each script that may keep the scope's sign-in records, by name, with the client that reaches it, if one does. */
export type SignInStores = ReadonlyMap<string, Pick<VerticalClient, 'signInRecords'> | undefined>;

/** The erasure is done but for the mark in `scripts`, each the name of a script and why it was not taken. */
export class EraseMarkOwed extends ControlPlaneError {
  constructor(scopeId: string, readonly scripts: readonly string[]) {
    super(502, `the person's sign-in records are not erased yet for scope ${scopeId} in ${scripts.join(', ')}`);
  }
}

/**
 * Tell the script `ref` that `principal` is erased, and answer how it is named where it has not taken that: its name,
 * and the kind of failure only, since what an app's script answers could name a person.
 */
export async function unmarkedSignIn(
  deps: SignInMarks, scope: Scope, principal: string, ref: string, holder: Pick<VerticalClient, 'signInRecords'> | undefined,
): Promise<string | undefined> {
  if (!holder) return `'${ref}' (not reached)`;
  try {
    await markIn(deps, scope, ref, holder, principal);
    return undefined;
  } catch (err) {
    return `'${ref}' (${err instanceof SignInRecordsRefused ? err.why : 'not reached'})`;
  }
}

/** Tell each of `stores` that `principal` is erased. Every one is asked, and `EraseMarkOwed` is thrown while one has not taken it. */
export async function markErasedSignIns(deps: SignInMarks, scope: Scope, principal: string, stores: SignInStores): Promise<void> {
  const unmarked: string[] = [];
  for (const [ref, holder] of stores) {
    const missed = await unmarkedSignIn(deps, scope, principal, ref, holder);
    if (missed) unmarked.push(missed);
  }
  if (unmarked.length > 0) throw new EraseMarkOwed(scope.id, unmarked);
}

async function markIn(
  { admin, actor }: SignInMarks, scope: Scope, ref: string, holder: Pick<VerticalClient, 'signInRecords'>, principal: string,
): Promise<void> {
  const { tenantId, id: scopeId } = scope;
  let before: SignInRecords;
  try {
    before = await holder.signInRecords('read', tenantId, scopeId, {});
  } catch (e) {
    if (e instanceof SignInRecordsRefused && e.why !== 'failed' && await scriptKeepsNoSignInStore(admin, actor, tenantId, scopeId, ref)) return;
    // Nobody can have signed in to it, so records a script will not hand over are nobody's (as at its removal).
    if (await isNamelessSnapshot(admin, actor, tenantId, scopeId)) return;
    throw e;
  }
  // Nothing about anybody is there, and a mark on its own would read to the copy sweep as a change.
  if (before.empty) return;
  try {
    await holder.signInRecords('append', tenantId, scopeId, { erased: [principal] });
  } catch (e) {
    // A store from before erasure marks can take none. It holds nobody up where it holds nothing about them.
    const holds = NAMING_TABLES.some((table) => before.rows[table]?.some((row) => row['principal'] === principal));
    if (e instanceof SignInRecordsRefused && e.why === 'missing-table' && !holds) return;
    throw e;
  }
  // The sweep keeps a copy whose rows are no longer what the move read. Where only this erasure changed
  // them, the store is told again that these are the rows that left.
  const left = before.marks.left;
  if (!left || left.digest !== before.digest) return;
  const after = await holder.signInRecords('read', tenantId, scopeId, {});
  if (onlyErased(before.rows, after.rows, principal)) {
    await holder.signInRecords('look', tenantId, scopeId, { digest: after.digest, leaving: left.moveId });
  }
}

/** The tables an `append` of an erasure removes a person's rows from (`platform-entry/identity-carry.ts`). */
const PERSON_TABLES: readonly string[] = ['person_seat', 'person_profile', 'identity', 'invite'];
/** Those, and the owner seat nobody has claimed yet: each row in one of these names somebody who can still get in. */
const NAMING_TABLES: readonly string[] = [...PERSON_TABLES, 'pending_owner'];
const ERASED_TABLE = 'person_erased';

/**
 * Whether `after` is `before` less what is held about `principal`, their erasure mark aside. A table this
 * misses leaves the two unequal, so the copy is kept for staff rather than wiped.
 */
function onlyErased(before: SignInRows, after: SignInRows, principal: string): boolean {
  // Where the unclaimed seat was theirs, its claim link and reserved address go with it (`closeSeat`).
  const closed = before['pending_owner']?.some((row) => row['principal'] === principal) ?? false;
  const expected: SignInRows = !closed ? before : {
    ...before,
    owner_claim_capability: [],
    owner_address: (before['owner_address'] ?? []).map((row) => ({ ...row, email: null })),
  };
  const others = (rows: SignInRows, table: string, without: readonly string[]) => (rows[table] ?? [])
    .filter((row) => !(without.includes(table) && row['principal'] === principal))
    .map((row) => JSON.stringify(Object.entries(row).filter(([, value]) => value !== null).sort()))
    .sort()
    .join('\n');
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every((table) =>
    others(expected, table, [...NAMING_TABLES, ERASED_TABLE]) === others(after, table, [ERASED_TABLE]));
}
