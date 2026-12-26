---
id: K-68
date: 2026-11-25
layer: kernel
title: "The control-plane directory is a small global registry and one directory object per tenant, and a change across them commits its intent first"
status: accepted
aliases: []
amends: []
tracking: ["#3325", "#3326", "#1343"]
---

# K-68 — The control-plane directory is a small global registry and one directory object per tenant, and a change across them commits its intent first

> **Proposed 2026-11-25, ratified 2026-12-09.** The design, the numbers and the migration order are in
> [rfc/tenant-scale.md](../rfc/tenant-scale.md) (§7, §12). Nothing in it is built.
>
> **Ratified 2026-12-09 by the owner.**
>
> **Owner decision 2026-12-10: no separate database for the cross-tenant reads; they come before the write
> cut-over (3f).** This replaces the D1 index in "Cross-tenant reads read a projection" and "D1 for the
> index" below. Of the reads that cross tenants, a connection id or a scope id is always reached with its
> tenant named (in the path, the route the router resolved, or the callback's own state), so 3f makes those
> calls carry the tenant instead of looking it up. Three start from something that names no tenant:
>
> - **A hostname**'s tenant is the registry's claim already, and the router reads its route from the edge
>   read model (K-72).
> - **The staff team list and search** is read from the registry: each tenant object projects a summary
>   row into it (slug, name, status, jurisdiction, provisioning tenant, scope and hostname counts), whole
>   and versioned, at most every four minutes and only after a write. Built:
>   `packages/kernel/src/directory-registry-tenants.ts`, the registry's `applyTenantSummary` and
>   `listTenantSummaries`, `GET /api/directory-registry/tenants` and
>   `GET /api/directory-registry/hostnames/:hostname` (staff only, each read on the access log), and the
>   tenant objects' projection (`packages/adapter-cloudflare/src/directory-object-summary.ts`) behind
>   `DIRECTORY_TENANT_SUMMARY`, off, and its backfill for a tenant at rest since the switch: a staff
>   pass, page by page and never on a schedule, that asks each tenant object the directory backfill
>   filled to project once (`POST /api/directory-split/summary/backfill`).
> - **Which teams a person is in** is published from the directory to KV by the route read model's own
>   publisher, as one more kind of entry (`packages/adapter-cloudflare/src/login-teams-read-model.ts`):
>   only for a login somebody asked for (a host built with `publishLoginTeams`, off), never for a login in
>   a team that keeps a scope in a pinned jurisdiction, and under a digest of the login. Built: the
>   publication, its reader (`readLoginTeams`), and the dashboard reading the switcher's list from it
>   behind `LOGIN_TEAMS_FROM_KV`, off, with the team it lands in confirmed by that tenant's own reads
>   (`apps/dashboard/src/account.ts`), and a namespace of the dashboard's own directory bound to it
>   (`substrat-dashboard-routes`, inert until that switch).
>
> **Owner's answers, 2026-12-17, on retiring the dashboard's `ControlPlaneDO`
> ([#1343](https://github.com/substrat-run/substrat/issues/1343)).** The plan is
> [briefs/dashboard-control-plane-retirement.md](../briefs/dashboard-control-plane-retirement.md).
>
> 1. The dashboard reaches the tenant objects through the shared directory now, since a tenant object has
>    one writer, and points at the object after step 3f.
>
> 2. The dashboard's roles, tuples and entitlements stay owned by the dashboard scope. They never become
>    tenant-wide rows.
>
> 3. The new cross-script Durable Object binding stays out of wrangler config until the owner says go.
>
> 4. A GitHub connection stays with the dashboard scope, sealed under the dashboard's own key, and never
>    enters the shared directory or the tenant's object. This replaces an earlier answer of the same day, to
>    re-seal it under the control plane's key during the copy, which could not be built
>    ([#4765](https://github.com/substrat-run/substrat/pull/4765)).
>
> 5. The work is code behind switches that are off, plus docs. Every run, flip and binding is the owner's
>    step.
>
> 6. The dashboard's later permission writes are made in the dashboard scope itself, by a scope-level
>    membership executor. Its shape is a decision record proposed before any code
>    ([#4765](https://github.com/substrat-run/substrat/pull/4765)).
>
> **Owner's answer, 2026-12-21: the installations are indexed per app, and history is read from the lake.**
> What a walk over one app's installs needs (a promote's reconcile, a notice to every install) is read from an
> index kept for that app, never found by looking across tenants. What was installed and when is history, and
> it is read from the lake, not kept in the directory. This is in step with the cross-tenant reads of the
> decision of 2026-12-10, which have no database of their own. Not built; what is built is in
> [target-architecture.md](../target-architecture.md), and only there.
>
> **Amended 2026-12-26 (proposed; the owner decides at the merge): the access and admin logs are no longer
> copied before the cut-over.** The dual-write of step 3b copied `_substrat_access_log` and
> `_substrat_admin_log` row by row into the tenant objects and the registry. Nothing reads those copies, no
> flip moves them (they are in no cut-over family), and each copied row cost more rows written than the log
> row itself. Each log is now written once, in the directory, which keeps shipping it to the lake as before.
> **The directory's rows are the only complete ones: what an object holds of either log stopped at the deploy
> that made this change and is never compared, so step 3f must move each log's window into the object that
> owns it, inside the flip's fence, before the directory stops writing it or drops a row of it.** The admin
> window is a tenant's whole admin history: the admin log is never swept by age (#36), and no environment
> sets `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS`, so nothing narrows it today. The access window is the rows not
> yet shipped and those shipped but not yet pruned. The sweep runs and the findings stay copied. The route
> stays in code (`RETIRED_MIRROR_ROUTES`, `packages/adapter-cloudflare/src/directory-mirror.ts`), and turning
> the copy back on refills those two tables alone.


**On the Cloudflare adapter, the directory is split in two kinds of Durable Object.** A **global
registry** (one object) holds only what must be unique or the same for every tenant: tenant ids and
slugs, hostname uniqueness, verticals, versions (manifests in R2 by digest), channels and their
history, scope stores, wire auth, vertical owners, store driver releases, identity pools, markup
defaults and issue groups. **One directory object per tenant** holds everything that is the
tenant's: its status and name, scopes, the binding half of its hostnames, roles, tuples, orgs,
entitlements, identities, connections with their sealed secrets, keys, grants and connector state,
connect links, impersonations, switches, fences, findings, tenant and blob store refs, subject keys,
lifecycle receipts and revisions, and a bounded window of its logs and meters
([K-70 (tenants × time data leaves the objects)](./K-070-data-that-grows-with-tenants-times-time-leaves-the-sqlite-objects-each-object-keeps-a-bounded-recent-window.md)).

**Every read-decide-write that concerns one tenant stays one transaction**, because it stays in one
object: a scope transition, a role definition or seat with its reserved-key refusal, a membership
fence, a connector-state compare-and-swap.

**A change that crosses two objects commits its intent first.** This is
[K-64](./K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md)'s
rule applied to the platform's own objects. Six write paths cross: tenant create, tenant reap,
tenant status (a projection), and hostname bind, update and delete; a provisioner creating a managed
tenant is a seventh. The deciding object commits the intent and its admin row; host code makes the
second call; the first object records the outcome. A hostname is claimed in the registry, whose
claim refuses one another tenant holds, then bound in the tenant's object. A claim never confirmed
is released after a lease.

**Cross-tenant reads read a projection, never the tenant objects.** Staff lists and search read one
D1 database holding one row per tenant, one per hostname and one per (login, tenant), projected by
each tenant object through an outbox, batched at most every five minutes (the freshness bound of
[D-77 (five-minute bound)](./D-077-routing-changes-and-suspension-take-effect-within-five-minutes-through-the-edge-read-model.md)).
Every such list says when its rows were true. A staff action
opens the tenant's own object, which is authoritative.

**Neither object is on the request path.** The router reads the edge read model, step 1 of the
migration, designed in its own record.

**`adapter-sqlite` keeps one database.** The split is the Cloudflare adapter's. The contract suites
hold the end state of every crossing change on both adapters, and the Cloudflare adapter adds a
fault-injection suite that crashes between the halves. `HostAdmin` changes only additively:
cross-tenant list reads return `asOf` and `consistency: 'eventual'`.

**The words of D-75 stand.** The tenant directory object is the platform's record of a tenant. It is
not an app's scope, and in particular not D-75's home scope.

## Why

**The load is not routing.** On 2026-11-24 the directory took 419,156 requests against 19,615 routed
requests, about 21 to one, and its 1.3 GB at rest is mostly logs. One object every tenant's data and
every platform job passes through is what ran out of memory twice (#2868, #3324) and what a 10 GB cap
and a 1,000-requests-a-second soft limit bound. The fixed part per tenant is about 25 KB, so it is
not the size of the registry that forces the split but the throughput and the growth (rfc §5).

**The tenant is the grain where the invariants already are.** Of 53 transaction sites, the
read-decide-writes that matter are each about one tenant. Splitting by tenant keeps all of them
single-object, and leaves only uniqueness global.

**Status and name belong to the tenant, not the registry.** The registry would otherwise be written
on every suspension and read on every tenant page. Putting the authoritative copy in the tenant's
object keeps the registry small and rarely written.

**D1 for the index, not for the directory.** D1 has no interactive transaction (rfc §6), so a
read-decide-write cannot be written against it. The index is written by projection and read by
staff, which is what D1 is good at.

## Open choices for the owner

- Whether the registry keeps a projected copy of tenant status for staff tools, or only the index
  does.
- Whether the due index (K-69, no scheduled walk over tenants) lives in the registry or in the D1 index.
- How long a tenant's reads stay on its object with the old directory dual-written as the fallback,
  before writes cut over (rfc §12, step 3e).
- ~~Whether #1343's dashboard directory is moved straight into the tenant objects or first into
  today's shared directory~~ — decided 2026-12-17: through the shared directory now, and at the
  tenant object after 3f.

## Not built

All of it.
