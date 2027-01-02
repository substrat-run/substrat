# The platform layer

A Substrat app is not a SaaS product that happens to share some libraries. It is an
application deployed **onto a platform** — and the platform below it owns tenancy, routing,
custom domains, identity, entitlements, and the event history tier. This page is about that
layer: what it gives you, what it deliberately does *not* share, and why the boundary falls
where it does.

::: info Status
The platform layer runs in production. Shipping on both adapters: **scope provisioning**,
the **directory**, the **tenant registry**, **tenant + scope lifecycle transitions** (with
fail-closed gating), the **entitlement gate**, and the **host admin** surface — every
mutation of which takes a platform actor and writes an append-only **audit log**. Since
this page was first written the [router](/platform/router) and custom-domain issuance,
the ops [console](/platform/console), the builder [dashboard](/platform/dashboard),
[per-PR previews](/guide/environments-and-previews), directory backup/restore, and the
platform-owned outbound seams (connections, egress policy, email) have all landed. What is
still designed-and-unbuilt is called out where it appears.
:::

## One platform, N deployments

Each app gets **its own kernel-runtime deployment**, hosting that app's scopes.
Different apps are separate deployments with separate storage namespaces. It's tempting
to read that as *every app re-erects the whole platform*. It doesn't — and the split
between what's shared and what isn't is the design:

| | Shared — the platform owns it | Per-app |
|---|---|---|
| **Routing** | Resolves `hostname → (tenant, scope, vertical, surface)`, then dispatches | The surfaces a manifest declares |
| **Custom domains** | Hostname issuance, DNS validation, certificate lifecycle | — |
| **Tenancy** | Tenant registry, scope directory, provisioning lifecycle | — |
| **Identity** | Principal derivation, capability minting, the sign-in client an install gets at its issuer, the persona issuer a seeded preview signs in through | The [sign-in adapters](/concepts/identity) the app mounts, and their routes |
| **Entitlements** | The entitlement store, operation gate and scope-local projection | The `entitlementKey` each manifest declares; how its plan and quota are used |
| **History & analytics** | The event spine and its history tier | — |
| **Copies** | Snapshots, forks, per-PR previews, per-scope PITR, directory backup/restore | — |
| **The outside world** | Connections and their sealed credentials, the outbound egress seam and its public-read class (D-86), the email relay, inbound mail on the platform's receiving subdomain ([mail-in](/connectors/mail-in)) | The declared allowlist, the connectors a manifest requires, and [connectors it ships itself](/connectors/your-own) |
| **Admin** | Directory, audit log, access log, ops-failure log; the [console](/platform/console) and the builder [dashboard](/platform/dashboard) | — |
| **Execution** | — | **The scope's code**: kernel + published modules + your modules, and their migrations |

Everything an app would hate to rebuild is already shared. The only per-app thing
is *the code that runs inside a scope*.

> **The scope's code is the app binary; the platform beneath it is one platform.**

So building a second app does not mean standing up a second Substrat. It means shipping
a second binary onto the same substrate — new modules, new vocabulary, new screens, against
the same tenancy, the same permission model, the same event spine, the same domains
machinery.

The platform also implements the deployment and lifecycle machinery for
[scope stores](/concepts/scope-stores): separate objects an app declares by binding
and driver. Their storage is included in full scope dumps, erasure, reaping and the
storage meter. **Hosted scope stores are not available yet.** One driver is registered,
`graph`, and it serves only the apps its registration names. Store-driver releases
have their own rollout and rollback, separate from an app's code release, and a release
is used only once staff have approved it. None is approved yet, so a hosted push declaring
a graph store passes the push check and is refused before anything is uploaded.

### Routing in a managed celld region

Every three minutes the control plane sends each configured region an encrypted
directory of hostnames and running releases for the tenant apps placed there.
The regional router looks up each request locally. It never asks the dashboard
to resolve a hostname. A missing entry returns 404. A region, its nodes and its keys are
registered once by staff in the control plane (Fleet → Regions) before any app is placed there.

The router allows 90 seconds for delivery after the control plane encrypts the
snapshot. It uses the time the build **started** to order snapshots, so a slow
build cannot overwrite a newer one. If 45 minutes pass from that start time
without a replacement, the router stops serving those routes.

A release that needs something the region does not run yet is not sent there. Each scope there goes on
being served the release it already runs. A scope that has never run there is left out of the
directory until the region can run its release.

An app running in a region starts with only what the region binds for it. The region does not offer
models (`ai`), files, mail or telemetry, and it binds none of them: the bindings are absent, not stood
in for, so code that asks whether a binding is there degrades as it does anywhere the binding is not
set. One plain value in the app's environment names these four, for code that wants to say so.

## Why the deployments don't merge

The obvious follow-up: if the platform is shared anyway, why not run every app's modules
in **one** deployment and let entitlements decide which are active per scope?

It's a coherent design — it's how ordinary multi-tenant SaaS works — and it is rejected, for
one reason that dominates the others:

- **Migrations would be globally ordered across unrelated apps.** Every scope would
  carry every app's modules, and module registration order is a
  [migration-ordering contract](/concepts/modules). A change to *another* app's
  migration list would touch *your* scopes.
- **Blast radius would merge.** A bad deploy of someone else's module code would take down
  your scopes.
- **Upgrades would go lockstep.** A shared binary means every app upgrades together —
  so you could not stay on v2 of a published module while another app moves to v3. Apps on
  Substrat are often owned by *different companies*. Forcing one to upgrade because another
  shipped is the forced-upgrade treadmill that has degraded every extensible business
  platform that tried it.

The shared-bundle alternative also trades a **structural** guarantee for a **configuration**
guarantee — isolation would hold because the entitlement config says so, rather than because
nothing is addressable. Substrat consistently refuses that trade: app code never gets a
raw handle to the storage namespace, it gets a
[capability stub](/concepts/scope-host) for one scope, so cross-scope access isn't *denied* —
it's *unreachable*.

## Scope lifecycle

`provisioning → active ⇄ suspended`, then `→ archived → reaped`

Provisioning is idempotent and journaled, safe to re-run and safe to drive from a
reconciliation sweep ([Tenants & scopes](/concepts/tenancy)). Provisioning requires an
existing **active tenant** — a scope can never be orphaned. A provisioned scope serves
nothing until it is **activated**. The rest of the lifecycle is control-plane work; every
transition is validated (an illegal one fails closed) and audited:

- **Suspend** fails `getScope` closed for that scope; suspending a **tenant** does the same
  for every scope under it, without touching their rows. It's how an incident or a
  non-payment is contained without deleting anything — the same fail-closed path that stops
  a confused-deputy bug.
- **Archive** stops the scope serving and nothing more: it is a status change, the scope's
  storage stays where it is, and **un-archive** returns it to `active` with its data intact. A
  scope can be archived from `provisioning` too — that is how a failed or stuck provision is
  abandoned — and the archive records the status it left.
- **An archived app keeps its platform address.** The name stays in the directory: it serves
  nothing, it is left out of hostname lists unless asked for, and only the same team can bind it
  again, to this app by un-archiving it or to another app. Custom domains, preview and environment
  names, and names removed by hand from a live app are not kept. Platform staff can release a kept
  name, which is logged. When a whole team has been deleted, another team can bind the name once
  twelve months have passed since the app was archived.
- **A team keeps at most 20 such addresses.** Archiving an app is never refused because of it: at
  the limit, the address kept longest is released, and another team can then take it. An archive
  releases no more addresses than it adds, and never one of its own. The dialogs that archive or
  delete an app name what will be released first, and each release is logged. Platform staff can
  raise the number for one team. An address that becomes active only after its app was archived is
  kept too, without releasing another, so a team can be one over the limit for each such address.
- **Reap** is what releases the storage. Only an archived scope can be reaped. Staff reap one by
  hand, which is refused while the scope still holds a hostname (a kept address does not count).
  Reaping a deleted tenant archives and reaps each of its scopes. Those reaps, and the retention
  sweep's, release every hostname the scope still holds first, except a kept address. The sweep reaps archived scopes when a deployment opts in with a retention window (`reapArchivedAfterDays`; on the
  hosted control plane, `SCOPE_RETENTION_DAYS`, ASCII decimal digits only, from 1 to 3,650,000 days, with spaces around them allowed) and a scope has been archived longer than it, and a whole copy of an app taken since its archive stands; one without a copy stays archived and is reported to staff.
  Without a window, an archived scope of a live tenant stays, and stays metered, until someone reaps it. A setting of `0`, or
  one that is not plain digits (`1.0`, `+1`, `1e1`, `0x1e`) or is over 3,650,000, is no window: a window of 0 would erase a scope on the
  pass after it is archived. A
  deleted tenant has a window of its own (`TENANT_RETENTION_DAYS`), which takes its scopes with it.
  The reap wipes the scope's database, and the directory row stays as a tombstone, with the
  audit trail and the burned slug. The event history already shipped to the history tier is
  not touched. Reaped is terminal.
- **Storage is metered until reap.** The [storage gauge](/book/14-metering-and-billing) counts every
  scope that holds data, archived and suspended ones included, because their bytes are still
  there. A scope archived straight from `provisioning` never held data and is not counted.
- **Jurisdiction is immutable.** Fixed at provisioning; a scope's execution domain can never
  relocate. There is no edit affordance because there is no edit.

## Asking the platform for something: intents, not calls {#platform-intents}

::: info Target architecture
This page describes what runs today. `ctx.requestPlatform` stays. What changes is who delivers an
intent once it has committed: a broker per tenant and app, in place of the control plane's drain
and its periodic sweep. Until that is the path for every tenant, a scope the broker does not serve
refuses a new intent when 32 are pending, and a batch has to be written against that limit.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#5-delivery-the-broker).
:::

An app sometimes needs a privileged action it structurally cannot perform: provision a
sibling scope (a new Manyfold "site"), send mail, reach a third party. The obvious design is
an upward call — the app holds a platform credential and invokes the control plane. It
is rejected for the same reason the shared bundle above is: a credential in app code is
a configuration guarantee, and the whole point is that the reach should not exist.

Instead the app **enqueues an intent** into its own scope, and the platform comes and
gets it:

```ts
// inside an operation, AFTER the vertical's own permission check
const id = ctx.requestPlatform({
  kind: 'provision-sibling',
  payload: { slug, name, owner: principal },
});
```

- The row lands in this scope's `_substrat_platform_requests` spine table, **atomic with the
  operation** — if the handler throws, the intent never happened.
- Origin fields (`id`, `requestedAt`, `requestedBy`) are stamped kernel-side, exactly as an
  event envelope is. The app cannot claim to be someone else.
- The platform's drain reads that scope's DO, so it **knows the tenant inherently** — the
  tenant is not in the payload and cannot be forged into it.
- `kind` selects the platform-side handler, which validates the payload. To the kernel the
  payload is opaque, like an event's. A kind is a name: one over 256 UTF-8 bytes
  (`MAX_PLATFORM_REQUEST_KIND_BYTES`) is refused.
- A scope may hold at most `MAX_PENDING_PLATFORM_REQUESTS` (32) pending intents; past that
  `requestPlatform` throws. A stuck or runaway app cannot flood the drain, and an intent that has waited past the longest
  wait its kind has (and a day) is filed once, per scope and kind, as a staff ops failure naming the
  kind, the age and how many wait. Nothing is settled, retried or dropped by it. While a team's allowance pause holds an
  intent (mail, a connector call or a queued peer call), it is not filed, however long it has waited. The
  cap gives way for a scope the delivery broker serves live in production: such a scope is refused at
  no count, because the broker paces delivery itself. The app's script must have been uploaded with
  the platform's broker, and by a platform that lifts the cap; an older script keeps the 32 until it is
  uploaded again. The app that issues a tenant's sign-ins keeps the 32 while the broker carries its
  mail, and so does a scope in shadow or in a named environment.

Authorization is the app's; isolation is the platform's. That split is why the intent is
enqueued *after* the app's own `ctx.check`.

On a hosted request, the app flags a newly queued intent in its response, naming the
scope the intent went into. The router then asks the control plane to drain in the
background. The control plane always drains the scope the router resolved, and drains the
named one too when both are live installs (active, not a preview or a fork) of the same
tenant and app. It re-derives both from the directory, so the flag carries no
authority. This usually reduces the wait to seconds without holding up the response.

The flag is only a shortcut. A hosted scope also asks for itself: two seconds after the commit its
alarm asks the control plane to drain it, and it asks again, at most 15 minutes apart, while an intent
is pending. So a notification that fails, or work queued by a schedule with no request behind it,
does not wait for the next pass. The periodic sweep is the net behind both. It runs an intent still
pending an hour after it was made, one the scope never asked about, and the intents of a scope that
holds 16 or more.

**And the outcome comes back.** `ctx.platformRequests(filter)` reads this scope's own intent
journal — newest first, filterable by `kind` and `status` — returning the same record the
platform settled, with its `result` or `lastError`. That read exists for one concrete reason:
a contract whose signature request settled `failed` can say so on its own screen, instead of
showing a document that appears to be out for signature and is not. The kernel owns every
write to the table, so a status is only ever the platform's answer. The one row it did not
write is one a restored dump brought in, and such a row may not decode: it is still returned
beside every other intent, carrying a `decodeError` that names the columns that did not, and
the drain settles it `failed` rather than act on what it could not read.

## Scheduled work {#scheduled-work}

The platform runs one recurring pass — the **platform sweep** — that does every unit of
scheduled work the system has, in a fixed order: reconciling stragglers' migrations (only
for a host that runs the modules itself; a hosted app migrates in its own deployment),
draining retryable effects and pending platform intents, sampling scope storage for the
stored gauge, re-running the provision hook where the version a scope runs has moved past
the one it was provisioned against, running each app's declared
[`schedules`](/concepts/modules#recurring-work-schedules), judging its declared freshness
expectations, reaping expired previews and long-archived scopes and lapsed tenants,
reconciling connectors, delivering events one app imports from another, draining each scope's
domain events to Tier 2 through the injected `EventSink` — absent a sink, nothing drains — and
pruning outbox rows drained more than 90 days ago ([what the prune keeps](/concepts/events#drain)).
Retention and the daily usage readings follow. The staff access log and the directory's own logs
ship last. The hosted control plane reconciles connectors after all of these instead, so that one
connection's failure cannot stop the rest of the pass. The full list with what each phase skips is on the [`platform-sweep.ts` row](/reference/kernel).
When a deployment configures the recorder, some phases leave a durable record that the console and
`/sweep-runs` read: each live connection swept, each schedule run, each freshness verdict, each
app-to-app event edge. The hosted control plane adds one row per pass with the intent drain's
totals. The rest report through the pass's own summary.

The pass is *the scheduler's unit of work*; it holds no timer of its own. A deployment with a directory
drives it: a node server calls `startPlatformSweeper` at boot, the hosted control plane runs
it from a 15-minute cron, and `definePlatformSweeperDO` is the alarm-driven trigger for a Cloudflare deployment that holds its own directory. An app deployed into the dispatch
namespace (which does not honour `wrangler` crons) does not run the platform sweep at all. It
runs a **scope sweeper** (`defineScopeSweeperDO`, bound as `SWEEPER`; the uploader supplies
one when the app declares schedules and exports none). That sweeper is a singleton
alarm that walks its own roster of scopes and runs `drainDue` and the due schedules for
each.

A team whose background work is paused at its free allowance, or held at its serving ceiling (D-88),
has that work wait rather than fail. Its app's schedules, connector sweeps, inbound mail delivery and
queued mail, connector and peer calls are left due and unclaimed, so no attempt is spent. They run on
the first pass after the hold ends. A deployment turns each hold on for itself.

On the hosted control plane a pass first claims its cron slot. A slot that already ran, or one that
arrives while another pass holds the claim, does nothing, and the next slot picks up what is pending.
The claim is a guard, not a guarantee: it ends by itself after 13 minutes, and a pass that cannot ask
for it runs anyway.

On the hosted platform, much of this work runs from the object that owns it when it falls due, and the
pass only checks that nothing was left:

- **A scope's own alarm** asks for its pending intents, as described above. It also runs the scope's
  [purges](/concepts/archive-and-trash) and its schedules, both those with a fixed cadence and those
  declared `due: 'event'`. The app's scope sweeper is the net behind it, and runs them itself for a
  script uploaded before the platform did this.
- **A tenant's own alarm** runs the tenant's reaps (expired previews, long-archived scopes and the
  tenant itself once deleted), reads its scopes' storage, and tries again a lifecycle change or an
  erasure that an app's deployment has not confirmed.
- **The pass** keeps the rest. A deployment can hand over more, one kind of work at a time, among them
  the provision reconcile and each connection's sweep.

**Who ships a scope's events to Tier 2.** The pass does, as listed above, unless the
delivery broker serves the scope and the platform has also given it that scope's lake, which it
decides per tenant or app. The lake is then one more subscriber of the app's broker: the scope hands
each event to the broker, and the broker asks the platform to ship it. The ship runs through the
scope's drain object and seals payloads as the drain does. For an app the platform lists, the broker
ships from the app's own script instead: the platform still seals the payloads, and the keys never
leave it.

The pass ships nothing itself for such a scope. It hands the scope to its drain object, which leaves
events younger than ten minutes to the broker and ships older ones as a backstop. For an app the
platform names, and a script new enough to do its part, the pass normally visits such a scope for its
events only during one hour of the day. Outside it the scope asks its drain object itself once an
event is ten minutes old, and its own alarm prunes what was shipped more than 90 days ago.

The platform can also retire the drain for such a scope, per tenant or app, once its version is
recorded as handing all its work to the broker. Then only the broker ships the scope's events and runs its
intents. The pass still runs the intents of a scope that is filling up toward the cap.

All of this covers production. A named environment that has connections of its own needs a second
opt-in, also per tenant or app, on top of the first; until then the pass ships its events. A preview
without connections of its own is not on the broker at all.

Whichever path ships them, events are marked shipped in the scope only after a send, and every
drain reads only events not yet marked. So a path that runs later skips what another has
already shipped. A send whose mark is lost is sent again, so the stream can receive an event
more than once. A scope taken off the broker goes back to the pass from its next run.

Because module operations run in the app's own runtime — where its code and its
scopes' data live — an app's **schedules** run there, from the scope's alarm or the app's sweeper,
not in the control plane (whose scope storage is empty by design). The control plane does
the platform-side work instead, in its pass or on a tenant's alarm: it reaches each scope over the
app's `/internal` surface to drain its intents, sample its storage, reconcile its provision and reap
it. A due operation is invoked under a system actor either way, and its outcome is recorded per scope.
For each app that declares schedules, the sweeper still walks the app's live scopes, runs what is due
and no alarm has taken, and steps over a scope that fails rather than letting it sink the pass. A
schedule fires no more often than its cadence, tracked per scope; a fork or snapshot is skipped, so a
test copy never runs real recurring side effects.

### Heavy work in a container {#container-passes}

Work a worker cannot do, such as an hour of audio encoding, is a [job run](/concepts/attachments)
whose passes the platform runs in a container (D-85). The app declares the job on its module
as usual, and places it in `package.json` under `substrat.jobs`: a curated runtime (`node24`, or
`node24-ffmpeg`), an instance size, a pass deadline and the entry whose default export is
`containerPass(handler)` from `@substrat-run/kernel/container-pass`. `substrat push` bundles each
entry into the release, and the upload adds the platform's pass box to the app's own script, so
an app deploys no service and builds no image. A pass carries what it imports and nothing more
(a pass that does nothing is about 10 KB), up to 5 MB each; a large tool belongs in the runtime
image. `substrat push --check` bundles every pass the same way, so a pass over the cap, or one that
does not bundle, is refused there in the push's own words.

The scope's drive claims a run and hands its pass to the box, which starts a container with no
network of its own. The pass reaches its run only through one door, served by the app's own
scope host: its payload, its steps' memos, its files (as `system:<module>`, holding only the keys
the job declares, listed in `PERMISSIONS.md`), and its end, which writes `job.run-ended` with the
run's result. A pass past its deadline is failed and its container destroyed, and the run retries
as any job does. A job that declares `publicRead` may also `GET` or `HEAD` public hosts with no
credentials, capped and logged; everything else its container asks for is refused. Locally the
same pass runs in process against the same door (`localContainerPasses`), and each job may be given
its own `fetch` for what lies outside it, so a job with a public read and one without run as they
would hosted.

**What a pass costs.** A pass is priced like the rest of a team's platform usage: Cloudflare's list
price for what its instance size holds (its vCPU, memory and disk) for as long as it ran, times the
markup the platform's schedule sets for the team, which is 100 % by default and 0 % in a preview.
Memory and disk are priced as Cloudflare bills them; CPU is priced as if the pass's vCPU were busy
the whole time, so the figure is an upper bound of what Cloudflare bills on active CPU. What a pass
reads from public hosts is counted on it but not priced. Where the platform records passes, a pass
that ends, however it ends (its commit, its failure, its container vanishing, or an erasure that
ended its run), is recorded with its duration, its outcome and its reads per host, and that record is
kept for good. Where the platform also has the pass ledger on, `GET /tenants/:tenantId/container-passes`
lists a team's passes with their price, a few minutes after each ends. A pass's price is a per-pass view of
the container usage already in the team's [platform usage](/reference/control-plane-api), never
added to it.

## Entitlements gate operations and carry plans

Every [manifest](/concepts/modules) declares an `entitlementKey`. The platform holds a set of
entitlements per tenant, and checks it **when a scope invokes an operation** — default-deny,
uncached today (a DO-cached variant is an open benchmark).

A module's handlers are registered with the deployment, but an invocation whose tenant
lacks its key is refused as `not_found` before the handler runs. A revoke or expiry therefore
takes effect at the operation boundary without redeploying the app. A module's own
declared schedule, invoked through its system door, is the exception: its system grant is
the switch, so background cleanup does not stop when a tenant's entitlement expires.

**The flag also carries a plan.** An entitlement is not only an on/off SKU: a grant carries
a `plan` (the tier), a `quota` and an `expiresAt`, which an app reads at request time
through `ctx.entitlement(key)` / `ctx.entitlements()` to gate features and enforce quota
*within* a module it already holds. Entitlements are an operation gate **and** a
feature/plan surface. The kernel enforces two things itself: presence (the gate above)
and **expiry**, which fails closed at the gate exactly as a revoke would; `quota` and `plan`
are expression only — the app
reads the number and enforces its own meaning. For a **hosted** app these are read from a
**scope-local projection**, so gating a feature needs no control-plane binding. It is the same
mechanism as the operation gate and, like it, **uncached today** (a DO-cached variant is the open
benchmark). The gate in a hosted scope starts once the platform has written that projection; a scope
that has never been sent one refuses nothing on entitlements.

## Why the admin console isn't an app

Substrat's admin surface — provisioning scopes, suspending tenants, granting entitlements —
runs **outside** the module system, and this is worth understanding because it's a good test
of whether the isolation story is real.

A super-admin, by definition, acts across every tenant. So: could you just build it as an
app, with the platform as its own tenant?

**No — and not because it would be dangerous. Because it would be inert.** An app's code
reaches data through exactly one path: a capability stub for one `(tenant, scope)` pair that
the kernel minted for it. It holds no handle to the storage namespace and no way to name a
scope it wasn't invoked for — including, in production, scopes belonging to *other apps'
deployments*, which it cannot address at all. An admin app would sit there with no way
to reach the thing it exists to manage. To give it that reach you'd have to build a
privileged out-of-band path — which is the control plane, arrived at by a longer road.

This is the isolation guarantee doing its job on its own author. The interesting half:
*record-keeping* about tenants — who they are, which plan, what staff did — is ordinary
scope-shaped data, and can perfectly well be an app on Substrat like any other. It's
*acting* across tenants that cannot be.

## What this means for you

- **Don't build tenancy, domains, audit, or identity.** They're below you. Apps that
  rebuild them are a smell that the kernel drew a line wrong. Authentication in particular is
  a swappable edge adapter — see [authentication &amp; identity](/concepts/identity).
- **Your scopes carry your code only.** Your migrations are ordered against your modules and
  the published modules you depend on — never against a stranger's app.
- **You upgrade on your schedule.** Per-app deployments exist so that published module versions,
  migrations, and blast radius stay yours.
- **Declare an `entitlementKey` and mean it.** It is the unit at which your module is sold,
  licensed, and switched off.

See [Tenants & scopes](/concepts/tenancy) for the entities and addressing model, and
[Modules & the manifest](/concepts/modules) for what a deployment is made of.
