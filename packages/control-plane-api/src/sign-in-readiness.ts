/**
 * K-67 (W5b): which of an app's instances have a recorded sign-in. A person's store call is verified
 * against the issuer the directory records for the instance's scope (`HostAdmin.recordScopeSignIn`),
 * and that record is written only by a delivery of `substrat:auth` made while `SCOPE_SIGN_IN_RECORD`
 * is on: nothing backfills it. An app listed in `VERTICAL_STORE_CALL_PERSON` makes its store calls as
 * the signed-in person, and every such call from an instance with no record is refused. So the app is
 * listed only once this read, over every page, names no instance without one.
 *
 * A staff read: one page of the app's active and suspended scopes, each scope's record read through
 * `scopeSignIn` (audited as a read of the scope's record). It writes nothing and names no issuer.
 */
import { isSubstratError, type PlatformActorId, type Scope, type ScopeId, type ScopeSignIn, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { deliveredSignIn } from './sign-in-record.js';

/** At most this many scopes a page; a larger `limit` is refused rather than clamped. */
export const SIGN_IN_READINESS_LIMIT_MAX = 50;
export const SIGN_IN_READINESS_LIMIT_DEFAULT = 25;
/** At most this many scopes an adopt pass: each costs up to two reads of the instance. */
export const SIGN_IN_ADOPT_LIMIT_MAX = 20;

/** One instance, by its ids and kind: never its issuer or its client. */
export interface SignInReadinessScope {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly kind: Scope['kind'];
  readonly status: Scope['status'];
}

/** One page of the read. */
export interface SignInReadinessPage {
  readonly vertical: string;
  /** How many of this page's scopes have a recorded sign-in. */
  readonly recorded: number;
  /** This page's scopes with none: each one's person store calls are refused while the app is listed. */
  readonly missing: readonly SignInReadinessScope[];
  /**
   * Child scopes (K-64) with none of their own, as they normally have: host code of the parent makes a
   * child's store call, so it is verified under the parent's record, which is listed as any scope's is.
   * Only a child whose type also takes direct requests needs a record of its own.
   */
  readonly children: readonly SignInReadinessScope[];
  /** Scopes whose record could not be read (reaped between the list and the read, or a failed read). */
  readonly unread: readonly SignInReadinessScope[];
  /** The cursor for the next page, `null` on the last. */
  readonly next: string | null;
}

type SignInReadinessAdmin = Pick<HostAdmin, 'listScopes' | 'scopeSignIn'>;

/** One page of an app's scopes and whether each has a recorded sign-in. The caller checks `scopeSignIn` exists. */
export async function signInReadinessPage(
  admin: SignInReadinessAdmin & { scopeSignIn: NonNullable<HostAdmin['scopeSignIn']> },
  actor: PlatformActorId,
  input: { readonly vertical: string; readonly cursor?: string; readonly limit: number },
): Promise<SignInReadinessPage> {
  const page = await admin.listScopes(actor, {
    vertical: input.vertical,
    status: ['active', 'suspended'],
    limit: input.limit,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  });
  let recorded = 0;
  const missing: SignInReadinessScope[] = [];
  const children: SignInReadinessScope[] = [];
  const unread: SignInReadinessScope[] = [];
  for (const scope of page) {
    const named: SignInReadinessScope = { tenantId: scope.tenantId, scopeId: scope.id, kind: scope.kind, status: scope.status };
    let signIn: ScopeSignIn | null;
    try {
      signIn = await admin.scopeSignIn(actor, scope.tenantId, scope.id);
    } catch {
      // Unknown is never read as recorded, nor as missing: it is named for a person to look at.
      unread.push(named);
      continue;
    }
    if (signIn) recorded += 1;
    else (scope.parentScopeId ? children : missing).push(named);
  }
  return { vertical: input.vertical, recorded, missing, children, unread, next: page.length < input.limit ? null : page.at(-1)!.id };
}

/**
 * W5b's second half: record, for a scope with none, the sign-in its instance already holds. The
 * control plane keeps no copy of what it delivered (the record is the issuer and the client, never
 * the secret), and a managed tenant's client cannot be delivered again without a new secret, so
 * nothing is sent: the instance's own `substrat:auth` is read (`/internal/preview-config`, the
 * platform's read of an instance's settings), and the sign-in it names is recorded.
 *
 * The record is written under the scope's hold, taken `unrecorded` (`HostAdmin.beginScopeSignIn`): only
 * while the scope has no record, so a delivery that recorded after the first look is left standing,
 * and a delivery that starts while adoption holds the scope is refused until it lets go. A second read
 * is made under the hold, and only a sign-in it names again, the same issuer and client (all the record
 * holds), is recorded. Nothing is delivered, so nothing can land late: a read that fails or differs lets
 * go of the hold by recording none over none, which releases it as a finished delivery would and leaves
 * the next delivery untainted. `versionId` is the version the scope was bound to when its deployment was
 * chosen; a scope bound to another by the time of the record records nothing (#4134).
 *
 * The record is read back, and `recorded` answered only when it is the one adopted: a hold the directory
 * took tainted, after an earlier delivery failed, records none. The secret the reads carry is parsed away
 * at once (`deliveredSignIn`), and is never kept, logged or answered. Every outcome but `recorded` leaves
 * the scope without a record, unless another delivery made one (`recorded-already`).
 */

/** The key the instance's sign-in is read from (`@substrat-run/vertical-auth`'s `AUTH_CONFIG_KEY`). */
export const SIGN_IN_ADOPT_KEY = 'substrat:auth';

/** What adopting did for one scope. */
export type SignInAdoptOutcome =
  /** It had a record already, or one was made before adoption held it: nothing recorded. */
  | 'recorded-already'
  /** Dry run: the instance holds a sign-in the router could verify against, and it would be recorded. */
  | 'would-record'
  /** Applied: recorded, and read back. */
  | 'recorded'
  /** The instance holds no sign-in the router could verify against (none, another mode, not https): nothing to record. */
  | 'no-sign-in'
  /** Its settings could not be read: no deployment, or one that predates the read (501), or a failure. */
  | 'unreadable'
  /** A delivery of its sign-in was in progress: try again. */
  | 'busy'
  /** The second read named another issuer or client than the first: nothing recorded; try again. */
  | 'changed'
  /** Applied, but the directory kept no record: a delivery failed in the last ten minutes, or the scope was rebound. Try again later. */
  | 'not-recorded'
  /** The record could not be written. */
  | 'failed';

/** One scope's outcome, by ids alone. */
export interface SignInAdoptScope extends SignInReadinessScope {
  readonly outcome: SignInAdoptOutcome;
}

/**
 * Adopt one scope's instance sign-in. `read` reads the named settings from the scope's instance, or is
 * `undefined` when the scope has no deployment to read. With `apply` false, reads only.
 */
export async function adoptScopeSignIn(
  deps: { readonly admin: HostAdmin; readonly actor: PlatformActorId },
  scope: { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly versionId?: string },
  read: ((keys: readonly string[]) => Promise<readonly { key: string; value: string }[]>) | undefined,
  apply: boolean,
): Promise<SignInAdoptOutcome> {
  const { admin, actor } = deps;
  const { tenantId, scopeId, versionId } = scope;
  const recordOf = () => admin.scopeSignIn!(actor, tenantId, scopeId);
  try {
    if (await recordOf()) return 'recorded-already';
  } catch {
    return 'unreadable';
  }
  if (!read) return 'unreadable';
  const held = async () => (await read([SIGN_IN_ADOPT_KEY])).filter((e) => e.key === SIGN_IN_ADOPT_KEY);
  let signIn: ScopeSignIn | null | undefined;
  try {
    signIn = deliveredSignIn(await held());
  } catch {
    return 'unreadable';
  }
  if (!signIn) return 'no-sign-in';
  if (!apply) return 'would-record';
  const same = (other: ScopeSignIn | null | undefined) => other?.issuer === signIn.issuer && other.clientId === signIn.clientId;
  let hold: string | null;
  try {
    hold = await admin.beginScopeSignIn!(actor, tenantId, scopeId, signIn, versionId, { unrecorded: true });
  } catch (e) {
    return isSubstratError(e) && e.code === 'conflict' ? 'busy' : 'failed';
  }
  // Refused: another delivery holds the scope, or one recorded after the first look.
  if (hold === null) return (await recordOf().catch(() => null)) ? 'recorded-already' : 'busy';
  let again: 'same' | 'changed' | 'unreadable';
  try {
    again = same(deliveredSignIn(await held())) ? 'same' : 'changed';
  } catch {
    again = 'unreadable';
  }
  try {
    // Not the same: none over none, which lets go of the hold as a finished delivery does.
    await admin.recordScopeSignIn!(actor, tenantId, scopeId, again === 'same' ? signIn : null, hold, versionId);
  } catch {
    return 'failed';
  }
  if (again !== 'same') return again;
  try {
    return same(await recordOf()) ? 'recorded' : 'not-recorded';
  } catch {
    return 'not-recorded';
  }
}
