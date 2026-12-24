import { createAuthClient } from 'better-auth/client';
import { adminClient } from 'better-auth/client/plugins';
import { isIssuerState, isSessionOrNull, readIssuerJson } from './wire';
import { isPlacesAnswer, placesOf, type Place } from './places';
import type { ImportEntry, ImportResult } from '../../src/user-import-wire.js';
import type { ClientTheme } from '../../src/theme-wire.js';
import type { Locale } from '../../src/locale-wire.js';
import type { HealRecord, HealResult } from '../../src/social-relay-heal-wire.js';
import { OAUTH_QUERY_AFTER_VERIFICATION } from '../../src/email-verification-wire.js';
import { translate } from '../../src/messages.js';

export type { Place } from './places';

/**
 * The Better Auth browser client, pointed at THIS issuer (same origin, `/api/auth`). The
 * dashboard is the issuer's own first relying party: it signs in here and the `adminClient`
 * gives it the typed admin surface (list/create/ban/role/remove) — all gated server-side by
 * the `admin` role, so a non-admin session can call nothing.
 */
export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [adminClient()],
});

export interface Session {
  sub: string;
  email: string | null;
  name: string | null;
  role: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role?: string | null;
  banned?: boolean | null;
  emailVerified?: boolean;
  createdAt?: string | Date;
}

/**
 * What the SPA needs before anyone is signed in: whether the issuer still has to be
 * bootstrapped, and whether self-service sign-up is open. One unauthenticated read, because
 * all three pre-auth screens (setup, sign-in, sign-up) have to be reachable without a session.
 */
export interface IssuerState {
  needsSetup: boolean;
  signupEnabled: boolean;
  /** The upstream buttons to draw. Id and label only — see the DO's `issuerState`. */
  providers: PublicProvider[];
}

/** An upstream provider as the SIGNED-OUT screen may know it. */
export interface PublicProvider {
  id: string;
  label: string;
}

export async function setupState(): Promise<IssuerState> {
  // Checked rather than trusted — see `wire.ts`. This read gates every screen, so an answer
  // that is not an answer has to become a sentence instead of an eternal "Loading…".
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  return readIssuerJson(await fetch('/api/setup-state'), 'The issuer state', isIssuerState);
  // boundary-lint-end R14
}

/**
 * The current session (subject + role), or null for nobody signed in.
 *
 * `null` and "the read failed" are held apart on purpose (`wire.ts`): they used to be the same
 * answer, and collapsing them is worse than it sounds. A failed read read as "signed out" sends
 * a signed-in person to the login screen — which, for a client restricted to one provider,
 * redirects them straight back out to it. And an `{ error }` envelope read as a session told an
 * administrator they were not one, because the envelope is a truthy object with no `role`.
 */
export async function currentSession(): Promise<Session | null> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  return readIssuerJson(await fetch('/api/session'), 'The current session', isSessionOrNull);
  // boundary-lint-end R14
}

async function githubEmailRequest(path: string, body?: unknown): Promise<Record<string, unknown>> {
  // boundary-lint-allow R14 a Better Auth route the issuer mounts; auth-server has no app model to generate a client from
  const res = await fetch(`/api/auth/github-email/${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  // boundary-lint-end R14
  const value = await res.json();
  if (!res.ok) throw new Error(value.message ?? 'Email verification failed. Try signing in again.');
  return value;
}

export async function githubEmailStatus(token?: string | null): Promise<{ name: string; email: string | null; oauthQuery: string | null; linking: boolean }> {
  const value = await githubEmailRequest('status', token ? { token } : undefined);
  if (typeof value.name !== 'string' || (value.email !== null && typeof value.email !== 'string') || (value.oauthQuery !== null && typeof value.oauthQuery !== 'string') || typeof value.linking !== 'boolean') throw new Error('Could not read the pending GitHub sign-in.');
  return value as { name: string; email: string | null; oauthQuery: string | null; linking: boolean };
}

export async function sendGithubEmail(email: string): Promise<void> {
  await githubEmailRequest('send', { email });
}

export async function verifyGithubEmail(token: string, oauthQuery: string | null): Promise<void> {
  const result = await githubEmailRequest('verify', { token, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) });
  if (typeof result.url !== 'string') throw new Error('Could not resume sign-in. Open your invitation again.');
  window.history.replaceState({}, '', '/github-email');
  window.location.assign(result.url);
}

/** The plugin's own name for the parameter that lists which parameters the signature covers.
 *  Its value is the library's (`@better-auth/oauth-provider`'s `signed-query.ts`), which does
 *  not export the reader — so `test/oidc-flow.test.ts` pins it, as it pins the others. */
const SIGNED_PARAM_NAMES = 'ba_param';

/**
 * The pending authorize request, as `oauthProvider` hands it to `/login`, `/signup` and
 * `/consent`: the ENTIRE original query, signed. This replaced the old plugin's
 * `oidc_login_prompt` cookie, and the difference is the whole contract — the server no longer
 * remembers the request on its own, so a page that does not send this back resumes NOTHING.
 * Sign-in succeeds, a session appears, and the relying party is never told: #898's failure
 * with a new mechanism.
 */
export function pendingOAuthQuery(url: URL): string | null {
  // `sig` is the plugin's signature over the rest; its presence is what distinguishes an
  // authorize hand-off from someone who simply typed /login.
  if (!url.searchParams.has('sig')) return null;
  // Exactly the parameters the signature covers, and no others. The signed set names ITSELF —
  // one `ba_param` entry per covered name — because the query is signed as a whole and a
  // stray parameter therefore breaks it. Which is not hypothetical: a refused upstream
  // sign-in comes back to a URL the issuer has appended `error=…` to (and `social_error=1`,
  // which `signInSocial` puts there so this screen can be the one that says so), so the query
  // in the address bar is the signed request PLUS the reason it failed. Handing that back
  // verbatim resumes nothing — the signature is over the smaller set.
  const signed = new URLSearchParams();
  const covered = new Set(url.searchParams.getAll(SIGNED_PARAM_NAMES));
  if (!covered.size) return null;
  for (const [key, value] of url.searchParams.entries()) {
    if (key === 'sig' || key === SIGNED_PARAM_NAMES || covered.has(key)) signed.append(key, value);
  }
  const query = signed.toString();
  return query || null;
}

/**
 * Where a REFUSED social sign-in comes back to.
 *
 * With a pending authorize request, that has to be a URL that still CARRIES it. `returnTo` is
 * a console path (`/`, `/applications`) — the four OIDC hand-off paths are deliberately not in
 * `returnTarget`'s allowlist — so using it here would drop the client id and the signature on
 * the floor: the person lands on the issuer's own unrestricted sign-in screen, this client's
 * policy no longer applies to what they see, and the relying party never hears an answer.
 * Sending them back to `/login` with the signed query intact means the refusal renders on the
 * screen the client asked for, and the button beside it can be pressed again.
 *
 * The extra parameters this appends do not corrupt the request: `pendingOAuthQuery` reads back
 * only the ones the signature covers.
 */
export function socialErrorTarget(oauthQuery: string | null | undefined, returnTo: string): string {
  return oauthQuery ? `/login?${oauthQuery}&social_error=1` : `${returnTo}?social_error=1`;
}

/**
 * Sign in — and report whether an OIDC authorize request was RESUMED by doing so.
 *
 * `oauth_query` is the pending request, verified server-side against its signature and
 * stashed; the plugin's after-hook then sees the new session cookie, re-runs `authorize`, and
 * answers THIS request with `{ redirect: true, url }` instead of a session. The browser
 * client's default `redirectPlugin` navigates there on its own, so there is nothing for us to
 * do but stay out of the way: `resumed` exists so the caller does not also re-render the
 * dashboard over a page that is already leaving.
 */
export async function signIn(
  email: string,
  password: string,
  oauthQuery?: string | null,
  /** The pending request for a sign-in that must not resume it (an SMS step follows): only
   *  addresses the verification link, should the address turn out unverified. */
  afterVerification?: string | null,
): Promise<{ resumed: boolean }> {
  const { data, error } = await authClient.signIn.email({
    email,
    password,
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
    ...(afterVerification ? { [OAUTH_QUERY_AFTER_VERIFICATION]: afterVerification } : {}),
  } as Parameters<typeof authClient.signIn.email>[0]);
  if (error) {
    if (error.code === 'EMAIL_NOT_VERIFIED') throw new EmailNotVerified(error.message ?? 'email not verified');
    throw new Error(error.message ?? 'sign-in failed');
  }
  const resume = data as unknown as { redirect?: boolean; url?: string } | null;
  return { resumed: Boolean(resume?.redirect && resume.url) };
}

/**
 * The password connection requires a verified address and this one is not.
 * Not a failure to report as one: the password was right, and the refusal already sent a fresh
 * link — so the screen says where to look rather than what went wrong.
 */
export class EmailNotVerified extends Error {}

/**
 * Create an account. Refused by the issuer unless an administrator has turned sign-up on —
 * the hidden screen is the courtesy, `disableSignUp` is the gate.
 *
 * Resumes a pending authorize request exactly as `signIn` does: `autoSignIn` sets a session,
 * and the plugin's after-hook fires on ANY response that carries a new session cookie, not
 * just sign-in. So someone sent here by a relying party can create an account and land back at
 * that app's callback, instead of stranded on a dashboard they cannot use.
 *
 * With email verification required there is no session to resume: the issuer answers
 * `token: null` and the verification mail's link does the signing in — and the resuming, since
 * the issuer points it at the pending authorize request. `verificationSent` is that answer.
 */
export async function signUp(
  input: { name: string; email: string; password: string },
  oauthQuery?: string | null,
): Promise<{ resumed: boolean; verificationSent: boolean }> {
  const { data, error } = await authClient.signUp.email({
    ...input,
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
  } as Parameters<typeof authClient.signUp.email>[0]);
  if (error) throw new Error(error.message ?? 'sign-up failed');
  const resume = data as unknown as { redirect?: boolean; url?: string; token?: string | null } | null;
  const resumed = Boolean(resume?.redirect && resume.url);
  return { resumed, verificationSent: !resumed && resume?.token === null };
}

export async function signOut(): Promise<void> {
  await authClient.signOut();
}

/** Request a password-reset email (sent through the email adapter). */
export async function requestPasswordReset(email: string): Promise<void> {
  const { error } = await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
  if (error) throw new Error(error.message ?? 'could not send reset email');
}

export async function listUsers(): Promise<AdminUser[]> {
  const { data, error } = await authClient.admin.listUsers({ query: { limit: 200 } });
  if (error) throw new Error(error.message ?? 'could not list users');
  return (data?.users ?? []) as AdminUser[];
}

export async function createUser(body: { email: string; password: string; name: string; role: 'admin' | 'user' }): Promise<void> {
  const { error } = await authClient.admin.createUser(body);
  if (error) throw new Error(error.message ?? 'could not create user');
}

export async function setRole(userId: string, role: 'admin' | 'user'): Promise<void> {
  const { error } = await authClient.admin.setRole({ userId, role });
  if (error) throw new Error(error.message ?? 'could not set role');
}

export async function banUser(userId: string): Promise<void> {
  const { error } = await authClient.admin.banUser({ userId });
  if (error) throw new Error(error.message ?? 'could not ban user');
}

export async function unbanUser(userId: string): Promise<void> {
  const { error } = await authClient.admin.unbanUser({ userId });
  if (error) throw new Error(error.message ?? 'could not unban user');
}

/**
 * Delete a person (#3346), through the issuer's own route rather than Better Auth's
 * `admin/remove-user` — which half-deleted anybody who had signed in to an app, and is refused
 * now. The server refuses your own account and the last administrator.
 */
export async function removeUser(userId: string): Promise<void> {
  await admin<{ deleted: string }>(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

/** What both Remove buttons ask before they call `removeUser` — one sentence, so they cannot drift. */
export const removeUserWarning = (email: string): string =>
  `Delete ${email}? Their sessions here end at once, and the tokens and consent every app holds from this issuer are revoked; an API that checks its tokens itself may accept one until it expires. Their sign-in methods are deleted. Your own apps on the platform are told to sign them out too; one that could not be told, and any other app, may keep its session until it ends. Apps keep whatever they stored under their user id. This cannot be undone.`;

/* ---- one person: what the user-detail screen at /users/:id reads and does ---- */

/**
 * One user, read through the list with an equality filter rather than by fetching all 200 and
 * finding the id in the browser. The filter is what makes a pasted `/users/<id>` link honest:
 * a deep link has to answer for a person past whatever page the list happens to show, and
 * "not on the first page" must not render as "no such person".
 *
 * `null` means the id matched nobody — the screen's 404, not an error.
 */
export async function getUser(userId: string): Promise<AdminUser | null> {
  const { data, error } = await authClient.admin.listUsers({
    query: { limit: 1, filterField: 'id', filterOperator: 'eq', filterValue: userId },
  });
  if (error) throw new Error(error.message ?? 'could not read that user');
  return ((data?.users ?? []) as AdminUser[])[0] ?? null;
}

/**
 * How this person can sign in. Served by the issuer's own admin API, not Better Auth's:
 * `listAccounts` answers only for the session making the call, so an administrator looking at
 * somebody else had no read at all (#1278). The password hash and the stored upstream tokens
 * stay on the server — see the endpoint in `src/admin-api.ts`.
 */
export async function adminSignInMethods(userId: string): Promise<AdminSignInMethod[]> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/sign-in-methods`);
  // boundary-lint-end R14
  if (!res.ok) throw new Error(await adminError(res, 'could not read their sign-in methods'));
  return ((await res.json()) as { methods: AdminSignInMethod[] }).methods;
}

/**
 * Take one of their sign-in methods away. Better Auth's `unlinkAccount` is the same
 * caller-scoped shape as `listAccounts`, so this is the issuer's own too.
 *
 * The server refuses their last way in with a 409, and that refusal is the interesting
 * answer rather than an edge case — the screen disables the button for the same reason, but
 * only the server knows whether a password row actually carries a hash.
 */
export async function adminRemoveSignInMethod(userId: string, accountId: string): Promise<void> {
  await admin<{ removed: string }>(
    `/users/${encodeURIComponent(userId)}/sign-in-methods/${encodeURIComponent(accountId)}`,
    { method: 'DELETE' },
  );
}

/**
 * Join `fromUserId` into `userId`: its sign-in methods move here and it is removed. The server
 * refuses a join that would strand an app's binding, remove an admin, or leave two passwords or
 * two BankIDs on one account — those come back as the error's message.
 */
export async function adminMergeUser(userId: string, fromUserId: string): Promise<void> {
  await admin<{ merged: string }>(`/users/${encodeURIComponent(userId)}/merge`, {
    method: 'POST',
    body: JSON.stringify({ from: fromUserId }),
  });
}

/**
 * Bring people over from another issuer, keeping their ids. A real call writes one batch of at
 * most `IMPORT_BATCH_LIMIT`, whole or not at all; a `dryRun` checks up to `DRY_RUN_LIMIT` and
 * writes nothing. The server holds every rule — this only carries them.
 */
export function importUsers(users: ImportEntry[], dryRun: boolean): Promise<ImportResult> {
  return admin<ImportResult>('/users/import', { method: 'POST', body: JSON.stringify({ users, dryRun }) });
}

/** One row of `account`, minus everything that is a credential. */
export interface AdminSignInMethod {
  id: string;
  /** `credential` for a password; otherwise the provider id, e.g. `google` or `bankid`. */
  provider: string;
  /** The subject the upstream knows them by — what tells two Google accounts apart. */
  accountId: string;
  createdAt: string | null;
  /**
   * Whether this row is actually a way in — the hash's existence, which is the only thing
   * about it a browser may be told. False today means one thing: a `credential` row carrying
   * no password. It is why "this cannot be removed" on screen can agree with the server
   * instead of counting rows and disagreeing with it.
   */
  usable: boolean;
}

/** A live session of this person, as the admin plugin reports it. */
export interface AdminSession {
  id: string;
  token: string;
  createdAt?: string | Date;
  expiresAt?: string | Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function listUserSessions(userId: string): Promise<AdminSession[]> {
  const { data, error } = await authClient.admin.listUserSessions({ userId });
  if (error) throw new Error(error.message ?? 'could not read their sessions');
  return (data?.sessions ?? []) as AdminSession[];
}

/**
 * Revoke ONE session — keyed by its token, which is what the plugin deletes on. That token is
 * the credential itself, so it is never rendered; it rides from the list read to this call and
 * no further.
 */
export async function revokeUserSession(sessionToken: string): Promise<void> {
  const { error } = await authClient.admin.revokeUserSession({ sessionToken });
  if (error) throw new Error(error.message ?? 'could not revoke that session');
}

/** End every session of a person, and every token applications hold for them. They can sign in again at once. */
export async function revokeUserSessions(userId: string): Promise<void> {
  const { error } = await authClient.admin.revokeUserSessions({ userId });
  if (error) throw new Error(error.message ?? 'could not revoke their sessions');
}

/**
 * Ban with the two things a ban needs to be reviewable later: why, and until when. The list
 * screen's bare `banUser` left both null, so the person's own error message said nothing and
 * no operator could tell a mistake from a decision.
 *
 * `days` is optional and its absence is the permanent ban — the plugin reads seconds, so the
 * conversion lives here rather than in the screen.
 *
 * The contract is enforced HERE rather than in the form, because a helper that quietly dropped
 * an empty reason would recreate the bare unreviewable ban this call exists to replace — and
 * the next caller would recreate it again. A blank reason and a zero, negative or fractional
 * expiry are refused before the request is made.
 */
export async function banUserWithReason(userId: string, reason: string, days?: number): Promise<void> {
  const why = reason.trim();
  if (!why) {
    throw new Error('A ban needs a reason: it is what this person is told at sign-in, and what makes the ban reviewable later.');
  }
  if (days !== undefined && !(Number.isInteger(days) && days > 0)) {
    throw new Error('An expiry is a whole number of days greater than zero — leave it empty for a ban with no end date.');
  }
  const { error } = await authClient.admin.banUser({
    userId,
    banReason: why,
    ...(days === undefined ? {} : { banExpiresIn: days * 24 * 60 * 60 }),
  });
  if (error) throw new Error(error.message ?? 'could not ban that user');
}

export async function setUserPassword(userId: string, newPassword: string): Promise<void> {
  const { error } = await authClient.admin.setUserPassword({ userId, newPassword });
  if (error) throw new Error(error.message ?? 'could not set their password');
}

/**
 * Mark the address verified, and it is not cosmetic. Better Auth refuses to attach an upstream
 * provider to an existing account at sign-in unless the local row is verified, and an account
 * an administrator created here never is — so without this lever the only symptom is a person
 * who cannot sign in with Google and an operator with nothing to do about it.
 */
export async function markEmailVerified(userId: string): Promise<void> {
  const { error } = await authClient.admin.updateUser({ userId, data: { emailVerified: true } });
  if (error) throw new Error(error.message ?? 'could not mark the address verified');
}

/** The issuer's own admin API answers `{ error }`; a proxy or a crash does not. */
async function adminError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `${fallback} (${res.status})`;
}

/* ---- the OIDC consent screen ---- */

/**
 * An authorize request waiting on an answer, as `/consent?…` carries it. The signed query IS
 * the request — there is no server-side consent code any more — and `client_id` / `scope` are
 * read out of it for display. `test/oidc-flow.test.ts` pins the parameter names, because they
 * are the library's choice rather than ours.
 */
export interface ConsentRequest {
  oauthQuery: string;
  clientId: string;
  scopes: string[];
  /** The resource the client asks a token for (RFC 8707), when the request names one. */
  resource?: string;
}

/** The relying party as the issuer knows it — what the consent screen names. */
export interface OAuthClient {
  clientId: string;
  name: string;
  icon: string | null;
}

/** Read the pending consent request off the current URL, or null if there is none. */
export function pendingConsent(url: URL): ConsentRequest | null {
  const oauthQuery = pendingOAuthQuery(url);
  const clientId = url.searchParams.get('client_id');
  if (!oauthQuery || !clientId) return null;
  const resource = url.searchParams.get('resource');
  return {
    oauthQuery,
    clientId,
    scopes: (url.searchParams.get('scope') ?? '').split(' ').filter(Boolean),
    ...(resource ? { resource } : {}),
  };
}

/**
 * Whether the app the pending consent is for may call the team's other apps as the signed-in
 * person (#3360), which the consent screen then says. The issuer reads the client and the resource
 * from the signed authorize request alone. Anything but a clear yes reads as no.
 */
export async function reachesOtherApps(oauthQuery: string): Promise<boolean> {
  try {
    // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
    const res = await fetch('/api/consent-reach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oauthQuery }),
    });
    // boundary-lint-end R14
    return res.ok && ((await res.json()) as { reachesOtherApps?: unknown }).reachesOtherApps === true;
  } catch {
    return false;
  }
}

/**
 * Who is asking. The pre-login endpoint answers with the publicly showable fields for a
 * client id inside a signed authorize request — so this works with OR without a session,
 * which is what lets the LOGIN screen name the application too, not just the consent screen.
 */
export async function oauthClient(clientId: string, oauthQuery: string | null): Promise<OAuthClient | null> {
  // boundary-lint-allow R14 a Better Auth route the issuer mounts; auth-server has no app model to generate a client from
  const res = await fetch('/api/auth/oauth2/public-client-prelogin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }),
  });
  // boundary-lint-end R14
  if (!res.ok) return null;
  const body = (await res.json()) as { client_id?: string; client_name?: string; logo_uri?: string };
  return { clientId: body.client_id ?? clientId, name: body.client_name ?? '', icon: body.logo_uri ?? null };
}

/**
 * Answer the consent request. Either way the issuer replies with the URI to send the browser
 * to — the RP's own callback, carrying an authorization code on accept and `access_denied` on
 * refuse. A denial is an answer the relying party receives, not a dead end.
 */
export async function answerConsent(input: { accept: boolean; oauthQuery: string }): Promise<string> {
  // boundary-lint-allow R14 a Better Auth route the issuer mounts; auth-server has no app model to generate a client from
  const res = await fetch('/api/auth/oauth2/consent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accept: input.accept, oauth_query: input.oauthQuery }),
  });
  // boundary-lint-end R14
  const body = (await res.json().catch(() => ({}))) as {
    // A same-origin `fetch` gets Better Auth's redirect envelope; a top-level navigation gets
    // a 302 and never reaches here. `redirect_uri` is the documented field name and is
    // accepted too, so this reads whichever the plugin sends.
    url?: string;
    redirect_uri?: string;
    error_description?: string;
    message?: string;
  };
  const target = body.url ?? body.redirect_uri;
  if (!res.ok || !target) {
    throw new Error(body.error_description ?? body.message ?? 'could not record your answer');
  }
  return target;
}

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  registration_endpoint?: string;
  id_token_signing_alg_values_supported?: string[];
}

/** The issuer's OIDC discovery document — shown in the dashboard so operators can wire RPs. */
export async function discovery(): Promise<Discovery | null> {
  const res = await fetch('/.well-known/openid-configuration');
  if (!res.ok) return null;
  return res.json();
}


/**
 * Sign in through an UPSTREAM provider — "continue with Microsoft".
 *
 * The pending authorize request rides along exactly as it does on the password path, and it
 * has to: this navigates away to Microsoft, and nothing on the far side remembers a relying
 * party was waiting. `oauthProvider` handles that case explicitly — its before-hook special-
 * cases `/sign-in/social` and puts the pending request into the OAuth STATE that survives the
 * round-trip, so the callback that sets the session also resumes the authorize. Drop
 * `oauth_query` here and sign-in works while the relying party is silently abandoned, which is
 * #898 wearing a different hat.
 *
 * There is nothing to await: the response is a redirect to the provider and the browser
 * client's `redirectPlugin` follows it. `errorCallbackURL` is what makes a refusal visible —
 * "account not linked" is a real outcome (see the trust toggle in the providers panel) and
 * without it the browser comes back to a blank sign-in screen with no reason given.
 *
 * `returnTo` is where the browser lands afterwards, and it is the ONLY thing carrying a
 * pasted console URL across this round trip: nothing else survives the navigation to the
 * provider and back. Callers pass `returnTarget(...)`, an allowlist of the console's own
 * paths — this value ends up in a redirect the issuer performs, so an arbitrary one would be
 * an open redirect with a trip through Google attached. The refusal comes back to the SAME
 * screen, so retrying after "connect it under Sign-in methods" still lands where it was going.
 */
export async function signInSocial(
  providerId: string,
  oauthQuery?: string | null,
  returnTo = '/',
  loginHint?: string,
): Promise<void> {
  const { error } = await authClient.signIn.social({
    provider: providerId,
    // Pre-fills the upstream's own account picker with the address already typed here.
    ...(loginHint ? { loginHint } : {}),
    callbackURL: returnTo,
    errorCallbackURL: socialErrorTarget(oauthQuery, returnTo),
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
  } as Parameters<typeof authClient.signIn.social>[0]);
  if (error) throw new Error(error.message ?? `could not start sign-in with ${providerId}`);
}

/**
 * Better Auth's refusal codes, as prose. The codes are the library's (`error=` on the
 * callback's error redirect), the words are ours, and both entry points below share them —
 * a sign-in refused at the door and a link refused from inside the account fail for the same
 * reasons and should say the same things.
 *
 * `account not linked` is the one anyone actually meets, and it has THREE fixes, in the order
 * they should be tried: the person connects the provider from their own account (no policy
 * change, and the account keeps its id), an administrator trusts the provider so the join
 * happens at sign-in, or the local address gets verified — Better Auth requires that of the
 * LOCAL row before an implicit join, whatever the provider is trusted with.
 */
const REFUSALS: Record<string, string> = {
  'account not linked':
    'That account already exists here, and this provider is not one of its sign-in methods yet. ' +
    'Sign in the way you did before and connect it under “Sign-in methods” — the account keeps ' +
    'its identity, so everything signed in through this issuer still knows you. An administrator ' +
    'can also make the join happen at sign-in by trusting the provider, which additionally ' +
    'requires the local account to have a verified email address.',
  email_does_not_match:
    'That provider account has a different email address from the one you are signed in as, so it ' +
    'was not connected. Sign in with the matching address, or connect an account that uses this one.',
  account_already_linked_to_different_user:
    'That provider account is already a sign-in method for someone else here. It can only belong ' +
    'to one account, so disconnect it there first.',
  unable_to_link_account:
    'The provider would not be accepted as a sign-in method for this account. It reported no ' +
    'verified email address, and it is not trusted here — an administrator can trust it in the ' +
    'Sign-in providers panel.',
};

/** One refusal code, translated; unknown codes keep the library's own words. */
function refusalText(url: URL, fallback: string): string {
  const code = url.searchParams.get('error') ?? '';
  // Codes arrive underscored (`account_not_linked`); the sign-in path spells that one with
  // spaces before it is url-ified, so both shapes are normalized to the keys above.
  // `Object.hasOwn` rather than a bare lookup: `code` is whatever the query string carried, so
  // `constructor` or `toString` would otherwise resolve up the prototype chain and hand back a
  // *function* as the refusal — which React renders by throwing, on the very screen that exists
  // to explain a refusal.
  const key = Object.hasOwn(REFUSALS, code) ? code : code.replace(/[_-]/g, ' ');
  const translated = Object.hasOwn(REFUSALS, key) ? REFUSALS[key] : undefined;
  if (translated) return translated;
  // `||`, not `??`: an absent `error` is read as `''` above, and a nullish fallback would
  // return that empty string — which renders as no message at all, leaving exactly the blank
  // screen these functions exist to prevent.
  return url.searchParams.get('error_description') || code || fallback;
}

/**
 * The reason a social sign-in came back refused, as Better Auth puts it on the error redirect.
 * Read on the SIGNED-OUT screen: `signInSocial` sends refusals to `/?social_error=1`.
 */
export function socialErrorFrom(url: URL, locale: Locale): string | null {
  if (!url.searchParams.has('social_error') && !url.searchParams.has('error')) return null;
  // The one refusal someone signing in meets. The rest are about connecting a provider, on the
  // account screen, which is the console's and in English.
  if (locale === 'sv' && (url.searchParams.get('error') ?? '').replace(/[_-]/g, ' ') === 'account not linked') {
    return translate(locale, 'refusal.notLinked');
  }
  return refusalText(url, translate(locale, 'refusal.refused'));
}

/**
 * The same, for a refused LINK — `connectProvider` sends those to `/account?link_error=1`, a
 * different marker on purpose: a signed-in person is bounced back into the console, where
 * nothing reads the sign-in screen's error and the failure would otherwise be silent. The
 * path matters as much as the marker: it has to be the screen that READS the marker, which
 * is the account screen, not wherever the console happens to open.
 */
export function linkErrorFrom(url: URL): string | null {
  if (!url.searchParams.has('link_error')) return null;
  return refusalText(url, 'the provider was not connected');
}

/* ---- your places (#1670) ---- */

/**
 * Where the SIGNED-IN account holds a principal, across every app that signs in at this issuer.
 * The server takes the account from the session and from nothing this sends, so there is no
 * parameter to pass — asking about anyone else is not a request this client can even make.
 */
export async function myPlaces(): Promise<Place[]> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  const res = await fetch('/api/account/places', { credentials: 'same-origin' });
  // boundary-lint-end R14
  return placesOf(await readIssuerJson(res, 'Your places', isPlacesAnswer));
}

/* ---- the sign-in methods on your own account ---- */

/**
 * One way this account can be signed into: `credential` is a password, `bankid` a BankID,
 * anything else is an upstream provider's id. The `id` is the ACCOUNT row's rather than the
 * provider's — one person may hold two accounts with the same provider, and that id is what
 * disconnecting addresses.
 */
export interface SignInMethod {
  id: string;
  provider: string;
  createdAt: string | null;
}

/** Every sign-in method on the CURRENT session's account. */
export async function signInMethods(): Promise<SignInMethod[]> {
  const { data, error } = await authClient.listAccounts();
  if (error) throw new Error(error.message ?? 'could not read your sign-in methods');
  return (data ?? []).map((account) => ({
    id: account.id,
    provider: account.providerId,
    createdAt: account.createdAt ? new Date(account.createdAt).toISOString() : null,
  }));
}

/**
 * Add an upstream provider to the account that is ALREADY signed in — the answer to "that
 * account exists here but is not linked to this provider", and the one that needs no policy
 * change from an administrator.
 *
 * The difference from `signInSocial` is the whole feature. That one asks the issuer to decide
 * whether a stranger holding a verified address may become an existing account; this one
 * rides a session, so the OAuth state carries `link: { userId }` and the callback attaches the
 * upstream account to THAT user id. Nothing is created and nothing is merged: the account
 * keeps its id, so every relying party's `sub` keeps meaning the same person.
 *
 * Navigates away — the browser client's redirect plugin follows the `url` this answers — so
 * nothing after it runs on success. Refusals come back through `errorCallbackURL`, which is
 * why it is set: without it a refused link lands somewhere that says nothing happened.
 *
 * Both callbacks name `/account` rather than `/`. Now that the console routes, `/` is not a
 * screen — it is replaced with whichever section the viewer may see first, and that hop drops
 * the query string. Coming back to `/` would land an administrator on the user list with the
 * refusal silently gone, which is the exact failure `errorCallbackURL` exists to prevent.
 */
export async function connectProvider(providerId: string): Promise<void> {
  const { error } = await authClient.linkSocial({
    provider: providerId,
    callbackURL: '/account',
    errorCallbackURL: '/account?link_error=1',
  } as Parameters<typeof authClient.linkSocial>[0]);
  if (error) throw new Error(error.message ?? `could not start connecting ${providerId}`);
}

/**
 * Remove one sign-in method. Better Auth refuses the LAST one (an account nobody can sign
 * into is not a state to offer), and requires a recent session — an old one is asked to sign
 * in again rather than quietly failing.
 */
export async function disconnectProvider(accountId: string): Promise<void> {
  const { error } = await authClient.unlinkAccount({ accountId });
  if (error) throw new Error(error.message ?? 'could not disconnect that sign-in method');
}

/* ---- what the login screen knows about the client that sent someone here ---- */

/**
 * The theme a relying party's operator stored in its client `metadata.theme` — the
 * vocabulary `src/branding.ts` defines and sanitizes (Clerk-shaped names, one CSS custom
 * property each; see `applyClientTheme` in theme-apply.ts for the mapping). Every key optional;
 * an empty object is the unbranded default, and is also what an unknown or disabled
 * client id answers — deliberately indistinguishable, so this read is not a registry oracle.
 */
export type { ClientTheme };

/**
 * The sign-in methods ONE relying party accepts — the issuer's own live providers already
 * narrowed by that client's policy (`src/sign-in-policy.ts`), so this list is what the screen
 * should draw rather than something to filter again here.
 *
 * `restricted` says an operator narrowed this client deliberately. It is what separates "the
 * only button, because that is all this application allows" from "the only button, because
 * that is all the issuer has" — and only the first may skip the screen and redirect straight
 * through.
 *
 * An empty `providers` with `password: false` is a real answer, not a loading state: a policy
 * whose provider was removed from the issuer afterwards. The screen says so plainly instead
 * of showing a form that cannot work.
 */
export interface ClientSignIn {
  providers: PublicProvider[];
  password: boolean;
  restricted: boolean;
  passwordSecondFactor?: 'sms';
  /** Ask for an email or BankID first; the method follows from the address. */
  identifierFirst?: true;
  /** The one method this client sends everyone to (`effectiveSignIn` on the server). */
  straightThrough?: string;
}

/** What the second step does for one address (`resolveSignInRoute` on the server). */
export type SignInRoute =
  | { kind: 'provider'; provider: PublicProvider }
  | { kind: 'password'; secondFactor?: 'sms' }
  | { kind: 'none' };

/**
 * The identifier-first screen's second step. The answer comes from the client's policy and
 * the address's domain alone — the same whether or not an account exists. A failed read is an
 * error shown to the person, never a guess: guessing "password" for an address that is
 * routed to a directory would only send them to a form the issuer then refuses.
 */
export async function resolveSignInRoute(clientId: string | null, identifier: string): Promise<SignInRoute> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  const res = await fetch('/api/sign-in-route', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, identifier }),
  });
  // boundary-lint-end R14
  if (!res.ok) throw new Error('Could not look up how to sign in. Try again.');
  return (await res.json()) as SignInRoute;
}

/** Theme + sign-in methods for a client id, in one read. */
export interface ClientOptions {
  theme: ClientTheme;
  /** The issuer's language, for a browser that offers none we speak. */
  defaultLocale: Locale;
  signIn: ClientSignIn;
}

/**
 * The per-client read behind the login screen. Any failure falls back to the issuer's plain
 * defaults — an unbranded card offering everything — because a person mid-sign-in must reach
 * a form whatever happened to this request.
 *
 * The fallback is deliberately the PERMISSIVE one, and it is safe here for one reason only:
 * this read decides what is drawn, never what is accepted. The policy itself is enforced at
 * `/oauth2/authorize`, where no browser gets a vote — so the worst a failed read can do is
 * offer a button that the issuer then refuses to honour.
 *
 * The CONSOLE's own policy is the exception, and it is not a hole in that argument so much as
 * a smaller claim: a console sign-in never reaches `/oauth2/authorize`, so nothing enforces
 * it and the buttons ARE the whole feature (`src/console-client.ts` says so at length). The
 * permissive fallback is what an operator gets back when this read fails, which is the same
 * thing `/login?builtin=0` hands them deliberately.
 */
export async function clientOptions(clientId: string | null, issuerProviders: PublicProvider[]): Promise<ClientOptions> {
  const fallback: ClientOptions = {
    theme: {},
    defaultLocale: 'en',
    signIn: { providers: issuerProviders, password: true, restricted: false },
  };
  try {
    // No client id is the console asking about ITSELF, and the server resolves that to the
    // built-in console application (`src/console-client.ts`). The browser never spells that
    // id out, so there is one place the default lives and it is not this one.
    const query = clientId === null ? '' : `?client_id=${encodeURIComponent(clientId)}`;
    // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
    const res = await fetch(`/api/client-options${query}`);
    // boundary-lint-end R14
    if (!res.ok) return fallback;
    const body = (await res.json()) as Partial<ClientOptions>;
    return { theme: body.theme ?? {}, defaultLocale: body.defaultLocale ?? 'en', signIn: body.signIn ?? fallback.signIn };
  } catch {
    return fallback;
  }
}

/* ---- BankID sign-in ---- */

/**
 * BankID is not a redirect flow: the browser stays HERE while the person approves in the
 * BankID app, so these four calls are the whole conversation. `start` opens an order; the
 * QR endpoint serves a fresh frame each second (the code is computed server-side — the
 * secret behind it never reaches this page); `collect` polls every two seconds and, on
 * completion, IS the sign-in — the response sets the session cookie.
 *
 * A pending authorize request resumes exactly as the password path does: `oauth_query`
 * rides in the collect body, and the issuer answers the completing poll with the redirect
 * envelope instead of a status. The caller watches for it and navigates.
 */
export interface BankIdStart {
  orderRef: string;
  /** `bankid:///?autostarttoken=…` — same-device start, rendered as a link/button. */
  autoStartUrl: string;
  /** The first animated-QR frame (the raw `bankid.…` string, not an image). */
  qr: string;
}

/** A completed order that has to prove an address before it becomes a session. */
export interface BankIdEmailRequired {
  status: 'email_required';
  token: string;
  /** May this person put it off? Only an existing placeholder account, and only a few times. */
  canSkip: boolean;
}

export type BankIdCollectResult =
  | { status: 'pending' | 'failed' | 'complete'; hintCode: string | null }
  | BankIdEmailRequired
  | { redirect: boolean; url: string };

export async function bankidStart(link = false): Promise<BankIdStart> {
  return authApi('/bankid/start', { method: 'POST', body: JSON.stringify({ link }) });
}

export const inviteAccount = (email: string, name: string) => authApi('/invitation/create', { method: 'POST', body: JSON.stringify({ email, name }) });
export const acceptAccountInvitation = (token: string) => authApi<{ email: string }>('/invitation/accept', { method: 'POST', body: JSON.stringify({ token }) });
export const invitationPassword = (password: string) => authApi('/invitation/password', { method: 'POST', body: JSON.stringify({ password }) });
export const phoneStatus = () => authApi<{ available: boolean; enrolled: boolean; emailVerified: boolean; suffix: string | null }>('/phone/status');
/** Sent with the signed authorize query when there is one, so an expired sign-in is refused at
 *  the send — before Twilio is asked for a code nobody could use. */
export const sendPhoneCode = (phoneNumber?: string, oauthQuery?: string | null) =>
  authApi('/phone/send', { method: 'POST', body: JSON.stringify({ phoneNumber, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }) });
export async function verifyPhoneCode(code: string, oauthQuery?: string | null): Promise<void> {
  const result = await authApi<{ redirect?: boolean; url?: string }>('/phone/verify', { method: 'POST', body: JSON.stringify({ code, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }) });
  if (result.redirect && result.url) window.location.assign(result.url);
}

export async function bankidQr(orderRef: string): Promise<string> {
  return (await authApi<{ qr: string }>('/bankid/qr', { method: 'POST', body: JSON.stringify({ orderRef }) })).qr;
}

export const bankidEmailSend = (token: string, email: string) =>
  authApi<{ sent: boolean }>('/bankid/email/send', { method: 'POST', body: JSON.stringify({ token, email }) });

const bankidEmailResume = (path: string, body: object, oauthQuery: string | null) =>
  authApi<{ status: 'complete' } | { redirect: boolean; url: string }>(path, {
    method: 'POST',
    body: JSON.stringify({ ...body, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }),
  });

export const bankidEmailVerify = (token: string, code: string, oauthQuery: string | null) =>
  bankidEmailResume('/bankid/email/verify', { token, code }, oauthQuery);

export const bankidEmailSkip = (token: string, oauthQuery: string | null) =>
  bankidEmailResume('/bankid/email/skip', { token }, oauthQuery);

export async function bankidCollect(orderRef: string, oauthQuery?: string | null): Promise<BankIdCollectResult> {
  return authApi('/bankid/collect', {
    method: 'POST',
    body: JSON.stringify({ orderRef, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }),
  });
}

export async function bankidCancel(orderRef: string): Promise<void> {
  await authApi('/bankid/cancel', { method: 'POST', body: JSON.stringify({ orderRef }) }).catch(() => undefined);
}

/* ---- the relying-party registry ---- */

/**
 * Two servers answer this panel, and the split is deliberate.
 *
 * Everything that CHANGES a client is `oauthProvider`'s own endpoint under `/api/auth/*`,
 * gated by the `clientPrivileges` hook (administrators only). The hand-written registry that
 * used to sit behind `/api/admin/clients` is gone with the 1.6 plugin that made it necessary.
 *
 * The LIST is still ours, because the library's `/oauth2/get-clients` answers "the clients
 * YOU created" — filtered by the caller's user id. An issuer's registry also holds clients
 * another admin registered and clients that registered themselves with no user at all, and an
 * operator who cannot see those cannot withdraw them. Both paths return the same RFC 7591
 * field names, so this file has one client shape.
 */
async function authApi<T>(path: string, init?: RequestInit): Promise<T> {
  // boundary-lint-allow R14 a Better Auth route the issuer mounts; auth-server has no app model to generate a client from
  const res = await fetch(`/api/auth${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
  });
  // boundary-lint-end R14
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    error_description?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(body.error_description ?? body.message ?? body.error ?? `request failed (${res.status})`);
  }
  return body as T;
}

async function admin<T>(path: string, init?: RequestInit): Promise<T> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  const res = await fetch(`/api/admin${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
  });
  // boundary-lint-end R14
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `request failed (${res.status})`);
  return body as T;
}

/**
 * `web` keeps a secret on a server; `native` is a public client (PKCE, no usable secret).
 * Both are relying parties a person signs into. `machine` is not: it is an unattended client
 * that authenticates with its own secret (`client_credentials`), so it has no redirect URIs,
 * no consent and no sign-in policy. The plugin knows only the first two; `machine` is this
 * issuer's name for a client whose one grant is `client_credentials` (`src/admin-api.ts`).
 */
export type ApplicationType = 'web' | 'native' | 'machine';
export const APPLICATION_TYPES: ApplicationType[] = ['web', 'native', 'machine'];

/**
 * A registered relying party, in the plugin's RFC 7591 wire shape. The secret is never here
 * and cannot be: `storeClientSecret` defaults to `hashed`, so the stored value is not the
 * credential. `client_secret_set` is the only honest thing to say about an existing one.
 */
export interface RegisteredClient {
  client_id: string;
  client_name?: string;
  logo_uri?: string;
  redirect_uris: string[];
  scope?: string;
  token_endpoint_auth_method?: string;
  application_type?: string;
  disabled?: boolean;
  skip_consent?: boolean;
  /** Whether this client may end a session (RP-initiated logout). Off unless set. */
  enable_end_session?: boolean;
  /** Where it may be sent afterwards — a separate list from `redirect_uris`. */
  post_logout_redirect_uris?: string[];
  /** Where the issuer posts a logout token when a session signed in from here ends. */
  backchannel_logout_uri?: string;
  user_id?: string;
  client_id_issued_at?: number;
  metadata?: Record<string, unknown>;
  client_secret_set?: boolean;
  /** What a `machine` client may be granted — a subset of the issuer's `MACHINE_SCOPES`. */
  client_credentials_scopes?: string[];
  /**
   * The issuer's own admin console (`src/console-client.ts`), rather than an application
   * somebody registered. It has no redirect URIs, no secret and no Remove button — what it
   * has is the theme and the sign-in methods THIS screen is drawn with.
   */
  builtin?: boolean;
  /** Nobody can sign in here: its sign-in policy accepts no method this issuer offers now. */
  no_sign_in_method?: boolean;
}

/** The editable half of a relying party — what the new/edit form collects. */
export interface ClientDraft {
  client_name: string;
  application_type: 'web' | 'native';
  redirect_uris: string[];
  logo_uri?: string;
  metadata?: Record<string, unknown>;
  skip_consent: boolean;
  enable_end_session: boolean;
  post_logout_redirect_uris: string[];
  /** `null` clears it on an edit; a new application leaves it out instead. */
  backchannel_logout_uri?: string | null;
  disabled: boolean;
}

/**
 * The editable half of a machine client. Every sign-in field is absent rather than empty: the
 * admin API refuses each of them on a machine client, so a draft that cannot carry them is
 * one that cannot be refused for them.
 */
export interface MachineClientDraft {
  client_name: string;
  application_type: 'machine';
  client_credentials_scopes: string[];
  logo_uri?: string;
  metadata?: Record<string, unknown>;
  disabled: boolean;
}

/** Every registered client — ours, because the library's list is per-owner (see above). */
export async function listOAuthClients(): Promise<RegisteredClient[]> {
  return (await admin<{ clients: RegisteredClient[] }>('/clients')).clients;
}

/**
 * Register a relying party. The secret comes back here and nowhere else, ever again — it is
 * stored hashed, so no endpoint can return it later.
 */
export async function createOAuthClient(
  draft: ClientDraft | MachineClientDraft,
): Promise<{ client: RegisteredClient; clientSecret: string }> {
  // Through our worker, which calls the plugin's `SERVER_ONLY` admin endpoint: it mints the
  // id, mints and hashes the secret, and validates the redirect URIs — and it is the only
  // variant that can set `skip_consent`, which is exactly why a browser cannot reach it.
  const created = await admin<RegisteredClient & { client_secret?: string }>('/clients', {
    method: 'POST',
    // The plugin's registration body types `post_logout_redirect_uris` as a NON-empty array,
    // so an empty one is a 400 rather than "no post-logout targets". Omit it instead; our own
    // PATCH accepts `[]` and is what clears a list that already exists.
    body: JSON.stringify(
      draft.application_type === 'machine' || draft.post_logout_redirect_uris.length
        ? draft
        : { ...draft, post_logout_redirect_uris: undefined },
    ),
  });
  return { client: created, clientSecret: created.client_secret ?? '' };
}

/**
 * Edit a client — OURS, not the plugin's. Every client-mutating endpoint it exposes requires
 * the caller to be the client's registrant, so an operator cannot rename or disable an
 * application someone else registered, and `disabled` is not in its update body at all.
 */
export async function updateOAuthClient(
  clientId: string,
  update: Partial<ClientDraft> | Partial<MachineClientDraft>,
): Promise<RegisteredClient> {
  return admin(`/clients/${encodeURIComponent(clientId)}`, { method: 'PATCH', body: JSON.stringify(update) });
}

export async function rotateOAuthClientSecret(
  clientId: string,
): Promise<{ client: RegisteredClient; clientSecret: string }> {
  const rotated = await authApi<RegisteredClient & { client_secret?: string }>('/oauth2/client/rotate-secret', {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId }),
  });
  return { client: rotated, clientSecret: rotated.client_secret ?? '' };
}

/** Un-register a client. Its tokens and consents reference it, so the schema cascades them. */
export async function deleteOAuthClient(clientId: string): Promise<void> {
  await admin(`/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
}

/* ---- the issuer's own settings (`/api/admin`) ---- */

/**
 * What an upstream sign-in does when its email address already belongs to an account here.
 * `link` joins them (on Better Auth's terms: the address vouched for upstream or the provider
 * trusted, AND the local address verified); `block` never joins implicitly. There is no
 * "separate accounts" value — Better Auth resolves an email to exactly one user.
 */
export type AccountLinkingMode = 'link' | 'block';

export interface IssuerSettings {
  allowSignup: boolean;
  accountLinking: AccountLinkingMode;
  /**
   * `MACHINE_SCOPES` — what a machine client may be granted. The same key the platform's Env
   * tab writes; the settings PATCH replaces it whole, and refuses a list the issuer would not
   * honour (a sign-in scope, a malformed token) rather than storing it.
   */
  machineScopes: string[];
  /** Why `MACHINE_SCOPES` was refused, when it was — `machineScopes` is then empty. */
  machineScopesError?: string;
  /** `ISSUER_THEME` — what every hosted screen starts from, as a theme file. */
  issuerTheme: Record<string, unknown>;
  /** `ISSUER_LOCALE` — the language when a browser's languages are none we speak. */
  defaultLocale: Locale;
}

export async function issuerSettings(): Promise<IssuerSettings> {
  return admin('/settings');
}

/**
 * The version this issuer is serving — the platform's id for the push, the same one every log
 * line carries and the console admits and promotes. `null` on a standalone or local issuer.
 */
export async function issuerVersion(): Promise<{ versionId: string | null }> {
  return admin('/version');
}

/** A partial patch: only the settings named are written, so one control cannot revert another. */
export async function setIssuerSettings(
  patch: Partial<Pick<IssuerSettings, 'allowSignup' | 'accountLinking' | 'machineScopes' | 'issuerTheme' | 'defaultLocale'>>,
): Promise<IssuerSettings> {
  return admin('/settings', { method: 'PATCH', body: JSON.stringify(patch) });
}

/* ---- the page template (`/api/admin/branding/templates/universal-login`, #3350) ---- */

const PAGE_TEMPLATE_PATH = '/branding/templates/universal-login';

/** Where the editor posts a draft to be drawn, as a form into its preview frame. */
export const PAGE_TEMPLATE_PREVIEW_URL = `/api/admin${PAGE_TEMPLATE_PATH}/preview`;

/** The install's page template, or null when the built-in page is used. */
export async function pageTemplate(): Promise<string | null> {
  // boundary-lint-allow R14 an issuer route; auth-server has no app model to generate a client from
  const res = await fetch(`/api/admin${PAGE_TEMPLATE_PATH}`);
  // boundary-lint-end R14
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(await adminError(res, 'could not read the page template'));
  return ((await res.json()) as { body: string }).body;
}

/** Set the template. Refused with every problem found, in one message. */
export async function setPageTemplate(template: string): Promise<void> {
  await admin(PAGE_TEMPLATE_PATH, { method: 'PUT', body: JSON.stringify({ template }) });
}

/** Remove the template: the screens go back to the built-in page. */
export async function removePageTemplate(): Promise<void> {
  await admin(PAGE_TEMPLATE_PATH, { method: 'DELETE' });
}

/* ---- the Username-Password connection (`/api/admin/connections/password`) ---- */

/** Where a connection setting's effective value came from. `env` is the deprecated fallback key. */
export type SettingSource = 'connection' | 'env' | 'default';

/**
 * The password connection's own settings (#3344), kept on the connection rather than among the
 * issuer-wide keys `IssuerSettings` carries.
 */
export interface DatabaseConnectionSettings {
  /** A password sign-in is refused until the address is verified; sign-up sets no session, the link does. */
  requireEmailVerification: boolean;
  /**
   * `connection` once the connection has a value of its own. `env` while it is still read from
   * the deprecated `REQUIRE_EMAIL_VERIFICATION` key; `default` when neither is set (off).
   */
  requireEmailVerificationSource: SettingSource;
}

export async function databaseConnectionSettings(): Promise<DatabaseConnectionSettings> {
  return admin('/connections/password');
}

/** A partial patch, like `setIssuerSettings`: only what is named is written. */
export async function setDatabaseConnectionSettings(
  patch: Partial<Pick<DatabaseConnectionSettings, 'requireEmailVerification'>>,
): Promise<DatabaseConnectionSettings> {
  return admin('/connections/password', { method: 'PATCH', body: JSON.stringify(patch) });
}

/* ---- the upstream identity providers (`/api/admin`) ---- */

/** A provider the issuer knows how to be a relying party of. Served with the configured rows. */
export interface ProviderCatalogueEntry {
  id: string;
  label: string;
  tenantField?: { label: string; placeholder: string; hint: string };
  /**
   * Set ⇔ this entry is a NAMED GENERIC provider (Supabase): the catalogue names it and its
   * button, and the operator supplies the issuer URL this field describes. Absent, the entry
   * is one Better Auth ships built-in and takes no issuer at all.
   */
  issuerField?: { label: string; placeholder: string; hint: string };
  console: string;
}

/** One configured upstream. The secret is never sent back — only whether there is one. */
export interface ConfiguredProvider {
  id: string;
  clientId: string;
  clientSecretSet: boolean;
  tenantId: string | null;
  /** Set ⇔ a custom (generic OIDC) provider: the upstream's issuer URL. */
  issuer: string | null;
  /** The custom provider's display name — what its sign-in button says. */
  label: string | null;
  allowSignup: boolean;
  trustEmail: boolean;
  disabled: boolean;
  /** The redirect URI to register upstream, so the panel never makes anyone guess it. */
  callbackPath: string;
  /** Set when the row is not offered for sign-in: why, and that saving it again re-discovers. */
  attention: string | null;
  updatedAt: number | null;
  /**
   * Delivered by the platform (#1544): its credential is the platform's, so the panel offers the
   * operator's decisions and nothing else. Only on the read; a save never sends it.
   */
  platform?: boolean;
}

/** The editable half — `clientSecret` omitted on an edit means "keep the stored one". */
export interface ProviderDraft {
  clientId: string;
  clientSecret?: string;
  tenantId?: string | null;
  /** Custom providers only: required there, refused on a catalogue id. */
  issuer?: string | null;
  label?: string | null;
  allowSignup: boolean;
  trustEmail: boolean;
  disabled: boolean;
}

/**
 * Platform sign-in (#1544) on an install the platform provisioned: whether it holds the relay
 * client the platform registers it with, and how the last attempt to bring that up to date went.
 * Null standalone, where there is no platform to ask.
 */
export interface PlatformSignIn {
  clientHeld: boolean;
  last: HealRecord | null;
}

export async function identityProviders(): Promise<{
  catalogue: ProviderCatalogueEntry[];
  providers: ConfiguredProvider[];
  platformSignIn: PlatformSignIn | null;
}> {
  return admin('/providers');
}

/** Ask the platform to register this issuer for its sign-in providers now, and say what it answered. */
export async function syncPlatformSignIn(): Promise<HealResult> {
  return (await admin<{ result: HealResult }>('/social-relay/sync', { method: 'POST' })).result;
}

export async function saveIdentityProvider(id: string, draft: ProviderDraft): Promise<ConfiguredProvider> {
  return admin(`/providers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(draft) });
}

export async function removeIdentityProvider(id: string): Promise<void> {
  await admin(`/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* ---- BankID configuration (`/api/admin`) ---- */

/** The stored BankID configuration, as the panel may know it — certificates in, never out. */
export interface BankIdSettings {
  environment: 'test' | 'production';
  certSet: boolean;
  caSet: boolean;
  allowSignup: boolean;
  requireEmail: boolean;
  disabled: boolean;
  updatedAt: number;
  /** The last connection test, or null when none has run since the certificate was saved. */
  probe: BankIdProbe | null;
  /**
   * How this deployment presents the certificate: itself (`direct`), through the platform's
   * sign-in relay (`hop`), or not at all (`none` — BankID is never offered).
   */
  transport: 'direct' | 'hop' | 'none';
}

/** A connection test: BankID's `collect` for an order that does not exist (`probeBankId`). */
export interface BankIdProbe {
  ok: boolean;
  at: number;
  /** Where a failed test stopped: `tls.config`, `tcp.open`, `tls.handshake`, `http.response`, … */
  stage?: string;
  detail?: string;
  stages?: { stage: string; ms: number; protocol?: string; status?: number }[];
}

/** The editable half. Cert/key omitted on an edit means "keep the stored ones";
 *  `caCert: null` clears a trust-anchor override back to the embedded BankID root. */
export interface BankIdDraft {
  environment: 'test' | 'production';
  clientCert?: string;
  clientKey?: string;
  caCert?: string | null;
  allowSignup: boolean;
  requireEmail: boolean;
  disabled: boolean;
}

export async function bankidSettings(): Promise<BankIdSettings | null> {
  return (await admin<{ bankid: BankIdSettings | null }>('/bankid')).bankid;
}

export async function saveBankidSettings(draft: BankIdDraft): Promise<BankIdSettings> {
  return admin('/bankid', { method: 'PUT', body: JSON.stringify(draft) });
}

/** Test the connection with the stored certificate, and record the answer. */
export async function testBankid(): Promise<BankIdSettings> {
  return admin('/bankid/test', { method: 'POST' });
}

export async function removeBankid(): Promise<void> {
  await admin('/bankid', { method: 'DELETE' });
}

/* ---- the issuer's own email provider (`/api/admin/email-provider`, `src/email-provider.ts`) ---- */

export type EmailProviderSignIn = 'certificate' | 'own-certificate' | 'client-secret';

/** The certificate the administrator uploads to the app registration; `next` while one is rotated in. */
export interface EmailProviderCertificate {
  pem: string;
  thumbprint: string;
  notAfter: string;
  supplied?: boolean;
  next?: { pem: string; thumbprint: string; notAfter: string };
}

/** An outcome the panel shows: a sign-in test, a test mail, or the last send that failed. */
export interface EmailProviderOutcome {
  ok: boolean;
  at: number;
  error: string | null;
}

export interface EmailProviderSettings {
  provider: 'microsoft365';
  from: string;
  tenantId: string;
  clientId: string;
  signInWith: EmailProviderSignIn;
  clientSecretSet: boolean;
  clientSecretExpiresAt: string | null;
  certificate: EmailProviderCertificate | null;
  enabled: boolean;
  updatedAt: number;
  /** The last sign-in test; `refused` is Microsoft saying no for good rather than "not yet". */
  probe: (EmailProviderOutcome & { refused: boolean; facts: { label: string; value: string }[] }) | null;
  testMail: EmailProviderOutcome | null;
  lastFailure: EmailProviderOutcome | null;
}

/** The editable half. A credential field left out means "keep the stored one". */
export interface EmailProviderDraft {
  provider: 'microsoft365';
  from: string;
  tenantId: string;
  clientId: string;
  signInWith: EmailProviderSignIn;
  clientSecret?: string;
  clientSecretExpiresOn?: string;
  ownPrivateKey?: string;
  ownCertificate?: string;
  rotateCertificate?: boolean;
  enabled: boolean;
}

export async function emailProviderSettings(): Promise<EmailProviderSettings | null> {
  return (await admin<{ emailProvider: EmailProviderSettings | null }>('/email-provider')).emailProvider;
}

export async function saveEmailProvider(draft: EmailProviderDraft): Promise<EmailProviderSettings> {
  return admin('/email-provider', { method: 'PUT', body: JSON.stringify(draft) });
}

/** Sign in with the stored credential and record Microsoft's answer. Sends nothing. */
export async function testEmailProvider(): Promise<EmailProviderSettings> {
  return admin('/email-provider/test', { method: 'POST' });
}

/** Send a test mail to the signed-in administrator through the stored provider. */
export async function sendEmailProviderTestMail(): Promise<EmailProviderSettings> {
  return admin('/email-provider/test-mail', { method: 'POST' });
}

export async function removeEmailProvider(): Promise<void> {
  await admin('/email-provider', { method: 'DELETE' });
}

/* ---- what happened when people tried to sign in (`/api/admin/sign-in-log`) ---- */

/**
 * One hop of a federated sign-in, as the issuer recorded it (`src/sign-in-log.ts`).
 *
 * Two rows per attempt, and the PAIR is the diagnosis. A `started` with no `callback` beside it
 * is the most telling shape there is: the person was sent to the upstream and never came back,
 * so whatever refused them did so on the provider's own screen — and `authority` is then the
 * only thing that can say why, because a single-tenant app registration addressed through
 * Microsoft's `common` authority fails exactly like this.
 */
export interface SignInAttempt {
  id: number;
  at: number;
  method: string;
  outcome: 'started' | 'succeeded' | 'failed';
  phase: string;
  authority: string | null;
  error: string | null;
  errorDescription: string | null;
  clientId: string | null;
  userId: string | null;
  /** Which ATTEMPT this hop belongs to — the two rows of one round trip share it. */
  correlation: string | null;
  /**
   * Auth0's log type code for this hop (`s` success login, `f` failed login), derived on the
   * server from `(outcome, phase)`. `null` for a `started` hop: Auth0 logs no row for "sent to
   * the upstream", so there is no code to borrow, and inventing one would claim a compatibility
   * this log does not have.
   */
  type: SignInLogType | null;
}

/** The Auth0 log type codes this log can carry: `s` and `f`, with the refusal's own code beside `f`. */
export type SignInLogType = 's' | 'f';

export interface SignInLogPage {
  attempts: SignInAttempt[];
  total: number;
  /** How long the issuer keeps a row, and the most rows it keeps — the screen says so. */
  retention: SignInLogRetention;
}

export interface SignInLogRetention {
  days: number;
  rows: number;
}

export interface SignInLogFilter {
  method?: string;
  outcome?: 'started' | 'succeeded' | 'failed';
  limit?: number;
  /**
   * The `id` of the oldest row already shown — ask for what comes BEFORE it.
   *
   * Keyset, not offset, and the server is built that way for a reason the screen inherits: the
   * table is a ring pruned on write, so rows shift out from under a reader and an offset would
   * silently skip whatever moved. An id cannot.
   */
  before?: number;
  /** Only hops of sign-ins into this relying party — the Application's Logs tab. */
  clientId?: string;
  /** Only hops that resolved to this account — the User's Logs tab. */
  userId?: string;
}

export async function signInLog(filter: SignInLogFilter = {}): Promise<SignInLogPage> {
  const query = new URLSearchParams();
  if (filter.method) query.set('method', filter.method);
  if (filter.outcome) query.set('outcome', filter.outcome);
  if (filter.before !== undefined) query.set('before', String(filter.before));
  if (filter.clientId) query.set('client_id', filter.clientId);
  if (filter.userId) query.set('user_id', filter.userId);
  query.set('limit', String(filter.limit ?? 50));
  return admin(`/sign-in-log?${query}`);
}

/**
 * Succeeded and failed sign-ins in each window between consecutive `bounds` (ms) — counted by
 * the issuer, so a busy week is not a page walk. `cutAt` is where the log starts when its row
 * cap, not its age, decided that; windows before it were not kept.
 */
export async function signInWindows(bounds: number[]): Promise<{
  windows: { succeeded: number; failed: number }[];
  cutAt: number | null;
  retention: SignInLogRetention;
}> {
  return admin(`/sign-in-log/windows?bounds=${bounds.join(',')}`);
}

/**
 * One log row by id, with the other hops of the same attempt (`correlation`) — the pair is the
 * diagnosis, so the entry's own screen shows both. `null` once retention has pruned it.
 */
export async function signInLogEntry(id: number): Promise<{ attempt: SignInAttempt; related: SignInAttempt[] } | null> {
  try {
    return await admin(`/sign-in-log/${id}`);
  } catch (e) {
    if (e instanceof Error && /not found/i.test(e.message)) return null;
    throw e;
  }
}

/* ---- APIs: the resource servers this issuer mints tokens for (`/api/admin/resources`) ---- */

/**
 * One `oauth_resource` row — an RFC 8707 audience a client may ask for. `platform` rows are the
 * MCP endpoints the dashboard registered for the verticals bound to this issuer
 * (`src/resources.ts`); they are read-only here because the platform rewrites them whole.
 */
export interface ApiResource {
  identifier: string;
  name: string | null;
  source: 'platform' | 'issuer';
  /** The vertical scope a platform row was registered for, when it is one. */
  scopeId: string | null;
  scopes: string[];
}

export async function listApiResources(): Promise<ApiResource[]> {
  const body = await admin<{ resources: ApiResource[] }>('/resources');
  return body.resources;
}
