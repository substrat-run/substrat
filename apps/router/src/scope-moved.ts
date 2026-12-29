/**
 * A request to a copy of a scope that is no longer the one served (a 409 carrying `SCOPE_MOVED_HEADER`): the router
 * asks the directory for the route again and, where another script now serves the scope, sends the request once
 * more. Where the directory's answer it already holds names that other script, it is sent there without a read.
 *
 * Nothing of the request ran where the header was set, so sending it again repeats nothing. It is sent again
 * only with the body it came with: a request with no body, or with a declared length the router kept in memory
 * whole (at most {@link SCOPE_MOVED_RESEND_MAX_BYTES}); a longer or unsized body is never sent twice, and its
 * caller is told to try again. Where the directory names the same script, or does not answer, the refusal is
 * passed on with `Retry-After`, and for {@link SCOPE_MOVED_HOLD_MS} the router does not ask again for that
 * route. A request is read for and sent again at most once; requests refused at the same moment, before the
 * first read has come back, each read the directory once, and only after that read does the hold or the held
 * answer stand. A peer call that is not sent again, or is refused so again, is `unavailable`: nothing ran, and
 * it passes in seconds.
 */

import { lengthOf } from './response-size.js';

/** The longest declared body the router keeps in memory so it can send the request once more. */
export const SCOPE_MOVED_RESEND_MAX_BYTES = 64 * 1024;
/** How long the router does not ask the directory again for a route whose answer moved nothing. */
export const SCOPE_MOVED_HOLD_MS = 5_000;
/** The `Retry-After` a passed-on refusal carries, in seconds. */
export const SCOPE_MOVED_RETRY_AFTER_S = 5;

/** The request as it is first sent, and the same request for one more send, or `null` when it cannot be. */
export interface Resendable {
  first: Request;
  again: (() => Request) | null;
}

/**
 * The request ready for a second send. A body with a declared length within the bound is read whole first, so
 * each send gets a copy of it; any other body goes on as `asStream` hands it, and is never sent twice.
 */
export async function resendableOf(request: Request, asStream: (request: Request) => Request): Promise<Resendable> {
  if (request.body === null) return { first: request, again: () => request };
  const length = lengthOf(request.headers.get('content-length'));
  if (length === null || length > SCOPE_MOVED_RESEND_MAX_BYTES) return { first: asStream(request), again: null };
  const bytes = await request.arrayBuffer();
  const copy = (): Request => new Request(request, { body: bytes });
  return { first: copy(), again: copy };
}

/** The memory key that holds a route's directory reads off after one that moved nothing. */
export const scopeMovedHoldKey = (route: string): string => `scope-moved-hold:${route}`;
