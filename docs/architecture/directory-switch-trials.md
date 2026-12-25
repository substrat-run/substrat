---
status: building
layer: plan
description: The order in which the directory split's remaining switches are tried in the test environment, what each trial must show, its way back, and which trials need people signed in to a test team.
---

# Trying the directory split's remaining switches in the test environment

> **Target architecture — this document describes one part of the target.** Whether each part of the
> directory split is decided, and how much of it is built, is in
> [target §10](../target-architecture.md#10-the-platforms-own-data-at-scale).

[directory-switch-watch.md](directory-switch-watch.md) is the cost guard and the production runbook for
the first switches of [K-68](../decisions/K-068-the-control-plane-directory-is-a-small-global-registry-and-one-directory-object-per-tenant.md).
This page covers the switches that are on in **no** environment yet. For each one it gives the trial in the
test environment that comes before production: what the trial must show, how to turn the switch back off,
and whether it needs people signed in to a test team. It names only what is on `main`, and section 9's switch,
which arrives in the same change as its section. A switch is ready for its trial when the code it runs is deployed to the
test environment. Turning one on in production is the owner's step, and it still follows
[directory-switch-watch.md §3](directory-switch-watch.md#3-watching-a-switch-scriptsdirectory-switch-watchmjs).

## Already on in the test environment

`apps/control-plane/wrangler.jsonc`, `env.test.vars`: `DIRECTORY_MIRROR=all`, `DIRECTORY_BACKFILL=all`,
`DIRECTORY_VERIFY=on`, `DIRECTORY_CUTOVER=on`, `DIRECTORY_TENANT_SUMMARY=on`, `DIRECTORY_INSTALL_INDEX=on`
and `DIRECTORY_INSTALL_INDEX_READS=on`. Every trial below assumes all seven are still on.

## How a test trial is made

- **On and off.** In the test environment a switch is a line in `env.test.vars` of the script that reads it,
  marked `// differs`. It is turned on by a PR that adds the line, and off by a PR that removes it. Both take
  effect at the test deploy that follows the merge. `ControlPlaneDO` reads its switches when the object is
  built, so a change reaches a running directory minutes after the deploy.
- **One at a time.** Each trial gets its own PR. The next switch waits for a clean day after the last.
- **The cost watch.** It runs at once and then at the top of every hour for the first day:
  `node scripts/directory-switch-watch.mjs --switch <SWITCH> --env test --at <deploy time>`. STOP (exit 3) means
  removing the line again. The watch reads only the control-plane script's namespaces.
- **Staff reads.** These are made from the browser console of a tab signed in to `https://console-test.substrat.net`
  as staff, as in [directory-switch-watch.md §3](directory-switch-watch.md#3-watching-a-switch-scriptsdirectory-switch-watchmjs).
- **Log lines.** These are read in the test control plane's Workers logs.
- **Who does what.** No step is run by an agent except the watch, which only reads.

**Signed-in traffic** below means requests from a person signed in to a test team (the dashboard at
`app-test.substrat.net`, or an app the team runs). No staff read or script can stand in for them.

## The order

| # | Switch (value) | Script | Needs | Signed-in traffic |
|---|---|---|---|---|
| 1 | `DIRECTORY_CONNECTION_LOOKUP` (`compare`, then `registry`) | control plane | the mirror | **Yes**, for callbacks |
| 2 | `LOGIN_TEAMS_FROM_KV` (`on`) | dashboard | — | **Yes** |
| 3 | `DIRECTORY_CUTOVER_AUTHORITY` (`registry`) | control plane | `DIRECTORY_CUTOVER` | No: staff flips |
| 4 | `DIRECTORY_INSTALL_INTENTS` (`on`) | control plane | `DIRECTORY_INSTALL_INDEX` | **Yes**, or staff provisions |
| 5 | `DIRECTORY_INSTALL_INDEX_WALKS` (`on`) | control plane | #4, and #5184 deployed | No: an app's developer or staff |
| 6 | `DIRECTORY_FLEET_LISTS` (`registry`) | control plane | the summary's and the index's backfills run | No: staff lists |
| 7 | `DIRECTORY_TENANT_CLAIMS` (`registry`) | control plane | the mirror | **Yes**, or staff creates |
| 8 | `DIRECTORY_ROUTE_READS` (`compare`, then `object`) | control plane | `DIRECTORY_CUTOVER`, a test tenant cut over | No: any request to its names |
| 9 | `DIRECTORY_CONNECTION_LIST` (`compare`, then `lake`) | control plane | `DIRECTORY_CONNECTIONS_LAKE`, and the lake bound | No: staff lists |

The first three either only compare or move one decision for one tenant at a time. Numbers 4 and 5 go
together: the walks' guarantee holds only with the intents on. The fleet lists read what 4 and 5 keep
level. The tenant claims come last because they decide every new team, and a refusal there is a team
nobody can create.

Number 8 was added after the order was set. It needs only `DIRECTORY_CUTOVER` and a tenant cut over, and it
reads nothing for any other tenant. Under `compare` it only compares, so it may take any free day.

Number 9 was added after the order too. It reads only, and under `compare` the copy still answers, so it may
take any free day once its stream and lake are bound (section 9).

## 1. `DIRECTORY_CONNECTION_LOOKUP`

Who a provider's callback (a connection id) or a delivered mail (its address's tag) belongs to.

**Steps.**
1. Turn on `compare`, and leave it a day.
2. Then turn on `registry` in its own PR.

**Signed-in traffic.** A callback arrives only after a person signed in to a test team connects or reconnects
a provider. A mail sent to an app's address needs no one signed in. Make at least one of each in the day.

**Must show.**
- **Under `compare`:** no warn line `directory: the registry and the directory name different tenants for a
  connection`, and no `directory: the registry could not be asked for a connection’s tenant`.
- **Under `registry`:** both kinds of traffic still reach their tenant.
- A connection made during the trial is claimed in the registry by the mirror. Its callback reaching its team
  is the evidence.

**Way back.** Remove the line, or step back from `registry` to `compare`. Nothing is stored by the switch.

## 2. `LOGIN_TEAMS_FROM_KV`

The dashboard's team switcher, read from what the dashboard's own directory publishes to its `ROUTES`
namespace (`substrat-dashboard-routes-test`). The team a person lands in is still confirmed by that tenant.
The switch goes in **`apps/dashboard/wrangler.jsonc`**, `env.test.vars`.

**Signed-in traffic.** All of it. Only a signed-in dashboard request reads the list. Use several people,
each in more than one test team.

**Must show.**
- **Same teams.** Each person sees the same teams as with the switch off.
- **New team.** A team created during the trial, once selected, appears for its creator at once: it is
  confirmed and added.
- **Removed member.** A person removed from a team no longer lands in it.
- **Suspended team.** A suspended team is not landed in.

A fallback to the directory writes no log line, so what a person sees is the only evidence. The watch does
not read the dashboard's own directory: read its Durable Object metrics for the `substrat-dashboard-test`
script in Cloudflare's dashboard.

**Way back.** Remove the line. The dashboard's directory takes its read model down at its next build
(`installRouteReadModel` uninstalls where no namespace is handed over), and the published keys stay, read by
nothing.

## 3. `DIRECTORY_CUTOVER_AUTHORITY=registry`

Who decides a tenant's flip onto its own object: the registry's want, adopted by the directory through the
same gate.

**Signed-in traffic.** None needed. Staff flip a test tenant on and off with
`POST /api/directory-split/cutover/:tenantId`.

**Must show.**
- A flip asked of the registry is adopted at the call, or from the directory's alarm if the call could not
  decide it.
- `GET /api/directory-split/cutover/parity` reports no drift, no want `pending` for long, and only the `refused`
  wants staff caused on purpose. One way to cause one is to flip on a tenant whose comparison has not verified.
- `GET /api/directory-split/cutover/:tenantId/preflight` agrees with what was adopted.

**Way back.** Remove the line, and the directory decides again. The flag of each tenant stays where it is,
and the wants stay recorded in the registry. Turning `DIRECTORY_CUTOVER` itself off is a different step: it
drains every tenant back, and the parity read then shows each adopted want as `overridden`.

## 4. `DIRECTORY_INSTALL_INTENTS`

An install is registered in its app's index before the scope row that adds it commits.

**Signed-in traffic.** Yes, or staff provisions. The trial covers:
- a person in a test team installing an app from the dashboard;
- a move of a scope onto an app;
- a rewind or restore of an object of a tenant that is not cut over
  (`POST /api/directory-split/objects/:object/rewind`, staff).

**Must show.**
- Every install, move, rewind and restore goes through.
- No error line `install index: an install of '…' could not be registered, and was refused`.
- No error line `install index: the installs of '…' could not be registered before a …`.
- After an hour, `GET /api/directory-split/install-index/:vertical/compare` is level for each app installed
  during the trial.

**Way back.** Remove the line. Intents already open still settle: by a projection of their tenant, or by the
index's own ask (`installIntentTruth`) once their 10-minute lease has passed. The switch is not read for
either. Their table stays in each index that took one.

## 5. `DIRECTORY_INSTALL_INDEX_WALKS`

An app's delete, and the peer re-check after an app's version or serving changes, read the app's install
index beside the copy. With #5184 the delete first closes the index to new installs of that app.

**Ready when** #5184 is deployed to the test environment, with #4 on.

**Signed-in traffic.** None from a team. The trial covers:
- an app's developer or staff deleting an app that has installs (refused) and one that has none (goes
  through);
- a push or promote of an app that other apps' installs call.

**Must show.**
- A delete is refused while an install is live, archived or being added. One with none goes through.
- No warn line `install index: app delete differs from the directory's copy, which answered`.
- No warn line `install index: peer re-check differs …`.
- An install of the app made while its delete runs is refused with the retryable `unavailable`
  ("app '…' is being deleted"), and nothing is written. A person retrying a minute later succeeds if the
  delete was refused.
- At rest, each index's `_substrat_install_index_closures` holds no live row. A delete lifts its own close
  when it ends, and a close that was never lifted lapses after 60 s.

**Way back.** Remove the line. The delete and the re-check are judged on the copy alone. A close still
standing lapses with its lease.

## 6. `DIRECTORY_FLEET_LISTS=registry`

The staff team list (`GET /tenants`), read from the summaries the tenant objects project into the registry.
The fleet's scope list naming no tenant and no app (`GET /scopes`) is read from the apps' install indexes.

**Before.** Run `POST /api/directory-split/summary/backfill` and `POST /api/directory-split/install-index/backfill`
page by page until their `next` is empty, so tenants at rest are listed.

**Signed-in traffic.** None. Staff reads.

**Must show.**
- **Team list.** `GET /tenants` answers with `asOf`, and holds the same tenants as `GET /tenants?order=desc`,
  which still reads the copy, reversed.
- **Scope list.** `GET /scopes` holds every scope that belongs to an app. A scope with no app is in no index
  and is not listed: that is the one expected difference.
- **Connection list.** `GET /connections/health` naming no tenant is unchanged: it has its own switch (section 9).
- No error line `install index: the fleet’s scopes could not be read from the indexes, answered from the
  directory's copy`.

**Way back.** Remove the line, and the lists read the copy.

## 7. `DIRECTORY_TENANT_CLAIMS=registry`

The registry decides a team's creation and removal. It leases the id and the slug before the directory
writes the row. When a team is reaped, it tombstones the id and frees the slug before the rows are emptied.

**Signed-in traffic.** Yes, or staff creates. The trial covers:
- a person creating a team in the test dashboard;
- staff creating one;
- a team deleted and reaped;
- a second team asking for a slug already taken, which must be refused.

**Must show.**
- **Creates.** Creation and refusal answer as with the switch off.
- **Comparison.** The next run of `GET /api/directory-split/verify` reports the registry `verified`.
- **Reaped slug.** A reaped team's slug is still refused, because the copy keeps it until it is dropped.
- **No stuck team.** No team stays `deleting` past the reap pass that follows.

**Way back.** Remove the line, and the copy decides again, with the mirror copying the claims afterwards. A
lease left by a create that did not finish lapses after 5 minutes (`TENANT_CLAIM_LEASE_MS`).

## 8. `DIRECTORY_ROUTE_READS`

The router's miss read (`readRoute`), which the router makes when KV holds no entry for a hostname, and for
every residency-pinned name, which KV never holds. The switch moves it for a tenant cut over with every table
the read joins: its hostnames, scopes, own row and environments. The route is read in the tenant's object,
and the version and serving policy come from the directory's registry rows. A name the copy does not hold is
found through the registry's claim. A tenant that is not cut over is answered by the copy in every mode.

- **Under `compare`** the copy answers at once. The comparison runs after the answer, off the request: at
  most 8 at a time, each given 500 ms. A slow object can neither slow nor hold a route.
- **Under `object`** the tenant's object is given 500 ms. Past that, or on an error, the copy answers.
- **The fallback is not drained first**, unlike `readRegionRoute`. A drain is an exclusive step that asks the
  same object, and the fallback is taken exactly when that object is slow or down. Draining would hold every
  call to the directory, for every tenant, behind that one object. So where the copy may lack a write its
  object holds, the copy answers as it stands, a line says so, and the cut-over's alarm drains it. In that
  window a tenant suspended moments before can still route.

**Before.** Flip a test tenant on with `POST /api/directory-split/cutover/:tenantId`, and check that its
preflight passed. The tenant needs at least one active hostname.

**Steps.**
1. Turn on `compare`, and leave it a day.
2. Then turn on `object` in its own PR.

**Signed-in traffic.** None needed. The read is made before any sign-in, so any request to the tenant's names
reaches it on a miss. A miss can be made by binding a new hostname to the tenant: its first requests come
before the name is published. A pinned name, if the tenant has one, misses every time. During the day, also
suspend the tenant and resume it.

**Must show.**
- **Under `compare`:** no warn line `directory: route read differs between the directory’s copy and the
  tenant’s object, the copy answered`. No error line `directory: a cut-over tenant’s object could not be asked
  for a route, the copy answered`. No warn line `directory: route read comparisons at their bound, one skipped`.
  - A differs line can appear in the seconds after a write to that tenant, because the comparison runs after
    the answer. A line that repeats for the same tenant with no write is a finding.
  - Each line names the tenant and the fields, never the hostname or a value. It repeats at most once a minute,
    with a count of the lines it held back.
- **Under `object`:** the tenant's names still route, a new name included. While the tenant is suspended,
  its names are refused, and they route again after it is resumed. There must be no error line `directory: a
  route’s copy may be behind its tenant’s object, which could not be asked; the copy answered as it stands`.
- **Cost.** Each miss for a cut-over tenant is one call to its object. While any tenant is cut over, a miss
  for a name the copy does not hold also asks the registry. Unknown names cost no more than that: the router
  remembers a name with no route for a minute in each isolate (`ROUTE_NEGATIVE_TTL_MS`), so a name probed in
  a loop reaches the directory about once a minute per isolate. The watch's request counts for the registry
  and the tenant objects show both.

**Way back.** Remove the line, or step back from `object` to `compare`. Nothing is stored by the switch.

## 9. `DIRECTORY_CONNECTION_LIST`

The fleet's connection list: `GET /connections/health` naming no tenant, the staff console's connections page.
Under `lake` it reads the latest version of each connection the tenant objects sent to the lake
(`DIRECTORY_CONNECTIONS_LAKE`), a fixed number of lake queries per request and never a call to a tenant's
object. A read naming a tenant reads that tenant's rows in every mode.

- **Under `compare`** the copy answers at once, labels and errors included. After the answer, off the request,
  the lake's list is read and compared with what the copy answered. In each isolate at most one comparison runs
  at a time and at most one starts a minute, each given 20 s. A load inside the minute is skipped, and the next
  line counts it.
- **Under `lake`** the lake answers, with `asOf` and `consistency: 'eventual'`. It has no label, error text or
  account reference, so those are empty on the page. A lake that cannot be read is logged, and the copy answers.

**Before.** The test environment binds neither the stream (`DIRECTORY_LAKE_STREAM`) nor the lake's bucket
(`LAKE_BUCKET`), so nothing reaches the lake and nothing can be read from it. Without them `compare` writes
`fleet-connections.compare-unavailable` once a minute and compares nothing, and `lake` reads the copy. The trial
needs both bound in the test account first, which is the owner's step. Then turn on `DIRECTORY_CONNECTIONS_LAKE`
and leave it an hour, so every object has sent its connections once.

**Steps.**
1. Turn on `compare`, and leave it a day.
2. Then turn on `lake` in its own PR.

**Signed-in traffic.** None needed. Staff open the console's connections page, filtered and unfiltered. During
the day, a person in a test team connecting, using and revoking a connection helps: the comparison then sees
changes in flight.

**Must show.**
- **Under `compare`:** `fleet-connections.compare-level` lines. A `fleet-connections.compare-differs` line counts
  each kind of difference: `missingFromLake`, `onlyInLake`, and `differs` by field. Each line names at most ten
  tenant ids, never a connection's id, label, account or error.
  - **`differs.tenant` must never appear.** It counts connections the lake lists under another team than the
    copy does. Under `lake` such a connection would show under the wrong team. One occurrence is a finding that
    stops the trial.
  - A connection made in the last five minutes is counted as `recent`, not missing. A connection revoked
    within the feed's four minutes can appear once as `onlyInLake`. A count that repeats with no write is a
    finding. The use timestamps are not compared, because each call moves them and the lake is up to four
    minutes behind.
  - There must be no `fleet-connections.compare-failed` line, apart from a lake that is down for a moment.
- **Under `lake`:** the page holds the connections the copy does, as of `asOf`, and the summary counts agree.
  There must be no `fleet-connections.lake-read-failed` line.
- **Cost.** Under `compare` each isolate reads the lake at most once a minute, and only while staff load the
  page. Under `lake`, each load costs the lake's queries (500 connections a query, refused past 40). The watch's
  counts for the tenant objects do not change: the list never calls them.

**Way back.** Remove the line, or step back from `lake` to `compare`. Nothing is stored by the switch. The feed
(`DIRECTORY_CONNECTIONS_LAKE`) has its own line.
