import { z } from 'zod';
import { connectLinkId, connectionProvider } from './connections.js';
import { CONNECT_LINK_MAX_TTL_SECONDS } from './control-plane.js';
import { entityRef } from './events.js';
import { dataSubjectId, instant, platformRequestId } from './ids.js';

/**
 * A provider consent round, asked for by WRITING (K-58 step 6, #3374 decision (b)).
 *
 * A vertical used to start an in-session round by calling up: `requestConnectUrl` POSTed
 * `/internal/connections/connect-url` with the shared platform credential and redirected its user
 * to the URL that came back. The up-call goes. The vertical's operation writes this intent instead,
 * in its own transaction, and its harness redirects the browser to a page the PLATFORM owns,
 * naming the intent. That page reads the intent out of the scope that wrote it, mints the signed
 * state itself, spends the intent, and sends the browser on to the consent origin. The vertical
 * holds no credential for any of it, and never sees the state, the consent code or the token.
 *
 * The payload is the relay's body without the caller's identity. Who asked is the kernel's stamp
 * on the row (`requestedBy`), and which scope asked is the scope the page read it from, so neither
 * is something the payload can say.
 */
export const CONNECT_PROVIDER_KIND = 'connect-provider';

/** How long a request stays redeemable when it asks for nothing else: 15 minutes, the ceiling. */
export const CONNECT_REQUEST_DEFAULT_TTL_SECONDS = 900;

export const connectProviderRequest = z
  .object({
    /** Provider slug (`fortnox`). One with no platform-hosted consent round is refused at the page. */
    provider: connectionProvider,
    /**
     * Where the browser returns when the round settles, refused or not. Must be `https:` on a
     * hostname bound to the scope that wrote the request; the page checks it against the hostname
     * map before it sends anyone there, so the platform's origin is never an open redirect.
     */
    returnUrl: z.string().url().optional(),
    /** The vertical's own name for what is being connected, echoed on the return. Opaque to the platform. */
    subjectRef: z.string().min(1).max(256).optional(),
    /**
     * Seconds the request stays redeemable, counted from the operation that wrote it. Clamped to
     * 15 minutes: the person who pressed Connect is the person about to be redirected.
     */
    ttlSeconds: z.number().int().positive().max(CONNECT_REQUEST_DEFAULT_TTL_SECONDS).optional(),
    /**
     * Whose connection the round ends in (#3410): `tenant` (the default) or this scope's own. A
     * scope's own round needs no further proof of the caller: the request was read out of the
     * scope's own journal, which is a stronger proof than the egress hop gives the relay.
     */
    owner: z.enum(['tenant', 'scope']).optional(),
  })
  .strict();
export type ConnectProviderRequest = z.infer<typeof connectProviderRequest>;

/**
 * The platform page's path, under the control plane's public origin (the `CONTROL_PLANE_URL` a
 * pushed vertical is given). The ids are path segments rather than a query, so nothing a vertical
 * appends can be read as one of them.
 */
export const CONNECT_REQUEST_PATH_PREFIX = '/connect-request';

/**
 * Where a vertical's harness sends the browser once its operation wrote the request: the
 * platform's page for that request. A pure string: no call, and no credential.
 *
 * ```ts
 * const { requestId } = await scope.invoke('crm/connect-client-books', { clientId });
 * return Response.redirect(connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId }), 303);
 * ```
 */
export function connectRequestUrl(
  controlPlaneUrl: string,
  ids: { tenantId: string; scopeId: string; requestId: string },
): string {
  const base = controlPlaneUrl.replace(/\/+$/, '');
  const seg = (s: string) => encodeURIComponent(s);
  return `${base}${CONNECT_REQUEST_PATH_PREFIX}/${seg(ids.tenantId)}/${seg(ids.scopeId)}/${seg(ids.requestId)}`;
}

/**
 * Why the page did not start a round, as the `?error=` slug it returns to the vertical with (when
 * the request named a return URL that checks out), or the page it renders (when it did not).
 *
 * - `connect_unknown`: no pending request by that id in that scope. One answer for a request that
 *   never existed, one already redeemed, one in another scope, and a malformed id, so the page is
 *   no oracle for which requests exist.
 * - `connect_expired`: the request outlived its `ttlSeconds`. Press Connect again.
 * - `connect_refused`: the request is not one the platform runs a round for: no such provider, a
 *   preview or a fork, a scope's own round its version does not declare, a requester who is not a
 *   person acting as themselves, a return URL this scope does not answer on.
 * - `connect_unavailable`: this deployment cannot run a round now (not configured, or the scope's
 *   deployment could not be reached). Nothing was spent; try again.
 * - `connect_interrupted`: the round was being started when the scope's deployment stopped
 *   answering, so the request may already be spent. Press Connect again for a new one.
 */
export const connectRequestRefusal = z.enum([
  'connect_unknown',
  'connect_expired',
  'connect_refused',
  'connect_unavailable',
  'connect_interrupted',
]);
export type ConnectRequestRefusal = z.infer<typeof connectRequestRefusal>;

/**
 * A MAILED connect link, asked for by writing (K-58 step 6, #3374 decision (b), "C2 goes the same
 * way").
 *
 * The consent round above serves the person who pressed Connect, within minutes. A connect link
 * serves the other half of the job: the person who must approve at the provider is someone else (a
 * client company's administrator), who opens a mailed link days later. A vertical used to mint one by
 * calling up (`mintConnectLink` in `@substrat-run/vertical-host`, `/internal/connections/connect-links`)
 * with the shared platform credential, and mailed the URL itself.
 *
 * That URL is a bearer capability for up to thirty days, so it cannot come back as an intent's
 * result: the result rests in the scope's journal and travels with every dump, fork and restore.
 * So the platform owns the whole link. The vertical's operation writes this request after its own
 * check, naming whom to mail and what to say. The platform's drain mints the link, signs its state,
 * and MAILS it through the platform's sender, with the link appended to the vertical's words. The
 * URL exists only in that mail. What comes back into the scope is the link's id and expiry
 * (`connect-link.sent`), which is all the list and the revoke (`connect-link-revoke`) take.
 *
 * The payload names no tenant, scope or principal: which scope asked is the scope the drain read the
 * row from, and who asked is the kernel's stamp on the row, which the link records as `createdBy`.
 */
export const CONNECT_LINK_SEND_KIND = 'connect-link-send';

/** The longest subject a connect-link mail takes. */
export const CONNECT_LINK_SUBJECT_MAX = 200;
/** The longest message a connect-link mail takes, before the platform appends the link. */
export const CONNECT_LINK_MESSAGE_MAX = 4000;

export const connectLinkSendRequest = z
  .object({
    /** Provider slug (`fortnox`). One with no platform-hosted consent round is refused. */
    provider: connectionProvider,
    /** Who receives the link: the person who will approve at the provider. */
    to: z.string().email(),
    /** The mail's subject, in the vertical's words. */
    subject: z.string().min(1).max(CONNECT_LINK_SUBJECT_MAX),
    /**
     * The mail's message, in the vertical's words, as plain text. The platform appends the link and
     * its expiry, and escapes this for the HTML part, so nothing here can be markup or a second link
     * dressed as the first.
     */
    message: z.string().min(1).max(CONNECT_LINK_MESSAGE_MAX),
    /** The display name for the FROM. The address stays the platform's. */
    fromName: z.string().min(1).max(100).optional(),
    /**
     * Where the browser returns when the round settles. Must be `https:` on a hostname bound to the
     * scope that wrote the request; checked against the hostname map before anything is minted.
     */
    returnUrl: z.string().url().optional(),
    /** The vertical's own name for what is being connected, stored on the link and echoed on the return. */
    subjectRef: z.string().min(1).max(256).optional(),
    /** Seconds the link stays openable, counted from its mint. Default 7 days, at most 30. */
    ttlSeconds: z.number().int().positive().max(CONNECT_LINK_MAX_TTL_SECONDS).optional(),
    /**
     * The person this mail is to, when the vertical knows them as a data subject. The row holds their
     * address, so this is what a subject erasure finds it by, as on `send-email`.
     */
    subjectId: dataSubjectId.optional(),
    /** Stamped by `requestConnectLink` beside `subjectId`; never needed from module code. */
    piiClass: z.literal('direct').optional(),
  })
  .strict()
  .refine((m) => m.piiClass === undefined || m.subjectId !== undefined, {
    message: '`piiClass` classifies a `subjectId`; there is none',
    path: ['piiClass'],
  });
export type ConnectLinkSendRequest = z.infer<typeof connectLinkSendRequest>;

/** The link was minted and its mail accepted by the platform's sender. Never the URL. */
export const CONNECT_LINK_SENT = 'connect-link.sent';
/** The platform refused the request, or gave up mailing it. Any link it minted for it is revoked. */
export const CONNECT_LINK_SEND_REFUSED = 'connect-link.send-refused';

/**
 * What a `connect-link-send` outcome says. No address, no URL and no platform prose: the full refusal
 * stays on the intent row (`ctx.platformRequests`), which erasure reaches.
 */
export const connectLinkSendOutcomePayload = z
  .object({
    /** The id `requestConnectLink` returned: how a vertical joins the event to what it asked. */
    request: platformRequestId,
    attempts: z.number().int().positive(),
    provider: connectionProvider,
    /** The link the mail carries, by the id the list and the revoke take; `null` on a refusal. */
    linkId: connectLinkId.nullable(),
    /** When the link stops opening; `null` on a refusal. */
    expiresAt: instant.nullable(),
    /** The taxonomy code of the refusal; always `null` on `connect-link.sent`. */
    code: z.string().min(1).nullable(),
    /** The status the refusal carried, when it gave one; always `null` on `connect-link.sent`. */
    status: z.number().int().nullable(),
    /** The platform stopped retrying a transient failure, rather than being refused. */
    gaveUp: z.boolean(),
  })
  .strict();
export type ConnectLinkSendOutcomePayload = z.infer<typeof connectLinkSendOutcomePayload>;

/** The `connect-link-send` outcome events a settle may write (one arm of `platformOutcomeEvent`). */
export const connectLinkSendOutcomeEvent = z
  .object({ type: z.enum([CONNECT_LINK_SENT, CONNECT_LINK_SEND_REFUSED]), entity: entityRef, payload: connectLinkSendOutcomePayload })
  .strict();
export type ConnectLinkSendOutcomeEvent = z.infer<typeof connectLinkSendOutcomeEvent>;
