# Deploying an app

[Running locally](/guide/running-locally) ends on a promise: the SQLite adapter you run on
your laptop and the Cloudflare adapter you deploy on are the same kernel above
[the scope-host contract](/concepts/scope-host) — *only the composition root changes*. This
page is how you cross that gap. The tool is the **`substrat` CLI**, and the shape of the
crossing is two ideas: a **push** uploads a version; a **promotion** points the `prod` channel at
it and makes scopes serve it. For an app you own, both are yours.

The model this page assumes — push vs deploy, admission, the one `prod` channel, in-place updates,
previews, backout — is written up conceptually in [the deploy model](/concepts/deploying). For
non-production environments (test, canary, PR previews) see
[Environments & previews](/guide/environments-and-previews). This page is the how-to.

## Push is not deploy — but promotion is yours

The single idea to hold onto:

> A push uploads a version; it does not serve. A **promotion** points the `prod` channel at a
> version and makes scopes run it. For a **private** app — one you own, not listed on the
> marketplace — a push lands **admitted** automatically and you promote `prod` yourself. So
> `substrat push --promote prod` is a complete deploy, and merge-to-main can be the deploy.
> (`prod` is the *only* channel — a test or preview environment is a
> [scope with data](/guide/environments-and-previews), not a second pointer.)

There are two separate questions hiding in "can this go live", and Substrat answers them at
two different boundaries (decision D-36):

- **"May this code run on our infrastructure?"** — answered **mechanically** by the
  [sandbox contract](https://github.com/substrat-run/substrat/blob/main/docs/architecture/self-serve-deploy.md):
  the declared bindings, Workers-for-Platforms isolation, and quotas. This is **admission**,
  and for a private app the contract is the whole answer, so a push is admitted the
  moment it validates (an auto-admission note records that no human vouched).
- **"May *other tenants* run this code against *their* data?"** — a human decision, and it
  only arises when you **publish** an app to the marketplace. That is where the staff
  gate lives now: `substrat publish` (the `setVerticalListed` decision) is a human vouch, and
  from then on that app's pushes land **pending** and its prod promotion is a staff
  decision again.

A private app has exactly one tenant exposed to its code — the workspace that wrote it —
so there is no one to protect from an unvetted bundle but yourself, and you are the human at
your own checkpoint. This is still the same [two-checkpoint
discipline](/concepts/modules#two-human-checkpoints) that governs migrations and permissions:
a promotion that changes the permission or migration surface is refused until you acknowledge
the diff (`--ack-permissions` / `--ack-migrations`).

One credential principle underpins all of it: **the author never holds a Cloudflare token.**
The control plane holds the Workers-for-Platforms credential and does the upload; the CLI
submits source and the platform builds the release in an isolated container. Repository and
deployment credentials stay on the platform. (Decisions D-34 and D-66.)

## Install

The CLI is published to npm as [`@substrat-run/cli`](https://www.npmjs.com/package/@substrat-run/cli) (Apache-2.0):

```bash
npm install -g @substrat-run/cli    # or: pnpm add -g @substrat-run/cli
```

That gives you the `substrat` bin. Inside this monorepo it is also wired at the root as
`pnpm substrat`, so the examples below work either way.

## Sign in — `substrat login`

```bash
substrat login
```

The default is a **browser loopback login**: the CLI starts a one-shot server on `127.0.0.1`,
opens your browser to the control plane's CLI broker (`{cp}/auth/cli`), which signs you in
through [the platform Auth Server](/concepts/identity) and redirects back with a PKCE-bound `code`. The CLI
exchanges the code for a session token and stores it in `~/.substrat/config.json`. The token
never transits a URL — only the code does — and the loopback server accepts exactly one callback,
then closes.

For CI, where there is no browser, the credential is a **tenant-scoped push token**
(`spt1.…`) in the `SUBSTRAT_SERVICE_TOKEN` environment variable — the dashboard's one-click CI
setup mints and installs it for you ([below](#deploy-from-ci)).

Either way, auth resolves in this order at push time: explicit `--token` /
`SUBSTRAT_SERVICE_TOKEN` → a stored browser session → a stored service token. Two consequences
worth knowing:

- An **exported `SUBSTRAT_SERVICE_TOKEN` wins over a fresh `substrat login`** — the session is
  ignored. The CLI warns when this happens; unset the variable to use the session, or pass
  `--token` to make the override explicit.
- The control-plane URL resolves `--cp` → `SUBSTRAT_CP_URL` → the current stored environment, and
  it must be the **API base** — `https://console.substrat.net/api`, not the console page. Getting
  HTML where JSON was expected is the symptom, and the CLI's error message names it.
- The CLI keeps **one login per control plane**. `substrat login --cp <url>` signs in to another
  environment without signing you out of the first, and each command uses the login stored for
  the control plane it talks to. `substrat login --list` shows them, `substrat login --use <url>`
  picks the one used without `--cp`, and `substrat logout --cp <url>` removes one
  ([reference](/reference/cli#login)).

You are always authenticated **as yourself** — a push is attributable to the human or service
that ran it, never a hand-picked actor.

## Your workspace

An app is owned by a **workspace** (a tenant), not a bare user — the same account you sign
into the [dashboard](/platform/dashboard) with. On `login` the CLI resolves which workspaces you
belong to and stores a default; `substrat whoami` prints them:

```bash
substrat whoami
# signed in as you@acme.com
#   acme-co  (Acme Co)
```

Which workspace a **push** acts for is pinned per project, not per machine: a
`"substrat": { "tenant": "acme-co" }` block in the app's `package.json` (the first
interactive push offers to write it for you; `--tenant` / `SUBSTRAT_TENANT` override). The
stored login default is deliberately *not* used for pushes — the first push of a slug claims it
for a workspace, and a global default silently pointing at the wrong one would claim it for the
wrong owner. You never type your workspace *into* a slug — the control plane forms the prefix
for you (next section). New here? Sign up once in the dashboard to create your workspace, then
the CLI just works.

## Ship it — `substrat push`

```bash
cd my-vertical && substrat push
```

Run it from the app's directory and it needs no flags: the **slug** and **name** come from
a `"substrat": { "slug", "name" }` block in `package.json` (or are derived from the package
name), and the **version** defaults to the registry's latest, patch-bumped — so you never
hand-track it. Override any with `--slug`, `--name`, or `--version`.

What you declare is **what your app needs from the runtime, in Substrat terms** — a
`runtimeNeeds` block in the same `substrat` section. You never write Cloudflare deploy config;
the CLI derives it at push time:

```json
{
  "substrat": {
    "slug": "helpdesk",
    "runtimeNeeds": {
      "entry": "src/worker.generated.ts",
      "needsNodeCompat": true,
      "build": "pnpm --dir app build && node scripts/gen-assets.mjs",
      "stores": [
        { "binding": "SCOPE", "class": "ScopeDO" },
        { "binding": "AUTH", "class": "IdentityDO" }
      ]
    }
  }
}
```

- `entry` — your worker's entry module. Declare `substrat.entry` and [`substrat
  entry`](/reference/cli#entry) generates it (`src/worker.generated.ts`) from your model and
  permission surface; `push` and `serve` then refuse an entry that is missing or behind those
  declarations. An entry you write by hand still pushes, unless you pass
  `--require-generated-entry`.
- `needsNodeCompat` — set it if you use Node built-ins at runtime (Better Auth does).
- `build` — an optional command to run before bundling (an SPA build, asset generation).
- `assets` — the built front end (`directory`, `notFoundHandling`, `runWorkerFirst`), uploaded
  to the runtime's asset store as native assets. An app with an `app/index.html`, no
  `assets` block, and no inlined-assets module under `src/` (the `gen-assets.mjs` pattern
  above, which serves the app from the worker) is **refused at push**: the deploy would
  otherwise succeed and 404 on `/`. The full condition, the declaration it prints, and the
  `--allow-unserved-ui` override are in [the CLI reference](/reference/cli#push).
- `stores` — your app's **own** durable state classes and the binding each is reached
  through (`env.SCOPE`). This is the whole vocabulary on purpose: the sandbox contract refuses
  everything except your own stores anyway, so there is nothing else to say. The compatibility
  date is the **platform's** runtime baseline — you never pick it.

(If you already maintain a `wrangler.jsonc` — the demos in this repo do, for local
`wrangler dev` — the CLI still reads it when no `runtimeNeeds` block is present. When both
exist, `runtimeNeeds` wins.)

The same `substrat` block also carries your **install spec** — what the dashboard grants and
renders when someone installs your app, no catalog edit needed:

- `entitlements` — the full entitlement set an install grants the installing tenant (your
  own SKU flag plus any published module you compose, e.g. `["helpdesk", "workorder"]`). **Absent, the
  platform derives your slug.** Your module gates on `entitlementKey: '<slug>'` — the key is
  your slug, plus the published modules' keys. A push declaring any other key is refused; so is the
  platform's (`dashboard`, `builder`). A tenant-provisioner manager (one declaring `provisions`)
  may also declare plan SKUs, as long as none is another app's slug.
- `ownerGrants` — the permissions the installing owner holds inside the fresh scope on day
  one.
- `envSpec` / `surfaces` — the install form's config fields and your declared UI surfaces.

The same block is also where you **request platform capabilities** — the things the sandbox
deliberately won't let you bind for yourself:

- `sendsEmail` — set it (`"sendsEmail": true`) if your app sends transactional mail
  (password resets, verification, invites). You get **no** `send_email` binding: a dispatch
  script can't hold one, and the sandbox refuses it. Instead your operation asks, and the platform
  sends on your behalf. The declaration is a **request**: nothing is sent until the team that owns
  the app turns on **Send email** in the dashboard, under **Settings → Permissions**.

  **Send from an operation.** Call `requestEmail(ctx, { to, subject, html, text, from?,
  fromName?, attachments?, about?, subjectId? })` from `@substrat-run/kernel` inside it.
  It writes the send into the same transaction, so a failed operation sends nothing.

  Mail goes out from the platform's address unless you name a `from`. Then it is sent as that
  address, through the tenant's connected mailbox that covers it, with any attachments named
  by id (`{ attachmentId }`). An address none of the tenant's connections covers is refused, never
  sent as the platform instead.

  Once the operation commits, the platform sends the mail. It
  retries a throttled or failing provider (waiting as long as the provider's `Retry-After` asks)
  and then reports the result as an event your module can consume:

  - `email.sent` carries the provider's message id when it gives one.
  - `email.refused` means a refusal the platform will not retry.
  - `email.dead-lettered` means it gave up after repeated transient failures.

  Each event names the `request` id that `requestEmail` returned. It is written on the `about`
  entity when you name one, so that entity's history shows the mail. If the recipient is a
  person in your data, pass their `subjectId`. The queued send holds their address and the
  message, and erasing that subject cancels a send that has not gone yet and removes both.

  Once the send is over (sent, refused or given up), the platform removes the subject, both bodies and the
  attachments from the queued send, in the same step that records the result. This happens to every mail.
  The recipient's address and the reason a mail was refused stay for at least 14 days, until the scope is
  next visited, and are then removed too. When it was sent, how it ended and what it was `about` stay. If
  your app needs the text or the address for longer, keep them in a table of your own. An app gets this when
  it is built with the platform release that carries it. Copies already taken, such as backups and exports, keep
  what they hold.

  If the mail carries something that works as a key, such as a confirmation link, a password reset or a
  sign-in link, say how long it works with `expiresAt` (a time at most 48 hours ahead). The mail then waits
  for the platform's daily mail quota for as long as it is valid, and is not sent once it has passed. Without
  it a mail the quota refuses is tried for about three hours and then given up. With it, the link or code stays in
  the waiting request until the mail is sent or its time passes, and is removed then. Set it only once the platform
  you run on has it: an older platform refuses the mail for good.
  Pass `clearOnSettle: true` with `clearAlso: ['fromName']` (or `'about'`) to remove those at once too. Until the
  send is over the message is kept, because the platform reads it to send, so a backup taken in
  that window still holds it.

  Locally nothing sends mail. [`substrat serve`](/reference/cli#serve) writes each queued mail to
  `.data/outbox/` (or `MAIL_OUTBOX_DIR`) as an `.eml` file and settles it as the platform's drain
  would, so an invitation you send while testing is a file you can open. A node host of your own
  gets the same from `devMailOutbox` in `@substrat-run/adapter-sqlite`. Neither checks
  `sendsEmail`.
- `provisions` — the apps your manager app creates tenants of (the tenant-provisioner
  request), turned on the same way (`setVerticalTenantProvisioner`).
- `usesModels` — set it (`"usesModels": true`) if your app answers with a language model.
  This is the one request answered with a **binding**: the platform appends
  `env.AI` — its own model runtime, on its own AI account — to your script. You still hold no
  credential, and you still cannot bind `ai` yourself; the allowlist refuses that, and the
  platform adds the binding after checking what *you* declared. Two switches have to agree for it
  to appear: a platform-side kill-switch for the whole fleet, and this version having asked. A
  version that never declared it gets no binding at all and falls back to whatever model key its
  own env carries. `demos/ticket0` is the reference declaration.

A capability request is refreshed on every push and confers nothing by itself; what turns it on
is a flag your push can never set or keep. For `sendsEmail` and `provisions` that flag is
per-app, so shipping code can never quietly acquire outbound authority. `usesModels` is the
one where the platform's switch is fleet-wide rather than per app: with models on, adding
the declaration and pushing is enough to get `env.AI` — which is exactly why the declaration
lives in the version rather than in a setting, so it shows up in the diff. This is the wiring
model: **declare the request, get it granted, call what the platform hands over — never bind the
raw resource.**

One more field in the block is not a request but a statement about your deployment:
`lifecycle`. Leave it out. An app built on `@substrat-run/vertical-host` receives each
scope's lifecycle (active, suspended, archived) and holds its own timers, retries and
background work by it. `"lifecycle": "router"` is for a deployment that serves its own
`/internal/*` surface and does no work a request did not start — the auth-server is the one
in the repo. It says the router's refusal of a held scope's requests is the whole hold, so
the platform delivers it no lifecycle. Declared on a vertical-host app, it would leave
that app's timers running through a suspension.

Entitlements are delivered to your app **with provisioning** and projected locally; your
per-operation gate fails closed on anything the tenant doesn't hold. If a live install ever
ends up missing one (granted later, or repaired), the control plane re-delivers through your
`/internal/reconcile` route — part of the required `/internal` contract for hosted apps
(`/internal/provision`, `/internal/reconcile`, `/internal/configure`, and the
snapshot/export/restore family). An app without `/internal/reconcile` cannot be repaired
in place.

Repair is also what makes **a promoted version reach the installs you already have**. Every
scope carries a receipt, `provisionedVersionId` — the version its provision hook last ran
against. Once the pushed version is promoted (or a scope is bound to it), the platform sweep
compares that receipt with the version the scope now serves, and re-runs `/internal/reconcile`
on every active install that is behind — a push alone serves nothing, so it repairs nothing: a `null` receipt (a scope
provisioned before the platform recorded one) counts as behind rather than up to date, forks and
previews are skipped so a hook never mints a second copy of anything against somebody else's
data, and a reconcile that fails is left unmarked and retried on the next pass. Beside the receipt
the platform records whether that reconcile finished every retirement the version declares (a key
a shape lists in `retired`): your deployment answers how many it left open, and an install whose
retirements did not finish counts as behind too, so the sweep runs them again. The sweep's window is
shared: installs whose receipt is behind take most of it, installs behind on their retirements alone
are owed a quarter (at least one slot), and a slot one class does not need goes to the other. The count needs **both** `@substrat-run/adapter-cloudflare`
(which counts) and `@substrat-run/vertical-host` (which answers) at a release that reports it; a
deployment built on an older one of either reports nothing, which counts as not finished for a
version that retires a key. It also records which binding shapes links have ever bound in the
install, so a shape whose `bind` you dropped stays guarded until its keys are retired; an install
that has not reported them yet (an older package of either kind, or a row from before the record)
counts as behind as well, and is judged as having bound every bootstrap shape of its version with a
table holder until it reports. A restore of a backup, like a rewind, clears the receipt, since the data
it loads may predate what a reconcile did. A reconcile runs
*both* halves of a provision — the kernel's (roles projected, owner seated, entitlements
re-delivered) and yours (`onProvision`) — so a service principal or site registration a new
release adds in its hook reaches every existing install with no button and no call. The
consequence for you: **`onProvision` is not once-per-scope.** It re-runs against scopes that were
provisioned long ago, so everything it does must be idempotent — look before you mint, and treat
"already there" as success.

You do **not** hand-write those routes. The whole `/internal` surface — plus the
`application/problem+json` error envelope the control plane relies on to read a failure
(`code`, `detail`, and a module's own `reason`; see
[API design](/concepts/api-design#_5-failures-are-data)) — is authored once in
[`@substrat-run/vertical-host`](/reference/vertical-host) and mounted in one call:

```ts
import { mountPlatformSurface } from '@substrat-run/vertical-host';

mountPlatformSurface(app, {
  platformSecret: (env) => env.PLATFORM_SECRET,
  hostFor,                       // (env) => your CloudflareScopeHost
  roles: ROLES,
  ownerRoleKey: OWNER_ROLE_KEY,
  onProvision,                   // your pending-owner / site-registry side effect —
                                 // idempotent: a reconcile re-runs it after every promote
  resolveOwner,                  // owner-of-record for a reconcile (omit ⇒ 501)
  onConfigure,                   // per-instance config store (omit ⇒ 501)
  // The owner seat as the platform may see it, and the claim link it may mint for one
  // that sits empty after the first-sign-in window (omit either ⇒ 501)
  ownerSeat: (env, ref) => identityDo(env, ref).ownerSeat(ref.scopeId),
  mintOwnerClaim: (env, ref, input) =>
    mintOwnerClaimLink({ directory: identityDo(env, ref), host: hostFor(env) }, ref, input.origin, input.actor),
  // The owner hand-over: moves the owner of record a reconcile re-seats (omit ⇒ 501)
  transferOwner: (env, ref, input) =>
    identityDo(env, ref).transferOwner(ref.scopeId, input.from, input.to, input.toHoldsRole),
  completeOwnerTransfer: (env, ref, input) =>
    identityDo(env, ref).completeOwnerTransfer(ref.scopeId, input.from, input.to),
  abandonOwnerTransfer: (env, ref, input) =>
    identityDo(env, ref).abandonOwnerTransfer(ref.scopeId, input.from, input.to, input.toHoldsRole),
});
```

Mounting it is what satisfies the contract — the routes cannot drift out of sync or ship
without the error envelope, because there is only one copy. `create-substrat` scaffolds this
call for you; the demos (`demos/ticket0`, `demos/manyfold`) are worked reference
implementations.

The last two hooks are the **owner seat** rule. At provision the platform mints a principal for
the installer and hands it to `onProvision` as `owner`, but it cannot hand over the login — your
app authenticates at whatever issuer the tenant bound, and the platform does not know which
`sub` that issuer will emit for this person. So the seat is minted **empty** and bound later by
a verified subject. For **15 minutes after provision** (`FIRST_SIGN_IN_WINDOW_MS` in
[`@substrat-run/vertical-auth`](/reference/vertical-auth)) the first person to sign in claims it
— the install flow, where the installer opens the app seconds later. After that a plain sign-in
binds nobody: an instance nobody opened is not a seat anyone can take indefinitely. A closed
window is not a lost instance — the seat stays **pending** until a claim binds it, and the
dashboard's [Owner seat card](/platform/dashboard#owner-seat) mints a short-lived claim link
(under the platform secret, through your `mintOwnerClaim` hook) that only its holder can use.
A re-provision keeps whatever window the seat has and never re-opens a claimed one.
The link expires after 15 minutes and works once. `mintOwnerClaimLink` mints it and retires the
previous one in one call, which is why the hook is a one-liner, and `mountOwnerClaim` is the route
that redeems it; the full rule is on the [vertical-auth reference](/reference/vertical-auth#the-identity-directory).

A push then:

1. **Captures source**, including uncommitted and untracked files. Ignored files, local
   secrets, dependencies and generated output are excluded. A monorepo snapshot includes
   the selected app, nested UI packages, workspace dependencies and build configuration.
   A snapshot of 2 MiB or more asks the platform which files its builder already holds and
   names those by their SHA-256 instead of sending them; the builder writes them from its own
   copy and checks each hash, so it builds the same tree. If the builder no longer holds one
   (it was redeployed meanwhile), the CLI sends the snapshot again with every file inline.
   A CLI older than 0.85.2 sends a request the platform reads whole, and one over 24 MiB is
   refused with a `413` asking you to upgrade, since a newer CLI streams the snapshot through.
2. **Persists the revision** in the project's hosted source storage before requesting a
   build. A CLI-created project appears in the builder's project menu.
3. **Builds on the platform** in a fresh container: runs `pnpm install --frozen-lockfile`,
   builds workspace dependencies, runs the layer checks, executes your configured build
   command and bundles the Worker. The platform installs with pnpm and nothing else, so keep
   a `pnpm-lock.yaml` committed and current at the source root: without one, the push is
   refused before anything uploads. `pnpm import` converts a `package-lock.json` or
   `yarn.lock`, and a monorepo needs a `pnpm-workspace.yaml`.
4. **Assembles the release**: the manifest, permission and migration digests, modules,
   static assets and source/build provenance. The control plane independently validates
   the sandbox contract, migration digest and asset hashes before publication.

The endpoint validates your declared bindings against the sandbox contract — a customer bundle
that tries to declare a `CONTROL_PLANE` binding or a platform secret is refused *before* it
reaches the namespace — uploads to the `substrat-verticals` Workers-for-Platforms namespace under
a `deploymentRef`, and records the version. For a **private** app that version lands
**admitted** (the sandbox contract is the whole gate); a **listed** app's lands **pending**
for staff admission. On success the CLI prints the version id, its admission state, and the
`deploymentRef`:

```
✓ pushed acme-co/helpdesk. version 01J… (0.2.1) is admitted; deploymentRef=acme-co-helpdesk-01j…
  promote it to a channel to go live (or push with --promote prod).
```

To make the same push a full deploy, add `--promote prod`:

```bash
substrat push --promote prod
# ✓ pushed acme-co/helpdesk. version 01J… (0.2.1) is admitted; deploymentRef=…
# ✓ acme-co/helpdesk → prod now points at 0.2.1
```

That is the shape the generated merge-to-main workflow uses: a private app's push is
already admitted, so `--promote prod` succeeds immediately and the merge *is* the deploy. (A
listed app's push lands pending instead, and the `--promote prod` in the same run is
refused, naming the staff gate.)

### A warning about startup memory {#startup-memory}

The platform measures how much memory your app's code still holds once it is loaded, before its first
request. Over 60 MB, the push prints a warning, because Cloudflare may refuse an app that takes too
much processor time to start (error 10021). It is only a warning: the version is published. Build
large schemas and tables on first use instead of at import, and bundle one copy of each library.

The bundle the push builds, and the one measured, is minified. Function and class names are kept, so a
stack trace still names where it came from. A hand-authored `wrangler.jsonc` with `minify: false`
turns it off.

The number is the JavaScript heap left after garbage collection. It leaves out what the app allocates
and lets go of while it loads, and the bytes in an `ArrayBuffer`. So a push without the warning does
not promise a fast start, and the number is not the app's total memory.

### The `<workspace>/` prefix

You push a **bare** `--slug helpdesk`; the app's registry id is `acme-co/helpdesk` —
your workspace slug, prepended by the control plane from your authenticated session. You never
type it. The point is that the name is unique *by construction*: every workspace can own a
`helpdesk` without a global land-grab, the same way project names are scoped to your account on
Vercel. (This prefixes only the registry id and the `deploymentRef` — never an app's hostname,
which is per *instance* and chosen when someone creates one.)

Ownership is claimed on first push and fixed there: a later push to `helpdesk` from a different
workspace is *its own* `other-co/helpdesk`, and no one else can push versions of yours.

The flip side: **the credential picks the lineage.** A workspace-prefixed `acme-co/helpdesk` and
a bare, platform-registered `helpdesk` are different apps, even if they build from the same
repository — pushes to one never update the other. Builder credentials (your login session, a
push token) always land in your workspace's namespace; only platform staff address bare slugs.
If an app seems to exist twice, or a push "succeeds" but the version never shows up where
you're looking, check which lineage each side is resolving before anything else.

## Serving in place — updates carry data forward

An app serves **in place** from one stable serving script, and version updates carry the
scope's data **forward** (decision D-37). This is the part that makes "promote prod" safe to do
from your laptop:

- A prod promote **re-uploads** the promoted bundle onto the app's stable serving script.
  The scope's Durable Object and its SQLite **stay put** — data does not move, so an update is
  not a rebind-to-empty-storage.
- Because the data is still there, the kernel's append-only **migrations run against production
  data**, exactly as they were designed to. A version is badged **code-only** or
  **schema-change** at publish so you know which kind of promote you are doing; a schema-change
  promote wants its migration diff acknowledged.
- **The data is copied first.** A promote that changes the database copies every install of the app
  before the new code goes live, and is refused with nothing changed when a copy cannot be taken. See
  [a release that changes the database](#copy-before-the-release).
- Secrets survive the deploy (`keep_bindings`).
- **Backout is a time-boxed rewind.** Right before an upgrade migrates, the scope DO bookmarks
  the instant (Durable-Object point-in-time recovery). If a promotion goes wrong, an audited
  **rewind** rolls the scope's data back to that bookmark — time-boxed to **~24h** unless forced,
  the first-hours backout. The considered, longer path is [backup / restore](/concepts/deploying#backup-restore-and-backout)
  (`substrat scope restore`). PITR rewinds the *whole* database, so a stale bookmark is refused
  where it cannot be skipped.

Legacy scopes that predate the stable serving script hop onto it once with
`substrat scope adopt-serving <scopeId>` (export → restore → flip, data-first; idempotent, and
`--vertical <slug>` backfills every scope of an app). Once the move is confirmed, the copy
left in the old script is deleted by the platform's scheduled sweep, the same for a
`substrat scope rebind` onto another lineage. If you want a way back, snapshot or back up the
scope **before** the move; the old copy is not kept as one.

An install that has come up, and that the platform has no script on record for, is served first. `substrat scope bind`
and a `scope rebind` onto another app answer **409** for it and change nothing: a promote to prod serves the installs of
the team that owns a private app, and platform staff serve any other with `substrat scope adopt-serving <scopeId>`.
Then send the bind or the rebind again. A fresh install, one that is still provisioning, needs no such step: it is bound
while the script its app is served from holds no data of it, or is the script it is bound to. Where that script
holds data of it, the bind is refused with **409** too, and platform staff look at where the data is.

A move to another script carries the scope's own database, and the scope's rows in the app's
`IdentityDO`: who signs in, open invites, the owner's seat and the settings delivered to it. Where the
version a scope runs declares any other Durable Object class of its own, or its manifest cannot be read,
the move is refused with **409** and the scope stays where it is. It is also refused while another site of
the same team runs in the same script, and where the script it leaves or the one it goes to was uploaded
before the platform could move these rows: push the app again, and move it then. So there is no moving back
to such an older script. A `scope rebind` onto another app takes the sign-in setting
along, and its answer names the other settings, which are set again there. It is refused while the version the
scope runs binds a D1 database by id in its `wrangler` config and the other app's served version does not bind
that same id. That is asked of a rebind that takes the scope's data along; one that leaves it behind
(`--abandon-data`, for a scope that never came up) is not asked. Within the same app nothing changes.

A new install gets its version on record as it becomes active. If that fails, or the app released a version while
the install was being set up, it stays `provisioning` and the next attempt finishes it. An install that was archived
before it ever became active cannot be restored: install the app again. An older install can be on its app's script with no version on record. Nothing
rebinds it by itself unless its team promotes its own private app again. Bind it to the version the app serves now with
`substrat scope bind <scopeId> --version <versionId>`. That changes the record, not the code it runs.
`adopt-serving` does nothing for it, since it is on the script already.

A script keeps every class it was ever given, with what the class holds, also after a later version of the app
stops declaring it. A move within the app, such as an update to a new major, goes on and leaves that behind: the
answer names the class and the script it stays on (`classesLeft`), and so does the move's row in the admin log.
Platform staff and the app's publisher read the names; a team that only installed the app reads that something of
the app's own stayed behind (`{ "withheld": true }`). Where no record says which classes the script was given,
`classes` is `null`: something may have stayed, and the platform cannot say what.

A rebind onto another app is refused with **409** until its request names each such class in `leaveClasses`. The
CLI has no flag for it, so send it to the API: `POST /tenants/:tenantId/scopes/:scopeId/rebind-vertical`.

```json
{ "vertical": "acme/helpdesk-two", "leaveClasses": ["NotesDO"] }
```

Only a class the running version no longer declares can be named there. A name that is not such a class is
refused, and so is the rebind when the platform has no record of the script's classes. What a class left behind
holds stays only as long as that script does.

A preview's version bind carries the database alone, and so does a push onto
an existing preview, whose answer names what stayed. `adopt-serving` and `scope rebind` also refuse a scope whose
parent or child scopes would stay behind. A promote still goes through, and lists the installs it left
where they were in `installsNotMoved`.

Where the platform has no record of the script a scope runs on, and the app still serves an earlier major,
`adopt-serving` asks each script the app is served from whether it holds the scope's rows. It is refused with
**409**, naming the script, while an earlier major's script holds any, while a script holds only the mark of a copy
whose data was moved elsewhere, and while a script never can say: it no longer exists, or was built before it could
be asked. A script that cannot say just now is a **503**, and the call may be sent again. Nothing is written in any
of these cases. With `--vertical`, and in a promote, the other installs still move. A bind and a
`scope rebind` of such an install are refused in the same way, and so is provisioning it again while it has not come up.

Where one earlier major's script has all the rows, the refusal names the way on: bind the install to the version that
major serves (`substrat scope bind <scopeId> --version <versionId>`). The install is then on record in that
script and runs there with its rows, and one that was still provisioning is activated next. It moves to the newest major
later as any install on an earlier major does. With rows in more than one script, or a script that never can say,
platform staff look first. They do too where that bind would part an install from its parent or child scopes, and where
an install in use has people who sign in by records that only the newest major's script holds.

### A rebind answers one review {#a-rebind-answers-one-review}

`substrat scope rebind <scopeId> --to <vertical>` moves a scope onto another app's serving
version, and that app's migration history is not the one the scope's data has been through.
When the two migration digests differ, the rebind is refused until you acknowledge what it would
apply. The refusal prints it: each migration the target's serving version carries over the version
the scope is bound to, with its SQL and declared moves and discards, and a `--review` token.

```text
scope runs acme/courses 01J…; acme/coaching serves 01J….
…
to acknowledge exactly what is shown above, re-run with --ack-migrations and --review 01J…:9a1e…
```

The token names the version the scope was bound to when you read the review, and a digest of both
sides' stored migrations, declarations and digests, the target's serving version included. The
control plane recomputes it from its own rows. If a promote on either app has moved either side
since, the rebind is refused as stale and nothing moves; `substrat scope rebind` prints the review
as it stands now, with a new token. The route and the version pointer then move in one write, and
only if neither side has moved since the review was checked, so a promote that lands while the data
is being copied refuses the rebind too: the scope keeps serving from where it was, and both copies
are kept. A promote's token is not a rebind's, nor the reverse: the two reviews are digested apart.

Who may read the review is exactly who may make the rebind: staff, and a workspace's own credential
for a scope of its own when it can see both apps, which means each is either its own or listed on
the marketplace. Anything else, whether an app that does not exist, another workspace's private
app, or a scope that runs one, is answered with the same `404`, by the read and by the rebind alike.
The migration SQL is shown only to staff and to a workspace that owns both apps. Anyone else who
may rebind, for example onto a listed app, sees both versions, that their migration digests
differ, and the token to acknowledge with, but not the SQL.

The dashboard's and the console's Move dialogs read the same review before they ask, show the
migrations, and send each install's token with the acknowledgement. When a version changes under
them, they read it again and ask again from scratch.

A team's own list of [outside hosts](/platform/dashboard) is kept per app, and a rebind does not take
it along: the list that counts is the team's for the app it moved onto, if it has one. These lists are
saved and not in effect today, so none of them restricts a scope yet.

The compatibility rule is the promote's: `--ack-migrations` without a token is refused when the
digests differ, and the refusal says to upgrade to a CLI release whose `substrat scope rebind`
supports `--review`.

## See what you've pushed — `substrat versions`

```bash
substrat versions helpdesk
# VERSION  ADMISSION  CHANNELS      ID
# 0.2.1    admitted   prod          01J…
# 0.2.0    admitted                 01J…
# 0.1.0    admitted                 01J…
```

A bare slug again — the control plane resolves it under your workspace. The same view is in the
dashboard's **Deployments** tab (below), so you can watch admission state and channels without
the CLI. (If a prod promote's in-place serve ever failed, `versions` flags the split — the
channel points at the new version but the scopes still run the old one — as `prod(promoted)` vs
`prod(serving)`, so a stalled serve is visible rather than silently assumed live.)

## Promote to prod — `substrat promote` {#promote-to-prod}

Once a version is **admitted** — which for your private apps is immediately — you point
`prod` at it yourself. `prod` is the only channel, so `--channel` defaults to it and you rarely
type it:

```bash
substrat promote helpdesk --version 01J… --ack-migrations --review 01J…:5f3c…
```

Promotion re-points the prod scope at a new version — a **rebind**: the same scope and data,
serving new code. For an app you own privately you self-serve it (there are no *other* tenants
to keep in lockstep — that concern, D-30, is a shared app's many tenants, which a private
app cannot have). Every promotion appends to the app's channel history — what went live,
what it replaced, who, and exactly when — which is what the dashboard's rollback picker reads and
what a rewind anchors to.

There is no `dev` or `staging` to promote to — a non-production environment is a
[preview](/guide/environments-and-previews), a scope with data at its own URL, not a second pointer
at the same code. A promote to any channel but `prod` is refused, naming the preview command.

The one thing a promote will stop for is a **changed surface**: a promotion whose permission or
migration digest differs from what is live is refused until you acknowledge the diff
(`--ack-permissions` / `--ack-migrations`). The refusal prints both diffs: the permission keys,
roles and grant shapes that changed, and each migration the promote adds, with its SQL. Read them
first. That is the migration / permission checkpoint, applied at the deploy boundary. The
dashboard's promote dialog shows the same two diffs before it promotes.

Under each migration the review lists what it declares it may lose
([the data-loss fence](/concepts/deploying#a-migration-cannot-quietly-lose-data)): each `moves`
entry as source → target, which the kernel verifies when the migration runs, and each
`discards` entry with its reason, quoted exactly as the author wrote it. When any migration in
the promote discards data, the review starts by saying how many places. A migration whose SQL is
unchanged but whose declarations were edited after it shipped is listed apart as
"declarations edited": a scope that already ran it is unaffected, and one that has not is held to
the new declarations.

```text
! this promote deliberately discards data in 1 place; each reason is the migration author's own
+ helpdesk 0007-retire-drafts
    discards "notes.legacy_flag": "the flag was never read after the 0004 redesign"
    moves "drafts" → "notes" (verified at apply)
    INSERT INTO notes (id, body, written_by) SELECT id, body, author FROM drafts;
    …
```

### An app that takes too long to start {#slow-start}

Cloudflare limits the processor time an app may use before its first request, and refuses a version
over the limit with error 10021. The time varies a little between uploads, so an app close to the
limit can pass the push and be refused when it is released. A release to prod then tries the upload
up to two more times, after 2 and 5 seconds. If all are refused, the release stops, says so, and what
was running still runs. Nothing else in the release runs twice.

To start faster, build large schemas and tables on first use instead of at import, and bundle one
copy of each library.

### A release that changes the database is copied for first {#copy-before-the-release}

When a version changes the database of a private app, the platform copies each of the app's installs
before it serves the new code. The order is: every check a promote has, the copies, then the release.
A version that only changes code is released without a copy.

If the connection drops during a promotion, its outcome is unknown. The CLI reports the version
the channel currently names and, if different, the version serving traffic. Another release may have
superseded yours. Check again with `substrat versions <app>` before deciding what to do.

People can go on using the app while it is copied. The copy holds the data as it was at one moment.

If a copy cannot be taken, the promote is refused and **nothing has changed**: the old version is
still running. The refusal says why, and what to do.

The version that is **running** reads the copy, not the one you release. An app built on
`@substrat-run/adapter-cloudflare` 0.278.0 or older can be refused while it is busy, if a table has a
unique index on an expression such as `COALESCE(room, '')`, or if it rewrites thousands of rows every
second. Rebuild it on a later version with no change to the database and release that first. When the
platform reads the same migrations from both versions, that release needs no copy, and the next one
can be copied while the app is used. If the platform holds no migration list for one of them, it
copies for the rebuild too.

You can also run the same promote again at a quieter time, or release the version without a copy:

```bash
substrat promote helpdesk --version 01J… --ack-migrations --review 01J…:5f3c… --without-copy
```

Whoever may acknowledge the database change may choose this, and the choice is recorded with the
acknowledgements. A deploy from CI never makes it, so that deploy goes red instead.

Some installs **cannot** be copied: their data was moved into the install's facet or into another
script, and the copy their script serves now holds none of it. Releasing the version is how such an
install is served from its data again, so it is not refused for good, but it is not released silently
either. The promote is refused, with nothing changed, and the refusal lists every such install and
why. A person who has read the list goes on by naming those installs:

```bash
substrat promote helpdesk --version 01J… --ack-migrations --review 01J…:5f3c… --copy-skipped 01JA…,01JB…
```

In the dashboard, the promote dialog lists the same installs with a box of their own. The
acknowledgement covers the installs it names and no more: if another install has joined the list
since, the promote is refused again with the whole list. `--without-copy` does not stand in for it.
It is taken only from a person signed in to the CLI or the dashboard. A push token, a service token
or a deploy from CI is refused, so such a deploy goes red and prints the command a person runs. The
installs named are recorded with the acknowledgements.

A listed app's installs get no copy at a release, and neither do those on an earlier major. A release
of either that changes the database is refused until a person acknowledges how many installs, in how
many teams, go without a copy (`--no-copy <installs>:<teams>`). The refusal gives counts only and names
no team, and it asks again if either count has grown.

If other teams have installs of your private app, those that run the version you replace are copied
too, after your own. The release tells you how many, and never which. If they are too many to copy in
one release, or you release without a copy, they are acknowledged in the same counts.

**A release does not copy suspended and archived installs.** It says how many there are: your own by
status, and those of other teams as one number. Each is copied before it is made active again. An app
built with `@substrat-run/adapter-cloudflare` 0.308.0 or later migrates such an install only after that.
One built with an older version may migrate it sooner, without a copy.

A copy is a backup of the install's data, kept for 30 days. It holds what was there when it was
taken, and it does not hold attachments. What people write between the copy and the migration is
covered by the [rewind](/concepts/deploying#backup-restore-and-backout). An install whose data must
stay in a region gets its copy as a [snapshot](/concepts/snapshots) in that region instead.

The migration digest covers the app's Durable-Object classes and every SQL migration the host
would run, with its declared moves and discards, so a change to any of them is refused until you
acknowledge it, from the CLI, the API and the dashboard alike. A class change shows no SQL, so the
review names each class the version adds or removes. **A Durable-Object class cannot be taken back
once it has been served**: it stays on the app with what it stores, even when a later version stops
declaring it. When one of the two versions did not record its classes, the review says they are not
known. The control plane derives that digest
itself, from the migrations the push declares in its manifest, which it stores and the review shows,
and the store classes in the manifest. A push whose own digest is not that one is refused before
anything is uploaded, so the digest a promote compares, the stored migrations and the migrations the
review shows always agree. A CLI whose digest covers the SQL and its declarations is
unaffected; one from before the SQL was hashed is refused at push, and the refusal says to upgrade
it. Versions stored before the control plane derived the digest are derived the same way when they
are next read, so a promote compares derived digests on both sides.

When only one of the two versions keeps sign-in in `IdentityDO` and the app has installs, the review
and the promote's answer (`warnings`) say so, and the promote goes on. A store the app's script never
had starts empty, so nobody who signed in before is known in it. Saving **Identity** in the dashboard
gives an install its sign-in settings in that store. It does not bring back the owner or anyone else
who had access.

A version whose manifest carries no migrations gives the platform nothing to compare: one pushed
before manifests carried them, or one whose SQL is over what a manifest carries, which
`substrat push` warns about. Its digest equals no other version's, so **every promote to or over it
asks for the migration acknowledgement**, and its review says the SQL is not available.

### An acknowledgement answers one review {#acknowledgement-answers-one-review}

The diffs you read are computed against the version prod points at **when you read them**. If
someone else promotes in between, the promote you then acknowledge would apply a different diff
from the one you were shown. So an acknowledgement names the review it answers: the refusal prints
a `--review` token (the version prod pointed at, and a digest of the stored migrations, declared
moves and discards, store classes and digests the review was computed from), and you re-run with it:

```text
to acknowledge exactly what is shown above, re-run with the --ack-* flags it needs and --review 01J…:5f3c…

waiting for a person, not broken: approve it in the Substrat pane (/substrat in Claude), or read it with `substrat promote crm --review-only`
```

A promote your CI runs on merge is refused the same way, in a log nobody is reading. The last
line says it waits on a person rather than failed: `substrat promote <slug> --review-only` reads the
same review (both diffs and the token) without promoting, and the Substrat plugin's pane (`/substrat`)
runs that check when a session starts in the app, so it shows with its button to approve.

The control plane recomputes that digest from its own stored rows. If prod has moved, or the rows
no longer give the digest, the promote is refused as stale and nothing changes; `substrat promote`
prints the diffs as they stand now, with a new token. The dashboard's promote dialog does the same
in place: it reads the review again and asks again from scratch, saying that prod changed, and no
box ticked against the old review carries over. The digest you send is only ever compared, never
read as the diff. Two promotes racing from the same version cannot both land: the pointer moves
only if it still names the version they were judged against, so the second is refused the same way.

An acknowledgement of a changed permission or migration digest needs a `--review` token. A CLI
older than 0.45.0 that sends a bare acknowledgement is refused with an instruction to upgrade,
read the current review, and retry with the token.

The staff gate returns only when you **widen the audience**: `substrat publish <slug>` lists the
app on the marketplace, and from then on its pushes land pending and its prod promotion is a
staff decision again — because now *other* tenants can run your code against *their* data.

## Preview a pull request — `substrat preview` {#preview-a-pull-request}

Before a change is merged you can see it running — the PR's code against a **fork of your
production data**, on its own URL:

```bash
substrat preview create . --tag pr-42          # push this tree, fork prod, serve the pair
# ✓ preview 'pr-42' created → https://helpdesk-acme--pr-42.global.substrat.run
substrat preview ls                            # what's live
substrat preview delete --tag pr-42            # reap it (idempotent)
```

`create` pushes the working tree (so the version it binds is exactly the PR's code), forks
your app's prod scope, binds the pushed version to the fork, and mints a non-canonical
`--<tag>` hostname alongside your prod URL. Re-running the same `--tag` (what a new push to
the PR does) **rebinds the new version onto the same fork**. When routing moves between distinct
version deployments on a host with a per-version resolver, it copies the fork's data before binding;
unchanged routing and co-located incoming versions need no copy. Successive pushes roll migrations
forward on the same data. A write made during a copy may be lost
([why](/guide/environments-and-previews#previews-the-non-prod-primitive)).
`--refresh` starts over from a clean fork of prod. Every preview carries a TTL (`--ttl 72h`
by default) so an abandoned one is garbage-collected even if it is never deleted.

This is wired into the generated GitHub workflow for you: **opening or updating a PR creates
or updates its preview and comments the URL; closing the PR reaps it.** If your app was
set up before previews existed, re-run the dashboard's one-click CI setup (or copy the
regenerated `.github/workflows/substrat-deploy.yml`) to pick up the PR jobs.

A preview forks *your own tenant's* scope and serves no install, so you may preview an app you
own whether it is **private or listed** — publishing widens who may *install* your code, not who may
preview their own pending version (#513). An app's *first* environment, before any prod scope
exists to fork, is `substrat preview create --tag … --empty` — a clean-room scope, no source
(#514). The one hard limit is jurisdiction: forking pins the copy's *execution*, so an `eu`/`us`
source scope is refused until Regional Services, the same residency gate as `scope pull`. The fork
carries real data and its `--<tag>` URL is non-canonical and not public — treat it as production
data.

Previews are the substrate for every non-production environment — sticky-per-PR and per-build URLs,
a long-lived test environment on a custom domain, canary rollout, a release candidate. Those
patterns, and the CI recipe that wires them, are [Environments & previews](/guide/environments-and-previews).

## Deploy from CI — the push token {#deploy-from-ci}

Your laptop authenticates with a browser login; a pipeline cannot. The CI credential is a
**tenant-scoped push token** — a long-lived machine credential, recognizable by its `spt1.`
prefix, that authenticates as a *builder for exactly one workspace*. It can do what you can do
as a builder — push, promote your private apps (prod included), manage previews — and
nothing more: it never reaches another workspace's namespace, never admits a version, and never
promotes a **listed** app to prod (those stay staff decisions). It rides the same
`SUBSTRAT_SERVICE_TOKEN` variable the CLI already reads, so the workflow needs nothing special.

Two tokens deliberately do *not* fill this role: your login session is per-human and short-lived,
and the platform's internal service token is staff-equivalent — it must never land in a
customer repository (and would push to the wrong lineage anyway, per the previous section).

You rarely handle the push token yourself. The [dashboard](/platform/dashboard)'s Deployments
view has a **one-click CI setup**: connect the GitHub App, pick a repository and branch, and it

1. mints the push token,
2. writes it as the repo's `SUBSTRAT_SERVICE_TOKEN` Actions secret (before the workflow, so the
   first run already finds its credential), and
3. commits `.github/workflows/substrat-deploy.yml` — which triggers that first run immediately.

The committed workflow is the whole loop from this page: a push to the chosen branch installs
dependencies with pnpm (the repo needs a `pnpm-lock.yaml`), builds the workspace packages the
app imports when it lives in a monorepo (install only *links* a sibling; its `dist/` is
what the bundle resolves), gates the push (below), and runs
`substrat push --promote prod` — for a private app, merge-to-main *is* the deploy; a PR
gets its [preview](#preview-a-pull-request) and the URL commented, and closing the PR reaps it.
Previews are **on request** unless you tick **Preview every PR** on the setup card: each PR's
comment carries a **Build preview** button. A workflow committed before that default keeps
previewing every PR until you update the deployment, which commits the on-request file unless
you tick the box
([which PRs get a preview](/guide/environments-and-previews#which-pull-requests-get-a-preview)). A manual copy-paste path shows the same file if you'd rather commit it yourself.

### The gate before the push

A push *is* a release: it uploads a bundle the platform admits and starts serving. So the
workflow runs your own checks first, in a **Gate the push** step between the build and the
upload — whichever of `typecheck`, `test` and `lint:boundaries` your package.json declares (the
three a [scaffolded project](/guide/getting-started) ships with), from the package's directory. A
non-zero exit fails the job, and nothing is uploaded.

Only *your package's* scripts, never the repo root's, even in a monorepo: the build step ahead of
it builds the app's dependency closure and nothing more, so a root script is free to need a
tool this job never built.

This is the *only* place those rules run for a project that is not developed inside the Substrat
monorepo, so it is worth having all three. `lint:boundaries` is the one you are most likely to be
missing:

```json
{
  "scripts": { "lint:boundaries": "substrat-boundary-lint" },
  "devDependencies": { "@substrat-run/boundary-lint": "latest" }
}
```

[`substrat-boundary-lint`](/reference/boundary-lint) is what catches a module reaching for
`cloudflare:workers`, another module's tables, or `Date.now()` before that code is serving
traffic. A repo that declares none of the three still deploys — the file is regenerated into
projects that predate the gate — but the run says so, loudly.

#### Running the same checks in the platform build

The platform builds every release from your source, so it can run those scripts too. That matters
for a project with no workflow: one kept in the studio, or pushed with `substrat push` from a
laptop. Ask for it in the app's package.json:

```json
{
  "substrat": { "checks": "run" }
}
```

The build then runs whichever of `typecheck`, `test` and `lint:boundaries` the package declares,
in that order, as the same unprivileged user that installs your dependencies, after the install
and the build of the package's workspace dependencies. The first that fails stops the release, and
the build's answer names the script and shows the end of its output. Each script gets at most nine
minutes, and less once the build has used most of its time. The version records which scripts
passed, and the dashboard marks it **checks** beside where the version came from.

The build container holds no credentials, so a test that needs a secret, a database or another
service cannot pass there. Keep running those in your own workflow and record that the build does
not:

```json
{
  "substrat": { "checks": { "skip": "the tests need a database; the deploy workflow runs them" } }
}
```

The skip and its reason are recorded on the version, and the dashboard marks it **checks skipped**,
with the reason on hover. A project that asks for checks but declares none of the three scripts is
marked **no checks**. Without `substrat.checks` the build runs none
of these scripts, as before, and a project gated by its own workflow does not pay for them twice.

The push itself also replays your migrations against a populated in-memory scope and refuses one
that would lose data without declaring it ([A migration cannot quietly lose data](/concepts/deploying#a-migration-cannot-quietly-lose-data)).
On a runner without `node:sqlite` (Node before 22.13) that check is skipped with a warning; set
`SUBSTRAT_REQUIRE_DATA_LOSS_CHECK=1` (or `true`, `yes`) in the job to make a skipped check fail it instead.

Before upload, `push`, `preview` and `push --check` bundle the Worker under workerd export
conditions and refuse a static import, `import('node:…')`, or CommonJS `require('node:…')`
of a Node builtin its compatibility flags do not allow, even when a dependency loads it or a
`typeof` guard surrounds it. The diagnostic shows the chain of imports. An `import(variable)`
cannot be resolved statically and is outside this preflight. Remove the dependency or use a
Worker API; if Node compatibility is intended, declare `needsNodeCompat: true` in
`substrat.runtimeNeeds` (or `nodejs_compat` in a hand-authored Wrangler config). `nodejs_als`
allows only `node:async_hooks`.
The only guarded exception is a tested Worker crypto fallback in `tweetnacl`; other guarded
imports are refused. The allowance stops applying if that dependency's source guard changes.

### Declared outbound hosts

An app may only call the third-party hosts it lists in `substrat.outbound`; any other call is
refused at run time with `403 outbound refused`, which from the outside reads like an upstream
error. A local run refuses it the same way, under [`substrat dev`](/reference/cli#dev) and
[`substrat serve`](/reference/cli#serve). `substrat push`, `substrat preview` and `substrat push --check` read the worker entry and
the modules it imports for `https://host` literals (and `new URL('https://…')`) and name each one
`outbound` does not cover, with the file, the line and the exact line to add:

```text
warning: the code names a host package.json substrat.outbound does not declare — …
  api.partner-co.com  (src/integrations/sync.ts:12)
  add to package.json: "outbound": ["api.partner-co.com"]
```

It is a warning by default; **`--strict`** makes it an error, which is the form to run in CI. A
host you declared that no literal names comes back as a `note:` only, since declarations are
reviewed rather than trimmed for you. The scan is best effort: a host assembled at runtime or read
from configuration is not found, a module loaded with `require()` is not followed, and a file it cannot
read is named in a `note:`. A URL literal that something is appended to (`'https://api.partner-co.com' + path`)
is printed as a `note:` too, since its host may continue, and is not judged; a clean run does not prove
every call is declared.

### Reading an address a person supplies

An import reads an address you cannot declare, because only the person knows it. Declare a **public
read**, with the most bytes one file may carry (100 MiB when you write `true`, and at most 2 GiB):

```json
"substrat": { "publicRead": { "maxBytes": 2147483648 } }
```

The platform also enables public reads per app on the hosted service; until it has enabled yours, each
is refused with a 403. Then read the address from your worker with `publicReadLine`:

```ts
import { publicReadLine } from '@substrat-run/contracts';

const res = await fetch(...publicReadLine(url, { headers: { range: 'bytes=0-' } }));
// `x-substrat-egress` is on the platform's own answers: `refused`, or `failed` when the host gave none.
if (!res.ok) throw new Error(`the file was not read: ${res.status} ${res.headers.get('x-substrat-egress') ?? ''}`);
```

| | |
|---|---|
| **What is sent** | A `GET` or `HEAD` without a body, over https, to a public host by name. `authorization`, `cookie` and the platform's own headers are dropped |
| **Redirects** | Followed by the platform, at most five, each https and judged by the same rule before it is sent |
| **One read** | Cut off at your `maxBytes`, and at ten minutes from its first request to its last byte |
| **One day** | 10,000 requests and 10 GiB for each tenant of your app, from 00:00 UTC; a redirect counts as a request. Past it, a 429 with `retry-after` |
| **Reads at once** | A running read counts at its `maxBytes` until it ends, so with 2 GiB at most five run together |
| **`Content-Length`** | Kept when the host sends the body unencoded, which the platform asks for. A body that ends short of it fails the read |

Three things to know before you build an import on it:

- **Read from your app's worker, not from a job or a schedule.** Those run inside a Durable Object, whose
  requests the platform's exit does not see. The line's address resolves nowhere else, so such a read
  fails and nothing is sent.
- **A slow source is cut off, and you are told.** The ten minutes are for the whole read, so a file of
  2 GiB needs a source that sends it at a steady few megabytes a second. A source that has not answered
  by then gives your worker a `504`; one that is still sending when the time is up ends your body stream
  with an error, never a clean end, so a file cut short is not taken for a whole one. A host that says
  the file is larger than your `maxBytes` is a `413` before a byte is read.
- **Use the line, not `fetch(url)`.** A plain `fetch` to a host you declare is an ordinary declared
  request: none of the limits above apply. It also puts the address, with any signature in it, in your
  app's traces. Never log the address or store it. The platform's own errors name the host alone.

A public read moves bytes to your app. What you may store is a separate limit: see
[attachments](/concepts/attachments).

If you never connect the GitHub App — you own your CI, you are not on GitHub-hosted runners, or
you want the release-train shape instead of merge-deploys-prod — generate the same file locally:

```bash
substrat init --ci github                        # merge to the deploy branch releases
substrat init --ci github --release changesets   # only a package.json version move releases
```

Both paths render from one generator, so the committed workflow and the generated one cannot
drift. Two extras are opt-in through repository *variables* rather than a regenerated file:
`SUBSTRAT_TEST_SCOPE_ID` makes every merge push a prerelease build and bind that one long-lived
scope to it (`scope bind … --snapshot`, a snapshot before a migration-crossing bind). That is a
scope following the branch, not a
[named environment](/guide/environments-and-previews#tracking-main): serving one on every merge,
with its own script and checkpoints, is an `environment serve` step you add to the job. And
`SUBSTRAT_PER_BUILD_PREVIEW` adds a frozen
[per-build URL](/guide/environments-and-previews#sticky-per-pr-and-per-build-urls) to each PR
comment alongside the sticky one. See [`substrat init`](/reference/cli#init).

One thing to know while the first run is in flight: **an app registers on its first
successful push**. Until then there is no version row in the dashboard to hang an error off —
if nothing appears, the place to look is the repository's Actions tab, not the Deployments view.

## Watch it in the dashboard

Everything above is mirrored in the [dashboard](/platform/dashboard)'s **Deployments** view: the
apps your workspace has pushed, each version's admission state, and where `prod` points — with
self-serve prod promotion for an app you own, the channel history behind the rollback picker,
and a **Previews / Environments** surface for the non-prod work ([test env, PR previews,
canary](/guide/environments-and-previews)). Push from the CLI, manage from either.

## The whole path

**push → (auto-admitted) → promote → serve in place** — laptop to production with the author
never holding a Cloudflare credential, data carried forward across every update:

| Step | Who | Where |
|---|---|---|
| `push` a bare slug → `<workspace>/<slug>` version | you (the owner) | CLI |
| admission — automatic for a private app (the sandbox contract *is* the gate) | the control plane | — |
| promote `prod` (re-points your live scopes; the only channel) | you | CLI or dashboard |
| serve in place — DOs/data stay put, migrations run forward | the app's serving script | — |
| backout — time-boxed PITR rewind, then `scope restore` | you | CLI / dashboard |
| resolve hostname → scope → dispatch | the [router](/platform/router) | — |

When you later `substrat publish` an app to the marketplace, the staff gate reappears at
that boundary: its pushes land pending and prod promotion becomes a staff decision, because that
is the point where *other* tenants run your code against their data.

## Where this is going

Self-serve end to end for an app you own — push it, promote prod, serve in place with data
carried forward — is what ships today. The remaining evolution is on the
*publish* side: admitting an **untrusted, listed** builder's source safely — building a
customer's code in a disposable sandbox so the digest checkpoints become verified rather than
advisory — at which point even the marketplace staff gate can relax. That trust model is the
[self-serve deploy design note](https://github.com/substrat-run/substrat/blob/main/docs/architecture/self-serve-deploy.md).
