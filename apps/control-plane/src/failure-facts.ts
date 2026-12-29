import { connectionId } from '@substrat-run/contracts';
import { failureFacts } from '@substrat-run/control-plane-api';

export { failureFacts };

/**
 * {@link failureFacts} for a route a provider calls, with the connection its URL names. Anyone can call the
 * URL, so what is not a connection id is `null`; the URL itself is never logged, since a callback's holds its token.
 */
export function calledFailureFacts(named: string | undefined, err: unknown) {
  return { connectionId: connectionId.safeParse(named).data ?? null, ...failureFacts(err) };
}
