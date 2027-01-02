# Authentication &amp; identity

The kernel **authorizes**; it never **authenticates**. Every operation runs against an
ambient `PrincipalId` that is already established by the time the kernel sees it — the
kernel never learns *how* a caller proved who they are, only *who they are*. Authentication
is a swappable adapter at the edge (decision D-16).

## The line: authenticate vs authorize

- **Authorization is the kernel's** — roles, grants, tenancy, the tuple evaluator
  ([permissions](/concepts/permissions)). This is enforced on every operation and cannot be
  delegated to an outside system.
- **Authentication is an adapter's** — it takes a request (a session cookie, a bearer token,
  an OIDC `sub`) and resolves it to a `PrincipalId` + home node. Nothing more.
- An external IdP's **organizations/roles are a projection** of kernel tuples, never the
  source of truth. If you let an IdP's RBAC decide access, you have two permission systems
  fighting — exactly what the three-layer rule forbids.

## The neutral seam

The control-plane directory holds one provider-agnostic mapping:

```sql
_substrat_identities (
  provider     TEXT,   -- 'better-auth' | 'oidc:<issuer>' | …
  external_id  TEXT,   -- the provider's stable user id (e.g. the OIDC `sub`)
  principal_id TEXT,   -- the Substrat principal it resolves to
  tenant_id    TEXT,
  scope_id     TEXT,   -- NULL = tenant-level home
  PRIMARY KEY (tenant_id, provider, external_id)
)
```

exposed on the host admin as two methods:

```ts
linkIdentity(actor, { provider, externalId, principal, tenantId, scopeId? }): void // audited; idempotent per (tenantId, provider, externalId)
resolveIdentity(tenantId, provider, externalId): { principal, scopeId } | undefined
```

Because the mapping is **keyed by provider**, several auth adapters — and several OIDC
upstreams — coexist without collision. Adding one is additive: no schema change, no
permission, no kernel change.

**Pools are registered, and declare their topology.** Before a provider may link
anything it registers as `central` (one pool serving many tenants — the same
`externalId` everywhere is the same human) or `tenant-bound` (one pool, one tenant —
the same `externalId` elsewhere is a *different* human). An unregistered provider is
refused rather than defaulted: without that fact the kernel would be guessing whether
two people are one.

```ts
await host.admin.registerIdentityPool(actor, {
  provider: 'oidc:https://issuer.example',
  topology: 'tenant-bound',
  tenantId,                       // null for a central pool
});
```

Topology, not audience. A padel player on a branded multi-club platform is a *consumer*
who wants the central topology, while a shopper on a white-label store is a consumer who
must not have it — so the audience is shorthand and the topology is the enforceable fact.
A provider string names exactly one pool, so separate per-tenant deployments take
distinct provider strings (`oidc:<issuer>`).

**And keyed by tenant.** The full key is `(tenantId, provider, externalId)`, with the
tenant as an *input* to the lookup rather than something derived from the identity. That
matters as soon as tenants have their own identity pools: an external subject id is unique
only *within* its pool, so two white-label shops can both issue user `123` to different
people. A globally-keyed mapping would resolve the second as the first.

The same key is what lets one login belong to several tenants — a consultant
administering five customers is one external identity with one row per tenant, and one
principal per tenant. Shared identity, separate authority.

The caller always knows which tenant it is asking about: the request arrived on that
tenant's hostname, or carried a pool-scoped token.

**"Which tenants is this login in?"** is a separate call, and central-only:

```ts
await host.admin.listIdentityTenants(actor, provider, externalId); // → TenantId[]
```

It throws on a tenant-bound pool. Not because the answer would leak — the caller already
knows that pool's tenant — but because asking is a category error: where the same
`externalId` names different people per tenant, a tenant list has no meaning. Enumerate,
then resolve within the one you picked.

When the caller wants the whole picture — a team switcher, or a per-request "who is this
login, in the team they selected" — asking once per tenant is the wrong shape: on a hosted
directory every one of those reads is a round trip, and the cost grows with the number of
tenants the login is in. `listIdentityMemberships` is the same central-only question with
the follow-ups already attached:

```ts
await host.admin.listIdentityMemberships(actor, provider, externalId);
// → [{ tenant, principal, scope: { id, vertical, status } | null }]
```

One read, one access-log row. Each entry carries the tenant row whole — `status` included,
and a non-active tenant is returned rather than filtered, because whether a `deleting`
team still resolves is the caller's policy — the login's principal in it, and the scope
the link was made in. It throws on a tenant-bound or unregistered pool exactly as
`listIdentityTenants` does.

## Auth adapters at the edge

An auth adapter is anything that turns a request into a principal:

```ts
interface AuthAdapter {
  resolve(headers: Headers): Promise<AuthResult | null>; // null = "not mine"
}
```

The server tries its mounted adapters in order; the first to recognise the request wins,
and the resolved principal is handed to `getScope`. Which adapters an app mounts is the
app's decision, and the two shapes in the repo make it differently:

```text
# most verticals — one provider, picked in code
authProviderFor(env)  →  oidcRpAuthProvider({ issuer, clientId, … })

# demos/start — no sign-in for a visitor at all: its own routes act as one
# shared anonymous service account, whose keys are useless without a dialog key
oidcRpAuthProvider(…) for whoever signs in, the `besokare` account for everyone else
```

An OIDC-only app has no auth switch at all: the relying party from
[`@substrat-run/vertical-auth`](/reference/vertical-auth) is its *only* way to resolve a
caller, and the thing that varies is `OIDC_ISSUER` — a configuration value, not a code path.

**"Log in with …" belongs at the issuer, not in the app.** An issuer can federate
upstream identity itself (Microsoft, Google, BankID, enterprise SSO — see
[the issuers](#the-issuers-bring-your-own-or-use-ours) below), so those buttons become
issuer configuration while the app keeps exactly one adapter against the *same*
`resolveIdentity`. The kernel is untouched either way: doing the seam neutrally is what
buys the choice.

### Two real choices, made differently

The neutral seam is not hypothetical — the codebase exercises both ends of it deliberately:

- **The platform's own apps** — the [Dashboard](/platform/dashboard) and the
  [control-plane Console](/platform/console) — sign in to the **Auth Server** over OIDC
  (Authorization-Code + PKCE) using the shared
  [`@substrat-run/oidc-rp`](/reference/oidc-rp) relying party. One IdP, one session model,
  across every platform surface — including the `substrat login` CLI, which brokers the same
  flow. This is the "log in with SSO" corner, chosen because platform staff and tenant admins
  are one identity population the platform runs itself.
- **Every demo app is OIDC-only** — none runs a credential store. Login, sign-up,
  password and reset all live at an OIDC issuer, and the app does exactly one thing
  with the result: bind the authenticated `sub` to a scope principal — hosted, in its
  per-tenant `IdentityDO` through the owner-claim and invite flows
  ([`@substrat-run/vertical-auth`](/reference/vertical-auth)); locally, through the host's
  identity directory, which the seed fills from the same persona list the issuer shows.
  Hosted, that issuer is whatever the tenant configured; locally it is the
  [dev issuer](#the-dev-issuer-local). The one deliberate wrinkle is `start`, whose visitors
  act as one shared **anonymous** service account — not a credential store, but the
  homepage's answer to "what may someone who has not signed in do". The design record is
  [`oidc-only-demos.md`](https://github.com/substrat-run/substrat/blob/main/docs/architecture/oidc-only-demos.md).

That the same kernel serves all of them, unchanged, is the seam paying out. Better Auth
still runs in the repo — in exactly one place, as an *issuer* rather than an adapter:
the [auth server](#the-auth-server-a-full-oidc-provider-you-can-run) below.

## The issuers: bring your own, or use ours

An app is a relying party, so **any OIDC server works** — Okta, Entra, Keycloak,
or one you run. Pointing a deployment at it is a change of `OIDC_ISSUER` (or of the
delivered `substrat:auth` connection), never a code change. Two issuers ship with the
platform so you never have to bring one just to start:

### The dev issuer (local)

[`@substrat-run/dev-issuer`](/reference/dev-issuer) is what every demo's `pnpm dev`
starts: a **real** OIDC provider — discovery, JWKS, Authorization Code + PKCE, a signed
ID token — whose only shortcuts are that `/authorize` lists the app's personas
instead of asking for a password, and that it registers no clients and checks no client
secret (loopback-only, never deployed, so there is nothing to compare against). The
protocol the app runs is unchanged: the dev login *is* the production round-trip,
and a script impersonates someone at the issuer (`POST {issuer}/dev/token {"sub": …}`),
never inside the app.

### The auth server (a full OIDC provider you can run)

The [`auth-server`](https://github.com/substrat-run/substrat/tree/main/demos/auth-server)
is a complete OIDC provider built on **Better Auth** — accounts, passwords, verification
and reset mail, discovery, JWKS, the whole authorize/token/userinfo surface — deployable
standalone on its own hostname or installed per tenant on the platform (each install is
its own issuer with its own store and signing keys). It exists so "I just need somewhere
for my users to log in" has a stock answer; it stops being special the moment you swap
`OIDC_ISSUER` for an issuer you already run. What it ships:

- **An admin dashboard.** Users (roles, bans), the relying-party registry — register an
  application, rotate its secret, disable it, including clients that registered
  themselves — sign-in options, and the issuer's own discovery details. The issuer is its
  own first relying party; the dashboard is gated by its `admin` role.
- **Federated sign-in, enabled from the dashboard.** Microsoft (optionally pinned to one
  Entra directory), Google, GitHub and Supabase, as a closed catalogue: enabling one is a
  credential plus two decisions — may it create accounts, and is its email trusted for
  linking to existing ones — rather than a form of URLs to get subtly wrong. Supabase asks
  for one thing more, because no one could guess it: a project's issuer is the project URL
  with `/auth/v1` on the end, and the project URL alone serves no discovery document. (It
  also needs the project's own OAuth 2.1 server turned on, authorization UI included — work
  on the Supabase side that no setting here can stand in for.) One open door sits beside
  that catalogue: **Custom (OIDC)**, for the directory it does not name — Keycloak, Okta,
  Auth0, another auth server like this one. The ask keeps its shape. A custom provider is a
  slug (which *is* its callback path segment), a button label, the upstream's **issuer URL**
  and a credential, then the same two decisions — never five endpoints typed by hand,
  because an issuer URL is the one address OIDC lets everything else be derived from.
  Discovery is resolved once, when the provider is saved rather than on every sign-in, so
  an issuer URL that serves no discovery document is refused while the operator is still in
  the form. One issuer-wide setting sits above the per-provider ones: whether an upstream
  sign-in may **join** a local account that already holds the same email address, or must
  refuse and let the person connect the provider deliberately from inside a session. Keeping
  two separate accounts on one address is not offered — an email resolves to exactly one
  user in password sign-in, reset and recovery, so a second row at that address would make
  each of those pick one arbitrarily.
- **A Supabase project on the legacy JWT secret.** Such a project cannot be a redirect
  upstream — Supabase will not mint an OIDC id_token under HS256 — so instead the issuer can
  accept an access token that project already issued, and turn it into a session here. The
  same person lands in the same account they would have had via the redirect flow, so
  migrating the project's signing keys later costs nothing. Off unless configured, and it
  refuses the project's own `anon` and `service_role` keys, which are signed with that very
  secret and are not people.
- **Swedish BankID.** Not an OAuth redirect but the real relying-party flow: an animated
  QR code or same-device start, approval in the BankID app, and the verified personal
  number as the account key. With **Require a verified email** on, which is the default, a
  first sign-in proves an email address with an emailed code, and joins the account
  already holding it, and the address is emailed a notice that it happened. It refuses an
  account with an SMS factor, an address nobody has verified, one already
  holding another BankID, and a banned account; so does the issuer-wide
  `ACCOUNT_LINKING=block`, which never joins implicitly. The person is told to sign in
  to the existing account first and connect BankID from `/account` — a refusal there is
  the rule working, not linking broken. The mTLS client certificate is pasted in the dashboard;
  the test environment works with BankID's published test certificate, so you can try it
  before your bank issues a production one.
- **Merging two accounts.** One person sometimes ends up with two accounts — a BankID
  sign-in and a Microsoft one — and cannot fix it from `/account`, because each method
  already belongs to an account. An administrator opens the account that should **stay**,
  goes to its **Identities** tab and chooses **Merge another account into this one**. The
  other account's sign-in methods move to the selected one, its sessions and issued tokens
  end, and the account is removed: its `sub` retires, so the direction matters. Merging
  refuses rather than lose something: a retired account an app has bound (merge the other
  way, so that `sub` survives), a retired account holding the `admin` role (remove the
  role first), a banned account on either side, and two accounts that both hold a password
  or both a BankID. It is one transaction, so a refusal leaves both accounts as they were,
  and it cannot be undone.
- **Client registration for machines.** Dynamic registration
  ([RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)) and **Client ID Metadata
  Documents** (CIMD, under the MCP profile) — the mechanism [MCP clients](/concepts/mcp)
  use: a client identifies itself by an HTTPS URL that *is* its metadata document, so
  nothing is registered, stored or rotated per client until one actually arrives.
- **Machine applications and their scope ceiling.** An unattended client that signs in
  with `client_credentials` — nobody authenticates into it — is registered as a *machine*
  application and holds a subset of one issuer-wide list, `MACHINE_SCOPES`: the ceiling on
  what any machine client may be granted. It starts **empty**, and an empty ceiling is a
  decision rather than a gap: no machine application can be registered and none can get a
  token, until an administrator names the scopes. An administrator sets it under **APIs →
  Machine access** in the dashboard, or from the scope picker on a machine application's own
  form when the ceiling is still empty. Both write through `PATCH /api/admin/settings` with
  `machineScopes: string[]`, which replaces the whole list and is gated, like the rest of the
  admin API, to a signed-in account holding the `admin` role. It writes the same delivered
  config key the platform's Env setting does (`MACHINE_SCOPES`, space- or comma-separated),
  so there is one answer whichever set it last. The issuer judges the list before storing
  anything: an entry that is not a valid scope token, or one of the sign-in scopes
  (`openid`, `profile`, `email`, `offline_access`), is refused with the reason, because a
  machine token has no person behind it. The ceiling is enforced on every token request, not
  only at registration: a scope asked for outside it is refused (`invalid_scope`), a request
  that names none gets what the client holds *and* the ceiling still lists, and an empty
  result is refused. So **removing a scope stops it being minted from the next token
  request** — for every machine application that held it — but does not revoke a token
  already issued, which stays valid until it expires.
- **An app's own machine client.** An app that calls the issuer's machine APIs (SCIM at
  `/scim/v2`, the Management API at `/api/v2`) declares the scopes it needs in its
  `package.json`, as `substrat.issuerScopes`. The platform then registers one machine
  application for it at the team auth server it signs in with, named after the app: at
  install, again when its Identity changes, and for an app installed earlier, the next time
  someone on the team opens the Apps list. The declared scopes are part of the version's
  permission surface: a version that adds or drops one shows it in the promote's permission
  diff and cannot be promoted without acknowledging it, as with a new permission key. The
  promote, or a rollback to an earlier version, then settles the client of every install it
  moved in the same step, so a scope a version no longer declares is taken away at once. An
  install moved to another version on its own, outside a promote, is settled on the next Apps
  list, with no acknowledgement of its own, as for any permission. A version pushed with an
  older CLI, which stored no copy of its scopes in the permission surface, changes no client
  until it is pushed again. The client holds the declared scopes that `MACHINE_SCOPES`
  allows, and nothing else: the scopes are read from the version the app runs, and the
  dashboard cannot name any. A declared scope outside the ceiling is not granted, and the
  dashboard's log names it. The client id and secret are delivered to the app as the
  `substrat:machine` setting, beside `substrat:auth`, and to nowhere else; installing again
  keeps the same client and secret. Removing the app, or moving its Identity to another
  issuer, removes the client and every token it holds. Only an auth server of the app's own
  team is used, never another team's, and an external issuer gets no machine client.
  The app uses it through `machineTokens` from `@substrat-run/vertical-host`: hand it the
  scope's delivered settings (`instanceAuthFor(...).config`) and ask `token(audience)` for
  `machineAudiences(issuer).scim` or `.management`. The secret is sent only to the token
  endpoint of the recorded issuer, never through a redirect, and an audience on any other
  origin is refused before anything is sent. A token is kept until a minute before it
  expires. Neither the secret nor a token is written to a log or an error. For local
  development and tests, `machineIssuerStandIn({ scopes })` gives an entry and a `fetch` that
  answer as the issuer does, so the same code runs with no hosted issuer.
- **Your places.** Every signed-in account, administrator or not, has a **Your account**
  page on the issuer that lists the apps it is a member of, across every team whose apps
  sign in here, each with a link into it. No app can answer "where else am I": a login is a
  different principal in every scope, and no app sees another tenant. So the issuer
  keeps the list, keyed on the `sub` it minted, and shows it only to the account it belongs
  to. It never names a tenant the account is not in, and it has no parameter through which
  one account could ask about another. Which apps are places, and under what name and
  hostname, is the platform's to say: the dashboard registers each app that signs in with a
  team auth server. The app itself only reports who is bound in its scope, as the client the
  platform registered for it, and the issuer keeps an addition only for an account it has
  itself signed in to that app. Removing someone from an app removes the entry, and a
  platform reconcile sends each app's whole membership, so a report that went missing is
  repaired. It is not available for external issuers (Supabase, Auth0, any OIDC
  provider the platform does not host): the list lives with a pool the platform hosts, so an
  app signing in elsewhere reports nothing and its users have no places page. A tenant your
  manager app creates with `provision-tenant` and `instance.signIn` is listed: the platform
  registers its client and its place at your auth server
  ([building a platform](/guide/building-a-platform)). Other apps of another team that sign
  in at your auth server are not listed yet.

### Bearer tokens: whose token it is

A browser signs in once and holds a session cookie. An API client or an [MCP client](/concepts/mcp)
presents the issuer's token as `Authorization: Bearer` instead, and the app verifies its
signature and issuer. What else it checks depends on whose issuer it is.

- **One of your team's auth servers.** Every app on the team signs in there, and so can any client
  that registers itself. So a token that verifies says who signed it, not which app it is for. An
  app bound to a team auth server accepts only its **own** tokens: its own `id_token` (`aud` is
  its client id), a token issued to its client (`azp` or `client_id` is its client id), an access
  token for its own MCP endpoint (`aud` is `https://<host>/api/mcp`, whichever client requested it),
  or one for its own API (`aud` is `https://<host>/api`), which the auth server gives only to an
  [outside app](/guide/signing-in-from-outside) on the app's list. Another app's `id_token`, or a
  token minted for another app's MCP endpoint or API, is a `401`, even when the app's own client is
  the one it was issued to. A token carrying `act` (another app acting
  for the user) is a `401` too, unless the app has opted in to [delegated
  calls](/concepts/mcp#a-call-made-for-a-user-by-another-app), and the token exchange's
  intermediate assertion is a `401` on every issuer. An app also takes one on a peer call: a plugin
  from the app it takes its people from ([below](#calling-a-plugin-as-the-person)), an app that owns
  its people from an app it delegates to
  ([below](#taking-a-call-for-a-person-in-the-app-that-owns-them)), and nowhere else. The
  dashboard tells the app its issuer is shared (the `substrat:auth:shared-issuer` delivery) at
  install and on every Identity change. Apps installed earlier are told the next time anyone on the
  team opens the Apps list.
- **An issuer you configured by hand** (Supabase, Auth0, Keycloak, …). It is yours, so the app
  keeps checking what it always checked: the signature and the issuer. To hold bearers to one
  audience, set the connection's **audience**, for example `authenticated` for a Supabase access
  token or your API identifier at Auth0. A set audience always wins, on either kind of issuer.

Locally, `devLogin` applies the team rule, so a script that works against `pnpm dev` works hosted.
`/dev/token` mints for the harness's client (`substrat-dev`) unless you pass an `audience`.

## Identity sync on first login

The first time an adapter resolves an external user it hasn't seen, it provisions them —
the plan's §4.3 flow — then binds the identity:

1. mint a `PrincipalId`;
2. assign the role(s) that user should hold;
3. create the domain records they own (e.g. a customer);
4. issue any entity-narrowed grants (e.g. read-your-own-orders);
5. `linkIdentity((tenantId, provider, externalId) → principal)`.

From then on `resolveIdentity` short-circuits to the same principal — a stable identity with
real, enforced permissions.

## In the demo

The [Todo](https://github.com/substrat-run/substrat/tree/main/demos/todo) demo signs people
in through the [dev issuer](#the-dev-issuer-local) — `pnpm todo-demo dev` starts it, and
`/authorize` lists the cast below. Picking a persona lets you *feel* the permission model;
there are no passwords, because the app holds no credentials.

| Sign in as | Role | Sees |
|---|---|---|
| Ada | admin | her own lists and the ones shared with her; decides who may use plugins |
| Björn | member | his own lists and the ones shared with him — none of Ada's until she shares one |
| Cleo | member, in another tenant | none of Ada's or Björn's lists, whatever id she guesses |

Signing in as Björn and getting a 403 on a list Ada has not shared — then seeing it appear
the moment she shares it — is the whole thesis in one click: **the issuer authenticated you, the
kernel authorized you.**

## The caller's verified address

An operation reads the address the issuer verified as `ctx.verifiedEmail`, and never takes the
caller's own address as input. Anything keyed on an address trusts it, so a typed one would let a
person claim someone else's. A declaration whose `join` or `sign-up` takes `email` does not load.

The door passes it to `getScope`, beside the principal:

```ts
const caller = await login.caller(headers);
const stub = await host.getScope(caller.principal, caller.tenantId, caller.scopeId, {
  verifiedEmail: caller.verifiedEmail,
});
```

A door using `@substrat-run/vertical-auth` directly gets the value from `verifiedEmailOf(subject)`.
Leaving it out is safe: `ctx.verifiedEmail` is then `null`, so a person joins nothing. It is also
`null` for a schedule, a consumer, a connection, a peer, a capability, someone acting as a person,
and a delegated token, because none of those is the person proving the address.
`OIDC_ALLOW_UNVERIFIED_EMAIL` keeps a person signed in, and does not reach this field.

## People owned by another app

An app normally owns who is in its scope. A **plugin** of another app does not: the other app
decides who exists and what they hold, and the plugin asks it. Both run in the same tenant, on the
same issuer, as separate apps with separate databases.

The question and its answer are the person contract, `identity.person@1`, in
`@substrat-run/contracts`. The app that owns the people implements one operation with those shapes
and names the plugin as a [peer](/concepts/cross-vertical) for it:

```ts
// the app that owns the people
'workspace/resolve-person': {
  summary: 'Who a login is here, for a plugin',
  query: true,                  // it only reads, so another app may call it directly
  permission: 'people:resolve',
  input: personResolveInput,    // { issuer, sub, verifiedEmail }
  output: personResolveOutput,  // { person: { id, status, roles } | null }
},
```

Declare that key with `holder: 'system'`, so no person's role can carry it, and list the plugin
with `peersDeclaredBy`. The answer has an id, a status and role keys. It has no name and no address.

The plugin's door is `admitPerson` from `@substrat-run/vertical-auth/people` (`devPeople` in
`@substrat-run/dev-issuer` wraps it for a dev server). When a login it has not seen makes a request,
it asks, then:

- lets the person in as the **id the other app gave**, which becomes their principal here;
- seats the roles your mapping turns the other app's role keys into, and removes the ones it no
  longer maps to;
- keeps the answer for five minutes (`PEOPLE_TTL_SECONDS`), or less if the plugin asks for less.

Within that time a request costs no call. After it the door asks again. So a person blocked in the
other app, or whose roles changed there, is refused or re-seated in the plugin within five minutes,
and that number is the bound to plan around. If the answer has expired and the other app cannot be
reached, nobody is admitted.

A plugin declares where its people come from in its `package.json`, and may shorten the time:

```json
"substrat": {
  "dependencies": [{ "app": "todo", "people": { "ttlSeconds": 60 } }]
}
```

That is one dependency on the other app: it is the master, and it is called. The older spelling,
`"calls": ["todo"]` with `"people": { "master": "todo", "ttlSeconds": 60 }`, is still accepted until
its refusal date (March 2027) and pushes the same thing; written in both places, the two must agree.

`ttlSeconds` may be shorter than 300 and never longer: `substrat push` refuses a declaration above
it, and, in the older spelling, refuses a `master` that `calls` does not name. The declaration is what the platform reads;
the door does not read it at run time. The time an answer is actually kept is the door's own
wiring (`people.ttlSeconds` on `workerDoor`, `ttlSeconds` on `devPeople`), so **give the wiring the
value you declare**. Left out, the door keeps an answer 300 seconds. Whatever the wiring says is
clamped to 300, and a copy kept under a longer setting before the cap is asked about again, so no
setting lengthens the bound.

**An erasure in the other app reaches the plugin.** The plugin's door keeps each login's `sub` and
the roles it seated, and those are personal data. When the other app's scope erases a person, the
platform asks the door of every app that declares it as `people.master` to remove that person's
login and seat rows, the roles seated for them and their logins' links. The erasure's receipt
names each plugin and what it removed. A plugin that does not answer is named `outstanding`, never
erased, and the platform asks it again until it answers. The `people` declaration is what the
platform reads to find a plugin, so a hosted plugin must declare it.

**The plugin's own data about the person is erased too, for good, after its door.** Once the door
has answered, the platform runs the same erasure in the plugin's scope that it ran in the other
app's: each field your model marks `erasable` on a row whose `erasure.subjects` names the person is
blanked (or the row deleted, for `mode: 'delete'`), each `onSubjectErased` hook runs, the payload of
each event about them is removed, your stores are asked to erase them, and the scope's key for them
is destroyed, so no backup or copy of those payloads can be read or brought back. Some events are
kept as they are: one whose `piiClass` is `'none'` keeps its payload even when it names the person,
and the file events (a file added or removed, an upload or download link minted, redeemed or revoked)
keep the file's name and the person who uploaded it or minted the link. The plugin's own erasure
status (the same status read, at its scope) says in `remainingNotes` what its erasure kept. The receipt says,
per plugin, `erased`, `owed` with the reason (it is retried until it lands, and holds up no other
app), or `nothing-declared` when the plugin's running version declares no erasure of its own. An
`owed` line carries its `kind`: `door-down` and `erasure` pass on a later try. A door that is down
goes first, strictly: the plugin's own data waits until it answers, without counting a try, and is
due with the door's next try, so it is erased in the try the door answers in. `door-missing` means the
plugin's deployment runs no people door (it was pushed before the door existed, or its version
wires none). Such a plugin cannot let the person in again, since its people come from the other
app, whose door is closed first, so its own data is erased at once. A sign-in it answered before
the erasure is still let in until its kept answer runs out (the people TTL, 300 seconds at most),
so the data is erased once more on the next try, which comes after that window, and once more when
a version with the door first answers. That last round runs at a scheduled try after the door
answers. The wait between tries grows to at most a day, which is not a deadline: a try that does not
land stays owed for a later one, and a busy pass leaves some rows to the next. By then the data has
been erased twice, the second time after the window closed. Until then the door stays owed, the line stays `owed`, and
staff are told after a few tries. Every 404 or 501 from the door is a missing door: a door that
holds no one under the id answers 200 with zero counts, which counts as answered. Only
what the version declares is reached: free text in a field not marked `erasable`, and files, stay.

**A plugin of a plugin is reached too, to the end of the chain.** An app may take its people from a
plugin that takes them from the other app. When the plugin hands its people on under the ids it got,
the person has the same id at every app in the chain, so the erasure follows `people.master` from
app to app, asks each one's door and erases each one's own data after it. Each further app has its
own line on the receipt, and `via` names the app it takes its people from. The chain is read from
the apps' declarations before anything is erased, so an app in the middle that is down holds up
nobody behind it: it stays `outstanding` and is retried, and the ones behind it are erased. Two apps
that name each other end the walk where it began. An archived app in the middle is erased like any
other, and an uninstalled one, which holds nothing, is passed through to the apps behind it. A link
the chain knows only from the past (an uninstalled app's last version, or the earlier versions of an
app whose running version cannot be read) is followed only while no live install of the same app
takes its people from a different app: if one does, the people now come from elsewhere, so the walk
does not go on through it, and a plugin of the other app judged that way is not erased either: a
person's id belongs to the team, not to one app, so that plugin may hold the person under the app it
takes its people from now, which nobody asked to erase them. Erasing cannot be undone, and leaving it
out can be put right by erasing the person at that app. A plugin whose version cannot be read and that
no live install contradicts is erased as before. An erasure goes on past an uninstalled app whose
versions are gone: whose people it took is not known, so nothing is erased on a guess in the apps that
take their people from it. Every app that only such a link leads to is named on
the receipt under `notReached`, with its reason and what to do, so nothing is left out in silence; an
app any link that holds leads to is reached, whatever order the apps are found in. The status read
names the same apps under `stillOwed.notReached`, judged by the installs as they stand when it is read,
and is never `done` while it names one, or while it could not read the installs to tell. Nothing
retries such an app, so the erasure stays `done-here` until staff erase the person at the app it takes
its people from now (or at that app itself), or until the installs change so that no link leads there. A
further app whose door knew no login and no seat under the person's id, and whose own erasure found
nothing under it, is reported `not-found`, never `erased`: the app between may know the person by an
id of its own, and the reason on the line says so. The erasure's status names such an app under
`stillOwed.unconfirmed` and is never `done` while it does, though nothing is retried for it. The
walk takes the person's id to be the same down the chain, so `not-found` is not proof that the app
holds nothing about the person: only that it holds nothing under that id. An erasure with such a
line stays `done-here` for good, even where the person truly never reached that app, so a caller
waiting for `done` should read `unconfirmed` rather than wait. A `not-found` line counts however old
it is, until a newer line or receipt for that app confirms the person there, and wherever it came from:
another of the tenant's masters reaching the same app names it too. That errs to `done-here`, since an
erasure that stays owed may ask a door on its first try and not again, and the record does not say
when that try began.

A dependent app whose own data is not known to be erased is named under `unconfirmed` as well: no
receipt of an erasure there since its newest door row that erased the person (an app's own data is
always erased after its door), and no owed row, while the app is still installed. An erasure from
before dependent apps' own data was erased reads `done-here` that way where it reached a dependent,
which is the truth: the app's own data was not erased then, and asking the erasure again erases it.
An app uninstalled since, or a scope gone from the directory, holds nothing, and is not named.

A dependent line's own-data counts are its newest round's. Where the erasure took more than one round
there (an app with no people door is erased at once, again, and once more when its door first answers),
`ownData.allRounds` adds them up: every receipt at that app since the erasure began, which is its
first try at the master, or the app's first door line since the person's previous erasure there where
that is older; when the master's first try failed or stopped, the app can have been erased before the
master's receipt. A try that failed before its receipt left no counts, so it is not in the sum, and an erasure
of the person asked at the app directly in that time is a receipt there, so it is. The totals are left
out when the record could not be read back to the start.
A line still owed carries the rounds that have landed so far as `ownData.erasedSoFar`, with the
same fields, and the kind and reason of the newest answer: a row held and never tried (still
reading `not asked yet`) gives way to a door line written since. The master's own receipt is its last try's: if an earlier try failed partway,
what that try erased is in no count, and the note says so.

`at` on a status is when the erasure landed at that scope, also once it is `done`. A `done` status adds
`finishedEverywhereAt`, the newest of what finished it: the scope's receipt, each fork's receipt, each
dependent's door answer and each own-data receipt of the erasure. It is left out when a fork's receipt
was not within the rows read back, rather than named too early. A door answer names the tenant, not the master, so
an erasure of the same person from another scope of the tenant can make it later, never earlier.

Each app under `unconfirmed` is named again under `stillOwed.unconfirmedApps`, in the same order, with
its slug (`vertical`, and `via` where the line has one), a `reason` and `next`, what to do about it:
`not-found` (nothing was found there under the person's id, and the newest records that would show
an earlier find were read in full: do not wait for `done`, and check the id first, since the app between
may know the person by an id of its own), `earlier-record-not-read` (nothing was found there now, but
those records came back at their limit, so an earlier find may lie beyond them: `recordUnread` says so,
and the person's earlier receipts or the admin log are where to look) or `own-data-unknown` (the app's
own data is not known to be erased: ask the erasure again at the scope the status is about). An
`erased` status opens its note the same way when something is still open.
`unconfirmed` keeps its bare ids for a reader that knows only them. A `done-here` status's `note` opens
with the same facts in words: that this scope is erased as far as its app declares, that the erasure is not finished, and what is
still owed, not confirmed or not known, each with the `stillOwed` field that has the detail.

The status reads the record back page by page, 200 rows a page and 25 pages at most, so other
people's erasures do not push the person's out of view. When a busy tenant's record is longer than
those 5,000 rows, the status answers `done-here` with `stillOwed.recordUnread`, saying what it did
not read, never `done`; and when the person's receipt at the scope is not among them, it answers
`unknown` with a gap reaching back from the oldest row it read, never `none`.

A copy of the scope that was removed while the deployment holding its storage could not delete it
keeps part of what it held, and no erasure reaches it. The receipt names each such copy under
`stranded`, and the status read names them under `stillOwed.stranded`. A copy counts when any
record of where it came from leads back to the erased scope, however many copies down, and it is
named whenever it was made and whatever was erased in it: neither its id nor its records say when
its data was taken. The erased scope itself is named the same way when it was removed afterwards
and part of what it held was left. Where that cannot be told (a read fails, a copy's origin is not recorded, the
line back is longer than the walk follows), both say so under `strandedUnread`, never nothing. The
status is never `done` while either is present.

That has a price, chosen on purpose: an erasure can read as not done for a person who was never in
that copy, and an erasure that read `done` before can read not done once such a copy is found, until
that storage is dealt with. A false alarm is preferred to a hidden one, and such copies are expected
to be few. The pass that retries owed erasures holds nothing for them, since nothing can reach them,
so keeping them costs nothing while they wait.

**A database or file bucket your app keeps per tenant is not reached.** An app may declare a store of
its own for each tenant ([`tenantStores`](/concepts/tenancy)), outside its scopes. No erasure
touches one, and the app has no way today to tell the platform that it erased the person there, so
erase them there yourself. The receipt names each such store of the app, and of each plugin the erasure
reached, under `unreachedStores`: the app, the binding, the kind and what it means, never an id. The
status names them under `stillOwed.unreachedStores` and is never `done` while one exists, whoever the
person is and even where the app erased them there itself. Nothing retries it, so a caller waiting for
`done` should read `unreachedStores` rather than wait. A store an earlier version of the app declared
counts for as long as it exists. Where the stores cannot be read, `unreachedStoresUnread` says so.

The `ATTACHMENTS` bucket, which holds the files attached to your records, is named on the receipt too,
and the status's note says that files are kept: an erasure deletes no file. It does not keep the
status from `done`.

An erasure owed at an install that was removed stays owed while a store the app declared is still there,
with the store named in its reason. It is tried again at most once a day after the first day, and
settles once the store has been deleted. A plugin that was uninstalled before the erasure was asked is
passed through, and its store is not named.

**Names and addresses are the platform's copy, which a plugin reads and never keeps.** The other app
may answer a second question, what a person is called (`personProfileInput` →
`personProfileOutput`): a name, and the address it holds for them. The plugin's door asks it about
each person it lets in and keeps the answer outside the plugin's tables, in the tenant's identity
directory, and the erasure above removes it with the rest. The plugin's operations read it with
`ctx.personProfile(principal)`, which answers the copy kept for that person in the operation's own
scope, or `null`. There is no way to write it. Show it when you show the person; do not copy it into
your own tables, because a copy in a field your model does not mark `erasable` is one no erasure reaches. The generated entry wires the read
when the plugin declares `substrat.entry.people.profile`; a dev server on the node host hands its
people store's read to `new SqliteScopeHost({ personProfiles })`.

| The other app answers | The plugin |
|---|---|
| a person, `active` | serves them, with the mapped roles |
| a person, `active`, no roles | serves them; every operation is `403` |
| a person, `invited` or `blocked` | `403`, and removes their roles |
| nobody | `403` |
| nothing (unreachable, answer expired) | `503` |

`ctx.check` is unchanged and makes no network call. Hosted, the plugin names the other app in
`workerDoor({ people: { master, resolveOperation, roles } })`, and the answers are kept in the
tenant's identity directory. A plugin owns no people, so it names neither `invites` nor `join`, and
has no owner seat. `demos/notes` beside `demos/todo` is the runnable pair.

### Calling a plugin as the person

The app that owns the people can also call its plugin **as the person signed in to it**: Todo writes a
note in Notes as Ada, and Notes records Ada as its author. The person's sign-in is proven, not
claimed. The calling app trades the refresh token of the person's session at the issuer for a token
addressed to the plugin, and the peer call carries it. The plugin checks that token itself before it
lets the call in.

Each side wires one thing more:

- **The plugin offers a contract, and the calling app uses it as the person.** Notes offers
  `@notes/notepad@1` in its model, each member served by one of its operations, and Todo uses it
  with `as: 'person'`:

  ```ts
  // Notes (spec/model.ts)
  offers: { '@notes/notepad@1': { operations: { add: 'notes/add-note', list: 'notes/list-notes', itemNotes: 'notes/list-item-notes' } } },
  // Todo (spec/model.ts)
  uses: { '@notes/notepad@1': { as: 'person', optional: true, operations: { add: { input, output }, list: { input, output }, itemNotes: { input, output } } } },
  ```

  `PERMISSIONS.md` renders both, so letting another app act for people is in the reviewed permission
  diff. Neither app names the other. A tenant installs both and binds Todo's install to Notes' for
  the contract, and that binding is what lets Todo's install act for a person at Notes, with the keys
  the offer opens, and never as itself. The dashboard gives the team's auth server the grant that
  binding needs: see [the MCP page](/concepts/mcp#a-call-made-for-a-user-by-another-app) if you
  delivered one by hand. Locally, `devLogin({ clientId, delegation: { actors: ['todo'], channels: ['peer'] } })`
  and `devPeople({ master: 'todo', … })` stand in for it, and the dev issuer takes the grant with
  `--delegations`.
- **The calling app keeps refresh tokens and calls the contract, never the app.** Hosted,
  `workerDoor({ refreshTokens: true })`, then `door.peerAs(c, { contract: '@notes/notepad@1' }, 'add', { text })`.
  The call names the contract and one of its members. The platform reaches the install the caller's
  install is bound to for that contract, and runs the operation that install's version offers the
  member through. A use bound to nothing is `404`, and a use bound to two installs is `409` until one
  binding is cleared. Locally, `devLogin({ refreshStore: devRefreshStore(db) })` and
  `devDelegate({ login, store, peer })`, whose `invoke` takes the contract in the same place. Sign-in
  then asks for `offline_access`. A session started before that has no refresh token, and the call is
  `401` until the person signs in again. Only this synchronous call can name a contract. A queued call
  (`ctx.requestPlatform('peer-invoke', …)`) still names an app, and one naming a contract is refused
  when it is queued.

What a call made this way can do:

- **It runs as the person.** `ctx.principal` is them, the roles the calling install's answer maps
  to decide every check together with any their own sign-in at the plugin seated, and rows and
  events are theirs. Those mapped roles hold for this one call and are seated nowhere.
- **The plugin's keys are a ceiling, never a grant.** A key the delegation does not list is refused
  even when the person holds it; a key the person lacks stays refused whatever the delegation lists.
  Keep out any operation that relies on the door having checked something first, unless the
  calling app asks that question itself: Notes' item notes trust the door to have asked Todo
  whether the person may see the item, and a call made for a person does not pass that door. So
  they have keys of their own. Notes delegates the read, because Todo is who the door would ask and
  its routes ask it, as the person, before they answer; it keeps the write, which would record the
  person as author on whatever list the caller named.
- **The person is let in on the calling install's answer.** The plugin keeps each install's answer
  for that install's calls alone. It must be fresh, or that install asked again, and `active`. So the bound is unchanged: a member whose plugin access is
  taken away is refused within five minutes. The token the call carries lives five minutes too.
- **It is not a peer call with a person attached.** It does not pass the plugin's peer door, and
  holds none of the keys the calling app holds there as a peer.

What it cannot do: act for someone who never signed in to the calling app, or act from a schedule
with no session behind it. How long it can act for someone who did:

- **While the calling app's own session for them lives**, up to that session's lifetime, and while
  the auth server keeps honouring the refresh token.
- **A ban at the auth server stops it** at the next exchange, so within five minutes. It also ends
  every session they have there and every refresh token, and lifting it brings none of them back:
  see [What a ban ends](/reference/oidc-rp#what-a-ban-ends).
- **An administrator revoking all their sessions at the auth server stops it at the next refresh**, as
  a password reset does, below. They are not blocked, so signing in again starts it again.
- **Blocking them in the calling app stops it** within the plugin's kept-answer lifetime, five minutes.
- **Signing out of the calling app stops it**: the sign-out deletes the refresh token it kept.
- **Signing out at the auth server stops it once the calling app is told**, normally within seconds:
  its session ends, and with it what it could ask for. An app that cannot be told goes on, because the
  refresh token outlives that session. See
  [What the apps are told](/reference/oidc-rp#what-the-apps-are-told).
- **Resetting their password at the auth server stops it at the next refresh.** A completed reset
  ends every session they have there and every refresh token. An ID token the calling app already
  holds is good for new calls until it expires, ten hours after it was issued at most. The calling
  app's own session ends too where that app can be told: see
  [What a password reset ends](/reference/oidc-rp#what-a-password-reset-ends).

Nothing proves the person is behind each request. The history names both: the person who acted, and
the app that acted for them.

### Taking a call for a person in the app that owns them

A plugin, or any other app of the tenant, can call the app that owns the people as the person signed
in to it. The calling side is the same as above (`refreshTokens` and `door.peerAs`). The owning app
declares three things, and an app that declares none of them refuses every such call:

- **Who may call for a person, and with which keys**: an entry in its manifest's `delegations` for the
  calling app, with `channels: ['peer']`.
- **The calling app as a peer**, in `peers`. Switching that peer off stops these calls too.
- **The calling app in `substrat.dependencies`**. The door asks it which sign-in client it is, so that a token
  minted for another app is not taken from it.

The generated entry then hands the door the declared delegations. A hand-written worker passes them
itself: `workerDoor({ delegations: MODULES.flatMap((m) => m.manifest.delegations ?? []) })`. On a node
dev server, `devOwnerDelegated({ login, delegations, directory, provider, node })` from
`@substrat-run/dev-issuer` answers the local broker's `delegated` hook the same way, held to reads.
`demos/notes` asks Todo this way before it shows or keeps a note on a Todo item.

Two things differ from a call to a plugin:

- **The owning app's own directory says who the person is.** Someone who never signed in to it is
  refused. The call creates no account, and takes no owner seat that is still open.
- **The call only reads, unless one owner holds both apps.** An operation that changes a row or
  emits an event is refused (`forbidden`) and rolled back, whatever keys were delegated. To write,
  the calling app acts as itself, as a peer. The exception is
  [D-96](https://github.com/substrat-run/substrat/blob/main/docs/decisions/D-096-a-call-between-two-apps-runs-as-the-signed-in-person-in-either-direction-and-may-name-the-scope-it-means.md)'s:
  when the registry says one team owns both apps, the router tells the door so, and the call may
  write within the delegated keys. Neither app can say it for itself. An app the platform owns, or
  one registered before apps had owners, is one owner with no other app. A door built before this
  holds every such call to reads.

