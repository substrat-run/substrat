import {
  CONNECTION_BIND_KIND,
  CONNECTION_REVOKE_KIND,
  CONNECTION_UNBIND_KIND,
  CONNECT_LINK_REVOKE_KIND,
  MAIL_IN_ADDRESS_KIND,
  connectLinkRevokeIntent,
  connectionBindIntent,
  connectionRevokeIntent,
  connectionUnbindIntent,
  mailInAddressIntent,
  type ConnectLinkRevokeIntent,
  type ConnectionBindIntent,
  type ConnectionRevokeIntent,
  type ConnectionUnbindIntent,
  type MailInAddressIntent,
  type PlatformRequestId,
} from '@substrat-run/contracts';
import type { OperationContext } from './scope-host.js';

/**
 * The relay writes, asked for by writing (K-58 step 6, #3374 decision (d)(1)).
 *
 * Each of these used to be an up-call a vertical's worker made with the shared platform credential,
 * after its operation had checked the permission and returned what to send. Now the operation writes
 * the request itself, in its own transaction, after its own check:
 *
 * ```ts
 * assertAllowed(await ctx.check(PERM.manageSource));
 * const requestId = requestConnectionBind(ctx, { connectionId, options: { folder } });
 * return { requestId };
 * ```
 *
 * The platform's drain reads the row out of this scope, runs the relay's own checks with the
 * kernel's stamp on the row as the principal who asked, and writes the outcome back into the scope
 * as an event naming the returned id (`connection.binding-applied`, `connect-link.revoked`,
 * `mail-in.address-applied`, or the `…-refused` of each). Nothing here calls up, and nothing a
 * vertical holds is a credential for any of it. An operation that throws after writing asks for
 * nothing.
 *
 * Each is parsed here, so a malformed request fails the operation that wrote it rather than the
 * drain. Each holds one of the scope's pending-intent slots until the drain settles it.
 */

/** Bind this scope's own connection to the scope, with its options (#2732). Answers the request id. */
export function requestConnectionBind(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectionBindIntent,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECTION_BIND_KIND, payload: connectionBindIntent.parse(request) });
}

/** Unbind this scope's own connection from the scope, taking its landing key back. Idempotent. */
export function requestConnectionUnbind(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectionUnbindIntent,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECTION_UNBIND_KIND, payload: connectionUnbindIntent.parse(request) });
}

/**
 * End this scope's OWN connection (#4828): its landing key is taken back and its binding dropped, then
 * it is revoked, which deletes its sealed credential and connector state. A connection the scope does
 * not own (the tenant's, another scope's) is refused as an unknown one. Idempotent. The outcome is
 * `connection.revoked`, written only once the credential is gone, or `connection.revoke-refused`.
 */
export function requestConnectionRevoke(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectionRevokeIntent,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECTION_REVOKE_KIND, payload: connectionRevokeIntent.parse(request) });
}

/** Revoke a connect link this scope minted, by the id the mint answered. Idempotent. */
export function requestConnectLinkRevoke(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectLinkRevokeIntent,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECT_LINK_REVOKE_KIND, payload: connectLinkRevokeIntent.parse(request) });
}

/**
 * Request, rotate or give up this scope's inbound mail address (#2611). The outcome says whether the
 * scope holds an address afterwards, never which: the address is a capability into the scope, so a
 * screen reads it when it shows it, and the journal never keeps it.
 */
export function requestMailInAddressChange(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: MailInAddressIntent,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: MAIL_IN_ADDRESS_KIND, payload: mailInAddressIntent.parse(request) });
}
