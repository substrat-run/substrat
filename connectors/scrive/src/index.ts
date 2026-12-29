import { z } from 'zod';
import {
  instant,
  sealedCell,
  type ConnectionActivity,
  type ConnectionActivitySource,
  type ConnectionCredential,
  type ConnectionProbe,
  type DomainEvent,
  type Instant,
} from '@substrat-run/contracts';
import type { ConnectionContext, ConnectorOptions, FetchLike } from '@substrat-run/kernel';
import { ConnectorRefusal, connectorUploadBody, deadlineFetch } from '@substrat-run/kernel';
import { ScriveApi, ScriveApiError, ScriveFileTooLargeError, SCRIVE_TESTBED, scriveSecret, type ScriveApiConnection, type ScriveDocument, type ScriveParty } from './api.js';
import type { ScriveBoundDocument, ScriveDeliveryContext, ScriveInspection, ScriveReturnContext, ScriveReturnDoor, ScriveReturnTarget } from './connection.js';
import { renderPdf, representableInWinAnsi } from './pdf.js';

// Web-standard everywhere this runs (Node, Workers); declared locally so the
// connector pulls in no platform typings, exactly as `api.ts`/`mock.ts` do.
declare const AbortSignal: { timeout(ms: number): unknown };
declare const crypto: {
  getRandomValues(array: Uint8Array): Uint8Array;
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

export { ScriveApi, ScriveApiError, ScriveFileTooLargeError, SCRIVE_MAX_DOWNLOAD_BYTES, SCRIVE_TESTBED, SCRIVE_PRODUCTION } from './api.js';
export { ScriveMock, type ScriveMockOptions } from './mock.js';
export { renderPdf } from './pdf.js';
export type {
  ScriveAttachmentDoor,
  ScriveBoundDocument,
  ScriveDeliveryContext,
  ScriveInspection,
  ScriveReturnContext,
  ScriveReturnDoor,
  ScriveReturnTarget,
  ScriveScopeDoor,
} from './connection.js';
export type { ScriveApiConnection } from './api.js';
export {
  runScriveCall,
  scriveCallConfig,
  type ScriveCallAnswer,
  type ScriveCallAttachmentBytes,
  type ScriveCallDelivery,
  type ScriveCallDeps,
  type ScriveCallLanding,
  scriveReturnCalls,
} from './call.js';

/**
 * The Scrive connector — the OUTBOUND half of external signing.
 *
 * `engine-protocol` emits `protocol.signatures-requested` when a vertical
 * freezes a document and sends it for signature. This turns that into a Scrive
 * document: create → set file → set parties (BankID) → start.
 *
 * ## The return path exists now (#97), but nothing schedules it yet
 *
 * The outbound half above is verified against the real testbed. The return path
 * — recording a completed signature back onto the protocol instance — is
 * `reconcileScriveDispatch` below. It could not be written until #97: a
 * signature lives in the SCOPE database, `getScope` demands a `PrincipalId`, and
 * a connector is not one. #97 gave a connection its own door
 * (`getConnectorScope`) and made its authority an ordinary permission grant, so
 * the driver records a signature by invoking `protocol/record-signature` as the
 * connection itself.
 *
 * What each earlier gap became:
 *
 * 1. **Recording the provider's document id / dispatch idempotency.** Solved
 *    without #97 by a directory-side ledger (the connection's own state, `ctx.state`): a
 *    redelivery finds the row and skips instead of sending a SECOND document.
 *    Directory-side because a connector runs INSIDE the scope's dispatch and
 *    re-entering the scope actor deadlocks. A narrow residual remains (ledger
 *    write failing after `start` succeeds) — closable with provider-side dedup
 *    via the `substrat_instance` tag.
 * 2. **Recording a signature.** Solved by `reconcileScriveDispatch` on the #97
 *    seam — a top-level operation, OUTSIDE any dispatch, so re-entering the scope
 *    is safe. `sweepScriveReconciliations` is the poll driver over it: it
 *    enumerates the dispatch ledger (`listConnectorState`) and reconciles every
 *    outstanding instance, so completion needs no per-instance caller.
 *
 * Both triggers for the return path exist now (#96):
 *
 * - **Poll, the floor:** `sweepScriveReconciliations` runs on the platform
 *   sweeper — `startPlatformSweeper` in a node deployment (its one pass,
 *   `runPlatformSweep`, driven in `demos/meridian/test/scrive-loop.test.ts`),
 *   `definePlatformSweeperDO`'s alarm on
 *   Cloudflare — and is the source of truth that survives lost callbacks.
 * - **Push, the latency layer:** `handleScriveCallback` verifies a capability
 *   URL (Scrive callbacks carry no signature, so the URL's minted token is the
 *   whole authentication) and runs the same reconcile immediately. The
 *   deployment mounts `SCRIVE_CALLBACK_ROUTE` and configures `callbackUrl`.
 */
export interface ScriveConnectorOptions {
  /**
   * The provider base, REQUIRED (#990). `SCRIVE_TESTBED` or `SCRIVE_PRODUCTION` — the
   * latter needs a paid licence.
   *
   * Deliberately not defaulted. It used to fall back to the testbed, which is right for a
   * developer and wrong for a deployment: a production credential sent to the testbed
   * comes back 401, indistinguishable from a mistyped key, and that is exactly how
   * production called the testbed for weeks (#610). A deployment now names its
   * environment in the type system, not in a comment.
   */
  baseUrl: string;
  /**
   * What `authLevel: 'basic'` means for THIS connection (#620) — the Scrive
   * authentication method a party gets when the request asks for no more than
   * control of a contact address.
   *
   * `'standard'` by default, and that default is the fix: the connector used to
   * hardcode `se_bankid` for every external party, which Scrive refuses with
   * `409 … requires valid personal number field` unless the party carries a
   * personnummer — one this platform deliberately never supplies (B6). Every
   * document this connector had ever sent failed on it.
   *
   * A deployment whose signatories all use BankID and which supplies personal
   * numbers by some other means can set `'se_bankid'` here; a request asking for
   * `authLevel: 'strong'` overrides it either way.
   */
  defaultAuthMethod?: 'standard' | 'se_bankid';
  /**
   * Where Scrive should POST status changes (#96, the push layer).
   *
   * Scrive's callbacks are **unauthenticated** — there is no signature to
   * verify — so this must be a capability URL (an unguessable secret in the
   * path), and a callback must never be trusted as a fact. It is a hint to
   * re-read `documents/{id}/get`. Optional because polling alone is a complete
   * strategy: the sweep is the floor, push only collapses its latency.
   *
   * The `ref` carries everything `handleScriveCallback` resolves the hint by —
   * the connection, the instance, and the freshly minted capability token —
   * and `scriveCallbackPath(ref)` is the canonical way to lay them into a
   * path. A deployment supplies only its public base:
   * `(ref) => `${base}${scriveCallbackPath(ref)}``.
   */
  callbackUrl?: (ref: ScriveCallbackRef) => string;
}

/**
 * What a Scrive callback URL must carry for the ingress to resolve it without
 * trusting anything in the request body (#96): which connection, which
 * dispatched instance, and the capability token minted for exactly that
 * dispatch. The ids are routing, not secrets; the token is the entire
 * authentication, because the provider offers none.
 */
export interface ScriveCallbackRef {
  connectionId: string;
  instanceId: string;
  token: string;
}

/**
 * The canonical callback path — mint side and ingress side agree through this
 * one function, so a deployment mounts one route shape and never re-derives it.
 */
export const scriveCallbackPath = (ref: ScriveCallbackRef): string =>
  `/hooks/scrive/${ref.connectionId}/${ref.instanceId}/${ref.token}`;

/** The same path as a `:param` route pattern, for mounting the ingress. */
export const SCRIVE_CALLBACK_ROUTE = '/hooks/scrive/:connectionId/:instanceId/:token';

/**
 * The standing grants this connector's RETURN path needs (#726 gap 3).
 *
 * Declared here because this is the only place that knows: the connector is what
 * calls `protocol/record-signature` and lands the sealed PDF through the
 * `attachmentTargets` write gate. Before this existed the requirement lived in prose
 * — a README line and a CHANGELOG entry — while the dashboard's catalog hardcoded a
 * list beside it, and nothing checked that the two agreed. They did not: `attach`
 * was missing from a live connection for months, failing the sealed-copy landing into
 * a `skipped` reason nobody reads, and it was found by a human reading a diff on an
 * unrelated PR (#716).
 *
 * `pnpm lint:connector-grants` is what makes this load-bearing rather than a second
 * piece of prose: a requirement no dashboard door can carry is a red in CI, not a
 * dispatch that dead-letters months later.
 *
 * **`protocol:read` is deliberately absent.** Reading the bound document is a
 * per-dispatch act, and since #726 its authority is the delivery itself — the host
 * admits the attachments of the entity the delivered event names. There is no standing
 * grant to hold, so there is none to miss. Only the return path, which runs top-level
 * with no delivered event behind it, still needs standing authority — which is exactly
 * what this list is.
 */
/**
 * The label sent for the non-signing author party (#852).
 *
 * Cosmetic by construction: Scrive overwrites the author's name and email with the
 * account holder's, so this string never reaches a signatory. It exists so that a
 * developer reading an outbound payload can tell the sender party from a signatory,
 * and so the reconcile has a name to skip rather than a blank.
 */
export const SENDER_PARTY_LABEL = 'Avsandare (Scrive-kontot)';

export const SCRIVE_CONNECTION_GRANTS = [
  'protocol:record-signature',
  'protocol:attach',
] as const;

/**
 * What the connector remembers about a dispatch, stored per-connection in the
 * directory, as the connection's own state (`ctx.state`, #3377).
 *
 * Two jobs. **Outbound idempotency:** a redelivery finds this row and skips
 * instead of creating a second document. **The return path (#97):** the poll
 * driver reads it to map a signed provider party back to the scope operation
 * that records it — which needs, per party, the `requestId` it resolves and the
 * `signatory` to attribute it to, plus the frozen `contentHash` `recordSignature`
 * checks the provider against, and the `vertical` to reopen the connection under.
 * None of that is derivable from Scrive's document, so it is captured here at
 * dispatch, when the event still carries it.
 */
export interface ScriveDispatchState {
  documentId: string;
  instanceId: string;
  scopeId: string;
  tenantId: string;
  /** The scope's vertical — half the key that reopens the connection to poll. */
  vertical: string;
  /**
   * The frozen content hash from `protocol.signatures-requested`. Reported back
   * verbatim on record: `recordSignature` re-derives the frozen hash and refuses
   * a signature whose reported hash disagrees, so the document that was signed is
   * provably the document that was frozen.
   */
  contentHash: string;
  /**
   * The dispatched parties, in the order sent to Scrive. Carries what
   * `recordSignature` cannot get from the provider: the `requestId` to resolve and
   * the substrat `ref`/`kind` to attribute the signature to.
   */
  parties: {
    requestId: string;
    label: string;
    kind: 'principal' | 'external';
    /** The substrat signatory, when known up front; null when identity is only learned at signing. */
    ref: string | null;
    /**
     * Scrive's own id for this party (#1927) — the key the return path matches a
     * provider signature by. Taken from `start`'s answer at dispatch, or pinned by
     * the first poll that finds the document's shape still lining up.
     *
     * Position and name used to be the key, and neither holds: a party's name and
     * address are both editable at Scrive (the sender correcting a mistyped
     * invitation, a signatory filling in their own), and an edit made the name
     * cross-check refuse the signature on every poll, forever, with nothing but a
     * `skipped` reason nobody read. The id survives those edits.
     *
     * Absent on a dispatch made before it existed, until a poll pins it.
     */
    providerPartyId?: string;
  }[];
  /**
   * The non-signing author party sent AHEAD of `parties` (#852), when one was.
   *
   * `parties` stays exactly the substrat signatories, so everything that counts
   * signatures or renders progress is unchanged. What moved is the provider index:
   * the Nth signatory is now provider party N+1, because party 0 is the sender.
   * Recording it here rather than assuming it is what keeps a dispatch made by the
   * PREVIOUS version readable — that state has no `senderParty`, the offset is 0,
   * and its reconcile behaves exactly as it did before.
   */
  senderParty?: { label: string };
  /**
   * The attachment whose bytes were SENT (#711), when the vertical bound one — absent
   * when the signatory was shown this connector's own attestation sheet.
   *
   * Recorded because it is the only durable answer to "what did the counterparty
   * actually read": Scrive holds the bytes but not their provenance, and the instance's
   * binding can be re-bound after the dispatch. The activity projection reads it, which
   * is how an operator tells a real contract from a fallback sheet at a glance.
   */
  documentAttachmentId?: string;
  /** Requests already recorded by a prior poll — so a re-poll is a no-op, not a double. */
  recordedRequestIds?: string[];
  /**
   * What the last reminder came to (#5268), written only when it was not sent (`not-pending`: the document had
   * ended at Scrive, `providerStatus` says how) or when it replaces such a note (`sent`). The reminder is an
   * order the engine gave; this is the one place a refused one is readable, since a refusal that is a normal
   * race settles the delivery rather than failing it.
   */
  lastReminder?: { at: string; outcome: 'sent' | 'not-pending'; providerStatus?: string };
  /**
   * What the last poll could NOT record and a person has to look at (#1927): a
   * party the provider reports signed that this connector could not attribute, or
   * a pinned party the provider no longer shows. Rewritten by every poll, so it
   * says what is wrong now; an entry clears itself once its request is recorded.
   *
   * An unattributed signature on a legal document needs a human. It used to be a
   * `skipped` entry in a return value nothing read, so nobody ever found out — this
   * is what the activity projection shows instead.
   */
  needsAttention?: ScriveAttention[];
  /**
   * The capability token minted for this dispatch's callback URL (#96) — present
   * exactly when the connector was configured with `callbackUrl`. The ingress
   * compares a presented token against this in constant time and answers
   * uniformly otherwise; a row without one (older dispatch, poll-only config)
   * simply has no callback door, and the sweep remains its only trigger.
   */
  webhookToken?: string;
  /**
   * The attachment id of the sealed signed PDF, once landed (#476 step 2). Set after the
   * document closes and the file is fetched and stored via the blob-store attachment
   * surface; its presence is what makes a re-poll skip the download rather than land a
   * second copy — the connection can write attachments but not list them, so the ledger is
   * the only idempotency handle.
   */
  sealedAttachmentId?: string;
  /**
   * Set when the sealed PDF is larger than this connector downloads (#2552), found before its body
   * was downloaded. A reconcile run with `honourHeld` finds the document as it was and fetches
   * nothing; it tries again when the provider's `mtime` differs from the one held here. A callback
   * or an explicit reconcile (the default) clears the hold and tries again. The passive sweep never
   * looks at a held row: every party is recorded, so it skips the row. A document whose response
   * carries no `mtime` stays held until a callback or explicit reconcile. The marker goes when the
   * file lands, and shows on the activity view meanwhile. One small marker on the dispatch row.
   */
  sealedHeld?: {
    reason: string;
    /** The document's `mtime` when the file was refused; absent when the provider gave none. */
    mtime?: string;
  };
  /**
   * Set once the vertical took this request set out of signing and the connector settled the
   * provider's document (#3127): `protocol.voided` or `protocol.signatures-cancelled` arrived and
   * the document was cancelled at Scrive, or was found already ended there.
   *
   * It settles the row. The sweep stops polling it, no sealed copy is landed for it, and a new
   * request on the same instance is sent as a new document rather than dropped by the dispatch
   * guard. The row stays, so the activity view still shows what went out and how it ended.
   */
  withdrawn?: ScriveWithdrawal;
  dispatchedAt: string;
}

/** How a dispatch left signing — see `ScriveDispatchState.withdrawn`. */
export interface ScriveWithdrawal {
  /** When the engine withdrew it: the withdrawing event's `occurredAt`. */
  at: string;
  /** The engine event that withdrew it. */
  by: ScriveWithdrawalEvent;
  /**
   * The provider document's status once settled: `canceled` when this connector's cancel
   * landed; `rejected` or `timedout` when Scrive had ended it already; `closed` when every
   * party had signed at Scrive before the cancel landed, which also puts each request the
   * instance did not record into `needsAttention`.
   */
  providerStatus: string;
}

/** The engine events that take a request set out of signing (#3127). */
export type ScriveWithdrawalEvent = 'protocol.voided' | 'protocol.signatures-cancelled';
const WITHDRAWAL_EVENTS: readonly ScriveWithdrawalEvent[] = ['protocol.voided', 'protocol.signatures-cancelled'];
/** The reminder (#5268): `protocol.signatures-reminded` asks Scrive to remind the document's unsigned signatories. */
export const SCRIVE_REMINDER_EVENT = 'protocol.signatures-reminded';

/** One request a poll could not record, and why — see `ScriveDispatchState.needsAttention`. */
export interface ScriveAttention {
  requestId: string;
  /** When the provider says the party signed; null when the provider no longer shows the party. */
  signedAt: string | null;
  reason: string;
}

/**
 * Scrive's party ids for the dispatched signatories, by position — or `undefined`
 * when the provider's party list does not have the shape the dispatch sent, in which
 * case position is not evidence of anything and nothing is pinned (#1927).
 *
 * The shape is what the connector itself sent: the non-signing author first when the
 * dispatch had one (#852), then exactly one signatory per request, none of them the
 * author. A dispatch from before #852 has no sender and its issuing party WAS the
 * author, so only the count and the signing role are asked of it.
 */
function providerPartyIdsByPosition(
  provider: readonly { id: string; is_author?: boolean; is_signatory?: boolean }[] | undefined,
  withSender: boolean,
  count: number,
): string[] | undefined {
  if (!provider) return undefined;
  const offset = withSender ? 1 : 0;
  if (provider.length !== offset + count) return undefined;
  if (withSender && (provider[0]!.is_author !== true || provider[0]!.is_signatory !== false)) {
    return undefined;
  }
  const signatories = provider.slice(offset);
  const aligned = signatories.every(
    (p) => p.is_signatory === true && (!withSender || p.is_author !== true),
  );
  const ids = signatories.map((p) => p.id);
  return aligned && new Set(ids).size === ids.length ? ids : undefined;
}

/** The name a provider party shows, when it carries a string one. */
const providerNameOf = (party: ScriveDocument['parties'][number] | undefined): string | undefined => {
  const value = party?.fields?.find((f) => f.type === 'name')?.value;
  return typeof value === 'string' ? value : undefined;
};

/**
 * Whether the provider's NAMES let position stand for identity on a dispatch that has
 * no party ids — the evidence `providerPartyIdsByPosition` does not ask for.
 *
 * The shape alone is not enough. Two parties that changed places keep the count and
 * the roles, so pinning by position would credit each one's signature to the other,
 * and two parties renamed at once look exactly like that swap. So position is trusted
 * only when every party's name is still its label, or when exactly ONE differs (the
 * edit #1927 was about) and nothing points elsewhere: its label is on no signing
 * party, and its slot's new name is not another dispatched party's label, since a
 * swap followed by one rename leaves exactly that.
 *
 * Never when two dispatched parties share a label. Their names are evidence of
 * nothing between the two of them, so a swap looks exactly like no change.
 *
 * Names are compared among the SIGNING parties only. The sender slot (#852) never
 * signs, and Scrive rewrites it to the account holder, who may well be the party the
 * vertical named as issuer. A party with no name field counts as differing, and is
 * never the one rename allowed: no evidence is not agreement, and an absent name
 * matches no other label, so it would otherwise slip through the rename exception.
 */
function namesSupportPosition(
  provider: ScriveDocument['parties'],
  offset: number,
  labels: readonly string[],
): boolean {
  if (new Set(labels).size !== labels.length) return false;
  const names = provider.map(providerNameOf);
  const differing = labels.flatMap((label, i) => (names[i + offset] === label ? [] : [i]));
  if (differing.length === 0) return true;
  if (differing.length > 1) return false;
  const i = differing[0]!;
  if (names[i + offset] === undefined) return false;
  const signing = provider.filter((p) => p.is_signatory !== false).map(providerNameOf);
  return !signing.includes(labels[i]) && !labels.some((other, j) => j !== i && other === names[i + offset]);
}

/**
 * The connector-state key prefix under which every dispatch ledger row lives —
 * the handle the poll sweep enumerates by (`listConnectorState(id, prefix)`).
 */
const DISPATCH_PREFIX = 'scrive:dispatch:';
/** The connector-state key for one signature request set. */
const dispatchKey = (instanceId: string): string => `${DISPATCH_PREFIX}${instanceId}`;
/**
 * Where a withdrawn dispatch is kept once a NEW request set on the same instance goes out
 * (#3127). Under the dispatch prefix, so the activity view still lists it and the provider
 * view still marks its document as sent from here; the sweep skips it because it is withdrawn.
 */
const retiredDispatchKey = (instanceId: string, documentId: string): string =>
  `${dispatchKey(instanceId)}:${documentId}`;
/**
 * A withdrawal that found no dispatch row (#3127): the engine withdrew the request before
 * its `signatures-requested` delivery had sent a document (that delivery failing and being
 * retried, say). Kept so the retry does not send a document for a request already withdrawn.
 * Outside the dispatch prefix: it is no dispatch, and the sweep and the activity view have
 * nothing to do with it.
 */
const withdrawnKey = (instanceId: string): string => `scrive:withdrawn:${instanceId}`;

/** See `withdrawnKey`. `voidedAt` withdraws every request; `cancelledAt` those emitted up to it. */
interface ScriveWithdrawnMark {
  instanceId: string;
  voidedAt?: string;
  cancelledAt?: string;
}

/** Whether a `withdrawnKey` mark withdraws the request set an event emitted at `requestedAt`. */
const markWithdraws = (mark: ScriveWithdrawnMark | undefined, requestedAt: string): boolean =>
  mark !== undefined &&
  (mark.voidedAt !== undefined || (mark.cancelledAt !== undefined && requestedAt <= mark.cancelledAt));

/** Why a party Scrive reports signed is not recorded on a withdrawn request (#3127). */
const SIGNED_AFTER_WITHDRAWAL =
  'provider reports a signature, but the request was withdrawn in the scope (voided or cancelled) ' +
  'before it was recorded — Scrive holds a signature the instance refused';

/** The payload half of `protocol.signatures-requested` this connector reads. */
/**
 * The delivery address a sealed cell unwraps to (#687).
 *
 * Re-declared here rather than imported from `engine-protocol`, for the reason
 * every payload on this seam is: a consumer validates with its OWN schema, never
 * the producer's types. The engine may add a field tomorrow; this connector will
 * keep sending exactly what Scrive has a slot for, and an unknown key is stripped
 * rather than crashing a dispatch.
 *
 * Parsed even though the plaintext came out of an envelope only we could open —
 * an authenticated cell proves who wrote it, not that the shape is what this
 * connector expects, and the two are different questions.
 */
const partyContact = z.object({
  email: z.string().email().optional(),
  mobile: z.string().min(1).optional(),
});
type PartyContact = z.infer<typeof partyContact>;

const signaturesRequested = z.object({
  instanceId: z.string().min(1),
  templateKey: z.string().min(1),
  templateVersion: z.number().int(),
  // #1926: what the signatory is shown the document as. Optional — an engine
  // older than the field emits none, and falls back to the template KEY: an
  // identifier, but never with the internal `v<version>` appended to it.
  title: z.string().min(1).optional(),
  contentHash: z.string().min(1),
  boundHash: z.string().nullable().optional(),
  // #711: which attachment holds the bytes to send. Optional as well as nullable —
  // an event emitted by an engine older than 0004 carries no such field, and reads
  // the same as one that bound no document: fall back to the rendered sheet.
  documentAttachmentId: z.string().nullable().optional(),
  method: z.string().min(1),
  parties: z.array(
    z.object({
      requestId: z.string().min(1),
      label: z.string().min(1),
      kind: z.enum(['principal', 'external']),
      ref: z.string().nullable(),
      signatureKind: z.enum(['primary', 'counter']),
      // #620: absent on events emitted by an engine older than 0003 — read as
      // `basic`, which is what those requests effectively asked for.
      authLevel: z.enum(['basic', 'strong']).default('basic'),
      // #4703: the step this party signs in, only when the vertical named one. Absent
      // on every event emitted before it, and on every request that names none.
      signOrder: z.number().int().min(1).optional(),
      // #687: the party's delivery address, SEALED to this connection's public
      // key by the engine before it emitted. Opened below, at egress, and never
      // stored — the spine holds only what is here, which is bytes.
      //
      // Optional AND nullable, and both matter. Null is a party the engine let go
      // without an address. Before #3087 that was the issuing party, which the
      // engine still treated as the provider's author; an engine since then
      // refuses it before freezing. The refusal below still catches one from an
      // older engine. Absent is an engine older than `0005-party-contact`: that
      // request is exactly as undeliverable as it was before this field existed,
      // and no worse — version skew must not be made worse than the status quo,
      // which is that nothing works (§7).
      contact: sealedCell.nullish(),
    }),
  ),
});

/**
 * The engine's provider-agnostic `authLevel` → Scrive's own vocabulary (#620, #687).
 *
 * `strong` means a national eID, which for Scrive is `se_bankid`.
 *
 * This used to REFUSE `strong` before egress, on the reasoning that Scrive's BankID
 * auth-to-sign requires a `personal_number` on the party and this platform carries no
 * personnummer by design (B6: it may reach neither the kernel, the events, nor the
 * audit trail). The premise was wrong, and #687 measured it: what Scrive validates is
 * that the party HAS a `personal_number` field, not that it holds a value. An empty
 * field — which carries no PII and needs no lawful carrier — draws exactly the same
 * `start` errors as a filled one, and the signatory completes it during the BankID
 * ceremony. `ScriveApi.update` sends that empty field for every `se_bankid` party.
 *
 * The direction of travel agrees: BankID has not accepted a `personalNumber` from the
 * relying party since API v6 — the personnummer comes back in the completion data.
 *
 * So `strong` maps straight through. What still stops such a document from starting is
 * the DELIVERY address (#687 item 1), which is not specific to BankID: no party this
 * connector sends carries an email, so Scrive answers
 * `invalid_invitation_delivery_info` at `basic` too. That gap is a carrier for a
 * contact, not an auth-level refusal, and refusing `strong` here never addressed it.
 */
function scriveAuthMethod(
  authLevel: 'basic' | 'strong',
  fallback: 'standard' | 'se_bankid',
): 'standard' | 'se_bankid' {
  return authLevel === 'strong' ? 'se_bankid' : fallback;
}

/** The payload half of `protocol.voided` / `protocol.signatures-cancelled` / `protocol.signatures-reminded` this connector reads. */
const signingWithdrawn = z.object({ instanceId: z.string().min(1) });

/**
 * The signing instance an event names. From its payload, or from the envelope when a delivery
 * arrives without the payload (a subject erasure empties a marked event's: absent in process, null
 * when routed): every event this connector answers is about the instance as its entity. Undefined
 * when neither names one.
 */
function signingInstanceOf(event: { payload: unknown; entity?: { entityType: string; entityId: string } }): string | undefined {
  if ((event.payload === undefined || event.payload === null) && event.entity?.entityType === 'protocol') return event.entity.entityId;
  const parsed = signingWithdrawn.safeParse(event.payload);
  return parsed.success ? parsed.data.instanceId : undefined;
}

/**
 * What one Scrive call carries of its connection's state when the platform carries it in the call
 * rather than handing the ledger beside it (#3377, D-73: control-plane-api's `withCarriedState`). Run in
 * the platform's process before the call, so it reads nothing but the call.
 *
 * - **A dispatch** (a request sent, or withdrawn) carries its signing instance's ledger row and its
 *   withdrawal mark, and writes those (and the retired row kept under the first). It names the
 *   instance as its lease, so a withdrawal never runs while its document is being sent: the late
 *   mark the live ledger is re-read for cannot appear mid-call. A payload naming no instance carries
 *   nothing and writes nothing; the call fails on the payload as it always did.
 * - **A reconcile** carries the one row it reads, writes it, and takes the same lease, so a
 *   withdrawal's settle and a reconcile's recording never write over each other.
 * - **An activity read** carries every dispatch row and writes nothing, each row without its callback
 *   token, which a read has no use for.
 */
export function scriveCallState(call: {
  role: string;
  event?: { payload: unknown; entity?: { entityType: string; entityId: string } };
  record?: string;
}): {
  keys?: string[];
  prefix?: string;
  lease?: string;
  project?(key: string, value: unknown): unknown;
} {
  if (call.role === 'activity') {
    return {
      prefix: DISPATCH_PREFIX,
      project: (_key, value) => {
        if (typeof value !== 'object' || value === null) return value;
        const { webhookToken: _token, ...row } = value as Record<string, unknown>;
        return row;
      },
    };
  }
  const instanceId =
    call.role === 'reconcile' ? call.record : call.role === 'dispatch' && call.event ? signingInstanceOf(call.event) : undefined;
  if (!instanceId) return {};
  const key = dispatchKey(instanceId);
  return call.role === 'reconcile' ? { keys: [key], lease: key } : { keys: [key, withdrawnKey(instanceId)], lease: key };
}

/**
 * Build the handler. Register it with `registerScriveConnector`, which registers it once per
 * event it answers: `protocol.signatures-requested` sends a document, and `protocol.voided` /
 * `protocol.signatures-cancelled` cancel it (#3127). One handler for all three, because a host
 * that routes deliveries to the platform runs exactly one handler per provider.
 *
 * Only sends for `method: 'scrive'` — a vertical asking for BankID through
 * another provider emits the same event, and this must not answer for it.
 */
export function scriveConnector(options: ScriveConnectorOptions): ScriveHandler {
  const dispatch = scriveDispatch(options);
  return async (ctx, event: DomainEvent) => {
    if ((WITHDRAWAL_EVENTS as readonly string[]).includes(event.type)) {
      return withdrawScriveDispatch(ctx, event, options.baseUrl);
    }
    if (event.type === SCRIVE_REMINDER_EVENT) return remindScriveDispatch(ctx, event, options.baseUrl);
    return dispatch(ctx, event);
  };
}

/**
 * What {@link scriveConnector} builds: a handler over one delivery's connection (#3377). The platform
 * opens the connection the event's tenant and vertical hold and hands it in; the handler reaches
 * nothing else.
 */
export type ScriveHandler = (ctx: ScriveDeliveryContext, event: DomainEvent) => Promise<void>;

/** The `protocol.signatures-requested` half of {@link scriveConnector}: send the document. */
function scriveDispatch(options: ScriveConnectorOptions): ScriveHandler {
  const baseUrl = options.baseUrl;
  const defaultAuthMethod = options.defaultAuthMethod ?? 'standard';

  return async (ctx, event: DomainEvent) => {
    const payload = signaturesRequested.parse(event.payload);
    const sends = await willSend(ctx.state, payload, event.occurredAt);
    if (!sends) return;
    const { key, prior } = sends;

    // Resolve every party's authentication method BEFORE the first call (#620).
    // It no longer refuses anything (#687), so nothing here can orphan a draft —
    // but the mapping stays up front, because anything that ever DOES refuse must
    // do so before `createDocument`: a throw mid-`update` leaves a draft behind at
    // the provider, and a retrying delivery leaves one per attempt.
    const authMethods = payload.parties.map((p) => scriveAuthMethod(p.authLevel, defaultAuthMethod));

    // Open every sealed contact BEFORE the first call, for the same reason the
    // auth methods are resolved here: a throw mid-`update` leaves a draft behind
    // at the provider, and a retrying delivery leaves one per attempt. This CAN
    // throw — a cell whose key has been destroyed by rotation no longer opens
    // (design/signature-contact-carrier.md D-5), and dead-lettering before any
    // document exists is the outcome to want.
    //
    // `ctx.unseal`, not a key of our own: the private half never crosses into
    // connector code, and the connection this delivery was handed is the only one
    // it could correctly be authorized as.
    const contacts: (PartyContact | undefined)[] = [];
    for (const p of payload.parties) {
      contacts.push(p.contact ? partyContact.parse(JSON.parse(await ctx.unseal(p.contact))) : undefined);
    }

    // NOBODY TO DELIVER TO — refused here, before a document exists (#852).
    //
    // README caveat 2 named this as the companion invariant a contact carrier
    // needs, and the author change is what makes it reachable: the sender party
    // never signs, so a dispatch whose signatories are all unreachable now
    // produces a document that starts, reports itself sent, and invites no one.
    // That is the worst possible outcome — an avtal frozen at the provider, a
    // ledger row saying it went out, and silence — so it is a refusal instead,
    // raised before `createDocument` so there is nothing to clean up.
    //
    // EVERY party, not just some. The old rule had one exemption — the issuing
    // party, which was the author, and an author is reached as the account rather
    // than invited. That exemption is gone with the author, so the rule is now the
    // simple one: every party signs, so every party must be reachable. Mobile
    // counts; Scrive delivers by SMS too.
    //
    // Refusing here rather than letting Scrive answer is the point. The provider's
    // version is `409 Invitation delivery for participant #2 requires valid email
    // field` — a positional index into a party list the vertical never saw, which
    // cost a production afternoon to read (#841). This names the party.
    if (payload.parties.length === 0) {
      throw new Error(
        `instance ${payload.instanceId} names no signatories — the sender does not sign, ` +
          `so this document would go out with nobody to deliver to`,
      );
    }
    const unreachable = payload.parties.filter((_, i) => !contacts[i]?.email && !contacts[i]?.mobile);
    if (unreachable.length > 0) {
      throw new Error(
        `instance ${payload.instanceId}: ${unreachable.map((p) => p.label).join(', ')} ` +
          `${unreachable.length === 1 ? 'carries' : 'carry'} no email or mobile — every party signs ` +
          `and is invited, so this document cannot be sent without one`,
      );
    }

    // #4703: a signing order is sent only when at least one party carries one, and then
    // on every signatory — a party that named none signs in step 1, the first, as the
    // issue puts it, rather than being left to whatever Scrive does with a mixed set.
    // Ties share a step and gaps are only an order, so both go through as given. With
    // none named nothing is added, and the request is what it was.
    const ordered = payload.parties.some((p) => p.signOrder !== undefined);

    const api = new ScriveApi(ctx, baseUrl);

    // The artifact — the vertical's own document when it bound one (#711),
    // otherwise the attestation sheet this connector renders itself.
    //
    // The fallback is not a lesser path, it is the honest one for a caller with
    // nothing to render: a page naming the template, the parties and the hash the
    // signature refers to. What was wrong was that it was the ONLY path. A
    // contract's obligations are not on that page, and a Swedish counterparty
    // asked to put BankID to it should refuse.
    //
    // The event names the attachment; this does not go looking for one. The
    // return path lands the sealed SIGNED copy on this same instance, so a
    // connector that searched could send a counterparty their own signed contract
    // to sign again — with an id there is nothing to pick between, and the sealed
    // copy does not exist when the binding is made.
    //
    // Read through `ctx.openAttachmentStream`, not the return path's attachment door: this
    // runs inside the scope's dispatch, and on the pure adapter that surface
    // re-enters the scope actor and wedges it (#711). On the connection, so the
    // read is authorized as the very credential this dispatch is using — the same
    // connection the document is about to be sent with.
    //
    // It needs NO grant (#726 remedy B). The authority is the delivery: this event
    // names the instance, `bindDocument` refused to bind an attachment owned by
    // anything else, and the host admits exactly the attachments of the entity its
    // own spine row names. A standing `protocol:read` would have been both wider
    // than this read (it also gates `protocol/get`, `list-templates`,
    // `list-for-entity`) and unreadable from here — which is how it came to be
    // missing on a live tenant with nothing able to say so (#841).
    // Fall back only when NOTHING was named. Once a vertical has said which bytes
    // its signatory must see, sending different paper instead is the exact failure
    // this seam exists to end — quieter than a refusal and worse, because a document
    // still goes out and a counterparty still signs. So a named-but-unreadable
    // document is a hard failure: it dead-letters, the operator sees it (a missing
    // `protocol:read` grant, a removed attachment), and because the ledger row is
    // written only after `start`, the retry that follows the fix sends the right one.
    //
    // As a stream (#2514), so a large document is never held here: it goes on to
    // `setfile` as it is read. Opened before `createDocument`, so a missing one is
    // still refused with nothing to clean up. A stream that refuses part-way (bytes
    // that do not match their record) aborts `setfile` before its closing boundary,
    // so Scrive is never handed a file from them; the draft `createDocument` made is
    // discarded (below), and no `start` or ledger row follows.
    let bound: ScriveBoundDocument | null = null;
    if (payload.documentAttachmentId) {
      bound = await ctx.openAttachmentStream(payload.documentAttachmentId);
      if (!bound) {
        throw new Error(
          `instance ${payload.instanceId} was frozen bound to attachment ` +
            `${payload.documentAttachmentId}, which this scope no longer holds — refusing to ` +
            `send an attestation sheet in place of the document the app bound`,
        );
      }
    }
    // The name a signatory reads in the invitation and the provider UI (#1926).
    // Never `v${templateVersion}`: the version is pinned by the content hash, and
    // to the person signing it is noise.
    const title = payload.title ?? payload.templateKey;
    const pdf =
      bound?.body ??
      renderPdf({
        // The title is any Unicode a vertical chose; the attestation sheet is
        // WinAnsi. A title it cannot set heads the sheet with the template key —
        // other true text, never an approximation — while the provider's title,
        // which carries Unicode, keeps the name. Rendering it anyway would throw
        // after the instance froze, and dead-letter every retry.
        title: representableInWinAnsi(title) ? title : payload.templateKey,
        lines: [
          `Instans: ${payload.instanceId}`,
          `Innehållshash (SHA-256): ${payload.contentHash}`,
          ...(payload.boundHash ? [`Dokumenthash: ${payload.boundHash}`] : []),
          '',
          'Parter:',
          ...payload.parties.map((p) => `  ${p.label} (${p.signatureKind})`),
          '',
          'Signaturen avser innehållet som identifieras av hashen ovan.',
        ],
      });
    // Scrive shows the filename nowhere a signatory reads, but it is what an
    // operator sees in the provider's archive — so carry the vertical's own.
    const filename = bound?.record.filename ?? `${payload.templateKey}.pdf`;

    // The capability token (#96): minted per dispatch, stored in the ledger row,
    // and laid into the callback URL — the URL is the only authentication a
    // Scrive callback will ever carry, so it has to be unguessable.
    const webhookToken = options.callbackUrl ? mintCallbackToken() : undefined;

    let doc: Awaited<ReturnType<ScriveApi['createDocument']>>;
    try {
      doc = await api.createDocument();
    } catch (e) {
      // Nothing read the document: let the stored object go rather than hold it behind the throw.
      if (bound) await bound.body.stream.getReader().cancel(e).catch(() => {});
      throw e;
    }
    const patch: Parameters<ScriveApi['update']>[1] = {
      title,
      ...(options.callbackUrl && webhookToken
        ? {
            callbackUrl: options.callbackUrl({
              connectionId: ctx.connection.id,
              instanceId: payload.instanceId,
              token: webhookToken,
            }),
          }
        : {}),
      // Tag the document with the instance id (verified settable). It is not yet
      // used for dedup — the list-by-tag filter needs a query syntax not settled
      // here — but it makes the eventual provider-side reconciliation that would
      // close the narrow create-then-record window (below) a filter away.
      tags: [{ name: 'substrat_instance', value: payload.instanceId }],
      parties: [
        // THE SENDER, AND NOTHING ELSE (#852).
        //
        // Scrive binds the author slot to the API ACCOUNT HOLDER and silently
        // overwrites whatever name and email the caller put on it. Measured against
        // `api-testbed.scrive.com`, not inferred: a party sent as
        // `Not The Account Holder <someone.else@example.com>` comes back as the
        // account's own name and address, with no error — and sending NO author at
        // all does not avoid it, Scrive simply claims party #1 and overwrites that.
        //
        // While the issuing party was the author, that substitution decided who
        // signs for the sender's organisation: the Scrive account owner, always,
        // whoever the vertical actually named. It also broke the return path — the
        // reconcile below refuses to attribute a signature when the provider's party
        // name disagrees with the dispatched label, and the substituted name never
        // agrees, so the issuer's signature could never be recorded at all.
        //
        // So the author is now a party of its own that does NOT sign. Scrive still
        // rewrites it to the account holder, which is correct: the account IS the
        // sender. Every party the vertical named is an ordinary signatory that keeps
        // its own identity — verified, including the case where a named signatory's
        // address happens to equal the account holder's, which stays a separate
        // signing party rather than collapsing into the author.
        {
          name: SENDER_PARTY_LABEL,
          authenticationMethodToSign: 'standard',
          isAuthor: true,
          isSignatory: false,
        },
        ...payload.parties.map(
          (p, i): ScriveParty => ({
            name: p.label,
            // #620: the REQUEST decides, then this connection's default, then
            // `standard` — resolved above, before any egress. It used to be
            // `p.kind === 'external' ? 'se_bankid' : 'standard'`: a requirement the
            // caller could neither see nor satisfy, and the reason every document
            // this connector ever sent came back a 409. `update` adds the empty
            // `personal_number` field a `se_bankid` party needs (#687).
            authenticationMethodToSign: authMethods[i]!,
            // #687: the egress slot that has been plumbed and producerless since
            // this connector was written. `ScriveParty.email` was declared, wired
            // into the fields array, and never filled by anything — which is why
            // every document started and then had nobody to deliver to, at both
            // auth levels. This is the producer.
            //
            // Undefined only for an engine that predates the carrier. The issuing
            // party is no longer an exception: it is invited like anyone else, at
            // the address the vertical gave it, because it is no longer the author.
            ...(contacts[i]?.email ? { email: contacts[i]!.email } : {}),
            ...(contacts[i]?.mobile ? { mobile: contacts[i]!.mobile } : {}),
            ...(ordered ? { signOrder: p.signOrder ?? 1 } : {}),
            isAuthor: false,
            isSignatory: true,
          }),
        ),
      ],
    };
    // The draft is this dispatch's own: a failure before `start` returns would leave it at
    // Scrive with nobody to finish it, and the retry builds a fresh one (#2589). Best-effort —
    // the failure that got us here is the one that must surface, and a draft that cannot be
    // discarded is no worse off than before.
    let started: Awaited<ReturnType<ScriveApi['start']>>;
    try {
      await api.setFile(doc.id, filename, pdf);
      await api.update(doc.id, patch);
      started = await api.start(doc.id);
    } catch (e) {
      await api
        .trash(doc.id)
        .then(() => api.delete(doc.id))
        .catch(() => {});
      throw e;
    }
    // #1927: Scrive's id per party, the one key that survives an edit at Scrive.
    // `undefined` when the answer did not carry the shape sent — the first poll then
    // pins them from `get`, so a surprise here never costs the dispatch.
    const providerPartyIds = providerPartyIdsByPosition(started.parties, true, payload.parties.length);

    // Record the dispatch so a redelivery skips it. This is the write that
    // closes the duplicate hole for the common case (a retry after a fully
    // successful dispatch).
    //
    // The residual: if this write itself fails after `start` succeeded, the
    // retry finds no state and creates a second document. Closing that fully
    // needs provider-side dedup — the `substrat_instance` tag set above, once a
    // list-by-tag query lets the connector adopt an existing document instead of
    // creating one. Left as a follow-up; a rare double is a large improvement on
    // every-retry-doubles.
    const state: ScriveDispatchState = {
      documentId: doc.id,
      instanceId: payload.instanceId,
      scopeId: ctx.scopeId,
      tenantId: ctx.connection.tenantId,
      vertical: ctx.connection.vertical,
      contentHash: payload.contentHash,
      parties: payload.parties.map((p, i) => ({
        requestId: p.requestId,
        label: p.label,
        kind: p.kind,
        ref: p.ref,
        ...(providerPartyIds ? { providerPartyId: providerPartyIds[i]! } : {}),
      })),
      senderParty: { label: SENDER_PARTY_LABEL },
      ...(bound ? { documentAttachmentId: bound.record.id } : {}),
      ...(webhookToken ? { webhookToken } : {}),
      dispatchedAt: event.occurredAt,
    };
    // The withdrawn dispatch this one replaces keeps its row under a key of its own (#3127),
    // so the activity view still shows the document that went out first and how it ended.
    if (prior) await ctx.state.put(retiredDispatchKey(prior.instanceId, prior.documentId), prior);
    await ctx.state.put(key, state);

    // A withdrawal delivered while this document was being sent found no row and left a mark
    // instead. Read it once more now the row exists, and settle the document it withdrew.
    const lateMark = (await ctx.state.get(withdrawnKey(payload.instanceId))) as
      | ScriveWithdrawnMark
      | undefined;
    if (markWithdraws(lateMark, event.occurredAt)) {
      await settleWithdrawal(ctx.state, new ScriveApi(ctx, baseUrl), key, state, {
        by: lateMark!.voidedAt !== undefined ? 'protocol.voided' : 'protocol.signatures-cancelled',
        at: lateMark!.voidedAt ?? lateMark!.cancelledAt!,
      });
    }
  };
}

/**
 * Whether a `protocol.signatures-requested` delivery sends a document, read off the ledger alone: the
 * dispatch's own first question, and the one {@link scriveDeliveryOpens} asks before the platform opens
 * anything for it, so a delivery that sends nothing reads no sealed cell (D-5). `null` when it sends
 * nothing; the row's key and the withdrawn row it replaces otherwise.
 */
async function willSend(
  ledger: Pick<ConnectionContext['state'], 'get'>,
  payload: z.infer<typeof signaturesRequested>,
  occurredAt: string,
): Promise<{ key: string; prior: ScriveDispatchState | undefined } | null> {
  if (payload.method !== 'scrive') return null; // not ours; delivered, not effected

  // Idempotency (#101 gap 3). Delivery is at-least-once, so a redelivery must
  // not create a SECOND Scrive document — duplicate legal paperwork sent to
  // real signatories. The connector cannot record "done" in the scope, because
  // it runs INSIDE the scope's dispatch and re-entering the scope actor
  // deadlocks (verified). So the dispatch ledger lives in the directory, as this
  // connection's state, which `ctx.state` reaches without touching the scope.
  const key = dispatchKey(payload.instanceId);
  const prior = (await ledger.get(key)) as ScriveDispatchState | undefined;
  if (prior && !prior.withdrawn) return null; // already dispatched — do nothing, idempotently
  // A withdrawn row is settled, not a reason to drop a NEW request set on the same
  // instance (#3127): after `cancelSignatureRequests` the vertical asks again, and that
  // request goes out as a new document. The withdrawn request itself, redelivered, does not.
  if (prior && sameRequestSet(prior, payload.parties)) return null;
  // Withdrawn before any document went out (#3127): this delivery is the retry of a request
  // the vertical has since voided or cancelled, and sending it now would invite parties to
  // sign something the instance already let go of.
  const withdrawnMark = (await ledger.get(withdrawnKey(payload.instanceId))) as ScriveWithdrawnMark | undefined;
  if (markWithdraws(withdrawnMark, occurredAt)) return null;
  return { key, prior };
}

/**
 * What the platform opens for one Scrive delivery when the call carries it rather than handing the
 * delivery's doors beside it (#3377, D-73): the sealed contacts the dispatch reads, and the attachment
 * it sends. Run in the platform's process before the call, reading the same ledger the call is handed.
 *
 * Only for a delivery that sends a document: a redelivery, a withdrawn request or another method's
 * event names nothing, so no sealed cell is opened for a dispatch that would never read it. A cell is
 * read once, at first dispatch (`docs/architecture/signature-contact-carrier.md`, D-5), and a cell whose
 * key has since been destroyed must leave a redelivery a no-op rather than a failure. A payload this
 * connector cannot read names nothing; the call fails on it as it always did.
 */
export async function scriveDeliveryOpens(
  event: { type: string; occurredAt: string; payload: unknown },
  ledger: Pick<ConnectionContext['state'], 'get'>,
): Promise<{ cells: { keyId: string; ciphertext: string }[]; attachments: string[] }> {
  const none = { cells: [], attachments: [] };
  if (event.type !== 'protocol.signatures-requested') return none;
  const parsed = signaturesRequested.safeParse(event.payload);
  if (!parsed.success || !(await willSend(ledger, parsed.data, event.occurredAt))) return none;
  return {
    cells: parsed.data.parties.flatMap((p) => (p.contact ? [{ keyId: p.contact.keyId, ciphertext: p.contact.ciphertext }] : [])),
    attachments: parsed.data.documentAttachmentId ? [parsed.data.documentAttachmentId] : [],
  };
}

/** Whether a dispatch row carries exactly the request ids this event names. */
const sameRequestSet = (
  state: ScriveDispatchState,
  parties: readonly { requestId: string }[],
): boolean => {
  const sent = new Set(state.parties.map((p) => p.requestId));
  return sent.size === parties.length && parties.every((p) => sent.has(p.requestId));
};

/**
 * The `protocol.voided` / `protocol.signatures-cancelled` half of {@link scriveConnector}
 * (#3127): the vertical took the request set out of signing, so the document sent for it is
 * cancelled at Scrive and no party can sign it any more.
 *
 * - **No Scrive connection** for the scope's vertical: nothing can have been sent from here,
 *   so there is nothing to cancel. The platform answers that one itself, since it is the one
 *   that knows: it ignores a withdrawal for a tenant with no live connection rather than
 *   failing the delivery, and only a delivery with a connection reaches this function.
 * - **A live dispatch row** for a request emitted no later than this event: cancel it — see
 *   {@link settleWithdrawal}.
 * - **Every party already recorded**: the instance was signed before it was voided. The
 *   document is closed at Scrive and there is nothing to withdraw.
 * - **Already withdrawn**: a redelivery; nothing to do.
 * - **No row, or only a row for a LATER request**: the withdrawn request had not gone out yet
 *   (its delivery failing and retrying). A mark under `withdrawnKey` stops that retry from
 *   sending it. A later request's document is never touched.
 *
 * The void `reason` is not sent to Scrive. Its cancel call takes none, and the reason is the
 * vertical's own text about its own process, which this connector has no cause to put in
 * front of the provider.
 */
async function withdrawScriveDispatch(
  ctx: ScriveDeliveryContext,
  event: DomainEvent,
  baseUrl: string,
): Promise<void> {
  // The withdrawal needs only the instance (`signingInstanceOf`). A payload that names none
  // still fails its parse here, as it always did.
  const instanceId = signingInstanceOf(event) ?? signingWithdrawn.parse(event.payload).instanceId;
  const by = event.type as ScriveWithdrawalEvent;

  const key = dispatchKey(instanceId);
  const state = (await ctx.state.get(key)) as ScriveDispatchState | undefined;
  if (state && state.dispatchedAt <= event.occurredAt) {
    if (state.withdrawn) return;
    const recorded = new Set(state.recordedRequestIds ?? []);
    if (state.parties.length > 0 && state.parties.every((p) => recorded.has(p.requestId))) return;
    await settleWithdrawal(ctx.state, new ScriveApi(ctx, baseUrl), key, state, { by, at: event.occurredAt });
    return;
  }

  const markKey = withdrawnKey(instanceId);
  const mark = ((await ctx.state.get(markKey)) as ScriveWithdrawnMark | undefined) ?? {
    instanceId,
  };
  await ctx.state.put(
    markKey,
    by === 'protocol.voided'
      ? { ...mark, voidedAt: mark.voidedAt ?? event.occurredAt }
      : {
          ...mark,
          cancelledAt:
            mark.cancelledAt !== undefined && mark.cancelledAt > event.occurredAt ? mark.cancelledAt : event.occurredAt,
        },
  );
}

/**
 * The `protocol.signatures-reminded` half of {@link scriveConnector} (#5268): remind the document's
 * unsigned signatories, once.
 *
 * Scrive's reminder takes no signatory — it goes to **every** party who has not signed — so this
 * reminds the instance's document as a whole; the event's list says whom the engine meant. Whether
 * Scrive leaves out a party whose signing-order step has not begun is not stated by its documentation.
 *
 * - **No dispatch row**, a **withdrawn** one or **every party recorded**: nothing is sent from here or
 *   nothing waits to sign, so there is nobody to remind. Delivered, and says so in the log.
 * - **Scrive answers `409`** (the document is not pending: the last party signed, or it ended, between
 *   the event and the call): a normal race, so the delivery is **settled, not failed** — retrying cannot
 *   help. The document is read back and its status written on the ledger row as `lastReminder`, which the
 *   activity view shows as "Last reminder"; that is how nobody-was-reminded is told from a reminder sent.
 * - **Any other refusal (4xx), a 5xx or a transport failure** is thrown as every call here is: the platform
 *   settles a final 4xx failed at once and retries the rest, a self-host executor retries all of them.
 * - **A retried delivery may remind twice**: a transport failure or a lost answer after Scrive queued
 *   the reminder is retried, and Scrive has no key to make the call repeat-safe.
 */
async function remindScriveDispatch(ctx: ScriveDeliveryContext, event: DomainEvent, baseUrl: string): Promise<void> {
  const { instanceId } = signingWithdrawn.parse(event.payload);
  const state = (await ctx.state.get(dispatchKey(instanceId))) as ScriveDispatchState | undefined;
  if (!state || state.withdrawn) return;
  const recorded = new Set(state.recordedRequestIds ?? []);
  if (state.parties.length > 0 && state.parties.every((p) => recorded.has(p.requestId))) return;
  const api = new ScriveApi(ctx, baseUrl);
  const key = dispatchKey(instanceId);
  /**
   * Written onto the row as it is NOW: a callback's reconcile or a withdrawal may have written it while the
   * provider was being called (the 409 is exactly when the last party has just signed), and the snapshot
   * read before the call must not erase that. A row that is gone or has moved to a newer request set is
   * not this reminder's to write.
   */
  const note = async (lastReminder: NonNullable<ScriveDispatchState['lastReminder']>): Promise<void> => {
    const fresh = (await ctx.state.get(key)) as ScriveDispatchState | undefined;
    if (!fresh || fresh.documentId !== state.documentId) return;
    await ctx.state.put(key, { ...fresh, lastReminder });
  };
  try {
    await api.remind(state.documentId);
  } catch (err) {
    // Scrive's 409 is a normal race (the last party signed between the event and the call): retrying cannot
    // help and a dead letter would alert nobody usefully. Settled at once, the reason kept on the row. Any
    // other refusal (4xx) and every 5xx or transport failure is thrown, as every call of this connector is.
    if (!(err instanceof ScriveApiError) || err.status !== 409) throw err;
    const doc = await api.get(state.documentId);
    await note({ at: event.occurredAt, outcome: 'not-pending', providerStatus: doc.status });
    return;
  }
  if (state.lastReminder) await note({ at: event.occurredAt, outcome: 'sent' });
}

/** The provider statuses a withdrawal settles on. Any other is retried. */
const SETTLED_STATUSES = new Set(['canceled', 'rejected', 'timedout', 'closed']);

/**
 * Cancel one dispatch's document at Scrive and settle its ledger row (#3127).
 *
 * Idempotent, and honest about the race with a signing party. Scrive answers `409` to a
 * cancel on a document that is no longer pending, so a 409 reads the document back:
 *
 * - `canceled`, `rejected`, `timedout`: it had ended already. Settled.
 * - `closed`: every party signed at Scrive before the cancel landed. Scrive holds a signed
 *   agreement the instance refused, so each request the instance did not record goes into
 *   `needsAttention`, where the activity view shows it, rather than into a swallowed error.
 * - anything else (still `pending` after a 409): thrown, so the delivery retries.
 *
 * The row is re-read before it is written: a reconcile may have recorded a signature since
 * the caller read it, and its write must not be lost.
 */
async function settleWithdrawal(
  ledger: ConnectionContext['state'],
  api: ScriveApi,
  key: string,
  state: ScriveDispatchState,
  withdrawal: { by: ScriveWithdrawalEvent; at: string },
): Promise<void> {
  let providerStatus = 'canceled';
  let doc: ScriveDocument | undefined;
  try {
    await api.cancel(state.documentId);
  } catch (err) {
    if (!(err instanceof ScriveApiError) || err.status !== 409) throw err;
    doc = await api.get(state.documentId);
    providerStatus = doc.status;
  }
  if (!SETTLED_STATUSES.has(providerStatus)) {
    throw new Error(
      `scrive refused to cancel document ${state.documentId} and reports it ${providerStatus} — ` +
        `retrying until it is cancelled or ends`,
    );
  }

  const fresh = ((await ledger.get(key)) as ScriveDispatchState | undefined) ?? state;
  if (fresh.documentId !== state.documentId) return; // the row moved on to a newer request set
  const recorded = new Set(fresh.recordedRequestIds ?? []);
  const attention = [...(fresh.needsAttention ?? [])];
  if (doc && providerStatus === 'closed') {
    const offset = fresh.senderParty ? 1 : 0;
    for (const [i, party] of fresh.parties.entries()) {
      if (recorded.has(party.requestId) || attention.some((a) => a.requestId === party.requestId)) continue;
      const providerParty =
        party.providerPartyId !== undefined
          ? doc.parties.find((p) => p.id === party.providerPartyId)
          : doc.parties[i + offset];
      attention.push({
        requestId: party.requestId,
        // Closed means every signatory signed; the provider's own time when the party is found.
        signedAt: providerParty?.sign_time ?? doc.mtime ?? withdrawal.at,
        reason: SIGNED_AFTER_WITHDRAWAL,
      });
    }
  }
  const { needsAttention: _previous, ...rest } = fresh;
  await ledger.put(key, {
    ...rest,
    ...(attention.length ? { needsAttention: attention } : {}),
    withdrawn: { at: withdrawal.at, by: withdrawal.by, providerStatus },
  } satisfies ScriveDispatchState);
}

/** Every event this connector answers: the request it sends, the two withdrawals (#3127) and the reminder (#5268). */
export const SCRIVE_EVENTS = ['protocol.signatures-requested', ...WITHDRAWAL_EVENTS, SCRIVE_REMINDER_EVENT] as const;

/**
 * The withdrawals. A tenant with no live Scrive connection has sent nothing to withdraw, so whoever
 * runs the handler ignores these when it finds no connection, rather than failing the delivery.
 */
export const SCRIVE_WITHDRAWAL_EVENTS: readonly ScriveWithdrawalEvent[] = WITHDRAWAL_EVENTS;

/** The events a tenant with no live Scrive connection ignores: the withdrawals and the reminder, which have nothing to act on there. */
export const SCRIVE_QUIET_EVENTS: readonly string[] = [...WITHDRAWAL_EVENTS, SCRIVE_REMINDER_EVENT];

/**
 * One registration per event (#3127). A host registration takes one event type, so the
 * withdrawals ride ids of their own (`<id>.protocol.voided`, …) and name the SAME provider as the
 * sending registration, so a host that routes deliveries to the platform sends all three to the
 * one `connector:<provider>` handler.
 */
export function scriveRegistrations(id = 'scrive'): { id: string; eventType: string; provider: string }[] {
  return SCRIVE_EVENTS.map((eventType) => ({
    id: eventType === 'protocol.signatures-requested' ? id : `${id}.${eventType}`,
    eventType,
    provider: id,
  }));
}

/**
 * The retry policy every registration shares. `maxAttempts` is deliberately higher than the
 * executor default: a provider being briefly unreachable is ordinary, and giving up on a signature
 * request after five tries would be giving up on a contract.
 */
export const SCRIVE_RETRY: ConnectorOptions = {
  maxAttempts: 8,
  baseDelayMs: 5_000,
  maxDelayMs: 900_000,
  timeoutMs: 30_000,
};

/**
 * The connector as a host that RUNS it registers it (a node self-host): its registrations, retry
 * policy, the events a tenant without a connection ignores, and the handler. Plain data, handed to
 * the platform's adapter (`registerFirstPartyConnector` in `@substrat-run/control-plane-api`), which
 * opens each delivery's connection and hands it in, so this package is never handed the host.
 *
 * `id` renames the registrations only: the credential is always opened as `scrive`, so a second id
 * (`scrive-eu`) sends with the same connection its documents are read back with.
 */
export function scriveRegistration(options: ScriveConnectorOptions & { id?: string; retry?: ConnectorOptions }): {
  provider: 'scrive';
  registrations: { id: string; eventType: string; provider: string }[];
  retry: ConnectorOptions;
  quietWithout: readonly string[];
  handler: ScriveHandler;
} {
  return {
    provider: 'scrive',
    registrations: scriveRegistrations(options.id),
    retry: { ...SCRIVE_RETRY, ...options.retry },
    quietWithout: SCRIVE_QUIET_EVENTS,
    handler: scriveConnector(options),
  };
}

/**
 * The one verb of a host this connector's routing declaration uses. Structural, so the connector
 * names no host type: a scope host's `registerConnector` is one.
 */
export interface ScriveRoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: ConnectorOptions): void;
}

/**
 * Register the connector for ROUTING ONLY — a CP-less host that will never run the
 * handler (`demos/meridian/src/worker.ts`).
 *
 * A dispatch vertical registers so its host knows which events are connector
 * deliveries: the drain then routes each one onto the platform-requests surface as a
 * `connector:scrive` intent, and the control plane — which holds the directory, the
 * sealed credential and the egress — is what dispatches it.
 *
 * A host that RUNS the handler itself (a node self-host) registers {@link scriveConnector}
 * through its platform's adapter, which opens the delivery's connection and hands it in
 * (`registerFirstPartyConnector` in `@substrat-run/control-plane-api`): the connector is never
 * handed the host (#3377).
 */
export function declareScriveConnector(
  host: ScriveRoutingHost,
  options: { id?: string; retry?: ConnectorOptions } = {},
): void {
  for (const r of scriveRegistrations(options.id)) {
    host.registerConnector(
      r.id,
      r.eventType,
      async () => {
        throw new Error(
          'scrive: this host registered the connector for routing only — the dispatching host runs it',
        );
      },
      { ...SCRIVE_RETRY, ...options.retry, ...(r.id === r.provider ? {} : { provider: options.retry?.provider ?? r.provider }) },
    );
  }
}

/** The outcome of reconciling one dispatched instance against the provider. */
export interface ScriveReconcileResult {
  /** The provider document reconciled. */
  documentId: string;
  /** Scrive's current document status (`pending`, `closed`, `rejected`, …). */
  documentStatus: string;
  /** Requests recorded as signed on THIS run (empty if nothing new completed). */
  recorded: { requestId: string; signedAt: string }[];
  /** Parties the provider reports as signed that the driver could not record, and why. */
  skipped: { requestId: string; reason: string }[];
  /**
   * What a person has to look at, as this run left it in the ledger (#1927) — every
   * signed-but-unrecorded party in `skipped`, plus a pinned party the provider no
   * longer shows. Empty when nothing is wrong.
   */
  needsAttention: ScriveAttention[];
  /** True once every party in the set has been recorded into the scope. */
  complete: boolean;
  /**
   * The sealed signed PDF's fate this run (#476 step 2): `{ attachmentId }` when it was
   * fetched and landed, `{ skipped }` with a reason when the document is not yet closed,
   * already landed, or the store was unreachable (retried next poll). Absent when the
   * document never reached completion.
   */
  sealedDocument?: { attachmentId: string } | { skipped: string };
}

/**
 * The RETURN path (#97): read the provider's state for one dispatched instance
 * and record any completed signatures back into the scope.
 *
 * This is the half the connector could not do until #97 landed. A provider's
 * signature has to be written onto the protocol instance in the SCOPE, and a
 * connector is not a `PrincipalId`, so `getScope` could not let it in. #97 gives
 * the door a connection can walk through — `getConnectorScope(connectionId,
 * scopeId)` returns a stub whose authority is the connection itself, and what it
 * may do is an ordinary permission check against `connection:<id>` grants. So
 * this records a signature by invoking `protocol/record-signature` on that stub;
 * it works iff the connection was granted `protocol:record-signature`
 * (`grantToConnection`), which appears in the permission diff like any grant.
 *
 * **Why a top-level function and not the dispatch handler.** A connector runs
 * INSIDE the scope's dispatch, and re-entering the scope actor from there
 * deadlocks (the reason dispatch idempotency lives in the directory, not the
 * scope). Recording runs as its own top-level operation, outside any dispatch —
 * which is exactly what a poll driver or a callback ingress is. Neither exists
 * yet (nothing schedules this — issue #96); this is the reconcile step both will
 * call, made correct and testable now, invoked by hand or by a test until a
 * scheduler lands.
 *
 * Idempotent by construction: signed requests are remembered in the ledger, so a
 * re-poll of a half-signed set records only what is newly done, and re-polling a
 * fully-signed set records nothing.
 *
 * Handed one connection's door (#3377), never the host and never an opener: its ledger, and the
 * platform's `reconcile` call. The platform opens the connection where the row says and calls this
 * connector's `reconcile` role ({@link reconcileScriveRecord}) with the credential in the call and the
 * row's one scope's doors beside it, so every request to Scrive goes through the call's recorded
 * `fetch`.
 */
export async function reconcileScriveDispatch(door: ScriveReturnDoor, instanceId: string): Promise<ScriveReconcileResult> {
  const state = (await door.state.get(dispatchKey(instanceId))) as ScriveDispatchState | undefined;
  if (!state) {
    throw new Error(
      `no scrive dispatch recorded for instance ${instanceId} on connection ${door.connectionId} — ` +
        `nothing to reconcile`,
    );
  }
  return door.reconcile(returnTargetOf(state));
}

/** Where a ledger row lands: what the platform opens a `reconcile` call for. */
const returnTargetOf = (state: ScriveDispatchState): ScriveReturnTarget => ({
  record: state.instanceId,
  tenantId: state.tenantId,
  vertical: state.vertical,
  scopeId: state.scopeId,
});

/**
 * One `reconcile` call (#3377): the body of the return path, run inside the call with the connection the
 * platform opened and the doors of the one scope it was opened for. Served by {@link runScriveCall}.
 *
 * Refuses a row that is gone, or that names another scope than the call's, before Scrive is asked: the
 * call was opened for where the row said, and a row that moved since is the next call's to read.
 */
export async function reconcileScriveRecord(
  ctx: ScriveReturnContext,
  instanceId: string,
  options: {
    baseUrl: string;
    /**
     * Keep a sealed file held as too large held while the document's `mtime` is unchanged, instead of
     * fetching again. Off by default: an explicit reconcile or a callback is somebody asking, and
     * retries. A passive caller turns it on; the sweep does not need to, since it only reconciles rows still short of a signature, which attempt no sealed file.
     */
    honourHeld?: boolean;
  },
): Promise<ScriveReconcileResult> {
  const key = dispatchKey(instanceId);
  const state = (await ctx.state.get(key)) as ScriveDispatchState | undefined;
  if (!state) {
    throw new ConnectorRefusal(
      `no scrive dispatch recorded for instance ${instanceId} on connection ${ctx.connection.id} — ` +
        `nothing to reconcile`,
    );
  }
  if (state.scopeId !== ctx.scopeId) {
    throw new ConnectorRefusal(
      `the scrive dispatch of instance ${instanceId} was sent from scope ${state.scopeId}, and this call was opened for scope ${ctx.scopeId}`,
    );
  }

  // Read the provider's truth. A callback would only be a hint to do exactly
  // this; the fact is `documents/{id}/get`.
  const api = new ScriveApi(ctx, options.baseUrl);
  const doc = await api.get(state.documentId);

  // The connection acting as itself (#97), in the one scope this call was opened for. Refuses a
  // scope in another tenant or running another vertical by construction, and every write below is
  // gated on the connection's own `protocol:record-signature` grant.
  const scope = await ctx.scope();

  const recorded: { requestId: string; signedAt: string }[] = [];
  const skipped: { requestId: string; reason: string }[] = [];
  const needsAttention: ScriveAttention[] = [];
  const done = new Set(state.recordedRequestIds ?? []);
  const unrecorded = (requestId: string, signedAt: string | null, reason: string): void => {
    if (signedAt) skipped.push({ requestId, reason });
    needsAttention.push({ requestId, signedAt, reason });
  };

  // Party 0 is the sender when this dispatch sent one (#852) — it does not sign and
  // carries no request, so the substrat signatories start one later. Absent on state
  // written by the previous version, where the issuing party WAS provider party 0.
  const partyOffset = state.senderParty ? 1 : 0;

  // #1927: pin Scrive's party ids on a dispatch that has none yet — every dispatch
  // made before the ledger kept them. Only when the document still has exactly the
  // shape that was sent (see `providerPartyIdsByPosition`) AND the names bear position
  // out (`namesSupportPosition`); from then on this row matches on the id and an edit
  // at Scrive cannot unhook a party from its request.
  let parties = state.parties;
  let pinned = false;
  if (parties.some((p) => p.providerPartyId === undefined)) {
    const ids = providerPartyIdsByPosition(doc.parties, partyOffset === 1, parties.length);
    const labels = parties.map((p) => p.label);
    if (ids && namesSupportPosition(doc.parties, partyOffset, labels)) {
      parties = parties.map((p, i) => (p.providerPartyId ? p : { ...p, providerPartyId: ids[i]! }));
      pinned = true;
    }
  }

  const { contentHash, documentId } = state;
  const record = async (
    party: ScriveDispatchState['parties'][number],
    ref: string,
    signedAt: string,
  ): Promise<void> => {
    try {
      await scope.invoke('protocol/record-signature', {
        requestId: party.requestId,
        signatory: { kind: party.kind, ref, label: party.label },
        signedAt,
        // Reported verbatim; `recordSignature` checks it against the re-derived
        // frozen hash and fails closed on disagreement.
        contentHash,
        // Where the proof lives at the provider — the sealed document.
        evidenceRef: `scrive:document:${documentId}`,
      });
      recorded.push({ requestId: party.requestId, signedAt });
      done.add(party.requestId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // A request the engine CANCELLED (#3127) is the opposite of done: the vertical voided the
      // instance or withdrew its requests, and this party signed at Scrive anyway. Counting it
      // recorded is how the ledger came to say "signed" over a refused signature. It goes to a
      // person instead.
      //
      // Read off the engine's own refusal text (`signature request is already cancelled: …`).
      // The conflict's structured extensions carry only `reason: 'request_resolved'`, which a
      // signed request shares, and the contracts' conflict shape keeps no other field.
      if (/\balready cancelled\b/i.test(msg)) {
        unrecorded(party.requestId, signedAt, SIGNED_AFTER_WITHDRAWAL);
        return;
      }
      // A request already signed (a racing poll, or a redelivery) is not an
      // error to this driver — the signature is on the instance, which is the
      // goal. Anything else is real and propagates.
      if (/already/i.test(msg)) {
        done.add(party.requestId);
        return;
      }
      throw err;
    }
  };

  for (const [i, party] of parties.entries()) {
    if (done.has(party.requestId)) continue; // recorded on an earlier poll

    // Matched on Scrive's party id whenever the row has one — position, name and
    // address all ignored, because every one of them can move at the provider.
    if (party.providerPartyId !== undefined) {
      const providerParty = doc.parties.find((p) => p.id === party.providerPartyId);
      if (!providerParty) {
        unrecorded(
          party.requestId,
          null,
          `provider party ${party.providerPartyId} is no longer on document ${state.documentId}`,
        );
        continue;
      }
      if (!providerParty.sign_time) continue; // not signed yet
      // Withdrawn (#3127): the engine has cancelled every outstanding request, so there is
      // nothing to record, only something for a person to see.
      if (state.withdrawn) {
        unrecorded(party.requestId, providerParty.sign_time, SIGNED_AFTER_WITHDRAWAL);
        continue;
      }
      if (!party.ref) {
        unrecorded(party.requestId, providerParty.sign_time, NO_REF);
        continue;
      }
      await record(party, party.ref, providerParty.sign_time);
      continue;
    }

    // No id, and nothing was pinned: the document no longer has the dispatched shape,
    // or its names do not bear position out. Position is the only key left, so the
    // slot's name must BE the label and no other signing party may carry it. A party
    // showing no name is not evidence either way, so it is refused like a mismatch.
    // A refusal is never silent: the party lands in `needsAttention`, where the
    // activity view shows it.
    const providerParty = doc.parties[i + partyOffset];
    const signedAt = providerParty?.sign_time ?? null;
    if (!signedAt) continue; // not signed yet
    if (state.withdrawn) {
      unrecorded(party.requestId, signedAt, SIGNED_AFTER_WITHDRAWAL);
      continue;
    }
    const providerName = providerNameOf(providerParty);
    const elsewhere = doc.parties.filter(
      (p) => p !== providerParty && p.is_signatory !== false && providerNameOf(p) === party.label,
    );
    if (providerName !== party.label || elsewhere.length > 0) {
      unrecorded(
        party.requestId,
        signedAt,
        providerName !== party.label
          ? `provider party ${i + partyOffset} is ${providerName === undefined ? 'unnamed' : `'${providerName}'`}, ` +
              `dispatch expected '${party.label}', and nothing else ties it to this request — refusing to attribute`
          : `provider party ${i + partyOffset} is '${party.label}', but so is another signing party, and ` +
              `nothing else tells them apart — refusing to attribute`,
      );
      continue;
    }
    if (!party.ref) {
      unrecorded(party.requestId, signedAt, NO_REF);
      continue;
    }
    await record(party, party.ref, signedAt);
  }

  const complete = parties.every((p) => done.has(p.requestId));

  // The sealed document (#476 step 2). Once the provider closes the document and every
  // party is recorded in the scope, the signing evidence exists only at Scrive — pull the
  // sealed PDF once and land it as an attachment on the protocol instance, keyed to the
  // `protocol` attachment target the engine declares. The connection lands it as ITSELF
  // (its attachment door gates on its `protocol:attach` grant), so the row and the
  // object are born together inside the scope. Attempted after signatures are recorded and
  // never allowed to undo them: a failure here (store not provisioned yet, transient
  // egress) is reported and retried next poll, not thrown.
  let sealedDocument: ScriveReconcileResult['sealedDocument'];
  let sealedAttachmentId = state.sealedAttachmentId;
  let sealedHeld = state.sealedHeld;
  // A file held as too large is not fetched again by a passive pass until the provider says the document
  // changed; an explicit reconcile or a callback retries it.
  const heldStill = options.honourHeld === true && sealedHeld !== undefined && sealedHeld.mtime === doc.mtime;
  if (state.withdrawn && !sealedAttachmentId) {
    // A document the vertical withdrew is no agreement of the instance's (#3127): its sealed
    // copy must never land on the instance as the customer-facing proof of a signature.
    if (doc.status === 'closed') {
      sealedDocument = { skipped: 'the request was withdrawn in the scope; the sealed copy is not stored' };
    }
  } else if (doc.status === 'closed' && complete && !sealedAttachmentId && heldStill) {
    sealedDocument = { skipped: sealedHeld!.reason };
  } else if (doc.status === 'closed' && complete && !sealedAttachmentId) {
    sealedHeld = undefined;
    try {
      const bytes = await api.getMainFile(state.documentId);
      const attachments = await ctx.attachments();
      const record = await attachments.upload({
        entity: { entityType: 'protocol', entityId: state.instanceId },
        filename: `signed-${state.documentId}.pdf`,
        contentType: 'application/pdf',
        // The signed contract is the customer-facing proof of the signature.
        visibility: 'customer',
        // A sealed PDF over the buffered bound goes by the streamed route (#2538).
        body: connectorUploadBody(bytes),
      });
      sealedAttachmentId = record.id;
      sealedDocument = { attachmentId: record.id };
    } catch (err) {
      sealedDocument = { skipped: err instanceof Error ? err.message : String(err) };
      // Too large is a fact about the file, so it is remembered; any other failure is retried next poll.
      if (err instanceof ScriveFileTooLargeError) {
        sealedHeld = { reason: err.message, ...(doc.mtime !== undefined ? { mtime: doc.mtime } : {}) };
      }
    }
  } else if (sealedAttachmentId) {
    sealedHeld = undefined;
    sealedDocument = { skipped: 'already landed' };
  } else if (doc.status === 'closed' && !complete) {
    sealedDocument = { skipped: 'document closed but not every party is recorded yet' };
  }

  // Remember what is recorded — and whether the sealed PDF landed — so a re-poll skips both
  // without leaning on `recordSignature` throwing. Same row as the dispatch ledger, so the
  // dispatch idempotency guard still finds it.
  // Also written when ids were pinned or what needs attention changed — both are
  // things a later poll and the activity view read — and when a racing record was
  // found already done, which used to be re-learned on every poll.
  const attentionChanged =
    JSON.stringify(needsAttention) !== JSON.stringify(state.needsAttention ?? []);
  const changed =
    recorded.length ||
    pinned ||
    attentionChanged ||
    done.size !== (state.recordedRequestIds?.length ?? 0) ||
    sealedAttachmentId !== state.sealedAttachmentId ||
    JSON.stringify(sealedHeld) !== JSON.stringify(state.sealedHeld);
  // A withdrawal (#3127) runs in a delivery, not here, and may have settled this row while the
  // provider was being read. Its mark is kept rather than written over, and a row that has since
  // moved on to a newer request set is not this reconcile's to write.
  const latest = changed
    ? ((await ctx.state.get(key)) as ScriveDispatchState | undefined)
    : undefined;
  if (changed && (!latest || latest.documentId === state.documentId)) {
    const withdrawn = state.withdrawn ?? latest?.withdrawn;
    // A reminder's note (#5268) written while the provider was being read is the newer one.
    const lastReminder = latest?.lastReminder ?? state.lastReminder;
    const { needsAttention: _previous, sealedHeld: _held, withdrawn: _withdrawn, lastReminder: _note, ...rest } = state;
    await ctx.state.put(key, {
      ...rest,
      ...(withdrawn ? { withdrawn } : {}),
      ...(lastReminder ? { lastReminder } : {}),
      parties,
      recordedRequestIds: [...done],
      ...(needsAttention.length ? { needsAttention } : {}),
      ...(sealedAttachmentId ? { sealedAttachmentId } : {}),
      ...(sealedHeld ? { sealedHeld } : {}),
    } satisfies ScriveDispatchState);
  }

  return {
    documentId: state.documentId,
    documentStatus: doc.status,
    recorded,
    skipped,
    needsAttention,
    complete,
    ...(sealedDocument ? { sealedDocument } : {}),
  };
}

/** Why a signed party with no signatory `ref` cannot be recorded. */
const NO_REF =
  // The request named no signatory up front and the connector does not extract the
  // signer's identity from the provider (personnummer is direct PII we deliberately
  // never persist), so there is no `ref` to attribute to.
  'provider reports a signature but the request named no signatory ref to attribute it to';

/**
 * **Probe** the credential (#605): one cheap authenticated read, answering whether
 * Scrive accepts these keys and whose account they act as.
 *
 * Why this exists. A connection's health (§3.7) is written by whatever call happened
 * last, so a freshly connected credential carries no health at all until the first real
 * dispatch — which for this connector means a legal document going out to real
 * signatories. Verifying at connect time is the difference between finding a typo now
 * and finding it in a failed signing request days later.
 *
 * A rejected credential is a RESULT, not an exception: `{ ok: false, error }` carries
 * the provider's own words, and "This feature is disabled" reading differently from
 * "No valid access credentials were provided" is the entire point. Failures that are
 * not the provider's answer — no live connection, a secret that cannot be unsealed —
 * are the platform's, which opens the connection before this runs, and fail there,
 * because they must not read as a bad key.
 *
 * Handed the connection the platform opened (#3377): its credential and the `fetch`
 * the platform records against it, so a probe also refreshes `lastOkAt` / `lastError` —
 * verifying is itself a use.
 */
export async function probeScriveConnection(
  ctx: ScriveApiConnection,
  options: { baseUrl: string; timeoutMs?: number },
): Promise<ConnectionProbe> {
  return probeWith({ secret: ctx.secret, fetch: deadlineFetch(ctx.fetch, options.timeoutMs ?? 15_000) }, options.baseUrl);
}

/**
 * **Probe a credential that is not stored yet** (#605) — the connect-time check.
 *
 * The gap this closes: connecting used to mean *storing*. The row was written, the UI
 * said "Connected", and the first evidence that Scrive disagreed arrived on the next
 * dispatch or sweep — by which point a signature request had already failed. Worse for a
 * ROTATION, where writing first replaces a working credential with a broken one.
 *
 * So this takes the candidate secret directly, touches no connection and no store, and
 * lets the caller decide before anything is written. It records no health for the same
 * reason: there may be no connection to record it against, and a candidate's failure is
 * not a fact about the live connection.
 *
 * `refused` on the result is what makes the answer actionable — see the field's own note:
 * a 401/403 is grounds to reject the connect, an unreachable provider is not.
 */
export async function probeScriveSecret(
  secret: Record<string, string>,
  options: { fetch: FetchLike; baseUrl: string; timeoutMs?: number },
): Promise<ConnectionProbe> {
  const parsed = scriveSecret.safeParse(secret);
  if (!parsed.success) {
    // A malformed credential IS a refusal — the provider would reject it, and there is
    // no point spending a round trip to hear so.
    return {
      ok: false,
      refused: true,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: `incomplete Scrive credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    };
  }
  // No connection exists yet, so only the credential and a bounded fetch: nothing is recorded.
  return probeWith({ secret: parsed.data, fetch: deadlineFetch(options.fetch, options.timeoutMs ?? 15_000) }, options.baseUrl);
}

/** The shared probe body: one `getprofile`, mapped to the platform's declared shape. */
async function probeWith(conn: ScriveApiConnection, baseUrl: string): Promise<ConnectionProbe> {
  const api = new ScriveApi(conn, baseUrl);
  // WHICH Scrive this is, on every answer — and especially on a failure. A production
  // credential sent to the testbed comes back 401, identical to a mistyped key, so a
  // probe that does not name the environment sends an operator to check the wrong thing.
  // (It happened: the deployed control plane ran with no SCRIVE_BASE_URL and silently
  // fell through to the connector's testbed default.)
  const environment = { label: 'Environment', value: describeEnvironment(baseUrl) };
  let profile;
  try {
    profile = await api.getProfile();
  } catch (err) {
    return {
      ok: false,
      // Only the provider saying "not with these credentials" counts. A timeout or a
      // 5xx says nothing about the credential, and treating it as a refusal would make
      // a Scrive outage look like every tenant's keys going bad at once.
      refused: err instanceof ScriveApiError && err.refused,
      accountRef: null,
      accountLabel: null,
      facts: [environment],
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const person = [profile.fstname, profile.sndname].filter((s) => s !== '').join(' ');
  const company = profile.company?.companyname ?? '';
  return {
    ok: true,
    refused: false,
    // What `externalAccountRef` means for this provider — so a console can say "these
    // keys are for a different Scrive company than the one you connected".
    accountRef: profile.company?.companyid ?? null,
    accountLabel: company !== '' ? `${company}${profile.email ? ` (${profile.email})` : ''}` : (profile.email || null),
    facts: [
      environment,
      ...(company !== '' ? [{ label: 'Company', value: company }] : []),
      ...(person !== '' || profile.email
        ? [{ label: 'API user', value: person !== '' ? `${person}${profile.email ? ` <${profile.email}>` : ''}` : profile.email }]
        : []),
      ...(profile.role ? [{ label: 'Role', value: profile.role.replace(/^role_/, '').replace(/_/g, ' ') }] : []),
    ],
    error: null,
  };
}

/**
 * Name the provider environment a base URL points at — 'production (scrive.com)',
 * 'testbed (api-testbed.scrive.com)', or the bare host for anything else (a mock, a
 * self-hosted proxy). Reported by every probe, because "which Scrive did you ask?" is
 * the question a 401 leaves an operator with, and guessing it wrong costs an afternoon.
 */
function describeEnvironment(baseUrl: string): string {
  const host = baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (host === 'scrive.com' || host === 'www.scrive.com') return `production (${host})`;
  if (host.includes('testbed')) return `testbed (${host})`;
  return host;
}

/** Provider status → the word an operator reads. Unknown values pass through verbatim. */
const DOCUMENT_STATUS: Record<string, string> = {
  preparation: 'draft at provider',
  pending: 'awaiting signatures',
  closed: 'signed',
  canceled: 'cancelled',
  timedout: 'timed out',
  rejected: 'rejected',
};

/** An ISO instant, or null — a projector must never fail a read over a stray timestamp. */
/**
 * Clip a string to a `connectionFact` limit (label 80, value 400). The activity route
 * parses this projection against that contract, so one over-long value — a party name
 * as the vertical or the provider spelled it — would fail the whole read instead of
 * showing the row.
 */
const clip = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, max - 1)}…`;

const asInstant = (value: string | undefined): Instant | null => {
  const parsed = instant.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/**
 * **What this connection has done** (#605) — the dispatch ledger, projected into the
 * platform's declared activity shape.
 *
 * The ledger is the only durable record that an outbound call ever happened: the audit
 * log deliberately holds none (`openConnection` is unaudited — one row per outbound HTTP
 * call would drown the log that matters) and health keeps exactly one line. So this is
 * the read that answers "has anything gone out, and what happened to it".
 *
 * **The projection is the redaction.** A ledger row carries the callback capability
 * token — the entire authentication of the webhook door — so the row must never be
 * served raw. Mapping it here, field by field into a declared shape, is what makes
 * that structural rather than something a route has to remember.
 *
 * `live` joins the provider's CURRENT status onto each row with ONE `documents/list`
 * call. A provider failure degrades to the ledger's own view (`live: false`) rather
 * than failing the read: a console that can't reach Scrive should still show what was
 * sent. The flag travels in the result precisely so the UI never presents a stale
 * ledger status as the provider's truth.
 *
 * Handed one connection's inspection (#3377): its ledger is `ctx.state`. A read that asks the
 * provider is the contract's `activity` call, and the live join reads through the connection that
 * call carries (`ctx.connection`); a read handed none degrades to the ledger, as a provider failure
 * does.
 */
export async function scriveConnectionActivity(
  ctx: ScriveInspection,
  options: {
    baseUrl: string;
    timeoutMs?: number;
    live?: boolean;
    /** `provider` lists Scrive's own archive instead; see {@link scriveProviderDocuments}. */
    source?: ConnectionActivitySource;
  },
): Promise<ConnectionActivity> {
  if (options.source === 'provider') return scriveProviderDocuments(ctx, options);
  const rows = await ctx.state.list(DISPATCH_PREFIX);

  // The live join: one bounded page, keyed by document id. Best-effort by design.
  let provider: Map<string, { title: string; status: string; mtime?: string }> | undefined;
  // A read handed no connection (the platform could not open it) degrades exactly as a provider failure does.
  if (options.live && ctx.connection) {
    try {
      const conn = ctx.connection;
      const api = new ScriveApi({ secret: conn.secret, fetch: deadlineFetch(conn.fetch, options.timeoutMs ?? 15_000) }, options.baseUrl);
      const list = await api.listDocuments({ max: 100 });
      provider = new Map(
        list.documents.map((d) => [d.id, { title: d.title, status: d.status, mtime: d.mtime }]),
      );
    } catch {
      provider = undefined; // degraded to the ledger's view; reported as `live: false`
    }
  }

  const entries = rows.map(({ key, value }) => {
    const state = value as ScriveDispatchState;
    const done = new Set(state.recordedRequestIds ?? []);
    const signed = state.parties.filter((p) => done.has(p.requestId)).length;
    const live = provider?.get(state.documentId);
    // #1927: what the last poll could not record. It outranks every other status —
    // a signature the provider holds and the instance does not is the one thing on
    // this row that needs a person, and it used to be visible nowhere.
    const attention = new Map((state.needsAttention ?? []).map((a) => [a.requestId, a]));

    // Ledger-derived status, used when there is no live read. It says what the PLATFORM
    // knows — signatures recorded, sealed copy stored — never what the provider has
    // since done, which is exactly the distinction `live` exists to keep honest.
    const ledgerStatus =
      state.sealedAttachmentId !== undefined
        ? 'signed — sealed copy stored'
        : state.parties.length > 0 && signed === state.parties.length
          ? 'signed'
          : signed > 0
            ? `partly signed (${signed}/${state.parties.length})`
            : 'sent for signature';

    return {
      key,
      title: live?.title && live.title !== '' ? live.title : `Signature request ${state.instanceId}`,
      reference: state.documentId,
      status:
        attention.size > 0
          ? `needs attention — ${attention.size} ${attention.size === 1 ? 'party' : 'parties'} not recorded`
          : state.withdrawn
            ? // #3127: withdrawn outranks the provider's word. Scrive's `closed` reads "signed",
              // which for a withdrawn request is the opposite of what the instance holds.
              `withdrawn — ${state.withdrawn.by === 'protocol.voided' ? 'protocol voided' : 'signature requests cancelled'}`
            : live
              ? (DOCUMENT_STATUS[live.status] ?? live.status)
              : ledgerStatus,
      at: asInstant(state.dispatchedAt),
      facts: [
        ...state.parties.slice(0, 24).map((p) => ({
          label: clip(p.label, 80),
          value: done.has(p.requestId)
            ? 'signature recorded'
            : attention.has(p.requestId)
              ? clip(
                  `${attention.get(p.requestId)!.signedAt ? 'signed at Scrive, not recorded' : 'not found at Scrive'}: ${attention.get(p.requestId)!.reason}`,
                  400,
                )
              : 'awaiting signature',
        })),
        { label: 'Content hash', value: state.contentHash },
        ...(state.lastReminder
          ? [{
              label: 'Last reminder',
              value:
                state.lastReminder.outcome === 'sent'
                  ? 'sent'
                  : `not sent — the document was ${state.lastReminder.providerStatus ?? 'no longer pending'} at Scrive`,
            }]
          : []),
        // #711: which paper went out. Worth a line of its own precisely because the
        // fallback is silent otherwise — a tenant whose vertical stopped binding a
        // document would keep sending attestation sheets and nothing would say so.
        {
          label: 'Document sent',
          value: state.documentAttachmentId
            ? 'the app’s own document'
            : 'attestation sheet (no document was bound)',
        },
        ...(state.withdrawn
          ? [
              {
                label: 'At Scrive',
                value:
                  state.withdrawn.providerStatus === 'canceled'
                    ? 'document cancelled'
                    : `document was already ${DOCUMENT_STATUS[state.withdrawn.providerStatus] ?? state.withdrawn.providerStatus} when it was withdrawn`,
              },
            ]
          : []),
        ...(state.sealedAttachmentId ? [{ label: 'Sealed copy', value: 'stored on the instance' }] : []),
        ...(state.sealedHeld && !state.sealedAttachmentId ? [{ label: 'Sealed copy', value: `not stored: ${state.sealedHeld.reason}` }] : []),
        ...(live?.mtime ? [{ label: 'Provider last change', value: live.mtime }] : []),
      ],
    };
  });

  // Newest first — a console reads the last thing that happened, not the first.
  entries.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  return { source: 'ledger', entries, live: provider !== undefined };
}

/**
 * **The provider's own archive** (#605) — `documents/list`, straight through.
 *
 * A different question from the ledger, and worth asking separately: this shows every
 * document in the Scrive account, including ones nobody here created (someone working in
 * Scrive's own UI) and ones sent before this connection existed. The ledger cannot show
 * those, and this cannot show a dispatch the platform recorded but Scrive never received.
 * Two views, both true, neither a superset — which is why `source` travels in the answer.
 *
 * Rows the platform DID send are marked as such: the connector tags every document it
 * creates with `substrat_instance`, so "sent from here" is a fact the provider itself
 * carries rather than a join this has to guess at.
 *
 * Unlike the ledger read, a provider failure here THROWS. There is no degraded view to
 * fall back to — an empty list would read as "the account is empty", which is a lie.
 *
 * Always the contract's `activity` call (#3377): the connection it reads through is the one the
 * call carries, opened by the platform, and a connection that cannot be opened fails the read there.
 */
export async function scriveProviderDocuments(
  ctx: ScriveInspection,
  options: { baseUrl: string; timeoutMs?: number; max?: number },
): Promise<ConnectionActivity> {
  const conn = ctx.connection;
  // No degraded view, so no connection is a failure, never an empty archive.
  if (!conn) throw new Error('Scrive’s own archive is read through the connection an activity call carries, and this read was handed none');
  const api = new ScriveApi({ secret: conn.secret, fetch: deadlineFetch(conn.fetch, options.timeoutMs ?? 15_000) }, options.baseUrl);
  const list = await api.listDocuments({ max: options.max ?? 50 });

  // Which of them this platform sent — read from the ledger, so the marking is ours to
  // know and needs no extra provider call.
  const ours = new Set(
    (await ctx.state.list(DISPATCH_PREFIX)).map(
      ({ value }) => (value as ScriveDispatchState).documentId,
    ),
  );

  return {
    source: 'provider',
    live: true, // by construction — these ARE the provider's rows
    entries: list.documents.map((d) => ({
      key: `scrive:document:${d.id}`,
      title: d.title !== '' ? d.title : `Document ${d.id}`,
      reference: d.id,
      status: DOCUMENT_STATUS[d.status] ?? d.status,
      at: asInstant(d.ctime),
      facts: [
        ...(d.mtime ? [{ label: 'Last change', value: d.mtime }] : []),
        { label: 'Sent from', value: ours.has(d.id) ? 'this app' : 'elsewhere in this Scrive account' },
      ],
    })),
  };
}

/**
 * **The stored credential, as a console may see it** (#605).
 *
 * The four-part OAuth1 credential goes into the store and never comes back out — that
 * rule is why `Connection` cannot carry a secret. But it left an integrations screen
 * where "connected" and "connected with a mistyped token" looked the same, and the only
 * repair on offer was to paste all four fields again blind.
 *
 * So the connector — the only party that knows which of ITS fields are identifiers and
 * which are secrets — answers a reduced view. Scrive's own UI calls two of the four
 * "credentials identifier"; those are shown whole, because an identifier that cannot be
 * read identifies nothing. The two secrets are reduced to a bullet run and their last
 * four characters: enough to tell two credentials apart at a glance, not enough to sign
 * a request with. Anything shorter than eight characters is masked entirely rather than
 * mostly revealed.
 *
 * Handed the credential the platform opened (#3377); it reads nothing else.
 */
export function scriveCredentialSummary(stored: Readonly<Record<string, unknown>>): ConnectionCredential {
  const secret = scriveSecret.parse(stored);
  return {
    fields: [
      { key: 'clientId', label: 'Client credentials identifier', value: secret.clientId, masked: false },
      { key: 'clientSecret', label: 'Client credentials secret', value: mask(secret.clientSecret), masked: true },
      { key: 'tokenId', label: 'Token credentials identifier', value: secret.tokenId, masked: false },
      { key: 'tokenSecret', label: 'Token credentials secret', value: mask(secret.tokenSecret), masked: true },
    ],
  };
}

/** A bullet run plus the last four — or nothing at all when there is too little to hide behind. */
const mask = (value: string): string =>
  value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`;

/** What one sweep of a connection's outstanding dispatches did. */
export interface ScriveSweepResult {
  /** Dispatch ledger rows enumerated for the connection. */
  found: number;
  /** Rows the ledger already shows fully recorded — not polled against the provider. */
  skipped: number;
  /** Rows reconciled against the provider this sweep. */
  polled: number;
  /** Instances that reached "every party signed" this sweep. */
  completed: string[];
  /** Instances polled but still awaiting at least one signature. */
  outstanding: string[];
  /** Per-instance reconcile failures; the sweep continues past them. */
  failed: { instanceId: string; error: string }[];
  /**
   * Requests a person has to look at (#1927): signed at Scrive and not recorded
   * here, or pinned to a party Scrive no longer shows. Also kept on each ledger row,
   * which is where the activity view reads it; returned here so a sweeper can log it.
   */
  needsAttention: (ScriveAttention & { instanceId: string })[];
}

/**
 * The SCHEDULER's unit of work (#96, poll path): reconcile every outstanding
 * dispatch for one connection against the provider.
 *
 * `reconcileScriveDispatch` records the signatures for ONE known instance; this
 * is what finds the instances. It enumerates the dispatch ledger
 * (`listConnectorState(connectionId, 'scrive:dispatch:')` — the read that method
 * exists for) and reconciles each row that is not already fully recorded. A
 * timer calls this; it holds no timer itself. That keeps the trigger a
 * deployment concern (a Cloudflare cron or Durable Object alarm, the same home
 * `drainDue` still needs) and this a plain, testable function.
 *
 * Robust by construction, because a poller must be: a row already complete per
 * the ledger is skipped without touching the provider (so a finished signature
 * is not re-fetched on every tick), and a provider error on one instance is
 * recorded and stepped over rather than sinking the batch. Idempotent — running
 * it twice over the same state records nothing the second time.
 *
 * Scoped to one connection deliberately: a connection is (tenant, vertical,
 * provider), so a sweep never crosses a tenant. A platform sweeper iterates the
 * connections it is responsible for and hands this one connection's door (#3377).
 *
 * Not a `sweep` or `sweep-connection` call of the contract: those land a binding's answer
 * through its one operation, and this lands where its own ledger says, through two doors
 * (an operation and the attachment store), reading each landing's refusal as it goes. Each
 * outstanding row is one call of the contract's `reconcile` role instead (#3377), which the
 * door makes: a row whose connection cannot be opened, or whose call fails, is a `failed`
 * entry, and the sweep goes on.
 */
export async function sweepScriveReconciliations(
  door: ScriveReturnDoor,
  /** Scopes nothing can land in (#4141): their dispatches are skipped unread, and polled again once active. */
  inactiveScopes?: ReadonlySet<string>,
): Promise<ScriveSweepResult> {
  const entries = await door.state.list(DISPATCH_PREFIX);
  const result: ScriveSweepResult = {
    found: entries.length,
    skipped: 0,
    polled: 0,
    completed: [],
    outstanding: [],
    failed: [],
    needsAttention: [],
  };

  for (const { value } of entries) {
    const state = value as ScriveDispatchState;
    // The ledger already knows this one is done — don't poll a settled document. A withdrawn
    // one (#3127) is settled too: its parties are never all recorded, and polling it on every
    // pass, forever, is what this used to do.
    const done = new Set(state.recordedRequestIds ?? []);
    const settled = state.withdrawn || (state.parties.length > 0 && state.parties.every((p) => done.has(p.requestId)));
    if (settled || inactiveScopes?.has(state.scopeId)) {
      result.skipped += 1;
      continue;
    }
    try {
      const r = await door.reconcile(returnTargetOf(state));
      result.polled += 1;
      (r.complete ? result.completed : result.outstanding).push(state.instanceId);
      for (const a of r.needsAttention) result.needsAttention.push({ instanceId: state.instanceId, ...a });
    } catch (err) {
      result.failed.push({
        instanceId: state.instanceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return result;
}

/** 256 bits from the runtime's CSPRNG, as hex — the capability a callback URL carries. */
function mintCallbackToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Compare a presented token against the stored one without leaking where they
 * diverge: both are digested first, and the DIGESTS are compared bytewise, so
 * the comparison runs over fixed-length, attacker-unpredictable values whatever
 * the inputs were. (`crypto.subtle.timingSafeEqual` is Workers-only; this holds
 * everywhere the connector runs.)
 */
async function tokensMatch(presented: string, stored: string): Promise<boolean> {
  const digest = async (value: string): Promise<Uint8Array> =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(presented), digest(stored)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** What the ingress did with one callback. */
export type ScriveCallbackOutcome =
  /** Token verified; the reconcile ran. `result` is the same shape a poll returns. */
  | { accepted: true; result: ScriveReconcileResult }
  /**
   * Not verified — unknown connection, unknown instance, no callback door on
   * the row, or a token mismatch. Deliberately ONE shape for all four: which it
   * was is logged server-side, never answered to the caller, so the response is
   * no oracle for probing which instances exist.
   */
  | { accepted: false; reason: string };

/**
 * The webhook INGRESS (#96) — the push half of the return path, beside the poll.
 *
 * Scrive's callbacks are unauthenticated and their bodies are untrusted, so
 * this takes no body at all: the capability URL is the entire input. Verify the
 * token against the dispatch ledger row, and on a match run the SAME
 * `reconcileScriveDispatch` the sweep runs — re-fetch the provider's truth,
 * record what is newly signed, idempotently (connections.md §5: a webhook is a
 * cache invalidation, not a fact).
 *
 * That design is also the replay protection. A replayed or stale callback
 * cannot assert anything — it only triggers another idempotent reconcile whose
 * facts come from `documents/{id}/get` — so a seen-set with a retention window
 * (the shape #96 sketched for providers that sign their callbacks) has nothing
 * to protect here. The cost of a replay is one provider read.
 *
 * Fail-closed and quiet: anything short of a verified token returns
 * `{ accepted: false }` with a uniform shape and NO provider egress — an
 * attacker without the token cannot make this function fetch. A reconcile
 * failure after verification throws (the caller should answer 5xx so the
 * provider retries); the poll floor covers whatever push drops.
 *
 * Handed the door of the connection the URL names (#3377). The platform resolves that id
 * (a malformed one never reaches here); the ledger is read through the door, and nothing
 * is opened until the token matched. The reconcile is then the door's `reconcile` call.
 */
export async function handleScriveCallback(
  door: ScriveReturnDoor,
  ref: Pick<ScriveCallbackRef, 'instanceId' | 'token'>,
): Promise<ScriveCallbackOutcome> {
  let state: ScriveDispatchState | undefined;
  try {
    state = (await door.state.get(dispatchKey(ref.instanceId))) as ScriveDispatchState | undefined;
  } catch {
    // An unknown connection reads the same as an unknown instance — no oracle.
    return { accepted: false, reason: 'no such dispatch' };
  }
  if (!state) return { accepted: false, reason: 'no such dispatch' };
  if (!state.webhookToken) return { accepted: false, reason: 'dispatch has no callback door' };
  if (!(await tokensMatch(ref.token, state.webhookToken))) {
    return { accepted: false, reason: 'token mismatch' };
  }

  const result = await door.reconcile(returnTargetOf(state));
  return { accepted: true, result };
}
export { scriveCredentialHosts } from './credential-hosts.js';
