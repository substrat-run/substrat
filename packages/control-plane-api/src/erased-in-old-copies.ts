/**
 * A person erased in a scope is marked erased in every script that keeps the scope's sign-in records: the one the
 * scope runs on, where their login, seat and invite would otherwise still let them in, and every other one a live
 * copy-ledger entry names, which holds what it had when the scope left it.
 */
import { peopleOfManifestJson, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { isNamelessSnapshot, versionOnScript } from './scope-copy-cleanup.js';
import { LOGINS_TABLE, NAMING_TABLES, onlyErasuresBetween, scriptKeepsNoSignInStore } from './sign-in-move.js';
import { SignInRecordsRefused, type SignInRecords } from './sign-in-records.js';
import type { VerticalClient } from './vertical-client.js';

export interface SignInMarks {
  admin: HostAdmin;
  actor: PlatformActorId;
  /** Whether a script that failed is gone, and its sign-in records with it: nothing is then left there to mark. */
  gone?: (ref: string, e: unknown) => Promise<boolean>;
  /** The script the scope runs on. Its store takes the mark even where it holds nothing yet: whoever signs in next, does so there. */
  serving?: string | null;
  /** Told the logins a script binds to the person, before its mark removes them. A throw leaves the mark not taken. */
  logins?: (subs: readonly string[]) => Promise<void>;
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
    if (await deps.gone?.(ref, err)) return undefined;
    return `'${ref}' (${err instanceof SignInRecordsRefused ? err.why : 'not reached'})`;
  }
}

/**
 * Tell each of `stores` that `principal` is erased. Every one is asked, and `EraseMarkOwed` is thrown while one has not
 * taken it. Once `timeUp`, no more are, and the error says how many are left: `silent`, what it named the last time,
 * says which did not answer then, and those are asked last.
 */
export async function markErasedSignIns(
  deps: SignInMarks, scope: Scope, principal: string, stores: SignInStores, { timeUp = () => false, silent = '' }: { timeUp?: () => boolean; silent?: string } = {},
): Promise<void> {
  const unmarked: string[] = [];
  const named = ([ref]: readonly [string, unknown]) => silent.includes(`'${ref}' (`);
  const all = [...stores];
  const order = [...all.filter((store) => !named(store)), ...all.filter(named)];
  for (const [i, [ref, holder]] of order.entries()) {
    if (i > 0 && timeUp()) {
      unmarked.push(`${order.length - i} more (not asked yet)`);
      break;
    }
    const missed = await unmarkedSignIn(deps, scope, principal, ref, holder);
    if (missed) unmarked.push(missed);
  }
  if (unmarked.length > 0) throw new EraseMarkOwed(scope.id, unmarked);
}

async function markIn(
  { admin, actor, serving, logins }: SignInMarks, scope: Scope, ref: string, holder: Pick<VerticalClient, 'signInRecords'>, principal: string,
): Promise<void> {
  const { tenantId, id: scopeId } = scope;
  let before: SignInRecords;
  try {
    before = await holder.signInRecords('read', tenantId, scopeId, {});
  } catch (e) {
    if (e instanceof SignInRecordsRefused && e.why !== 'failed' && await scriptKeepsNoSignInStore(admin, actor, scope, ref)) return;
    // Nobody can have signed in to it, so records a script will not hand over are nobody's (as at its removal).
    if (await isNamelessSnapshot(admin, actor, tenantId, scopeId)) return;
    throw e;
  }
  // Nothing about anybody is there. In a copy the scope left, a mark on its own would read to the copy sweep as a change.
  if (before.empty && ref !== serving) return;
  const subs = (before.rows[LOGINS_TABLE] ?? []).filter((row) => row['principal'] === principal).map((row) => String(row['sub']));
  if (subs.length > 0) await logins?.(subs);
  try {
    await holder.signInRecords('append', tenantId, scopeId, { erased: [principal] });
  } catch (e) {
    // A store from before erasure marks can take none. It holds nobody up where it holds nothing about them.
    const holds = NAMING_TABLES.some((table) => before.rows[table]?.some((row) => row['principal'] === principal));
    if (e instanceof SignInRecordsRefused && e.why === 'missing-table' && !holds) return;
    throw e;
  }
  // The sweep keeps a copy whose rows are no longer what the move read. Where only erasures changed
  // them, the store is told again that these are the rows that left.
  const left = before.marks.left?.digest === before.digest ? before.marks.left : null;
  const waiting = (rows: SignInRecords['rows']) => rows['pending_owner']?.some((row) => row['principal'] === principal) ?? false;
  if (!left && !waiting(before.rows)) return;
  const after = await holder.signInRecords('read', tenantId, scopeId, {});
  if (left && onlyErasuresBetween(before.rows, after.rows)) {
    await holder.signInRecords('look', tenantId, scopeId, { digest: after.digest, leaving: left.moveId });
  }
  // A script from before the mark closed an unclaimed owner seat takes the mark and leaves the seat, which a sign-in
  // could still claim. The erasure stays owed until the app is pushed again.
  if (waiting(after.rows)) throw new SignInRecordsRefused(409, 'not-stored', 'the owner seat of a person erased is still open');
}

/**
 * A copy's sign-ins are kept in a store of its own, so who was erased in it, and in the scopes it came from, is marked
 * there too, before its data is loaded. Throws where the script does not take the marks, and nothing is loaded then.
 * A store from before erasure marks can take none. The copy goes ahead there only where the version is known to take its
 * people from no other app and none of them owns the scope the copy came from, whose seat a copy opens anew.
 */
export async function markErasedBeforeLoad(
  { admin, actor }: Pick<SignInMarks, 'admin' | 'actor'>, scope: Pick<Scope, 'tenantId' | 'id' | 'vertical'>,
  dest: Partial<Pick<VerticalClient, 'signInRecords' | 'scriptRef'>>, erased: readonly string[],
  /** `ownerAbove`: who owns the scope the copy came from, null for nobody, undefined where that cannot be told. */
  { versionId, ownerAbove }: { versionId?: string; ownerAbove?: () => Promise<string | null | undefined> } = {},
): Promise<void> {
  if (erased.length === 0 || typeof dest.signInRecords !== 'function') return;
  const { tenantId, id: scopeId } = scope;
  try {
    await dest.signInRecords('append', tenantId, scopeId, { erased: [...erased] });
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
    if (e.why === 'missing-table') {
      const { vertical } = scope;
      const on = versionId ?? (vertical && dest.scriptRef ? await versionOnScript(admin, actor, tenantId, vertical, dest.scriptRef) : undefined);
      const manifest = vertical && on ? await admin.versionManifest(actor, vertical, on) : null;
      if (manifest && !peopleOfManifestJson(manifest)) {
        const owner = await ownerAbove?.();
        if (owner !== undefined && (owner === null || !erased.includes(owner))) return;
      }
    } else if (dest.scriptRef && await scriptKeepsNoSignInStore(admin, actor, scope, dest.scriptRef)) return;
    if (await isNamelessSnapshot(admin, actor, tenantId, scopeId)) return;
    throw new ControlPlaneError(409, `nothing was copied into scope ${scopeId}: that version cannot take the record of who was erased. Use a version pushed since`);
  }
}
