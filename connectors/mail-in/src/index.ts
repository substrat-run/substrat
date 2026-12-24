/**
 * `@substrat-run/connector-mail-in` — inbound mail for a scope (#2611).
 *
 * Host code, never module code. The control plane runs it: Cloudflare Email Routing on the
 * platform's receiving subdomain hands each message to the control plane's `email()` handler, which
 * calls {@link acceptInboundMail} while the sender waits, and the connector sweep (or a
 * `waitUntil` right after accepting) calls {@link deliverInboundMail}. A hosted vertical cannot
 * bind an email route, so this is the same shape as sending: the platform is the one worker
 * trusted with mail.
 *
 * - `connection.ts` — what it is handed (#3377): one address's connection, or one tenant's
 *   addresses, never the host. The platform mints and revokes; the connector says what to mint.
 * - `address.ts` — an address's life: request, rotate, revoke, read. One address is one
 *   connection.
 * - `headers.ts` — the header block and what the receiving MX said about the sender.
 * - `inbound.ts` — accept, deliver, sweep.
 * - `call.ts` — the probes over the one call contract (D-73), served in the control plane's process.
 * - `probe.ts` — **Test connection** for an address, and the refusal of every pasted credential.
 * - `store.ts` — where an accepted message waits.
 *
 * What lands in the scope, and how a vertical declares it, is `mailInChange` in
 * `@substrat-run/contracts`.
 */
export type { MailInAddressBook, MailInConnection, MailInMint, MailInRecipients, MailInState } from './connection.js';

export {
  BINDING_KEY,
  FORWARDING_KEY,
  LOCAL_PART,
  MAIL_IN_BASE,
  MESSAGE_PREFIX,
  MailInError,
  QUOTA_KEY,
  STATS_KEY,
  addressOf,
  listMailInAddresses,
  localPartOf,
  mailInAddressOf,
  mailInStandingOf,
  mintLocalPart,
  readBinding,
  readStats,
  messageEntries,
  requestMailInAddress,
  revokeMailInAddress,
  rotateMailInAddress,
} from './address.js';
export type { MailInAddressDeps, MailInAddressRequest, MailInBinding, MailInLanding, MailInLandingOf, MailInMessageEntry, MailInStats } from './address.js';
export {
  DEDUPE_RETENTION_MS,
  DEFAULT_MAIL_IN_LIMITS,
  MAX_DELIVERY_ATTEMPTS,
  SMTP_REFUSALS,
  SWEEP_BATCH,
  acceptInboundMail,
  deliverInboundMail,
  resolveRecipient,
  senderAdmitted,
  sweepMailIn,
} from './inbound.js';
export type { AcceptOutcome, DeliveryOutcome, InboundMessage, MailInInboundDeps, MailInLimits, MailInSweepResult } from './inbound.js';
export { CLOUDFLARE_AUTHSERV_ID, GMAIL_FORWARDING_SENDER, authVerdict, forwardingConfirmationOf, headerFields } from './headers.js';
export type { AuthVerdict, ForwardingConfirmation } from './headers.js';
export { memoryMailInStore, r2MailInStore } from './store.js';
export type { MailInStore, R2LikeBucket } from './store.js';

/**
 * No standing grants. Each address's connection is granted the key its vertical declares, on the
 * one scope the address is for, when the address is minted — never a fixed key, never a whole
 * tenant.
 */
export const MAIL_IN_CONNECTION_GRANTS: readonly string[] = [];

export { probeMailInConnection, probeMailInSecret } from './probe.js';
export { runMailInCall } from './call.js';
export type { MailInCallAnswer, MailInCallIo } from './call.js';
export { MAIL_IN_CREDENTIAL_HOSTS } from './credential-hosts.js';
