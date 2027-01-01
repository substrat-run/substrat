# @substrat-run/control-plane-api

The **HTTP surface over [`HostAdmin`](/reference/kernel)** — the audited control-plane
transport (control-plane.md §4.5). It is the seam between the platform's admin
operations (provision a scope, bind a hostname, grant a role, deploy an app) and
whatever runs them: the CLI, the Console, and the Dashboard all call this one surface.

It is a **transport, not a source of truth**. Every route lands on a `HostAdmin` method,
every mutation is audited there, and the same API runs over any scope host — the
[pure-SQLite adapter](/reference/adapter-sqlite) in CI, [Durable Objects](/reference/adapter-cloudflare)
in production.

```sh
pnpm add @substrat-run/control-plane-api
```

## `createControlPlaneApi`

A [Hono](https://hono.dev) app that exposes `HostAdmin` over HTTP, with authentication and
the audit trail wired in. It takes a `ScopeHost` (whose `.admin` is the `HostAdmin` it
projects) plus the auth, deploy, and observability seams, and returns a plain Hono app you
serve on Node, Workers, or in tests:

```ts
import { createControlPlaneApi } from '@substrat-run/control-plane-api';

const app = createControlPlaneApi({ host /* ScopeHost */, /* auth, deploy, … */ });
export default app;
```

Every request is authenticated to a **`PlatformActorId`** (staff SSO/session) or a
**builder** principal (a scoped push token), and that actor is the same one `HostAdmin`
stamps into every audit row — the transport never invents authority, it carries it.

## The surface

Route groups map one-to-one onto the `HostAdmin` capability groups:

- **Tenants** — `/tenants` (+ `/status`, `/reap`, `/identities`, `/entitlements`): the
  tenant registry, lifecycle, identity links, and per-tenant SKU grants.
- **Scopes** — `/scopes`, `/tenants/:t/scopes/:s` and its lifecycle verbs (`configure`,
  `version`, `snapshots`, `expires-at`, `restore`, `rewind`, `bookmarks`, `migrations`,
  `migration-status`, `reap`), an auth server's own way back for staff (`issuer-rewind`: its points and
  what is still to do, then `point`, `:rewindId/settle` and `end-everything`; `rewind` refuses one), the
  read-only data window (`tables`, `tables/:table`, `query`, `export`, `health`, and the
  six event reads over it — `history`, one record's story; `facets`, the outbox narrowed,
  grouped and counted; `cause` and `effects`, one event walked backwards to what started it
  or forwards to what it set off; `invocation`, everything one call recorded, which is the
  grouping neither walk can reach; `dead-letters`, every delivery in the scope that gave up,
  newest event first; `lifecycle-flow`, a POST carrying one entity's declared lifecycle,
  which the scope's outbox is replayed against for the process map — edge counts, instances
  per state, time in state, the longest stuck, the funnel; `operation-series`, a POST carrying
  `(entityType, operation)` pairs and a window of at most seven days, answered with the calls
  that made each move per time bucket — Pulse's business volumes), and `/fleet/migrations`
  (which answers `501` on a control plane that runs no app modules, the hosted one included,
  because nothing records the migrations a hosted app has run). The table, query, health,
  denial and event reads (`tables`, `tables/:table`, `query`, `health`, `denials`,
  `denials/summary`, `capabilities`, `history`, `facets`, `cause`, `effects`, `invocation`, `dead-letters`, `lifecycle-flow`, `operation-series`) run one ladder: resolve the
  scope record, then ask the app's own `/internal/*` route when one is bound and the
  co-located host otherwise. The app's answer is relayed as it came, with one
  exception: a `facets` answer is normalized, and a payload grouping from an app whose
  kernel predates #1762 is refused — no buckets, the events counted in `withheldPersonal`,
  and `withheldReason: 'vertical-predates-rule'` — since that kernel groups personal data.
  On the delegated branch the transport writes the K-24
  access row itself, through `HostAdmin.recordDelegatedRead`, so an auditor cannot tell
  which branch served a read from the row it left. A `facets` row also records the
  answer's `withheldPersonal` and any `withheldReason`, on both branches. Two scope reads sit outside that
  ladder on purpose: `export` always goes through `HostAdmin.exportScope` first, because
  that is the call that writes its access-log entry (the app supplies only the bytes
  when one is bound), and `migrations` is schema metadata, read from whichever side holds
  it with no access row at all.
  `migration-status` asks the app for its journal, under a five second deadline, and compares it
  with the migration list the running version was pushed with: `{ known: true, applied, total,
  missing, versionId, version }`, or `{ known: false, reason }` with `no-deployment`,
  `version-unnamed`, `no-migration-list`, `app-no-answer` or `app-refused`. A scope migrates on
  its next use, so a missing entry is not by itself a failure, and a full count does not say the
  scope is healthy. It runs no migration and stores nothing.
  Two routes are forwarded to the scope's own [app host](/reference/vertical-host)
  rather than answered from the directory: `GET …/owner-seat` reads whether the instance's
  owner seat has been claimed, and `POST …/owner-claim` mints the short-lived claim link
  (`201`), addressed to the scope's bound `app` hostname. `owner-claim` answers `409` when
  no hostname is bound or the seat is already claimed; either route answers `501` when the
  scope is bound to no app (with the diagnosis) or the bound app keeps no owner
  seat — both callbacks are optional in [`vertical-host`](/reference/vertical-host), and the
  app's own status is forwarded unchanged.
  The member routes are forwarded the same way: `GET …/members` (the roster),
  `POST …/members` with `{ roleKey, email? }` (an invite: `201` and a one-time accept link on
  the scope's `app` hostname), `POST …/members/:principal/role` with `{ from, to }`, and
  `POST …/members/:principal/remove`. A change is made **as the person** the tenant credential
  was minted for, and the app bounds it by what that person holds in the instance. A
  credential naming nobody (a builder, staff, or a tenant token minted without a person) is
  refused `403` on the three writes; the roster still reads. Each write leaves two
  `manageScopeMember` rows on the admin log, the intent and then `applied`, `refused` or
  `failed`, paired by the `operationId` a refusal also answers with. The app's own status (`403` past the person's authority, `409` for the owner
  of record, `501` for an app that declares no member roles) is forwarded unchanged.
  A third, `POST …/owner-transfer` with `{ from, to }`, hands the owner seat to another member
  of the instance. It is **staff-only**: a tenant credential or a builder is refused `403`.
  The app moves its owner of record, seats `to` in the owner role, revokes `from`'s,
  and closes the hand-over. A repeat after that answers `outcome: 'done'` and changes nothing. It refuses with `409`, changing nothing, when the seat is still unclaimed, `from`
  is not the owner of record, no login is bound to `to`, `to` holds no role in the instance
  (grant one first: an entity-narrowed grant is not a role), or another hand-over on the same
  instance is still unfinished (resend that one first). It answers `501`, changing nothing, for
  a scope no app serves or an app that keeps no owner seat, for a deployment whose scope host
  cannot seat a new owner (redeploy it), and for one whose scope host cannot judge the new owner's
  seat as a person's: an adapter older than the `@substrat-run/vertical-host` beside it, which
  is upgraded with it (#2531). A hand-over that can no longer finish,
  because `to` was removed after it started, is refused on every resend and blocks any other.
  Staff close it with `{ from, to, abandon: true }` on the same route. It closes only that open
  hand-over, and only when it is wedged like this — one that can still finish is refused
  ("resend it instead"). It seats and revokes nothing, and leaves the owner of record on `to`, from where a new
  hand-over starts. The original `from` keeps any owner seat it still holds, since the abandon
  revoked nothing; the next owner removes it in the app. Its rows carry `abandon: true`. Every attempt writes two
  `transferOwner` rows to the admin log, paired by the `operationId` the route answers with:
  an `intent` before the app is asked, then `applied`, `refused` or `failed`. A `failed`
  hand-over may have stopped part-way, and sending the same request again completes it.
  **When an outcome row cannot be written** (on either route), the answer still reflects what
  the app did. A refusal or failure keeps the app's own status, and the missing row
  is logged as `audit-outcome-unrecorded` with the `operationId`. A change that went through
  is answered as the success it is (`200`, or `201` for an invite, with the result: an invite
  keeps its accept link), carrying `auditWarning` beside the `operationId` every answer
  carries. A client shows the warning and does not offer the change again. The call to the
  app has a 60 s deadline: past it the route answers `504`, audited `failed`. The
  platform's scheduled pass closes an intent that still has no outcome an hour later. It
  writes an `unknown` row, saying the log cannot tell whether the change happened, and an
  ops-failure row that the staff failure digest reports, both in one transaction, and only if
  no outcome exists by then. A real outcome that lands later is still recorded. Every reader
  resolves an operation by priority, never by row order or timestamp: a real outcome
  (`applied`, `refused`, `failed`) beats `unknown`, and two real outcomes for one operation
  read `conflicting` and are logged, never guessed past. An operation is its action, its
  `operationId`, its tenant and its scope.
  The schedule and peer kill switches (`revokeFromSystem`, `restoreToSystem`, `revokeFromPeer`,
  `restoreToPeer`) are audited the same way: a refused switch whose outcome row cannot be
  written still answers its own error, a switch that moved answers success with
  `auditWarning`, and the scheduled pass closes the intent as `unknown`.
  `GET /admin-log` returns the rows as written, and gives each row of these six actions an
  `audited` field: its `operationId`, the `outcome` the operation stands at (`pending` until
  it has one), and `superseded` on an `unknown` a real outcome beat. Each page is resolved
  with one batched read of its own operations through an index on the operation id. The
  console shows the same reading. `?vertical=<app>` narrows the log to one app's rows: a scope's
  lifecycle rows carry its app, so `?vertical=<app>&action=provisionScope` answers what was
  installed of the app and when (K-68). The failure digest leaves out an `unknown` whose operation
  has since recorded one real outcome.
  The answer's `fromRevoked` is about the instance's own owner seat only. `false` means `from`
  held none there; if `from` holds the owner role at the tenant level, that grant is untouched
  and still applies, and it is taken back through the tenant's role assignments.
- **Apps** — `/verticals` (+ `versions`, `versions/:id/admit`|`reject`, `channels`,
  `channels/:c/promote`, `deploy`, `instances`, `listing`, `publish-request`,
  `install-block`): the registry, admission, promotion, and the deploy path. A staff or
  service caller may narrow `GET /verticals` to one tenant's slice — `?ownerTenant=<id>` for
  what it owns, `?visibleTo=<id>` to add the published tier, which is what its install
  catalog shows; both only narrow, and both are ignored for a builder session, whose list is
  already fixed to what it owns. An app has one
  channel — `prod` ([dev/staging retired](/concepts/deploying#the-one-channel-prod)); `channels/:c/promote`
  refuses a non-`prod` channel with a `400`. `GET /verticals/:slug/egress` (staff-only, like
  the other observability reads) lays each deployed version's *observed* outbound hosts
  beside the ones it *declared* ([D-46](/platform/control-plane)), so an admit decision can
  see the difference; `?hours=` (1–72, default 24) and `?limit=` (1–1000, default 500) bound the read, and the
  report says out loud when it is sampled or truncated — an absent host is not proof a
  version never called it. `501` on a control plane with no observed-egress seam.
- **Hostnames** — `/hostnames` (+ `/status`, `/verify`): the K-26 hostname map and its
  Cloudflare-for-SaaS issuance/verification.
- **Connections** — `/tenants/:t/connections` (+ `/verify`, `/credential`, `/activity`,
  `/connection-grants`): the integrations hub. A credential is *verified against the
  provider* when it is connected rather than merely stored, `/credential` says which one is
  loaded without revealing it, and `/activity` reads what the connection actually did.
  `GET /tenants/:t/connections/:id/shares` lists the scopes one of the tenant's connections is
  shared with (D-99, #4823); `PUT …/shares/:scopeId` with `{ sharedBy }` shares it, refused unless
  `sharedBy` is the person who made the connection, and `DELETE …/shares/:scopeId` ends that scope's
  use at once. Tenant-callable: the dashboard checks the person's right first and names them.
- **An app's machine client** — `POST /tenants/:t/scopes/:s/machine-client` converges the app's
  machine client at its team auth-server on what the running version declares in
  `substrat.issuerScopes` (registered, re-scoped, or removed when it declares none), and `DELETE`
  removes it at the auth-server its body names (`{ issuerScopeId }`, for an Identity change or a
  delete) (#3134). The converge names no scopes and no issuer: those come from the registry and the
  platform's record of the install. The answer never carries the client's secret, which goes to the
  app's own `/internal/configure` alone. Suspending an app pauses its machine client, and
  unsuspending resumes the same one.
- **Staff reads** — `GET /tenants/:t/scopes/:s/staff-reads/:name` (staff only) runs a read the app
  declares it serves to staff (`staffReads` on its platform surface) for one scope (#4737). The
  name is lower-case letters, digits and hyphens, GET only, with a bounded number of query
  parameters. The scope is checked against its tenant first, and the read leaves two access rows
  naming the staff member, one before the app is asked and one with the outcome.
- **Named environments** — an app's own builder may set a named environment's settings, peer pairs
  and recordings (`PUT`/`DELETE /verticals/:slug/environments/:name/settings/:key`, `…/peer-pairs/…`,
  `…/peer-recordings/…`, `…/connector-recordings/:provider`), as staff may (#4482). Making a peer
  pairing is refused unless the control plane's `ENVIRONMENT_PAIRED_PEER_CALLS` switch is on, which
  no environment sets, and choosing recorded connections needs `ENVIRONMENT_RECORDED_CONNECTIONS`,
  on in the test environment only; taking either away is never refused.
- **Copies and erasure** — `/directory/backups` and `/directory/restore` for the directory
  itself, `/scopes/:s/backups` and `/snapshots` for a scope. A scope backup is stored as
  entries: its pages, and the writes caught while it was taken. `POST
  /scopes/:s/backups/:capturedAt/restore` loads one back into the scope, entry by entry, and
  is what a reap's `backupRef` names. With `{ "sourceScopeId" }` it loads a backup of another
  scope of the tenant instead, so a reaped scope's backup lands in a new scope. A backup that does not say which indexes, triggers and views the scope had is refused; `{ "acceptSchemaLoss": { "reason" } }` loads it anyway, as it does on `POST /scopes/:s/restore`, and the admin row records the reason. A backup with cells that hold no value is refused too, naming each table and column; `{ "acceptEmptyCells": { "reason" } }`, on either route and from platform staff only, loads those cells as `NULL`, and the answer and the admin row name the columns. A column that must hold a value (`NOT NULL`, or part of the primary key), and any such cell in a scope store, refuses the backup whatever is accepted. A restore whose stores a job stages carries both again on the call that finishes it. That call is the one that judges the cells, so after a refusal there the stores are staged again. Deleting a scope gives every backup of it an
  `expiresAt` 30 days on, unless it already has a sooner one, and the list shows it; an operator's
  retention window can delete a backup before that. `GET /scopes/:s/backups/:capturedAt` returns the whole
  dump only for a backup stored in one entry, and answers `413` for one stored in several. Then there is
  `/scopes/:s/subjects/:id/shred`, which redacts the spine payloads and destroys the sealing
  key in one audited, idempotent call — returning **a receipt the DSAR response is written
  from**. Deliberately staff-only: a builder forwards the request, the platform executes it.
  The body may name the person's sign-ins at the app, `{ "signIns": [{ "issuer", "sub" }] }`
  (at most 8): each scope store is then also asked to erase what it keeps under the pseudonymous
  id the platform signs for that person on a store call. A control plane that cannot compute it
  answers `503` before anything is erased. With no sign-in named, and a store to ask, the control
  plane finds them itself: the issuer the platform records for the scope, and each login the app's
  own directory binds to the person there. For a child scope it looks at the parent too, since the
  parent's sign-in is the one the child's store calls are made under. An app that cannot say (a deployment pushed before the
  lookup existed) leaves the erasure owed, with nothing erased; naming the sign-ins skips the lookup.
  Every other script that keeps sign-in records of the scope is asked as well, and what is found is kept
  with the owed erasure and erased from the stores at each try, also while a script has not answered.
  At an app that takes its people from this one, the store ids found for the person are kept with its
  owed erasure before its people door is asked, and the sign-ins the body names are used for its stores
  too, beside those found there. While they cannot be found or kept, the door is not asked and the
  erasure stays owed at that app. Naming sign-ins does not skip that lookup: an app whose deployment
  cannot answer it is pushed again. For a child scope among them, the ids its parent's logins give are
  kept with its owed erasure before anything is erased at the parent.
  An erasure that cannot finish for a reason that passes (a move or rollback holding the scope, a
  copy move in flight, a deployment or store out of reach) is **owed**: held before anything is
  erased, answered `202` with `{ owed, status }`, and tried again by the scheduled pass (15 minutes
  on, doubling, at most a day apart, never given up) until every copy has answered. A second request
  for the same person and scope answers the same row and tries at once. The request's own refusals (a
  malformed body or subject id, an unknown scope) are answered before anything is held and owe nothing.
  A refusal met once the erasure is under way is a copy's, a store's or a dependent's, so it never ends
  the erasure: the row settles only when the erasure lands or the scope is gone, and a refusal such as a
  copy's `403` or `404` files one ops failure at once. The row's reason is the status and the
  platform's own phrase for it, never the words a deployment or a store answered with. Once the scope's
  own erasure has landed, a dependent the try could not reach is on the receipt as `outstanding` and is
  finished by the dependents' own pass. `GET` on the same path answers `owed` with the row, `done` with
  the receipt (never an earlier erasure's, for one settled with its scope gone), or `none`; `GET /tenants/:t/erasures/owed` lists
  everything the tenant is owed, at its scopes and at its masters' dependents. Both are staff-only,
  and an erasure owed longer than a week files one ops failure, which the staff digest carries.
- **Email permission** — `GET /verticals/:slug/email-sender` reads `{ slug, emailSender }`;
  `POST` with `{ granted: boolean }` enables or disables transactional mail for every
  installation of the app. The owning team's dashboard manages this under
  **Settings → Permissions**; tenant credentials are checked against registry ownership,
  and staff retain an override. Deployment manifests cannot grant it.
- **Provisioner grant** — `/verticals/:slug/tenant-provisioner` remains staff-only.
- **Ownership history** — `GET /verticals/:slug/owners` (staff-only) lists every period of a
  slug's ownership, oldest first: the owning tenant (or none, for a platform app), from
  when, until when. A period opens when the slug is registered and closes when it is deleted,
  so a deleted slug still answers with its history. It takes the app's **full** slug and ignores
  the tenant pin: the pin resolves a bare name through the registry row, which a deleted slug no
  longer has. A bare name is read as a slug of its own, and one never registered answers with no
  periods. `501` on a control plane that keeps none.
- **Roles**, **admin-log**, **ops-failures**, **meters** (`/meters/requests` is the daily request count per tenant, app and scope, kept from the router's sampled datapoints: every count is an estimate, and the answer names which days have been read; `/meters/cloudflare-costs`, staff only, is the stored daily Cloudflare cost inputs row by row: a window larger than one page answers `truncated` with a `nextCursor`, which is passed back as `cursor` with the same filters until it is `null`, so no row is left behind the page cap; `/meters/days` is each tenant's scope and entitlement counts as the first scheduled pass of each day found them, kept, with the record of which days were taken; `/meters/scope-work`, staff only, is the rows each tenant's scope objects ran per UTC day, by origin and by what ran a declared schedule's work, the sweeper's pass on its fixed cadence or the scope's own due alarm, read live from Analytics Engine as estimates over at most 31 days, with each tenant's total and the fixed cadence's share of it; nothing is stored, so the window is what the dataset keeps, and it answers `501` on a control plane with no scope-work dataset named), **model-usage** (meter 3: the lines an app's model host raised as `model-usage` intents, listed and folded per tenant × model, each line priced at read time at the markup schedule's model-calls rate in force for its tenant on its day; `/model-usage/reconciliation` compares each closed UTC day of it with Cloudflare's AI Gateway and Workers AI analytics per tenant, scope and model, as matched, discrepancy, ledger-only or gateway-only, beside the calls nothing attributes), **platform-costs** (`/meters/platform-costs`, staff only: per tenant and per closed UTC day, the attributed Cloudflare cost at list price, the markup and the price side by side, each tenant's five costliest apps and its preview share, and the unattributed residual by why: `unmapped`, `platform`, `unknown`; `series` cuts each day again by billed dimension and by app, with the cost no tenant is charged per day: the dispatch-namespace scripts and R2 (each bucket's peak stored bytes and its class A and B operations, a tenant's own file bucket under that tenant and every other bucket under none, at list price before the free tier, Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15), which the console's cost chart reads; `r2` says per read day whether that day's R2 was read, with its cost, or null when it was not: R2 is counted only on read days, and a day read without it has R2 read again on a later pass while R2's analytics still answer for it (31 days); `?days=` 1–92, default 30, ending `?until=`, default yesterday), **markup-schedule** (staff only: `GET` lists the schedule, the owner's seed beneath the rows staff added, all of it or what can price one `tenantId`; `POST` adds one dated row, a default or an override per tenant, billed dimension and live or preview kind, never editing one, refusing a row that takes effect before today, and recording it in the admin log), and **observability**
  (`/observability/logs`, `/observability/metrics`, `/observability/metrics-series` —
  staff-only, script-grain, and `/observability/tenant-metrics`,
  `/observability/tenant-metrics-series`, `/observability/tenant-logs` — the only
  observability routes a non-staff builder may reach, because they answer about one
  tenant: a builder's tenant is forced from the principal, and a staff caller must name
  one, since answering fleet-wide on a forgotten parameter is the leak these exist to
  close; both log routes set `x-substrat-logs-incomplete: 1` beside the list when the page
  may be missing lines) — the permission surface, the append-only audit history, operational failures,
  billable readings, and fleet telemetry.
- **A team's free allowance** (D-88) — `GET /tenants/:tenantId/billing/allowance` is path-pinned
  like platform usage and priced the same way: the month's closed UTC days of platform usage plus
  its platform-provided model calls so far, at the platform's price, against the month's free
  allowance (5 USD). `?month=YYYY-MM`, default the current UTC month, back two months. It answers
  `usedUsd`, `remainingUsd` and `overUsd`, each part on its own (`platform`, `models`), and
  `lowerBound` while the month is not fully counted: the current month always, since a day is read
  only once it has closed. The allowance starts with December 2026: an earlier month in the window
  still answers its usage, with `allowanceUsd`, `remainingUsd` and `overUsd` all `null`. Price only:
  this read charges nothing. Usage over the allowance is charged monthly from January 2027. A team's month counts every tenant below it (D-80), the ones its
  managed tenants provisioned included: `managed` lists each one's `usedUsd`, already in the team's `usedUsd`, with `truncated` past 50 of them. A
  managed tenant's own read names the team at the root of its chain, which pays for it (`billedThrough`) and has no
  allowance of its own.
- **Changes past the allowance** (D-88) — while a team is past its current month's free allowance
  and holds no `payment-method` entitlement (a card on file), its own credential's push, deploy,
  promote, preview, environment, app registration, install (a new scope it creates, `POST /scopes`
  or `POST /tenants/:tenantId/scopes`) and new project are refused with a `forbidden`
  problem whose `reason` is `payment_required` and whose `detail` says what was used and to add a
  card in Billing. Apps already running keep serving, up to the serving ceiling. `GET /tenants/:tenantId/billing/change-standing`
  (path-pinned) answers `{ "open": true }` or that same refusal; the builder studio asks it before a
  turn, a preview, a release or a new project. A managed tenant is judged by the team at the root of
  its chain, that team's card and month, and its refusal says so. A usage read that fails lets the change
  through. The card is read on every change; the month is kept for 60 seconds per team, so a team that
  crosses its allowance can still make changes for up to a minute, while a card it adds counts at once.
  Behind the control plane's `BILLING_GATE=on`; unset, nothing is
  refused and every team reads open.
- **Tenant platform usage** — `GET /tenants/:tenantId/platform-usage` is path-pinned like
  metered usage, and priced: per closed UTC day (`?days=` 1–92, default 30, ending `?until=`,
  default yesterday) what the team's apps used of the platform (rows written and read, storage,
  requests, CPU, Durable Object requests, duration, and the Containers the platform ran for the
  team, such as builder sandboxes: CPU, memory, disk and egress) and what it would cost at the
  platform's price, by app and live or preview. It carries the price only, never the platform's cost or
  markup, and `chargedUsd` is `0`: this read charges nothing. `state` is `not-read` while the daily
  cost rollup has read no day of the window, `empty` when it has and the team used nothing,
  else `partial` or `complete`; a day not read yet carries nulls, never zeros. The rows an app's
  schedules ran on a fixed cadence are broken out of its rows written and read as `scheduledWakes`
  (rows written and read together, and their price), never charged on top: each keeps the price of
  the rows it came from, so the total is the same. It is an estimate from the scope objects' own
  count, and `scheduledWakesCounted` is `false` where it could not be read, when the rows keep them
  all. Workers Logs and
  traces volume is measured per app and installation (the staff `GET /meters/cloudflare-costs`
  rows `log_events`, `log_bytes`, `span_events`, `span_bytes`) but is not part of this answer yet:
  it is not priced until the platform decides who pays for a listed app's lines.
- **Tenant container passes** — `GET /tenants/:tenantId/container-passes?since=&until=` is
  path-pinned like platform usage: one page of the team's [container passes](/concepts/platform#container-passes),
  newest first, over at most 31 UTC days (`since` and `until` inclusive; `limit` 1–64, default 50;
  `cursor`, the `nextCursor` of the page before). Each pass carries its run, scope, app and version,
  job, runtime and instance size, start, end, duration, outcome (`committed`, `failed` or `lost`),
  `live` or `preview`, the bytes its public reads carried, and its price: Cloudflare's list price for
  what its instance holds for its duration, times the markup in force for the team and kind on the
  day it started. A pass whose scope no longer exists, such as a deleted preview's, has no kind to
  read: its kind and its price are `null`, never priced as live. A staff caller also sees the cost. It is read from the lake, so `consistency` is
  `eventual` and a pass shows a few minutes after it ends. It is a per-pass view of the container
  usage in platform usage above, never added to it. A control plane answers `501` unless it runs with
  the pass ledger on and the lake configured.
- **Tenant metered usage** — `GET /tenants/:tenantId/metered-usage` is a path-pinned,
  read-only answer for that tenant's dashboard owner or admin (the dashboard's **Billing**
  view). It meters usage and does not charge: it carries no prices, person or scope identifiers.
  It returns, for the last 30 closed UTC days, four sections, each with its own `state`
  (`complete`, `partial`, `truncated`, `empty`, `unavailable`, and for storage also `stale`,
  `failing` and `not-sampled`), a `lowerBound` flag and a breakdown by app:
  `storage` (the stored scope-database gauge), `requests` (estimated daily router requests, with
  `coveredDays` of `totalDays`), `models` (recorded calls and provider-reported tokens) and
  `builds`. `builds` answers `builds` (a count), `ms` (milliseconds) and `byVertical`
  `{ vertical, builds, ms }`, over the window `since`..`until`. It counts successful hosted source
  builds, from leaving the queue to collecting the release; queue time and failed builds are not
  counted, and a later deployment refusal does not undo a build's usage. No successful build is
  `empty` with null totals; at 500 rows the section is `truncated` and a lower bound; the
  breakdown is cut at 50 entries and says so in `breakdownTruncated`. `days` holds one row per
  closed day; a null there is a day with no reading, not zero. `retention` states how long each
  source is kept. Capped scans are labelled as truncated, and an absent source is `unavailable`,
  never zero. The fleet meter and model-usage routes above remain staff-only.
- **The tenants a manager provisioned** — `GET /tenants/:tenantId/managed-tenants` lists, for the
  manager in the path, the tenants it provisioned, paged like `GET /tenants` (`?limit=&cursor=`,
  ordered by id). Each entry carries the tenant's `id`, `slug`, `name`, `status` and `createdAt`,
  and nothing about its scopes, apps or people. The manager's own credential and staff reach it; a
  builder's credential is refused, and a tenant that provisioned none lists none. The hosted platform
  has it on. A control plane run without it, which is the default, answers `501`.
- **A managed tenant's usage, read by its manager** —
  `GET /tenants/:tenantId/managed-tenants/:managedId/metered-usage` answers the manager in the
  path with the usage of one tenant it provisioned: the same window, sections and states as the
  tenant's own read, as totals only. Every breakdown by app or model is left out, and so is every
  price, so paying for a tenant shows nothing of what it built. Each `days` row keeps its
  totals. `tenant` names the managed tenant (`id`, `slug`, `name`). The manager's own credential
  and staff reach it. A tenant the manager did not provision answers `404`, as an unknown one does,
  and a builder's credential is refused. The hosted platform has it on. A control plane run
  without it, which is the default, answers `501`.
- **Model usage for a call outside a scope** — `POST /model-usage` (staff-only) records one
  line for a model call that ran in no tenant's scope, so no intent could carry it to the drain.
  The body is validated as a model-usage record; a tenant the directory does not hold answers
  `404`, and a non-staff caller `403`. The studio's turns reach a team's usage through this door.
- **Erasing one person from the builder studio** — `POST /builder-erasures` (staff client:
  `eraseBuilderSender({ subject, apply, agentsAfter })`) names a person by their subject at the
  studio's issuer. It reaches the two places the studio keeps their words: the studio's record
  (their messages) and each team agent's copy of a chat (their history entries, and a chat title
  cut automatically from their first message). Without `apply` it is a dry run: it counts all of
  these per project, and what nobody can be named for (`unattributed`: messages, history entries
  and titles written before the studio recorded a sender), and changes nothing. With
  `apply: true` it erases a bounded share at a time and answers `more: true` while some may be
  left — record messages past the run's bounds, a team agent mid-turn (`agents.busy`, which
  refuses until its turn ends), one that did not answer (`agents.failed`), or agents not yet
  visited (`agentsNext`, passed back as `agentsAfter`). Run it again until it answers `false`. It
  is repeatable and safe to stop at any point. An erased history entry keeps its place with its
  words replaced; an automatic title goes back to `New chat`, and a title a person typed stays.
  The answers written to them, the turn summaries and the usage ledger stay. Every call, the dry
  run included, writes one `eraseBuilderSender` row on the admin log with the run's counts, and
  each erasing call leaves a `studio.sender-erased` event in the studio scope naming the run and
  the staff actor: neither names the person. Staff-only; any other caller gets `403`, and a
  control plane with no builder `501`.
- **Source build records** — `GET /builder-builds/:tenantId/:buildId` (staff client:
  `getBuilderBuild(tenantId, buildId)`) returns the retained record of one hosted source build:
  its outcome, the steps it reached, each command's exit code, duration and output, and what
  interrupted it when something did. It is a source-build record, not a studio turn
  (`/builder-turns`). Staff-only, because a record carries what the tenant's build printed, so
  any other caller gets `403`; `501` when the host has no source-build service; `404` for a build
  with no retained record. Keep its contents out of tenant-facing instructions.
- **A reaped tenant's studio workspace** — `GET /tenants/:tenantId/studio-workspace` (staff or
  service) is the dry run of the removal: what the builder would delete once the tenant is reaped,
  read and nothing else. The builder deletes the workspace only for a tenant the control plane says
  is reaped, never while it can still be restored (#4379). `501` on a control plane with no build
  service.
- **Studio record backfill** — `POST /builder-studio/removed-projects/backfill` runs one page of
  the one-off backfill of builder-studio projects removed before a removal marked them for the
  30-day purge of their conversation record. Body `{ "dryRun"?: boolean, "cursor"?: string,
  "limit"?: 1–20 }`, a dry run unless `dryRun` is `false`. A project is listed as `removed` only
  when no studio workspace of its team lists it any more, the team's own and each scope's an app
  let people build for, every one answering; one that cannot be read is listed as `unreadable`
  and never marked. A run marks the removed ones as removed now, so their 30 days count from the
  run, and a second run adds nothing. Pass the answer's `nextCursor` as the next `cursor` until it
  is `null`. The answer names projects and teams by id, with counts, including those found marked
  `already`, and each page writes a `backfillStudioRemovedProjects` row to the admin log naming the
  removed and the `already` ids. A run (not a dry run) first writes a row with `answered: false`
  naming every project it sends to be judged (`askedIds`), before anything is marked, then the row
  of the answer. A mark that fails is listed as unreadable and the page goes on, so the answer's row
  names every mark the call made; a call whose answer is lost leaves the first row alone, which names
  every project it may have marked. A retry does not find those again: a marked project is no longer
  a candidate. If the first row cannot be written, the studio is not asked and nothing is marked.
  Staff-only (`403` otherwise); `503` when the hosted studio binding or its token is missing; `501`
  when the API was given no studio service or the host cannot write the row.
  **The way back.** Before its 30 days are over, staff drop a project's removal mark with
  `POST /builder-studio/removed-projects/:projectId/keep`. That deletes nothing and works for any
  mark, the backfill's or a removal's. The answer is `{ projectId, dropped, tenantId }`. Each call
  writes a `keepStudioRemovedProject` row before it asks (`answered: false`, naming the project), and
  then the answer's row under the mark's team: a retry after a lost answer finds no mark, so the first
  row is what names the drop. The project is then a
  backfill candidate again. Independently, the daily purge asks again before it deletes: the agent
  the mark names, the team's own, and every scope's with a studio admission on record, read from the
  control plane at that moment. One that lists the project keeps it, and one that cannot answer
  leaves it for the next day. A pass reads on past the projects it leaves, up to 1,000 due marks, so a
  team whose scopes are refused holds up no other team; the pass logs how many it left
  (`studio.record.purge-skipped`, `stuck`).
- **Source builder versions** — `GET /source-builds/toolchain` returns `{ cli, contracts }`, the
  `@substrat-run/cli` and `@substrat-run/contracts` versions the hosted builder builds with. A
  source build applies those versions' decisions (the compatibility date, the platform entry, the
  push gates), not the pushed commit's, so a deploy that must be built by the release it ships
  waits until these reach its own. A push token or staff may read it; `501` when the host has no
  source-build service, and `404` while the builder does not report them (a builder deployed before
  this route).
- **Sweep runs** — `/sweep-runs`: the durable record of what a sweep pass touched, one row
  per unit (a connection swept, skipped or failed, a schedule run, a freshness verdict).
  Staff read fleet-wide; a builder's tenant is forced from the principal, the
  `/ops-failures` posture exactly.
- **Failing syncs** — `/failing-syncs`: the connections and schedules with no success for 24
  hours while attempted, derived from the sweep record at read time. A tenant credential names its
  tenant. `kind=connector` or `kind=schedule` reads that kind alone.
- **Service refs** — `/service-refs`: what a Cloudflare service ref *means* — each owned
  app's serving script and per-version archive scripts, mapped to the signals stamp
  `{vertical, version}` plus the label beside it. A directory read, deliberately outside the
  observability `501` guard, so the release-health and issues views can join whether or
  not a telemetry backend is configured.
- **Issues** — `/issues` and `PUT /issues/status`: operational failures grouped by
  fingerprint into failure classes, most recently seen first, and the staff verdict on one
  (resolve, ignore, reopen — `regressed` is ingest's word and is refused). Staff-only: an
  issue is a fleet-scoped aggregate with no tenant column, so the forced-filter posture
  cannot narrow it. No cursor, by design — the grouping is the compression.
- **Findings** — `GET /findings`, filtered by `status` and `kind`, with `limit` and `cursor`
  paging. Staff can select a tenant; a tenant credential is confined to its own tenant.
  `PUT /tenants/:t/findings/:id/status` acknowledges, resolves or reopens one.
  `GET` / `POST /tenants/:t/finding-rules` list or create suppress rules, and
  `DELETE /tenants/:t/finding-rules/:ruleId` revokes one. Builders have no access to these
  routes. The dashboard checks its member's findings permissions before making the
  tenant-scoped call; see [the Findings inbox](/platform/dashboard#findings).
- **Lake reads** — `GET /tenants/:t/lake/events`: an audited read of one tenant's event
  envelopes, with no event payload. It returns `501` unless the host supplies `lakeQuery`. The
  gateway forces the tenant and refuses a result containing another tenant's row. **Staff** reads
  are unwindowed. A **tenant** credential reaches its own path only, and its read must carry
  `since` and span at most 31 days, ending at the earlier of `until` and now; otherwise it is
  refused with a validation error. The dashboard's team route checks `dashboard:read-event-lake`
  (held by owner and admin) before it makes that call. Builders are refused. The R2 SQL transport
  is implemented but remains unverified against the real lake; this is not yet a history browser.
- **The directory registry's staff reads** (K-68) — `GET /directory-registry/tenants` lists tenants
  for staff from the summary each tenant's directory object projects into the registry, never by
  walking them. A tenant object projects its summary only where the control plane's
  `DIRECTORY_TENANT_SUMMARY` is on, which it is not by default, so until then the list is empty,
  `asOf` is null, and `GET /tenants` stays the staff list. Once it is on, a tenant enters the list on
  its next write, or when staff run the backfill page by page (`POST /api/directory-split/summary/backfill?after=&limit=`,
  `after` the answer's `next`), which asks each tenant object to project once: `?q=` matches a slug prefix or any part of the name, `?status=` and
  `?provisionedByTenant=` narrow it, and `?after=&limit=` pages it (at most 200). A removed tenant is
  left out unless `?status=deleted` asks for it. The page says when its rows were true (`asOf`, the
  oldest row's, and `consistency: 'eventual'`). `GET /directory-registry/hostnames/:hostname` answers
  which tenant and scope the registry's live claim on a hostname names, or `404`. A staff action still
  opens the tenant itself. Staff only, and each read writes an access-log row; both return `501` unless
  the host supplies `directoryRegistry`.
- **Capabilities** — `/tenants/:t/scopes/:s/capabilities` (#1686): the operator's read of the
  directory behind link shares and claim links — what each may do (mode, entity, keys, operation
  allowlist, or the principal a claim link yields), who minted and revoked it, its expiry, use
  limit and use count. Newest first, live ones unless `?includeRevoked=true`, narrowed with
  `?entityType=…&entityId=…` (both or neither), and keyset-paged like the other list reads:
  `?limit` (1–200, default 50) and `?cursor`, answering `{ entries, nextCursor }`. `nextCursor`
  is set only when more records follow (a malformed cursor is a 400), so a screen can always
  tell a complete list from a first page. **Staff-only** — a
  builder or a tenant credential is refused 403 even for its own tenant, because a row names the
  app's end users — and ladder-delegated like the denial log. Records only: no secret is
  stored and no hash is ever selected or returned.
- **Peer bindings** — `GET` and `PUT /tenants/:t/scopes/:s/peer-bindings` (#1720): the
  tenant's explicit target for a call made by scope `s`. `GET ?vertical=acme/crm` returns
  one binding or `null`; without that query it lists all bindings for the caller. `PUT`
  accepts `{ "vertical": "acme/crm", "targetScopeId": "…" }`, or `null` to clear. The
  caller and target must be live primary scopes of the addressed tenant. The write records
  an intent and outcome in the admin log, and responds with its operation id. A target
  archived after binding remains invalidated even if later unarchived; an admin must bind it
  again. Queued peer calls read the binding when they execute.
- **People master binding** — `POST /tenants/:t/scopes/:s/people-master` (K-63): binds an
  app that takes its people from another (its running version declares `people.master`) to
  an install of that app, as the scope's peer binding for the master's app, so the person
  question always reaches that install. The body is optional: `{ "targetScopeId": … }` names
  the install the tenant chose, for a tenant with several; without it, the tenant's one
  install is bound. The dashboard's install and its resume run it as their `people` step.
  Answers `{ "outcome": … }`: `bound` (with `master`, `targetScopeId`, `changed` and the admin
  log's operation id), or, writing nothing, `kept` (the scope already holds a live binding, the
  tenant's earlier choice, which a new choice does not replace), `bound-unavailable` (it holds
  one whose install went away, and nothing moves it to another), `not-installed`, `ambiguous`
  (no choice was named; with the `candidates` to choose between, here or with
  `PUT …/peer-bindings`), `no-master` and `no-version`. A `targetScopeId` that is not a live
  install of the master in the tenant is refused `409 conflict`, writing nothing. The tenant's
  own credential only; staff are refused 403.
- **Contract bindings** — `POST /tenants/:t/scopes/:s/contract-bindings` (D-84, D-89): binds
  each contract the app's running version uses to one live install that offers it with a
  fitting shape, written as the scope's peer binding for that install's app and admin-logged.
  The body names the admin's choice: `{ "host": … }` for a plugin, or `{ "uses": { contract:
  scopeId } }` for an app; without one, a use binds only where a single install fits. A use
  declared `optional` never refuses the call: where nothing fits, several do and none was
  chosen, or its single candidate would contradict another use's install of the same app, a
  row the app already holds (one whose install is gone included) or the install its people
  come from, it is left unbound. Anything else the plan refuses, a choice it does not offer,
  two installs of one app, or a row already held to another install is `409 conflict`, writing
  nothing; a held row is changed on the peers panel (`PUT …/peer-bindings`). Answers
  `{ "outcome": "no-uses" }`, or `bound` with each binding, its admin-log write (`null` where
  the row was already current) and whether the offering install was `seated` now or is
  `pending` for the sweep. The body may also carry `hostUses`, `[{ scopeId, contract }]`: the
  other installs' optional uses the tenant's install review (`GET /tenants/:t/install-review`,
  its `hostUses`) showed this install alone fitting. Each still so is bound as that install's
  row, audited and removable on its peers panel; one that no longer is answered `left`; the
  answer's `hostUses` gives each line's outcome. The tenant's own credential only. Staff backfill the rows of
  installs made before this route with `POST /contract-bindings/backfill`, a dry run by default.
- **Denials** — `/tenants/:t/scopes/:s/denials` and `…/denials/summary`: the refusals a
  scope recorded (K-35). The third log beside the two above — the admin log holds staff
  *mutations*, the K-24 access log staff *reads*, and this one the operations that were
  refused. Scope-local rather than directory-side, because a denial rolls its own operation
  back and so must be written where that operation ran; the summary is bucketed per
  (actor, permission) so a prober's volume cannot hide a quiet actor, or per operation
  with `?groupBy=operation` — the answer echoes `groupBy` so a caller can tell which
  question an app pushed before that parameter existed actually answered. An operation
  bucket's key is nullable: refusals that unwound no operation invocation form one
  `operation: null` bucket that still counts toward `total`.
- **`/push-tokens`** — mints the scoped builder tokens a `substrat push` authenticates with.

Routes are the shape only; enumerate the [OpenAPI](/reference/contracts) document for the
exact request/response schemas. The package also ships the typed clients that consume this
surface — `ControlPlaneClient` (Console/CLI) and the narrowed, tenant-scoped `VerticalClient`
(an app provisioning itself) — plus the deploy helpers (`deployManifest`, `createWfpUploader`)
that validate a bundle against the sandbox contract and upload it to Workers-for-Platforms.

The upload puts the platform's entry (`withPlatformEntry`) in front of every pushed app. A
bundle that places a job in a container (D-85, its `substrat-passes.js` written by `substrat push`)
also gets the platform's pass box: the container class the passes run in, declared with the runtime
images the platform curates (`PASS_RUNTIME_IMAGES`, pinned by digest and resolved per account with
`passRuntimeImagesIn`), and the container application its Durable Object namespace needs, which the
upload creates under a name derived from that namespace. The box admits a pass's outbound request only
as a public read (D-86), and refuses the platform's own domains.

## The audited-transport role

The one property that must not be retrofitted (K-20): a surface that can act on the
directory without a durable record of *who* acted is worse than none. This package is that
guarantee at the network edge — it authenticates the actor, forwards to `HostAdmin`, and
lets the kernel write the append-only row. Staff auth (SSO, MFA) gates *exposing* the
surface; the audit property is built into it. See
[The control plane](/platform/control-plane).

## Versioning

AGPL-3.0-only. Pre-release (0.x): the surface changes without notice until the
platform GAs.
