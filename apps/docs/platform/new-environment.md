---
description: "Bring up a Substrat platform environment on a Cloudflare account: products, domains, the bootstrap token, sign-in, the GitHub App, what stays manual, and what it costs at list price."
---

# Setting up a new Substrat environment

An **environment** is one complete copy of the platform: the [control plane](/platform/control-plane)
and its [console](/platform/console), the [dashboard](/platform/dashboard), the
[router](/platform/router), the builder studio, the egress worker and the social relay, each with
its own hostnames, databases, buckets, dispatch namespace and secrets. Two exist today, `prod` and
`test`. This page is for a maintainer bringing one up, in the order the steps have to happen, and
it ends with what an environment costs to run.

It gathers what is otherwise spread over
[`secrets/README.md`](https://github.com/substrat-run/substrat/blob/main/secrets/README.md), the
header of
[`scripts/env-provision.mjs`](https://github.com/substrat-run/substrat/blob/main/scripts/env-provision.mjs),
each app's `wrangler.jsonc`, and the [identity](/concepts/identity) page. Those files are the
source: where this page and they disagree, they win. Lists that change with the code are not
copied here; each one names the file it is read from.

::: tip The short version
```bash
pnpm env:provision --env test --check-features   # can this account hold the environment?
pnpm env:provision --env test --dry-run          # what a run would change
pnpm env:provision --env test                    # stops at step 5 with what only a person can supply
# bring up the issuer, register three clients, create the GitHub App, fill secrets/platform.test.env
pnpm env:provision --env test --deploy           # converge, deploy, smoke, publish the CI variables
```
Production is the same with `--env prod --confirm-prod`.
:::

## 1. Prerequisites

### The Cloudflare account and its products

One Cloudflare account holds an environment. Test and production share one account today: the
deploy job in `.github/workflows/ci.yml` notes that a deploy token cannot be scoped to named
scripts and so reaches production's workers too.

Step 0 of the provisioning run checks every product the environment's bindings need, each
through that product's own API, with a read-only token it mints for 15 minutes and deletes
afterwards. None of them can be switched on through the API, so a missing one stops the run
before anything is created, and the output says where in the Cloudflare dashboard to turn it
on. Run that check alone with `--check-features`.

Which products are checked is derived, not listed: `FEATURE_BINDINGS` in the script maps a
binding kind to the product it needs, so a binding added to any app's `wrangler.jsonc` is checked
without editing the script. Today that comes to:

| Product | What the platform uses it for | Where to turn it on (the script's own text) |
|---|---|---|
| Workers Paid plan | every worker; always checked | Workers & Pages → Plans → Workers Paid |
| Workers for Platforms | the dispatch namespace every app is uploaded into (`dispatch_namespaces`) | Workers & Pages → Workers for Platforms (on top of Workers Paid) |
| Containers | the builder's sandbox, and the job passes an app's push can create ([D-85](https://github.com/substrat-run/substrat/blob/main/docs/decisions/D-085-heavy-work-is-a-job-run-whose-pass-the-platform-runs-in-a-container-and-an-app-deploys-no-companion-service.md)) | Workers & Pages → Containers (needs Workers Paid) |
| R2 | scope and directory backups, store releases, review sources, inbound mail | R2 Object Storage → Purchase / enable R2 |
| D1 | the staff roster (`AUTH_DB`) | Storage & Databases → D1 |
| Workers Analytics Engine | the router, egress, connector-call and scope-work datasets | Workers & Pages → Analytics Engine → Enable |
| Workers AI | the dashboard's `AI` binding | AI → Workers AI |
| Email Routing | the `send_email` binding of the control plane and the dashboard | a zone → Email → Email Routing → Enable |
| Advanced Certificate Manager, on the wildcard's zone | the router's two-level wildcard (`*.global.<zone>`) needs an advanced certificate | the zone → SSL/TLS → Edge Certificates → Advanced Certificate Manager |
| Cloudflare for SaaS, on the SaaS zone | tenants' custom domains (custom hostnames) | the zone → SSL/TLS → Custom Hostnames |
| Pipelines (production only) | the Tier-2 lake streams production's control plane binds | Storage & Databases → Pipelines |
| Artifacts | the builder's hosted source | not checkable from the API; created by the builder's first repository |

The check also requires every zone a hostname lands on to be **active** in the account. It does
not require a paid zone plan.

### Domains and zones

Two zones carry an environment today. The **brand zone** (`substrat.net`) carries the
console, dashboard, builder, social relay and the issuer's hostname. The **SaaS zone**
(`substrat.run`) carries tenant hostnames, custom hostnames and inbound mail. The script finds
the SaaS zone as the first entry of the control plane's `PLATFORM_BASE_DOMAINS` var, and writes
its id into the env file as `CF_SAAS_ZONE_ID`.

| Hostname, prod / test | Worker | Purpose | Read from |
|---|---|---|---|
| `console.substrat.net` / `console-test.substrat.net` | `substrat-control-plane[-test]` | the staff console, and the control-plane API under `/api` | `apps/control-plane/wrangler.jsonc` `routes` (custom domain) |
| `app.substrat.net` / `app-test.substrat.net` | `substrat-dashboard[-test]` | the customer dashboard; also where provider consent rounds and the GitHub App land | `apps/dashboard/wrangler.jsonc` `routes` (custom domain) |
| `builder.substrat.net` / none | `substrat-builder[-test]` | the builder studio. The test block declares no route and serves on its `workers.dev` URL | `apps/builder/wrangler.jsonc` `routes`, `env.test.workers_dev` |
| `id.substrat.net` / `id-test.substrat.net` | `substrat-social-relay[-test]` | the platform's sign-in relay: one OAuth client per upstream (Google, GitHub, Apple) | `apps/social-relay/wrangler.jsonc` `routes` (custom domain) |
| `*.global.substrat.run/*` / `*.global.test.substrat.run/*` | `substrat-router[-test]` | tenant platform hostnames, `<label>.global[.test].substrat.run`. A zone route: it needs a proxied DNS record and an advanced certificate, both created by step 2. The dashboard and the control plane mint these names under `PLATFORM_HOSTNAME_DOMAIN` (`substrat.run` on prod, `test.substrat.run` on TEST). It has no default: unset, or under none of `PLATFORM_BASE_DOMAINS`, nothing is minted | `apps/router/wrangler.jsonc` `routes` (zone route); `PLATFORM_HOSTNAME_DOMAIN` in the dashboard's and control plane's `vars` |
| `*/*` on the SaaS zone, prod only | `substrat-router` | the Cloudflare for SaaS leg: a custom hostname reaches the worker only through this catch-all | `apps/router/wrangler.jsonc` `routes` |
| `auth.substrat.net` / `auth-test.substrat.net` | none of the platform's own: an Auth Server app on the platform | the platform's OIDC issuer (see [section 3](#_3-sign-in-for-the-console-dashboard-and-builder)) | `OIDC_ISSUER` in `secrets/platform.<env>.env` |
| `in.substrat.run` / `in-test.substrat.run` | `substrat-control-plane[-test]` (its `email()` handler) | inbound mail for scopes' mail-in addresses | `MAIL_IN_DOMAIN` in `apps/control-plane/wrangler.jsonc` `vars` |
| `substrat.net` | the Cloudflare Pages project `substrat-docs` | this documentation site; a test deploy is its `test` branch | the Pages project's own settings, not the repo |
| none | `substrat-vertical-egress[-test]` | the outbound worker of the dispatch namespace | `apps/vertical-egress/wrangler.jsonc` |

The configs are the list. This prints the routes they declare today:

```bash
node --input-type=module -e "
import { parseJsonc } from './tools/jsonc.mjs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
for (const app of readdirSync('apps')) {
  const f = 'apps/' + app + '/wrangler.jsonc';
  if (!existsSync(f)) continue;
  const c = parseJsonc(readFileSync(f, 'utf8'));
  for (const [env, b] of [['prod', c], ...Object.entries(c.env ?? {})])
    for (const r of b.routes ?? []) console.log(env, b.name ?? (env === 'prod' ? c.name : c.name + '-' + env), r.pattern, r.custom_domain ? 'custom domain' : 'zone route');
}"
```

Only production's router declares the zone-wide `*/*` route, so a custom hostname on the SaaS
zone reaches **production's** router, whichever environment bound it. That is why the test
environment's issuer, `auth-test.substrat.net`, is an Auth Server installed on the production
platform.

## 2. The bootstrap token and the provisioning run

### The token

The run starts from **one** Cloudflare API token whose only permission is **Account API Tokens:
Edit** (for a token owned by a user rather than the account: **User API Tokens: Edit**). It is
read from `CLOUDFLARE_BOOTSTRAP_TOKEN`, else from `secrets/bootstrap.env` (gitignored) as
`CLOUDFLARE_BOOTSTRAP_TOKEN=…`. The script never writes it anywhere and removes it from its own
environment as it reads it, so no child process (wrangler, `pnpm build`, `gh`, Docker) inherits
it. It only mints tokens; everything after step 1 runs on the tokens it minted. Keep it in the
password manager with the env file, or delete it once the environment is up.

Before the first run:

- **The account id.** The script reads `CF_ACCOUNT_ID` from `secrets/platform.<env>.env`, else
  from `secrets/platform.prod.env`, else from `CLOUDFLARE_ACCOUNT_ID` in the environment. On a
  checkout with neither file, export `CLOUDFLARE_ACCOUNT_ID`.
- **`gh`**, logged in with rights on the repository, for step 8 (or pass `--skip-github`).
- **Docker**, running, only if this run is to deploy the builder (`--deploy`): its container
  image needs it. Without Docker the builder is skipped and named in the summary, and CI deploys it.

### Dry run first

```bash
pnpm env:provision --env test --dry-run
```

A dry run changes nothing and prints every change as `→ would`. It skips the feature check,
because minting the probe token is itself a change; run `--check-features` for that. On an
account that has never been provisioned the dry run stops after step 1, because without the
deploy token there is nothing it can read. It is most useful on the second and later runs.

### The real run

```bash
pnpm env:provision --env test               # production: --env prod --confirm-prod
```

Every step reads the current state first and prints `✓` (already right) or `→` (changed now),
so a run can be repeated at any time. What each step does:

| Step | What it creates or checks |
|---|---|
| 0. Features | The products above, through a 15-minute read-only token deleted afterwards. A missing one stops the run before anything is created. |
| Env file | Creates `secrets/platform.<env>.env` from `secrets/platform.prod.env.example` if it is missing, and writes the account id. |
| 1. Tokens | Mints `substrat-<env>-deploy` (wrangler deploys, D1 migrations, provisioning and CI; kept in the env file, never pushed to a worker) and `substrat-<env>-control-plane` (what the running control plane calls Cloudflare with: app pushes, tenant stores, custom hostnames, telemetry, container applications). Each is found by name; one whose permissions drifted is updated in place. A value is rolled only when the file does not hold one that still verifies, because Cloudflare never returns a token's value. When no token has the name but the file holds a value that verifies (as an account-owned or a user-owned token), that value is kept and nothing is minted. Production's deploy token is never created without `--mint-deploy-token`, because it is broad: with no working value in the file, the run stops before the features check and says so, and a dry run says the same. It is never rolled without `--roll-prod-deploy-token`. `--only-token <name>` (`deploy`, `control-plane`, `lake-catalog`, `lake-sql`) mints that one token into the env file and runs nothing else. |
| 2. Resources | Reads each app's `wrangler.jsonc` block for this environment and creates what it binds: D1 databases, R2 buckets, KV namespaces (titled `substrat-<name>[-<env>]`, the name from the id's placeholder: `CF_KV_DASHBOARD_ROUTES_ID` is `substrat-dashboard-routes`), dispatch namespaces, and for the router's wildcard a proxied DNS record and an advanced certificate order. Writes the ids the committed configs leave as placeholders (`CF_D1_AUTH_DB_ID…`, `CF_KV_ROUTES_ID…`, `CF_SAAS_ZONE_ID`) into the env file. A certificate can take minutes to validate. |
| 2b. Lakes (production only) | The Tier-2 lakes production's control plane binds: two standing tokens scoped to the lake bucket, each lake through `scripts/lake-provision.mjs` under a 30-minute token deleted after it, and each stream's id into the env file. A lake that differs from its declaration stops the run: that is a person's rebuild ([`secrets/README.md`, "Rebuilding a lake table"](https://github.com/substrat-run/substrat/blob/main/secrets/README.md#rebuilding-a-lake-table)). |
| 3. Placeholder scripts | The platform workers bind each other in a cycle, and Cloudflare refuses a binding to a script that does not exist, so each missing worker gets a placeholder that answers 503 until a real deploy replaces it. |
| 4. D1 migrations | Applies the control plane's shipped migrations to this environment's database. |
| 5. Secrets | Generates each random secret no worker holds yet, keeps one that is live on a worker but absent from the file (`--rotate KEY` replaces it on purpose), then pushes the file to the workers with `scripts/secrets.mjs push`. A required value that is neither in the file nor live **stops the run here with the list**: the OIDC clients and the GitHub App, which only a person can obtain. |
| 6. Deploy (`--deploy` only) | Builds, then deploys builder → control plane → egress → router → dashboard → social relay → docs, in the order CI's `deploy-test` job uses. Without `--deploy`, CI deploys on the next merge once the environment is ready. |
| 7. Smoke | Each custom domain, and a probe hostname under the router's wildcard, must answer below 500 over TLS. A placeholder's 503 is reported, not failed, on a run without `--deploy`. |
| 8. GitHub | Publishes the CI variables; see [section 4](#_4-the-github-app-ci-variables-and-what-stays-a-person-s-job). |

The run ends with the list of what it does not manage. On a new environment the first real
run stops at step 5. Sections 3 and 4 supply what it asks for; then run it again.

## 3. Sign-in for the console, dashboard and builder

The console (served by the control plane), the dashboard and the builder are each an OIDC
relying party of **one issuer**, `OIDC_ISSUER`, through
[`@substrat-run/oidc-rp`](/reference/oidc-rp). Each app is its own client at that issuer and
signs its own session cookie. The CLI has no client of its own: `substrat login` is brokered by
the console (`/api/auth/cli` in `apps/control-plane/src/cli-auth.ts`), so it signs in wherever
the console does.

Signing in and being allowed are separate:

- **Console**: the issuer proves an address; the **staff roster** decides. The roster is the
  `staff_actor` table in the control plane's D1 (`apps/control-plane/src/staff-roster.ts`), and it
  counts an address only when the issuer asserts `email_verified: true`
  (`apps/control-plane/src/staff-auth.ts`).
- **Builder**: staff on the same roster, or a member of any team. It no longer reads the
  `builder` entitlement (`apps/builder/src/worker.ts`), so a person first signs in to the
  dashboard, which creates their team.
- **Dashboard**: anyone the issuer authenticates. A first sign-in creates that person's tenant
  and makes them its owner ([dashboard, Auth](/platform/dashboard#auth)).

The order matters, because each step needs the one before it.

### 3.1 Bring up the issuer

**Not automated.** `env-provision.mjs` neither creates nor checks the issuer. It has to answer
before the console can sign anyone in, and the Auth Server is itself an app: it reaches a
platform through `substrat push`, and a listed app's version waits for a staff member to admit
and promote it (`.github/workflows/auth-server-deploy.yml`). So a new environment's issuer runs
somewhere that already works:

- **An Auth Server on an existing platform.** Install it in a team on the production platform
  and bind it a custom hostname from the app's Settings → Domains. This is what
  `auth-test.substrat.net` is.
- **Any other OIDC issuer** (Okta, Entra, Keycloak). Only `OIDC_ISSUER` and the client values
  change; nothing in the code does ([identity](/concepts/identity#the-issuers-bring-your-own-or-use-ours)).

The first environment on an empty account has no platform to install onto, so it starts on an
external issuer. There is no scripted standalone deployment of the Auth Server:
`demos/auth-server/wrangler.jsonc` declares no route, and its `package.json` has no deploy
script.

The Auth Server's first administrator comes from one of two places (`demos/auth-server/src/manifest.ts`):

- `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the install's configuration: seeded as `admin` when the
  issuer initialises; or
- leave both blank and use the **create the first admin** screen, which works only while the
  issuer has no users.

Either way the account is made `admin` and its address is marked verified
(`setupFirstAdmin` in `demos/auth-server/src/auth-do.ts`). Self-service sign-up (`ALLOW_SIGNUP`)
is **off** by default: dashboard users then need an account made by an administrator, or a
federated sign-in enabled at the issuer.

Check it answers: `https://<issuer>/.well-known/openid-configuration`.

### 3.2 Register three clients

In the Auth Server's admin UI, under **Applications**, register one web application per app:

| App | Env file keys | Redirect URI | Post-logout redirect URIs |
|---|---|---|---|
| Console (control plane) | `CP_OIDC_CLIENT_ID`, `CP_OIDC_CLIENT_SECRET` | `https://<console host>/api/auth/callback` | `https://<console host>/` and `https://<console host>/api/auth/logged-out` |
| Dashboard | `DASH_OIDC_CLIENT_ID`, `DASH_OIDC_CLIENT_SECRET` | `https://<dashboard host>/api/auth/callback` | the same two paths on the dashboard host |
| Builder | `BUILDER_OIDC_CLIENT_ID`, `BUILDER_OIDC_CLIENT_SECRET` | `https://<builder host>/api/auth/callback` | the same two paths on the builder host |

Give the dashboard's application a **Back-channel logout address** as well,
`https://<dashboard host>/api/auth/backchannel-logout`. The auth server then tells the dashboard when a
session ends there. Without it, a dashboard session lasts until the person signs out of the dashboard or
it expires, seven days after the sign-in.

The hosts are the ones in [the table above](#domains-and-zones). The test builder has no custom
domain, so its host is its `workers.dev` URL, `substrat-builder-test.<account subdomain>.workers.dev`.
The paths come from `packages/oidc-rp/src/index.ts`: the callback is the request's origin (or
`BASE_URL`, when set) plus `/api/auth/callback`, and an issuer accepts only a
`post_logout_redirect_uri` registered on the client, which is `/` or `LOGGED_OUT_PATH`.

**The token endpoint method must match.** `OIDC_TOKEN_AUTH` says how all three apps present
their client secret: `basic` or `post` (unset is `post`). An issuer refuses the method a client
was not registered with, and the failure is `invalid_client` at the callback. The env template
notes that the Auth Server's admin console registers `basic`. One value serves all three apps,
so register the three clients the same way.

::: warning What the step 5 message lists
When step 5 stops on the missing clients it prints a callback for every custom domain of the
environment. That list includes the social relay's host, which registers no client at the
platform issuer, and in test it omits the builder, whose host is not a custom domain. Use the
table above.
:::

### 3.3 Put the values in the env file

Into `secrets/platform.<env>.env`, by name; the file is gitignored and belongs in the password
manager:

- `OIDC_ISSUER`
- `CP_OIDC_CLIENT_ID`, `CP_OIDC_CLIENT_SECRET`
- `DASH_OIDC_CLIENT_ID`, `DASH_OIDC_CLIENT_SECRET`
- `BUILDER_OIDC_CLIENT_ID`, `BUILDER_OIDC_CLIENT_SECRET`
- `OIDC_TOKEN_AUTH`

The three session signing keys (`CP_SESSION_SECRET`, `DASH_SESSION_SECRET`,
`BUILDER_SESSION_SECRET`) are generated by step 5. An optional second issuer (`OIDC_ALT_*`) is
explained in the template. The file takes no inline comments: a trailing `# …` on a value line
becomes part of the value. Which key reaches which worker, under which name, is the name map in
[`secrets/README.md`](https://github.com/substrat-run/substrat/blob/main/secrets/README.md#the-name-map-why-a-tool-not-wrangler-secret-put).

### 3.4 Run it again

With the GitHub App filled in too ([section 4](#the-github-app)):

```bash
pnpm env:provision --env test --deploy
```

The run pushes the new values and deploys. A secret takes effect on a worker's next deploy
(`secrets/README.md`), so a run without `--deploy` waits for CI's next deploy.

### 3.5 The first staff member

**Manual.** Nobody can grant staff access in the console until somebody is staff, so the first
row goes into the roster's D1 by hand. Grant first, then sign in; the address must be one the
issuer reports as verified.

```sql
INSERT INTO staff_actor (email, actor, name, added_at)
VALUES ('<your address, lowercase>', '<a new ULID>', '<your name>', datetime('now'));
```

Run it against the environment's roster database (`substrat-control-plane-auth` in production,
`substrat-control-plane-auth-test` in test): in the Cloudflare dashboard, Storage & Databases →
D1 → the database → Console, or with `wrangler d1 execute <database> --remote --command "…"`.
Without `--remote`, wrangler runs it against a local database and the environment never sees it.
The `actor` is any new ULID. It names that person in the admin log for good, so it is never
reused or changed (`apps/control-plane/README.md`, "Staff access").

Then sign in at the console. Further staff are added and removed from the console's **Members**
view, which records who granted each one and refuses to revoke the last active member.

Migration `0002_staff_roster.sql` also inserts one row in every database it runs on: the
original operator, bound to the actor the earliest admin-log rows were written under. On an
environment that person should not reach, revoke the row once your own is in place. A revoke is
a tombstone, never a delete: `UPDATE staff_actor SET revoked_at = datetime('now') WHERE email = '…'`.

## 4. The GitHub App, CI variables, and what stays a person's job

### The GitHub App

The dashboard requires a **GitHub App** (not an OAuth App) for repository import, one-click CI
setup and per-PR previews. Step 5 stops without it. Create it under the organisation that should
own it, then fill:

- `GITHUB_APP_ID`, `GITHUB_APP_SLUG`
- `GITHUB_APP_PRIVATE_KEY`: the PKCS#8 PEM, on one line with literal `\n` escapes
- `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`: the App's Client ID and a client secret
  generated on its settings page. Without both, new connections are paused; existing ones are
  untouched
- `GITHUB_APP_WEBHOOK_SECRET`: equal to the App's webhook secret. Optional to the run, but
  without it every per-PR preview webhook is rejected unverified, and no preview appears

The App's settings, in one place:

- **Repository permissions**, each at the level the code needs:
  - Metadata: **Read-only**, which every App holds.
  - Contents: **Read and write**. The dashboard reads a repository's files and branches and
    commits the deploy workflow (`apps/dashboard/src/github.ts`); the control plane mints a write
    token for a connected repository's source (`githubRepositoryAccess` in
    `apps/control-plane/src/worker.ts`).
  - Workflows: **Read and write**, for committing under `.github/workflows`.
  - Secrets: **Read and write**, for the repository secret the deploy workflow reads
    (`setupRepoCi`).
  - Pull requests: **Read and write**. The dashboard writes a preview's comment and labels a pull
    request (`apps/dashboard/src/github.ts`); the control plane lists open pull requests
    (`github-changes.ts`).
  - Checks: **Read and write**. The control plane creates and updates build check runs
    (`github-check-runs.ts`) and reads a head's check runs (`github-changes.ts`).
  - Commit statuses: **Read-only**, for a head's statuses (`github-changes.ts`).
- **Subscribe to events:** Check run, Pull request, Push.
- **Callback URL:** `https://<dashboard host>/api/github/callback`.
- **Request user authorization (OAuth) during installation:** on.
- **Setup URL:** empty.
- **Webhook URL:** `https://<dashboard host>/api/github/webhook`, with the webhook secret above.

An installation approved before a permission was added must be re-approved; the dashboard says so
when GitHub refuses. Two switches, both off by default and independent of each other: the
dashboard's `GITHUB_PUSH_BUILDS` var set to `on` builds on push and re-runs a failed check, and
the builder's `GITHUB_CHECK_RUNS` var set to `on` reports a build to GitHub as check runs.

The social relay's GitHub sign-in is a separate **OAuth App**, under `RELAY_GITHUB_*`, with the
callback `https://<relay host>/github/callback`. Each relay provider is optional.

### CI variables (step 8)

Step 8 publishes, through `scripts/secrets.mjs github`:

- **The account ids the committed configs leave as placeholders**, as repository **variables**
  (D1 ids, KV ids, stream ids). Only keys on that script's allow-list (`GITHUB_VARIABLES`) can be
  published, and never a secret.
- **`CLOUDFLARE_ACCOUNT_ID`**, as a variable.
- **Test only:** the test deploy token as the Actions secret `CLOUDFLARE_API_TOKEN_TEST`, and
  then `TEST_ENV_READY=true`, which switches on CI's `deploy-test` job. It is set last, and only
  once smoke passed and every variable that job needs is present (`CI_DEPLOY_VARIABLES` in the
  script).

### What stays a person's job

The run names these at its end, and none of them is automated:

- **Production's shared deploy secret.** `release.yml` and `docs.yml` deploy production with the
  Actions secret `CLOUDFLARE_API_TOKEN`. The run never sets it; replace it with the minted
  `substrat-prod-deploy` token once a deploy with that token has passed.
- **Inbound mail.** Email Routing on the `MAIL_IN_DOMAIN` subdomain, without touching the apex
  zone's MX: the runbook is "Inbound mail" in
  [`apps/control-plane/README.md`](https://github.com/substrat-run/substrat/blob/main/apps/control-plane/README.md).
- **Store and wire keys.** Not generated by the run: `pnpm store-keys` and `pnpm wire-keys`, with
  their runbooks [`secrets/store-keys.md`](https://github.com/substrat-run/substrat/blob/main/secrets/store-keys.md)
  and [`secrets/wire-keys.md`](https://github.com/substrat-run/substrat/blob/main/secrets/wire-keys.md).
- **The issuer and the first staff member**, sections [3.1](#_3-1-bring-up-the-issuer) and
  [3.5](#_3-5-the-first-staff-member).
- **The SaaS zone's fallback origin.** The feature check reports whether one is set and sets
  none. The router's config describes the fallback origin `cname.<SaaS zone>` as a proxied
  placeholder record, which is also the default target tenants point their CNAME at
  (`CF_SAAS_ROUTING_TARGET`).
- **Lake queries (production).** Production's vars name the lake's bucket, so the query engine is on
  as soon as the control plane has the query token. Run `pnpm lake:smoke` before that
  ([`secrets/README.md`](https://github.com/substrat-run/substrat/blob/main/secrets/README.md#the-tier-2-lake-needs-three-separate-credentials)).
- **The Artifacts namespace**, created by the builder's first repository.
- **Optional values**: the social relay's providers, the builder's model-provider keys, and the
  retention windows, which delete nothing until a person chooses them.

## 5. Smoke and verification

1. **Re-run** `pnpm env:provision --env <env>`. A converged environment prints only `✓` and ends
   with "nothing to change".
2. **Step 7** prints each custom domain and the wildcard probe with its status; every one is
   below 500 once deployed.
3. **`node scripts/secrets.mjs status --env <env>`** compares the secrets live on each worker with
   the file, names only, then probes what the control plane's token may do. Every probe should
   pass, `✓ Containers` included; a permission change can take a few minutes to reach the API.
4. **`node scripts/secrets.mjs check --file secrets/platform.<env>.env`** lists coverage and
   anything the file carries that nothing reads.
5. **The issuer**: its discovery document answers (section 3.1).
6. **The console**: sign in. `https://<console host>/api/auth/session` shows your address. A
   refusal says why: an address the issuer did not verify, or one not on the roster.
7. **The dashboard**: sign in as someone else; their first sign-in creates their tenant.
8. **The CLI**: `substrat login --cp https://<console host>/api`, then `substrat whoami`.
9. **The builder**: sign in as staff.
10. **An app end to end**: push one (the [deploy guide](/guide/deploying)) and open its
    platform hostname under the router's wildcard.
11. **Production only**: `pnpm lake:check` compares each lake with its declaration.

## 6. What it costs

Every figure below is Cloudflare's **list price on the Workers Paid plan, read on 2026-12-06**
from the page linked beside it; "modified" is that page's own date. Allowances are monthly and
per **account**, so every environment on one account shares them. This is a cost basis, not an
invoice: taxes, contracts and Enterprise terms differ. Where a page leaves something unclear,
this page says so rather than guessing.

### Fixed monthly cost

| Item | List price | Notes |
|---|---|---|
| Workers Paid | **$5 a month** minimum, per account | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) (modified 2026-12-03) |
| Workers for Platforms | **$25 a month** | [WfP pricing](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/pricing/) (modified 2026-12-03). Includes 20 M requests, 60 M CPU ms and 1,000 scripts. **Unclear**: the page does not say whether it includes the $5 Workers Paid charge; the feature check treats it as on top of Workers Paid, so count both. |
| Advanced Certificate Manager | **$10 a month**, per zone | the add-ons on [cloudflare.com/plans](https://www.cloudflare.com/plans/) (undated page). One zone needs it, the wildcard's; test and production share it. The [ACM page](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/) (modified 2026-12-04) does not state how many certificate packs a non-Enterprise zone may hold; step 0 reads the zone's quota and prints it. |
| Cloudflare for SaaS | 100 custom hostnames included, then **$0.10 a month each**; at most **50,000** below Enterprise | [Cloudflare for SaaS plans](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/) (modified 2026-08-14). Available on a Free zone plan. |
| Zone plans | Free: **$0**. Pro: $20 a month billed annually, $25 monthly | [cloudflare.com/plans](https://www.cloudflare.com/plans/). Nothing in step 0 requires a paid zone plan. |
| Domain registration | **at cost**, no markup | [Cloudflare Registrar](https://www.cloudflare.com/domains/). The price depends on the registry and the TLD, so it is not given here; two domains today. |

**An environment's fixed floor is about $40 a month** ($5 + $25 + $10) plus its domains. The
pricing pages put the subscriptions on the account and ACM on the zone, so a second
environment on an account and zone that already pay them adds none of the fixed cost, only
usage.

### Usage, per component

| Component | Included a month | Beyond that | What uses it | Source (modified) |
|---|---|---|---|---|
| Workers (the platform's own workers) | 10 M requests, 30 M CPU ms | $0.30 per M requests, $0.02 per M CPU ms; static assets free | control plane, dashboard, builder, social relay; the control plane's `*/15` cron | [Workers](https://developers.cloudflare.com/workers/platform/pricing/) (2026-12-03) |
| Workers for Platforms | 20 M requests, 60 M CPU ms, 1,000 scripts | $0.30 per M requests, $0.02 per M CPU ms, $0.02 per script a month | every routed request: **one** billed request across router → app → egress, CPU across all three | [WfP](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/pricing/) (2026-12-03) |
| Durable Objects (SQLite) | 1 M requests, 400,000 GB-s, 25 B rows read, 50 M rows written, 5 GB-month | $0.15 per M requests (each RPC call and alarm); $12.50 per M GB-s (128 MB billed per object); $0.001 per M rows read; $1.00 per M rows written (each `setAlarm` is one, deletes count); $0.20 per GB-month | the directory, every scope, the builder's agents | [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) (2026-11-13) |
| D1 | 25 B rows read, 50 M written, 5 GB, 100,000 databases | $0.001 per M read, $1.00 per M written, $0.75 per GB-month, $0.10 per database a month | the staff roster; a per-tenant database an app declares | [D1](https://developers.cloudflare.com/d1/platform/pricing/) (2026-10-30) |
| R2 (Standard) | 10 GB-month, 1 M Class A, 10 M Class B | $0.015 per GB-month, $4.50 per M Class A, $0.36 per M Class B; no egress charge; 100,000 buckets, then $0.10 each a month | backups, store releases, review sources, inbound mail, the lake; per-tenant buckets | [R2](https://developers.cloudflare.com/r2/pricing/) (2026-10-30) |
| Workers KV | 10 M reads, 1 M writes, deletes and lists, 1 GB, 1,000 namespaces | $0.50 per M reads, $5.00 per M writes, $0.50 per GB-month, $0.10 per namespace | the routing read model; the router reads it only when its memory misses | [KV](https://developers.cloudflare.com/kv/platform/pricing/) (2026-11-24) |
| Workers Analytics Engine | 10 M data points, 1 M read queries | $0.25 per M data points, $1.00 per M queries. **Not billed yet**, the page says | router (one point per resolved request), egress, connector calls, scope work | [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) (2026-04-23) |
| Workers Logs (Cloudflare Observability) | 50 GB ingested and 10 GB-month stored a billing cycle, shared with traces and container logs | $0.25 per GB ingested, $0.10 per GB-month; seven days' retention. Applies from 2026-12-01 | every worker and app; **logs are never sampled** (below) | [Observability](https://developers.cloudflare.com/observability/pricing/) (2026-11-11) |
| Containers | 25 GiB-hours memory, 375 vCPU-minutes, 200 GB-hours disk; 1 TB egress in North America and Europe | $0.0000025 per GiB-s, $0.000020 per vCPU-s, $0.00000007 per GB-s; egress $0.025 per GB there | the builder's sandbox (`standard-3`, at most 50 instances); job passes | [Containers](https://developers.cloudflare.com/containers/platform/pricing/) (2026-11-13) |
| Workers AI | 10,000 Neurons a day | $0.011 per 1,000 Neurons | the dashboard's AI explanations | [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) (2026-11-18) |
| Email Service | 3,000 sent; receiving unlimited | $0.35 per 1,000 sent | mail the platform sends; inbound mail | [Email Service](https://developers.cloudflare.com/email-service/platform/pricing/) (2026-11-24) |
| Artifacts | 10,000 operations, 1 GB | $0.15 per 1,000 operations, $0.50 per GB-month; billed from 2026-11-19. A per-repository charge is announced and not started | the builder's hosted source | [Artifacts](https://developers.cloudflare.com/artifacts/platform/pricing/) (2026-11-19) |
| Basin Pipelines, production only | ingress free; 50 GB of SQL transforms; 50 GB to sinks | $0.04 per GB transformed (any query counts as a transform); $0.06 per GB to a Parquet or Iceberg sink | the Tier-2 lake streams | [Basin Pipelines](https://developers.cloudflare.com/basin-pipelines/platform/pricing/) (2026-10-01) |
| Basin Catalog, production only | 1 M operations; compaction 10 GB and 1 M objects | $9.00 per M operations; compaction $0.005 per GB and $2.00 per M objects, only where compaction is on | the lake's Iceberg tables, on top of R2 | [Basin Catalog](https://developers.cloudflare.com/basin-catalog/platform/pricing/) (2026-10-01) |
| Basin SQL, production only | 10 GB scanned | $0.0025 per GB scanned, 10 MB minimum a query | the lake query gateway, where the control plane has the query token | [Basin SQL](https://developers.cloudflare.com/basin-sql/platform/pricing/) (2026-10-01) |
| Queues | 1 M operations | $0.40 per M operations | **nothing**: no platform worker binds a queue today | [Queues](https://developers.cloudflare.com/queues/platform/pricing/) (2026-10-30) |

**The builder's sandbox, per running hour**, from the rates above: a `standard-3` instance (2
vCPU, 8 GiB, 16 GB disk) costs about $0.072 for memory and $0.004 for disk, billed on what is
provisioned, plus up to $0.144 of CPU, billed on what it uses: at most about **$0.22 an hour**
beyond the included allowance, which covers about three hours of its memory a month. It scales
to zero between builds. Model calls are billed by their providers, not by Cloudflare.

**Logs are never sampled.** The platform keeps Workers Logs at 100% by owner decision: the
upload sets a sampling rate for traces only (`packages/control-plane-api/src/wfp.ts`), and
"if volume ever needs reducing, trim what our own code writes; never head-sample logs"
([observability, 4.10](https://github.com/substrat-run/substrat/blob/main/docs/architecture/observability.md)).
So log volume grows with requests, one for one. The repo records no figure for bytes per
request; the daily cost rollup measures it per app when `OBSERVABILITY_VOLUME_ROLLUP` is on.

### An idle environment

A test-like environment with almost no traffic pays the fixed floor, **about $40 a month plus
domains at list price**, and then whatever usage it causes with nobody using it. Most of that
usage is small: the `*/15` cron is 2,880 invocations a month, and the builder's sandbox does not
run between builds.

The part that is not small is the scheduled pass, which walks every scope each quarter hour and
writes rows as it goes, so it grows with scopes, not with traffic. Measured on production
([tenant-scale RFC](https://github.com/substrat-run/substrat/blob/main/docs/rfc/tenant-scale.md), §1,
at about 311 scopes): the directory wrote 3.6 M rows on 2026-11-24, and the control plane's own
Cloudflare cost was $34.39 from 2026-11-01 to 11-20, about $52 a month, 96% of it rows written.
A test environment with a handful of scopes writes a fraction of that, but the repo records no
measured figure for it. Because allowances are per account, an environment sharing an account
with production is billed at the margin, above what production already used. The console's cost
view (below) reads the real figure per script.

::: info Target architecture
This section describes what runs today. Recurring work is to start from the owning object's own
alarm in place of a pass over every scope, so that a tenant at rest costs storage only
([what is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#10-the-platforms-own-data-at-scale)).
:::

### What scales per tenant

- **An idle tenant today**: about **$0.38 a month** at list price, nearly all of it rows the
  directory writes for it whether or not anyone uses it (tenant-scale RFC §5.6, prices read
  2026-11-25). The target is about **$0.00005 a month**, storage only
  ([D-79](https://github.com/substrat-run/substrat/blob/main/docs/decisions/D-079-a-tenant-at-rest-costs-storage-only-and-every-platform-change-is-held-to-that.md), awaiting ratification).
- **Stored data**: Durable Object storage at $0.20 per GB-month for each scope's data, plus any
  per-tenant D1 database or R2 bucket an app declares, free up to 100,000 of each on the
  account and $0.10 a month each beyond.
- **A custom domain**: $0.10 a month above the first 100 on the account, and at most 50,000.
- **Active tenants, measured**: the four with live traffic in November 2026 cost about $1.90,
  $2.80, $4.10 and $44 a month at list price, preview forks excluded (RFC §5.6). Preview forks
  are a separate and larger cost, tracked in
  [#3316](https://github.com/substrat-run/substrat/issues/3316).
- **Apps, not tenants, add scripts**: each app version is a script in the dispatch
  namespace, $0.02 a month beyond 1,000.

### What scales per request

A request to a tenant's hostname costs, beyond the allowances: one Workers for Platforms request
($0.30 per million) for the whole router → app → egress chain, the CPU of all three ($0.02
per million ms), the scope's Durable Object (a request at $0.15 per million, its duration, and
the rows it writes at $1.00 per million), a KV read ($0.50 per million) only when the router's
memory misses the route, one Analytics Engine data point, and its log lines. Modelled in the RFC
(§5.6) for 2,500 requests a day at about 12 ms of CPU each, that is **about $0.35 to $0.50 a
month before logs**. Rows written dominate, and real tenants write more per request than the
model assumes.

### Where to read the measured cost

The platform measures what it is billed: the daily cost rollup
([#3316](https://github.com/substrat-run/substrat/issues/3316)), on where the control plane's
`CLOUDFLARE_COST_ROLLUP` var is `on`, attributes Cloudflare's billed usage per day, script and
scope. Staff read each tenant's cost in the console; a team reads its own on the dashboard's
[Billing page](/platform/dashboard#billing). Cloudflare's own Billable Usage page is the invoice.
