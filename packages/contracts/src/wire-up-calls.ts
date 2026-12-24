/**
 * The route paths of the up-calls, by family. A subpath, and never imported by the package root: the
 * platform reads these paths out of a vertical's bundle, and the root is in every such bundle. While the
 * root's family list was derived from this table as the module loaded, a bundler had to keep the table,
 * and every bundle read as making every call. Only the control plane imports it.
 */
import type { WireUpCall } from './control-plane.js';

/**
 * The up-calls a deployed bundle can make to a platform worker with the shared credential (RFC
 * wire-signing §7 and §9, step 6; the inventory on #3374), by family, each with the route paths that
 * name it. The uploader reads them out of the modules it uploads, the platform's own included
 * (`wireUpCallsOf` in control-plane-api), and records the families it found on the capability record,
 * so the readiness report can name every version that still holds the withdrawal of the credential
 * (step 7) back.
 *
 * A path matches only whole, so `/internal/connections/bind` is not found inside `…/bindings`.
 * A path is a string literal every build keeps, which is why it is the thing read: a minifier
 * renames functions and keeps a URL's text. A path found proves the bundle CAN make the call, not
 * that it does, which is the side a gate should err on. A path not found proves only that no module
 * writes it whole: one a vertical assembled from pieces at run time is not seen, and the caller is
 * expected to write the path whole, as every caller the platform ships does. Each step 6 removal that moves a family off
 * the credential while keeping its path says here how a bundle built after it is told apart from one
 * built before; until then a bundle naming the path is counted as making the call.
 */
export const WIRE_UP_CALLS = {
  /**
   * A1, A2, A3: the scope object's wake, the scope sweeper's and the delivery broker's drain prompt.
   * A kernel that knows the drain door names its binding (`SCOPE_PROMPTS_BINDING`) beside the route,
   * and a script uploaded with the door asks over it, so such a module is not counted.
   */
  'drain-prompt': ['/internal/drain-scope'],
  /** B1, B2: the outbound mail relay. */
  'email-relay': ['/internal/email/send'],
  /** C1, C2: the consent URL, and a connect link's mint and revoke. */
  consent: ['/internal/connections/connect-url', '/internal/connections/connect-links', '/internal/connections/connect-links/revoke'],
  /** D1: the connection writes. */
  'connection-relay': ['/internal/connections/upsert', '/internal/connections/bind', '/internal/connections/bind-entity', '/internal/connections/unbind'],
  /**
   * D2 to D4 and C2's list: the synchronous reads. Since decision (d)(2) a read made on the worker's
   * own request path is accepted on the caller the dispatch proves. An older vertical-host sends the
   * credential when its caller passes it, and a current one never does. The text cannot show which a
   * bundle holds, so one naming any of these is counted, which over-counts a rebuilt bundle.
   * The counters, which see what arrives, are what can tell them apart.
   */
  'synchronous-read': [
    '/internal/connections/bindings',
    '/internal/connections/sync',
    '/internal/connections/checkout',
    '/internal/connections/connect-links/list',
  ],
  /** E: the scope's inbound mail address. */
  'mail-in': ['/internal/mail-in/address'],
  /**
   * F: the Auth Server's platform sign-in self-heal, at the social relay (`SOCIAL_RELAY_SELF_PATH`). Made
   * on the proven caller alone since #3374 (d)(2); a build since K-58 step 7's mark carries
   * `SOCIAL_RELAY_SELF_PROVEN_HEADER` beside the path, which the control plane never lets in on the
   * credential, so such a module is not counted. One from before names the path alone and still counts.
   */
  'social-relay-self': ['/internal/social-relay/self'],
} as const satisfies Record<WireUpCall, readonly string[]>;
