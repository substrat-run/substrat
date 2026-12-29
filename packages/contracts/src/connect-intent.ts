import { z } from 'zod';
import { sourceBindOptions } from './source-bind-options.js';
import { connectLinkId, connectionId, connectionProvider } from './connections.js';
import { CONNECT_LINK_MAX_TTL_SECONDS } from './control-plane.js';
import { entityRef } from './events.js';
import { dataSubjectId, instant, permissionKey, platformRequestId } from './ids.js';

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

/**
 * A pasted connection credential, asked for by WRITING (K-58 step 6, #3374 decision (b); broker RFC
 * §8, the write-only door, #3476).
 *
 * A provider with no consent round takes a credential a person pastes: an API key, a client id and
 * secret. A vertical used to take that value on its own screen and call up with it
 * (`upsertConnection` in `@substrat-run/vertical-host`, `/internal/connections/upsert`) on the shared
 * platform credential. An intent could not carry the value instead, because an intent rests in the
 * scope's journal and travels with every dump, fork and restore.
 *
 * So the platform owns the form. The vertical's operation writes this request after its own check,
 * naming the provider and, for a provider the platform runs, the fields to ask for. Its harness sends
 * the browser to the platform's page for the request ({@link connectCredentialUrl}). That page reads
 * the request out of the scope that wrote it, renders the form, and seals what is typed into the
 * connection store where it is typed: probed first, as every door probes, then stored. The vertical
 * never sees the value. What comes back into the scope is an event naming the connection
 * (`connection.credential-stored`) or why not (`connection.credential-refused`).
 *
 * The payload names no tenant, scope or principal: which scope asked is the scope the page read the
 * row from, and who asked is the kernel's stamp on the row, which the connection records as `createdBy`.
 */
export const CONNECT_CREDENTIAL_KIND = 'connect-credential';

/** How long a request stays usable when it asks for nothing else: 15 minutes. */
export const CONNECT_CREDENTIAL_DEFAULT_TTL_SECONDS = 900;
/**
 * The longest a request stays usable: 30 minutes. Longer than a consent round's ceiling, because the
 * person may first have to make the key in the provider's own console.
 */
export const CONNECT_CREDENTIAL_MAX_TTL_SECONDS = 1800;
/** The most fields one form asks for. */
export const CONNECT_CREDENTIAL_FIELDS_MAX = 8;

/**
 * One field of the form, for a provider the platform runs. A namespaced provider's fields are its
 * serving declaration's (`verticalConnectorField`), never the request's.
 */
export const connectCredentialField = z
  .object({
    /** The key the value is stored under in the credential record, as the provider's connector reads it. */
    key: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
    label: z.string().min(1).max(80),
    /** A secret field is a password input and never filled back in; one that is not is a plain text input. */
    secret: z.boolean(),
    placeholder: z.string().max(120).optional(),
    optional: z.literal(true).optional(),
  })
  .strict();
export type ConnectCredentialField = z.infer<typeof connectCredentialField>;

export const connectCredentialRequest = z
  .object({
    /** Provider slug (`acme-files`, or a namespaced `crm.acme`). One with a consent round is refused: use `connect-provider`. */
    provider: connectionProvider,
    /**
     * The fields to ask for, for a provider the platform runs. Refused for a namespaced provider,
     * whose fields are its serving declaration's; required for any other.
     */
    fields: z
      .array(connectCredentialField)
      .min(1)
      .max(CONNECT_CREDENTIAL_FIELDS_MAX)
      .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, { message: 'each field key appears once' })
      .optional(),
    /** Human label for a console; defaults to the provider slug. Rotation never changes it. */
    label: z.string().min(1).max(200).optional(),
    /** The provider's own account identifier, for a multi-account provider: part of the connection's key. */
    externalAccountRef: z.string().min(1).max(256).optional(),
    /** Permission keys granted to the connection on this scope, as the relay takes them. A namespaced provider's come from its declaration. */
    grants: z.array(permissionKey).max(16).optional(),
    /** Whose connection the form stores (#2732): `tenant` (the default) or this scope's own. */
    owner: z.enum(['tenant', 'scope']).optional(),
    /**
     * Where the browser returns once the form is done, stored or refused. Must be `https:` on a
     * hostname bound to the scope that wrote the request; checked against the hostname map before
     * anyone is sent there.
     */
    returnUrl: z.string().url().optional(),
    /** The vertical's own name for what is being connected, echoed on the return. Opaque to the platform. */
    subjectRef: z.string().min(1).max(256).optional(),
    /** Seconds the request stays usable, counted from the operation that wrote it. At most 30 minutes. */
    ttlSeconds: z.number().int().positive().max(CONNECT_CREDENTIAL_MAX_TTL_SECONDS).optional(),
    /**
     * #4315: the options the app will bind the connection's folder in this scope with, in the form its connector's
     * `bind` returns them. Given for a connector that declares uploads, the form shows them whole as the app's words
     * for the folder and asks whether the app may upload to it; the answer is used only if the scope's first bind
     * within 10 minutes stores exactly these options. Plain values only, within bounds (`sourceBindOptions`).
     */
    bindOptions: sourceBindOptions.optional(),
  })
  .strict()
  // A namespaced provider (a dot in its slug, `isVerticalConnectorProvider`) asks for what its serving
  // declaration names; any other provider's form is the request's, so it must say what to ask for.
  .superRefine((m, issue) => {
    const namespaced = m.provider.includes('.');
    if (namespaced && m.fields !== undefined) {
      issue.addIssue({ code: 'custom', path: ['fields'], message: "a namespaced provider's fields are its declaration's" });
    }
    if (!namespaced && m.fields === undefined) {
      issue.addIssue({ code: 'custom', path: ['fields'], message: 'name the fields the form asks for' });
    }
    if (namespaced && m.grants !== undefined) {
      issue.addIssue({ code: 'custom', path: ['grants'], message: "a namespaced provider's grants are its declaration's" });
    }
  });
export type ConnectCredentialRequest = z.infer<typeof connectCredentialRequest>;

/** The platform form's path, under the control plane's public origin, as {@link CONNECT_REQUEST_PATH_PREFIX} is. */
export const CONNECT_CREDENTIAL_PATH_PREFIX = '/connect-credential';

/**
 * Where a vertical's harness sends the browser once its operation wrote a `connect-credential`
 * request: the platform's form for it. A pure string: no call, and no credential.
 *
 * ```ts
 * const { requestId } = await scope.invoke('crm/connect-acme', {});
 * return Response.redirect(connectCredentialUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId }), 303);
 * ```
 */
export function connectCredentialUrl(
  controlPlaneUrl: string,
  ids: { tenantId: string; scopeId: string; requestId: string },
): string {
  const base = controlPlaneUrl.replace(/\/+$/, '');
  const seg = (s: string) => encodeURIComponent(s);
  return `${base}${CONNECT_CREDENTIAL_PATH_PREFIX}/${seg(ids.tenantId)}/${seg(ids.scopeId)}/${seg(ids.requestId)}`;
}

/**
 * Why the form stored nothing, as the `?error=` slug it returns to the vertical with (when the
 * request named a return URL that checks out), or the page it renders. The consent page's five,
 * plus `connect_credential_refused`: the check of what was typed did not pass, and nothing was
 * stored. The provider refused it, or the platform refused the request that asks it (#4846).
 */
export const connectCredentialRefusal = z.enum([...connectRequestRefusal.options, 'connect_credential_refused']);
export type ConnectCredentialRefusal = z.infer<typeof connectCredentialRefusal>;

/** The credential typed into the platform's form was stored. Never the value. */
export const CONNECTION_CREDENTIAL_STORED = 'connection.credential-stored';
/** Nothing was stored: its check did not pass, the request expired, or the platform refused the request. */
export const CONNECTION_CREDENTIAL_REFUSED = 'connection.credential-refused';

/**
 * What a `connect-credential` outcome says. No value, no field and no platform prose: the full
 * refusal stays on the intent row (`ctx.platformRequests`).
 */
export const connectCredentialOutcomePayload = z
  .object({
    /** The id `requestConnectCredential` returned: how a vertical joins the event to what it asked. */
    request: platformRequestId,
    provider: connectionProvider,
    /** The connection the value was stored in; `null` on a refusal. */
    connectionId: connectionId.nullable(),
    /** True when the form made the connection, false when it rotated a live one; `null` on a refusal. */
    created: z.boolean().nullable(),
    /** The taxonomy code of the refusal; always `null` on `connection.credential-stored`. */
    code: z.string().min(1).nullable(),
    /** The status the refusal carried; always `null` on `connection.credential-stored`. */
    status: z.number().int().nullable(),
  })
  .strict();
export type ConnectCredentialOutcomePayload = z.infer<typeof connectCredentialOutcomePayload>;

/** The `connect-credential` outcome events a settle may write (one arm of `platformOutcomeEvent`). */
export const connectCredentialOutcomeEvent = z
  .object({
    type: z.enum([CONNECTION_CREDENTIAL_STORED, CONNECTION_CREDENTIAL_REFUSED]),
    entity: entityRef,
    payload: connectCredentialOutcomePayload,
  })
  .strict();
export type ConnectCredentialOutcomeEvent = z.infer<typeof connectCredentialOutcomeEvent>;
