import { z } from 'zod';
import { connectLinkId, connectLinkStatus, connectionId } from './connections.js';
import { entityRef } from './events.js';
import { platformRequestId } from './ids.js';
import { MAIL_IN_MAX_ALLOWLIST, mailInAllowEntry } from './mail-in.js';

/**
 * The relay WRITES a vertical used to make by calling up, asked for by writing instead (K-58 step 6,
 * #3374 decision (d)(1)).
 *
 * A vertical's worker used to POST each of these to the control plane with the shared platform
 * credential, naming its own (tenant, scope) and the principal whose check authorized the act. Each
 * is now an intent the vertical's operation writes in its own transaction, after its own permission
 * check. The platform's drain reads it out of the scope that wrote it, runs the same relay core the
 * route runs, and writes what became of it back into the scope as an outcome event.
 *
 * So none of these payloads names a tenant, a scope or a principal. Which scope asked is the scope the
 * drain read the row from, and who asked is the kernel's stamp on the row (`requestedBy`). Neither is
 * something a payload can say, and neither is taken on a caller's word, as the relays took them.
 *
 * **Nothing here carries a credential, and no answer does either.** The relay writes that cannot meet
 * that are not here: storing a pasted credential (`/internal/connections/upsert`), and minting a mailed
 * connect link, whose URL is a bearer capability for up to thirty days. The mail-in address is a
 * capability too, so a request or a rotation reports that it happened and never the address.
 */

/** Bind the scope's own connection to that scope, through the `on-request` landing its running version declares. */
export const CONNECTION_BIND_KIND = 'connection-bind';
/** Drop that binding and take its landing key back on the scope. What the scope landed stays. */
export const CONNECTION_UNBIND_KIND = 'connection-unbind';
/**
 * End the scope's OWN connection (#4828): take its landing key back and drop its binding, then revoke
 * it, which deletes the sealed credential and the connector's state. The connection row and its audit
 * entry stay, without the credential.
 */
export const CONNECTION_REVOKE_KIND = 'connection-revoke';
/** Revoke a connect link this scope minted, by the id its mint answered. */
export const CONNECT_LINK_REVOKE_KIND = 'connect-link-revoke';
/** Request, rotate or give up the scope's inbound mail address. */
export const MAIL_IN_ADDRESS_KIND = 'mail-in-address';

export const RELAY_WRITE_KINDS = [CONNECTION_BIND_KIND, CONNECTION_UNBIND_KIND, CONNECTION_REVOKE_KIND, CONNECT_LINK_REVOKE_KIND, MAIL_IN_ADDRESS_KIND] as const;

/**
 * `connection-bind`: the bind relay's body without the caller's identity. The operation and key come
 * from the landing the scope's running version declares, never from here; the connector's bind
 * validates and normalises `options`. A rebind keeps the options it does not name.
 */
export const connectionBindIntent = z
  .object({
    connectionId,
    options: z.record(z.string().min(1), z.unknown()).optional(),
    /** #4857: the landing key on this one entity of the scope, not the whole scope (`connectionBindRequest`). */
    entity: entityRef.optional(),
  })
  .strict();
export type ConnectionBindIntent = z.infer<typeof connectionBindIntent>;

/** `connection-unbind`: idempotent; unbinding a connection the scope does not hold bound changes nothing. */
export const connectionUnbindIntent = z.object({ connectionId }).strict();
export type ConnectionUnbindIntent = z.infer<typeof connectionUnbindIntent>;

/**
 * `connection-revoke`: only a connection the asking scope owns (`owner: 'scope'`). The tenant's, another
 * scope's and an unknown one are refused alike, so the refusal says nothing about which exists.
 * Idempotent: the scope's own connection already revoked answers revoked again.
 */
export const connectionRevokeIntent = z.object({ connectionId }).strict();
export type ConnectionRevokeIntent = z.infer<typeof connectionRevokeIntent>;

/**
 * `connect-link-revoke`: idempotent. A revoked link answers revoked again; a used one answers used,
 * since a spent link has nothing left to revoke. A link of another scope is refused exactly as an
 * unknown one.
 */
export const connectLinkRevokeIntent = z.object({ linkId: connectLinkId }).strict();
export type ConnectLinkRevokeIntent = z.infer<typeof connectLinkRevokeIntent>;

/**
 * `mail-in-address`: `request` mints the scope's address when it has none, `rotate` replaces it
 * (carrying the allowlist and any mail in flight), `revoke` gives it up. `allowlist` on `request` or
 * `rotate` replaces the list; absent keeps it. Which operation and key the address lands through is
 * read from the manifest the scope runs, never from here.
 *
 * The address itself is never in the outcome: it is a capability that delivers into the scope. A
 * screen reads it when it shows it, through the proven-caller read (`action: 'get'`).
 */
export const mailInAddressIntent = z
  .object({
    action: z.enum(['request', 'rotate', 'revoke']),
    allowlist: z.array(mailInAllowEntry).max(MAIL_IN_MAX_ALLOWLIST).optional(),
  })
  .strict()
  .refine((m) => m.action !== 'revoke' || m.allowlist === undefined, {
    message: 'a revoke gives the address up; it takes no allowlist',
    path: ['allowlist'],
  });
export type MailInAddressIntent = z.infer<typeof mailInAddressIntent>;

/** A binding was made or changed (`bind`), or dropped (`unbind`). */
export const CONNECTION_BINDING_APPLIED = 'connection.binding-applied';
/** The platform refused the bind or unbind, or gave up on it. Not retried. */
export const CONNECTION_BINDING_REFUSED = 'connection.binding-refused';
/**
 * The scope's own connection is revoked: its sealed credential is deleted, now or by an earlier revoke.
 * Written only once the directory reads the connection revoked, so an app may tell a person so.
 */
export const CONNECTION_REVOKED = 'connection.revoked';
/** The platform refused the revoke (a connection not the scope's own, say), or gave up on it. The credential may still be stored. */
export const CONNECTION_REVOKE_REFUSED = 'connection.revoke-refused';
/** The link can no longer be opened: revoked now, or already revoked or used. */
export const CONNECT_LINK_REVOKED = 'connect-link.revoked';
/** The platform refused the revoke (an unknown link, say), or gave up on it. */
export const CONNECT_LINK_REVOKE_REFUSED = 'connect-link.revoke-refused';
/** The scope's address was requested, rotated or given up. Never the address. */
export const MAIL_IN_ADDRESS_APPLIED = 'mail-in.address-applied';
/** The platform refused the act, or gave up on it. */
export const MAIL_IN_ADDRESS_REFUSED = 'mail-in.address-refused';

/**
 * What every relay-write outcome says beyond its own fields: which request (how a vertical joins the
 * event to what it asked), the attempts made, and on a refusal the taxonomy code and the status the
 * relay answered with. No platform prose: the full refusal stays on the intent row
 * (`ctx.platformRequests`), and a connector's refusal can quote its provider.
 */
const outcomeCommon = {
  request: platformRequestId,
  attempts: z.number().int().positive(),
  /** The taxonomy code of the refusal, when the relay named one; always `null` on an applied outcome. */
  code: z.string().min(1).nullable(),
  /** The status the relay refused with, when it gave one; always `null` on an applied outcome. */
  status: z.number().int().nullable(),
  /** The platform stopped retrying a transient failure, rather than being refused. */
  gaveUp: z.boolean(),
};

export const connectionBindingOutcomePayload = z
  .object({ ...outcomeCommon, connectionId, action: z.enum(['bind', 'unbind']) })
  .strict();
export type ConnectionBindingOutcomePayload = z.infer<typeof connectionBindingOutcomePayload>;

export const connectionRevokeOutcomePayload = z.object({ ...outcomeCommon, connectionId }).strict();
export type ConnectionRevokeOutcomePayload = z.infer<typeof connectionRevokeOutcomePayload>;

export const connectLinkRevokeOutcomePayload = z
  .object({
    ...outcomeCommon,
    linkId: connectLinkId,
    /** The link's status after the revoke (`revoked`, or `used` for a link already spent); `null` on a refusal. */
    linkStatus: connectLinkStatus.nullable(),
  })
  .strict();
export type ConnectLinkRevokeOutcomePayload = z.infer<typeof connectLinkRevokeOutcomePayload>;

export const mailInAddressOutcomePayload = z
  .object({
    ...outcomeCommon,
    action: z.enum(['request', 'rotate', 'revoke']),
    /** Whether the scope holds an address after the act. Never which. */
    active: z.boolean().nullable(),
  })
  .strict();
export type MailInAddressOutcomePayload = z.infer<typeof mailInAddressOutcomePayload>;

/** The relay-write outcome events a settle may write (one arm of `platformOutcomeEvent`). */
export const relayWriteOutcomeEvent = z.discriminatedUnion('type', [
  z.object({ type: z.enum([CONNECTION_BINDING_APPLIED, CONNECTION_BINDING_REFUSED]), entity: entityRef, payload: connectionBindingOutcomePayload }).strict(),
  z.object({ type: z.enum([CONNECTION_REVOKED, CONNECTION_REVOKE_REFUSED]), entity: entityRef, payload: connectionRevokeOutcomePayload }).strict(),
  z.object({ type: z.enum([CONNECT_LINK_REVOKED, CONNECT_LINK_REVOKE_REFUSED]), entity: entityRef, payload: connectLinkRevokeOutcomePayload }).strict(),
  z.object({ type: z.enum([MAIL_IN_ADDRESS_APPLIED, MAIL_IN_ADDRESS_REFUSED]), entity: entityRef, payload: mailInAddressOutcomePayload }).strict(),
]);
export type RelayWriteOutcomeEvent = z.infer<typeof relayWriteOutcomeEvent>;
