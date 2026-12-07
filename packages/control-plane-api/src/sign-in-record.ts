import type { PlatformActorId, ScopeId, ScopeSignIn, TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * K-67: the directory records, per scope, the sign-in an instance was delivered, and the router
 * verifies a person's token on a store call against it (`HostAdmin.recordScopeSignIn`).
 *
 * The record follows the delivery. Every path that delivers `substrat:auth` to an instance (the
 * configure route, a managed tenant's provision, a preview's login) records what it delivered,
 * after the delivery succeeded: the issuer and the app's own client, never the client's secret.
 * A delivery that names no sign-in the router could verify against (another mode, an issuer that
 * is not https, a value that does not parse) clears the record, so the router never verifies a
 * person against an issuer the instance no longer signs in at. A delivery without the key leaves
 * the record as it is.
 *
 * Behind a control-plane setting, off by default. Nothing is backfilled: an instance delivered
 * before the setting was on is recorded at its next delivery, and until then a store call naming a
 * person is refused, as it is today. With the setting off, a delivery of `substrat:auth` clears any
 * record instead, so turning it off does not leave an old issuer trusted. A reap clears the record
 * with the scope.
 */

/** The delivered-config key a vertical reads its sign-in from (`@substrat-run/vertical-auth`'s `AUTH_CONFIG_KEY`). */
const AUTH_CONFIG_KEY = 'substrat:auth';

/**
 * The sign-in `entries` deliver: the record, `null` to clear it, or `undefined` when they do not
 * deliver `substrat:auth` at all. The last entry for the key wins, as the instance applies them.
 */
export function deliveredSignIn(entries: readonly { key: string; value: string }[]): ScopeSignIn | null | undefined {
  const entry = [...entries].reverse().find((e) => e.key === AUTH_CONFIG_KEY);
  if (!entry) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(entry.value);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const { mode, issuer, clientId } = parsed as { mode?: unknown; issuer?: unknown; clientId?: unknown };
  if (mode !== 'oidc' || typeof issuer !== 'string' || typeof clientId !== 'string') return null;
  if (clientId.length === 0 || clientId.length > 512 || issuer.length > 2048 || !verifiableIssuer(issuer)) return null;
  return { issuer, clientId };
}

/** An issuer the router would ask: https, or http on loopback, with no credentials, query or fragment. */
function verifiableIssuer(issuer: string): boolean {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return false;
  }
  if (url.search || url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export interface SignInRecordDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  /**
   * The control-plane setting. Off (or absent), nothing is recorded, and a delivery of
   * `substrat:auth` clears what an earlier one recorded, so turning it off stops trust in a record
   * at the instance's next sign-in delivery rather than leaving it standing.
   */
  readonly enabled?: boolean;
}

/**
 * Record what `entries` delivered to the scope, if they deliver `substrat:auth`: the sign-in with
 * recording on, and a clear with it off, so a record is never kept past a delivery that replaced it.
 * Call it once the delivery succeeded. A host that does not record sign-ins records nothing. A
 * failure is thrown: the delivery stands, and repeating it records again.
 */
export async function recordDeliveredSignIn(
  deps: SignInRecordDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  entries: readonly { key: string; value: string }[],
): Promise<void> {
  if (!deps.admin.recordScopeSignIn) return;
  const signIn = deliveredSignIn(entries);
  if (signIn === undefined) return;
  // Off, the delivery still replaced the sign-in the instance uses, so a record an earlier delivery
  // left is cleared. With none recorded, the host writes nothing and leaves no admin row.
  await deps.admin.recordScopeSignIn(deps.actor, tenantId, scopeId, deps.enabled === true ? signIn : null);
}
