/**
 * The refusal a call to an undeclared host meets in a local run (D-93), in the words the hosted
 * egress worker refuses it with (`apps/vertical-egress`, D-46). One implementation for the seams
 * that hold a local call: a connector's `fetch` (`@substrat-run/vertical-host/connectors`) and an
 * app's own (`substrat dev`, `substrat serve`).
 */
import { PROBLEM_CONTENT_TYPE, substratError, toProblem } from './errors.js';

/** The header the egress worker marks its own refusal with, so it reads apart from a destination's 403 (#2192). */
export const EGRESS_HEADER = 'x-substrat-egress';

/**
 * The 403 for a call to `host`, which the app `slug` does not declare: a `forbidden` problem marked
 * `x-substrat-egress: refused`, carrying `error`, `host` and `vertical` as the egress worker's does.
 * Built by whoever decided the call is not sent; it decides nothing itself.
 */
export function undeclaredOutboundRefusal(host: string, slug: string | null): Response {
  const detail =
    `'${host}' is not in this app's declared outbound surface. ` +
    `Add it to package.json substrat.outbound (e.g. ["${host}"]); hosted, the egress worker ` +
    'refuses this request the same way (self-serve-deploy.md §4.2, #303).';
  const body = { ...toProblem(substratError('forbidden', detail)), error: 'outbound refused', host, vertical: slug };
  return new Response(JSON.stringify(body), {
    status: 403,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE, [EGRESS_HEADER]: 'refused' },
  });
}
