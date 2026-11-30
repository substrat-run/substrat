import {
  CONNECT_PROVIDER_KIND,
  connectProviderRequest,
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
