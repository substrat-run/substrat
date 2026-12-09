import {
  CONNECT_CREDENTIAL_KIND,
  CONNECT_LINK_SEND_KIND,
  CONNECT_PROVIDER_KIND,
  connectCredentialRequest,
  connectLinkSendRequest,
  connectProviderRequest,
  type ConnectCredentialRequest,
  type ConnectLinkSendRequest,
  type ConnectProviderRequest,
  type PlatformRequestId,
} from '@substrat-run/contracts';
import type { OperationContext } from './scope-host.js';

/**
 * Ask the platform for a provider consent round, inside the operation (K-58 step 6, #3374).
 *
 * Call it after the operation's own permission check: that check is the act that authorizes the
 * round, and the kernel stamps the operation's principal on the row, which the platform stamps on
 * the connection as `createdBy`. The returned id names the request. The harness redirects the
 * browser to the platform's page for it (`connectRequestUrl` in `@substrat-run/contracts`), which
 * reads the request out of this scope, starts the round and spends the request. Nothing here calls
 * up, and nothing a vertical holds is a credential for the round.
 *
 * ```ts
 * assertAllowed(await ctx.check(PERM.manageIntegrations));
 * const requestId = requestConnect(ctx, { provider: 'fortnox', subjectRef: client.id, returnUrl });
 * return { requestId };
 * ```
 *
 * Parsed here, so a malformed request fails the operation that wrote it rather than the page. The
 * request holds one of the scope's pending-intent slots until it is redeemed, or until it expires
 * and the platform's drain settles it.
 */
export function requestConnect(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectProviderRequest,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECT_PROVIDER_KIND, payload: connectProviderRequest.parse(request) });
}

/**
 * Ask the platform to mint a connect link and MAIL it, inside the operation (K-58 step 6, #3374
 * decision (b)). The replacement for `mintConnectLink` in `@substrat-run/vertical-host`.
 *
 * Call it after the operation's own permission check: the kernel stamps the operation's principal on
 * the row, and the link records that person as `createdBy`. The platform's drain mints the link,
 * mails it to `to` with the link appended to `message`, and writes `connect-link.sent` back into this
 * scope with the link's id and expiry, or `connect-link.send-refused`. The URL is a bearer capability
 * for up to thirty days, so it exists only in the mail: never in this scope, its journal or its events.
 *
 * ```ts
 * assertAllowed(await ctx.check(PERM.manageIntegrations));
 * const requestId = requestConnectLink(ctx, {
 *   provider: 'fortnox',
 *   to: client.adminEmail,
 *   subject: `Connect ${client.name} to Fortnox`,
 *   message: `${me.name} asks you to connect ${client.name}'s Fortnox account.`,
 *   subjectRef: client.id,
 * });
 * return { requestId };
 * ```
 *
 * Read the link's state later by its id (the list), and withdraw it with `requestConnectLinkRevoke`.
 * Parsed here, so a malformed request fails the operation that wrote it rather than the drain. With a
 * `subjectId`, the row is classified like an event naming that person, so a subject erasure reaches it.
 */
export function requestConnectLink(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: Omit<ConnectLinkSendRequest, 'piiClass'>,
): PlatformRequestId {
  const parsed = connectLinkSendRequest.parse(request);
  const payload = parsed.subjectId ? { ...parsed, piiClass: 'direct' as const } : parsed;
  return ctx.requestPlatform({ kind: CONNECT_LINK_SEND_KIND, payload });
}

/**
 * Ask the platform for a pasted connection credential, inside the operation (K-58 step 6, #3374
 * decision (b); broker RFC §8, the write-only door). The replacement for `upsertConnection` in
 * `@substrat-run/vertical-host`.
 *
 * Call it after the operation's own permission check: the kernel stamps the operation's principal on
 * the row, and the connection records that person as `createdBy`. The returned id names the request.
 * The harness sends the browser to the platform's form for it (`connectCredentialUrl` in
 * `@substrat-run/contracts`), where the person types the key. The platform probes it, seals it into
 * the connection store, and writes `connection.credential-stored` back into this scope with the
 * connection's id, or `connection.credential-refused`. The value is never in this scope, its journal
 * or its events, and the app never holds it.
 *
 * ```ts
 * assertAllowed(await ctx.check(PERM.manageIntegrations));
 * const requestId = requestConnectCredential(ctx, {
 *   provider: 'acme-files',
 *   fields: [{ key: 'apiKey', label: 'API key', secret: true }],
 *   returnUrl,
 * });
 * return { requestId };
 * ```
 *
 * A namespaced provider (`crm.acme`) names no `fields` and no `grants`: the form asks for what its
 * serving declaration names. Parsed here, so a malformed request fails the operation that wrote it
 * rather than the form. The request holds one of the scope's pending-intent slots until the form is
 * submitted, or until it expires and the platform's drain settles it.
 */
export function requestConnectCredential(
  ctx: Pick<OperationContext, 'requestPlatform'>,
  request: ConnectCredentialRequest,
): PlatformRequestId {
  return ctx.requestPlatform({ kind: CONNECT_CREDENTIAL_KIND, payload: connectCredentialRequest.parse(request) });
}
