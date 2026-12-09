import { substratError, type PlatformActorId, type ScopeId, type ScopeSignIn, type TenantId } from '@substrat-run/contracts';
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
 * One delivery at a time per scope (`deliverSignIn`): with recording on, a delivery of
 * `substrat:auth` holds the scope from before it is sent until its record, so the directory never
 * records an older sign-in over a newer one the instance applied after it. Another delivery is
 * refused with a 409 meanwhile. A delivery that fails, or outlives its hold, leaves what the instance
 * holds unknown, and the next delivery records null: a person's store call is then refused until a
 * delivery records again, which is what the router does with no record at all.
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

/** The 409's detail while another delivery holds the scope. */
export const SIGN_IN_BUSY = 'a sign-in change for this scope is in progress, try again';

/** How long a held sign-in delivery may take before it is aborted: inside the directory's 60 s hold. */
export const SIGN_IN_DELIVERY_DEADLINE_MS = 45_000;

/**
 * Deliver `entries` to the scope's instance (`deliver`), then record the sign-in they delivered,
 * if they deliver `substrat:auth`: the sign-in with recording on, and a clear with it off, so a
 * record is never kept past a delivery that replaced it. A host that does not record sign-ins
 * records nothing. A failure to record is thrown: the delivery stands, and repeating it records again.
 *
 * With recording on, the delivery and its record run under the scope's hold
 * (`HostAdmin.beginScopeSignIn`), so two deliveries cannot record out of the order the instance
 * applied them: while one holds the scope, another is refused with a 409 (`SIGN_IN_BUSY`) before it
 * delivers anything. A delivery that changes the record clears it as the hold is taken, and is
 * aborted after `SIGN_IN_DELIVERY_DEADLINE_MS` (handed to `deliver`). A delivery that fails abandons
 * its hold, and one whose hold lapsed or was taken over records null, since what the instance holds
 * is then not known; so does every delivery for ten minutes after a hold left unreleased. With
 * recording off no hold is taken, no deadline set, and nothing is refused.
 *
 * #4134: `versionId` names the version whose own deployment `deliver` reaches, for a delivery that goes
 * there rather than to whatever the scope serves (a preview's push). The directory judges it against
 * the version the scope is bound to as the hold is taken and again in the call that writes the record,
 * so a delivery into a version the scope no longer serves records nothing: two racing pushes cannot
 * leave the older one's client recorded while the newer one serves.
 */
export async function deliverSignIn(
  deps: SignInRecordDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  entries: readonly { key: string; value: string }[],
  deliver: (deadlineMs?: number) => Promise<unknown>,
  versionId?: string,
): Promise<void> {
  const { admin, actor } = deps;
  const signIn = admin.recordScopeSignIn ? deliveredSignIn(entries) : undefined;
  if (signIn === undefined || !admin.recordScopeSignIn) {
    await deliver();
    return;
  }
  if (deps.enabled !== true || !admin.beginScopeSignIn) {
    await deliver();
    // Off, the delivery still replaced the sign-in the instance uses, so a record an earlier delivery
    // left is cleared. With none recorded, the host writes nothing and leaves no admin row.
    await admin.recordScopeSignIn(actor, tenantId, scopeId, deps.enabled === true ? signIn : null, undefined, versionId);
    return;
  }
  const hold = await admin.beginScopeSignIn(actor, tenantId, scopeId, signIn, versionId);
  if (hold === null) throw substratError('conflict', SIGN_IN_BUSY);
  try {
    await deliver(SIGN_IN_DELIVERY_DEADLINE_MS);
  } catch (e) {
    // Best effort: a hold not abandoned lapses on its own, and the next delivery records null.
    await admin.abandonScopeSignIn?.(actor, tenantId, scopeId, hold).catch(() => undefined);
    throw e;
  }
  await admin.recordScopeSignIn(actor, tenantId, scopeId, signIn, hold, versionId);
}
