import type { EndedHere } from './app-logouts.js';
import { localPeople, type People } from './people.js';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { isEgressAddressLiteral, matchesOutboundHost, outboundHost, platformEgressDeny, substratError } from '@substrat-run/contracts';
import { problemResponse, refuseStatus } from '@substrat-run/vertical-host';
import { z } from 'zod';
import type { SqlExec } from './introspect.js';
import type { SessionSubject } from './do-contract.js';
import { adminMergeAccounts } from './account-merge.js';
import { ISSUER_THEME, clientBranding, issuerTheme } from './branding.js';
import { imageOrigins, isScreenName, readPageTemplate, sampleVariables, templatedPage } from './page-template.js';
import { removeTemplate, saveTemplate, templateFromBody } from './page-template-api.js';
import { themeProblems } from './theme-wire.js';
import { ISSUER_LOCALE, LOCALES, issuerLocale, supportedLocale } from './locale-wire.js';
import {
  ACCOUNT_LINKING,
  ALLOW_SIGNUP,
  MACHINE_SCOPES,
  accountLinkingMode,
  boolValue,
  isTruthy,
  machineScopesOf,
  machineScopesValue,
  putDeliveredConfig,
} from './settings.js';
import { BANKID_METHOD, PASSWORD_METHOD, assertSignInPolicy, clientsLosingSignIn, hasSignInMethod, isReservedMethodId, policyOfRow, sanitizeSignInPolicy } from './sign-in-policy.js';
import { databaseConnectionSettings, putDatabaseConnection } from './database-connection.js';
import {
  CONSOLE_CLIENT_ID,
  CONSOLE_CLIENT_NAME,
  assertConsoleClientPatch,
  assertConsolePolicy,
  isConsoleClient,
} from './console-client.js';
import {
  GENERIC_ID_PATTERN,
  PROVIDER_CATALOGUE,
  deleteProvider,
  descriptorOf,
  genericEndpointsRefusal,
  isReservedProviderId,
  readProvider,
  readProviders,
  toWireProvider,
  upsertProvider,
  type ProviderEndpoints,
} from './providers.js';
import { resolveIssuerEndpoints } from './provider-discovery.js';
import { isPlatformRow, relayClientId } from './social-relay.js';
import { readHealRecord, type HealClaim } from './social-relay-heal.js';
import { isHttpsOrLoopback, issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import {
  bankIdApiUrl,
  deleteBankIdConfig,
  probeBankId,
  putBankIdConfig,
  readBankIdConfig,
  recordBankIdProbe,
  sameBankIdConnection,
  toWireBankId,
  untestableBankId,
  type BankIdConfig,
  type BankIdTransport,
  type BankIdTransportKind,
} from './bankid.js';
import {
  EmailProviderRefusal,
  defaultEmailProviderRuntime,
  deleteEmailProvider,
  emailProviderPut,
  putEmailProvider,
  readEmailProvider,
  sendTestMail,
  testEmailProvider,
  toWireEmailProvider,
  type EmailProviderRuntime,
} from './email-provider.js';
import { SIGN_IN_LOG_RETENTION, countSignInsByWindow, readSignInLog, signInLogCutAt, readSignInLogEntry, signInLogQuery, signInWindowQuery } from './sign-in-log.js';
import { importBody, importUsers, wallClock } from './user-import.js';
import { platformOwnerOf } from './resources.js';
import { log, servedVersion } from './log.js';
import { NotDone, wholeOrNotDone } from './erasure-mark.js';
import { adminErasePerson, adminEraseUser } from './user-erasure.js';
import { isPausedClient } from './managed-clients.js';
import { isPausedMachineClient } from './app-machine-clients.js';

/**
 * The issuer's own admin surface — what neither Better Auth nor `oauthProvider` has an
 * endpoint for. Two things:
 *
 *  1. **Whether people may create their own account** (`ALLOW_SIGNUP`), and what a federated
 *     sign-in does when its address is already taken (`ACCOUNT_LINKING`).
 *  2. **The UPSTREAM identity providers** an operator has enabled (`src/providers.ts`) —
 *     "sign in with Microsoft". Better Auth takes those as CONFIG, so an issuer that is
 *     configured at runtime has to hold them itself; there is no library endpoint to proxy.
 *  3. **Every registered client, for an administrator.** The plugin's `/oauth2/get-clients`
 *     is a "my applications" read — it filters by the CALLER's `userId` (or organization
 *     reference). An issuer's registry is not per-owner: it holds clients another admin
 *     registered and clients that registered THEMSELVES with no user at all, and an operator
 *     who cannot see those cannot review or withdraw them. So the list is ours; a read, and
 *     only a read.
 *
 * Where the split falls, and why:
 *
 *  - **Creating** a client is the library's (`adminCreateOAuthClient`, proxied here because
 *    the plugin marks it `SERVER_ONLY`). It mints the id, mints and HASHES the secret, and
 *    validates the redirect URIs. None of that should be reimplemented, and the deleted 1.6
 *    registry reimplemented all three.
 *  - **Rotating** a secret is the library's too, for the same reason — it is the only verb
 *    left that touches secret material, and the plugin hashes with whatever
 *    `storeClientSecret` says.
 *  - **Editing, disabling and removing** are OURS, and that is a deliberate disagreement with
 *    the library rather than an oversight. Every client-mutating endpoint it exposes requires
 *    `client.userId === session.user.id`: a client belongs to whoever registered it, and a
 *    self-registered one (no user at all) can never be changed by anybody. That is the right
 *    model for "users manage their own OAuth apps" and the wrong one for an ISSUER's
 *    operator, whose whole job includes withdrawing an application they did not register. The
 *    `disabled` column is not in the plugin's update body at all, which points the same way.
 *    These verbs touch plain columns — no ids, no secrets, no hashing — and re-validate the
 *    redirect URIs the plugin would have.
 *
 * Rows are read and returned in the SAME wire shape the plugin emits (RFC 7591 field names),
 * so the dashboard sees one shape whichever side answered.
 *
 * Built as a factory over `{ sql, session, effectiveCfg }` so ONE implementation answers in
 * both runtimes: the Durable Object over `ctx.storage.sql`, the node dev server over
 * better-sqlite3.
 */

/**
 * The two client verbs the plugin marks `SERVER_ONLY` — reachable through `auth.api`, never
 * over HTTP. That is deliberate on the library's part: they are the ones that can set
 * `skip_consent` and `disabled`, so registering a consent-skipping client has to pass through
 * a server that decides who may. This is that server. Narrow on purpose, so the Durable
 * Object and the dev server can each hand over their own Better Auth instance.
 */
export interface OAuthClientAdminApi {
  adminCreateOAuthClient(input: { headers: Headers; body: Record<string, unknown> }): Promise<unknown>;
  adminUpdateOAuthClient(input: { headers: Headers; body: Record<string, unknown> }): Promise<unknown>;
}

/** The refusal of what is not built for an issuer whose people are in partitions (K-71): it writes this object's SQLite alone. */
const NOT_ACROSS_PARTITIONS = 'not available on an issuer whose people are in partitions';

export interface AdminApiDeps {
  /** This issuer's SQLite. */
  sql: SqlExec;
  /** Where a person's rows are (K-71); the issuer's own SQLite when absent. */
  people?: People;
  /** Resolve the session behind a request's cookies, or null. */
  session(headers: Headers): Promise<SessionSubject | null>;
  /** The live merge of worker env + delivered per-instance config. */
  effectiveCfg(): Record<string, string | undefined>;
  /** Better Auth for THIS request — used only for the server-only client verbs. */
  auth(): OAuthClientAdminApi;
  /**
   * Every sign-in button this issuer could draw right now — the enabled upstream rows plus
   * BankID when this runtime can actually present its certificate.
   *
   * A dep rather than a read off `sql`, because the second half of that sentence is not in
   * the database: BankID is offered only where an mTLS binding exists, which the Durable
   * Object knows and the dev server knows differently. It is used for ONE thing — the
   * console's lock-out guard (`console-client.ts`) — and guessing there would either block a
   * legitimate policy or wave through the one that strands its author.
   */
  offeredProviders(): { id: string; label: string }[];
  /**
   * How this runtime would present BankID's certificate for `cfg`, or undefined when it cannot —
   * so the panel's connection test runs the call a sign-in would, through the same transport.
   * Absent means the runtime has none.
   */
  bankidTransport?(cfg: BankIdConfig): { kind: BankIdTransportKind; transport: BankIdTransport } | undefined;
  /**
   * How the email provider's panel reaches Microsoft (`email-provider.ts`). Absent means the real
   * hosts through the runtime's own `fetch`; a test hands in a stand-in.
   */
  emailProvider?: EmailProviderRuntime;
  /**
   * Run `fn` as one transaction — the DO's `storage.transactionSync`, better-sqlite3's
   * `transaction` on node. Required rather than defaulted: the one caller today is the user
   * import, whose promise is that a batch commits whole, and a plain call would keep that
   * promise only until the first row threw.
   */
  transaction<T>(fn: () => T): T;
  /**
   * Platform sign-in's self-heal (#1544, `social-relay-heal.ts`), present only on an install the
   * platform provisioned and can be asked from: claim a manual attempt, which the worker then makes.
   */
  socialRelayHeal?: { claim(): HealClaim | null };
  /** Where an erasure or a merge notes whose apps to tell (`app-logouts.ts`). Absent: nobody is told. */
  ended?: EndedHere;
  /**
   * The built SPA's `index.html`, which the page template's preview cuts its tags from
   * (`page-template.ts`). Absent where nothing is built (the node dev server serves the app
   * through Vite): the preview then draws the template around an empty mount point.
   */
  indexHtml?(): string | undefined;
}

const CLIENT_COLUMNS = `client_id, name, icon, metadata, redirect_uris, disabled, skip_consent,
  token_endpoint_auth_method, application_type, user_id, client_secret, created_at, scopes,
  enable_end_session, post_logout_redirect_uris, backchannel_logout_uri, grant_types, client_credentials_scopes`;

interface ClientRow {
  grant_types: string | null;
  client_credentials_scopes: string | null;
  client_id: string;
  name: string | null;
  icon: string | null;
  metadata: string | null;
  redirect_uris: string | null;
  disabled: number | null;
  skip_consent: number | null;
  token_endpoint_auth_method: string | null;
  application_type: string | null;
  user_id: string | null;
  client_secret: string | null;
  created_at: number | null;
  scopes: string | null;
  enable_end_session: number | null;
  post_logout_redirect_uris: string | null;
  backchannel_logout_uri: string | null;
}

/** `string[]`/`json` columns are TEXT here — SQLite is not a JSON provider for the adapter. */
function jsonColumn<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * Whether a row is a MACHINE client: one that can only use `client_credentials`.
 *
 * The plugin has no such application type — its `application_type` is OpenID's `web` or
 * `native`, which describe where a redirect URI may point, and a machine client has none. So
 * "machine" is a fact about the grants, read from them, and a machine client is stored as
 * `web` (confidential, secret-authenticated). One reader for both the wire shape and the PATCH
 * guard, so the console's idea of the kind and the server's cannot drift.
 */
function isMachineGrant(grantTypes: string | null): boolean {
  const grants = jsonColumn<string[]>(grantTypes, []);
  return grants.includes('client_credentials') && !grants.includes('authorization_code');
}

function readClientRow(sql: SqlExec, clientId: string): ClientRow | undefined {
  return sql
    .exec(`SELECT ${CLIENT_COLUMNS} FROM oauth_client WHERE client_id = ?`, clientId)
    .toArray()[0] as unknown as ClientRow | undefined;
}

function readClient(sql: SqlExec, clientId: string, offered: OfferedProviders): WireClient {
  const row = readClientRow(sql, clientId);
  if (!row) throw new HTTPException(404, { message: `unknown client '${clientId}'` });
  return toWireClient(row, offered);
}

type OfferedProviders = readonly { id: string; label: string }[];

/** One row, in the RFC 7591-shaped object `schemaToOAuth` emits, minus anything secret. */
function toWireClient(row: ClientRow, offered: OfferedProviders) {
  return {
    client_id: row.client_id,
    client_name: row.name ?? undefined,
    logo_uri: row.icon ?? undefined,
    redirect_uris: jsonColumn<string[]>(row.redirect_uris, []),
    scope: jsonColumn<string[]>(row.scopes, []).join(' ') || undefined,
    token_endpoint_auth_method: row.token_endpoint_auth_method ?? undefined,
    // `machine` is this console's type, not the plugin's — see `isMachineGrant`.
    application_type: isMachineGrant(row.grant_types) ? 'machine' : (row.application_type ?? undefined),
    /** What a machine client may be granted. Empty for every other kind of client. */
    client_credentials_scopes: jsonColumn<string[]>(row.client_credentials_scopes, []),
    disabled: Boolean(row.disabled),
    skip_consent: Boolean(row.skip_consent),
    user_id: row.user_id ?? undefined,
    client_id_issued_at: row.created_at ? Math.round(Number(row.created_at) / 1000) : undefined,
    metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}),
    /**
     * RP-initiated logout, which the plugin refuses unless the client row says yes: the
     * column has no default, so a client registered without it can never sign anyone out.
     * `post_logout_redirect_uris` is its own list — the plugin matches the requested
     * `post_logout_redirect_uri` against THIS one, never against `redirect_uris`.
     */
    enable_end_session: Boolean(row.enable_end_session),
    post_logout_redirect_uris: jsonColumn<string[]>(row.post_logout_redirect_uris, []),
    /** Where this issuer posts a logout token when a session signed in from here ends. */
    backchannel_logout_uri: row.backchannel_logout_uri ?? undefined,
    /** Whether a secret exists — never the secret, which is stored hashed. */
    client_secret_set: Boolean(row.client_secret),
    /**
     * The issuer's OWN console (`console-client.ts`), rather than an application somebody
     * registered. On the wire because the dashboard has to draw it differently — it has no
     * redirect URIs, no secret to rotate and no Remove button — and deriving that from a
     * hardcoded id in the browser would put the same fact in two places.
     */
    builtin: isConsoleClient(row.client_id),
    /**
     * Nobody can sign in to this application: its policy accepts no method this issuer offers
     * now. The delete and switch-off doors below refuse to cause it; a policy may still be
     * written into it, and the platform switching a relay provider off can still cause it.
     */
    no_sign_in_method: !hasSignInMethod(policyOfRow(row), offered),
  };
}

export type WireClient = ReturnType<typeof toWireClient>;

/**
 * Call a plugin endpoint and translate its `APIError` into an HTTP answer the dashboard can
 * display. Better Auth throws a structured error with the OAuth `error_description` inside;
 * losing it would turn "web clients require https redirect URIs" into a bare 400.
 */
async function pluginCall(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    const err = e as { statusCode?: number; body?: { error_description?: string; error?: string }; message?: string };
    if (err.statusCode) {
      throw new HTTPException(err.statusCode as 400, {
        message: err.body?.error_description ?? err.body?.error ?? err.message ?? 'the issuer refused the request',
      });
    }
    throw e;
  }
}

/** SQLite's own clock, in the epoch-ms Better Auth stores dates as. */
const NOW_MS = "cast(unixepoch('subsecond') * 1000 as integer)";


/**
 * Refuse a client write whose `signIn` policy is not one (`src/sign-in-policy.ts`).
 *
 * The runtime read is deliberately permissive — a policy it cannot understand is no policy,
 * because a half-applied restriction is worse than none. That is the right answer for a row
 * already in the database and the wrong one HERE, where an operator is holding the form: a
 * misspelt key would be accepted, stored, and quietly not restrict anything. So this is the
 * strict end, and it is also where a policy allowing nothing at all is caught, while the
 * person who wrote it can still see why.
 *
 * Both write paths go through it — the plugin-backed create and the plain-column patch —
 * because `metadata` is one column with two doors.
 */
function assertClientMetadata(metadata: unknown): void {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
  const signIn = (metadata as Record<string, unknown>).signIn;
  if (signIn === undefined) return;
  try {
    assertSignInPolicy(signIn);
  } catch (e) {
    throw new HTTPException(400, { message: e instanceof Error ? e.message : 'invalid signIn policy' });
  }
}

/** A machine client's ceiling, as an operator picks it — a subset of `MACHINE_SCOPES`. */
const clientCredentialsScopes = z.array(z.string().min(1)).min(1);

/**
 * A new client, as the console registers one. Two shapes, told apart by `application_type`
 * (`clientCreateSchema`), and both STRICT: a key that is not listed is refused rather than
 * passed on to the plugin, which would otherwise accept it.
 *
 *   - `web` / `native` — a relying party a PERSON signs into. It needs somewhere to send them
 *     back, so `redirect_uris` is required, and it never carries machine scopes. The type may
 *     be left out, as before this schema existed; the plugin then treats it as `web`.
 *   - `machine` — an unattended client (`client_credentials`). Nobody signs into it, so there
 *     is nothing to redirect to, consent to skip, sign out of or restrict the sign-in of, and
 *     each of those keys is refused rather than ignored. It always has a secret (the plugin
 *     mints one for a confidential client) and must name the scopes it may hold.
 */
const clientCreateBase = z.object({
  client_name: z.string().min(1),
  logo_uri: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  disabled: z.boolean().optional(),
});

const relyingPartyCreate = clientCreateBase
  .extend({
    application_type: z.enum(['web', 'native']).optional(),
    redirect_uris: z.array(z.string().min(1)).min(1),
    skip_consent: z.boolean().optional(),
    enable_end_session: z.boolean().optional(),
    post_logout_redirect_uris: z.array(z.string().min(1)).optional(),
    backchannel_logout_uri: z.string().min(1).optional(),
    token_endpoint_auth_method: z.enum(['client_secret_basic', 'client_secret_post', 'none']).optional(),
  })
  .strict();

const machineCreate = clientCreateBase
  .extend({
    application_type: z.literal('machine'),
    client_credentials_scopes: clientCredentialsScopes,
  })
  .strict();

/**
 * Which of the two a body is held to. Chosen by hand rather than by a `z.union`, so a refused
 * body is told what IT got wrong, not every way it fails to be the other kind as well.
 */
const clientCreateSchema = (body: unknown) =>
  (body as { application_type?: unknown } | null)?.application_type === 'machine' ? machineCreate : relyingPartyCreate;

/** What a client's `metadata` may not say on a machine client: it has no sign-in to restrict. */
function assertMachineMetadata(metadata: Record<string, unknown> | undefined): void {
  if (metadata && 'signIn' in metadata) {
    throw new HTTPException(400, { message: 'a machine client has no sign-in, so it takes no signIn policy' });
  }
}

/**
 * Hold machine scopes to the issuer's ceiling — `MACHINE_SCOPES`, read live, on the way in.
 * The plugin checks the same list at registration but not on our PATCH, which writes the
 * column itself, so this one function answers for both doors. A missing or refused ceiling is
 * a 409 naming the key: the request is fine, the issuer is not set up to honour it.
 */
function assertWithinMachineScopes(cfg: Record<string, string | undefined>, scopes: string[]): void {
  const ceiling = machineScopesOf(cfg[MACHINE_SCOPES]);
  if (ceiling.error) throw new HTTPException(409, { message: ceiling.error });
  if (!ceiling.scopes.length) {
    throw new HTTPException(409, {
      message: `${MACHINE_SCOPES} is not set, so this issuer grants no machine scopes and a machine client could never get a token`,
    });
  }
  const outside = scopes.filter((s) => !ceiling.scopes.includes(s));
  if (outside.length) {
    throw new HTTPException(400, { message: `not in ${MACHINE_SCOPES}: ${outside.join(', ')}` });
  }
}

const clientPatch = z
  .object({
    client_name: z.string().min(1),
    logo_uri: z.string(),
    metadata: z.record(z.string(), z.unknown()),
    skip_consent: z.boolean(),
    disabled: z.boolean(),
    /**
     * `machine` is accepted only as a restatement: a client's kind is fixed when it is
     * registered (see the route), so this names the kind it already is or is refused.
     */
    application_type: z.enum(['web', 'native', 'machine']),
    client_credentials_scopes: clientCredentialsScopes,
    redirect_uris: z.array(z.string().min(1)).min(1),
    enable_end_session: z.boolean(),
    /**
     * Unlike `redirect_uris`, an EMPTY list is meaningful and allowed: a client may end a
     * session without being sent anywhere afterwards, and clearing the list is how an
     * operator withdraws a target that has moved.
     */
    post_logout_redirect_uris: z.array(z.string().min(1)),
    /** `null` clears it: this client is then told nothing by the plugin's own sender. */
    backchannel_logout_uri: z.string().min(1).nullable(),
  })
  .partial();

/**
 * One upstream provider, as the dashboard sends it.
 *
 * `clientSecret` is optional and, when present, must be non-empty: an empty string arriving
 * from an untouched form field would otherwise overwrite a working credential with nothing.
 * Absent means keep; the route refuses absence on a first save.
 */
const providerPut = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1).optional(),
  tenantId: z.string().nullable().optional(),
  /** Generic rows only: the upstream's issuer URL. Required there, refused on a catalogue id. */
  issuer: z.string().min(1).nullable().optional(),
  /** Generic rows only: what the login button says. */
  label: z.string().min(1).max(60).nullable().optional(),
  allowSignup: z.boolean(),
  trustEmail: z.boolean(),
  disabled: z.boolean(),
});

/**
 * BankID's configuration, as the panel sends it. Same convention as the OAuth providers for
 * credential fields: absent means "keep the stored one", and empty strings are refused rather
 * than read as an instruction to clear a working credential. `caCert: null` is the one
 * explicit clear — it removes a trust-anchor override, falling back to the embedded root.
 */
const bankidPut = z.object({
  environment: z.enum(['test', 'production']),
  clientCert: z.string().min(1).optional(),
  clientKey: z.string().min(1).optional(),
  caCert: z.string().min(1).nullable().optional(),
  allowSignup: z.boolean(),
  requireEmail: z.boolean().optional(),
  disabled: z.boolean(),
});

/**
 * The redirect-URI rule the plugin applies at registration, applied again here because an
 * edit does not pass through the plugin. A `web` client must use HTTPS off loopback; a
 * `native` one may use HTTP loopback or a private-use scheme. Getting this wrong does not
 * fail loudly — it registers fine and the authorize request is refused later, at the point
 * where a person is trying to sign in.
 */
function assertRedirectUri(value: string, applicationType: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HTTPException(400, { message: `'${value}' is not an absolute URI` });
  }
  if (url.hash) throw new HTTPException(400, { message: `'${value}' must not carry a fragment` });
  if (applicationType === 'web' && url.protocol === 'http:' && !isHttpsOrLoopback(url)) {
    throw new HTTPException(400, {
      message: `web clients require https redirect URIs on non-loopback hosts: ${value}`,
    });
  }
}

/**
 * The rule for a GENERIC provider's issuer URL. HTTPS, because the discovery document fetched
 * from it decides where this issuer sends people and their authorization codes — with the
 * loopback exception every other rule here grants, so a local Keycloak works in dev. No
 * query, fragment or credentials: an issuer is an origin plus an optional path (RFC 8414),
 * and anything after that is a pasted authorize URL, not an issuer. The predicate is
 * `@substrat-run/oidc-rp`'s own `issuerRefusal`, which discovery applies again, so the save can
 * never admit an issuer the discovery read then refuses. The value is not echoed back: it may
 * carry a password.
 */
function assertIssuerUrl(value: string): void {
  const refusal = issuerRefusal(value);
  if (refusal) {
    throw new HTTPException(400, {
      message: `${refusal} — an issuer URL is https (or http on loopback), with no query, fragment or credentials`,
    });
  }
}

/**
 * Where this issuer itself posts a logout token. The plugin holds the same rule at registration, and
 * an edit does not pass through it: https, a public DNS name, no credentials and no fragment. The
 * request leaves from this server, so an address inside a network is refused too. The value is not
 * echoed back: it may carry a password.
 */
function assertBackchannelLogoutUri(value: string): void {
  const refuse = (why: string): never => {
    throw new HTTPException(400, { message: `backchannel_logout_uri ${why}` });
  };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('must be an absolute URL');
  }
  if (value.includes('#')) refuse('must not carry a fragment');
  if (url.protocol !== 'https:') refuse('must use https');
  if (url.username || url.password) refuse('must not carry credentials');
  if (isEgressAddressLiteral(url.hostname) || matchesOutboundHost(url.hostname, platformEgressDeny([])) || !outboundHost.safeParse(url.hostname).success) {
    refuse('must name a public host');
  }
}

const HTML_ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => HTML_ESCAPE[ch]!);
}

function parsedBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HTTPException(400, {
      message: result.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; '),
    });
  }
  return result.data;
}

export function createAdminApi(deps: AdminApiDeps): Hono {
  const app = new Hono();
  const people = deps.people ?? localPeople(deps.sql);

  /** The gate. Identical to the dashboard's own: a Better Auth session holding `admin`. */
  app.use('*', async (c, next) => {
    const session = await deps.session(c.req.raw.headers);
    if (!session) throw new HTTPException(401, { message: 'sign in first' });
    if (session.role !== 'admin') throw new HTTPException(403, { message: 'administrator role required' });
    await next();
  });

  const settingsView = () => {
    const cfg = deps.effectiveCfg();
    const machine = machineScopesOf(cfg[MACHINE_SCOPES]);
    return {
      allowSignup: isTruthy(cfg[ALLOW_SIGNUP]),
      accountLinking: accountLinkingMode(cfg[ACCOUNT_LINKING]),
      /**
       * What a machine client may be granted — `MACHINE_SCOPES`, however it was set (a var, the
       * platform's Env tab, or the PATCH below). A refused value is `[]` plus the reason, so the
       * console can say why it has nothing to offer; only a value set outside the console can be
       * refused, since the PATCH will not store one.
       */
      machineScopes: machine.scopes,
      machineScopesError: machine.error,
      /** The issuer's theme file, as served: a value set elsewhere and refused reads as `{}`. */
      issuerTheme: issuerTheme(cfg[ISSUER_THEME]),
      defaultLocale: issuerLocale(cfg[ISSUER_LOCALE]),
    };
  };

  app.get('/settings', (c) => c.json(settingsView()));

  /** The version this issuer is serving (`src/log.ts`): the id every log line carries. */
  app.get('/version', (c) => c.json({ versionId: servedVersion() }));

  /**
   * A real PATCH: every field is optional and only what arrives is written, so a panel that
   * changes the linking mode does not have to restate the sign-up decision it did not touch —
   * and cannot revert it by echoing a stale copy. An empty body is refused rather than
   * answered 200, which would report success for a request that set nothing.
   *
   * `machineScopes` replaces the whole `MACHINE_SCOPES` ceiling, and is judged here, before
   * anything is written: a list the reader would refuse is a 400 naming why, never a stored
   * value that every machine client then reads as none. Dropping a scope stops the token
   * endpoint minting it on the next request; a token already issued is not revoked and stays
   * valid until it expires.
   */
  app.patch('/settings', async (c) => {
    const parsed = z
      .object({
        allowSignup: z.boolean().optional(),
        accountLinking: z.enum(['link', 'block']).optional(),
        machineScopes: z.array(z.string()).optional(),
        issuerTheme: z.unknown().optional(),
        defaultLocale: z.enum(LOCALES).optional(),
      })
      .refine((v) => Object.values(v).some((field) => field !== undefined), {
        message: 'name at least one setting to change',
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      throw new HTTPException(400, {
        message: parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; '),
      });
    }
    const machine = parsed.data.machineScopes && machineScopesValue(parsed.data.machineScopes);
    if (machine && 'error' in machine) throw new HTTPException(400, { message: machine.error });
    // Judged whole, where a read drops one bad key: here someone is waiting to hear about it.
    const theme = parsed.data.issuerTheme;
    if (theme !== undefined && themeProblems(theme).length) {
      throw new HTTPException(400, { message: themeProblems(theme).join('; ') });
    }
    putDeliveredConfig(deps.sql, [
      ...(theme !== undefined ? [{ key: ISSUER_THEME, value: JSON.stringify(theme) }] : []),
      ...(parsed.data.defaultLocale !== undefined ? [{ key: ISSUER_LOCALE, value: parsed.data.defaultLocale }] : []),
      ...(machine ? [{ key: MACHINE_SCOPES, value: machine.value }] : []),
      ...(parsed.data.allowSignup !== undefined
        ? [{ key: ALLOW_SIGNUP, value: boolValue(parsed.data.allowSignup) }]
        : []),
      ...(parsed.data.accountLinking !== undefined
        ? [{ key: ACCOUNT_LINKING, value: parsed.data.accountLinking }]
        : []),
    ]);
    return c.json(settingsView());
  });

  /* ---- the page template (#3350, `page-template.ts`) ---- */

  /**
   * The console's door to the install's page template: the same bodies, statuses and messages
   * as Auth0's `/api/v2/branding/templates/universal-login`, which a machine client uses
   * (`management-api.ts`), so the two are one contract. `{ body }` on a read, 404 when there is
   * none; a write answers 201 when it created the template and 204 when it replaced it.
   */
  const TEMPLATE_PATH = '/branding/templates/universal-login';
  const adminActor = async (headers: Headers) => ({ admin: (await deps.session(headers))?.sub ?? 'unknown' });

  app.get(TEMPLATE_PATH, (c) => {
    const template = readPageTemplate(deps.sql);
    if (template === null) throw new HTTPException(404, { message: 'Template does not exist.' });
    return c.json({ body: template });
  });

  app.put(TEMPLATE_PATH, async (c) => {
    const parsed = templateFromBody(c.req.header('content-type'), await c.req.text());
    if ('error' in parsed) throw new HTTPException(400, { message: parsed.error });
    const saved = await saveTemplate(deps.sql, parsed.template, await adminActor(c.req.raw.headers));
    if ('problems' in saved) throw new HTTPException(400, { message: saved.problems.join(' ') });
    return c.body(null, saved.outcome === 'created' ? 201 : 204);
  });

  app.delete(TEMPLATE_PATH, async (c) => {
    removeTemplate(deps.sql, await adminActor(c.req.raw.headers));
    return c.body(null, 204);
  });

  /**
   * The editor's live preview: a draft drawn for one screen and language, as a whole page, with
   * the issuer's own theme, a sample application and (on the consent screen) a sample person.
   * The console posts a FORM into an iframe, so the page loads at a real URL on this origin and
   * the sign-in app inside it boots as it would on the hosted page; the mount point names the
   * screen to draw (`data-preview-screen`), since a preview has no authorize request to draw
   * it from.
   *
   * A form post is a simple request, so the origin is checked: only this origin's console may
   * ask. A draft that does not render answers a page saying why, never an error status, because
   * the iframe is where the editor shows it.
   */
  app.post(`${TEMPLATE_PATH}/preview`, async (c) => {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) throw new HTTPException(403, { message: 'cross-origin preview refused' });
    const type = c.req.header('content-type') ?? '';
    const raw = await c.req.text();
    let fields: Record<string, unknown>;
    try {
      fields = type.includes('application/json') ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      throw new HTTPException(400, { message: 'the body must be a form or JSON' });
    }
    const screen = isScreenName(fields.screen) ? fields.screen : 'login';
    const locale = supportedLocale(typeof fields.locale === 'string' ? fields.locale : null) ?? 'en';
    const template = typeof fields.template === 'string' ? fields.template : readPageTemplate(deps.sql);
    const notice = (message: string) =>
      c.body(
        `<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;margin:24px;color:#7a1f1f"><p>${escapeHtml(message)}</p></body>`,
        200,
        { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'cache-control': 'no-store' },
      );
    if (!template) return notice('No template is set: the screens are drawn with the built-in page.');
    const { theme } = clientBranding(deps.sql, CONSOLE_CLIENT_ID, deps.effectiveCfg()[ISSUER_THEME]);
    const variables = sampleVariables(screen, locale, screen === 'consent', theme);
    const page = templatedPage(template, variables, imageOrigins(variables), deps.indexHtml?.(), { screen });
    if ('error' in page) return notice(`This template does not render on the ${screen} screen: ${page.error}`);
    return c.body(page.html, 200, page.headers);
  });

  /* ---- the Username-Password connection ---- */

  /**
   * The password connection's own settings (`src/database-connection.ts`, #3344) — what this
   * connection does, kept on the connection rather than among the issuer-wide keys `/settings`
   * carries. `requireEmailVerificationSource` says where the effective value came from: the
   * connection itself, the deprecated `REQUIRE_EMAIL_VERIFICATION` key it still falls back to,
   * or the default (off).
   */
  app.get(`/connections/${PASSWORD_METHOD}`, (c) => c.json(databaseConnectionSettings(deps.sql, deps.effectiveCfg())));

  /**
   * A partial PATCH, like `/settings`: only what arrives is written. The first write gives the
   * connection a value of its own, and from then on the env key is not read for it. Better Auth
   * is rebuilt per request, so the change decides the very next sign-up or sign-in.
   */
  app.patch(`/connections/${PASSWORD_METHOD}`, async (c) => {
    const input = parsedBody(
      z
        .object({ requireEmailVerification: z.boolean().optional() })
        .strict()
        .refine((v) => v.requireEmailVerification !== undefined, { message: 'name at least one setting to change' }),
      await c.req.json().catch(() => null),
    );
    putDatabaseConnection(deps.sql, input);
    return c.json(databaseConnectionSettings(deps.sql, deps.effectiveCfg()));
  });

  /* ---- the upstream identity providers ---- */

  /**
   * The catalogue and what is configured against it, in one read — the panel needs both to
   * draw itself, and they are meaningless apart. The client secret is not here and cannot be
   * asked for: it is a live credential this issuer presents to the upstream, so `clientSecretSet`
   * is the only thing said about it, exactly as `client_secret_set` is for a relying party.
   */
  /**
   * Refuse to take a sign-in method away from an application that has no other one. Called
   * synchronously right before the write, so what it judged is what is written.
   *
   * Only applications that have a way in NOW and would lose it are counted, so one that is
   * already shut out never blocks the change that repairs it. Swapping one provider for
   * another works in the order the message gives: the new one on, the applications given it,
   * then the old one off. An application that is itself off is not counted either, which is
   * what leaves a way to drop a provider at once.
   */
  const assertNobodyLockedOut = (providerId: string, verb: string) => {
    const offered = deps.offeredProviders();
    const losing = clientsLosingSignIn(deps.sql, offered, offered.filter((p) => p.id !== providerId));
    if (!losing.length) return;
    const named = losing.slice(0, 5).map((client) => `'${client.name}'`).join(', ');
    throw new HTTPException(409, {
      message:
        `'${providerId}' cannot be ${verb}: nobody could sign in to ${named}` +
        `${losing.length > 5 ? ` and ${losing.length - 5} more` : ''} without it. ` +
        'Give them another sign-in method first (or turn those applications off), then try again',
    });
  };

  app.get('/providers', (c) =>
    c.json({
      catalogue: PROVIDER_CATALOGUE,
      providers: readProviders(deps.sql).map((row) => ({
        ...toWireProvider(row),
        /** Delivered by the platform (#1544): a switch, not a credential form. */
        platform: isPlatformRow(row, relayClientId(deps.sql)),
      })),
      /** Whether this install can ask for platform sign-in, and how its last attempt went. */
      platformSignIn: deps.socialRelayHeal
        ? { clientHeld: relayClientId(deps.sql) !== null, last: readHealRecord(deps.sql) }
        : null,
    }),
  );

  /**
   * The operator's "Set up platform sign-in": claim an attempt and hand the worker what it needs
   * to make it (`routes.ts`, which asks the platform from its own request path). The gate above
   * is the one editing a provider passes. Not debounced — pressing it is the deliberate ask.
   */
  app.post('/social-relay/sync', (c) => {
    const claim = deps.socialRelayHeal?.claim() ?? null;
    if (!claim) return refuseStatus(c, 501, 'platform sign-in is not available on this issuer');
    return c.json(claim);
  });

  /**
   * Add or edit one upstream. A PUT because the id is the operator's choice — from the closed
   * catalogue, or a slug they named a GENERIC OIDC provider themselves — rather than something
   * minted here: enabling Microsoft twice is enabling it once.
   *
   * The id decides which kind of row this is, and there are three. A BUILT-IN catalogue id
   * takes no issuer — the library owns those endpoints. A NAMED generic catalogue id
   * (`issuerField`, i.e. Supabase) requires one and gets its label from the catalogue. Any
   * other id is an UNNAMED generic provider and must bring both. The id is refused where it
   * would collide with a provider Better Auth ships built-in — a generic row named `gitlab`
   * would silently shadow the real GitLab.
   *
   * `clientSecret` is optional on an edit and absent means "keep the stored one", so changing a
   * tenant id or a toggle does not require re-pasting a credential the operator may not have
   * kept. It is required the first time, which is where `upsertProvider` refuses.
   */
  app.put('/providers/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    const input = parsedBody(providerPut, await c.req.json().catch(() => null));
    // A row the platform delivered (#1544): the credential, issuer, label and endpoints are the
    // platform's and are re-delivered on every reconcile, so an edit to them would be undone
    // without a word. The operator's three decisions are the whole of what a save changes.
    const platformRow = readProvider(deps.sql, providerId);
    if (platformRow && isPlatformRow(platformRow, relayClientId(deps.sql))) {
      if (input.disabled) assertNobodyLockedOut(providerId, 'switched off');
      upsertProvider(
        deps.sql,
        providerId,
        {
          clientId: platformRow.client_id,
          issuer: platformRow.issuer,
          label: platformRow.label,
          endpoints: platformRow.endpoints ? (JSON.parse(platformRow.endpoints) as ProviderEndpoints) : null,
          tenantId: null,
          allowSignup: input.allowSignup,
          trustEmail: input.trustEmail,
          disabled: input.disabled,
        },
        platformRow,
      );
      return c.json({ ...toWireProvider(readProvider(deps.sql, providerId)!), platform: true });
    }
    const descriptor = descriptorOf(providerId);
    if (descriptor?.issuerField) {
      // A NAMED generic entry (Supabase): the catalogue owns the id, the button label and the
      // console string, and the operator owns the one thing this file cannot know — which
      // project. So it is a generic row in every other respect, and takes the same issuer
      // rule, the same save-time discovery and the same `genericOAuth` mounting.
      if (!input.issuer) {
        throw new HTTPException(400, { message: `'${providerId}' needs an issuer URL — ${descriptor.issuerField.label}` });
      }
      assertIssuerUrl(input.issuer);
      // Neither is the operator's to give: the label is the catalogue's, and the directory
      // field is Entra's — an issuer URL already names one directory.
      input.label = descriptor.label;
      input.tenantId = null;
    } else if (descriptor) {
      // Loudly, not silently dropped: an issuer arriving with a built-in catalogue id means
      // the caller thinks it is configuring endpoints that the library will never read.
      if (input.issuer) {
        throw new HTTPException(400, { message: `'${providerId}' is a built-in provider and does not take an issuer URL` });
      }
    } else {
      if (isReservedProviderId(providerId)) {
        throw new HTTPException(400, {
          message: `'${providerId}' is a provider Better Auth ships built-in — a custom provider cannot take its name`,
        });
      }
      // The other namespace an id can collide with: the sign-in-method stamp a session
      // carries (`src/sign-in-policy.ts`). `password` is not a built-in provider, so nothing
      // above stops it — and an upstream registered under that id would land on
      // `/callback/password` and stamp its sessions the way a password sign-in is stamped,
      // which a password-only client policy would then admit wholesale.
      if (isReservedMethodId(providerId)) {
        throw new HTTPException(400, {
          message: `'${providerId}' is how this issuer names a sign-in that is not an upstream provider — a custom provider cannot take its name`,
        });
      }
      if (!GENERIC_ID_PATTERN.test(providerId)) {
        throw new HTTPException(400, {
          message: `'${providerId}' is not a usable provider id — lowercase letters, digits and hyphens, up to 40 characters (it becomes the callback path segment)`,
        });
      }
      if (!input.issuer) {
        throw new HTTPException(400, { message: `'${providerId}' is not in the catalogue — a custom provider needs an issuer URL` });
      }
      if (!input.label?.trim()) {
        throw new HTTPException(400, { message: 'a custom provider needs a label for its sign-in button' });
      }
      assertIssuerUrl(input.issuer);
      // The directory field is Entra's; a generic provider's issuer already names one.
      input.tenantId = null;
    }
    const existing = readProvider(deps.sql, providerId);
    if (!input.clientSecret && !existing) {
      throw new HTTPException(400, { message: 'a client secret is required to enable a provider' });
    }
    let endpoints: ProviderEndpoints | null = null;
    if (input.issuer) {
      // Discovery, resolved HERE and stored on the row — never at runtime (see
      // `resolveIssuerEndpoints` for why that is load-bearing). Re-resolved when the issuer
      // changes and kept otherwise, so flipping a toggle does not depend on the upstream
      // being reachable at that moment.
      // A stored document that no longer passes the rule is re-discovered too, so saving the
      // row is what brings a provider back once its upstream serves a usable document.
      const issuerChanged = input.issuer.trim() !== existing?.issuer;
      if (issuerChanged || !existing?.endpoints || genericEndpointsRefusal(existing) !== null) {
        try {
          endpoints = await resolveIssuerEndpoints(input.issuer.trim());
        } catch (e) {
          throw new HTTPException(400, {
            message: `the issuer's discovery document could not be used: ${e instanceof Error ? e.message : String(e)}`,
          });
        }
      } else {
        endpoints = JSON.parse(existing.endpoints) as ProviderEndpoints;
      }
    }
    if (input.disabled) assertNobodyLockedOut(providerId, 'switched off');
    upsertProvider(deps.sql, providerId, { ...input, endpoints }, existing);
    return c.json(toWireProvider(readProvider(deps.sql, providerId)!), existing ? 200 : 201);
  });

  /**
   * Remove an upstream — the credential goes with the row, and this issuer stops offering the
   * button. Accounts already linked to it are NOT touched: a `user`/`account` pair is the
   * person's identity here, not the provider's, and deleting people is the admin API's verb.
   * Re-adding the provider under the same id later re-links them by `(provider_id, account_id)`.
   */
  app.delete('/providers/:providerId', (c) => {
    const providerId = c.req.param('providerId');
    const row = readProvider(deps.sql, providerId);
    if (!row) {
      throw new HTTPException(404, { message: `provider '${providerId}' is not configured` });
    }
    // The platform would deliver it again on its next reconcile, so removing it is not a thing
    // this screen can do. Switching it off is, and keeps the operator's decisions.
    if (isPlatformRow(row, relayClientId(deps.sql))) {
      throw new HTTPException(409, { message: `'${providerId}' is provided by the platform — switch it off instead of removing it` });
    }
    assertNobodyLockedOut(providerId, 'removed');
    deleteProvider(deps.sql, providerId);
    return c.json({ deleted: providerId });
  });

  /* ---- BankID ---- */

  /**
   * BankID is configured beside the OAuth upstreams but not among them (`src/bankid.ts` for
   * why: no client id, no redirect — a certificate and two decisions). One read, one PUT, one
   * DELETE, singleton by nature, and a connection test. The key material goes in and never
   * comes back out.
   *
   * `transport` is how this runtime presents the certificate — `direct`, through the platform
   * relay's `hop`, or `none` — so the panel can say why BankID is not offered instead of
   * claiming it is.
   */
  const bankidView = (cfg: BankIdConfig) => ({
    ...toWireBankId(cfg),
    transport: deps.bankidTransport?.(cfg)?.kind ?? 'none',
  });

  /** Run the connection test against `cfg` and record it. A runtime with no transport records that. */
  const testBankId = async (cfg: BankIdConfig) => {
    const transport = deps.bankidTransport?.(cfg);
    const probe = transport ? await probeBankId(transport.transport, bankIdApiUrl(cfg.environment)) : untestableBankId();
    return recordBankIdProbe(deps.sql, probe, cfg) ?? cfg;
  };

  app.get('/bankid', (c) => {
    const cfg = readBankIdConfig(deps.sql);
    return c.json({ bankid: cfg ? bankidView(cfg) : null });
  });

  app.put('/bankid', async (c) => {
    const input = parsedBody(bankidPut, await c.req.json().catch(() => null));
    const existing = readBankIdConfig(deps.sql);
    // The certificate and its key replace each other only AS A PAIR: accepting one half
    // would merge it with the stored other half, and a mismatched pair does not fail here —
    // it fails as a refused TLS handshake the next time someone tries to sign in.
    if ((input.clientCert === undefined) !== (input.clientKey === undefined)) {
      throw new HTTPException(400, {
        message: 'the client certificate and key replace each other as a pair — paste both, or neither',
      });
    }
    if (!input.clientCert && !existing) {
      throw new HTTPException(400, { message: 'a client certificate and key are required to enable BankID' });
    }
    if (input.disabled) assertNobodyLockedOut(BANKID_METHOD, 'switched off');
    let saved = putBankIdConfig(deps.sql, input, existing);
    // A changed connection — certificate, key, root or environment — is tested as it is saved:
    // the answer shows on the page now rather than at the first person's sign-in, and through
    // the relay BankID is not offered until it passes.
    if (!existing || !sameBankIdConnection(existing, saved)) saved = await testBankId(saved);
    return c.json(bankidView(saved), existing ? 200 : 201);
  });

  /** Test the connection with the stored certificate: the call a sign-in makes, minus the order. */
  app.post('/bankid/test', async (c) => {
    const cfg = readBankIdConfig(deps.sql);
    if (!cfg) throw new HTTPException(404, { message: 'BankID is not configured' });
    return c.json(bankidView(await testBankId(cfg)));
  });

  app.delete('/bankid', (c) => {
    if (!readBankIdConfig(deps.sql)) throw new HTTPException(404, { message: 'BankID is not configured' });
    assertNobodyLockedOut(BANKID_METHOD, 'removed');
    deleteBankIdConfig(deps.sql);
    return c.json({ deleted: 'bankid' });
  });

  /* ---- Email provider ---- */

  /**
   * The issuer's own email provider (`src/email-provider.ts`): its mail through the organisation's
   * Microsoft 365, set up here as an Auth0 tenant's email provider is set up in Auth0. One read,
   * one PUT, one DELETE, a connection test (sign-in only) and a test mail to the administrator
   * asking. Key material and the client secret go in and never come back; the public certificate
   * does, for the administrator to upload to the app registration.
   */
  const emailRuntime = (url: string): EmailProviderRuntime => ({
    ...(deps.emailProvider ?? defaultEmailProviderRuntime()),
    // The name Entra shows beside the certificate's thumbprint: which issuer it belongs to.
    commonName: `Sign-in ${new URL(url).host}`,
  });
  const notConfigured = () => new HTTPException(404, { message: 'no email provider is configured' });

  app.get('/email-provider', async (c) => {
    const cfg = readEmailProvider(deps.sql);
    return c.json({ emailProvider: cfg ? await toWireEmailProvider(cfg) : null });
  });

  app.put('/email-provider', async (c) => {
    const input = parsedBody(emailProviderPut, await c.req.json().catch(() => null));
    try {
      const { config, created } = await putEmailProvider(deps.sql, input, emailRuntime(c.req.url));
      return c.json(await toWireEmailProvider(config), created ? 201 : 200);
    } catch (e) {
      if (e instanceof EmailProviderRefusal) throw new HTTPException(e.status, { message: e.message });
      throw e;
    }
  });

  /** Sign in with the stored credential and record Microsoft's answer. Sends nothing. */
  app.post('/email-provider/test', async (c) => {
    const cfg = await testEmailProvider(deps.sql, emailRuntime(c.req.url));
    if (!cfg) throw notConfigured();
    return c.json(await toWireEmailProvider(cfg));
  });

  /**
   * Send a test mail through the stored provider, switched on or not, to the administrator asking
   * — only to their own address, so the panel is not a way to send mail as the organisation to
   * anybody. Signing in proves the app registration; only a send proves Exchange lets it send as
   * the From address.
   */
  app.post('/email-provider/test-mail', async (c) => {
    const session = await deps.session(c.req.raw.headers);
    if (!session?.email) throw new HTTPException(400, { message: 'your account has no email address to send the test mail to' });
    if (!readEmailProvider(deps.sql)) throw notConfigured();
    const issuer = deps.effectiveCfg().PUBLIC_ORIGIN ?? new URL(c.req.url).origin;
    const cfg = await sendTestMail(deps.sql, session.email, issuer, emailRuntime(c.req.url));
    if (!cfg) throw notConfigured();
    return c.json(await toWireEmailProvider(cfg));
  });

  app.delete('/email-provider', (c) => {
    if (!readEmailProvider(deps.sql)) throw notConfigured();
    deleteEmailProvider(deps.sql);
    return c.json({ deleted: 'email-provider' });
  });

  /**
   * Every registered client, newest first, in the plugin's own wire shape. The secret is
   * never here: `storeClientSecret` defaults to `hashed`, so the stored value is not the
   * credential and could not be returned even deliberately — `client_secret_set` is the only
   * honest thing to say about it.
   */
  app.get('/clients', (c) => {
    const rows = deps.sql
      .exec(`SELECT ${CLIENT_COLUMNS} FROM oauth_client ORDER BY created_at DESC`)
      .toArray() as unknown as ClientRow[];
    const offered = deps.offeredProviders();
    return c.json({ clients: rows.map((row) => toWireClient(row, offered)) });
  });

  /**
   * Register a client, and hand back the secret the plugin minted. This proxies
   * `auth.api.adminCreateOAuthClient` rather than letting the browser call it, because the
   * plugin marks that endpoint `SERVER_ONLY`: it is the variant that can set `skip_consent`,
   * and a consent-skipping client is not something a browser gets to create directly. The
   * request's own headers go through, so the plugin re-checks the session and
   * `clientPrivileges` itself — this middleware is a gate in front of a gate, not instead of
   * one.
   */
  app.post('/clients', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const draft = parsedBody<z.infer<typeof relyingPartyCreate> | z.infer<typeof machineCreate>>(
      clientCreateSchema(raw),
      raw,
    );
    assertClientMetadata(draft.metadata);
    let body: Record<string, unknown> = draft;
    if (draft.application_type === 'machine') {
      assertMachineMetadata(draft.metadata);
      assertWithinMachineScopes(deps.effectiveCfg(), draft.client_credentials_scopes);
      /**
       * The plugin's spelling of a machine client (see `isMachineGrant`): `web`, because the
       * plugin knows no third type and `web` is the confidential one; the one grant; and a
       * secret sent in the Authorization header, the RFC 6749 default every client library
       * speaks. No `response_types` — they belong to the authorization endpoint it never uses.
       */
      body = {
        ...draft,
        application_type: 'web',
        grant_types: ['client_credentials'],
        token_endpoint_auth_method: 'client_secret_basic',
      };
    }
    const created = (await pluginCall(() =>
      deps.auth().adminCreateOAuthClient({ headers: c.req.raw.headers, body }),
    )) as Record<string, unknown>;
    // The plugin answers in its own shape; ours says `machine` where the row does.
    return c.json(
      draft.application_type === 'machine' ? { ...created, application_type: 'machine' } : created,
      201,
    );
  });

  /**
   * Edit a client — including `disabled`, which the plugin's update body does not carry, and
   * including clients this administrator did not register, which every plugin endpoint
   * refuses (see the header). Plain columns only.
   */
  app.patch('/clients/:clientId', async (c) => {
    const clientId = c.req.param('clientId');
    const patch = parsedBody(clientPatch, await c.req.json().catch(() => null));
    // Before anything is read or written: the console's row has no OAuth surface, and
    // this is the one route that could give it one (`CONSOLE_LOCKED_FIELDS`).
    if (isConsoleClient(clientId)) assertConsoleClientPatch(patch);
    const exists = deps.sql
      .exec(
        `SELECT client_id, application_type, redirect_uris, post_logout_redirect_uris, grant_types
           FROM oauth_client WHERE client_id = ?`,
        clientId,
      )
      .toArray()[0] as
      | Pick<ClientRow, 'application_type' | 'redirect_uris' | 'post_logout_redirect_uris' | 'grant_types'>
      | undefined;
    if (!exists) throw new HTTPException(404, { message: `unknown client '${clientId}'` });

    /**
     * A client's KIND is fixed at registration, in both directions. A machine client edited
     * into `web` or `native` would be a redirect-less client a person could be sent through —
     * and, as `native`, a public one that skips consent — with a secret minted for something
     * else; a relying party edited into `machine` would keep its redirect URIs and sign-ins
     * while gaining a grant nobody reviewed. Neither is an edit: register the other kind.
     */
    const machine = isMachineGrant(exists.grant_types);
    if (patch.application_type !== undefined && (patch.application_type === 'machine') !== machine) {
      throw new HTTPException(400, {
        message: machine
          ? 'a machine client cannot become a web or native client — register one instead'
          : 'a web or native client cannot become a machine client — register one instead',
      });
    }
    if (machine) {
      // Each of these is a sign-in's, and a machine client has no sign-in to configure.
      const refused = (['redirect_uris', 'post_logout_redirect_uris', 'backchannel_logout_uri', 'enable_end_session', 'skip_consent'] as const).filter(
        (key) => patch[key] !== undefined,
      );
      if (refused.length) {
        throw new HTTPException(400, { message: `a machine client does not take ${refused.join(', ')}` });
      }
      assertMachineMetadata(patch.metadata);
      if (patch.client_credentials_scopes !== undefined) {
        assertWithinMachineScopes(deps.effectiveCfg(), patch.client_credentials_scopes);
      }
    } else if (patch.client_credentials_scopes !== undefined) {
      throw new HTTPException(400, { message: 'only a machine client takes client_credentials_scopes' });
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.client_name !== undefined) set('name', patch.client_name);
    if (patch.logo_uri !== undefined) set('icon', patch.logo_uri || null);
    if (patch.metadata !== undefined) {
      assertClientMetadata(patch.metadata);
      /**
       * The console gets a second, stricter reading of the same policy: not "is this a
       * policy" but "does it leave a way in HERE". `assertClientMetadata` above passes
       * `{ password: false, providers: ['microsoft'] }` for every client and should — the
       * screen says so when the provider is missing. On this row saying so is not good
       * enough, because the person who would read it is the one who can no longer sign in.
       */
      if (isConsoleClient(clientId)) {
        assertConsolePolicy(
          sanitizeSignInPolicy((patch.metadata as Record<string, unknown>).signIn),
          deps.offeredProviders(),
        );
      }
      set('metadata', JSON.stringify(patch.metadata));
    }
    if (patch.skip_consent !== undefined) set('skip_consent', patch.skip_consent ? 1 : 0);
    if (patch.disabled !== undefined) {
      // The platform turned it off with its app, and turns it back as it was (`pauseManagedClient`).
      if (isPausedClient(deps.sql, clientId)) {
        throw new HTTPException(409, { message: 'this client is off because its app is archived; restoring the app turns it on again' });
      }
      // The same for an app's machine client while the app is suspended (`pauseMachineClient`).
      if (isPausedMachineClient(deps.sql, clientId)) {
        throw new HTTPException(409, { message: 'this machine client is off because its app is suspended; resuming the app turns it on again' });
      }
      set('disabled', patch.disabled ? 1 : 0);
    }
    // A machine client's stored type is the plugin's `web`; restating `machine` writes nothing.
    if (patch.application_type !== undefined && !machine) set('application_type', patch.application_type);
    if (patch.client_credentials_scopes !== undefined) {
      set('client_credentials_scopes', JSON.stringify([...new Set(patch.client_credentials_scopes)]));
    }
    if (patch.enable_end_session !== undefined) set('enable_end_session', patch.enable_end_session ? 1 : 0);
    /**
     * The URI rule is a fact about the PAIR — a list, and the application type that judges it
     * — so a patch naming the type re-judges whichever list it did not replace. Checking only
     * what the request carried would let `application_type: 'web'` on its own move a native
     * client's `http:` callbacks under a rule they fail: a row no registration would have
     * accepted, that nothing afterwards is asked to look at again.
     */
    const type = patch.application_type ?? exists.application_type ?? 'web';
    const assertList = (uris: string[]) => {
      for (const uri of uris) assertRedirectUri(uri, type);
    };
    if (patch.redirect_uris !== undefined) {
      assertList(patch.redirect_uris);
      set('redirect_uris', JSON.stringify(patch.redirect_uris));
    } else if (patch.application_type !== undefined) {
      assertList(jsonColumn<string[]>(exists.redirect_uris, []));
    }
    if (patch.post_logout_redirect_uris !== undefined) {
      // Same rule, and for the same reason: this is a URI the issuer hands to a browser.
      assertList(patch.post_logout_redirect_uris);
      set('post_logout_redirect_uris', JSON.stringify(patch.post_logout_redirect_uris));
    } else if (patch.application_type !== undefined) {
      assertList(jsonColumn<string[]>(exists.post_logout_redirect_uris, []));
    }
    if (patch.backchannel_logout_uri !== undefined) {
      if (patch.backchannel_logout_uri !== null) assertBackchannelLogoutUri(patch.backchannel_logout_uri);
      set('backchannel_logout_uri', patch.backchannel_logout_uri);
    }
    if (!sets.length) throw new HTTPException(400, { message: 'nothing to change' });
    deps.sql.exec(
      `UPDATE oauth_client SET ${sets.join(', ')}, updated_at = ${NOW_MS} WHERE client_id = ?`,
      ...values,
      clientId,
    );
    return c.json(readClient(deps.sql, clientId, deps.offeredProviders()));
  });

  /**
   * Un-register a client, and take what it holds with it.
   *
   * Only ONE of the four tables referencing `oauth_client` declares `ON DELETE CASCADE`
   * (`oauth_client_resource`); the plugin leaves the others plain, so a client with a live
   * token or a standing consent cannot be deleted at all — the foreign key refuses, and the
   * operator sees "FOREIGN KEY constraint failed" instead of a removed application. Deleting
   * the dependents first is therefore not tidying: it is what makes the verb work. It is also
   * the right revocation — `userinfo` authenticates a bearer token against its own row, so a
   * token outliving its client would keep reading user data.
   */
  app.delete('/clients/:clientId', async (c) => {
    const clientId = c.req.param('clientId');
    if (!readClientRow(deps.sql, clientId)) throw new HTTPException(404, { message: `unknown client '${clientId}'` });
    /**
     * The console's row is the issuer's own, not an application anybody registered — and
     * removing it would take the theme and policy an operator put on it while the next boot
     * silently seeded a blank one back. Disabling it is the verb that means what a delete
     * here would be reaching for, and it is reversible.
     */
    if (isConsoleClient(clientId)) {
      throw new HTTPException(409, {
        message: `'${CONSOLE_CLIENT_ID}' is the ${CONSOLE_CLIENT_NAME.toLowerCase()}, not a registered application — disable it instead, which restores this issuer's plain sign-in screen`,
      });
    }
    // What its people hold of it first, wherever each is (K-71), so a forget that throws leaves
    // the client here and a retry reaches it again (`forgetThenRemove`); on one object this is
    // the delete below, done early.
    await people.everywhere('forgetClient', clientId);
    for (const table of ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent']) {
      deps.sql.exec(`DELETE FROM "${table}" WHERE client_id = ?`, clientId);
    }
    deps.sql.exec('DELETE FROM oauth_client WHERE client_id = ?', clientId);
    return c.json({ deleted: clientId });
  });

  /**
   * How ANOTHER person signs in — the one read the user-detail screen needs and Better Auth's
   * admin plugin does not answer. `list-accounts` is scoped to the caller's own session, so an
   * operator asked "why can this person not sign in with Google" and had nowhere to look.
   *
   * The columns are named rather than starred, and the names are the whole security argument:
   * `account` also holds `password` (the bcrypt hash) and the upstream's `access_token`,
   * `refresh_token` and `id_token`. None of them may leave the server, and a `SELECT *` here
   * would put all four on the wire the first time somebody added a field to the screen.
   *
   * `account_id` is included and is not a secret: it is the subject the upstream knows this
   * person by, which is exactly what an operator comparing two Google accounts is looking at.
   *
   * A password row is `provider_id = 'credential'`. It is returned like any other method
   * because the screen has to be able to say "this account has a password" — the fact, never
   * the hash — and `usable` is that fact, in the one shape a browser can be told it.
   */
  app.get('/users/:userId/sign-in-methods', async (c) => {
    const userId = c.req.param('userId');
    const found = await people.ofUser(userId, 'signInMethods', userId);
    // 404 rather than an empty list: "no such person" and "a person with no way in" are
    // different answers, and the second one is a real state an operator has to be able to see.
    if (!found?.exists) throw new HTTPException(404, { message: `unknown user '${userId}'` });
    const { rows } = found;
    return c.json({
      methods: rows.map((row) => ({
        id: row.id,
        provider: row.provider_id,
        accountId: row.account_id,
        createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
        usable: Boolean(row.usable),
      })),
    });
  });

  /**
   * Take one sign-in method away — the write half of the read above, and the other thing
   * Better Auth's `unlink-account` will not do for somebody else: it too is scoped to the
   * caller's own session, so an operator holding "this person's old Google account is not
   * theirs any more" had no lever at all.
   *
   * Two refusals, and both are the point of the endpoint rather than validation around it:
   *
   *  - The row must belong to the user in the path. `account.id` is globally unique, so a
   *    delete keyed on it alone would happily unlink somebody else's method through a URL
   *    naming the person an operator thought they were looking at.
   *  - It must not take away their LAST way in. An account with no method is not a lesser
   *    account, it is one nobody can sign into — recoverable here only by an administrator
   *    setting a password, and not at all by the person themselves.
   *
   * The second refusal is about what is LOST, not about how many rows are left, and the
   * difference is a real state: a `credential` row with no hash (`METHOD_IS_USABLE`) is listed
   * on the screen and is not a way in, so removing it takes nothing away and is exactly the
   * tidying an operator should be able to do — counting rows would refuse it and leave the
   * dead row there with no verb that reaches it.
   *
   * Sessions are deliberately untouched. Removing a method decides how they sign in NEXT
   * time; ending what they are in the middle of is `revoke-user-sessions`, a separate verb an
   * operator may or may not mean — and doing both from one button would take the choice away.
   */
  app.delete('/users/:userId/sign-in-methods/:accountId', async (c) => {
    const userId = c.req.param('userId');
    const accountId = c.req.param('accountId');
    // The guard runs inside the operation, where the person is, so it and the delete are one
    // step there (`removeSignInMethod`); an id carrying no partition is nobody, as on the read.
    const outcome = (await people.ofUser(userId, 'removeSignInMethod', userId, accountId)) ?? { refused: 'no-user' as const };
    if ('refused' in outcome) {
      // Same distinction the read makes: an unknown person and a person with nothing to remove
      // are different answers, and only the first is a 404 on the user.
      if (outcome.refused === 'no-user') throw new HTTPException(404, { message: `unknown user '${userId}'` });
      if (outcome.refused === 'not-theirs') throw new HTTPException(404, { message: `'${userId}' has no sign-in method '${accountId}'` });
      throw new HTTPException(409, {
        message:
          'this is their only way to sign in — set a password or connect another provider first, or remove the account itself',
      });
    }
    const { removed } = outcome;
    // On a partitioned issuer the account was reachable by its provider through a claim (K-71).
    await people.release('provider-account', `${removed.provider_id}:${removed.account_id}`, userId);
    return c.json({ removed: accountId });
  });

  /**
   * Join another account into this one — the operator's answer to one person holding two
   * accounts (a BankID sign-in and a Microsoft one, say), which the person cannot fix from
   * `/account` because each method already belongs to an account. `from`'s sign-in methods
   * move here and `from` is removed; its `sub` retires, so `account-merge.ts` refuses when an
   * app has bound it. One transaction: a refusal or a throw leaves both accounts as they were.
   */
  app.post('/users/:userId/merge', async (c) => {
    const parsed = z.object({ from: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new HTTPException(400, { message: 'body must be { from: <user id> }' });
    if (!people.inOneObject) throw new HTTPException(409, { message: NOT_ACROSS_PARTITIONS });
    const clients = await deps.ended?.clientsOf(parsed.data.from);
    const outcome = wholeOrNotDone('merge by an administrator', () => deps.transaction(() => adminMergeAccounts(deps.sql, c.req.param('userId'), parsed.data.from, wallClock())));
    if ('refused' in outcome) throw new HTTPException(outcome.refused === 'unknown user' ? 404 : 409, { message: outcome.refused });
    await deps.ended?.personEnded(parsed.data.from, clients);
    return c.json({ merged: parsed.data.from, into: outcome.survivor });
  });

  /**
   * Delete a person (#3346) — the console's Remove, in place of Better Auth's
   * `admin/remove-user`, which half-deletes anybody holding an OAuth token or consent and is
   * refused in `auth.ts` for that reason. `user-erasure.ts` says what goes and what stays. One
   * transaction, and one `user deleted` line naming who did it — the issuer keeps no admin table,
   * so its log is the record.
   */
  app.delete('/users/:userId', async (c) => {
    const actor = (await deps.session(c.req.raw.headers))!;
    const userId = c.req.param('userId');
    const clients = await deps.ended?.clientsOf(userId);
    const erased = async () => { await deps.ended?.personEnded(userId, clients); };
    // One transaction on an issuer that is one object; where its people are in partitions, the
    // same steps where each row is (`erasePerson`).
    const outcome = people.inOneObject
      ? wholeOrNotDone('deletion by an administrator', () => deps.transaction(() => adminEraseUser(deps.sql, userId, actor.sub)))
      : await adminErasePerson({ sql: deps.sql, transaction: deps.transaction }, people, userId, actor.sub, erased);
    if ('refused' in outcome) throw new HTTPException(outcome.status, { message: outcome.refused });
    if (people.inOneObject) await erased();
    log.info('user deleted', { userId, by: actor.sub });
    return c.json({ deleted: userId });
  });

  /**
   * People moved here from another issuer, keeping the ids relying parties know them by —
   * `src/user-import.ts` has the rules. A real run is at most `IMPORT_BATCH_LIMIT` people and
   * commits whole; `dryRun: true` checks up to `DRY_RUN_LIMIT` at once without writing.
   */
  app.post('/users/import', async (c) => {
    const body = parsedBody(importBody, await c.req.json().catch(() => null));
    if (!people.inOneObject) throw new HTTPException(409, { message: NOT_ACROSS_PARTITIONS });
    return c.json(importUsers(deps.sql, body, (fn) => deps.transaction(fn)));
  });

  /* ---- the APIs (RFC 8707 resources) this issuer mints access tokens for ---- */

  /**
   * Every `oauth_resource` row. Ownership is the marker `resources.ts` writes into `metadata`
   * (`platformOwnerOf`), the same proof the sync and the preview mint lean on, so the console
   * cannot call a row "platform" that the next delivery would not treat as one.
   *
   * `name` is NOT NULL in the plugin's schema, so the platform sync fills it with the
   * identifier itself; that copy is a placeholder, not a name, and comes back as null.
   * `scopes` is the plugin's `allowed_scopes` (a JSON `string[]`); null there means "no
   * per-resource narrowing", which reads as `[]` here rather than as a list nobody wrote.
   */
  app.get('/resources', (c) => {
    const rows = deps.sql
      .exec('SELECT identifier, name, allowed_scopes, metadata FROM oauth_resource ORDER BY identifier')
      .toArray() as { identifier: string; name: string | null; allowed_scopes: string | null; metadata: unknown }[];
    return c.json({
      resources: rows.map((r) => {
        const owner = platformOwnerOf(r.metadata);
        return {
          identifier: r.identifier,
          name: r.name && !(owner !== null && r.name === r.identifier) ? r.name : null,
          source: owner === null ? ('issuer' as const) : ('platform' as const),
          scopeId: owner,
          scopes: jsonColumn<string[]>(r.allowed_scopes, []),
        };
      }),
    });
  });

  /* ---- what happened when people tried to sign in ---- */

  /**
   * The sign-in log (`src/sign-in-log.ts`) — the read an operator makes when someone says
   * "I cannot sign in with Microsoft".
   *
   * `admin`-gated like everything else here, and that is not ceremony: a row names the relying
   * party someone was trying to reach, the account it resolved to, and the directory this
   * issuer addressed on their behalf. None of it is a credential; all of it is somebody's
   * sign-in activity.
   *
   * `limit`/`before` page by id rather than by offset, because the table is pruned on write —
   * an offset walks rows that have moved underneath the reader. `retention` is sent so the
   * screen can say how far back the log reaches instead of implying it is complete.
   */
  app.get('/sign-in-log', (c) => {
    const parsed = signInLogQuery.safeParse({
      limit: c.req.query('limit'),
      before: c.req.query('before'),
      method: c.req.query('method'),
      outcome: c.req.query('outcome'),
      clientId: c.req.query('client_id'),
      userId: c.req.query('user_id'),
    });
    if (!parsed.success) {
      throw new HTTPException(400, {
        message: parsed.error.issues
          .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
          .join('; '),
      });
    }
    const { attempts, total } = readSignInLog(deps.sql, parsed.data);
    return c.json({ attempts, total, retention: SIGN_IN_LOG_RETENTION });
  });

  /** Succeeded and failed sign-ins per window — the Overview's chart (`countSignInsByWindow`). */
  app.get('/sign-in-log/windows', (c) => {
    const parsed = signInWindowQuery.safeParse({ bounds: c.req.query('bounds') });
    if (!parsed.success) throw new HTTPException(400, { message: parsed.error.issues.map((i) => i.message).join('; ') });
    return c.json({ windows: countSignInsByWindow(deps.sql, parsed.data.bounds), cutAt: signInLogCutAt(deps.sql), retention: SIGN_IN_LOG_RETENTION });
  });

  /**
   * One log entry, with the other hops of the same attempt — what `/logs/<id>` draws. A 404 is
   * the ordinary answer for a link older than the ring, not an error in the link, which is why
   * the console turns it into "pruned" rather than a failure. The id is the table's integer key,
   * so anything else is refused as malformed before it reaches SQL.
   */
  app.get('/sign-in-log/:id', (c) => {
    const raw = c.req.param('id');
    if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new HTTPException(400, { message: 'id: a positive integer' });
    const entry = readSignInLogEntry(deps.sql, Number(raw));
    if (!entry) return problemResponse(c, substratError('not_found', 'not found'));
    return c.json(entry);
  });

  app.onError((err, c) => {
    const status = err instanceof HTTPException ? err.status : err instanceof NotDone ? 503 : 400;
    return c.json({ error: err instanceof Error ? err.message : String(err) }, status);
  });

  return app;
}
