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
import type { PlatformActorId, Scope, ScopeSignIn } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/** At most this many scopes a page; a larger `limit` is refused rather than clamped. */
export const SIGN_IN_READINESS_LIMIT_MAX = 50;
export const SIGN_IN_READINESS_LIMIT_DEFAULT = 25;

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
    else missing.push(named);
  }
  return { vertical: input.vertical, recorded, missing, unread, next: page.length < input.limit ? null : page.at(-1)!.id };
}
