/**
 * `@substrat-run/connector-microsoft365` — a tenant's own Microsoft 365, over Microsoft Graph
 * with app-only client credentials in the tenant's own Entra directory (#2100).
 *
 * Host code, never module code, handed one connection per call and never the host (#3377,
 * `connection.ts`). It sends mail as the tenant: the platform's email relay routes a vertical's
 * message to it when the message's `from` is one of the connection's addresses (#2098), through
 * the kernel's `MailSender`, which the platform builds from {@link microsoft365Mail}'s senders and the
 * contract's `send` call ({@link sendMicrosoft365Message}). And it keeps documents in one
 * Teams channel's SharePoint folder (#2101, `files.ts`): writes requested by an event
 * (`microsoft365.channel-files-requested`, dispatched), reads by a sweep of the library's change
 * feed, landed through the vertical's own operation.
 *
 * **Least privilege is the tenant's, and this connector assumes it.** The app registration
 * holds only `Sites.Selected` in Entra; the right to send is granted in Exchange with RBAC for
 * Applications, scoped to the sender mailboxes, and the right to a site is granted per site.
 * So the app can send as the addresses the tenant chose and no other, cannot read any mailbox,
 * and reaches no site it was not given. A send Exchange refuses is reported as outside the
 * scope the tenant granted. The one widening is the tenant's choice: a message with more than
 * about 2.5 MB of attachments is sent as a draft, which needs `Application Mail.ReadWrite` in the
 * same Exchange scope, and that grant lets the app read those sender mailboxes too. Without it,
 * such a message is refused, saying so; smaller messages need only the send right.
 *
 * **The keypair is the platform's, one per connection.** With no client secret, the platform
 * generates a keypair and a self-signed certificate when the connection is created
 * (`prepareMicrosoft365Candidate`), seals the private key with the rest of the credential, and
 * serves the certificate for the tenant to upload. The connection is saved before the tenant
 * can upload it, so "the certificate is not on the app registration yet" is an inconclusive
 * probe, never a refusal. A certificate is rotated before it lapses by a second keypair beside
 * the first, promoted once Entra accepts it (`prepareMicrosoft365Candidate`).
 *
 * **Or the owner's own pair (#3281).** An owner whose Entra admin already uploaded a certificate
 * they generated supplies its private key and certificate (`supplied.ts`): checked to be one RSA
 * pair, sealed in the same fields a generated pair is, and marked supplied. The platform never
 * rotates it; the owner replaces it, or switches to a generated one through the rotation's
 * successor slot. The platform-generated certificate stays the recommended default — its private
 * key never exists anywhere but here.
 */
import {
  instant,
  type ConnectionCertificate,
  type ConnectionCredential,
  type ConnectionProbe,
} from '@substrat-run/contracts';
import type { ConnectionContext, FetchLike, MailSendResult, OutboundMail } from '@substrat-run/kernel';
import {
  graph,
  loginOf,
  nowOf,
  recordedMicrosoft365,
  signedInGraph,
  signedInGraphWith,
  type Microsoft365Opened,
  type Microsoft365Options,
} from './connection.js';
import {
  acquireToken,
  authMethodOf,
  isSuppliedCertificate,
  microsoft365Secret,
  prepareMicrosoft365Candidate,
  requestToken,
  sendersOf,
  signingCredential,
  withNextOnly,
  type Microsoft365Secret,
} from './credential.js';
import { GraphError, readSite, sendMail } from './graph.js';
import { normalizeSiteUrl } from './site.js';
import { mailLines, mailVerifiedOf, recordMailVerified } from './mail-verified.js';
import { certificatePem, thumbprintSha1Hex } from './x509.js';

export {
  prepareMicrosoft365Candidate,
  microsoft365Secret,
  sendersOf,
  classifyTokenError,
  ROTATE_FIELD,
  ROTATION_WINDOW_DAYS,
  SIGN_IN_FIELD,
  SIGN_IN_METHODS,
  CLIENT_SECRET_EXPIRY_FIELD,
  OWN_KEY_FIELD,
  OWN_CERTIFICATE_FIELD,
  LOGIN_BASE,
  GRAPH_BASE,
} from './credential.js';
export type { Microsoft365Secret, AuthMethod, SignInMethod, TokenOutcome } from './credential.js';
export { Microsoft365CertificateRefusal, MAX_SUPPLIED_BYTES, MIN_RSA_BITS, readSuppliedPair } from './supplied.js';
export { GraphError, MAX_ATTACHMENT_BYTES, SIMPLE_UPLOAD_MAX_BYTES, UPLOAD_CHUNK_BYTES, sitePath } from './graph.js';
export { normalizeSiteUrl } from './site.js';
export type { ConflictBehavior, DriveItem } from './graph.js';
export {
  MICROSOFT365_PROVIDER,
  type Microsoft365BindDoor,
  type Microsoft365ConnectionDoor,
  type Microsoft365Delivery,
  type Microsoft365Opened,
  type Microsoft365Options,
  type Microsoft365Use,
} from './connection.js';
export { MAIL_VERIFIED_PREFIX } from './mail-verified.js';
export { runMicrosoft365Call, microsoft365CallConfig, MICROSOFT365_CERTIFICATE_NAME, type Microsoft365CallDeps } from './call.js';
export { FenceError, fencedPath, fencedSegment, MAX_RELATIVE_PATH } from './fence.js';
export {
  MICROSOFT365_FILES_EVENT,
  MAX_FILES_PER_EVENT,
  MAX_FILE_BYTES,
  MAX_EVENT_BYTES,
  microsoft365FilesRequested,
  microsoft365ChannelChange,
  bindMicrosoft365Scope,
  resolveMicrosoft365Folder,
  type Microsoft365Folder,
  listMicrosoft365Bindings,
  unbindMicrosoft365Scope,
  microsoft365FilesConnector,
  microsoft365FilesRequestOf,
  declareMicrosoft365FilesConnector,
  MICROSOFT365_FILES_RETRY,
  type Microsoft365RoutingHost,
  syncMicrosoft365Scope,
  SYNC_PAGES_PER_CALL,
  SYNC_TIMEOUT_MS,
  SYNC_VERIFY_PER_CALL,
  MAX_UNPLACED_ATTEMPTS,
  SKIPPED_NEEDS_REDEPLOY,
  microsoft365BoundScopes,
  microsoft365ScopeBinding,
  withSuffix,
} from './files.js';
export type {
  Microsoft365Binding,
  Microsoft365ChannelChange,
  Microsoft365FilesRequested,
  Microsoft365SyncResult,
  Microsoft365SweepResult,
} from './files.js';
export {
  generateCertificate,
  certificatePem,
  thumbprintS256,
  thumbprintSha1Hex,
  CERTIFICATE_VALIDITY_DAYS,
} from './x509.js';

/**
 * No standing grants. Sending mail lands nothing in a scope; an attachment a message carries
 * is read as this connection, so the tenant grants that read on the target it means to send
 * from — per vertical, which is why no fixed key can be named here. The channel-folder sync
 * (#2101) lands through the vertical's own operation, whose permission the binding names and
 * `bindMicrosoft365Scope` checks.
 */
export const MICROSOFT365_CONNECTION_GRANTS: readonly string[] = [];

/** Check a credential that is not stored yet — the connect-time gate. */
export async function probeMicrosoft365Secret(
  raw: Record<string, string>,
  options: Microsoft365Options,
): Promise<ConnectionProbe> {
  const parsed = microsoft365Secret.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    return probeOf({ ok: false, refused: true, error: `incomplete credential: ${fields}` });
  }
  // Nothing stored yet, so nothing has sent.
  return probeWith(options.fetch, parsed.data, options, sendersOf(parsed.data).map((s) => [s, null]));
}

/**
 * Check the live connection's credential — **Test connection**. Handed the opened connection: its
 * credential, its recorded `fetch`, and its mail-verified rows (`MAIL_VERIFIED_PREFIX`). A successor
 * certificate is checked through `options.fetch`, unrecorded.
 */
export async function probeMicrosoft365Connection(
  conn: Pick<ConnectionContext, 'secret' | 'fetch'> & { readonly state: Pick<ConnectionContext['state'], 'list'> },
  options: Microsoft365Options,
): Promise<ConnectionProbe> {
  const secret = microsoft365Secret.parse(conn.secret);
  const mail = await mailVerifiedOf(conn.state, sendersOf(secret));
  return probeWith(conn.fetch, secret, options, mail);
}

async function probeWith(
  fetchImpl: FetchLike,
  secret: Microsoft365Secret,
  options: Microsoft365Options,
  mail: [string, string | null][],
): Promise<ConnectionProbe> {
  // The certificate that signs a send right now, and no fallback: before a lapse that is the current
  // one, and the successor is judged by `successorFacts`, unrecorded, so a rotation's expected "not
  // uploaded yet" never lands in the connection's health. After a lapse the successor IS what
  // signs, so it is the probe's own sign-in and asked about once.
  const now = nowOf(options);
  const signing = signingCredential(secret, now);
  const lapsed = signing !== secret;
  const [token, successor] = await Promise.all([
    requestToken(fetchImpl, signing, { now, ...loginOf(options) }),
    lapsed ? [] : successorFacts(secret, options),
  ]);
  // Mail cannot be probed without sending (the app deliberately cannot read a mailbox): what the
  // probe can say about it is which senders have sent.
  const { verified, unverified } = mailLines(mail);
  const facts = [
    // The credential that signs: once a supplied certificate lapses mid-switch, that is the generated successor.
    { label: 'Signs in with', value: signsInWith(signing) },
    { label: 'Sends as', value: sendersOf(secret).join(', ').slice(0, 400) },
    ...(verified ? [{ label: 'Mail verified', value: verified.slice(0, 400) }] : []),
    ...(unverified ? [{ label: 'Mail not verified', value: unverified.slice(0, 400) }] : []),
    ...(secret.certificateNotAfter
      ? [{ label: 'Certificate expires', value: secret.certificateNotAfter.slice(0, 10) }]
      : []),
    ...(authMethodOf(secret) === 'client-secret' && secret.clientSecretExpiresAt
      ? [{ label: 'Client secret expires', value: secret.clientSecretExpiresAt.slice(0, 10) }]
      : []),
    ...successor,
    ...(lapsed
      ? [
          { label: 'New certificate expires', value: signing.certificateNotAfter!.slice(0, 10) },
          {
            label: 'Certificate',
            value: 'lapsed — signing with the new certificate; save the connection to switch to it for good',
          },
        ]
      : []),
  ];
  // A sharing link stored before the site was checked on save is named for what it is, before any
  // sign-in: Graph's own answer to it (`Resource not found for the segment ':f:'`) names nothing to fix.
  const site = secret.siteUrl === undefined ? undefined : normalizeSiteUrl(secret.siteUrl);
  if (site && !site.ok) return probeOf({ ok: false, refused: true, error: site.error, facts });
  if (!token.ok) return probeOf({ ok: false, refused: token.refused, error: token.error, facts });
  // No site is a connection that only sends mail. Signing in is all there is to check.
  if (!site) {
    return probeOf({ ok: true, facts: [...facts, { label: 'SharePoint site', value: 'none — mail only' }] });
  }
  try {
    const site = await readSite(graph(fetchImpl, token.accessToken, options), secret.siteUrl!);
    return probeOf({
      ok: true,
      accountRef: site.id || null,
      accountLabel: site.displayName || site.webUrl,
      facts,
    });
  } catch (e) {
    if (e instanceof GraphError && (e.status === 401 || e.status === 403)) {
      // Signed in, but the site is not granted (yet): a SharePoint admin's step, still to do.
      return probeOf({
        ok: false,
        refused: false,
        error: `signed in, but this app has no access to ${secret.siteUrl} yet — grant it Write on the site (Sites.Selected; Read is enough for mail alone)`,
        facts,
      });
    }
    if (e instanceof GraphError && e.status === 404) {
      return probeOf({ ok: false, refused: true, error: `no SharePoint site at ${secret.siteUrl}`, facts });
    }
    return probeOf({ ok: false, refused: false, error: e instanceof Error ? e.message : String(e), facts });
  }
}

/**
 * What the probe says about a successor certificate being rotated in: whether Entra accepts it
 * yet. Asked through the UNRECORDED fetch, because a successor not uploaded yet is the expected
 * state of a rotation, not a failure of the connection, and must not read as one in its health.
 */
async function successorFacts(secret: Microsoft365Secret, options: Microsoft365Options) {
  const next = withNextOnly(secret);
  if (!next) return [];
  const token = await acquireToken(options.fetch, next, { now: nowOf(options), ...loginOf(options) });
  return [
    { label: 'New certificate expires', value: next.certificateNotAfter!.slice(0, 10) },
    {
      label: 'New certificate',
      value: token.ok
        ? 'on the app registration — save the connection to switch to it'
        : `not accepted yet: ${token.error}`.slice(0, 400),
    },
  ];
}

/** The stored credential, reduced: identifiers whole, the client secret masked, no key. */
export async function microsoft365CredentialSummary(
  stored: Readonly<Record<string, unknown>>,
  state: Pick<ConnectionContext['state'], 'list'>,
): Promise<ConnectionCredential> {
  const secret = microsoft365Secret.parse(stored);
  const { verified } = mailLines(await mailVerifiedOf(state, sendersOf(secret)));
  const fields = [
    { key: 'tenantId', label: 'Directory (tenant) ID', value: secret.tenantId, masked: false },
    { key: 'clientId', label: 'Application (client) ID', value: secret.clientId, masked: false },
    { key: 'senders', label: 'Sends as', value: sendersOf(secret).join(', ').slice(0, 200), masked: false },
    {
      key: 'mailVerified',
      label: 'Mail verified',
      value: (verified ?? 'none yet — until the first send or a send test').slice(0, 200),
      masked: false,
    },
    // Absent on a connection that only sends mail, so a rotation's form starts empty there.
    ...(secret.siteUrl ? [{ key: 'siteUrl', label: 'SharePoint site', value: secret.siteUrl.slice(0, 200), masked: false }] : []),
  ];
  if (authMethodOf(secret) === 'client-secret') {
    fields.push({ key: 'clientSecret', label: 'Client secret', value: mask(secret.clientSecret!), masked: true });
    fields.push({
      key: 'clientSecretExpiresAt',
      label: 'Client secret expires',
      value: secret.clientSecretExpiresAt?.slice(0, 10) ?? 'not given — Entra shows it under Certificates & secrets',
      masked: false,
    });
  } else if (secret.certificate) {
    // Keyed by who made it, so the door can read which method a connection holds (#3281).
    const supplied = isSuppliedCertificate(secret);
    fields.push({
      key: supplied ? 'certificateSupplied' : 'certificateGenerated',
      label: 'Certificate',
      value: supplied
        ? 'your own, supplied — the platform does not renew it'
        : 'generated by the platform — its private key never leaves it',
      masked: false,
    });
    fields.push({
      key: 'certificate',
      label: 'Certificate thumbprint',
      value: await thumbprintSha1Hex(secret.certificate),
      masked: false,
    });
    fields.push({
      key: 'certificateNotAfter',
      label: 'Certificate expires',
      value: secret.certificateNotAfter ?? 'unknown',
      masked: false,
    });
    const next = withNextOnly(secret);
    if (next) {
      fields.push({
        key: 'nextCertificate',
        label: 'New certificate thumbprint',
        value: await thumbprintSha1Hex(next.certificate!),
        masked: false,
      });
      fields.push({
        key: 'nextCertificateNotAfter',
        label: 'New certificate expires',
        value: next.certificateNotAfter!,
        masked: false,
      });
    }
  }
  return { fields };
}

/** The public certificate the tenant uploads to its app registration; `null` with a client secret. */
export async function microsoft365Certificate(stored: Readonly<Record<string, unknown>>): Promise<ConnectionCertificate | null> {
  const secret = microsoft365Secret.parse(stored);
  if (authMethodOf(secret) !== 'certificate' || !secret.certificate || !secret.certificateNotAfter) return null;
  const next = withNextOnly(secret);
  const [view, nextView] = await Promise.all([
    certificateView(secret.certificate, secret.certificateNotAfter),
    next ? certificateView(next.certificate!, next.certificateNotAfter!) : undefined,
  ]);
  return {
    ...view,
    // #3281: the owner's own certificate — theirs to renew, so the dashboard warns rather than rotates.
    ...(isSuppliedCertificate(secret) ? { supplied: true } : {}),
    ...(nextView ? { next: nextView } : {}),
  };
}

const certificateView = async (certificate: string, notAfter: string) => ({
  pem: certificatePem(certificate),
  thumbprint: await thumbprintSha1Hex(certificate),
  notAfter: instant.parse(notAfter),
});

/**
 * The platform's half of a candidate credential (`ConnectionInspector.prepareCandidate`): the
 * keypair, and its rotation. A pending successor is promoted on a save once Entra accepts it, so
 * the sign-in here goes to Microsoft, unrecorded: it checks a certificate, not the connection.
 */
export function prepareMicrosoft365(options: Microsoft365Options & { commonName: string }) {
  return (candidate: Record<string, string>, previous: Record<string, string> | undefined) => {
    const now = nowOf(options);
    return prepareMicrosoft365Candidate(candidate, previous, {
      now,
      commonName: options.commonName,
      signIn: (secret) => acquireToken(options.fetch, secret, { now, ...loginOf(options) }),
    });
  };
}

/**
 * Mail as the tenant (#2098): the addresses the tenant scoped the app to. The platform's email relay
 * asks it which connection may send as an address, and sends through the one that may with a `send`
 * call over the contract (#3377, {@link runMicrosoft365Call}), so the connector is handed no opened
 * connection to send with. Reading the senders asks Microsoft nothing: it is the credential's own list.
 */
export function microsoft365Mail(): {
  senders(secret: Readonly<Record<string, unknown>>): readonly string[];
} {
  return { senders: (secret) => sendersOf(microsoft365Secret.parse(secret)) };
}

/**
 * Send one message as the connection: the body of a `send` call (#3377). Signs in (one use, by the
 * attempt that decided it), posts through Graph on the recorded egress, and then records the `from`
 * address as verified in the connection's state. A failure throws what Graph said, its `status` and
 * a throttle's `retryAfter` intact, so the relay retries or refuses on them as before.
 */
export async function sendMicrosoft365Message(
  opened: Pick<Microsoft365Opened, 'connection' | 'secret' | 'fetch' | 'unrecordedFetch' | 'recordUse' | 'state'>,
  mail: OutboundMail,
  options: Microsoft365Options,
): Promise<MailSendResult> {
  const conn = recordedMicrosoft365(opened);
  const client = await signedInGraph(conn, options);
  const result = await sendMail(client, mail, {
    // A draft of a large message that failed and could not be deleted stays in the sender's
    // Drafts folder; say so, with nothing of the message in the line.
    onDraftLeft: (e) =>
      console.warn('microsoft365.draft-left', {
        connectionId: conn.id,
        ...(e instanceof GraphError ? { status: e.status } : {}),
      }),
  });
  // #2343: the address has now sent. Best-effort: the message is already with Microsoft, and
  // a throw here would read as a failed send that the relay retries into a second copy.
  await recordMailVerified(opened.state, mail.from.email, nowOf(options)).catch((e: unknown) =>
    console.warn('microsoft365.mail-verified.unrecorded', { connectionId: conn.id, error: String(e) }),
  );
  return result;
}

/**
 * Send one message with a credential the caller holds itself, outside any connection: the
 * auth-server's own email provider, which an issuer's administrator sets up in the issuer, as an
 * Auth0 tenant's email provider is set up in Auth0. Signs in as {@link acquireToken} does (a
 * pending successor certificate signs once the current one has lapsed) and sends through Graph.
 *
 * Nothing is recorded: there is no connection to hold health or mail-verified rows, so the caller
 * keeps what it wants to know. The `from` must be one of the credential's senders; Exchange would
 * refuse any other, after a sign-in, in words that name the scope rather than the address.
 */
export async function sendMicrosoft365MailWith(
  stored: Readonly<Record<string, unknown>>,
  mail: OutboundMail,
  options: Microsoft365Options,
): Promise<MailSendResult> {
  const secret = microsoft365Secret.parse(stored);
  const from = mail.from.email.toLowerCase();
  if (!sendersOf(secret).some((s) => s.toLowerCase() === from)) {
    throw new Error(`'${mail.from.email}' is not one of the addresses this credential sends as`);
  }
  const client = await signedInGraphWith(options.fetch, secret, options);
  return sendMail(client, mail);
}

// ── internals ────────────────────────────────────────────────────────────────

function probeOf(p: {
  ok: boolean;
  refused?: boolean;
  error?: string;
  accountRef?: string | null;
  accountLabel?: string | null;
  facts?: { label: string; value: string }[];
}): ConnectionProbe {
  return {
    ok: p.ok,
    refused: p.refused ?? false,
    accountRef: p.accountRef?.slice(0, 200) ?? null,
    accountLabel: p.accountLabel?.slice(0, 200) ?? null,
    facts: p.facts ?? [],
    error: p.error?.slice(0, 600) ?? null,
  };
}

/** What the probe says the connection signs in with. */
const signsInWith = (secret: Microsoft365Secret): string =>
  authMethodOf(secret) === 'client-secret'
    ? 'client secret'
    : isSuppliedCertificate(secret)
      ? 'your own certificate'
      : 'certificate';

const mask = (value: string): string => (value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`);
export { microsoft365CredentialHosts } from './credential-hosts.js';
