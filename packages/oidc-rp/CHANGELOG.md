# @substrat-run/oidc-rp

## 0.20.0

### Minor Changes

- 8b85ddc: `<sub-auth-gate>` in elements: shows the app to someone signed in, sends anyone else straight to sign in, and draws a screen only where a redirect cannot work (just signed out, signed in without a seat, a failed sign-in, the loop guard). `SessionState` gains a `no-access` phase, and `signInHref`/`switchUserHref` take a `prompt`. A failed sign-in now returns to the page it started on with `auth_error=<code>` (`LoginError` in oidc-rp). `workerDoor` takes `unbound: true`, which a door declaration may carry.

## 0.19.0

### Minor Changes

- 3bf4efa: `verifySessionEnvelope` says when a session was minted, and `peekSessionRef` reads which session a cookie claims to be. `verifyLogoutToken` refuses a token with no `jti`, a `typ` that is not a string, or an `iat` that is not a date.

## 0.18.0

### Minor Changes

- 96a004a: `verifyLogoutToken` checks an issuer's back-channel logout token, and a session carries the issuer's session id as `issuerSid`. Existing sessions stay valid.

## 0.17.0

### Minor Changes

- 5e96143: Signing in again within ten minutes of signing out asks the issuer which account to use (`prompt=select_account`), instead of letting a session further up sign the same person straight back in. Logout sets a `sb_signed_out` cookie the page can read.

## 0.16.0

### Minor Changes

- fdb06f6: Invite links open sign-up with the address filled in (#3345).
  - `@substrat-run/demo-auth-server`: `prompt=create` and `screen_hint=signup` open "Create account", and the request now resumes to the application after sign-up or sign-in instead of returning to sign-up.
  - `@substrat-run/demo-auth-server-app`: `login_hint` pre-fills the sign-in, identifier-first and sign-up forms. With sign-up closed, the sign-in form says so.
  - `@substrat-run/oidc-rp`: `beginLogin` and `/api/auth/login` accept `prompt=create`, sent only to an issuer that advertises it, with `screen_hint=signup`.
  - `@substrat-run/vertical-auth`: `mountMemberInvites` hands `send` a `signInUrl` for the invite mail, and `/api/auth/login` forwards `prompt=create`.

## 0.15.0

### Minor Changes

- 1f564fe: `@substrat-run/oidc-rp/register` exports `registerOidcClient`, dynamic client registration at an issuer, shared by the dashboard and the control plane.

## 0.14.0

### Minor Changes

- f57381d: `beginLogin` can ask for `offline_access`, and `completeLogin` returns the refresh token the issuer sends, giving the session a `sid` to keep it under when asked.

## 0.13.0

### Minor Changes

- 6b22e85: The client secret can be presented to the token endpoint as HTTP Basic. `OIDC_TOKEN_AUTH` (and `OIDC_ALT_TOKEN_AUTH` for the alternate issuer) is `post`, the default and what the package has always sent, or `basic`. An issuer holds the method per client as registered and refuses the other, so a client registered for `client_secret_basic` could not log in before: its token exchange was answered `invalid_client`. With `basic` the id and secret are form-urlencoded, joined and sent in an `Authorization` header, and the secret is left out of the body. Any other value refuses the login. `tokenAuthOf` is exported.

## 0.12.0

### Minor Changes

- 5aaf0f5: A second sign-in issuer, reached by asking for it. Set `OIDC_ALT_ISSUER`, `OIDC_ALT_CLIENT_ID` and `OIDC_ALT_CLIENT_SECRET` on an app that mounts `mountOidcRoutes`, and `/api/auth/login?idp=alt` signs in through that issuer while a plain login stays on `OIDC_ISSUER`. The choice is carried in the signed flow cookie, so the callback verifies the ID token against the issuer the person was sent to, and sign-out ends the session at the issuer that made it. Asking for `alt` where the three values are not all set is refused rather than falling back to the default. The Console, the Dashboard and the builder studio pass `?idp=alt` from the address they were opened at on to the login route. `beginLogin` takes an optional `idp`; `envForIdp` and `idpOf` are exported.

## 0.11.1

### Patch Changes

- 24ae42f: A federated logout with a `returnTo` no longer fails at the issuer with `Invalid post_logout_redirect_uri`. Issuers match that URI exactly against the client's allowed logout URLs, so a `returnTo` that differs per request (an invite link's `/invite/<token>`) could never be registered. The issuer is now given one fixed URL, `/api/auth/logged-out`, and the path the person was heading for waits in a short-lived `sb_oidc_return` cookie until they arrive there (same-origin paths only). A logout with no `returnTo` still sends `/` as before. `oidc-rp` exports `federatedLogout`, `LOGGED_OUT_PATH` and `LOGOUT_RETURN_COOKIE`, and `vertical-auth` serves the new route. **Action:** register `<origin>/api/auth/logged-out` as an allowed logout URL on the OIDC client. `safePath`, the guard every `returnTo` goes through (login, logout and the new route), now also refuses ASCII control characters: a tab or newline is stripped by a URL parser before it resolves, so `/<TAB>/host` was an open redirect.

## 0.11.0

### Minor Changes

- 0e3d406: - kernel: `checkedWithin(entity, permission)` narrows a live read to one root, gated by the subscriber's own check on that root rather than on each row. The check runs at the handshake (`403`, `x-substrat-live: forbidden`) and again on every pass that has something beneath the root to announce. A withdrawn grant, or a root moved out of the grant's reach, closes the socket before anything is sent. Frames are bare nudges, as for `vouchedWithin`. Use it whenever there is a grant to check; `vouchedWithin` stays for a subscriber with none.
  - adapter-cloudflare: the scope's fan-out honours `checkedWithin`, asking each socket's gate at most once per pass and only when a row beneath its root is about to be announced.
  - kernel: `subscribe` takes `expiresAt`, the instant the caller's credential ends. The scope refuses a handshake past it and closes the socket (`1008`) on its first pass past it, before sending anything, or at its own alarm on a scope nobody writes to. An expired socket never counts against a principal's socket limit. One principal may hold `LIVE_SOCKETS_PER_PRINCIPAL` (8) sockets on a scope; the next is closed `LIVE_CLOSE.tooMany` (`4429`), which a client should read as "poll". A `checkedWithin` gate is asked once per principal and root per pass, however many sockets share it.
  - oidc-rp: `verifySessionEnvelope` returns a session's user and its expiry.
  - vertical-auth: `AuthSubject.expiresAt` carries a session cookie's or a bearer's `exp`.
  - contracts: `LiveRefusal` gains `'forbidden'`.
  - ticket0: the portal's conversation view keeps itself current. A staff reply now shows up without a reload, pushed over `GET /api/conversations/:id/live` where the desk can push, and polled every 10s where it cannot. A live socket now closes when the session that opened it ends, and signing out ends every feed the page holds.

## 0.10.0

### Minor Changes

- b2f8c86: An email address counts as an identifier only when the issuer verified it, and this is now the default (#1359).

  - New in `@substrat-run/oidc-rp`: `identifyEmail(env, user)`. It returns `{ email }` when `emailVerified` is `true`. Otherwise it returns `{ email: null, refused }`, where `refused` is `'unverified'` (the issuer said `false`), `'unasserted'` (no claim) or `'no-email'`. `emailRefusalMessage(refused)` gives the sentence to show the person, and `emailRefusalOf(user)` returns the reason without applying the break-glass. `sessionClaims` and `userFromClaims` are now exported: they are the session's own claim encoder and decoder, for code that carries a session inside a token of its own.
  - The Console's staff roster, the builder studio's staff check, and the Dashboard's invite accept, owner-row heal and support identity all use `identifyEmail`. They need no configuration.
  - A new team's owner row in the Dashboard stores the owner's address only if it is verified. Otherwise the row's email is empty and the Members view shows "address not verified". The row is keyed by principal, so membership itself is unaffected.
  - A sign-in whose address is refused still works. It just isn't anyone by address. The control plane's 401 now says why: "sign in again" for a session that carries no claim, and "verify your address" for one the issuer marked unverified.
  - `OIDC_REQUIRE_EMAIL_VERIFIED` is removed, since the rule it switched on is now the default. The only way to turn it off is `OIDC_ALLOW_UNVERIFIED_EMAIL="true"`, a deployment-wide variable. While it is set, every isolate logs a warning the first time it reads the setting, and every admitted address is logged by `sub`.
  - The CLI login broker now carries `email_verified` into the session it gives the CLI, using that encoder and decoder. Before this, a CLI session never had the claim.
  - Sessions signed in before the claim existed carry none, so they are refused until the person signs in again. Sessions last at most seven days.

## 0.9.1

### Patch Changes

- c8554a1: `oidc-rp` now holds a discovery document to what it is trusted with.

  - The configured issuer must be `https` (or a loopback `http` issuer, for a dev issuer), and a plaintext one is refused before any request is made. An issuer identifier with a query, fragment or userinfo is refused. Issuers compare as URLs: host case and a default port do not matter, one trailing slash is ignored, and the path stays case-sensitive.
  - The document must state the issuer it was fetched for (OIDC Discovery §4.3), and a refused issuer is never cached. A failed fetch, or a document refused for naming another issuer, a plaintext endpoint or a `jwks_uri`/`authorization_endpoint` that fails the rule below, is remembered for 30 seconds (`DISCOVERY_FAILURE_TTL_MS`), so a broken issuer costs one fetch per window rather than one to four per request.
  - The endpoints a document names are held to one rule, decided against the configured issuer: `https` always, and plaintext only on a loopback host when the issuer is itself a loopback `http` issuer. An `https` issuer's document therefore cannot name a plaintext loopback endpoint. What happens on a breach depends on the endpoint. A document with a plaintext `jwks_uri`, `authorization_endpoint` or token endpoint is refused at discovery, before anything is sent, and is remembered for the failure window like any other refusal. A plaintext UserInfo endpoint is skipped and the login continues without it. The id-token hint is withheld from a plaintext end-session endpoint. The token endpoint may sit on another origin than the issuer.
  - The token POST and the UserInfo request no longer follow redirects, so a 30x fails the login instead of carrying the client secret or bearer onward.
  - The discovery fetch follows a redirect only while it stays on the issuer's origin, for at most three hops, and fails with a distinct message for a loop, a missing `Location` and an off-origin target.
  - New `@substrat-run/oidc-rp/discovery` subpath exports `discoverIssuer`, `issuerRefusal`, `isAllowedEndpoint` and `isHttpsOrLoopbackUrl`, with no login flow and no `hono`.

  **Check before release:** a team auth-server whose `PUBLIC_ORIGIN` is set to a host other than the issuer hostname its verticals are configured with will now fail every login bound to it, because its discovery document names a different issuer.

- c074320: `@substrat-run/oidc-rp/discovery` exports `readDiscovery(issuer, { fetch, signal })`: one uncached read of an issuer's discovery document under the same rules `discoverIssuer` applies (an `https` or loopback issuer, same-origin redirects only, the issuer the document states must be the one asked for, and `authorization_endpoint`, the token endpoint and a required `jwks_uri` held to `isAllowedEndpoint`). It takes an injected fetch and an abort signal that applies to every hop, and returns the whole document so a caller can read a field such as `registration_endpoint`. `discoverIssuer` is now this read, cached as before. The read sends `accept: application/json`.

  Also exported: `sameIssuer(a, b)`, the issuer comparison discovery uses (parsed URLs, so host case, a default port and one trailing slash do not matter; never true for an identifier with a query, fragment or userinfo).

## 0.9.0

### Minor Changes

- c22e0f3: A hosted vertical's federated sign-out stops at a "Confirm logout" page no longer.

  `oidcRpAuthProvider` — the provider every hosted vertical composes — threw away the ID
  token the login round-trip verified, so the only RP-initiated logout it could ask for was
  an anonymous one. Without `id_token_hint` an issuer cannot tell a real sign-out from a
  link somebody was tricked into following, so OIDC RP-Initiated Logout §2 says it SHOULD
  ask the person to confirm, and Better Auth's provider does: an interstitial in the middle
  of what the person already asked for.

  The provider now keeps that token in its own cookie — scoped to the logout path,
  `SameSite=Strict`, the same lifetime as the session — and `GET /api/auth/logout?federated`
  hands it back to the issuer, which verifies the request against the session the hint names
  and redirects straight through. This is what `mountOidcRoutes` already did for the platform
  apps; the two now share one implementation of the rule, `federatedLogoutUrl` in
  `@substrat-run/oidc-rp`, rather than a copy each.

  Discovery no longer caches a failure. It is cached per issuer for the life of an isolate,
  and a rejection stayed there too — so one lookup against an issuer that happened to be
  down took every later login in that isolate with it, after the issuer had recovered.
  Federated logout is what made that reachable: it degrades to a local sign-out, so the
  request that poisoned the cache is the one that looked like it worked.

  Unchanged: a plain `/api/auth/logout` stays local, and the local sign-out still happens
  first, so an issuer that is down or advertises no end-session endpoint can only leave its
  own session standing. A session minted before this version has no hint and still sees the
  confirmation page — the next sign-in puts one there.

## 0.8.0

### Minor Changes

- aab2e11: Carry the issuer's `email_verified` claim through to the session and the auth subject.

  An address only says who someone is if the issuer stands behind it, and until now nothing
  transported that answer: the claim was read nowhere, so a gate on it could not be written.
  `SessionUser.emailVerified` and `AuthSubject.emailVerified` now hold what the issuer said —
  `true`, `false`, or `undefined` when it said nothing, which is a different fact from
  "unverified" and stays distinguishable end to end. The flag travels with the address it
  qualifies, so a UserInfo response never vouches for an address the ID token signed.

  Nothing authorizes differently: this is transport, and every existing session keeps working
  with the field absent.

- 0a8a3b0: Signing out no longer stops at a "Confirm logout" page.

  A federated logout (`/api/auth/logout?federated`) has always sent the issuer a
  `client_id` and a `post_logout_redirect_uri` and nothing else. That is the shape
  of request an OP cannot tell apart from a link someone was tricked into
  following, so OIDC RP-Initiated Logout §2 says it SHOULD stop and ask the person
  to confirm — and a spec-faithful provider does, which puts an interstitial in the
  middle of what the person already asked for.

  The ID token from the login round-trip is now kept and handed back as
  `id_token_hint`, which is the mechanism the spec provides for exactly this: the
  OP verifies the request against the session the hint names and redirects
  straight through. It rides its own cookie scoped to the logout path rather than
  a claim in the session, so it travels on one request in the session's life
  instead of every one.

  Two limits the hint deliberately carries. Its cookie is `SameSite=Strict`, so a
  cross-site navigation to the logout link cannot present it — that case still
  meets the OP's confirmation page, which is what stands between a hostile link
  and a forced sign-out. And it is never put on a plaintext redirect: an issuer
  advertising an `http:` end-session endpoint gets the redirect without the hint,
  loopback excepted so a local dev issuer keeps working.

  Nothing changes for an issuer that advertises no `end_session_endpoint`, or for
  a plain (non-federated) logout. A session minted before this version carries no
  hint and still sees the confirmation page — correctly, since there is nothing to
  verify it against — and the next sign-in puts the hint back.

## 0.7.0

### Minor Changes

- 2ffed76: The RP now reads the profile claims from **UserInfo** when the ID token does not carry
  them, instead of quietly ending up with a session that has an id and no address.

  We ask for `scope=openid email profile` and used to take the answer from the ID token
  alone. That is only half of where OIDC puts it. **OIDC Core §5.4 routes scope-requested
  claims to the UserInfo endpoint whenever an access token is issued** — which the
  authorization-code flow always does — so a provider is entirely within spec to return an
  ID token carrying `sub` and the protocol claims and nothing else. Providers genuinely
  split on this: the Auth0 lineage includes the profile anyway and has a compatibility flag
  that says so out loud, while a strictly conformant provider does not, and documents that
  it does not.

  Against the second kind the failure was silent and looked like something else entirely.
  The login succeeded, the ID token verified, the session was real — and it carried no
  e-mail. Any relying party that resolves a local account **by address** then has no thread
  to follow: it derives an identity from the `sub` instead, and the person arrives
  authenticated and unrecognised, holding nothing. Every screen answers 403 while the
  session endpoint answers 200, so it reads as a broken app or a broken permission model,
  and the one place the cause is visible is a claim that isn't in a token nobody prints.

  The fetch is deliberately narrow:

  - **Only when something is missing.** A provider that already puts the claims in the ID
    token pays no extra round trip and behaves exactly as before.
  - **The ID token still wins.** UserInfo fills gaps and never overwrites a claim that was
    signed into the token we verified.
  - **`sub` is verified, and a mismatch throws.** OIDC Core §5.3.2 requires that the
    UserInfo `sub` match the ID token's, and that a mismatched response not be used. Not
    using it is the floor; refusing the login says it out loud, consistent with every other
    integrity failure in this flow (state, nonce, signature), because a mismatch is never a
    quirk — it is a response about a different subject.
  - **Transport problems degrade rather than fail.** No advertised endpoint, no access
    token, a non-2xx, unreadable JSON: the login stands with whatever the ID token gave.
    The ID token is the authentication; this is enrichment, and enrichment must never be
    able to lock anyone out.

  The package gains its first test suite — the round trip against a stubbed issuer, both
  provider shapes, the `sub` check, and each way the fetch is allowed to give up.

## 0.6.0

### Minor Changes

- a4704de: `signVisitorIdentity` — vouch for the session this package established to a widget
  embedded from another origin. HMAC-SHA-256 over the subject, hex, keyed by a secret that
  widget's backend also holds: the construction Intercom calls `user_hash` and Help Scout
  calls a Beacon signature. It lives here beside the thing it vouches for because the
  console and the dashboard both embed Substrat's own support desk, and the alternative is
  the same security-critical MAC written twice, in two workers, with two chances to
  disagree about an encoding — a disagreement that surfaces as "signature does not verify"
  for every visitor, indistinguishable from a mistyped secret.

## 0.5.1

### Patch Changes

- 87ec6f2: Every published package now actually ships its license text.

  `LICENSING.md` has always opened by claiming each package "ships the full text in its
  tarball." Eight of them did not: `adapter-cloudflare`, `control-plane-api`,
  `vertical-auth`, `oidc-rp`, `psl`, `boundary-lint`, `model-emit` and `create-substrat`
  declared a license in `package.json` and shipped no `LICENSE` file. npm auto-includes
  `LICENSE*` when present — none was present, so nothing was included.

  That is worth a version bump rather than a docs fix, because a tarball is where the
  claim is either true or false, and `adapter-cloudflare` is the load-bearing case: §5.7
  makes the Cloudflare adapter half of the two-adapter rule that keeps the escrow story
  literally true, and AGPL is what stops a hosted derivative of it from staying closed.
  An AGPL package distributed without its license text is the weakest possible version of
  that. The texts are the stock unmodified AGPL-3.0 and Apache-2.0, byte-identical to the
  copies already in `kernel` and `contracts`.

  No code changes.

## 0.5.0

### Minor Changes

- 6ac51d1: feat: verticals built outside this repo can install the auth the starter tells them to use

  `create-substrat` scaffolds a vertical whose `/api/*` routes are 401 until real auth is wired
  into `authenticatedPrincipal`, and the template comment points the reader at
  `@substrat-run/vertical-auth` "for the intended shape". That package was `private: true` and
  absent from npm, so the pointer went nowhere: every out-of-repo vertical either hand-rolled the
  owner-claim, `sub`→principal and invite-only logic the `IdentityDO` exists to get right, or
  copied the source. Both packages are now published.

  - **`@substrat-run/vertical-auth` is published**, and ships compiled output like every other
    package here rather than raw `src`. `exports` (root plus the `./provider`, `./oidc` and
    `./oidc-rp-provider` subpaths) resolve to `dist` with declarations; `files` is `["dist"]`.
    The build follows the repo convention — `tsc -p tsconfig.json` for `src`, with the tests
    kept under their own `tsconfig.test.json` so `typecheck` still covers them.
  - **`@substrat-run/oidc-rp` is published** as its dependency. Inlining it into `vertical-auth`
    was the alternative and was rejected: the same Authorization-Code + PKCE round-trip and
    session mint/verify authenticate staff, builders and the CLI in the control plane, and
    security-critical code that has to be fixed twice is worse than one more public package.
    Its description no longer claims the platform apps are the only consumers.

  No behaviour changes — this is packaging. In-repo consumers (Callout, Meridian, Manyfold)
  import from the package root and are unaffected beyond resolving `dist` instead of `src`.

## 0.4.0

### Minor Changes

- 0caa0a9: Account switching actually works: force past the IdP SSO cookie and the browser session.

  Before this, "sign in as a different account" was impossible: `/api/auth/logout` only
  cleared the app's own `sb_session` cookie, the IdP's SSO cookie survived, and the next
  authorize round-trip silently re-authenticated the old user — no typed email could win.
  The CLI broker added a second layer: `substrat login` reused any live browser session
  without ever showing a login screen.

  **oidc-rp**: `/api/auth/login` now passes through an allowlisted `prompt`
  (`login` | `select_account`) so the IdP re-prompts past its SSO session, and
  `/api/auth/logout?federated` chains through the issuer's `end_session_endpoint`
  (RP-initiated logout, discovery-driven; local-only remains the default so other apps
  on the shared IdP session keep theirs).

  **control-plane**: the CLI login broker accepts `fresh=1` — it skips the live browser
  session and bounces through `/api/auth/login?prompt=login`, stripping `fresh` from the
  returnTo so the post-login bounce uses the new session instead of looping.

  **cli**: `substrat login --fresh` requests exactly that flow, and
  `substrat workspaces` lists your workspaces (an alias of `whoami`).

## 0.3.0

### Minor Changes

- d93e690: Detachable vertical auth (docs/architecture/vertical-auth-detach.md): auth moves out of the
  verticals and becomes an install-time choice — a team Auth Server app or any external
  OIDC issuer — with `builtin` (embedded Better Auth) as the unchanged default.

  **auth-server** is now a real multi-instance vertical: one issuer DO per scope behind
  the router (own users, signing secret, JWKS per install), the fixed-name single issuer
  standalone. It implements the K-31 surface (`/internal/provision`, `/internal/configure`)
  and answers unknown `/internal/*` paths with JSON — never the SPA fallback that
  surfaced as "Provisioning failed — internal error".

  **Config delivery seam** (control-plane-api): `VerticalClient.configureInstance` +
  `POST /tenants/:t/scopes/:s/configure` deliver per-instance config to the deployment
  holding the scope's DO (bound-version resolution, 501 when there is nowhere to deliver);
  `ProvisionInstanceInput` gains optional `config` so an app arrives configured
  atomically. The dashboard Env tab now delivers after authoring (`delivered` flag).

  **RP flow** (vertical-auth): `oidcRpAuthProvider` — the full server-side
  Authorization-Code + PKCE relying party as an `AuthProvider`, cookie sessions signed
  with a per-tenant DO-minted secret, bearer fallback for API clients. The IdentityDO
  stores platform-delivered per-scope config and keeps the provider-agnostic
  `sub → principal` directory (TOFU owner claim + invites) under every mode. Meridian
  selects its provider per scope from the delivered `substrat:auth`; its SPA renders a
  redirect sign-in and invite-accept in OIDC mode. jose is bumped to v6 so node JWKS
  fetching goes through `fetch`, matching workerd.

  **Install-time identity** (dashboard): the New-app form's Identity section — builtin,
  a team Auth Server (the app is auto-registered there via RFC 7591 dynamic client
  registration against its real bound hostname), or an external issuer. Wiring failures
  mark the app failed with the reason on its audit trail.

## 0.2.0

### Minor Changes

- 2add91f: Fix the invite → sign-in → accept flow so an invited person lands in the team, not on "create a team".

  - **Carry the invite through auth.** An unauthenticated invite click now round-trips through OIDC using the RP's existing `returnTo` (the callback returns to `/invite/<token>`), instead of stashing the token in `localStorage`. The accept always runs with a session in hand, so a first-time invitee joins the team rather than falling through to onboarding.
  - **Prefill + sign-up hint.** `@substrat-run/oidc-rp` `beginLogin` / `/api/auth/login` now forward `login_hint` (prefill the invited email) and an allowlisted `screen_hint` (default `signup` for invite links). Both are IdP-standard and backward-compatible for the console.
  - **Preview endpoint.** New unauthenticated `GET /api/invites/preview?token=` (backed by a no-permission `dashboard/preview-invite` op — the signed token is the authority, like accept) returns the team name + invited email for the prefill and the accept screen. It reveals only that invite's own address; access still requires the verified-email hash at accept.
  - **Graceful mismatch.** Following an invite while signed in as a different verified email now shows a clear "this invite is for X" screen with sign-out, instead of the confusing onboarding dead-end.

### Patch Changes

- b1af840: Verify an invite is for the signed-in email before accepting it. An existing member — typically the team owner — who opened an invite meant for someone else was silently switched into the team by the server's "already a member" shortcut, never learning the invite wasn't theirs. The accept flow now fetches the invite preview and compares the invited email to the signed-in email first; on a mismatch it shows the "this invite is for X" screen instead of accepting or switching. That screen's "sign out" carries a `returnTo` back to the invite link (`@substrat-run/oidc-rp` `/api/auth/logout` gains same-origin `returnTo`), so after signing out the user re-enters the invite unauthenticated and gets the sign-up screen prefilled with the invited email.

## 0.1.0

### Minor Changes

- cc5f2ca: **`substrat login` — a real browser login for the CLI (loopback OAuth, no change to the issuer).**

  `substrat login` now pops the browser and authenticates you as yourself — the `wrangler login` / `gh auth login` experience — instead of pasting a shared token. The CLI never talks to the issuer directly: it logs in **through the control plane**, which already brokers OIDC sign-in for the console, and gets back the same signed session it issues to a browser.

  - **The flow (PKCE, CLI ↔ control plane):** the CLI starts a localhost server, opens `…/api/auth/cli?port&state&challenge`; the broker signs the user in (bouncing through the existing `/api/auth/login` if there's no session yet, via a new same-origin `returnTo`) and redirects to `127.0.0.1:PORT/callback?code`; the CLI exchanges `code + verifier` for the session token. The token never transits a URL — only the PKCE-bound `code` does — and the exchange fails without the matching verifier.
  - **`@substrat-run/oidc-rp`**: exports `mintSession` (refactored out of `completeLogin`), `signEphemeral`/`verifyEphemeral`, `pkceS256`, and `safePath`; `mountOidcRoutes` honours a validated same-origin `returnTo`.
  - **`apps/control-plane`**: `oidcStaffBearerReader` accepts the session as `Authorization: Bearer` (the same `verifySession`, the **same staff roster** gate as the cookie); `cli-auth.ts` mounts the broker routes. Pushes are attributed to the **human**, not a shared actor. **The issuer registration is unchanged** and continues to redirect to the console.
  - **`@substrat-run/cli`**: the loopback `login` flow (default); `login --token` / `SUBSTRAT_SERVICE_TOKEN` still stores a service credential for CI. `push` sends whichever the config resolves — a bearer session (per-human) or `x-service-token` (service actor).

  Verified: oidc-rp, control-plane, dashboard and cli typecheck; a new workerd test drives the whole broker end-to-end — the PKCE round-trip issues a bearer the deploy surface accepts, a wrong verifier is refused (400), and a valid session for a non-rostered user is refused (401, fail closed).
