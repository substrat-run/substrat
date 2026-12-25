# Auth Server — a standalone Better Auth OIDC provider

## What it is

A self-contained **identity provider** you can host on its own and point any OIDC-compatible
application at — inside Substrat or outside it. It is Better Auth, configured as an OAuth 2.1
/ OIDC issuer, with three plugins doing the work:

- **`jwt`** — asymmetric signing keys (EdDSA/RS256), served as JWKS. Relying parties verify
  id_tokens from the public key alone; there is no shared secret to distribute. It also pins
  the issuer identity to the clean origin (see below).
- **`oauthProvider`** (`@better-auth/oauth-provider`) — the OAuth/OIDC surface: discovery,
  `/oauth2/authorize`, `/oauth2/token`, `/oauth2/userinfo`, introspection, revocation,
  end-session, consent, and the client registry (with optional dynamic registration).
- **`admin`** — user management (list / create / ban / role / impersonate) and the `admin`
  role the dashboard gates on. A ban ends every session of that person and every token applications
  got for them, and no grant gives them a new one while it lasts. Lifting it, or a timed one running
  out, lets them sign in again and brings nothing back. Revoking all of a person's sessions ends the
  same things and blocks nothing: they can sign in again at once. Revoking one session ends that
  session, and leaves refresh tokens with `offline_access`. Whichever way a session ends, the
  tenant's own apps on the platform are told and end theirs: the ones opened from that session, with
  any of the person's that name no issuer session, or all of the person's when the person is shut out.
  A session that expired by itself tells nobody, and an app that could not be reached keeps
  its session until that expires. Many ended at once are told in turn; none is dropped for want of room.

This was Better Auth's in-core `oidcProvider` until 1.7 removed it (deprecated since 1.6).
The replacement is a different plugin rather than a rename, and four of its differences are
load-bearing here:

1. **PKCE is mandatory** (OAuth 2.1), for confidential clients too. An authorize request
   without `code_challenge` is refused at the relying party's callback.
2. **The pending authorize request is not remembered server-side.** It travels as the whole
   signed query on the redirect to `/login`, `/signup` or `/consent`, and the page must hand
   it back as `oauth_query`. A sign-in that omits it succeeds and resumes nothing — the same
   stranding as #898, by a new route.
3. **Client secrets are hashed at rest**, so a secret is knowable only at the moment it is
   minted. The demo relying party consequently has no fixed credentials in source; it is
   seeded per boot and printed by the dev server.
4. **The issuer identity is pinned** to the clean origin through the jwt plugin. Left alone,
   `oauthProvider` derives it from Better Auth's `baseURL` — which includes `/api/auth` —
   while every relying party is configured with `OIDC_ISSUER = {origin}` and fetches
   discovery from the root. OIDC requires those to match, so the mismatch is not cosmetic.

## Why it is not a Substrat vertical

It composes **no kernel engines** and has no `ScopeDO`. Its entire domain — users, sessions,
OAuth clients, access tokens, consent, signing keys — is owned by Better Auth, not the
Substrat kernel. So there are no operations, permissions, events, or migrations in the
Substrat sense. It lives under `demos/` and follows the demo *conventions* (Hono worker +
inlined React SPA + `nodejs_compat` + a single Durable Object), but it is an app, not a
vertical. The relationship to Substrat runs the other way: Substrat's platform apps consume
OIDC as relying parties (`@substrat-run/oidc-rp`), and this server can be their issuer.

## The three requirements

1. **Standalone OIDC server for any app.** The issuer publishes a standard discovery document
   at `{issuer}/.well-known/openid-configuration` and a JWKS endpoint; `@substrat-run/oidc-rp`
   (or any conformant RP) consumes it with only `OIDC_ISSUER` configured. A demo relying party
   is pre-registered so the authorize→token round-trip works out of the box.
2. **Password reset via the email adapter.** Better Auth's `sendResetPassword` (and email
   verification) send through `@substrat-run/adapter-email` — `CloudflareEmailTransport` in
   production (a `send_email` binding), the in-memory mock in dev/tests. The Node dev server
   prints each reset link to the terminal so the flow is clickable without a sending domain.
   A completed reset ends every session of that person and every token applications got for them;
   an unused, expired or refused one ends nothing.
   Hosted, the mail is a `send-email` intent the platform's drain sends (`email-intent.ts`).
   **Or the organisation's own Microsoft 365** (`email-provider.ts`), set up by the issuer's
   administrator on the console's Branding page, as Auth0's email provider is set up in Auth0:
   the Microsoft 365 connector's credential (a certificate this issuer generates, the
   organisation's own, or a client secret), a sign-in test and a test mail. While it is switched
   on it carries every mail this issuer sends, from its one address; switching it on needs a
   passing sign-in test, and a mail Microsoft refuses fails rather than going from the
   platform's address instead.
3. **An admin dashboard that uses its own login.** A small React SPA signs in through this
   same issuer — the server is its own first relying party — and every admin action is gated
   server-side by the Better Auth `admin` role. A first-run bootstrap creates the first admin
   (the only account creation that needs no existing admin).

### What the dashboard manages, and which side owns each verb

Users are the library's own admin plugin. The **Applications** panel is split, and the split
is not arbitrary — `oauthProvider` models clients as things a USER owns, and an issuer's
operator console needs something else:

| Verb | Owner | Why |
|---|---|---|
| Register | plugin (`adminCreateOAuthClient`, proxied) | mints the id, mints and hashes the secret, validates redirect URIs. Marked `SERVER_ONLY` because it is the variant that can set `skip_consent`, so a browser cannot reach it directly. |
| Rotate secret | plugin | the only verb left that touches secret material. Scoped by the plugin to whoever registered the client. |
| List | ours | the plugin's `/oauth2/get-clients` answers "the clients YOU created". A registry also holds another admin's and self-registered ones. |
| Edit / disable / remove | ours | every client-mutating endpoint the plugin exposes requires `client.userId === session.user.id`, so a self-registered client could never be withdrawn by anybody; and `disabled` is not in its update body at all. These touch plain columns — no ids, no secrets — and re-validate the redirect URIs the plugin would have. |

The **Sign-in providers** panel is entirely ours — the library has no registry to proxy, since
it expects those to be config. See "Upstream identity providers" below.

A client secret is shown **once**, at the moment it is minted; it is stored hashed, so no
later read could return it even deliberately. `skip_consent` is a column now rather than a
`trustedClients` entry in source, which is why the dashboard can offer it at all.
- **Whether people may create their own account.** `ALLOW_SIGNUP` is an ordinary declared
  env-spec key, so a `wrangler` var, the platform's Env tab and the dashboard's Access toggle
  all write the same answer; the issuer rebuilds Better Auth per request, so a change lands on
  the next request rather than the next deploy. It defaults to **off** — an issuer that accepts
  strangers is a decision, not a default — and `emailAndPassword.disableSignUp` is what enforces
  it, so hiding the screen is only the courtesy. Bootstrapping the first administrator goes
  through the same sign-up route and is deliberately exempt, or a default install could never
  create anybody. Someone a relying party sent here can sign **up** and resume that authorize
  request, landing back at the application rather than on this dashboard.
- **What a machine client may be granted.** `MACHINE_SCOPES` (scopes separated by spaces or
  commas) is declared the same way and read on the same per-request rebuild, and the
  dashboard writes it the same way too (APIs → Machine access, or in place on a machine
  application's form while it is empty), so a var, the Env tab and the dashboard all set one
  answer and the last write wins. Only a dashboard administrator can write it. The write is
  judged before it is stored: a malformed token or a sign-in scope is refused with the reason,
  never stored to be read as none. Removing a scope lists the machine clients that hold it
  before saving; it stops being minted on the next token request, and tokens already issued
  stay valid until they expire. A **machine** application
  (`client_credentials`, #2267) has no redirect URIs, consent or sign-in policy; it is stored as
  the plugin's `web` type with `client_credentials` as its only grant, and its kind is fixed once
  registered. Unset, no machine client can be registered or get a token. A sign-in scope
  (`openid`, `profile`, `email`, `offline_access`) in the list refuses the whole list. The
  token endpoint holds every request to the list as it is now, so a scope removed from it stops
  being minted on the next request. Machine scopes are kept out of a person's sign-in: they
  are stripped from every authorize request, and self-registered clients stay on the sign-in
  scopes. They are advertised in discovery's `scopes_supported`.
- **An app's own machine client.** The platform can register one machine client per app at
  this issuer (#3134), from the issuer scopes the app declares in its package metadata
  (`substrat.issuerScopes`), so nobody registers it in the console or copies its secret by hand.
  Three platform-gated routes do it, `POST`, `PATCH` and `DELETE /internal/machine-client`, each addressed
  by this issuer's own scope and refused for any other tenant's instance. The client is an
  ordinary machine application: it appears under Applications, and an operator can disable it
  there. `MACHINE_SCOPES` bounds it like any other. A declared scope outside the ceiling is not
  granted, and the route answers it by name, so the platform can say which scope is missing and
  where to add it; once the ceiling holds it, the next ensure grants it without a new secret.
  With the ceiling unset the client is still registered, holding nothing, and gets no token.
  The issuer records each client it registered this way in `app_machine_client`, keyed by the
  app's scope, and both routes find their client there and nowhere else: neither can change or
  remove a client an operator registered, or one registered dynamically. An ensure sets the
  client's name and scopes back to what the app declares and leaves `disabled` alone, so the
  ceiling and the disable switch are the operator's levers. A rotation keeps the client id,
  because the accounts a client provisioned through SCIM belong to that id; the old secret gets
  no new token, and a token issued before the rotation stays valid until it expires.
  While the app is suspended the platform pauses its client (`PATCH`): it is disabled, so it gets
  no token and the machine APIs refuse the tokens it holds, and its stored tokens go. It holds no
  session and no refresh token, since it signs in no person. The resume turns the same client back
  to what `disabled` was before the pause, so one an operator had disabled stays off; while it is
  paused the console refuses to change `disabled`. A signed token from before the pause that has
  not expired is accepted again after the resume.

That SPA is **two surfaces behind one origin**, and the second is easy to miss: besides the
dashboard it serves the issuer's own user-facing OIDC pages, `/login` and `/consent`. Those
paths are named in `src/auth.ts` (`loginPage`, `consentPage`) and Better Auth redirects people
to them mid-`/authorize`, so they are part of the OIDC contract rather than client routes the
app happens to own. Anyone reached through them may be an ordinary user of some other
application — **not an administrator**, and not someone who came here on purpose. `/consent`
names the relying party and the scopes it asked for, and answers back at the RP's own callback
whether the person allows or denies.

The distinction that matters for testing: a client in `trustedClients` with `skipConsent` takes
neither redirect, and the seeded demo RP is exactly that. So the paths every external relying
party depends on are the ones the built-in round-trip never exercises — which is how they came
to not exist at all (#898). `test/untrusted-client.test.ts` drives a client that registers
itself, and is the reason to keep one.

## Upstream identity providers

The issuer has a registry at each end of it, and they are easy to confuse. **Applications**
holds the relying parties DOWNSTREAM — apps that send people here to sign in. **Sign-in
providers** holds the directories UPSTREAM — providers this issuer is itself a relying party
of, so that a person can "continue with Microsoft" instead of typing a password. A vendor's
own app appears in the first; the vendor's Entra tenant appears in the second.

Better Auth takes its social providers as **config**, which for an issuer configured at deploy
time would mean a pair of declared env keys per provider and a redeploy to add one. They are
**rows** instead (`identity_provider`, `src/providers.ts`): an operator adds one from the
dashboard, and because both runtimes rebuild Better Auth per request — the same property the
sign-up toggle relies on — the button appears on the login screen on the next request.

The catalogue is deliberately **closed** (Microsoft, Google, GitHub, Supabase). Enabling one
is a credential plus two decisions rather than a form of URLs to get subtly wrong. The
redirect URI is **shown, not asked for**: it is `{issuer}/api/auth/callback/{provider}`,
derived, and every upstream refuses a sign-in whose registered URI differs by a character.

Most entries are providers the library ships endpoints and a profile mapping for. **Supabase
is not**, and that is the one thing an entry may vary: it carries an `issuerField` instead, so
its row is a generic OIDC row underneath — the same discovery, the same `genericOAuth`
mounting, the same everything below — while the catalogue still owns its id, its button and
its console string. The reason it is named rather than left to the open door below is one
unguessable fact: a Supabase project's issuer is the project URL **with `/auth/v1` on the
end**, and the project URL alone serves no discovery document. An operator pastes the URL they
have, gets a 404, and nothing in that error names the suffix. Naming the provider is what lets
the field say it. (The Supabase side has its own precondition the entry states rather than
hides: the project must have its OAuth 2.1 server turned on, with the authorization UI
Supabase requires its owner to build. Without that the authorize endpoint has no page behind
it, and no configuration here can supply one.)

Beside the catalogue there is one open door: a **custom (generic OIDC) provider** — Keycloak,
Okta, Auth0, another auth server like this one. It is the same row Supabase already uses, with
three more columns (`issuer`, `label`, `endpoints`), and the same shape of ask: the issuer URL is the ONE address
OIDC lets everything else be derived from, so the form is a name, a label, a URL and a
credential — never five endpoints typed by hand. The endpoints come from the issuer's own
discovery document (`{issuer}/.well-known/openid-configuration`), **resolved once, at save
time, and stored on the row** — a wrong URL is refused while the operator is still in the
form. Save-time is load-bearing, not caching: both runtimes rebuild Better Auth per request,
and `genericOAuth` given a `discoveryUrl` fetches it in `init` — one outbound fetch per
upstream per request, and, for an upstream whose discovery routes back to this issuer (two of
these auth servers federating to each other), an unbounded fetch recursion that OOMs the
process. Both observed. Scopes are pinned to `openid profile email` (this issuer federates
identity, not APIs), and PKCE is on. The plugin registers these as **first-class social
providers** — same `/sign-in/social`, same `/callback/{id}`, so the redirect-URI rule, the two
decisions, and the authorize-resume below apply unchanged. The operator-chosen id becomes the
callback path segment, so it is a slug, fixed after creation, and refused where it would
shadow a provider the library ships built-in (a custom row named `gitlab` would be the real
GitLab's button with someone else's endpoints).

The two decisions are per provider, and neither has a safe default that suits everyone:

- **Let this provider create accounts** (`disableSignUp` inverted). Separate from the
  issuer-wide `ALLOW_SIGNUP`, which is about passwords. A vendor federating a directory it owns
  usually wants this on and that one off: everyone in the directory gets in, nobody else can
  register.
- **Trust this provider's email addresses** (`accountLinking.trustedProviders`). Without it, an
  administrator creates a user, that user signs in with Microsoft, and Better Auth declines to
  join the two — "account not linked". Entra does not assert `email_verified`, so this is the
  normal case rather than an edge one. Trusting a directory that controls its addresses is
  right; trusting a consumer provider by default is not. Better Auth additionally requires the
  LOCAL account to be email-verified before it will link, which is its own gate against someone
  pre-registering at a victim's address, and is left alone.

Above those two sits one issuer-wide decision, `ACCOUNT_LINKING`, settable from the dashboard
like `ALLOW_SIGNUP` and read on the same per-request rebuild:

- **`link`** (the default, and what this issuer did before the key existed) — an upstream
  sign-in may join a local account holding the same address, on the two conditions above.
- **`block`** — it never joins implicitly. The person signs in the way they already can and
  connects the provider from inside that session, which is what the refusal message has always
  told them to do. `block` deliberately does NOT remove that deliberate connect: a session is
  proof of the account in a way a matching address is not, and an issuer where a second sign-in
  method cannot be added at all would make the refusal message a lie. Nor does it affect an
  upstream identity that matches no local account — a newcomer is not a join, and reading
  `block` as "no federated sign-in" would turn a linking policy into an outage.

There is no third value, and its absence is the interesting part, because every other IdP
offers one: **keep them as two separate accounts**. Better Auth declares `user.email` UNIQUE in
its own table definitions, and — the half that survives dropping the index — resolves an email
to a user with a bare `findOne` in password sign-in, password reset, sign-up, admin
create-user, email verification, magic-link and OTP. Two rows at one address make each of those
pick arbitrarily, which for sign-in and reset means the wrong person's account. So the choice
here is genuinely between joining and refusing, and pretending otherwise would have moved a
merge problem into the vertical identity map, which has no merge primitive at all.

A pending authorize request survives the round-trip: `oauthProvider`'s before-hook special-
cases `/sign-in/social` and puts the request into the OAuth state, so the callback that
establishes the session also resumes the authorize and returns the person to the relying party
that sent them. Dropping `oauth_query` on that path would sign someone in while silently
abandoning the application waiting on them — #898, wearing a different hat.

The admin **Sign-in log** keeps callback-stage diagnostics in its **Detail** column when the
upstream supplied no description. It distinguishes token exchange failures, missing profiles
and missing email; unexpected callback exceptions also leave a record. For GitHub profiles
without an email, a second `/user/emails` read reports HTTP status, first-page address counts and
email-scope presence, with permission guidance for a 403. Both runtimes inject the HTTP transport.
This read has a 1.5-second deadline and changes neither the sign-in result nor its timing: the
redirect is not held for it, and the log row is written once it settles. Its detail
explicitly identifies it as a follow-up check rather
than the adapter's original response. These summaries contain no tokens, addresses, profiles
or raw exception messages, and use the existing bounded log without a schema migration.

The log holds **every way in**, not only the federated round trip. A sign-in this issuer decides
by itself — password, sign-up, invitation, SMS code, BankID, the Supabase bridge — is one
`direct` row: succeeded with the account, or failed with the refusal and the account it matched
when the endpoint knew it. It first held federated hops alone, on the argument that a narrower
table is less of somebody's activity to hold; then a BankID sign-in refused at the email step
left no row anywhere, and the empty log read as "they never tried". The issuer already holds every
session, so the refusal nobody can see was the worse cost. What stays out is the material: no
password, no code, no personal number, and no address typed for an account that does not exist.
Rows are kept **30 days, at most 100 000** (`SIGN_IN_LOG_RETENTION`). Age is the rule a reader
relies on; the row cap only bounds a flood of failed passwords, and is high enough that one
cannot evict the morning's rows in minutes the way the old 500-row ring could. The Overview's
chart is counted by the issuer (`/sign-in-log/windows`) rather than walked in pages.

### GitHub email fallback

GitHub authentication can finish without GitHub's email API. If a new GitHub profile has
no verified email, or its address differs from the relying party's signed `login_hint`
(the dashboard supplies the invited address), the callback pauses at `/github-email`.
No user, account, session or OIDC code is created for a new GitHub identity at this point.
A returning linked GitHub account uses its locally verified email when GitHub's email API
is unavailable, unless the invited address differs.
The authenticated profile lookup must succeed with a valid GitHub account id. A separate
1.5-second email lookup may fail, time out or return unreadable data without discarding
that identity; mailbox verification supplies the missing proof.

`GET /api/auth/github-email/status` reads an opaque, HttpOnly browser cookie and returns the
GitHub handle, suggested email and original signed OAuth query. `POST` to the same status
endpoint with `{ token }` previews the actual address the emailed proof verifies, only in
the matching browser. `POST /github-email/send`
takes `{ email }` and delivers a 10-minute verification link only to that mailbox. Sends
are bounded to one per minute per GitHub account. `POST /github-email/verify` takes
`{ token, oauth_query? }` and requires both the emailed secret and the original browser
cookie. The original OAuth query must be preserved and is verified again before resuming.
Both proofs expire and are consumed once, including concurrent completion. Raw secrets,
GitHub access tokens and profiles are not retained in the pending verification records.

Verification makes this the account's email, marked verified. It preserves an existing
GitHub user's id and links a new user only to the account id from the authenticated GitHub
profile. Previous issuer sessions are revoked when completing verification. An address
belonging to another account is refused rather than merged: sign in with that account's
existing method and explicitly connect GitHub. Provider sign-up restrictions, bans and
per-client provider/domain policies still apply. Membership invitations continue to check
the verified address through the invites engine; the copied invite link proves no address.
Changing an existing primary email is refused when any enabled application routes the old
address to a provider other than GitHub, including when verification starts through another
application or directly at the issuer. Active bans are refused before any account mutation;
expired temporary bans follow the ordinary session creation path that clears them.
Explicitly connecting an email-less GitHub account requires the existing account's fresh,
unimpersonated session throughout the flow and email verification at that account's own
address. It cannot replace that address or move a GitHub identity from another account.

## Supabase on the legacy secret

The `supabase` catalogue entry above is the way in for a Supabase project, and it is the one
to prefer: a redirect, PKCE, no shared secret held here. It is unavailable to a project still
on the **legacy shared JWT secret**, and not by our choice — Supabase's own OAuth 2.1 server
refuses to mint an id_token under HS256 ("ID token generation will fail with HS256"), and the
id_token is what carries the subject in that flow. Such a project cannot be a redirect upstream
at all.

What it can offer is a token its own app is already holding, so there is one endpoint that
accepts one: `POST /api/auth/supabase/session`, mounted only when `SUPABASE_LEGACY_JWT_SECRET`
and `SUPABASE_ISSUER` are both set (`src/supabase-plugin.ts`). A plugin rather than a route
beside Better Auth, for BankID's reasons unchanged — the flow must END in a session, and the
ban check and the `oauth_query` authorize-resume then come along for free.

The verification (`src/supabase-token.ts`) is most of the feature, because on a legacy project
**the JWT secret signs more than people**. The project's `anon` API key is itself an HS256 JWT
signed with this same secret, and it is public — it ships in every browser bundle that talks to
the project. So does `service_role`, the project-wide admin key. A verifier that checked the
signature and stopped would accept a string printed in public JavaScript as proof of identity.
What separates them is the `role` claim, so a token must carry exactly `authenticated`; an
unknown role is refused rather than allow-listed against the two known-bad ones, since a
project can define more Postgres roles. Beside that: `alg` is pinned to HS256 before anything
else is read (a token never chooses how it is checked), `iss` must be the configured project,
`aud` must be `authenticated`, `exp` is required, and Supabase's anonymous sign-in — a real
`authenticated` token for nobody — is refused as the session-without-an-identity it is. Every
one of those refusals reaches the caller as the same sentence, so an unauthenticated caller
cannot use the endpoint to learn which check they failed. A token that verifies and is then
refused by POLICY — sign-up closed, or an address that already has an account here — says
which instead: that reader has proved their token, and the answer is one they can act on.

Two properties worth stating because they are choices, not consequences:

- **The account key is `(provider id, sub)`** — the SAME pair `genericOAuth` writes for the
  redirect flow under the catalogue entry of that id. So a project that later migrates its JWT
  secret and moves to the catalogue entry finds its people in the accounts they already had,
  and the `sub` every relying party of this issuer stored does not move. (Better Auth
  1.7.0–1.7.2 keyed an account by `(issuer, sub)` instead; 1.7.3 went back to the provider id,
  and the project's issuer now only says what a token must claim.) The legacy bridge is a
  stage, and this is what makes leaving it cheap.
- **`ACCOUNT_LINKING` is applied here explicitly.** Better Auth's own implicit-linking rules
  live in the OAuth callback; a plugin minting accounts through the internal adapter never
  passes through them. Without that, an address that already had an account here would have
  met the `user.email` UNIQUE constraint as a database error rather than a policy, and an
  issuer set to `block` would have had a second door quietly ignoring it.

It is a shared secret, and the manifest key says so rather than implying otherwise: anyone
holding it can mint a token for any user of that project. That is Supabase's own stated reason
for retiring it, and the reason this path is documented as the fallback rather than the
recommendation.

## Invited accounts and SMS second factors

The Users screen's **Invite user** action emails a single-use, 24-hour setup link.
Accepting the link proves the email address and creates a setup session. That session
cannot obtain an OIDC authorization code. The invitee chooses BankID (link the
verified personnummer to this account) or a password followed by phone enrollment.
The phone is stored only after Twilio Verify approves its SMS code. Existing
credential accounts cannot be replaced or recovered with an account invitation.

Account invitations set up authentication. The vertical's existing membership
invitation still grants access and roles; after setup the user returns to that
publisher's invitation or sign-in page. Auth administrators can also send invitations
through `POST /api/auth/invitation/create` with `{ email, name }` and their session.

Configure these instance settings together to enable SMS:

- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN` (secret)
- `TWILIO_VERIFY_SERVICE_SID`

Create a Verify service in Twilio, enable Fraud Guard, and restrict destination
countries to those served by the application. The same Fetch-based transport works
in Node and workerd, with no Twilio SDK dependency. Codes are generated and checked
by Twilio Verify. Better Auth supplies the endpoint, session, cookie, and database
machinery through a custom plugin; this does not mount Better Auth's TOTP or phone
number sign-in plugins.

On the relying party's application settings, restrict sign-in to BankID and
email/password and select **Require SMS verification after password sign-in**.
Its stored metadata is:

```json
{ "signIn": { "providers": ["bankid"], "password": true, "passwordSecondFactor": "sms" } }
```

The authorize endpoint admits a `bankid` or `password-sms` session. A password
session alone is refused, including silent authorize and an existing SSO session.
After SMS succeeds the password session is revoked and a new session is issued;
the signed OIDC query resumes only then. Each new password login requires SMS,
and password reset preserves the registered phone. There is no remembered-device
bypass. Applications without this policy keep their existing behavior.

Sending and guessing codes are bounded per account across sessions: one send per
minute bucket and five checks per ten-minute bucket. Challenges expire after ten
minutes and are consumed once. Enrollment requires a verified email and a fresh
password session. An enrolled phone cannot be replaced through these endpoints.
Connecting BankID to an account with a phone requires a completed SMS or BankID
session, so linking cannot bypass the existing factor. A BankID linking order is
bound to the account and exact session that started it; an already-linked
personnummer cannot be reassigned.

Users who lose their phone can use an already-linked BankID. Automated phone
replacement and SMS recovery are not provided; operators must verify identity
before changing a registered factor. Missing Twilio configuration or a delivery
failure refuses the SMS path rather than falling back to password-only login.

The schema change adds nullable `user.phone_number`, without backfilling old
accounts. The idempotent upgrade adds it to existing databases; generated schema
and DDL include it for new installations.

## BankID

Swedish e-ID sign-in, beside the OAuth upstreams but not among them: BankID is not a redirect
flow. The issuer **calls** BankID's RP API v6.0 over mutually authenticated TLS — start an
order, poll `collect` every two seconds — while the person approves in the BankID app, reached
by an animated QR code (other device) or an `autostarttoken` URL (same device). A completed
order carries the verified **personal number and name**; the personal number is the account
key (`account` row, provider `bankid`), so signing in twice lands in the same account. BankID
asserts identity, not an email address, so with **Require a verified email** on (the default)
a first sign-in makes no account: `collect` parks the verified identity and the person proves
an address with an emailed code (`src/bankid-email-step.ts`). A free address creates the
account (the panel's "create accounts" toggle). A taken one joins that account and emails the
address a notice, unless the code is weaker than what the account already requires: an SMS
factor, an unverified address, another BankID, or `ACCOUNT_LINKING=block` are refused, and
connecting BankID from `/account` is the way in, the session being the proof of that side. An
admin is not refused, since the code proves what a password reset proves.

An account from before this step has a placeholder address, which never carries the personal
number and is never released as a claim. At its next sign-in it takes the same step, and may
put it off three times. A taken address merges the two, as does connecting that BankID from
`/account` (`src/account-merge.ts`): one `sub` retires, `place_member` picks the survivor, and
two accounts bound in apps are refused, since joining their principals needs a rebind nothing
offers yet.

An administrator joins two accounts by hand from a user's **Identities** tab (`POST
/api/admin/users/:id/merge`): the other account's sign-in methods move here and it is removed.
The operator picks the survivor, so the refusals are about loss: the merged account bound in an
app or an admin, or both holding a password or a BankID. Unlinking is removing one sign-in
method, which never takes the last way in.

The pieces (`src/bankid.ts`, `src/bankid-plugin.ts`): the flow is a Better Auth **plugin**
(`/bankid/start`, `/qr`, `/collect`, `/cancel` under `/api/auth`), because completion must end
in a real Better Auth session — which also picks up the `admin` plugin's ban check (a hook on
session creation) and `oauthProvider`'s resume hooks (a completing `collect` carrying
`oauth_query` answers with the redirect to the relying party, the same #898 contract as every
other sign-in path). Pending orders live in the `verification` table; the QR secret never
reaches the browser — the issuer computes each one-second frame, per BankID's own guidance,
and the recipe is pinned to BankID's documented example in `test/bankid.test.ts`.

The **mTLS client certificate** is the runtime seam. Configuration is one JSON row in `config`
(dashboard panel: environment, PEM cert + key, three toggles — redacted by introspection, carried
by the dump). The Node dev server presents those PEMs directly (`src/bankid-transport-node.ts`,
pinning BankID's own root CAs — their API servers are not publicly trusted); a standalone
worker presents a `mtls_certificates` binding (`BANKID`, see wrangler.jsonc), workerd's fetch
having no per-request client cert. A **hosted** install has neither — a dispatched script has no
binding of that type and no `connect()` — so it sends the certificate with each call to the
platform's sign-in relay, which opens the socket and runs the TLS (`src/bankid-transport-hop.ts`,
[docs/rfc/mtls-hop.md](../../../docs/rfc/mtls-hop.md)); the relay keeps nothing. Through the relay
BankID is offered only once the panel's **Test connection** — BankID's `collect` for an order
that does not exist — has passed; saving a new certificate runs it. No transport at all ⇒ the
button is not offered, and the panel says why.

Trying it: the **test environment** takes the shared `FPTestcert5` certificate from
[bankid.com/en/utvecklare/test](https://www.bankid.com/en/utvecklare/test) (passphrase
`qwerty123`; the panel shows the two `openssl` lines that PEM it) and a BankID app switched to
test mode via the [test portal](https://developers.bankid.com/test-portal/testing), where you
mint test identities. Production requires the certificate your bank issues to your
organisation.

## Client ID Metadata Documents (CIMD)

A client can identify itself by an HTTPS URL that IS its metadata document
(`draft-ietf-oauth-client-id-metadata-document`), under the MCP `2026-07-28` profile. No
registration write, no client secret, nothing to rotate: the issuer fetches the document the
`client_id` names, validates it, and persists the client through the OAuth provider's own
registration path with `client_discovery_id = 'cimd'` — which is what stops a document later
claiming an id an administrator registered by hand.

This is what lets an MCP client reach a **vertical's** MCP endpoint. That endpoint is a
resource server: it answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"`,
publishes `/.well-known/oauth-protected-resource` naming this issuer, and has no opinion
about who minted the client. Registration is entirely this side of the wire.

It **composes with** dynamic registration rather than replacing it. `allowUnauthenticated
ClientRegistration` already makes this issuer usable via RFC 7591, and a client picks:
CIMD is the better answer for a directory client, because nothing is written per client
until one actually arrives.

### The transport is injected, because its guarantee is runtime-specific

`@better-auth/cimd` states a security contract for the fetch that retrieves a document: it
must resolve the hostname exactly once, reject RFC 6890 special-use addresses, pin the
approved address, and refuse redirects — defences against DNS rebinding, where a name
answers publicly when checked and privately when fetched.

| Runtime | Transport | Honoured |
|---|---|---|
| Node dev server | `@better-auth/cimd/node` | all four |
| Durable Object (production) | `src/cimd-fetch.ts` | three — **not** resolve-once-and-pin |

workerd exposes no DNS API, so pinning is not expressible there: by the time `fetch` is
called the runtime owns resolution and nothing can sit between the two. What substitutes is
a property of *where the code runs*, not of the code — a Worker egresses from Cloudflare's
edge and has no route into RFC 1918, loopback or link-local space, so a rebind lands
somewhere the runtime will not connect. That is a mitigation, and `cimd-fetch.ts` says so
rather than claiming the guarantee. An issuer that ever needs the real thing moves the fetch
to a boundary that can resolve — the D-46 egress hop.

`fetchClientMetadataResource` is therefore a declared dependency of `buildAuth`, beside
`database` and `transport`. **Omit it and CIMD is not mounted at all**: an issuer with no
safe way to fetch a document must not advertise `client_id_metadata_document_supported`.

## Per-client theming

The hosted pages (`/login`, `/signup`, `/consent`) are styled **per relying party**: the
client that sent someone here decides how the screens look, through a `theme` object in its
own `metadata` — the free-form column the registry already has, written by the existing
admin PATCH, so there is no second write path and no migration. The vocabulary is
deliberately Clerk-shaped (`colorPrimary`, `colorBackground`, `borderRadius`, `logoUrl`,
`title`, …); `src/branding.ts` defines and sanitizes it, and each key maps onto one CSS
custom property in the SPA's `tokens.css`. The dashboard's client editor exposes the common
keys as an **Appearance** section; the rest ride in the metadata JSON.

The public read (`GET /api/client-options?client_id=…`, `/__client-options` in the DO)
returns **only** the sanitized theme and the sign-in methods below — never the client's name,
icon or existence. Unknown, disabled and unconfigured clients all answer with the issuer's
plain defaults, so the endpoint cannot become
the registry-enumeration oracle that `public-client-prelogin`'s signed-query gate exists to
prevent; naming the application stays that endpoint's job. Values are validated key by key
on the way out (hex colors, a bounded px radius, https/data-image logo URLs), because they
land in CSS custom properties and an `<img src>` on the most security-sensitive origin this
demo owns — and a typo in one color drops that color, not the whole theme.

## Per-client sign-in methods

A relying party can also decide **which ways people may sign in to it**: "everyone who
reaches us comes through our Entra directory", said per client rather than per issuer. The
same issuer can therefore send one vendor's staff to Microsoft alone while the next client
keeps Microsoft, Google and passwords, with no second deploy and no second issuer.

Stored where the theme is, and for the same reasons: a `signIn` object in the client's own
`metadata` (`{ "providers": ["microsoft"], "password": false }`), written by the existing
admin PATCH. Absent means every method the issuer offers, so no existing client changes
behaviour. `providers` absent is "any upstream", `[]` is "none of them" — a client that takes
passwords only. The one that decides this column rather than a new one:
`clientRegistrationRequestSchema` carries no `metadata` field, so **dynamic registration
cannot write a policy**. A stranger self-registering through
`allowUnauthenticatedClientRegistration` gets the default and no way to say otherwise. The
policy is the operator's, which is the only way it could be one.

**It is enforced at `/oauth2/authorize`, not on the screen.** Drawing one button is
decoration: `POST /sign-in/social` names its provider directly, and a session established any
way at all resumes an authorize request into a code. So `src/auth.ts` carries a before-hook on
that endpoint — the one place where the client id is the request's own and the session is
whoever holds the browser — and what it reads is `session.sign_in_provider`, the method the
current session was established with, stamped at session creation by the same config. That
column is the piece Better Auth does not otherwise have: `account` records which providers a
user has *ever* linked, which is a different question from the one a directory-restricted
client is asking. An unstamped session (one that predates the column, or an administrator's
impersonation) is refused under any policy and admitted under none — a restriction that fails
open is not one, and the cost is a single re-login.

That stamp is a namespace, so two ids in it are reserved. `password` and `bankid` name
sign-ins that are not an upstream, and neither is a Better Auth built-in — so nothing else
stops an operator registering a custom OIDC provider under one of those ids, whose callback
would then stamp its sessions the way a password sign-in is stamped and hand a whole upstream
directory to a password-only client. The provider surface refuses the id at save time, and
`signInMethodOfPath` refuses to read one back off a callback path, so a row that predates the
check stamps nothing rather than the wrong thing. `supabase` is deliberately not reserved: the
legacy-secret bridge stamps a real catalogue provider's id because those sessions are that
upstream's.

Reading a stored policy is fail-closed by halves. An **absent** key keeps its documented
default (any upstream; the password form as well), but a key that is **present and
unreadable** normalizes to the deny value rather than the default — a hand-written
`"password": "false"` plainly meant to deny passwords, and reading it as the permissive
default would enable the one method the policy exists to refuse.

The refusal is `max_age=0`, and the plugin does the rest: it redirects to the login page with
the signed query, or answers `login_required` at the redirect URI for a relying party that
asked for `prompt=none`. Not the more obvious `prompt=login`, for two library facts — the
authorize query schema refuses `none` combined with any other prompt value, so adding `login`
to a silent request would turn it into an `invalid_request` blaming the relying party for
something we did; and `isWithinMaxAge` special-cases zero as never satisfied, so nothing can
accidentally meet it. It cannot loop: the plugin strips `max_age` from the query it resumes
after a fresh sign-in.

**One method means no screen.** When a client's policy leaves exactly one provider and no
password, the login page sends the browser straight there rather than showing a card with a
single button. Three conditions guard it, and each has a failure behind it: the narrowing must
be the client's own (an issuer that merely happens to have one provider still shows the
password form, and skipping the screen there would be skipping a real choice); there must be
no refusal in the URL (this screen is where a rejected sign-in comes back to, and redirecting
again would loop the person past the reason unread); and it fires once per mount, or React's
double-invoked effect starts two sign-ins and abandons one half-open. BankID is "straight
through" to its own QR screen instead — it is not a redirect.

A refused upstream sign-in comes back to `/login` with the **signed query intact**, not to the
console root: the reason then renders on the screen this client asked for, still narrowed, with
its own button beside it to press again. The pending request survives an appended
`error=…` because the plugin's signature names the parameters it covers, and the SPA hands back
exactly that set — a query with the refusal still in it resumes nothing at all.

The console's own sign-in has no client and is never narrowed. That is also the way back in
when a client is pinned to an upstream that has broken.

## Storage

One **Durable Object** (`AuthServerDO`) is the whole store — a single global issuer addressed
by a fixed name, running Better Auth over its own SQLite, generating and persisting its own
signing secret. The Node dev server mirrors it over a local better-sqlite3 file using the exact
same `buildAuth` config.

The schema is **generated** from Better Auth's own table declarations
(`scripts/gen-schema.mts` → `db/ddl.generated.ts` + `src/auth-schema.generated.ts`), because
the DDL, the Drizzle schema and what the library expects are three copies of one fact and a
hand-kept copy drifts silently — into a runtime error, inside a Durable Object.
`test/schema-generated.test.ts` re-emits and compares, and then executes the DDL against a
real database and asserts the adapter can write through it.

Neither store runs migrations; both are created from `CREATE TABLE IF NOT EXISTS` on boot,
which cannot fix a table whose SHAPE changed. `db/upgrade.ts` handles the places where
that happens — a store that ran Better Auth 1.7.0–1.7.2 carries a required `account.issuer`
that 1.7.3+ no longer writes, so every sign-up would fail on it: the column and its index are
dropped, every account and credential kept (a 1.6 store never had it and is left alone) — and
`oauth_access_token` / `oauth_consent` are reused names with new columns (renamed to
`legacy_*`, not dropped). Relying parties must be re-registered after an
upgrade; the old rows stay readable under `legacy_*`.

## Running it

```
pnpm --filter @substrat-run/demo-auth-server dev      # Node: API :8877 + admin SPA :5277
pnpm --filter @substrat-run/demo-auth-server cf:dev    # real workerd (single DO)
pnpm --filter @substrat-run/demo-auth-server test      # scenario
```

Seeded dev admin: `admin@auth.test` / `admin-demo-pass`. Demo relying party:
`client_id=substrat-demo-rp`, redirect `http://localhost:5279/callback`.

## First administrator

On a hosted install, enter **Admin email** and **Admin password** together. The password
must be 8–128 characters. If setup is pending after installation or an update, sign in
to the dashboard with the account that installed the app. If that person has left, the current
owner can finish setup. Open **Settings → Environment**,
enter both values and save. Use an unused email address. Refresh the issuer and sign in.
Saving settings again does not change an existing administrator’s password.

For local development, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before starting the Node
demo with `pnpm dev`. Its sample defaults are for local development only. For a standalone
Worker, configure `ADMIN_EMAIL` as a Worker variable and `ADMIN_PASSWORD` as a Worker
secret before first use. Both values must be present on the same deployment.
