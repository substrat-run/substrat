import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isLiveCopyState, isPrimaryScope, ulid, type HostAdmin, type ScopeScriptCopy } from '@substrat-run/kernel';
import { listAllScopeScriptCopies, routeOfScope, versionOnScript } from './scope-copy-cleanup.js';
import { leaseLapsed } from './scope-move-seal.js';
import { SignInRecordsRefused, noSignInAnswer, type SignInExpect, type SignInRecords, type SignInRows } from './sign-in-records.js';
import { InstallNotMovable, uncarriedClassesOf } from './uncarried-state.js';
import { PLATFORM_IDENTITY_CLASS } from './platform-entry.generated.js';
import { AUDITED_CALL_DEADLINE_MS, type VerticalClient } from './vertical-client.js';

/**
 * A scope's sign-in records in a move between scripts: who signs in as whom, the open invites, the owner's
 * seat and the settings delivered to it. They are not in the scope's own store but in the app's sign-in store,
 * one per team and script, so a move copies them beside the scope's data.
 *
 * Every mover does the same, in this order: {@link openSignInMove} before anything is copied, which refuses
 * what cannot be moved; `land` right before the scope's data is loaded; `unchanged`, the last look, beside the scope's own
 * once its stores are sealed and under the move's mark; the bind; `follow`. No seal covers these records, so what
 * reaches them between the last look and the bind is what `follow` brings along. `undo` takes back what a move that did not land wrote.
 *
 * **Which rows may be written over.** The store records what its rows are: `arrived` with a move, or `left`
 * with one. The destination's own rows give way only where there are none, where they arrived with a move that
 * can no longer become the route, or where they left, nothing changed them since, and the source's own rows
 * arrived with a move. Anything else may be the only copy there is, and is refused. So of two moves of a scope to
 * one script at a time, the first to write its rows there keeps them, and the other is refused before it loads anything.
 */

type SignInAdmin = Pick<HostAdmin,
  'getScopeRecord' | 'getVersion' | 'listScopes' | 'listScopeScriptCopies' | 'listOpsFailures' | 'recordOpsFailure'>;

/** The setting that says where a scope's people sign in: the one that goes along to another app. */
const SIGN_IN_SETTING = 'substrat:auth';
const SETTINGS_TABLE = 'scope_config';
const ERASED_TABLE = 'person_erased';
export const LOGINS_TABLE = 'identity';

export interface SignInMoveInput {
  admin: HostAdmin;
  actor: PlatformActorId;
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The scripts the scope leaves and goes to, and a client of each. */
  from: string;
  to: string;
  source: VerticalClient;
  dest: VerticalClient;
  /** The scope goes to another app: of its settings only the sign-in goes along, and the others are named. */
  otherApp: boolean;
  /** A move of this same request that this one is made in place of: its rows give way while its entry is still open. */
  replaces?: string;
  /** Asks again what a script that was briefly away did not answer. */
  retry: <T>(ask: () => Promise<T>) => Promise<T>;
}

export interface SignInMove {
  /** The settings that stayed behind, by name. */
  settingsLeftOut(): readonly string[];
  /** The move whose rows were last written, or were about to be: what `undo` takes back. */
  writtenBy(): string | undefined;
  /** Put the scope's records in the destination, done before the lease ends at `until`. */
  land(moveId: string, until: number): Promise<void>;
  /** The last look: whether the source still holds what `land` read. When it does, it says so there, before the bind. */
  unchanged(moveId: string): Promise<boolean>;
  /**
   * After the bind: what can only take access away is sent once more. What changed in the source after the last look is
   * brought along where the destination still holds exactly what landed, and is told to staff where it does not. Never throws.
   */
  follow(moveId: string): Promise<void>;
  /** Remove what `land` wrote. Only for a move that can no longer land. Never throws: false, and a staff row, when it is still there. */
  undo(): Promise<boolean>;
}

/** A refusal of either store as the reason the scope stays where it is; anything else as it was thrown. */
async function asked<T>(scopeId: ScopeId, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
    throw new InstallNotMovable(scopeId, e.why === 'no-answer' || e.why === 'not-signed'
      ? 'a script it leaves or goes to was uploaded before the platform could move sign-in records. Push the app again, or install a newer version first, and move it then'
      : `its sign-in records cannot be moved (${e.said.slice(0, 300)})`);
  }
}

/** Why a scope's sign-in records stay where they are when one of the two scripts cannot be held still: its app could change them, or its copy, under the move. */
export const cannotHoldStill = (scopeId: string, script: 'leaves' | 'goes to'): InstallNotMovable =>
  new InstallNotMovable(scopeId, `the script it ${script} was uploaded before the platform could hold an app still while its sign-in records move. ` +
    (script === 'leaves'
      ? 'Push the app again, or install a newer version first, and move it then'
      : 'That also rules out a move back to such a script. Push the app again, and move it to that version'));

/** Refuses a move of these records where this script's scope stores cannot be held still. Asked by letting go of a move that never was, which writes nothing. */
export async function holdsStillOrRefused(holder: VerticalClient, scopeId: ScopeId, script: 'leaves' | 'goes to', retry: SignInMoveInput['retry']): Promise<void> {
  const holds = typeof holder.moveSeal === 'function' && (await retry(() => holder.moveSeal(scopeId, { act: 'release', moveId: ulid() }))) !== 'unfenced';
  if (!holds) throw cannotHoldStill(scopeId, script);
}

type SourceInput = Pick<SignInMoveInput, 'actor' | 'tenantId' | 'scopeId' | 'from' | 'source' | 'retry'> & { admin: SignInAdmin };

/** The scope's records in the script it leaves, or the reason they cannot leave it alone. Writes nothing. */
export async function signInRecordsToMove(input: SourceInput): Promise<SignInRecords> {
  const { admin, actor, tenantId, scopeId, from, source, retry } = input;
  const held = await asked(scopeId, () => retry(() => source.signInRecords('read', tenantId, scopeId, {})));
  // One the store lists and the directory has not, or that is served elsewhere, is no longer a site here.
  for (const site of held.sites) {
    if (site === scopeId) continue;
    const other = await admin.getScopeRecord(actor, tenantId, site as ScopeId);
    if (!other || other.status === 'reaped' || (await routeOfScope({ admin: admin as HostAdmin, actor }, other)) !== from) continue;
    throw new InstallNotMovable(scopeId, `another site of this app runs on the same script (${site}), and sites cannot be moved together yet`);
  }
  if (held.empty) {
    const seat = await retry(() => source.ownerSeat(tenantId, scopeId)).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 501) return { state: 'unknown' as const };
      throw e;
    });
    if (seat.state !== 'unknown') throw new InstallNotMovable(scopeId, 'the app names an owner, and no sign-in records were found for it');
  }
  return held;
}

type ExpectInput = Pick<SignInMoveInput, 'admin' | 'actor' | 'tenantId' | 'scopeId' | 'to'>;

/** What the destination may be expected to hold, by the rule above; refused where its rows may be the only copy. `own` is this request's last move. */
async function expectedAt(input: ExpectInput, dest: SignInRecords, source: Pick<SignInRecords, 'marks'>, own: string | undefined): Promise<SignInExpect> {
  const { admin, actor, tenantId, scopeId, to } = input;
  if (dest.empty) return { kind: 'none' };
  const { arrived, left } = dest.marks;
  if (arrived) {
    const entry = (await listAllScopeScriptCopies(admin, actor, tenantId, scopeId))
      .find((copy) => copy.scriptRef === to && copy.moveId === arrived.moveId && copy.role === 'destination');
    // The write that moves a route takes a pending move and settles it `done`. So a `retained` one can never become the route,
    // and a pending one still may: only the request it belongs to knows better. One whose request died is settled by the sweep.
    if (entry?.state === 'retained' || (entry?.state === 'pending' && arrived.moveId === own)) return { kind: 'arrived', moveId: arrived.moveId };
    if (entry?.state === 'pending') throw new InstallNotMovable(scopeId, 'another move of it to that script is under way. Try again once that one is over');
  }
  // Marks of people erased and nothing else: a replace adds to these, and never takes one away.
  if (onlyErasureMarks(dest.rows)) return { kind: 'digest', digest: dest.digest };
  if (left && left.digest === dest.digest && source.marks.arrived) return { kind: 'left', moveId: left.moveId, digest: left.digest };
  throw new InstallNotMovable(scopeId, 'the script it goes to holds sign-in records of it that no move accounts for, so platform staff have to look at them first');
}

/** Whether a move onto `to` is refused for the sign-in records there. `source`: those of the script the scope runs on, where it says. */
export async function recordsRefuseAMove(input: ExpectInput, dest: SignInRecords, source: SignInRecords | null): Promise<boolean> {
  try {
    await expectedAt(input, dest, source ?? { marks: { arrived: null, left: null } }, undefined);
    return false;
  } catch (e) {
    if (e instanceof InstallNotMovable) return true;
    throw e;
  }
}

const erasedIn = (rows: SignInRows): string[] => (rows[ERASED_TABLE] ?? []).map((row) => String(row['principal']));

/** Whether a store holds nothing of a scope but who was erased from it. */
const onlyErasureMarks = (rows: SignInRows): boolean => Object.entries(rows).every(([table, of]) => table === ERASED_TABLE || of.length === 0);

/** The tables an `append` of an erasure removes a person's rows from (`platform-entry/identity-carry.ts`). */
const PERSON_TABLES: readonly string[] = ['person_seat', 'person_profile', LOGINS_TABLE, 'invite'];
/** Those, and the owner seat nobody has claimed yet: each row in one of these names somebody who can still get in. */
export const NAMING_TABLES: readonly string[] = [...PERSON_TABLES, 'pending_owner'];

/**
 * Whether `after` is `before` less what is held about the people it marks erased, their marks aside. A table this
 * misses leaves the two unequal, so the copy is kept for staff rather than wiped.
 */
export function onlyErasuresBetween(before: SignInRows, after: SignInRows): boolean {
  const erased = new Set(erasedIn(after));
  // Where the unclaimed seat was theirs, its claim link and reserved address go with it (`closeSeat`).
  const waits = (rows: SignInRows) => rows['pending_owner']?.some((row) => erased.has(String(row['principal']))) ?? false;
  const closed = waits(before) && !waits(after);
  const expected: SignInRows = !closed ? before : {
    ...before,
    owner_claim_capability: [],
    owner_address: (before['owner_address'] ?? []).map((row) => ({ ...row, email: null })),
  };
  const others = (rows: SignInRows, table: string) => (rows[table] ?? [])
    .filter((row) => !(NAMING_TABLES.includes(table) && erased.has(String(row['principal']))))
    .map((row) => JSON.stringify(Object.entries(row).filter(([, value]) => value !== null).sort()))
    .sort()
    .join('\n');
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every((table) => table === ERASED_TABLE || others(expected, table) === others(after, table));
}

/** Judge the move and answer what carries it out. Reads both stores and writes neither. */
export async function openSignInMove(input: SignInMoveInput): Promise<SignInMove> {
  const { admin, actor, tenantId, scopeId, source, dest, retry } = input;
  const readDest = () => asked(scopeId, () => retry(() => dest.signInRecords('read', tenantId, scopeId, {})));
  /** What `land` read in the source, and what the destination held once it had written. */
  let digest: string | undefined;
  let taken: SignInRows = {};
  let landed: string | undefined;
  let written: string | undefined;
  await expectedAt(input, await readDest(), await signInRecordsToMove(input), input.replaces);
  for (const [holder, script] of [[source, 'leaves'], [dest, 'goes to']] as const) await holdsStillOrRefused(holder, scopeId, script, retry);
  let leftOut: string[] = [];
  const rowsToBring = (held: SignInRecords): SignInRows => {
    const settings = held.rows[SETTINGS_TABLE] ?? [];
    const staying = input.otherApp ? settings.filter((row) => row['key'] !== SIGN_IN_SETTING) : [];
    leftOut = staying.map((row) => String(row['key'])).sort();
    return staying.length === 0 ? held.rows : { ...held.rows, [SETTINGS_TABLE]: settings.filter((row) => !staying.includes(row)) };
  };
  /** Bring the source's rows as they are now. False where the destination has changed since `land`: its rows stand. */
  const broughtForward = async (moveId: string, now: SignInRecords): Promise<boolean> => {
    if (now.empty || now.marks.left?.moveId !== moveId || landed === undefined) return false;
    try {
      await retry(() => dest.signInRecords('replace', tenantId, scopeId,
        { scopes: [{ scopeId, moveId, expect: { kind: 'digest', digest: landed! }, rows: rowsToBring(now) }], ended: now.ended }));
    } catch (e) {
      if (e instanceof SignInRecordsRefused && e.why !== 'failed') return false;
      throw e;
    }
    // The clean-up compares the source with what was read last. One that changed again is kept, and told, by it.
    return (await retry(() => source.signInRecords('look', tenantId, scopeId, { digest: now.digest, leaving: moveId }))).unchanged;
  };
  const tellStaff = (stage: string, moveId: string, message: string) =>
    admin.recordOpsFailure({ actor, operation: 'scope.carry', stage, tenantId: null, scopeId, status: 409, code: 'conflict', reference: moveId, message });
  return {
    settingsLeftOut: () => leftOut,
    writtenBy: () => written,
    async land(moveId, until) {
      const held = await signInRecordsToMove(input);
      const expect = await expectedAt(input, await readDest(), held, written ?? input.replaces);
      const rows = rowsToBring(held);
      // Past its lease a sweep may already have taken this move's rows away, and nothing would take these: the write
      // starts only where its whole deadline fits before that.
      if (Date.now() + AUDITED_CALL_DEADLINE_MS >= until) throw leaseLapsed(new Error(`the move of scope ${scopeId} took longer than a move may, so nothing was moved or bound. Try again`));
      written = moveId;
      const answer = await asked(scopeId, () => dest.signInRecords('replace', tenantId, scopeId, { scopes: [{ scopeId, moveId, expect, rows }], ended: held.ended }));
      landed = answer.scopes[0]!.digest;
      digest = held.digest;
      taken = held.rows;
    },
    async unchanged(moveId) {
      return (await asked(scopeId, () => retry(() => source.signInRecords('look', tenantId, scopeId, { digest: digest!, leaving: moveId })))).unchanged;
    },
    async follow(moveId) {
      try {
        const now = await retry(() => source.signInRecords('read', tenantId, scopeId, {}));
        if (now.digest !== digest && (await broughtForward(moveId, now))) return;
        const erased = erasedIn(now.rows);
        if (now.ended.length > 0 || erased.length > 0) {
          await retry(() => dest.signInRecords('append', tenantId, scopeId, { ended: now.ended, erased }));
        }
        // Empty, and the mark of their leaving gone: a sweep found them as they were read, and took them away.
        if (now.digest === digest || (now.empty && !now.marks.left)) return;
        // People erased meanwhile, and nothing else: the script it goes to has their marks by now.
        // So these are the rows that left, and the clean-up finds them as it expects. Changed again, it keeps them.
        if (onlyErasuresBetween(taken, now.rows)) {
          await retry(() => source.signInRecords('look', tenantId, scopeId, { digest: now.digest, leaving: moveId }));
          return;
        }
        await tellStaff('sign-in-changed', moveId, `scope ${scopeId}'s sign-in records changed in the script it left while move ${moveId} was being ` +
          'made, so the copy it runs on may lack the change: a setting, an invite, or who may sign in');
      } catch (e) {
        await tellStaff('sign-in-unread', moveId, `scope ${scopeId}'s sign-in records could not be read again in the script it left after move ${moveId} ` +
          `(${e instanceof ControlPlaneError ? e.status : 'no answer'}), so whether they changed meanwhile is not known`).catch((err: unknown) => {
          console.error('sign-in records: a move was made, and what follows it could not be recorded', { scopeId, moveId, err });
        });
      }
    },
    async undo() {
      if (written === undefined) return true;
      try {
        // They were sent there, so a script that no longer says what it holds may still have them.
        if ((await dropArrivedRecords(dest, tenantId, scopeId, written)) !== true) throw new Error('they cannot be read');
        return true;
      } catch (e) {
        await tellStaff('sign-in-copy-left', written, `move ${written} of scope ${scopeId} was not made, and the copy of its sign-in records in ` +
          `'${input.to}' could not be removed (${e instanceof ControlPlaneError ? e.status : 'no answer'}). The next move there replaces it`).catch((err: unknown) => {
          console.error('sign-in records: a move was not made, and the copy it left could not be recorded', { scopeId, moveId: written, err });
        });
        return false;
      }
    },
  };
}

/** The tables a preview or a fork leaves behind as they are: its settings and its own row, which name nobody. */
const STAYING_TABLES: readonly string[] = [SETTINGS_TABLE, 'site', ERASED_TABLE];
/** The mark of such rows, told apart from `left`, which says that the records went along with the move. */
const staysOf = (moveId: string): string => `stays:${moveId}`;

/**
 * A preview or a fork takes none of these records along when it moves to another version's script. Say in the script it
 * leaves what they are, right before the bind, so `dropPeopleLeft` can tell whether anything changed them since.
 * Never throws: a script that cannot say keeps them.
 */
export async function markPeopleLeft(
  holder: Partial<Pick<VerticalClient, 'signInRecords'>>, { tenantId, scopeId, moveId }: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'moveId'>,
): Promise<void> {
  if (typeof holder.signInRecords !== 'function') return;
  try {
    const { empty, digest } = await holder.signInRecords('read', tenantId, scopeId, {});
    if (!empty) await holder.signInRecords('look', tenantId, scopeId, { digest, leaving: staysOf(moveId) });
  } catch (e) {
    if (!noSignInAnswer(e)) console.error("sign-in records: a preview or a fork moves, and what it leaves could not be marked; it stays", { scopeId, moveId, err: e });
  }
}

/** One call of what removes an old copy's sign-in records: two of them fit under one mark of the scope (`UNDER_MARK_MS`). */
const RECORDS_GO_DEADLINE_MS = 30_000;

/**
 * Once its old copy is wiped, remove whoever those records name or let in, and keep the settings: moved back there, it
 * signs people in as before, and lets in nobody who has not signed in or been invited again. Nothing else names that
 * script by then, so an erasure would not reach them. The store keeps its erasure marks by itself. Records changed
 * since `markPeopleLeft` are left whole. Throws what a later try can clear, so the copy's entry stays for the next sweep.
 */
export async function dropPeopleLeft(
  holder: Partial<Pick<VerticalClient, 'signInRecords'>>, { tenantId, scopeId, moveId }: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'moveId'>,
): Promise<void> {
  if (typeof holder.signInRecords !== 'function') return;
  try {
    const { rows, digest, marks: { left } } = await holder.signInRecords('read', tenantId, scopeId, {}, { deadlineMs: RECORDS_GO_DEADLINE_MS });
    if (left?.moveId !== staysOf(moveId) || left.digest !== digest) return;
    const staying = Object.fromEntries(Object.entries(rows).filter(([table]) => STAYING_TABLES.includes(table)));
    await holder.signInRecords('replace', tenantId, scopeId,
      { scopes: [{ scopeId, moveId: left.moveId, expect: { kind: 'left', moveId: left.moveId, digest }, rows: staying }], ended: [] }, { deadlineMs: RECORDS_GO_DEADLINE_MS });
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
    if (!noSignInAnswer(e)) console.error("sign-in records: a preview or a fork moved, and who it left behind could not be removed", { scopeId, moveId, err: e });
  }
}

/** What this script holds of the scope's sign-in records, or null for one with no such store the platform knows. A store that refuses is thrown. */
export async function signInRecordsIn(holder: VerticalClient, tenantId: TenantId, scopeId: ScopeId): Promise<SignInRecords | null> {
  if (typeof holder.signInRecords !== 'function') return null;
  try {
    return await holder.signInRecords('read', tenantId, scopeId, {});
  } catch (e) {
    if (noSignInAnswer(e)) return null;
    throw e;
  }
}

/**
 * Remove what move `moveId`, which can no longer become the route, wrote in this script. Rows of any other move stay.
 * False when the store refuses to say what it holds, so that some may still be there. Null when the script gives no
 * answer of ours: it keeps none, or it is an earlier version, uploaded over the one that took them in.
 */
export async function dropArrivedRecords(holder: VerticalClient, tenantId: TenantId, scopeId: ScopeId, moveId: string): Promise<boolean | null> {
  let held: SignInRecords | null;
  try {
    held = await signInRecordsIn(holder, tenantId, scopeId);
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
    return e.why === 'not-signed' ? null : false;
  }
  if (held === null) return null;
  if (held.marks.arrived?.moveId === moveId) await holder.signInRecords('clear', tenantId, scopeId, { expect: { kind: 'arrived', moveId } });
  return true;
}

/** Whether the version on this script is on record, and names no sign-in store. A script whose version is not known may have one. */
export async function scriptKeepsNoSignInStore(admin: HostAdmin, actor: PlatformActorId, scope: Pick<Scope, 'tenantId' | 'vertical'>, ref: string): Promise<boolean> {
  const { tenantId, vertical } = scope;
  const versionId = vertical ? await versionOnScript(admin, actor, tenantId, vertical, ref) : undefined;
  const classes = vertical && versionId ? uncarriedClassesOf(await admin.versionManifest(actor, vertical, versionId)) : null;
  return !!classes && !classes.includes(PLATFORM_IDENTITY_CLASS);
}

/** Whether this script keeps sign-in records of the scope that a move from it takes along. In doubt it does. */
export async function keepsSignInRecords(holder: VerticalClient, tenantId: TenantId, scopeId: ScopeId): Promise<boolean> {
  try {
    const held = await signInRecordsIn(holder, tenantId, scopeId);
    return held !== null && !held.empty;
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
    return e.why !== 'not-signed'; // no move takes any from a script that checks no signature
  }
}

/**
 * Whether the script the scope runs on lacks what this kept copy's sign-in records hold: any record, or anyone who
 * signs in. These may then be the only ones.
 */
export const onlyInKeptCopy = (kept: SignInRecords, live: SignInRecords | null): boolean =>
  !kept.empty && (live === null || live.empty || ((kept.rows[LOGINS_TABLE] ?? []).length > 0 && (live.rows[LOGINS_TABLE] ?? []).length === 0));

/** How many people sign in by these records whom `known` does not have, as the same login of the same person. */
export const loginsNotIn = (held: SignInRecords | null, known: SignInRecords | null): number => {
  const named = (of: SignInRecords | null) => (of?.rows[LOGINS_TABLE] ?? []).map((row) => JSON.stringify([row['sub'], row['principal']]));
  const there = new Set(named(known));
  return named(held).filter((login) => !there.has(login)).length;
};

/** Whether these records name anyone who signs in. */
export const signsInAnyone = (held: SignInRecords | null): boolean => (held?.rows[LOGINS_TABLE] ?? []).length > 0;

/** Sent as the revision a wipe expects, so the store keeps the scope's copy: its sign-in records changed. */
export const SIGN_IN_RECORDS_CHANGED = 'sign-in-records-changed';

/** What the script a scope has left holds of its sign-in records, for whoever is about to wipe its copy there. */
export type LeftRecords =
  /** Nothing here is for the clean-up to remove. `unknown`: the script may hold records all the same, since it does not say or they stay. */
  | { state: 'none'; unknown?: true }
  /** As the move read them: they go with the scope's copy (`dropLeftRecords`). `arrivedWith`: the move that had brought them here. */
  | { state: 'left'; digest: string; arrivedWith?: string }
  /**
   * The copy is kept: they changed since, or no move accounts for them. `missing`: the script the scope runs on does
   * not hold what the move brought there, so these may be the only ones.
   */
  | { state: 'changed'; missing?: true }
  /** A later move brought the scope here and another took it on: what is here is that one's to judge. */
  | { state: 'later' }
  /** The scope was moved while this was read: nothing was sent on, and a later pass starts over. */
  | { state: 'moved' };

export interface LeftRecordsInput {
  admin: HostAdmin;
  actor: PlatformActorId;
  copy: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'moveId'>;
  holder: VerticalClient;
  /** Preview and fork moves of their own leave these records behind, and say so when they are made (`dropPeopleLeft`). */
  primary: boolean;
  resolveRef: (scriptRef: string) => Promise<VerticalClient | undefined>;
  /** The script the scope runs on now. */
  route: string | null;
  /** The same, read again. */
  routeNow: () => Promise<string | null>;
  /** This script was served since, from the load of a later move. */
  later?: boolean;
}

/**
 * Whether the script that move went to says that the scope's sign-in records arrived there with it. One that cannot be
 * asked is no answer, and this throws, until its own copy was cleaned: that clean-up said what there
 * was to say (`tellOfSilentSource`), so nothing waits for that script any more.
 */
export async function recordsWentWith(input: Pick<LeftRecordsInput, 'admin' | 'actor' | 'copy' | 'resolveRef' | 'route'>): Promise<boolean> {
  const { admin, actor, copy: { tenantId, scopeId, moveId }, resolveRef, route } = input;
  const to = await destinationOf(admin, actor, input.copy);
  if (!to) return false;
  try {
    const dest = await resolveRef(to);
    if (!dest) throw new ControlPlaneError(502, `script '${to}' cannot be reached, so what move ${moveId} of scope ${scopeId} brought there is not known`);
    return (await signInRecordsIn(dest, tenantId, scopeId))?.marks.arrived?.moveId === moveId;
  } catch (e) {
    if (to === route) throw e;
    if ((await listAllScopeScriptCopies(admin, actor, tenantId, scopeId)).some((c) => c.scriptRef === to && isLiveCopyState(c.state))) throw e;
    return false;
  }
}

const destinationOf = async (admin: HostAdmin, actor: PlatformActorId, { tenantId, scopeId, moveId }: LeftRecordsInput['copy']): Promise<string | undefined> =>
  (await listAllScopeScriptCopies(admin, actor, tenantId, scopeId)).find((c) => c.moveId === moveId && c.role === 'destination')?.scriptRef;

/**
 * Compare the old copy's sign-in records with what the move read, before anything of that copy is removed.
 * A script that gives no answer of ours keeps none, unless the move's destination says that records arrived
 * with it: then they cannot be compared, and this throws, so the copy stays for a later try.
 *
 * Before any of that, the script the scope runs on is sent the sessions ended and the people erased here, which can only
 * take access away: a request that came by an earlier route may have done so after the move's own `follow`, or that never ran.
 * At every pass, whatever is then said of the copy.
 *
 * Records that are to go are the only other copy there is. So while the scope runs where the move brought them, that
 * script is asked first whether it holds them.
 */
export async function leftRecordsOf(input: LeftRecordsInput): Promise<LeftRecords> {
  const { admin, actor, copy: { tenantId, scopeId, scriptRef, moveId }, holder, primary, resolveRef, route } = input;
  if (typeof holder.signInRecords !== 'function') return { state: 'none', unknown: true };
  let held: SignInRecords;
  try {
    held = await holder.signInRecords('read', tenantId, scopeId, {});
  } catch (e) {
    if (!noSignInAnswer(e)) throw e;
    if (!(await recordsWentWith(input))) return { state: 'none', unknown: true };
    throw new Error(`the sign-in records of scope ${scopeId} in '${scriptRef}' cannot be compared, so its copy there stays`);
  }
  if (primary && route !== null && !(await sendEndings(input, held, route))) return { state: 'moved' };
  if (input.later) return held.empty ? { state: 'none' } : { state: 'later' };
  const { left } = held.marks;
  if (left?.moveId === moveId) {
    if (!held.empty && route !== null && route === (await destinationOf(admin, actor, input.copy))) {
      const dest = await resolveRef(route);
      if (!dest) throw new Error(`script '${route}' cannot be reached, so the sign-in records of scope ${scopeId} in '${scriptRef}' stay`);
      if ((await signInRecordsIn(dest, tenantId, scopeId))?.marks.arrived?.moveId !== moveId) return { state: 'changed', missing: true };
    }
    if (left.digest !== held.digest) return { state: 'changed' };
    return { state: 'left', digest: held.digest, ...(held.marks.arrived ? { arrivedWith: held.marks.arrived.moveId } : {}) };
  }
  if (held.empty) return { state: 'none' };
  return primary ? { state: 'changed' } : { state: 'none', unknown: true };
}

/** Staff's row where the script the scope runs on cannot be told what ended. It says nothing of the copy. */
export const ENDINGS_NOT_TAKEN = 'sign-in-ends-not-taken';

/** Who was erased and which sessions were ended, as `held` has them, added in the script the scope runs on. One that keeps no such records has none to end. False where the scope was moved meanwhile. */
async function sendEndings({ admin, actor, copy: { tenantId, scopeId, scriptRef, moveId }, resolveRef, routeNow }: LeftRecordsInput, held: SignInRecords, route: string): Promise<boolean> {
  const erased = erasedIn(held.rows);
  if (held.ended.length === 0 && erased.length === 0) return true;
  const serving = await resolveRef(route);
  if (!serving) throw new Error(`script '${route}' cannot be reached, so what ended of the sign-ins of scope ${scopeId} is not known there`);
  if (typeof serving.signInRecords !== 'function') return true;
  // Right before it is sent, which is one call of a minute at most: what is sent never follows a route that is older than that.
  if ((await routeNow()) !== route) return false;
  try {
    await serving.signInRecords('append', tenantId, scopeId, { ended: held.ended, erased });
  } catch (e) {
    if (!(e instanceof SignInRecordsRefused)) throw e;
    if (e.why === 'no-answer' || e.why === 'not-signed') return true;
    // A store from before it kept these never takes them, however often it is asked.
    if (e.why !== 'missing-table' && e.why !== 'missing-column') throw e;
    const row = { operation: 'scope.carry', scopeId, reference: moveId };
    if ((await admin.listOpsFailures(actor, { ...row, limit: 100 })).some((f) => f.stage === ENDINGS_NOT_TAKEN)) return true;
    await admin.recordOpsFailure({
      ...row, actor, stage: ENDINGS_NOT_TAKEN, tenantId: null, status: 409, code: 'conflict',
      message: `sessions were ended, or people erased, in '${scriptRef}' after scope ${scopeId} left it with move ${moveId}, and '${route}', which it runs on now, ` +
        `cannot take that (${e.said}): release the app again with a current kernel, and sign these people out there`,
    });
  }
  return true;
}

/** Staff's words for a copy kept because the script the scope runs on lacks its records. */
export const signInMissing = (scopeId: string, scriptRef: string, moveId: string): string =>
  `the script scope ${scopeId} runs on does not hold the sign-in records that move ${moveId} brought there, so people may not be able to sign in. ` +
  `The copy in '${scriptRef}' was kept, and may hold the only ones`;

/** Remove what a move left behind, after the scope's own copy there was wiped. False when it changed since it was compared. */
export async function dropLeftRecords(input: LeftRecordsInput, digest: string): Promise<boolean> {
  const { admin, actor, copy: { tenantId, scopeId, scriptRef, moveId }, holder } = input;
  try {
    await holder.signInRecords('clear', tenantId, scopeId, {
      expect: { kind: 'left', moveId, digest }, sessions: await lastOfTeamIn(admin, actor, tenantId, scopeId, scriptRef),
    }, { deadlineMs: RECORDS_GO_DEADLINE_MS });
    return true;
  } catch (e) {
    if (e instanceof SignInRecordsRefused && (e.why === 'changed' || e.why === 'unexpected')) return false;
    throw e;
  }
}

/** The team's live entries read per state before the answer is "another scope may be there". */
const COPIES_READ = 100;

/**
 * Whether no other scope of the team is served from the script or has a copy there, so nobody can hold a
 * session of it any more. In doubt it is not the last.
 *
 * One a reap has claimed is on its way out, and does not count. Every reap claims before it asks this, so of two that
 * overlap the later to claim finds the other's claim: each would otherwise leave the sessions for the other. A claim is
 * never given back, so an install counts as leaving only while it is archived too: one put back after a reap that
 * failed is there again.
 */
export async function lastOfTeamIn(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, ref: string): Promise<boolean> {
  const leaving = new Set<ScopeId>([scopeId]);
  const stays = async (id: ScopeId): Promise<boolean> => {
    if (leaving.has(id)) return false;
    const scope = await admin.getScopeRecord(actor, tenantId, id);
    if (!scope || (isPrimaryScope(scope) && scope.status !== 'archived' && scope.status !== 'reaped')) return true;
    if ((await admin.scopeReapClaimedAt(actor, tenantId, id)) === null) return true;
    leaving.add(id);
    return false;
  };
  for (const state of ['pending', 'eligible', 'retained', 'kept', 'stranded'] as const) {
    const copies = await admin.listScopeScriptCopies(actor, { tenantId, state, limit: COPIES_READ });
    if (copies.length === COPIES_READ) return false;
    for (const c of copies) if (c.scriptRef === ref && (await stays(c.scopeId))) return false;
  }
  const versions = new Map<string, ReturnType<HostAdmin['getVersion']>>();
  const versionOf = async (id: string, vertical: string) => {
    if (!versions.has(id)) versions.set(id, admin.getVersion(actor, id, vertical));
    const version = await versions.get(id)!;
    return version && { deploymentRef: version.deploymentRef ?? null };
  };
  for (const scope of await admin.listScopes(actor, { tenantId })) {
    if (scope.id !== scopeId && scope.status !== 'reaped' && (await routeOfScope({ admin, actor }, scope, versionOf)) === ref && (await stays(scope.id))) return false;
  }
  return true;
}
