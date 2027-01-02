# Platform secrets

One flat env file per environment → every platform worker's secrets, dev and prod.
Keep the filled files in a password manager; only the `.example` templates are committed
(`secrets/*.env` is gitignored).

Bringing up a whole new environment — the Cloudflare products and domains it needs, the
bootstrap token, sign-in through the Auth Server, the GitHub App, what stays manual, and what it
costs to run — is one guide: [Setting up a new Substrat environment](../apps/docs/platform/new-environment.md)
([published](https://substrat.net/platform/new-environment)). This file stays the reference for
the env files and `scripts/secrets.mjs`.

## Workers covered

| Worker | Dir | Deployed name (prod / test) |
|---|---|---|
| control-plane | `apps/control-plane` | `substrat-control-plane` / `…-test` |
| builder | `apps/builder` | `substrat-builder` / `…-test` |
| dashboard | `apps/dashboard` | `substrat-dashboard` / `…-test` |
| router | `apps/router` | `substrat-router` / `…-test` |
| social-relay | `apps/social-relay` | `substrat-social-relay` / `…-test` |

`apps/docs` is a static Pages site (no secrets). Demo verticals keep their own `.dev.vars`
— out of scope here. (Every demo vertical is OIDC-only and runs no credential store at
all; `demos/auth-server`, the issuer, is the one workspace member that still runs Better
Auth.)

## Connector credentials are a different file, on purpose

`secrets/connectors.env` (template: `connectors.env.example`) holds the provider
credentials the connectors' **live test suites** use — Fortnox, Scrive, and whatever comes
next — one file, keyed `<PROVIDER>_*`. It replaces a `.dev.vars` per connector, which does
not scale past two.

**`scripts/secrets.mjs` does not read it and never pushes it, and that separation is the
point.** Everything in `platform.<env>.env` is uploaded to the deployed workers by `push`.
A provider credential must not go there: in production its home is a **sealed connection**
in the directory, opened per (tenant, vertical, provider), which is what keeps a leaked
token to one tenant's one integration instead of the fleet. A provider credential sitting
in a worker's ambient env is the hole [#862](https://github.com/substrat-run/substrat/issues/862)
closed.

So these values do one job: point a local test at a provider's **sandbox**. Fortnox creates
up to 30 test databases; Scrive has a testbed. Each live suite skips when its keys are
absent, so CI stays offline without it.

```bash
cp secrets/connectors.env.example secrets/connectors.env
$EDITOR secrets/connectors.env          # paste the Fortnox portal pair
pnpm fortnox:connect                    # one-time service consent → prints FORTNOX_TENANT_ID
```

Each connector's own `.dev.vars` still works and is overridden by this file, so an existing
checkout keeps running until it is migrated. A `<PROVIDER>_` variable in the environment
beats both — `FORTNOX_CLIENT_ID=… pnpm --filter @substrat-run/connector-fortnox test` runs
the live suite with no file at all, which is how a job holding the credential in a secret
store reaches it.

## Quick start (prod)

```bash
cp secrets/platform.prod.env.example secrets/platform.prod.env
node scripts/secrets.mjs generate              # fill the random shared secrets
$EDITOR secrets/platform.prod.env              # paste OIDC / Cloudflare / GitHub App values
node scripts/secrets.mjs check                 # confirm coverage (names only, no values)
node scripts/secrets.mjs push --env prod       # workers via `wrangler secret bulk`
```

Then **redeploy** the affected workers — a secret takes effect on the next deploy:

```bash
pnpm --filter @substrat-run/control-plane cf:deploy
pnpm --filter @substrat-run/dashboard cf:deploy
pnpm --filter @substrat-run/router cf:deploy
```

Store `secrets/platform.prod.env` in the password manager afterwards. To recover an
account, restore the file and re-run `push` — no per-secret clicking.

## Dev

```bash
cp secrets/platform.dev.env.example secrets/platform.dev.env
node scripts/secrets.mjs generate --file secrets/platform.dev.env
node scripts/secrets.mjs dev                   # writes each worker's .dev.vars
```

`wrangler dev` and the dev servers load `.dev.vars` automatically. Dev values are
throwaway — never reuse a prod secret locally.

## Commands

| Command | What |
|---|---|
| `secrets.mjs check` | Print the worker→secret map, the store-only keys, and anything the file carries that nothing reads. No values. |
| `secrets.mjs push --env prod\|test` | Upload the file's secrets to each deployed worker. It leaves the app scripts alone and says so; `--verticals` runs the next row too. Also `pnpm secrets:platform`. |
| `secrets.mjs status --env prod\|test` | Which secrets are live on each worker against the file, then read-only probes of what `CF_API_TOKEN` may do. A probe the API refuses names the missing permission and exits non-zero; today that means **Account → Containers → Edit** (D-85). |
| `secrets.mjs verticals --env prod\|test` | Write `PLATFORM_SECRET`/`ROUTER_SECRET` onto **every** app script, over the values an app holds of its own. Only for a rotation of that pair. |
| `secrets.mjs dev` | Write `apps/*/.dev.vars` from the dev file. |
| `secrets.mjs generate` | Fill blank *generatable* random secrets in the file. |
| `secrets.mjs github` | Publish the allow-listed account **ids** to the repo's Actions **variables**. Never secrets. |
| `pnpm store-keys generate\|doctor\|rotate` | The scope-store envelope keys: make one, check the set, walk a rotation. Never edits the file. See [store-keys.md](./store-keys.md). |
| `switch.mjs --env prod\|test [NAME=value]` | Show the switches kept in the control plane's one `SWITCHES` secret, or change one of them. See [below](#the-switch-line). |
| flags | `--file <path>` · `--only control-plane\|builder\|dashboard\|router\|social-relay` · `--dry-run` · `--verticals` |

Root aliases: `pnpm secrets:check`, `pnpm secrets:push`, `pnpm secrets:dev`.

## The switch line

A Worker may have 128 variables and secrets together, so the control plane's newer switches share one secret, `SWITCHES`, one `NAME=value` a row. Which names it may hold, and which stay settings of
their own, is `apps/control-plane/src/switch-line.ts`. A setting of the same name always wins over the line.

```sh
node scripts/switch.mjs --env test                           # what is in force, and from where
node scripts/switch.mjs --env test BROKER_FACETS=acme/todo   # change one; the others stay
node scripts/switch.mjs --env test --unset BROKER_FACETS     # take one out of the line
```

`--clean` puts the line again with only the switches the running release reads. Any other change is refused while
the line holds more than those: a name no release reads, a name given twice (read as unset) or a row that is not
`NAME=value`. Their values are never shown, since one may be a credential pasted by mistake, so `--clean` has no undo. **Not after a step back to an older
release**: a switch of the newer one is a name the older one does not know, and `--clean` would lose it. Left
alone, it is read again when the newer release is back.

It needs two sign-ins: `wrangler login`, and a staff `substrat login --cp` for that environment, because the
line in force is read from the control plane. It shows the change, asks, and prints the command that undoes it.

**Rolling the control plane back is not that undo.** A release from before the line reads every switch in it as
unset, all at once. To keep one on across such a rollback, set it as a setting of its own first.

- **One person at a time.** After a put, the version before can still answer for some seconds, so the check that
  nobody changed the line meanwhile does not see a change made moments ago.
- **Never `wrangler secret put SWITCHES` by hand.** That replaces the whole line: every switch left out of it
  reads as unset at once.
- `secrets.mjs` neither pushes nor lists it, so a file's old value never lands over the line in force.

## The name map (why a tool, not `wrangler secret put`)

Several secrets are the **same value under different binding names on different workers**.
The env file holds one canonical key; the tool sets it under each worker's own name.

| Env file key | control-plane | dashboard | router |
|---|---|---|---|
| `SERVICE_TOKEN` | `SERVICE_TOKEN` | `CP_SERVICE_TOKEN` | — |
| `PLATFORM_SECRET` | `PLATFORM_SECRET` | `PLATFORM_SECRET` | `PLATFORM_SECRET` |
| `ROUTER_SECRET` | `ROUTER_SECRET` | — | `ROUTER_SECRET` |
| `CONNECT_STATE_KEY` | `CONNECT_STATE_KEY` | `CONNECT_STATE_KEY` | — |
| `OIDC_ISSUER` | `OIDC_ISSUER` | `OIDC_ISSUER` | — |
| `CP_OIDC_CLIENT_ID` / `_SECRET` | `OIDC_CLIENT_ID` / `_SECRET` | — | — |
| `DASH_OIDC_CLIENT_ID` / `_SECRET` | — | `OIDC_CLIENT_ID` / `_SECRET` | — |
| `CP_SESSION_SECRET` | `SESSION_SECRET` | — | — |
| `DASH_SESSION_SECRET` | — | `SESSION_SECRET` | — |
| `CP_PUSH_TOKEN_SECRET` | `PUSH_TOKEN_SECRET` | — | — |
| `CP_TENANT_TOKEN_SECRET` | `TENANT_TOKEN_SECRET` | — | — |
| `CF_API_TOKEN` | `CF_API_TOKEN` | — | — |
| `CF_ACCOUNT_ID` | `CF_ACCOUNT_ID` | — | — |
| `CF_SAAS_ZONE_ID` | `CF_SAAS_ZONE_ID` | — | — |
| `SECRET_BOX_KEY` | — | `SECRET_BOX_KEY` | — |
| `GITHUB_APP_ID` / `_SLUG` / `_PRIVATE_KEY` | — | same names | — |
| `GITHUB_APP_CLIENT_ID` / `_CLIENT_SECRET` | — | same names | — |
| `R2_LAKE_SQL_TOKEN` | `R2_SQL_TOKEN` | — | — |
| `STORE_PLATFORM_KEY` | `STORE_PLATFORM_KEY` | — | — |
| `STORE_CALLER_KEY` | — | — | `STORE_CALLER_KEY` |
| `STORE_CALLER_PUBLIC_KEYS` / `STORE_PLATFORM_PUBLIC_KEYS` | same names | — | — |
| `WIRE_PLATFORM_KEY` | `WIRE_PLATFORM_KEY` | — | — |
| `WIRE_ROUTER_KEY` | — | — | `WIRE_ROUTER_KEY` |
| `WIRE_ROUTER_PUBLIC_KEYS` / `WIRE_PLATFORM_PUBLIC_KEYS` | same names | — | — |
| `WIRE_PLATFORM_SIGN` | `WIRE_SIGN` | — | — |
| `WIRE_ROUTER_SIGN` | — | — | `WIRE_SIGN` |

The social relay (`id.substrat.net`, #1544) takes one OAuth client per upstream, under
`RELAY_GOOGLE_*`, `RELAY_GITHUB_*` and `RELAY_APPLE_*` in the file and the unprefixed names
(`GITHUB_CLIENT_ID`, …) on the worker. Each provider is optional: one with blank keys
answers 404 everywhere, discovery included. The GitHub one is an **OAuth App** with
callback `https://id.substrat.net/github/callback`, never the GitHub App above.

The four `STORE_*` keys sign and verify the scope-store envelope (K-52). Each private key
lives on its signer alone; the two public lists are not secret and live on the control
plane, which writes them into every store script it uploads. `generate` does not fill them,
since a random token is not a key: [store-keys.md](./store-keys.md) is their runbook, and
`pnpm lint:secrets-coverage` holds these rows, both templates and the manifest to one
inventory (`STORE_KEY_AUDIENCES` in `scripts/secrets.mjs`).

The four `WIRE_*` keys sign and verify the wire envelope ([RFC wire-signing](../docs/rfc/wire-signing.md),
K-58): the router signs issuer `router`, the control plane issuer `platform`, each with its own
pair, never the store key. The two public lists are not secret and live on the control plane;
each carries the key in use and a standby whose private half is held offline. `WIRE_ROUTER_SIGN`
and `WIRE_PLATFORM_SIGN` are each signer's `sign` flag, off unless set to `on`; once `on` has been
pushed, turning one off takes an explicit `off` (a blank line is skipped by `push`, which deletes
nothing). Every upload the control plane makes gives its deployment the two lists, once both are set.
[wire-keys.md](./wire-keys.md) is their runbook, and the same check holds them to
`WIRE_KEY_ISSUERS` in `scripts/secrets.mjs`.

`PLATFORM_SECRET` and `ROUTER_SECRET` are also injected into every pushed vertical by
the control plane's WfP uploader — verticals need no secret setup of their own, but the
control plane must hold the values (hence they're set here).

`CONNECT_STATE_KEY` is the key a provider consent round's state is signed with (the control
plane) and verified with (the dashboard): in-session rounds, a scope's own rounds and mailed
connect links alike. Set it on both workers, to the same value, before deploying a release
that reads it; it is generatable (`generate --keys CONNECT_STATE_KEY`). It must be its own
value: both workers refuse one equal to another secret they hold, or shorter than 32
characters, and the dashboard reads its `PLATFORM_SECRET` only to make that comparison
(unbound, it recognises no consent round). `check` and `push` refuse a key equal to any other
value in the file.
Unset or refused, consent rounds answer "not configured" (503) and nothing else changes. It
is never given to a pushed vertical: the uploader refuses to inject it and the deploy check
refuses a vertical declaring a binding of that name. Rotating it ends every round in
flight, mailed links included; a link's sender mints a new one.

Optional keys (`CF_SAAS_ROUTING_TARGET`, `CF_SAAS_SSL_METHOD`, `PLATFORM_BASE_DOMAINS`,
`SECRET_BOX_KEY_ID`, `EMAIL_FROM`) are normally wrangler.jsonc `vars`; set
them in the file only to override, and they'll be pushed as secrets that shadow the var.

## A whole environment from one token

`scripts/env-provision.mjs` (`pnpm env:provision --env test`) sets up an environment from a
single Cloudflare token whose only permission is **Account API Tokens: Edit**, read from
`CLOUDFLARE_BOOTSTRAP_TOKEN` or `secrets/bootstrap.env`. It is idempotent: every step reads
first and prints ✓ or →, and `--dry-run` changes nothing.

It mints `substrat-<env>-deploy` (`CF_DEPLOY_TOKEN`: deploys, migrations, provisioning, CI) and
`substrat-<env>-control-plane` (`CF_API_TOKEN`), creates what each app's `wrangler.jsonc`
binds for that env (D1, R2, dispatch namespace, the wildcard route's DNS and certificate,
placeholder scripts for the first deploy), and for prod the Tier-2 lakes the control plane binds
(see below), applies the D1 migrations, fills and pushes this file, and publishes the CI variables (through `secrets.mjs github`) plus the test deploy token
as `CLOUDFLARE_API_TOKEN_TEST`. For prod it leaves the shared `CLOUDFLARE_API_TOKEN` secret,
which every release deploys with, for a person to replace. `--deploy` also builds and deploys
every worker. A dry run skips the features check, which mints a short-lived probe token;
`--check-features` runs it on its own.

`CF_API_TOKEN` carries Workers Scripts, D1, R2 and Containers write on the account, Account
Analytics Read, Workers Observability Write, and SSL and Certificates on the SaaS zone. A token made
by hand needs the same set. **Account → Containers → Edit** is the one most often missing (D-85,
#3814): every push of a vertical with a container-placed job creates the pass box's container
application, and lists the applications on a conflict, with this token. Without the permission that
push fails with `creating the container application failed (403)`. To grant it with no dashboard
clicks, re-run `pnpm env:provision --env <env>` (prod: `--confirm-prod`). It finds the token by name
and updates its policies in place, without rolling its value. Then
`node scripts/secrets.mjs status --env <env>` should print `✓ Containers`. A permission change can
take a few minutes to reach the API.

**The lakes, for prod.** Every lake the control plane's prod deploy binds
(`apps/control-plane/wrangler.deploy.json`, declared in `scripts/lake/lakes.mjs`) is provisioned
in the same run. It mints the lake's two standing tokens scoped to the lake's bucket —
`substrat-prod-lake-catalog` (`R2_LAKE_CATALOG_TOKEN`, which each sink keeps) and
`substrat-prod-lake-sql` (`R2_LAKE_SQL_TOKEN`, read-only, pushed to the control plane) — then runs
`scripts/lake-provision.mjs` for each lake under a 30-minute token minted for that step and deleted
after it, and writes each stream's id (`CF_PIPELINE_*_STREAM_ID`) into this file, which the deploy
and `secrets.mjs github` read. A lake that differs from its declaration stops the run: that is a
person's [rebuild](#rebuilding-a-lake-table). A test env gets no lake: its deploy binds no stream.

**Only the lake's read token.** A reader of the lake (`pnpm lake:smoke`, the seal census's
queries, #3464) needs `R2_LAKE_SQL_TOKEN` and nothing else, so
`node scripts/env-provision.mjs --env prod --confirm-prod --only-lake-read [--dry-run]` mints
`substrat-prod-lake-sql` alone (Workers R2 SQL Read, Workers R2 Data Catalog Read and Workers R2
Storage Bucket Item Read, on the lake's bucket) into `secrets/platform.prod.env`, and stops. It
mints no deploy token, probes no feature, pushes nothing and writes no other key. The catalog
token is not part of it, because it writes. A `substrat-prod-lake-sql` that already exists is
reported and left alone: never updated, never rolled. If the file lacks its value, the run stops
and says so.

**Any one token.** `--only-token <name>` is the same narrow mode for any token the full run
converges: `deploy`, `control-plane`, `lake-catalog` or `lake-sql` (`--only-lake-read` is
`--only-token lake-sql`). It mints that token into the env file and nothing else; one that
exists is reported and left alone. `control-plane` reads `CF_SAAS_ZONE_ID` from the file.

**Prod's deploy token is adopted, not minted.** When no token is named `substrat-prod-deploy`
but `CF_DEPLOY_TOKEN` in the file verifies — as an account-owned or as a user-owned token, since
Cloudflare verifies each only under its owner's endpoint — the value is kept and nothing is
minted. Creating `substrat-prod-deploy` makes a broad token (Workers, R2, D1, KV, Pages,
Containers and Pipelines write; DNS, certificates and routes on every zone), so it needs
`--mint-deploy-token`. Without that flag, a run whose file holds no working value stops before the
features check and changes nothing, and a dry run says a real run would stop there.

A token value it cannot find in the file is **rolled**, because Cloudflare never returns one.
A generatable secret blank in the file but live on a worker is **kept**, never regenerated,
because rotating a box key orphans what it sealed (`--rotate KEY` does it deliberately). What
only a person can supply (the OIDC clients, the GitHub App) stops the run with the list.

## Store-only keys (in the file, never pushed)

`push` uploads only what the manifest maps, each key to the worker(s) among the four
(control plane, builder, dashboard, router) that name it — a key in `platform.<env>.env`
that no worker maps goes nowhere. A credential whose home is some *other* service's config
therefore needs saying so out loud, not because it might be pushed but because the
alternative is a key that sits in the file doing nothing and looks exactly like a typo.
`STORE_ONLY` in `scripts/secrets.mjs` names them and `check` prints them under their own
heading; `push` excludes them by construction, since it only ever walks the manifest.

| Key | Where it actually lives |
|---|---|
| `R2_LAKE_CATALOG_TOKEN` | the sink's own config, written once by `scripts/lake-provision.mjs`; minted by `env-provision.mjs` |
| `R2_LAKE_SEND_TOKEN` | nowhere by default — only a non-Workers sender needs it |
| `CF_DEPLOY_TOKEN` | the deploy token `env-provision.mjs` mints; CI holds it as an Actions secret |

They are recorded here anyway because **Cloudflare never gives a token back**: the same
reason `generate` writes new values into the file before pushing them. A token that exists
only inside a pipeline's config is one you cannot restore an account from.

`check` also now lists any key the file carries that neither a worker nor `STORE_ONLY`
names. That is reported, not fatal — but a misspelled canonical key used to be completely
silent, which is how a "configured" secret can turn out never to have been pushed.

## The Tier-2 lake needs three separate credentials

The Iceberg tier (D-5, `kernel-design` §5.3) is the one place where three
similar-sounding Cloudflare tokens are genuinely not interchangeable, so the prod template
spells each out. The short version:

| Credential | Permission | Who holds it |
|---|---|---|
| catalog | R2 **Admin Read & Write**, scoped to the lake bucket | Cloudflare Pipelines, in the pipeline config |
| query | **Workers R2 SQL Read** + **Data Catalog Read** + **Storage Bucket Item Read**, same bucket | control-plane, as `R2_SQL_TOKEN` |
| send | **Workers Pipeline Send** | only a sender outside Workers |

Two traps worth knowing before debugging one:

- **Object Read & Write does not work for the catalog.** That permission is
  S3-API-only, so a pipeline holding one is created successfully and then fails at its
  first catalog commit — a setup that looks complete and a failure that arrives later.
- **Catalog-vended R2 credentials inherit the token's storage permission.** A token with
  read-only catalog access but read-write storage access can still write objects. So the
  reader's three groups are all read groups, on both halves (`LAKE_TOKENS` in
  `scripts/env-provision.mjs`, which mints it).

**Lake queries: on where the query token is.** The control plane builds its R2 SQL client when it
has the token and its `LAKE_BUCKET` var, and prod's `apps/control-plane/wrangler.jsonc` sets that
var. So any `push` that carries the token switches the reads on, at once, and there is no later step
to stop at. Run the client against the real lake before the token first reaches a control plane, and
again before replacing it with one of another shape:

```bash
pnpm --filter @substrat-run/control-plane-api build
pnpm lake:smoke                # the event, trace and directory queries the control plane compiles, matching no row
pnpm lake:smoke --sample       # also one event, and the newest row of each directory data set, decoded (counts and types only)
pnpm lake:smoke --trace-id     # also the read by trace id, once the events table has that column
```

The engine has three readers: the events reads of staff and of a team's owners and admins
(`GET /tenants/:id/lake/events`, 501 without the engine), the trace read's lake half, and the
directory's history reads (K-70), which read nothing from the lake until `DIRECTORY_LAKE_READS` is
`compare` or `on`. To switch all of them off at once, delete the token from the control plane;
removing the var does the same at the next release. A failing check names R2 SQL's own error: a permission missing from
the token, a query shape it does not accept, or a table with nothing in it yet.

`scripts/lake-provision.mjs` is where the lake's shape is declared — bucket, namespace,
table, compression, rolling policy, and the pipeline SQL. It speaks to the Pipelines and
R2 account API directly rather than through wrangler, as **your `wrangler login`** (see
[Rebuilding a lake table](#rebuilding-a-lake-table) for why no token is stored for it), and
reads `R2_LAKE_CATALOG_TOKEN` out of this file: the catalog token goes into the sink's request
body over TLS, so it reaches neither shell history nor any process's argv (wrangler's only
transport for it is `--catalog-token <value>`, which is a child process's command line for
as long as it runs — redacting the log does not take it out of `ps`). `pnpm lake:check`
dry-runs it against the account: every existing stream, sink and pipeline is fetched and
**compared field by field with the declaration** — schema fields, HTTP auth, format,
compression, rolling policy, namespace, table, SQL — and the run exits non-zero on a
mismatch. `pnpm lake:provision --apply` creates what is missing; without `--apply` it prints
the same plan and changes nothing, and a flag the script does not know is refused. Neither changes anything that
already exists, because Cloudflare has no update for a stream's schema or a sink's rolling
policy, and a delete-and-recreate would orphan the Iceberg table the sink is committing
to — drift is reported for a human, since resolving it is never mechanical. The stream
schema itself is generated from the outbox DDL (`pnpm lint:lake-schema`), so a column the
kernel adds reaches the declaration or CI is red.

The shipper itself needs **no credential**: it runs in a platform worker and reaches the
stream through a `[[pipelines]]` binding. Prefer that over the HTTP endpoint wherever the
sender is a Worker — a binding cannot leak, expire, or be rotated out from under you.

The Access Key ID and Secret Access Key that R2 hands you alongside a token are for the
S3-compatible API, which nothing on this path uses. Don't record them: the Secret Access
Key is the SHA-256 of the token value, so they carry nothing the token doesn't.

## Account ids the wrangler configs do not name

`apps/*/wrangler.jsonc` are committed in a **public, forkable** repo, and two kinds of
value sit in their bindings. A **name** — `substrat-verticals`, `substrat-scope-backups` —
is portable: a fork keeping it creates its own resource under that name and works. An
**opaque id** is not. A `database_id` or a pipelines `stream` addresses exactly one
account, so a fork inherits a config pointing at somebody else's resources.

So the ids live here instead, and `tools/wrangler-config.mjs` substitutes them at deploy:

| Key | What |
|---|---|
| `CF_D1_AUTH_DB_ID` | the staff roster D1 (control-plane + builder) |
| `CF_D1_AUTH_DB_ID_TEST` | the same, for the `test` env |
| `CF_PIPELINE_OUTBOX_STREAM_ID` | the Tier-2 outbox stream (#1334) |
| `CF_PIPELINE_DIRECTORY_STREAM_ID` | the directory lake stream (K-70), `pnpm lake:provision --lake directory` |
| `CF_KV_DASHBOARD_ROUTES_ID` | the dashboard's own directory's read model namespace, `substrat-dashboard-routes` (K-68; never the router's) |
| `CF_KV_DASHBOARD_ROUTES_ID_TEST` | the same, for the `test` env (`substrat-dashboard-routes-test`) |

`node scripts/secrets.mjs github` publishes them (`--dry-run` to see what would change).
It compares before writing, so a re-run reports `unchanged` rather than pushing blind — a
variable is readable back, which is exactly what makes that possible and what a secret
could not offer. `GITHUB_VARIABLES` in that script is an explicit allow-list, and that is
the safety property: the same file pushes credentials to every production worker, so a
subcommand that also writes the repository's CI configuration must be unable to carry one
across. Anything not named there is refused by construction.

Values resolve from `process.env` first, then this file. That order is what lets one tool
serve both paths: CI holds them as GitHub Actions **variables** (`vars.CF_D1_AUTH_DB_ID`,
beside the `vars.CLOUDFLARE_ACCOUNT_ID` already there — they are identifiers, not
credentials, and masking them would only make a failed deploy harder to read), while a
local `cf:deploy` reads this file. The generator refuses to emit a config with an
unresolved placeholder, because a `${…}` reaching `wrangler deploy` is not an error
wrangler can explain: `database_id` would simply be a string matching no database.

`pnpm lint:wrangler-config` is the gate, and it judges **shape, not a list**: anything
looking like a UUID or a 32-hex id in a committed config fails, so pasting a *new* id back
in is caught too. Comments are exempt — prose explaining how to create a resource may
legitimately quote one.

**The stream id changes on every `pnpm lake:provision --recreate --apply`**, and a stale value
means the control plane ships events nowhere until it is redeployed. Nothing currently
compares this file against the live account; that is the gap to close before the lake is
load-bearing.

### Deploy-only bindings

`apps/control-plane/wrangler.deploy.json` holds bindings that must not appear in the
committed config at all, spliced in at the `@deploy-only-bindings` marker. Today that is
the Tier-2 `pipelines` binding: `wrangler.jsonc` is also what the workers vitest pool
parses, and the catalog pins that pool's wrangler to 4.44 — which predates the
`pipelines[].stream` shape and rejects the whole config on sight. Moving past the pin
needs the vitest 4 migration, tracked on its own.

It is not only a workaround. A test plane must not hold the Tier-2 stream either: writing
into the lake that answers audit is precisely what a test deploy should not be able to do.

## Rebuilding a lake table

`scripts/lake-provision.mjs` stores no Cloudflare token of its own: run by hand, it acts as **your
`wrangler login`**, fetched with `wrangler auth token`; run by `env-provision.mjs`, as a 30-minute
token that run mints and deletes. Provisioning and recreating the lake
are rare, deliberate, human acts that can delete the audit lake, so a stored token with those
rights is a standing capability used a handful of times ever — and `CF_API_TOKEN` is worse,
since it lives inside the running control plane, which never needs them. A login expires on
its own and puts a person in Cloudflare's audit log. It also means the script does not run in
CI, on purpose. Each run prints `As:` first: an exported `CLOUDFLARE_API_TOKEN` silently
overrides your login, and that is the one to `unset`. A `CLOUDFLARE_API_KEY` +
`CLOUDFLARE_EMAIL` pair overrides it too, and the script refuses to run as one — a global
API key carries every permission its user holds.

A Pipelines stream cannot change its schema in place and a sink refuses to write to an
existing table, so **adding a lake column means dropping the table**. Dropping it does not
clear the `drained_at` stamps in the outboxes, which means every event already shipped is
history the drain will never offer again. `pnpm lake:redrain` is the other half: it reopens
rows stamped before an instant you name, across every active scope, and the ordinary drain
ships them into the new table. The whole sequence, one command at a time:

```bash
pnpm lake:provision --recreate --discard-history=<account>/<bucket>/<namespace>.<table>          # the plan
pnpm lake:provision --recreate --discard-history=<account>/<bucket>/<namespace>.<table> --apply
# set CF_PIPELINE_OUTBOX_STREAM_ID to the id it prints
node scripts/secrets.mjs github
pnpm --filter @substrat-run/control-plane cf:deploy        # note when it FINISHES
pnpm lake:redrain --drained-before=<that instant>
pnpm lake:redrain --dry-run --expect-none --drained-before=<when the new stream was created>
```

**The last two lines are part of the recreate, not a follow-up.** The table is empty until the refill,
everything else about such a lake looks healthy, and an outbox deletes an event 90 days after it was first
shipped. The check exits 1 while any scope holds an event the new table never got, and 2 when none was found
but a deployment could not be asked. `pnpm lake:check` prints it with the live stream's own date.

The instant is the **deploy**: earlier leaves holes, later re-sends a few rows the new table
already has, so pick later when unsure. Anything from the teardown onwards is equally safe —
the drain ships before it stamps and the sink throws while the stream is gone, so nothing in
the window between teardown and deploy is ever stamped (#1546 corrected the scripts, which
used to say the old plane kept stamping into a stream that no longer existed). Add
`--dry-run` to count what the run would reopen, per scope, reopening nothing (#1545). It only
works while the outboxes still hold the rows: 90 days from when each was shipped (`OUTBOX_RETENTION_DAYS`).

## Rotation caveats

- **`SECRET_BOX_KEY`** seals stored connection credentials at rest. Replacing it orphans
  every sealed credential (recovery = reconnect each provider), and the control plane's also
  ends every webhook address handed out to an app's own connector. Set once, back up, and
  leave out of any rotation. The `webCryptoSecretBox` a worker deploys holds ONE key and
  `open()` throws on a keyId mismatch; real rotation needs a keyring box plus a re-seal
  sweep, and the keyId field is ready while the implementation is not.
- **`SESSION_SECRET`** (either) signs cookies — rotating signs everyone out.
- **The lake tokens** rotate independently, and only one of them rotates at all today.
  Replacing `R2_LAKE_SQL_TOKEN` interrupts lake queries until the next `push` + deploy,
  nothing worse. **`R2_LAKE_CATALOG_TOKEN` cannot be rotated on a lake that holds data.**
  The token lives in the sink's config, Cloudflare has no update for a sink, and
  `lake:provision --recreate` — the only path that writes a new sink — refuses once the
  table has a snapshot, because it drops the table on the way. So the token the sink was
  created with must **stay valid** for as long as that sink exists: revoking it does not
  fail the next `lake:check` (the token is write-only and cannot be compared), it fails
  the next roll, and the outbox stops reaching the lake with nothing red to say so. The
  table-preserving migration — a second sink on a new token committing to a new table, a
  pipeline pointed at it, and a hand-cutover of the query side — is not written yet; until
  it is, treat the catalog token like `SECRET_BOX_KEY`: set once, backed up, left out of
  any rotation.
- Rotating **`PLATFORM_SECRET` / `ROUTER_SECRET`** is a TWO-step move: the platform workers, then
  every app script that holds the pair, which got it as a binding at its deploy (`wfp.ts`
  `injectSecrets`). Until the second step every such app rejects the router's node assertion (users
  locked out) and the control plane's `/internal/*` calls 403. `push --verticals` runs both;
  `secrets.mjs verticals --env prod` runs the second alone. A plain `push` leaves the app scripts
  alone.
  **The second step also writes over an app holding values of its own** (K-58 step 7), and that app then
  refuses every call it gets until it is pushed again. The readiness report names those scripts
  (`perDeployment`): while it names any, do not run it.

## Rotating the three shared tokens

There is no separate rotate script (the one that existed is the paragraph above):

```bash
node scripts/secrets.mjs generate --keys SERVICE_TOKEN,PLATFORM_SECRET,ROUTER_SECRET --force
node scripts/secrets.mjs push --env prod          # the workers
node scripts/secrets.mjs verticals --env prod     # every app script; read the caveat above first
pnpm --filter @substrat-run/control-plane cf:deploy
```

`generate` writes the new values into the env file first, on purpose: Cloudflare never
gives a secret back, so a value that lives only in the deployed worker is one you cannot
check with `status`, diff, or restore.

## The Turborepo remote cache has its own file

`secrets/turbo.env` (template: `turbo.env.example`) holds the remote cache's values, and
`node scripts/turbo-cache.mjs` (`pnpm turbo-cache …`) is the only tool that reads it. It is
not a platform worker's secret, so `secrets.mjs` never sees it.

```bash
pnpm turbo-cache setup            # first time: generates the tokens, then does all of the below
pnpm turbo-cache setup --dry-run  # what it would do, nothing changed
pnpm turbo-cache check            # the endpoint, GitHub and this machine, without printing a value
pnpm turbo-cache local            # another machine: copy secrets/turbo.env there first
pnpm turbo-cache setup --rotate   # new tokens and key, set everywhere at once
```

`--rotate` is also how the cache is emptied of anything you no longer trust: an artifact signed
with the old key does not verify, so it is a miss, and the bucket's expiry rule removes it.

`setup` creates the R2 bucket `substrat-turbo-cache` with a 14-day expiry rule, deploys
`scripts/turbo-cache/worker.mjs` in front of it on `turbo-cache.substrat.net`, sets the worker's
two tokens, sets the repository's Actions secrets and variables the workflow reads, and writes `~/.config/substrat/turbo.env` for this
machine. Every step is safe to re-run. Cloudflare goes through the workspace's wrangler
(`wrangler login` or `CLOUDFLARE_API_TOKEN`), GitHub through `gh`.

Two tokens and a key:

| Value | May |
|---|---|
| `TURBO_TOKEN` | read and write |
| `TURBO_READ_TOKEN` | read |
| `TURBO_REMOTE_CACHE_SIGNATURE_KEY` | sign and verify artifacts |

The client settings `local` writes carry the read-only token, and the worker refuses it a write,
whatever the client's `TURBO_CACHE` says: a machine with another toolchain, or a half-finished
change, cannot put an artifact in front of everyone else. The same holds in CI: a pull request's
run gets the read-only token, so only a push to main and the nightly run write, and an unmerged
branch cannot place an artifact that main would build or deploy from. An artifact whose signature
does not verify is a miss. `pnpm build` and `pnpm typecheck` (`tools/turbo-run.mjs`) read the machine's file in any
checkout, so a new worktree needs no step of its own.
