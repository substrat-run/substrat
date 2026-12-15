import { RESPONSE_SIZE } from '@substrat-run/contracts';

/**
 * What the router knows about the size of one response it hands back (#3709): the bytes of its
 * body, or that it does not know them.
 *
 * Read from what the response SAYS, never from its body. Counting the stream would mean wrapping
 * every response the router passes on, at a CPU cost on every byte, and it is deliberately not
 * done: a body with no length the router can read is `unknown`, counted beside the known bytes
 * rather than guessed at, so a reader can see how much of the traffic the figure covers.
 *
 * The size is the body as the vertical answered it, before Cloudflare's edge may compress it
 * again for the client: a `Content-Length` on an encoded body is the encoded length.
 */
export type ResponseSize = { code: typeof RESPONSE_SIZE.known; bytes: number } | { code: typeof RESPONSE_SIZE.unknown };

const UNKNOWN: ResponseSize = { code: RESPONSE_SIZE.unknown };
const NONE: ResponseSize = { code: RESPONSE_SIZE.known, bytes: 0 };

/** A non-negative decimal integer and nothing else, as RFC 9110 writes a length. */
const LENGTH = /^\d{1,15}$/;
/** `bytes <first>-<last>/<complete-length or *>`, RFC 9110 §14.4. */
const CONTENT_RANGE = /^bytes\s+(\d{1,15})-(\d{1,15})\/(?:\d{1,15}|\*)$/i;

/** A `Content-Length` value as a number of bytes, or `null` when it is not one the router can read. */
export const lengthOf = (value: string | null): number | null => (value !== null && LENGTH.test(value.trim()) ? Number(value.trim()) : null);

/**
 * The size of `response`, answered to `request`.
 *
 * - No body is sent: a `HEAD`, a 204, a 304, any other 1xx but 101, or a response whose body is
 *   null. Known, 0 bytes, whatever `Content-Length` says (a HEAD's names the body it did not send).
 * - A 101 (WebSocket upgrade): unknown. The bytes go over the socket, which the router never sees.
 * - A 206 with a single `Content-Range`: the span it names, `last - first + 1`. A 206 without one
 *   (`multipart/byteranges`) falls through to its `Content-Length`.
 * - Otherwise its `Content-Length`, or unknown when it has none the router can read.
 */
export function responseSizeOf(request: Pick<Request, 'method'>, response: Response | null): ResponseSize {
  if (response === null) return UNKNOWN;
  const { status } = response;
  if (status === 101 || (response as Response & { webSocket?: unknown }).webSocket) return UNKNOWN;
  if (request.method.toUpperCase() === 'HEAD' || status === 204 || status === 304 || (status >= 100 && status < 200)) return NONE;
  if (response.body === null) return NONE;
  if (status === 206) {
    const range = response.headers.get('content-range');
    if (range !== null) {
      const m = CONTENT_RANGE.exec(range.trim());
      if (!m) return UNKNOWN;
      const first = Number(m[1]);
      const last = Number(m[2]);
      return last >= first ? { code: RESPONSE_SIZE.known, bytes: last - first + 1 } : UNKNOWN;
    }
  }
  const length = lengthOf(response.headers.get('content-length'));
  return length === null ? UNKNOWN : { code: RESPONSE_SIZE.known, bytes: length };
}
