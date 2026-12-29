import { betterAuth, type BetterAuthOptions, type DBAdapter } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { oauthProvider, type ClientMetadataResourceFetch } from '@better-auth/oauth-provider';
import { cimd } from '@better-auth/cimd';
import { base64url, decodeJwt } from 'jose';
import { jwt, signJWT } from 'better-auth/plugins/jwt';
import { admin } from 'better-auth/plugins/admin';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import type { EmailAddress, EmailTransport } from '@substrat-run/adapter-email';
import { TOKEN_EXCHANGE_GRANT_TYPE } from '@substrat-run/contracts';
import { i18n } from '@better-auth/i18n';
import { sv } from '@better-auth/i18n/locales';
import { resetPasswordEmail, verifyEmail, type EmailBrand, type MailStyle } from './email.js';
import { OAUTH_QUERY_AFTER_VERIFICATION } from './email-verification-wire.js';
import { LOCALE_COOKIE, requestLocale, type Locale } from './locale-wire.js';
import { localizedRefusals } from './server-messages.js';
import { legacyAwarePassword } from './legacy-password.js';
import { invitationPlugin } from './invitation-plugin.js';
import { githubEmailPlugin, withGithubEmailFallback } from './github-email-plugin.js';
import { phonePlugin } from './phone-plugin.js';
import type { PhoneVerifier } from './twilio.js';
import { bankidPlugin, type BankIdPluginOptions } from './bankid-plugin.js';
import type { BankIdEmailStepOptions } from './bankid-email-step.js';
import { supabasePlugin, type SupabaseBridgeOptions } from './supabase-plugin.js';
import { policyAdmits, signInMethodOfPath, type SignInPolicy } from './sign-in-policy.js';
import { USER_DELEGATED_SCOPES } from './settings.js';
import { isPlaceholderAddress } from './placeholder-address.js';
import { basicCredentialsOf } from './token-exchange.js';
import type { EndedHere } from './app-logouts.js';
import { diagnoseSignInCallback, recordRefusedCallback, recordSignInException } from './sign-in-diagnostics.js';
import {
  DIRECT_SIGN_IN_PATHS,
  attributedSignInOf,
  authorityOf,
  callbackProviderOf,
  clientIdOfSignedQuery,
  correlationOfState,
  errorOfRedirect,
  refusalOf,
  stateOfAuthorizationUrl,
  type SignInLogger,
} from './sign-in-log.js';
import { log } from './log.js';
import { apiResourceRefusal, listedApiResources, unconsentedApiResource, type OutsideApiGate } from './outside-clients.js';
import { betterAuthRateLimit, limitClientAuth, type AuthRateLimits } from './rate-limits.js';

/**
 * The Better Auth instance that IS this standalone OIDC provider. Runtime-agnostic: the
 * caller supplies the database (a `drizzleAdapter` over a Durable Object's SQLite in the
 * worker, or over better-sqlite3 in the Node dev server) and the email transport, so this
 * one config is the single source of truth for how the issuer behaves in every runtime.
 *
 * Plugins, in order:
 *   - `jwt`           — asymmetric signing keys (JWKS at `/api/auth/jwks`); id_tokens are
 *                       verifiable by any relying party from the public key, never a shared
 *                       secret. This is what makes the issuer consumable by external apps.
 *                       `oauthProvider` REQUIRES it, so it comes first.
 *   - `oauthProvider` — the OAuth 2.1 / OIDC surface: discovery, `/oauth2/authorize`,
 *                       `/oauth2/token`, `/oauth2/userinfo`, introspection, revocation,
 *                       end-session, consent, and the client registry.
 *   - `admin`         — user management API (list/create/ban/role/impersonate) + the `admin`
 *                       role the dashboard gates on. The dashboard signs in HERE (the issuer
 *                       is its own first relying party) and is admin-gated by this role.
 *
 * This was `oidcProvider` from better-auth core until 1.7 removed it (deprecated since 1.6).
 * The replacement is a different plugin, not a rename — six tables instead of three, and a
 * different contract with the pages it redirects to. See `spec/concept.md` for what changed
 * on the wire; the schema is now GENERATED from the plugin's own declarations rather than
 * hand-kept in step (`scripts/gen-schema.mts`).
 */

/** The database argument Better Auth's drizzle adapter accepts — kept structural so this
 *  module imports no runtime-specific (node-only) drizzle driver types. */
export type AuthDatabase = ReturnType<typeof drizzleAdapter>;

/** The requests asking for a verification mail while signed in: the one case where a failed send is reported. */
const signedInResends = new WeakSet<Request>();

/** The routes that send a mail to the address they are given: the library's, and this server's own (GitHub, BankID, invitations). */
const MAIL_SENDING_PATHS = new Set(['/request-password-reset', '/forget-password', '/send-verification-email', '/github-email/send', '/bankid/email/send', '/invitation/create']);

export interface AuthDeps {
  /**
   * Set where mail cannot be sent (a region that offers none). Called, before the account is looked up, by every
   * route that would send a mail, and throws the refusal. Requirement: the answer must be the same whatever
   * address was named, so the refusal itself says nothing about whether an account exists.
   */
  refuseMail?: () => void;
  /** `drizzleAdapter(db, { provider: 'sqlite', schema })` — built by the caller. */
  database: AuthDatabase;
  /** The session-signing / private-key-encryption secret (per-instance, persisted). */
  secret: string;
  /** The canonical issuer origin — Better Auth's baseURL; discovery/token URLs derive from it. */
  baseURL: string;
  /** Origins allowed to drive sign-in (the app itself, plus any first-party surface). */
  trustedOrigins: string[];
  /** The resolved email transport (Cloudflare in prod, mock in dev/tests). */
  transport: EmailTransport;
  /** The sender address for password-reset / verification mail. */
  sender: EmailAddress;
  /** The issuer's default language: for a request offering none we speak, and for no request. */
  defaultLocale?: Locale;
  /** What the issuer's theme contributes to the mail it sends. */
  emailBrand?: EmailBrand;
  /**
   * How CIMD fetches a client's metadata document — injected, because the guarantee it has
   * to make is runtime-specific and this module is runtime-agnostic.
   *
   * The Node dev server passes `@better-auth/cimd/node`, which resolves DNS once and pins
   * the answer. The Durable Object passes `src/cimd-fetch.ts`, which cannot (workerd has no
   * DNS API) and says so. Omit it and CIMD is simply not mounted — an issuer with no way to
   * fetch a document safely must not advertise that it will.
   */
  fetchClientMetadataResource?: ClientMetadataResourceFetch;
  /**
   * May a visitor create their own account? Off unless an operator turns it on (the
   * `ALLOW_SIGNUP` key, settable from the dashboard's Sign-in panel). Off, Better Auth
   * refuses `/sign-up/email` at the endpoint — the SPA hides the screen, and this is what
   * makes hiding it more than decoration. Administrators can always create accounts
   * through the admin API regardless.
   */
  allowSignup?: boolean;
  /**
   * Must a password account's address be verified before it may sign in with the password?
   * Off unless an operator turns it on — the Username-Password connection's own setting
   * (`src/database-connection.ts`, #3344), with the deprecated `REQUIRE_EMAIL_VERIFICATION` key as
   * its fallback. On, sign-up sets no session — the verification link does, and carries someone
   * a relying party sent back to it (`verificationReturnsToClient`) — and an unverified sign-in
   * is refused with a fresh link sent. Only `/sign-in/email` is gated: every other way in
   * proves the person by something other than a password this issuer cannot vouch for.
   */
  requireEmailVerification?: boolean;
  /**
   * The UPSTREAM providers this issuer federates to, built from the `identity_provider` rows
   * by `socialProvidersFrom` — "sign in with Microsoft", enabled by an operator rather than
   * by a deploy. Undefined when none is configured, which is not the same as `{}`: an issuer
   * with no upstream must not advertise one.
   */
  socialProviders?: BetterAuthOptions['socialProviders'];
  /**
   * The upstream providers whose verified email is accepted as proof that the person IS the
   * local account holding that address. Empty by default, and the panel is where an operator
   * says otherwise per provider — see `trustedProvidersFrom`.
   */
  trustedProviders?: string[];
  /**
   * The GENERIC OIDC upstreams — operator-named providers whose endpoints come from their
   * issuer's discovery document, built from the same `identity_provider` rows by
   * `genericProvidersFrom`. Mounted through Better Auth's `genericOAuth` plugin, which
   * registers them as first-class social providers: same `/sign-in/social`, same
   * `/callback/{id}`, and therefore the same `oauth_query` authorize-resume as the catalogue
   * providers. Undefined when none is configured — the plugin is then not mounted at all.
   */
  genericProviders?: GenericOAuthConfig[];
  /**
   * Whether an upstream sign-in may JOIN a local account that already holds the same email
   * address, without anyone being asked. True unless an operator says otherwise — see
   * `accountLinkingMode` in `src/settings.ts` for the two values and why there is no third.
   *
   * False does not disable linking, only the IMPLICIT kind: connecting a provider from inside
   * a session still works, and is the path the refusal names. A session proves the account; a
   * matching address does not.
   */
  autoLinkAccounts?: boolean;
  /**
   * The Supabase LEGACY-secret bridge (`src/supabase-plugin.ts`), mounted only when an
   * operator has configured both halves. Absent, the endpoint does not exist — the same
   * honesty CIMD and BankID keep about a flow that could not finish.
   *
   * Not an alternative to the `supabase` entry in the sign-in providers catalogue but a
   * fallback for the case that entry cannot serve: a project still on the shared HS256 secret,
   * whose OAuth 2.1 server refuses to mint the id_token the redirect flow needs.
   */
  supabase?: SupabaseBridgeOptions;
  /**
   * BankID sign-in (`src/bankid.ts` / `src/bankid-plugin.ts`), mounted only when the caller
   * has both a stored configuration AND a runtime able to present the mTLS client
   * certificate — the Node dev server always, the worker only with an mTLS binding. Absent,
   * the endpoints do not exist, which is the honest version of a flow that could not finish.
   */
  bankid?: Omit<BankIdPluginOptions, 'emailStep'> & {
    /** The required email step (#2939); absent ⇒ a first sign-in mints a placeholder account. */
    requireEmail?: { merge: BankIdEmailStepOptions['merge'] };
  };
  phoneVerifier?: PhoneVerifier;
  /**
   * One relying party's sign-in policy, by client id (`src/sign-in-policy.ts`) — read from
   * the registry by the caller, on the same per-request basis as everything else here, so an
   * operator narrowing a client decides the very next authorize request.
   *
   * A callback rather than the rows, because this module is runtime-agnostic and the two
   * stores are not: the Durable Object reads its own SQLite, the dev server reads
   * better-sqlite3. Undefined ⇒ no client is restricted, and the hook below never runs.
   */
  signInPolicyFor?: (clientId: string) => SignInPolicy | undefined;
  /**
   * The one upstream a client sends everyone straight to (`straightThroughProvider`), read
   * from the policy AND what the issuer offers, which only the runtime knows. Undefined, or
   * an answer of none, leaves the plugin's redirect to the login screen as it is.
   */
  straightThroughFor?: (clientId: string) => string | undefined;
  /**
   * Record one federated sign-in hop (`src/sign-in-log.ts`) — what makes a refused Microsoft
   * sign-in a row an operator can read instead of a sentence in somebody else's browser.
   *
   * A callback for the same reason `signInPolicyFor` is one: this module is runtime-agnostic
   * and the two stores are not. Undefined ⇒ nothing is recorded and the hook below does not
   * run, which is what the schema-generation config and a test that does not care pass.
   */
  recordSignIn?: SignInLogger;
  /**
   * Record that the token endpoint minted a token to `clientId` for the person `userId`
   * (`user-activity.ts`, #3107): when each application last got a token for somebody. A callback
   * for the reason `recordSignIn` is one. Undefined ⇒ nothing is recorded.
   */
  recordToken?: (userId: string, clientId: string) => void | Promise<void>;
  /**
   * Where a session's end is noted, for the apps the platform runs to be told of it once the request
   * is done (`app-logouts.ts`). A callback for the reason `recordSignIn` is one. Undefined ⇒ the
   * plugin's own sender, to clients that registered an address, is all there is.
   */
  ended?: Pick<EndedHere, 'sessionEnded' | 'personEnded'>;
  /** Runtime HTTP transport for the bounded GitHub email diagnostic. Omit to skip that check. */
  fetchSignInDiagnostic?: typeof fetch;
  /**
   * Where work that must not hold up a RESPONSE goes — Better Auth's
   * `advanced.backgroundTasks.handler`.
   *
   * This is not an optimisation. Better Auth awaits a new user's verification email INLINE
   * unless this is set (`runInBackgroundOrAwait`: with no handler, `else await promise`), and
   * for a federated sign-up that await sits in the middle of the browser's redirect chain —
   * `/callback/:id` has not answered yet, so the person is looking at a page that is still
   * loading while two more services decide how long the mail takes. On this issuer both
   * conditions that trigger it hold: `emailVerification.sendOnSignUp` is on, and Entra does not
   * publish `email_verified`, which Better Auth maps to `false` — so EVERY brand-new Microsoft
   * user paid for it and no returning one did. That asymmetry is what it looks like from the
   * outside: sign-in works, except for people who have never signed in before.
   *
   * Undefined ⇒ Better Auth awaits, which is what the tests want: a suite asserting that a
   * verification mail was sent must not race the assertion against a floating promise. So the
   * runtimes opt in and the tests stay deterministic.
   */
  runInBackground?: (promise: Promise<unknown>) => void;
  /**
   * The rate limiting switch (K-83 Q9, `rate-limits.ts`). Absent, which is how every runtime
   * builds it until `AUTH_RATE_LIMITS=on`, Better Auth keeps its own limiter exactly as before.
   * Present, its limits are on and each asks this store, keyed on the address the runtime vouches for.
   */
  rateLimits?: AuthRateLimits;
  /**
   * Whether this runtime answers RFC 8693 token exchange at the token endpoint (#1824). The
   * plugin implements none of it: the worker routes the grant to the Durable Object's
   * `/__token-exchange`, and the Node dev server mounts nothing (it has no `/internal/configure`,
   * so no delegation could exist there). Discovery describes the runtime it is served from, so
   * only the DO sets this, and anything else leaves the grant out of `grant_types_supported`.
   */
  servesTokenExchange?: boolean;
  /**
   * The scopes a machine client (`client_credentials`) may hold — `MACHINE_SCOPES`, already
   * parsed by `machineScopesOf`, so a refused value arrives here as `[]`. Undefined or empty ⇒
   * the plugin is configured exactly as it was before machine clients existed, and the token
   * hook below refuses every `client_credentials` request.
   */
  machineScopes?: readonly string[];
  /**
   * Which outside apps a vertical's tenant lets reach its API (#4395, `outside-clients.ts`), read
   * per decision. Absent, no token is minted for any vertical's API resource: an issuer that
   * cannot read the list must not mint what the list would refuse.
   */
  outsideApi?: OutsideApiGate;
}

/**
 * The demo relying party, so the round-trip is exercisable out of the box (the scenario test
 * drives authorize → token against it). It is now DATA, not config: `oauthProvider` has no
 * `trustedClients` option — every client is a row, and `skipConsent` is a column on it. So
 * this is seeded by `seedDemoClient` into the dev server's database and the test databases,
 * and NOT into a hosted install, which is the point: the old plugin resolved this client, with
 * this published secret, on every deployment including production. A demo credential now
 * exists exactly where the demo runs.
 */
export const DEMO_CLIENT = {
  name: 'Substrat Demo RP',
  redirectUris: ['http://localhost:5271/oidc-callback'],
  skipConsent: true,
} as const;

/**
 * Register the demo relying party, returning the credentials the plugin MINTED for it.
 *
 * It carries no fixed id and no fixed secret any more, and cannot: `storeClientSecret`
 * defaults to `hashed` when the jwt plugin is on, so a secret is knowable only at the moment
 * it is issued — a stored one cannot be read back by anything, including this. That is a
 * straight improvement on what it replaced, which shipped `demo-rp-secret-not-for-production`
 * in source and resolved it on every deployment, production included.
 *
 * Registration goes through the plugin's own admin endpoint, as an administrator, because
 * that is the only way in — `clientPrivileges` gates it, and there is no back door through
 * SQL now that secrets are hashed. So the seed exercises the same path the dashboard does.
 */
export async function seedDemoClient(
  auth: Auth,
  headers: Headers,
): Promise<{ clientId: string; clientSecret: string }> {
  const created = (await auth.api.adminCreateOAuthClient({
    headers,
    body: {
      client_name: DEMO_CLIENT.name,
      redirect_uris: [...DEMO_CLIENT.redirectUris],
      // `native`, not `web`, because the demo's callback is `http://localhost:…`: OAuth 2.1
      // lets a native client use HTTP on loopback, and refuses a `web` client anything but
      // HTTPS off-loopback. A demo that only runs locally is a native client by this
      // definition, whatever it looks like.
      application_type: 'native',
      // The secret travels in the form body rather than an Authorization header. The plugin
      // now REFUSES the wrong one — a client registered for `client_secret_basic` cannot post
      // its secret — so this is a choice a relying party has to make explicitly.
      token_endpoint_auth_method: 'client_secret_post',
      skip_consent: DEMO_CLIENT.skipConsent,
    },
  })) as { client_id: string; client_secret?: string };
  return { clientId: created.client_id, clientSecret: created.client_secret ?? '' };
}

/**
 * The two discovery documents, at every path the plugin serves them from: the root forms
 * (`/.well-known/openid-configuration`, `/.well-known/oauth-authorization-server`, and its
 * issuer-path form), and the Better Auth base-path forms.
 */
const DISCOVERY_PATH = /\/\.well-known\/(?:openid-configuration|oauth-authorization-server)(?:\/|$)/;

/**
 * Say in discovery what this issuer does beyond the plugin: it takes an RFC 8707 `resource`
 * parameter (#1619), and it answers RFC 8693 token exchange at the token endpoint (#1824).
 *
 * `resource_parameter_supported` is NOT an IANA-registered authorization-server metadata
 * name. RFC 8707 defines none, and no registry entry exists for one. RFC 8414 §2 allows
 * additional members, and a client that does not know this one ignores it. It is published
 * because a client reading the metadata otherwise learns only at `/authorize`, from an
 * `invalid_target`, that resources are enforced here.
 *
 * Added on the way out of the handler rather than through a Better Auth hook, because the
 * plugin answers the root documents from its own `onRequest`, and better-call returns an
 * `onRequest` response without running any `onResponse`. This wrapper is the one place
 * both runtimes' requests pass through.
 */
async function advertiseExtensions(
  request: Request,
  response: Response,
  servesTokenExchange: boolean,
): Promise<Response> {
  if (request.method !== 'GET' || response.status !== 200) return response;
  if (!DISCOVERY_PATH.test(new URL(request.url).pathname)) return response;
  if (!response.headers.get('content-type')?.includes('json')) return response;
  const document = (await response.json()) as Record<string, unknown>;
  // Built with the constructor of the response Better Auth handed back, not the global
  // `Response`. This module is runtime-agnostic and typechecks under node too, where the
  // global is undici's and the handler's declared type is the lib's (the reason
  // `tsconfig.json` excludes every file that constructs one). The runtime class is the
  // same either way.
  const Rebuilt = response.constructor as new (body: string, init: { status: number; headers: Headers }) => Response;
  // A copy: the handler's own headers may be immutable, as a fetched response's are.
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  // Token exchange is served beside the plugin (`token-exchange.ts`, dispatched by `routes.ts`),
  // so the plugin's own list cannot know about it.
  // Only where it is served (`servesTokenExchange`).
  const grants = Array.isArray(document['grant_types_supported']) ? (document['grant_types_supported'] as unknown[]) : [];
  const grant_types_supported =
    !servesTokenExchange || grants.includes(TOKEN_EXCHANGE_GRANT_TYPE) ? grants : [...grants, TOKEN_EXCHANGE_GRANT_TYPE];
  return new Rebuilt(JSON.stringify({ ...document, grant_types_supported, resource_parameter_supported: true }), {
    status: response.status,
    headers,
  });
}

const END_SESSION_PATH = '/api/auth/oauth2/end-session';

/**
 * RP-initiated logout without the plugin's "Confirm logout" page. The plugin interrupts every
 * browser logout it cannot tie to the current session by a valid `id_token_hint` (no hint, an
 * expired one, one for an older session) with a page asking the person to press a button,
 * and offers no option to turn that off. Someone who pressed "Sign out" in an app has already
 * said yes, so the issuer presses the button itself: it posts the page's own form back to
 * `/confirm` with the signed state cookie the page just set, and answers with that result —
 * the session ended and a 302 to the registered post-logout URI.
 *
 * Only the confirmation is skipped, and only for a GET naming a client. The plugin judges the
 * client gate, `enable_end_session` and the exact match on `post_logout_redirect_uris` on the
 * first request only when a client is named, so a bare link keeps the page. A POST keeps it
 * too: from another site it arrives without the Lax session cookie, and answering it here
 * would report a sign-out that ended nothing. The price is that any page can sign a browser
 * out of this issuer by linking here with a client's id; that is an annoyance, not an
 * exposure, and it is the price every app's sign-out button already asks. If the confirmation
 * is refused, the page stands and the person can press the button.
 */
export async function withoutLogoutConfirmation(
  handle: (request: Request) => Promise<Response>,
  request: Request,
): Promise<Response> {
  const response = await handle(request);
  const url = new URL(request.url);
  if (response.status !== 200 || request.method !== 'GET' || url.pathname !== END_SESSION_PATH || !url.searchParams.get('client_id')) return response;
  if (!response.headers.get('content-type')?.includes('text/html')) return response;
  if (!(await response.clone().text()).includes('data-oidc-logout-confirmation')) return response;
  const state = response.headers.getSetCookie().map((c) => c.split(';')[0] ?? '');
  const headers = new Headers(request.headers);
  headers.set('cookie', [request.headers.get('cookie'), ...state].filter(Boolean).join('; '));
  headers.set('content-type', 'application/x-www-form-urlencoded');
  // The page's form is same-origin, so its post would carry this issuer's own origin.
  headers.set('origin', url.origin);
  headers.delete('content-length');
  // Same constructor reasoning as `advertiseExtensions`: the handler's own class, not the global.
  const Request_ = request.constructor as new (url: string, init: RequestInit) => Request;
  const confirmed = await handle(
    new Request_(new URL(`${END_SESSION_PATH}/confirm`, request.url).toString(), {
      method: 'POST',
      headers,
      body: 'action=confirm',
    }),
  );
  return confirmed.status < 400 ? confirmed : response;
}

/**
 * A client with only one upstream to offer goes there from `/oauth2/authorize` directly,
 * with no screen. The plugin answers a signed-out authorize with a 302 to the login screen,
 * which would draw nothing but "Continuing to Microsoft…" and then ask for the upstream URL
 * itself. This asks for it here instead, with the same `/sign-in/social` call and the same
 * signed `oauth_query`, and answers with a 302 to the upstream carrying its state cookie.
 *
 * It cannot loop, for the reasons the screen's own redirect cannot: a refused session comes
 * back through authorize with `max_age=0`, which is the re-authentication it asks for, and a
 * refused upstream sign-in returns to `/login?…&social_error=1` (`socialErrorTarget` in the
 * app), never through here, so the person reads why. If the upstream URL cannot be had, for
 * any reason, the plugin's own redirect stands and the screen offers the button.
 *
 * Only a top-level browser navigation starts one. A link scanner's GET would otherwise write a state row
 * and a `started` sign-in-log row, and spend the `/sign-in` rate limit of whoever shares its
 * address. Anything else gets the login screen, which applies the same rule when a person opens it.
 */
export async function straightToUpstream(
  handle: (request: Request) => Promise<Response>,
  request: Request,
  response: Response,
  providerFor: ((clientId: string) => string | undefined) | undefined,
): Promise<Response> {
  if (!providerFor || request.method !== 'GET' || response.status !== 302) return response;
  if (request.headers.get('sec-fetch-mode') !== 'navigate' || request.headers.get('sec-fetch-dest') !== 'document') return response;
  const url = new URL(request.url);
  if (url.pathname !== '/api/auth/oauth2/authorize') return response;
  const login = new URL(response.headers.get('location') ?? '', url);
  if (login.origin !== url.origin || login.pathname !== '/login' || !login.searchParams.has('sig')) return response;
  const clientId = login.searchParams.get('client_id');
  const oauthQuery = login.search.slice(1);
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.set('accept', 'application/json');
  headers.set('origin', url.origin);
  // Same constructor reasoning as `advertiseExtensions`: the handler's own classes.
  const Request_ = request.constructor as new (url: string, init: RequestInit) => Request;
  let started: Response;
  try {
    const provider = clientId ? providerFor(clientId) : undefined;
    if (!provider) return response;
    started = await handle(
      new Request_(new URL('/api/auth/sign-in/social', url).toString(), {
        method: 'POST',
        headers,
        // The body the screen's `signInSocial` sends for the same request.
        body: JSON.stringify({
          provider,
          callbackURL: '/',
          errorCallbackURL: `/login?${oauthQuery}&social_error=1`,
          oauth_query: oauthQuery,
        }),
      }),
    );
  } catch {
    return response;
  }
  const upstream = started.ok ? ((await started.json().catch(() => null)) as { url?: unknown } | null)?.url : undefined;
  if (typeof upstream !== 'string') return response;
  const redirect = new Headers({ location: upstream, 'cache-control': 'no-store' });
  for (const cookie of [...response.headers.getSetCookie(), ...started.headers.getSetCookie()]) redirect.append('set-cookie', cookie);
  const Rebuilt = response.constructor as new (body: null, init: { status: number; headers: Headers }) => Response;
  return new Rebuilt(null, { status: 302, headers: redirect });
}

/** The slice of a Better Auth hook context the machine-scope checks read. */
interface ScopeHookCtx {
  body?: unknown;
  headers?: Headers;
  context: {
    adapter: {
      findOne<T>(query: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
    };
  };
}

/** The two scope columns of a client row, as the plugin's adapter hands them back. */
interface ClientScopes {
  scopes?: string[] | null;
  clientCredentialsScopes?: string[] | null;
}

const findClientScopes = (ctx: ScopeHookCtx, clientId: string): Promise<ClientScopes | null> =>
  ctx.context.adapter.findOne<ClientScopes>({ model: 'oauthClient', where: [{ field: 'clientId', value: clientId }] });

const scopeList = (scope: string | undefined): string[] | undefined => scope?.split(' ').filter(Boolean);

/**
 * The scope a person's sign-in may ask for, with every machine scope taken out — or
 * `undefined` when there is nothing to take out and the request goes through untouched.
 *
 * A machine scope names what an unattended client may do, and a person's consent is not that
 * operator's decision. Without this, any administrator-registered client — whose stored scope
 * list is empty, so the plugin falls back to its configured list — could ask a person for one.
 * An absent `scope` is resolved here the way the plugin would resolve it, because the plugin
 * resolves it AFTER this hook, to the list that now includes them.
 *
 * Narrowed rather than refused: RFC 6749 §3.3 lets an issuer grant less than was asked, and a
 * refusal would have to be delivered to a redirect URI this hook has not validated.
 */
async function withoutMachineScopes(
  ctx: ScopeHookCtx,
  clientId: string,
  scope: string | undefined,
  machineScopes: readonly string[],
): Promise<string | undefined> {
  if (!machineScopes.length) return undefined;
  let asked = scopeList(scope);
  if (!asked) {
    const client = await findClientScopes(ctx, clientId);
    // An unknown client is the plugin's to refuse, with its own error.
    if (!client) return undefined;
    asked = client.scopes?.length ? client.scopes : [...USER_DELEGATED_SCOPES];
  }
  const kept = asked.filter((s) => !machineScopes.includes(s));
  return scope !== undefined && kept.length === asked.length ? undefined : kept.join(' ');
}

/**
 * The client id a token request CLAIMS to authenticate as — the form body's, HTTP Basic's, or a
 * `private_key_jwt` assertion's `sub` (RFC 7523 §3, where `client_id` is optional). Read
 * before the plugin verifies anything, which is fine for the one use it has: choosing whose
 * stored scopes to narrow. A claim that is false fails the plugin's own authentication next.
 *
 * When two presentations name DIFFERENT clients the answer is `{ conflict: true }`, never a
 * pick — a result shape no client id can take, so a client really named "conflict" is still
 * itself. A request posting client A while authenticating as B would otherwise narrow B to A's
 * stored scopes. RFC 6749 §2.3.1 and RFC 7523 §3 both require the posted `client_id` to agree with
 * the credential, so a disagreement is a malformed request, refused before anything is read.
 * Basic credentials that do not decode name nobody here, as before; the plugin refuses them.
 *
 * Exported for its test: an assertion-authenticated client is the one a narrowing that read
 * only the first two presentations would have let through unnarrowed.
 */
export function tokenRequestClientId(
  ctx: Pick<ScopeHookCtx, 'body' | 'headers'>,
): { conflict: true } | { conflict?: never; clientId?: string } {
  const body = ctx.body as Record<string, unknown> | undefined;
  const posted = typeof body?.client_id === 'string' && body.client_id ? body.client_id : undefined;
  const basic = basicCredentialsOf(ctx.headers?.get('authorization'));
  const claimed = new Set(
    [posted, basic && basic !== 'malformed' ? basic.clientId : undefined, assertionSubject(body?.client_assertion)].filter(
      (id): id is string => id !== undefined,
    ),
  );
  if (claimed.size > 1) return { conflict: true };
  const [clientId] = claimed;
  return clientId === undefined ? {} : { clientId };
}

/**
 * A compact JWT's `sub`, unverified — or undefined when it has none to read. A `private_key_jwt`
 * assertion's, and the subject of a token the plugin just minted (`recordTokenIssued`).
 */
function assertionSubject(assertion: unknown): string | undefined {
  if (typeof assertion !== 'string') return undefined;
  try {
    const payload = assertion.split('.')[1] ?? '';
    const sub = (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }).sub;
    return typeof sub === 'string' && sub ? sub : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `MACHINE_SCOPES` as a ceiling the token endpoint enforces, on every `client_credentials`
 * request — not only at registration.
 *
 * The plugin checks a request against the CLIENT's stored list alone, so a scope an operator
 * removes from `MACHINE_SCOPES` would keep being minted to every client registered while it was
 * there. Here the request is narrowed to what is in both lists before the plugin sees it: a
 * scope asked for outside the ceiling is refused, an absent scope becomes the intersection, and
 * an empty intersection is refused. With no `MACHINE_SCOPES` at all the grant is refused
 * outright, whatever any client row holds.
 *
 * This runs before the plugin authenticates the client. What it can disclose without a secret
 * is whether a client id currently holds a machine scope; client ids are not secrets.
 */
async function machineGrantCeiling(ctx: ScopeHookCtx, machineScopes: readonly string[]) {
  const body = ctx.body as Record<string, unknown> | undefined;
  if (body?.grant_type !== 'client_credentials') return;
  const refuse = (error: string, error_description: string) =>
    new APIError('BAD_REQUEST', { error, error_description });
  if (!machineScopes.length) throw refuse('unauthorized_client', 'this issuer grants no machine scopes');
  // Before the scope is looked at, so an ambiguous identity is refused whether or not it asked.
  const claimed = tokenRequestClientId(ctx);
  if (claimed.conflict) throw refuse('invalid_client', 'the client_id does not match the client credentials');
  const { clientId } = claimed;
  const asked = scopeList(typeof body.scope === 'string' ? body.scope : undefined);
  if (asked) {
    const outside = asked.filter((s) => !machineScopes.includes(s));
    if (outside.length) throw refuse('invalid_scope', `The following scopes are invalid: ${outside.join(', ')}`);
    return;
  }
  // Fail closed: with no client to read, the stored scopes cannot be narrowed, and letting the
  // request through would let the plugin mint all of them.
  if (!clientId) throw refuse('invalid_client', 'client authentication is required');
  // An unknown id is the plugin's to refuse, with its own error; it mints nothing for it.
  const client = await findClientScopes(ctx, clientId);
  if (!client) return;
  const granted = (client.clientCredentialsScopes ?? []).filter((s) => machineScopes.includes(s));
  if (!granted.length) throw refuse('unauthorized_client', 'client has no authorized client_credentials scopes');
  return { context: { body: { ...body, scope: granted.join(' ') } } };
}

export function buildAuth(deps: AuthDeps) {
  const auth = betterAuthFor(deps);
  const handle = auth.handler;
  // `fetch` is Better Auth's alias for the same function; both are replaced so neither
  // spelling serves a document without the flag.
  auth.handler = auth.fetch = async (request: Request) => {
    try {
      const response = await straightToUpstream(
        handle,
        request,
        await withoutLogoutConfirmation(handle, request),
        deps.straightThroughFor,
      );
      // Better Auth's HTTP router can turn an unexpected exception into a 500 before it
      // reaches this wrapper. Both paths need the same safe record.
      if (response.status >= 500) await recordSignInException(request, deps.recordSignIn);
      return advertiseExtensions(request, response, deps.servesTokenExchange === true);
    } catch (error) {
      await recordSignInException(request, deps.recordSignIn);
      throw error;
    }
  };
  return auth;
}

/**
 * An account with no real address has no `email` claim (#2938). `/oauth2/userinfo` is the only
 * place this issuer serves that claim, and `customUserInfoClaims` can add claims but not remove
 * one, since the plugin drops an undefined value and keeps the standard claim under it. So it
 * comes off the response: a placeholder tells a relying party nothing, and "this person has no
 * address" is a state `identifyEmail` already answers.
 */
function withoutPlaceholderEmail(ctx: { context: { returned?: unknown } }) {
  const claims = ctx.context.returned as { email?: unknown } | null | undefined;
  if (typeof claims?.email !== 'string' || !isPlaceholderAddress(claims.email)) return undefined;
  const { email: _email, email_verified: _verified, ...rest } = claims as Record<string, unknown>;
  return rest;
}

/**
 * Nobody can receive mail at a placeholder, so nobody can have verified it, and a relying party
 * must never be told otherwise. Judged on the address the row will hold after this write.
 */
async function refuseVerifiedPlaceholder(ctx: {
  body?: { userId?: unknown; data?: { email?: unknown; emailVerified?: unknown } };
  context: { internalAdapter: { findUserById(id: string): Promise<{ email: string } | null> } };
}): Promise<void> {
  if (ctx.body?.data?.emailVerified !== true || typeof ctx.body.userId !== 'string') return;
  const next = ctx.body.data.email;
  const address = typeof next === 'string' ? next : (await ctx.context.internalAdapter.findUserById(ctx.body.userId))?.email;
  if (address && isPlaceholderAddress(address)) {
    throw new APIError('BAD_REQUEST', { message: 'This account has no real address to verify' });
  }
}

/**
 * The parameters `oauthProvider` adds when it signs a pending authorize request for the login
 * screen (`ba_param` repeats once per name the signature covers). Everything else in
 * `oauth_query` is the relying party's own request, verbatim.
 */
const SIGNED_QUERY_PARAMS = ['sig', 'exp', 'ba_iat', 'ba_pl', 'ba_param'] as const;


/**
 * With verification required, someone a relying party sent here must still end up back at that
 * application — and the session that would carry them there no longer comes from the request
 * that holds the pending authorize request.
 *
 * Without verification, sign-up sets a session and `oauthProvider`'s after-hook resumes the
 * `oauth_query` the same request carried (#898). With it, sign-up sets no session, and an
 * unverified sign-in is refused; the session arrives later, from `GET /verify-email`, which
 * carries no body and so no `oauth_query` for the plugin to resume. What that GET does have is
 * the `callbackURL` it redirects to — taken from the sign-up or sign-in body that minted the
 * link. So that is where the pending request goes: the link's callback becomes the relying
 * party's ORIGINAL authorize request, re-issued. Clicking it verifies the address, sets the
 * session (`autoSignInAfterVerification`), and lands on `/oauth2/authorize` signed in, which
 * answers it like any other: consent, or a code at the application's callback.
 *
 * Re-issued as the plugin would resume it after a fresh sign-in: without `prompt=login`,
 * `prompt=create` or `max_age`, since the click is that sign-in. Re-issuing rather than resuming
 * means nothing here has to outlive the signed query's own
 * expiry: the link is good for as long as the verification token is, and authorize re-judges
 * the client, the redirect URI and the per-client sign-in policy from scratch. The signature is
 * not ours to check — `oauthProvider`'s before-hook refuses a forged one on this same request —
 * and a forged one would gain nothing anyway: anyone can already send a browser to any
 * authorize URL they like.
 *
 * Only when there is something to carry. A body that names its own `callbackURL` keeps it. A
 * sign-in by someone already verified is left alone, because it succeeds and the plugin
 * resumes it the ordinary way — setting `callbackURL` there would add a `Location` the resume
 * does not want. The lookup is by address before the password is checked, but answers nothing
 * to the caller: it only decides what a link that is never sent would have said.
 *
 * A sign-in for a client that requires an SMS code carries the request as
 * `OAUTH_QUERY_AFTER_VERIFICATION` instead, and its link is addressed the same way. That is
 * safe because of what authorize does next: the link's session is stamped `password`
 * (`signInMethodOfPath`), which such a client's policy refuses, so authorize asks again
 * (`max_age=0`) and the person signs in with password and code before any code is issued.
 */
/**
 * `prompt=create` (OpenID Connect Prompt Create 1.0), answered as `prompt=login` plus
 * `screen_hint=signup` — the same request, in a form `oauthProvider` can finish (#3345).
 *
 * The plugin routes `create` to its sign-up page, but the after-hook that resumes the pending
 * request once someone signs in or up strips only `login` from it. The resumed request still
 * says `create`, so authorize sends the person who has just made an account (or signed in to the
 * one they had) back to the sign-up screen, and never on to the application. `login` asks for the
 * same thing that matters here, a screen even when a session exists, and is answered on every
 * resume; `screen_hint=signup` is what tells the screen to open on "Create account" (the SPA
 * reads both from the signed query, and a relying party may send `screen_hint` by itself).
 *
 * `create` stays in discovery's `prompt_values_supported`: it is honoured, just not passed on.
 * A `prompt` the plugin would refuse (`none` beside anything, an unknown value) is left alone, so
 * it is refused in the plugin's words rather than ours. Returns `undefined` when there is nothing
 * to rewrite.
 */
export function createAsSignUpScreen(
  query: Record<string, string | undefined> | undefined,
): Record<string, string | undefined> | undefined {
  const prompts = (query?.prompt ?? '').split(' ').filter(Boolean);
  if (!query || !prompts.includes('create') || prompts.includes('none')) return undefined;
  const rest = prompts.filter((p) => p !== 'create' && p !== 'login');
  return { ...query, prompt: ['login', ...rest].join(' '), screen_hint: 'signup' };
}

/**
 * `prompt=select_account`, answered as `prompt=login` — what a relying party's "switch user"
 * sends, in a form `oauthProvider` can finish.
 *
 * The plugin advertises `select_account` in discovery and then refuses it with
 * `unsupported_prompt_select_account` unless `selectAccount.page` is configured. Configuring it
 * would not be enough: an account chooser only has something to choose from with several
 * sessions at once, which this issuer does not keep, and the resume after a sign-in strips only
 * `login`, so a leftover `select_account` would send the person back to the page they just left
 * (the failure `createAsSignUpScreen` exists for). With one session, choosing an account IS
 * signing in again, possibly as someone else: `login` asks for that screen even when a session
 * exists, and is answered on every resume.
 *
 * A `prompt` the plugin would refuse (`none` beside anything) is left alone, so it is refused
 * in the plugin's words. Returns `undefined` when there is nothing to rewrite.
 */
export function selectAccountAsLogin(
  query: Record<string, string | undefined> | undefined,
): Record<string, string | undefined> | undefined {
  const prompts = (query?.prompt ?? '').split(' ').filter(Boolean);
  if (!query || !prompts.includes('select_account') || prompts.includes('none')) return undefined;
  const rest = prompts.filter((p) => p !== 'select_account' && p !== 'login');
  return { ...query, prompt: ['login', ...rest].join(' ') };
}

/** The built-in upstreams, all of which show an account chooser for `select_account`. */
const ACCOUNT_CHOOSERS: ReadonlySet<string> = new Set(['github', 'google', 'microsoft']);

/**
 * An application that asked for a fresh sign-in (`prompt=login`, or the `select_account` and
 * `create` that became it above) is asking the PERSON, and this issuer is only half of the
 * answer: an upstream with a session of its own signs the same person back in without a screen.
 * So the ask goes on to the upstream, in the word it honours. An operator's own OIDC provider
 * gets `login`, which OpenID Connect Core obliges it to honour.
 *
 * Judged on `/sign-in/social`, the one endpoint both ways out of here go through: the login
 * screen's button, and `straightToUpstream` with no screen at all. A request that asked for
 * nothing gets nothing, so an ordinary sign-in is as quiet as it was. The query's signature is
 * the plugin's to check, on this same request, before anything is started.
 */
function upstreamAsksAgain(body: Record<string, unknown> | undefined): { context: { body: Record<string, unknown> } } | undefined {
  if (typeof body?.provider !== 'string' || typeof body.oauth_query !== 'string') return undefined;
  const prompts = (new URLSearchParams(body.oauth_query).get('prompt') ?? '').split(' ');
  if (!prompts.includes('login')) return undefined;
  const prompt = ACCOUNT_CHOOSERS.has(body.provider) ? 'select_account' : 'login';
  return { context: { body: { ...body, additionalParams: { prompt, ...(body.additionalParams as Record<string, string> | undefined) } } } };
}

async function verificationReturnsToClient(ctx: {
  path: string;
  body?: Record<string, unknown>;
  context: {
    baseURL: string;
    internalAdapter: { findUserByEmail(email: string): Promise<{ user: { emailVerified: boolean } } | null> };
  };
}): Promise<{ context: { body: Record<string, unknown> } } | undefined> {
  const body = ctx.body;
  if (!body || body.callbackURL !== undefined) return undefined;
  const afterVerification = ctx.path === '/sign-in/email' ? body[OAUTH_QUERY_AFTER_VERIFICATION] : undefined;
  const pending = typeof body.oauth_query === 'string' ? body.oauth_query : afterVerification;
  if (typeof pending !== 'string') return undefined;
  if (ctx.path === '/sign-in/email') {
    if (typeof body.email !== 'string') return undefined;
    const found = await ctx.context.internalAdapter.findUserByEmail(body.email.toLowerCase());
    if (!found || found.user.emailVerified) return undefined;
  }
  const request = new URLSearchParams(pending);
  for (const param of SIGNED_QUERY_PARAMS) request.delete(param);
  // Clicking the link IS a fresh authentication, so what asked for one is answered — exactly the
  // parts `oauthProvider` strips when it resumes after a fresh sign-in (`login`, `max_age`) or a
  // sign-up (`create`). Left in, authorize judges the request from the start and sends someone
  // who has just verified and been signed in back to `/signup` or `/login`. `max_age=0` in
  // particular is usually ours, not the client's: the policy hook below adds it to re-ask, and
  // still does on this request if the link's session is one the client's policy refuses.
  request.delete('max_age');
  const prompts = (request.get('prompt') ?? '').split(' ').filter((p) => p && p !== 'login' && p !== 'create');
  if (prompts.length) request.set('prompt', prompts.join(' '));
  else request.delete('prompt');
  // A path, not an absolute URL: the verify endpoint's origin check admits a relative callback
  // without consulting `trustedOrigins`, and the base path is whatever this issuer mounts at.
  const authorize = `${new URL(ctx.context.baseURL).pathname.replace(/\/$/, '')}/oauth2/authorize`;
  return { context: { body: { ...body, callbackURL: `${authorize}?${request}` } } };
}

function betterAuthFor(deps: AuthDeps) {
  const defaultLocale = deps.defaultLocale ?? 'en';
  // An invitation is sent by an administrator, about someone else: nothing in that request says
  // what its reader speaks, so it passes no headers and takes the issuer's language.
  const mailStyle = (headers?: Headers | null): MailStyle => ({
    locale: requestLocale(headers, defaultLocale),
    ...(deps.emailBrand ? { brand: deps.emailBrand } : {}),
  });
  const machineScopes = deps.machineScopes ?? [];
  // Better Auth hands `onPasswordReset` no context, so it reads the one built below.
  const context = (): Promise<SignInStore> => auth.$context;
  const auth = betterAuth({
    database: deps.database,
    // Better Auth's own lines, version-stamped like the issuer's (`src/log.ts`). It filters by
    // level before calling this, so only warnings and errors arrive.
    logger: {
      log: (level, message, ...args) => {
        const detail = args.length ? { args } : undefined;
        if (level === 'error') log.error(message, detail);
        else if (level === 'warn') log.warn(message, detail);
        else log.info(message, detail);
      },
    },
    emailAndPassword: {
      enabled: true,
      // Self-service registration is a policy decision, so it is opt-in. `autoSignIn` means a
      // successful sign-up sets a session — which the oidcProvider's after-hook watches for,
      // so someone who arrives from a relying party, creates an account and lands back at
      // that app's callback never sees this dashboard (the #898 failure, on the sign-up path).
      disableSignUp: !deps.allowSignup,
      autoSignIn: true,
      // The password connection's "require email verification". On, Better Auth skips `autoSignIn` on
      // sign-up (no session until the link is clicked) and refuses an unverified
      // `/sign-in/email` with `EMAIL_NOT_VERIFIED` — AFTER checking the password, so a fresh
      // link is only ever sent to someone who knew it.
      requireEmailVerification: deps.requireEmailVerification ?? false,
      minPasswordLength: 8,
      // Imported people keep the bcrypt hash their old issuer gave them until they next set a
      // password (`src/legacy-password.ts`); everything written here is still scrypt.
      password: legacyAwarePassword,
      // A completed reset ends every session of the person, on every device: whoever was signed in
      // to the account before it is signed out by it. Ending a session also tells each application
      // that registered a back-channel logout address (`@better-auth/oauth-provider`).
      revokeSessionsOnPasswordReset: true,
      // ...and what the applications hold for them, which outlives a session by design.
      onPasswordReset: async ({ user }) => {
        await deps.ended?.personEnded(user.id);
        await endIssuedTokens((await context()).adapter, user.id);
      },
      // The primary ask: password reset via the email adapter. Better Auth builds the
      // one-time reset URL; we wrap it in the transactional template and send it.
      sendResetPassword: async ({ user, url }, request) => {
        await deps.transport.send(resetPasswordEmail({ to: user.email, from: deps.sender, url, style: mailStyle(request?.headers) }));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      // Verification is always offered (mail goes out through the same adapter); whether it is
      // REQUIRED is the password connection's own setting. The two options below only
      // apply while it is on, so an issuer that leaves it off behaves exactly as before:
      //  - `sendOnSignIn`: a refused sign-in sends a fresh link, so someone whose first mail
      //    expired or got lost is never stuck without one.
      //  - `autoSignInAfterVerification`: the link sets the session sign-up withheld. With it
      //    off, verifying would land a new account on a sign-in screen it has to fill in again.
      //    The link's `callbackURL` is what carries them on to the application that sent them
      //    (`verificationReturnsToClient`, in the before-hook below).
      sendOnSignIn: deps.requireEmailVerification ?? false,
      autoSignInAfterVerification: deps.requireEmailVerification ?? false,
      sendVerificationEmail: async ({ user, url }, request) => {
        try {
          await deps.transport.send(verifyEmail({ to: user.email, from: deps.sender, url, style: mailStyle(request?.headers) }));
        } catch (error) {
          // A failed send never changes the answer. The request that asks for the mail without being signed in is
          // answered the same whether the address has an account or not, so the failure is logged and recorded by the
          // transport (no address, no content) and not thrown. Only a person signed in, resending to their own address,
          // is told.
          if (request && signedInResends.has(request)) throw error;
          log.warn('verification mail not sent', { reason: error instanceof Error ? error.name : 'send failed' });
        }
      },
    },
    plugins: [
      // Better Auth's own errors, by their codes; our plugins' refusals carry none (`server-messages.ts`).
      i18n({
        translations: { sv },
        defaultLocale,
        detection: ['cookie', 'header'],
        localeCookie: LOCALE_COOKIE,
      }),
      localizedRefusals(defaultLocale),
      // The issuer identity, pinned to the CLEAN origin. `oauthProvider` derives it from the
      // jwt plugin, falling back to Better Auth's `baseURL` — which includes the base path,
      // so discovery would advertise `{origin}/api/auth` while every relying party was
      // configured with `OIDC_ISSUER = {origin}` and fetched discovery from the root alias in
      // `routes.ts`. OIDC requires the advertised `issuer` to match the URL discovery came
      // from, so that mismatch is not cosmetic: strict RPs reject the id_token. The 1.6
      // plugin used the clean `baseURL`, and this keeps that promise across the move.
      jwt({ jwt: { issuer: deps.baseURL } }),
      oauthProvider({
        loginPage: '/login',
        consentPage: '/consent',
        // The plugin's own `prompt=create` route. The before-hook rewrites `create` into
        // `prompt=login` + `screen_hint=signup` first (`createAsSignUpScreen`: the plugin's
        // resume would otherwise send a new account straight back here), so a request lands on
        // `/login` and the SPA opens sign-up from the hint. Kept so a `create` that ever got past
        // the rewrite still shows the sign-up screen rather than the sign-in one.
        signup: { page: '/signup' },
        // Let any OIDC-compatible app register itself as a relying party (the "standalone
        // auth server for whatever app" goal), with no session — RFC 7591. Turn BOTH off to
        // lock the issuer down to clients an administrator registers by hand.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // The gate on the MANAGEMENT endpoints (create/read/list/update/delete/rotate the
        // dashboard calls). Unauthenticated dynamic registration is deliberately NOT gated
        // by this — the plugin only consults the hook when a session is present — so
        // self-registration stays open while managing the registry stays administrator-only.
        // This is why the dashboard needs no client API of its own.
        clientPrivileges: ({ user }) => (user as { role?: string } | undefined)?.role === 'admin',
        // Let the SIGNED-OUT login screen name the application that sent someone here. It is
        // opt-in because it resolves a client id to a name without a session — but only
        // inside a validly signed authorize query, so it answers for the request in hand
        // rather than acting as an oracle over the registry. Without it the login screen can
        // only say "an application", which is what the old plugin's session-gated client read
        // forced.
        allowPublicClientPrelogin: true,
        /**
         * How long a login page stays usable: the plugin signs the authorize query with an `exp`
         * of `codeExpiresIn`, and every sign-in step that carries it (password, SMS, BankID)
         * is refused as `invalid_signature` after that. Ten minutes — the default — is too
         * short for a first-time phone enrolment (type a number, wait for the SMS, find the
         * code).
         *
         * It sets TWO lifetimes: the signed query's `exp` (`signParams`) and the authorization
         * code's (`redirectWithAuthorizationCode`). @better-auth/oauth-provider 1.7.7 has no
         * separate option for the query, so the login window cannot be widened alone. Thirty
         * minutes is therefore a deliberate deviation from RFC 6749 §4.1.2, which recommends a
         * code live at most ten: a phone enrolment that times out halfway is a person locked
         * out, while an unspent code is worth little to anyone else. It is single-use (a
         * replay revokes what it issued) and PKCE-bound — mandatory for a public client and on
         * by default for every other. That last claim holds only while nothing here sets
         * `require_pkce: false` on a client or `clientRegistrationRequirePKCE: false` on the
         * plugin; whoever changes either should shorten this back to the default.
         */
        codeExpiresIn: 30 * 60,
        /**
         * REFRESH-TOKEN REUSE GRACE (#3161). A refresh token is single-use: refreshing rotates
         * it, and presenting the spent one again reads to the plugin as a stolen token replayed,
         * so it deletes every refresh token the person holds at that client. A master app that
         * keeps a person's refresh token to call its plugin as them refreshes from several
         * isolates, and two of them refreshing at once would sign the person out of delegated
         * calls everywhere. Inside this window a spent token presented again for the same scopes
         * and resources gets the SAME response replayed (stored encrypted on the token's row);
         * any other reuse inside it is refused without touching the family.
         *
         * The cost: a stolen refresh token replayed within 30 seconds of the rightful refresh is
         * not detected, and its holder gets the same tokens, the next refresh token included.
         * After the window, reuse is detected and revokes the family as before.
         */
        refreshTokenReuseInterval: 30,
        // Whom the grant is for, for the after-hook to judge (`refuseEnded`), which takes it off
        // the answer again. An opaque access token without `openid` names nobody the hook could read.
        customTokenResponseFields: ({ user }) => (user ? { [ISSUED_FOR]: user.id } : {}),
        /**
         * RESOURCE INDICATORS (RFC 8707), for the MCP endpoint every vertical mounts (#1619).
         *
         * A token for a `resource` is minted only if an `oauth_resource` row names it. Here
         * the platform writes those rows: `src/resources.ts`, one per hostname a vertical
         * answers on, delivered by the dashboard when it binds that vertical to this issuer.
         * Nothing else registers one, and an unregistered resource is still `invalid_target`.
         *
         * `enforcePerClientResources: false` is the CHECKPOINT decision here. With it on (the
         * plugin's default), a client may target a resource only if a row in
         * `oauth_client_resource` links the two. No self-registered client, DCR or CIMD, is
         * ever linked, so every MCP client would be refused `client … is not linked`. Linking
         * every such client to every platform resource would grant exactly what turning the
         * check off grants, at the cost of a row per pair. Linking only the clients whose
         * redirect URI shares the resource's origin would exclude every real MCP client,
         * whose callback lives at its own vendor. The trade-off, plainly: any client of this
         * issuer may obtain a token for any registered resource, gated by the user's own
         * sign-in and consent. After that, the resource server's `aud` check and its own
         * permission checks are what protect the resource. The lever this gives up — "client
         * X may only target resource Y" — had no links and no screen behind it.
         */
        enforcePerClientResources: false,
        /**
         * Who may create, change, delete or link resources through the plugin's
         * `adminCreateOAuthResource` family. Those are `SERVER_ONLY`, so nothing reaches them
         * over HTTP, and nothing here calls them today. But left unset, the plugin lets them
         * run for ANY authenticated session they are handed. So the first console route that
         * forwarded a caller's headers to one would let any signed-in user register a
         * resource, or delete the platform's, now that resources decide what gets minted.
         * Administrators only, the same gate `clientPrivileges` puts on the client registry.
         */
        resourcePrivileges: ({ user }) => (user as { role?: string } | undefined)?.role === 'admin',
        /**
         * MACHINE CLIENTS (`client_credentials`, #2267). The plugin grants a machine client only
         * scopes it was configured with and that no person grants by signing in — and left
         * unset, its configured scopes are exactly those four, so no machine client could hold
         * anything. `MACHINE_SCOPES` is the operator's list, added here only when there is one,
         * so an issuer without it is configured byte for byte as before.
         *
         * Adding them makes them valid in EVERY scope check the plugin runs, not just the
         * machine one, which is wider than meant. Two pins narrow it back:
         *   - `clientRegistrationDefaultScopes` keeps a SELF-registered client (RFC 7591, CIMD)
         *     on the sign-in scopes; without it the plugin would stamp the whole list on it.
         *   - the authorize hook below strips machine scopes from every sign-in, covering the
         *     administrator-registered clients whose scope column is empty and so falls back to
         *     this list.
         * They also appear in discovery's `scopes_supported`, which is accurate: they are scopes
         * this issuer mints.
         */
        ...(machineScopes.length
          ? {
              scopes: [...USER_DELEGATED_SCOPES, ...machineScopes],
              clientRegistrationDefaultScopes: [...USER_DELEGATED_SCOPES],
            }
          : {}),
      }),
      // Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document), under
      // the MCP 2026-07-28 profile. A client identifies itself by an HTTPS URL that IS its
      // metadata document: no registration write, no client secret, nothing to revoke.
      //
      // Mounted only when the caller supplied a transport, because the plugin's contract
      // for that transport is a security one (see `cimd-fetch.ts`) and an issuer with no
      // safe way to fetch a document must not advertise that it will. `client_id_metadata
      // _document_supported: true` is published by the plugin itself, so this one line is
      // what a client discovers.
      //
      // It composes with, rather than replaces, dynamic registration: `allowUnauthenticated
      // ClientRegistration` above already makes this issuer usable by an MCP client via
      // RFC 7591. CIMD is the better option for a directory client — nothing is persisted
      // per client until one actually arrives — not the only one.
      ...(deps.fetchClientMetadataResource
        ? [
            cimd({
              fetchClientMetadataResource: deps.fetchClientMetadataResource,
              // The MCP revision pins CIMD draft-00, which makes `client_name` and
              // `redirect_uris` required rather than optional. Naming the profile is what
              // turns a document missing them into a refusal here instead of a puzzling
              // failure at the client.
              metadataProfile: 'mcp-2026-07-28',
            }),
          ]
        : []),
      // Generic OIDC upstreams — see the `genericProviders` dep above. Registered into the
      // same social-provider list the catalogue providers live in, so nothing downstream
      // knows the difference.
      ...(deps.genericProviders?.length ? [genericOAuth({ config: deps.genericProviders })] : []),
      // The Supabase legacy-secret bridge — see the `supabase` dep above for when it is
      // mounted, and `supabase-token.ts` for what it refuses.
      ...(deps.supabase ? [supabasePlugin(deps.supabase)] : []),
      // BankID sign-in — see the `bankid` dep above for when this is (and is not) mounted.
      ...(deps.bankid
        ? [bankidPlugin({
            ...deps.bankid,
            ...(deps.bankid.requireEmail
              ? { emailStep: { transport: deps.transport, sender: deps.sender, mailStyle, autoLinkAccounts: deps.autoLinkAccounts !== false, merge: deps.bankid.requireEmail.merge } }
              : {}),
          })]
        : []),
      invitationPlugin({ transport: deps.transport, sender: deps.sender, baseURL: deps.baseURL, style: mailStyle() }),
      githubEmailPlugin({ transport: deps.transport, sender: deps.sender, baseURL: deps.baseURL, mailStyle }),
      phonePlugin(deps.phoneVerifier),
      admin(),
    ],
    // The `jwt` plugin's `/token` mints a JWT for the CURRENT SESSION. On an authorization
    // server that is a second, session-shaped way to get a bearer token beside
    // `/oauth2/token`, and nothing here uses it: relying parties go through the OIDC flow and
    // verify id_tokens from the public JWKS. Disabled rather than left reachable.
    /**
     * Federated sign-in, from the registry rather than from config (`src/providers.ts`). Read
     * per request like everything else here, so enabling Microsoft in the dashboard answers on
     * the next request instead of the next deploy.
     */
    ...(deps.socialProviders ? { socialProviders: withGithubEmailFallback(deps.socialProviders) } : {}),
    account: {
      accountLinking: {
        /**
         * Which upstreams may sign a person into an account that already exists here.
         *
         * This is not belt-and-braces. Entra does not put `email_verified` in its token, and
         * Better Auth's Microsoft provider maps that absence to FALSE unless Graph reports the
         * address as a verified primary — so an administrator creates a user, that user signs
         * in with Microsoft, and the two are refused a join ("account not linked") unless the
         * provider is trusted. Trusting a directory the operator owns is right; trusting a
         * consumer provider by default is not, so this list is empty until someone says so.
         *
         * Better Auth still requires the LOCAL row to be email-verified before it will link,
         * and that gate is the library's own — an attacker who pre-registers at a victim's
         * address must not inherit the victim's identity. Left alone deliberately.
         */
        trustedProviders: deps.trustedProviders ?? [],
        /**
         * The operator's answer to "may an upstream claim an existing account by address?".
         * Set only when it is `false`: Better Auth reads the key's presence in a `=== true`
         * test, and an explicit `false` is the same as absent — but writing it unconditionally
         * would put a key in the options that says nothing, which is how a reader concludes
         * the toggle does not work.
         */
        ...(deps.autoLinkAccounts === false ? { disableImplicitLinking: true } : {}),
      },
    },
    /**
     * The session carries WHICH METHOD established it (`src/sign-in-policy.ts`).
     *
     * Better Auth records the providers a USER has linked, in `account` — but not the one the
     * person in front of us used just now, and those are different questions. "Has a Microsoft
     * identity" is satisfied forever by one link; "signed in with Microsoft" is what a client
     * restricted to a directory is actually asking, and it is the only one an enforcement
     * check can honour. So it is stamped here, and the authorize hook below reads it.
     *
     * `input: false` — nothing a caller sends can set it. The stamp is derived from the path
     * the session was created on and from nothing else.
     */
    user: {
      additionalFields: {
        // Only the successful verification endpoint writes this field.
        phoneNumber: { type: 'string', required: false, input: false },
      },
    },
    session: {
      additionalFields: {
        signInProvider: { type: 'string', required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        update: {
          /**
           * A ban ends everything the person is signed in with, whichever endpoint wrote it:
           * `/admin/ban-user` and `/admin/update-user` both end the sessions alone. It runs once
           * the row says banned, which `refuseEnded` relies on. SCIM writes its ban in SQL and
           * ends the same rows in the same transaction (`scim-store.ts`).
           */
          after: async (user) => {
            if ((user as { banned?: boolean | null }).banned) await endSignIns(await context(), user.id, deps.ended);
          },
        },
      },
      session: {
        delete: {
          /**
           * Every session that ends through Better Auth passes here, before its row goes: a sign-out
           * by any door, one revoked, all of a person's. What an app is told differs by which
           * (`app-logouts.ts`). One that had already run out ended by itself, so nobody is told.
           */
          before: async (session, ctx) => {
            if (!deps.ended) return;
            if (ctx?.path === '/revoke-sessions') return deps.ended.personEnded(session.userId);
            if (session.expiresAt <= new Date()) return;
            const othersStay = ctx?.path === '/change-password' || ctx?.path === '/revoke-other-sessions';
            // These replace the session they were made from with a new one: the person stays.
            const rotates = othersStay || ctx?.path === '/phone/verify' || ctx?.path === '/invitation/password';
            if (rotates && session.id === ctx.context.session?.session.id) return;
            await deps.ended.sessionEnded(session, othersStay);
          },
        },
        create: {
          /**
           * The stamp itself. `ctx` is the endpoint context Better Auth carries ambiently, so
           * this fires for EVERY session — including the two this issuer's own plugins mint
           * through `internalAdapter.createSession` (BankID, the Supabase bridge), which pass
           * no context of their own. A path the vocabulary does not name stamps `null`, which
           * every policy then refuses; see `signInMethodOfPath` for why that direction.
           */
          before: async (_session, ctx) => ({
            // `ctx.params` as well as `ctx.path`: the social callback's route is the literal
            // `/callback/:id` and the provider is the bound parameter, so the path alone
            // stamps nothing (see `signInMethodOfPath`).
            data: { signInProvider: signInMethodOfPath(ctx?.path, ctx?.params) },
          }),
        },
      },
    },
    hooks: {
      /**
       * PER-CLIENT SIGN-IN POLICY, enforced (`src/sign-in-policy.ts`).
       *
       * `/oauth2/authorize` is the only place this can live. The login screen showing one
       * button is decoration — `POST /sign-in/social` names its provider directly, and a
       * session established ANY way at all resumes an authorize request into a code. Here the
       * client id is the request's own, the session is whoever is holding the browser, and the
       * two can finally be compared.
       *
       * The refusal is `max_age=0` — re-authenticate — and the plugin does the rest: it
       * redirects to `loginPage` with the signed query (where the screen, reading the same
       * policy, offers only the methods that would pass), and for a relying party that asked
       * for `prompt=none` it answers `login_required` at the redirect URI instead, which is
       * the spec's own answer and one we would otherwise have had to build by hand over a URI
       * we have not validated.
       *
       * `max_age=0` rather than the more obvious `prompt=login`, for two library facts. The
       * authorize query schema REFUSES `none` combined with any other prompt value, so adding
       * `login` to a silent request turns it into `invalid_request` — a refusal that blames
       * the relying party for something we did. And `isWithinMaxAge` special-cases zero as
       * never satisfied, so this cannot be accidentally met by a session created in the same
       * millisecond. One lever, both paths, no clock races. It can only ever be stricter than
       * what the client asked for: an untouched request is one that passed.
       *
       * It cannot loop: the plugin STRIPS `max_age` from the query it resumes after a fresh
       * sign-in, and the session that comes back through here is stamped with whatever the
       * person just used. Satisfy the policy and this hook is a no-op; refuse to, and you are
       * asked again — by a screen that only offers what it will accept.
       *
       * This runs on the resume too. `oauthProvider` re-enters the endpoint through
       * `dispatchAuthEndpoint`, which is the hook-running path — deliberately, per its own
       * docs — so a sign-in that carried `oauth_query` for a restricted client is checked at
       * the moment it tries to become a code, not merely on the way in.
       */
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/send-verification-email' && ctx.request && (await getSessionFromCtx(ctx))) signedInResends.add(ctx.request);
        if (deps.refuseMail && (MAIL_SENDING_PATHS.has(ctx.path) || (deps.requireEmailVerification && ctx.path === '/sign-up/email'))) {
          try { deps.refuseMail(); } catch (e) { throw new APIError('SERVICE_UNAVAILABLE', { code: 'REGION_DOES_NOT_OFFER_MAIL', message: e instanceof Error ? e.message : 'This region does not offer outgoing mail.' }); }
        }
        const callbackMethod = callbackProviderOf(ctx.path, ctx.params);
        if (deps.recordSignIn && callbackMethod) {
          diagnoseSignInCallback(ctx.context, callbackMethod, ctx.request, deps.fetchSignInDiagnostic);
        }
        if (ctx.path === '/admin/update-user') await refuseVerifiedPlaceholder(ctx);
        // The library's delete is three statements with no transaction, and its last one is
        // refused for anybody holding an OAuth token or consent — after their sessions and
        // sign-in methods are already gone (#3346). The issuer's own route erases in one.
        if (ctx.path === '/admin/remove-user') {
          throw new APIError('FORBIDDEN', { message: 'Delete users with DELETE /api/admin/users/:userId' });
        }
        if (ctx.path === '/oauth2/token') return machineGrantCeiling(ctx, machineScopes);
        if (deps.requireEmailVerification && (ctx.path === '/sign-up/email' || ctx.path === '/sign-in/email')) {
          return verificationReturnsToClient(ctx);
        }
        if (ctx.path === '/sign-in/social') return upstreamAsksAgain(ctx.body as Record<string, unknown> | undefined);
        if (ctx.path !== '/oauth2/authorize') return;
        const asked = ctx.query as Record<string, string | undefined> | undefined;
        const clientId = asked?.client_id;
        if (!clientId) return;
        // First, so everything below (and the plugin) judges the request as rewritten.
        const created = createAsSignUpScreen(asked);
        const switched = selectAccountAsLogin(created ?? asked);
        const rewritten = switched ?? created;
        const query = rewritten ?? asked;
        // Before the policy, so a refusal below re-asks with the narrowed scope too.
        const scope = await withoutMachineScopes(ctx, clientId, query?.scope, machineScopes);
        const narrowed = scope === undefined ? (rewritten ? { context: { query } } : undefined) : { context: { query: { ...query, scope } } };
        const policy = deps.signInPolicyFor?.(clientId);
        // No session is not this hook's business: the plugin already sends that person to the
        // login screen, which applies the same policy to what it draws (`straightToUpstream`
        // answers past it for a client with one way in).
        const session = await getSessionFromCtx(ctx);
        if (!session) return narrowed;
        const consentAsked = await askConsentForApi(ctx.context.adapter, deps.outsideApi, clientId, session.user.id, narrowed?.context.query ?? query);
        const judged = consentAsked ? { context: { query: consentAsked } } : narrowed;
        const method = (session.session as Record<string, unknown>).signInProvider;
        if (method !== 'invitation' && policyAdmits(policy, typeof method === 'string' ? method : null, session.user.email)) return judged;
        return { context: { query: { ...(judged?.context.query ?? query), max_age: '0' } } };
      }),
      /**
       * THE SIGN-IN LOG (`src/sign-in-log.ts`) — both ends of a federated round trip, and the
       * outcome of every sign-in this issuer decides by itself, recorded.
       *
       * An after-hook is the only place either end is observable, and the reason is Better
       * Auth's control flow: `/callback/:id` finishes by THROWING `c.redirect(…)` on every path
       * it has, success and refusal alike. `dispatchAuthEndpoint` catches that `APIError` and
       * hands it to the after-hooks as `context.returned` with its `location` header in
       * `context.responseHeaders` — so a hook here sees outcomes that never become a return
       * value and that no wrapper around `auth.handler` could tell apart (both are a 302).
       *
       * Which is also why the OUTCOME is read off that `location` rather than from the error:
       * the refusal is `?error=…&error_description=…` on the redirect, and for a provider that
       * refused at its own end — Entra's `AADSTS…` — the description is the upstream's own
       * sentence about what is wrong. That sentence is usually the entire diagnosis, and this
       * is the only moment it exists anywhere in this process.
       *
       * It records and returns nothing: an after-hook that returns a value REPLACES the
       * response (`runAfterHooks` assigns `context.returned`), so a logging hook must fall off
       * the end. `recordSignInAttempt` swallows its own errors for the matching reason — a
       * debugging aid must not be able to cost anyone a login.
       */
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/oauth2/userinfo') return withoutPlaceholderEmail(ctx);
        if (ctx.path === '/oauth2/authorize') return refuseUnlistedAtAuthorize(ctx, deps);
        if (ctx.path === '/oauth2/token') {
          // Before `refuseEnded`, which takes off the field naming whom the grant was for.
          await refuseUnlistedAtToken(ctx, deps.outsideApi);
          const answer = await refuseEnded(ctx, deps.ended);
          if (deps.recordToken) await recordTokenIssued(ctx, deps.recordToken);
          return answer;
        }
        if (ctx.path === '/admin/revoke-user-sessions') {
          // The endpoint ends the sessions alone. Only once it has: a refusal ends nothing.
          if ((ctx.context.returned as { success?: unknown } | undefined)?.success !== true) return;
          const { userId } = ctx.body as { userId: unknown };
          // Said for the person as well as for each session: one with none left still has apps open.
          await deps.ended?.personEnded(String(userId));
          return endIssuedTokens(ctx.context.adapter, String(userId));
        }
        const record = deps.recordSignIn;
        if (!record) return;
        if (ctx.path === '/github-email/verify' && ctx.context.newSession) {
          record({ method: 'github', outcome: 'succeeded', phase: 'callback', userId: ctx.context.newSession.user.id });
          return;
        }
        if (DIRECT_SIGN_IN_PATHS.includes(ctx.path)) {
          await recordDirectSignIn(ctx, record);
          return;
        }
        // `/sign-in/social` serves BOTH kinds of upstream: `genericOAuth` registers its
        // providers as first-class social providers, so there is no second path to match.
        if (ctx.path === '/sign-in/social') {
          // The RAW body, which is what a hook is handed — the endpoint's own schema strips
          // `oauth_query` inside the handler, and `oauthProvider`'s own before-hook reads it
          // from here for exactly that reason.
          const body = ctx.body as { provider?: unknown; oauth_query?: unknown } | undefined;
          const method = typeof body?.provider === 'string' ? body.provider : 'unknown';
          const clientId = clientIdOfSignedQuery(body?.oauth_query);
          const returned = ctx.context.returned as { url?: unknown } | undefined;
          // An `APIError` here is a refusal BEFORE anyone left — the provider is not
          // configured, or is disabled — which is worth a row: it is the shape of "the button
          // does nothing", and it never reaches a callback to be recorded there.
          if (returned instanceof Error) {
            record({ method, outcome: 'failed', phase: 'sign-in', clientId, ...refusalOf(returned) });
            return;
          }
          const url = typeof returned?.url === 'string' ? returned.url : null;
          record({
            method,
            outcome: 'started',
            phase: 'sign-in',
            clientId,
            authority: authorityOf(url),
            // The `state` is the only thing that survives the trip to the provider and back, so
            // a digest of it is what lets the callback's row find this one.
            correlation: await correlationOfState(stateOfAuthorizationUrl(url)),
          });
          return;
        }
        const method = callbackProviderOf(ctx.path, ctx.params);
        if (!method) return;
        // The redirect target IS the outcome — see the header. No location at all means the
        // endpoint did not finish the way any of its paths do, which is worth a row saying so
        // rather than silence.
        const location = ctx.context.responseHeaders?.get('location');
        // The same digest the outbound hop recorded — the provider hands the `state` back, which
        // is what makes these two rows one attempt even when several are in flight.
        const correlation = await correlationOfState(
          (ctx.query as Record<string, string | undefined> | undefined)?.state,
        );
        const refusal = errorOfRedirect(location);
        if (location && new URL(location, deps.baseURL).pathname === '/github-email') {
          await recordRefusedCallback(ctx.context, null, (errorDescription) => {
            record({ method, outcome: 'failed', phase: 'callback', correlation, error: 'email_verification_required', errorDescription });
          }, deps.runInBackground);
          return;
        }
        if (refusal) {
          await recordRefusedCallback(ctx.context, refusal.errorDescription, (errorDescription) => {
            record({ method, outcome: 'failed', phase: 'callback', correlation, ...refusal, errorDescription });
          }, deps.runInBackground);
          return;
        }
        record({
          method,
          outcome: 'succeeded',
          phase: 'callback',
          correlation,
          // Set by `setSessionCookie`, so present on a sign-in and absent on a LINK — which
          // redirects to the same callback URL with no new session. Both are successes.
          userId: (ctx.context.newSession as { user?: { id?: string } } | null | undefined)?.user?.id ?? null,
        });
      }),
    },
    // See `runInBackground` above — the difference between a new user's first sign-in finishing
    // and a redirect that waits on an email.
    ...(deps.runInBackground || deps.rateLimits
      ? {
          advanced: {
            ...(deps.runInBackground ? { backgroundTasks: { handler: deps.runInBackground } } : {}),
            ...(deps.rateLimits ? { ipAddress: { ipAddressHeaders: betterAuthRateLimit(deps.rateLimits).ipAddressHeaders } } : {}),
          },
        }
      : {}),
    ...(deps.rateLimits ? { rateLimit: betterAuthRateLimit(deps.rateLimits).rateLimit } : {}),
    disabledPaths: ['/token'],
    secret: deps.secret,
    baseURL: deps.baseURL,
    trustedOrigins: deps.trustedOrigins,
  });
  // With the switch on, the three paths a client authenticates on are counted by the client
  // that authenticated, never by a shared Worker address (`limitClientAuth`).
  // The base path is Better Auth's default; nothing here sets another. The casts are the
  // undici-vs-DOM Request collision the tsconfig split describes, not a shape difference.
  if (deps.rateLimits) auth.handler = limitClientAuth(auth.handler as never, deps.rateLimits, '/api/auth') as typeof auth.handler;
  return auth;
}

type TokenStore = Pick<DBAdapter, 'findOne' | 'findMany' | 'updateMany' | 'deleteMany'>;
type SignInStore = { adapter: TokenStore; internalAdapter: { deleteUserSessions(userId: string): Promise<void> } };

/**
 * End every token the OAuth plugin stored for a person, whichever session it came from; or, given
 * `refreshId`, that refresh token of theirs and the access tokens issued with it.
 *
 * Ending a session leaves a refresh token with `offline_access` standing, on purpose: it is what an
 * application acts with while the person is away. After a password reset, a ban or an administrator's
 * revoke of all their sessions it must not stand.
 *
 * A refresh token is deleted, not marked: presenting a marked one reads as a replay, and the plugin
 * answers that by deleting everything the person holds at that application, so an old device trying
 * again would end the sign-in made since. An access token is marked, and lets go of its
 * refresh token first (a foreign key): its row is also the issuer's record that the person signed
 * in to that application (`subjectsIssuedTo` in `places.ts`).
 *
 * A JWT access token is not stored. A resource server that verifies one by itself accepts it until
 * it expires, at most an hour.
 *
 * Two statements, and no transaction over them (`partitioned-adapter.ts`). A grant writing its pair
 * between them leaves an access token holding its refresh token, and the delete is refused whole.
 * Both can be repeated, so they are.
 */
async function endIssuedTokens(adapter: TokenStore, userId: string, refreshId?: string): Promise<void> {
  const theirs = { field: 'userId', value: userId };
  const only = (field: string) => (refreshId === undefined ? [theirs] : [theirs, { field, value: refreshId }]);
  for (let attempt = 1; ; attempt++) {
    await adapter.updateMany({ model: 'oauthAccessToken', where: only('refreshId'), update: { revoked: new Date(), refreshId: null } });
    try {
      await adapter.deleteMany({ model: 'oauthRefreshToken', where: only('id') });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

/**
 * End everything a person is signed in with. The sessions first: which applications to tell is read
 * from the tokens each session issued.
 */
async function endSignIns(store: SignInStore, userId: string, ended: AuthDeps['ended']): Promise<void> {
  await ended?.personEnded(userId);
  await store.internalAdapter.deleteUserSessions(userId);
  await endIssuedTokens(store.adapter, userId);
}

/** A person's stored refresh token: the plugin keeps its SHA-256, as `storeTokens` is left at its default. */
async function refreshTokenRow(adapter: TokenStore, userId: string, token: string): Promise<{ id: string } | null> {
  const stored = base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
  return adapter.findOne<{ id: string }>({ model: 'oauthRefreshToken', where: [{ field: 'userId', value: userId }, { field: 'token', value: stored }] });
}

/** The field of a token response carrying whom it was issued for, from the plugin to `refuseEnded`. */
const ISSUED_FOR = 'substrat_issued_for';

/**
 * The refusal a resource nobody registered gets from the plugin (`resolveResourcePolicy`), word for
 * word. An outside app a tenant has not listed gets exactly this for the tenant's API, so it learns
 * nothing it could not learn before the API was a resource at all.
 */
const notConfigured = (identifier: string) => ({
  error: 'invalid_target',
  error_description: `requested resource ${identifier} is not configured`,
});

/** A query or form parameter that may be repeated, as a list. */
function paramList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * An outside app the tenant has not listed, asking `/authorize` for a vertical's API (#4395,
 * `outside-clients.ts`), is refused before the person is asked anything.
 *
 * Judged AFTER the plugin, because only then is the request's `redirect_uri` known to be the
 * client's own: every outcome that is not an error (the login page, the consent page, a code)
 * comes after the plugin validated it, and after its own resource check. That outcome is
 * replaced with the error redirect an unregistered resource gets, to the same address, in the same
 * form (a redirect, or `{ redirect, url }` for a fetch). An outcome that is already an error is
 * left as it is: nothing was granted and nobody was asked. A code the plugin wrote on the way is
 * never delivered, and expires unspent.
 */
async function refuseUnlistedAtAuthorize(
  ctx: {
    query?: unknown;
    context: { returned?: unknown; responseHeaders?: Headers | null };
    redirect(url: string): unknown;
  },
  deps: Pick<AuthDeps, 'outsideApi' | 'baseURL'>,
): Promise<{ redirect: true; url: string } | undefined> {
  const query = (ctx.query ?? {}) as Record<string, unknown>;
  const clientId = typeof query.client_id === 'string' ? query.client_id : undefined;
  const refused = apiResourceRefusal(deps.outsideApi, { clientId, resources: paramList(query.resource), forPerson: true });
  if (refused === undefined) return undefined;
  const returned = ctx.context.returned as { redirect?: unknown; url?: unknown } | null | undefined;
  const fetched = returned !== null && typeof returned === 'object' && !(returned instanceof Error) && returned.redirect === true && typeof returned.url === 'string';
  const outcome = fetched ? (returned.url as string) : ctx.context.responseHeaders?.get('location');
  const redirectUri = typeof query.redirect_uri === 'string' ? query.redirect_uri : undefined;
  if (!outcome || !redirectUri) return undefined;
  const reached = new URL(outcome, deps.baseURL);
  if (reached.searchParams.has('error') || new URLSearchParams(reached.hash.slice(1)).has('error')) return undefined;
  const { error, error_description } = notConfigured(refused);
  const params = new URLSearchParams({ error, error_description });
  if (typeof query.state === 'string' && query.state) params.append('state', query.state);
  params.append('iss', issuerOf(deps.baseURL));
  const target = new URL(redirectUri);
  for (const [key, value] of params) target.searchParams.append(key, value);
  const url = target.toString();
  if (fetched) return { redirect: true, url };
  throw ctx.redirect(url);
}

/** The issuer as the plugin publishes it: the configured URL without a query or fragment. */
function issuerOf(baseURL: string): string {
  const url = new URL(baseURL);
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

/**
 * A token for a vertical's API is minted only to an outside app its tenant lists, for a person,
 * judged on the audience the grant ACTUALLY minted, whichever grant it was (#4395,
 * `outside-clients.ts`). A code redeemed or a token refreshed after the app was taken off the list
 * is refused, and so is a `client_credentials` grant, which names nobody.
 *
 * A listed app also needs the person's consent to the API, as they stored it (`consentedResources`).
 * The plugin checks a redeemed code or a refresh against the resources it was issued for only when
 * those name any, so a code or refresh token issued without the API could otherwise name it here and
 * get it. A consent the person revoked, or answered again without the API, refuses the next refresh.
 *
 * The plugin has already written its rows. What this grant wrote goes: the refresh token it
 * issued, and the one it was refreshed from, so presenting that again inside the reuse window
 * replays nothing. The access token is a JWT, which is not stored, and is never delivered.
 */
async function refuseUnlistedAtToken(
  ctx: { body?: unknown; context: SignInStore & { returned?: unknown } },
  gate: OutsideApiGate | undefined,
): Promise<void> {
  const returned = ctx.context.returned as Record<string, unknown> | null | undefined;
  if (!returned || returned instanceof Error || typeof returned.access_token !== 'string') return;
  let payload: Record<string, unknown>;
  try {
    payload = decodeJwt(returned.access_token) as Record<string, unknown>;
  } catch {
    // An opaque access token carries no audience: no resource was asked for.
    return;
  }
  const resources = paramList(payload.aud);
  const party = typeof payload.azp === 'string' ? payload.azp : typeof payload.client_id === 'string' ? payload.client_id : undefined;
  const userId = returned[ISSUED_FOR];
  const unlisted = apiResourceRefusal(gate, { clientId: party, resources, forPerson: typeof userId === 'string' });
  // Past the list, the person's own consent: `apiResourceRefusal` admits a listed grant only for a
  // person, so `userId` and `party` are both present whenever a listed API resource is minted.
  const unconsented =
    unlisted === undefined && typeof userId === 'string' && party !== undefined && listedApiResources(gate, party, resources).length > 0
      ? unconsentedApiResource(gate, party, resources, await consentedResources(ctx.context.adapter, party, userId))
      : undefined;
  const refused = unlisted ?? unconsented;
  if (refused === undefined) return;
  if (typeof userId === 'string') {
    const { refresh_token: presented } = (ctx.body ?? {}) as { refresh_token?: unknown };
    for (const token of [returned.refresh_token, presented]) {
      const row = typeof token === 'string' ? await refreshTokenRow(ctx.context.adapter, userId, token) : null;
      if (row) await endIssuedTokens(ctx.context.adapter, userId, row.id);
    }
  }
    throw new APIError('BAD_REQUEST', unlisted !== undefined ? notConfigured(refused) : NOT_CONSENTED);
}

/**
 * The plugin's own words for a resource the authorization did not cover (its code grant's), for a
 * listed app minting a vertical's API the person has not consented to it having.
 */
const NOT_CONSENTED = { error: 'invalid_target', error_description: 'requested resource not authorized' } as const;

/**
 * Every resource the person's stored consents to `clientId` name. The plugin writes one row per
 * consent reference (none is configured here, so one row) and REPLACES its resources each time the
 * person answers a consent page, so a later consent without the API takes the API back out, and a
 * deleted consent (`/oauth2/delete-consent`) names nothing.
 */
async function consentedResources(adapter: TokenStore, clientId: string, userId: string): Promise<string[]> {
  const rows = await adapter.findMany<{ resources?: unknown }>({
    model: 'oauthConsent',
    where: [{ field: 'clientId', value: clientId }, { field: 'userId', value: userId }],
  });
  return rows.flatMap((row) => {
    if (Array.isArray(row.resources)) return paramList(row.resources);
    if (typeof row.resources !== 'string') return [];
    try {
      return paramList(JSON.parse(row.resources));
    } catch {
      return [];
    }
  });
}

/**
 * An `/authorize` request from a listed app for a vertical's API the person has not consented to it
 * having, with `consent` added to its `prompt`; or undefined when it needs nothing added (#4395).
 *
 * The plugin already asks again when a requested resource is missing from the stored consent, but
 * not for a client an administrator set to skip the consent screen: that one goes straight to a
 * code, and `/token` would then refuse it every time (`refuseUnlistedAtToken`). With `consent` in
 * the prompt the plugin shows the page for it too, writes the consent, and resumes into a code. A
 * request that already says `consent` needs nothing, and one that says `none` may not show a page
 * (the plugin's schema refuses `none` with anything else), so the code it gets is refused at
 * `/token` instead.
 */
async function askConsentForApi<Q extends Record<string, unknown>>(
  adapter: TokenStore,
  gate: OutsideApiGate | undefined,
  clientId: string,
  userId: string,
  query: Q | undefined,
): Promise<Q | undefined> {
  if (!query) return undefined;
  const listed = listedApiResources(gate, clientId, paramList(query.resource));
  if (listed.length === 0) return undefined;
  const prompts = typeof query.prompt === 'string' ? query.prompt.split(' ').filter(Boolean) : [];
  if (prompts.includes('none') || prompts.includes('consent')) return undefined;
  if (unconsentedApiResource(gate, clientId, listed, await consentedResources(adapter, clientId, userId)) === undefined) return undefined;
  return { ...query, prompt: [...prompts, 'consent'].join(' ') };
}

/**
 * A blocked person gets no token, by any grant of the plugin's token endpoint, which itself reads
 * no ban. Answers the response without `ISSUED_FOR`, or throws the refusal that replaces it.
 *
 * Judged AFTER the plugin has written its rows, on a fresh read of the person. A block writes its
 * flag and then ends what is stored; a grant writes its row and then reads the flag. So whichever
 * way the two interleave, either the block ends the row or this does, and lifting the block finds
 * nothing left to work again. Judged before the write, a row landing after the block's sweep would
 * stay, refused for now and good again the day the block is lifted.
 *
 * A timed ban that has run out still counts: the flag stays until the person next signs in, which
 * clears it (the `admin` plugin, as it creates the session), and nothing they were issued before
 * that sign-in may stand.
 *
 * A password reset and a revoke of all sessions end the same rows and leave no flag, so a refresh is
 * also held to the token it presented. The plugin keeps a spent one, so if it is gone, they were
 * ended while this grant ran, and what the grant wrote since goes too: that alone, because the
 * person may have signed in again already. A code needs no such check. Its rows name its session,
 * which ends first, and a row naming an ended session is refused (a foreign key).
 */
async function refuseEnded(ctx: {
  body?: unknown;
  context: SignInStore & { returned?: unknown; internalAdapter: { findUserById(id: string): Promise<object | null> } };
}, ended: AuthDeps['ended']): Promise<Record<string, unknown> | undefined> {
  const returned = ctx.context.returned as Record<string, unknown> | null | undefined;
  const userId = returned?.[ISSUED_FOR];
  if (typeof userId !== 'string') return undefined;
  const user = (await ctx.context.internalAdapter.findUserById(userId)) as { banned?: boolean | null } | null;
  const refusal = () => new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'the grant is no longer valid' });
  if (user?.banned) {
    await endSignIns(ctx.context, userId, ended);
    throw refusal();
  }
  const { grant_type, refresh_token: presented } = (ctx.body ?? {}) as { grant_type?: unknown; refresh_token?: unknown };
  if (grant_type === 'refresh_token' && typeof presented === 'string' && !(await refreshTokenRow(ctx.context.adapter, userId, presented))) {
    const issued = returned!.refresh_token;
    const row = typeof issued === 'string' ? await refreshTokenRow(ctx.context.adapter, userId, issued) : null;
    if (row) await endIssuedTokens(ctx.context.adapter, userId, row.id);
    throw refusal();
  }
  const { [ISSUED_FOR]: _issuedFor, ...answer } = returned!;
  return answer;
}

/**
 * One `direct` row for a sign-in this issuer decided by itself (`DIRECT_SIGN_IN_PATHS`).
 *
 * The outcome is read the way the federated rows read theirs: a thrown `APIError` reaches the
 * after-hook as `context.returned`, and a session reaches it as `context.newSession`. Anything
 * else is a step that has not finished — a BankID poll still pending, an order parked for its
 * email, a password accepted with an SMS code still to come — and writes nothing. The one
 * refusal that is NOT thrown is BankID's own (the person cancelled, the order expired), which
 * `/bankid/collect` answers as `{ status: 'failed', hintCode }` so the screen can say why.
 *
 * A refusal names the account it matched when that is known without trusting the browser: the
 * endpoint noted it (`attributeSignIn`), or the password form named an address that holds one.
 * The address itself is never written — for an account that does not exist it is a stranger's
 * typo or someone's guess list.
 */
async function recordDirectSignIn(
  ctx: { path: string; body?: unknown; context: Record<string, unknown> & { internalAdapter: { findUserByEmail(email: string): Promise<{ user: { id: string } } | null> } } },
  record: SignInLogger,
): Promise<void> {
  const method = signInMethodOfPath(ctx.path);
  if (!method) return;
  const body = ctx.body as { email?: unknown; oauth_query?: unknown } | undefined;
  const clientId = clientIdOfSignedQuery(body?.oauth_query);
  const returned = ctx.context.returned;
  const signedIn = (ctx.context.newSession as { user?: { id?: string } } | null | undefined)?.user?.id;
  if (signedIn) {
    record({ method, outcome: 'succeeded', phase: 'direct', clientId, userId: signedIn });
    return;
  }
  if (returned instanceof Error) {
    record({ method, outcome: 'failed', phase: 'direct', clientId, userId: await refusedAccountOf(ctx, body), ...refusalOf(returned) });
    return;
  }
  const answer = returned as { status?: unknown; hintCode?: unknown } | undefined;
  if (ctx.path === '/bankid/collect' && answer?.status === 'failed') {
    const hint = typeof answer.hintCode === 'string' ? answer.hintCode : null;
    record({ method, outcome: 'failed', phase: 'direct', clientId, userId: attributedSignInOf(ctx.context), error: hint ?? 'failed' });
  }
}

/** The account a refused direct sign-in was about — see `recordDirectSignIn`. */
async function refusedAccountOf(
  ctx: Parameters<typeof recordDirectSignIn>[0],
  body: { email?: unknown } | undefined,
): Promise<string | null> {
  const noted = attributedSignInOf(ctx.context);
  if (noted) return noted;
  if ((ctx.path !== '/sign-in/email' && ctx.path !== '/sign-up/email') || typeof body?.email !== 'string') return null;
  try {
    const found = await ctx.context.internalAdapter.findUserByEmail(body.email.trim().toLowerCase());
    return found?.user.id ?? null;
  } catch {
    // The row is worth more than the attribution.
    return null;
  }
}

/**
 * Note a token the endpoint just minted for a PERSON (`user-activity.ts`, #3107).
 *
 * The client is the one the request authenticated as (`tokenRequestClientId`, which the plugin
 * has by now held to the credentials, or it would have refused). The person is the `sub` of the
 * token the plugin just signed: the id token when there is one, else a JWT access token's. No
 * pairwise secret is configured, so that `sub` is the user's id. A machine grant has nobody
 * behind it and is skipped, and so is a token whose subject is the client itself. Nothing is
 * verified here because nothing here is trusted from outside: both tokens are the plugin's own
 * answer, read before the response leaves.
 */
async function recordTokenIssued(
  ctx: { body?: unknown; headers?: Headers; context: { returned?: unknown } },
  recordToken: (userId: string, clientId: string) => void | Promise<void>,
): Promise<void> {
  const body = ctx.body as { grant_type?: unknown } | undefined;
  if (body?.grant_type === 'client_credentials') return;
  const claimed = tokenRequestClientId(ctx);
  if (claimed.conflict || !claimed.clientId) return;
  let answer = ctx.context.returned;
  if (answer instanceof Response) answer = answer.ok ? await answer.clone().json().catch(() => null) : null;
  if (!answer || typeof answer !== 'object' || answer instanceof Error) return;
  const { id_token: idToken, access_token: accessToken } = answer as { id_token?: unknown; access_token?: unknown };
  // An opaque access token is no JWT; `assertionSubject` reads nothing from it.
  const sub = assertionSubject(idToken) ?? assertionSubject(accessToken);
  // Never costs the token: a person's store that cannot be reached records nothing.
  if (sub && sub !== claimed.clientId) await Promise.resolve(recordToken(sub, claimed.clientId)).catch(() => undefined);
}

export type Auth = ReturnType<typeof betterAuthFor>;

/**
 * Sign a logout token's claims, `iss` and `exp` among them, with the key ID tokens are signed with,
 * so an app checks it against the keys it already reads. The plugin's own endpoint sets no `typ`,
 * which the specification asks for (Back-Channel Logout 1.0 §2.4).
 */
export async function signLogoutToken(auth: Auth, claims: Record<string, unknown>): Promise<string> {
  return signJWT({ context: await auth.$context } as unknown as Parameters<typeof signJWT>[0], {
    payload: claims,
    header: { typ: 'logout+jwt' },
  });
}
