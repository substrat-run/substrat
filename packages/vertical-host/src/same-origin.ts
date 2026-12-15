/** Not exported from the package: one rule for both live mounts (#938, #4361 row 6). */

/**
 * Whether a handshake's `Origin` is the page this vertical serves.
 *
 * Exact match against the request's own origin: scheme, host and port. The SPA and
 * `/api` are one origin on both hosts (a demo's dev proxy keeps the Host header, #1388).
 * An opaque origin (`Origin: null`) is refused. A missing `Origin` falls through, because
 * a browser always sends one on a WebSocket handshake.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  return origin === null || origin === new URL(req.url).origin;
}
