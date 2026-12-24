---
status: building
layer: plan
description: Inventory of what the dashboard's own ControlPlaneDO holds and serves, and the phased plan with rollback for retiring it into the tenants' directory objects through the shared directory (#1343, K-68). No phase has been run in any environment.
---

# Retiring the dashboard's own control-plane directory

> **Target architecture — this plan reaches the tenant objects through the shared directory.** Each
> team's rows go to its tenant's directory object, as the target says, but they go in through today's
> shared directory, which the target's write cut-over (step 3f) takes out of the path. Whether each
> part is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md#10-the-platforms-own-data-at-scale) and only there.

Decision record for [#1343]. This is a source-code inventory and a migration plan, **not evidence that either live directory has been reconciled**. No live data has been read or changed for it, and every size below comes from code paths, not from an environment. The dashboard's own `ControlPlaneDO` remains bound in both dashboard environments (`apps/dashboard/wrangler.jsonc`); `hostFor` still passes it to `CloudflareScopeHost` (`apps/dashboard/src/worker.ts`). The shared directory is a different DO, reached through `CONTROL_PLANE_SVC`.

The first two revisions planned a move into the shared directory. This revision changes the destination to the tenant objects ([K-68](../decisions/K-068-the-control-plane-directory-is-a-small-global-registry-and-one-directory-object-per-tenant.md), whose open choice on this was settled that way), adds two constraints the move into the tenant objects brings, and records the owner's answers of 2026-12-17.

## What the dashboard's directory is

- **The same class as the control plane's.** `ControlPlaneDO` in `apps/dashboard/src/worker.ts` extends the adapter's class and only hides `ROUTES` unless `LOGIN_TEAMS_FROM_KV` is on. It is one object, `idFromName('control-plane')`.
- **The split's machinery is in it and does not run.** The dual-write, backfill, comparison and cut-over of K-68 steps 3b to 3e are built only where `TENANT_DIRECTORY` and `DIRECTORY_REGISTRY` are bound. The dashboard binds neither.
- **A team's id is its shared tenant's id.** The narrowed seam's `ensureTenant` posts the team's own id, so every mirrored team already has a tenant in the shared directory. Its tenant directory object is fed only where K-68's dual-write and backfill run (`DIRECTORY_MIRROR`, `DIRECTORY_BACKFILL`): today the test environment. In production the shared directory feeds no tenant object yet, so there the team's record stops in the shared directory, as every other tenant's does, until K-68's own rollout of the mirror and the backfill moves it (Phase 4).

### Who calls it

| Caller | How | What for |
|---|---|---|
| The dashboard's worker | `hostFor` → `CloudflareScopeHost({ controlPlane: env.CONTROL_PLANE })` | 38 `HostAdmin` methods (below), and `validateScopeAccess` behind `host.getScope` on every authenticated request |
| The dashboard's `ScopeDO` | its own `CONTROL_PLANE` over RPC | every `ctx.check` of a scope that has not received a projection. `SCOPE_LOCAL_PERMISSIONS` is on in the test environment and absent in production, so in production every dashboard check reads this object |
| The dashboard's `SweeperDO` | `hostFor(env, { membership: true })` | the executor drain (#1184) |
| `GET /api/internal/directory-inventory` | the object directly, `directoryInventory()` | phase 0's counts |

Nothing outside the dashboard's script reaches this namespace. `GithubRepoLinkDO` is a separate class and does not touch it.

## What is in it, and where each part goes

The table names and keys are from the directory schema in `packages/adapter-cloudflare/src/control-plane-do.ts`. “Local” means the dashboard deployment's `CONTROL_PLANE` binding, not its `ScopeDO`. *m* is a team's member count. A code path proves that a row *can* be present; only the read-only inventory (phase 0) establishes which rows are present.

| Local table and key | Rows per team | Dashboard use | Destination |
|---|---|---|---|
| `tenants` (`tenant_id`) | 1 | `provisionDashboard` creates the team; team deletion changes its `status`; login reads its name, slug and status. | **The tenant's object**, through the shared directory. The mirror ensures the tenant and its name today but not its `status`, so a deleted team stays `active` there. |
| `scopes` (`scope_id`) | 1 | `provisionDashboard` creates and activates the team's **dashboard** scope; `listScopes(vertical: dashboard)` finds it; `validateScopeAccess` admits it. | **None.** No row in the shared directory or the tenant's object (Decisions). |
| `_substrat_identity_pools` (`provider`) | 1 in all | `ensureIdentityPool` | The registry's, as K-68 places identity pools. The shared directory already holds the pool. |
| `_substrat_identities` (`tenant_id`, `provider`, `external_id`) | *m* | Linked at team creation and invite acceptance, unlinked on leave, member removal and team deletion; read by login (`resolveIdentity`, `listIdentityMemberships`, `listIdentityTenants`) and `listIdentityLinks`. | **The tenant's object**, through the shared directory. Mirrored best-effort today; a failed link or unlink is logged. |
| `_substrat_roles` (`tenant_id`, `role_key`) | 4: `owner`, `admin`, `member`, `viewer` | `provisionDashboard` writes them; `reconcileRoles` updates them on a login's first resolve in an isolate. | **The dashboard scope** (constraint 2). Never tenant-wide rows. |
| `_substrat_tenant_tuples` (`tenant_id`, `subject`, `relation`, `object`) | about *m* live, plus a tombstone for each removal | Owner seat and the membership executor's tenant-level add and remove. | **The dashboard scope** (constraint 2). |
| `_substrat_entitlements` (`tenant_id`, `entitlement_key`) | 2: `dashboard`, `invites` | Team bootstrap; legacy roster healing can grant `invites`. `payment-method` is read from the shared plane and never written here. | **The dashboard scope** (constraint 2): a constant of the dashboard's host, not a stored grant. |
| `orgs` (`org_id`) | 1 (`team`) | Team creation; legacy roster healing. | **The tenant's object**, through the shared directory. |
| `_substrat_connections`, `_substrat_connection_secrets` (`connection_id`), `_substrat_connection_grants` | 0 or 1, plus revoked history | The GitHub callback creates or replaces a connection; repository reads open its sealed installation reference. | **The dashboard scope** (Decisions, 2026-12-17), sealed under the dashboard's own key (phase 2c, built behind its switch). Never the shared directory or the tenant's object. |
| `_substrat_admin_log` (`id`) | about 10 at provisioning, then one per membership or connection change | Every local administrative write. | **Not copied.** Exported privately before 7b (Decisions). New writes land in the shared directory's admin log once phase 6 moves them. |
| `_substrat_access_log` (`id`) | one per sign-in or team switch, plus other audited reads | `listIdentityMemberships` records each login's read. | **Not copied**, as the admin log. Nothing drains or prunes it in this deployment: the drain and the lake capture run in the control plane's scheduled pass, and the dashboard has no cron. It is the one local table that grows with tenants times time. |
| `hostnames`, `verticals`, `vertical_versions`, `vertical_channels`, `scope_*`, `tenant_stores`, `blob_stores`, `lifecycle_*` | 0 for a team created since #978 | Written only by the embedded-mode arms in `provision.ts`, which a deployment no longer reaches: `controlPlaneFor` refuses without the service binding (#978). The catalog has written nothing since phase 2. | **Discarded** with the class in 7b. |

`dashboard_apps`, `dashboard_members`, `dashboard_team`, `dashboard_app_events`, `dashboard_app_env`, `dashboard_install_steps` and `dashboard_connect_links` live in the dashboard **ScopeDO**, and nothing here moves them. `GithubRepoLinkDO` and `SweeperDO` are separate bindings, also untouched. The schema creates about a hundred more tables that the dashboard never writes; phase 0 counts every one, so an empty table is a count, not an assumption.

The object's alarm runs the route read model's retry (inert while `LOGIN_TEAMS_FROM_KV` is off) and the version-migrations backfill (#1764) over the historical `vertical_versions` rows.

## Divergence and dependencies

The mirror in `src/identity-mirror.ts` writes tenant, display name and one identity link only. It logs failure and returns without failing the local request. A failed create or link leaves a local-only link until that user returns to `/api/me` or another mirror call. A failed shared unlink leaves a shared-only link. A shared-side change can also leave a different principal for the same `(provider, externalId)`; a count comparison misses that. `/api/teams/:teamId/identity-mirror` and `deriveIdentityDivergence` (#1366) expose missing, extra and conflicting links **for the caller's tenant**; phase 0 sums them across teams. The next mirror attempt may overwrite a shared-side difference, so every conflict needs review before any automated repair.

The local DO has three independent jobs today:

1. **Login and tenant selection.** `account.ts` uses `listIdentityMemberships` to answer which teams a login belongs to, then resolves the selected team. `listIdentityTenants` and `resolveIdentity` are used elsewhere in `worker.ts`. The existing `TenantNarrowedControlPlane` cannot answer the first, cross-tenant question because it requires a tenant at construction.
2. **Scope admission and administration.** `host.getScope` calls directory-backed `validateScopeAccess`; `provisionDashboard`, team lifecycle, role reconciliation, membership effects, org creation and GitHub connection operations use `host.admin`. Merely dropping `CONTROL_PLANE` makes these calls unavailable. A CP-less host's no-op directory gate assumes an upstream router checks lifecycle; the dashboard is reached directly, so that assumption needs an explicit replacement.
3. **Permission inputs.** With `SCOPE_LOCAL_PERMISSIONS` off, the checker reads role definitions and tenant tuples from the local directory. With it on, writes and `reconcileTenantProjection` project roles, tuples, entitlements and identity links into each scope, and the checker reads locally. This covers the permission path, **not** cross-tenant login, directory administration or `validateScopeAccess` (`docs/architecture/scope-local-permissions.md` §9 question 4).

### Four facts that constrain every shape

**Projection fan-out addresses every scope the directory lists, through the host's own scope namespace.** `fanOut` in `packages/adapter-cloudflare/src/host.ts` lists the tenant's scopes from the directory and sends the projection to each through `this.scopeStub(id)`. Today the local directory lists only the team's dashboard scope, so that is right. Put the dashboard's host over a directory that also lists the tenant's **app** scopes and a membership change would address a `ScopeDO` in the dashboard's namespace under an app's scope id, creating a Durable Object nothing serves. The same holds in reverse for the control plane's host meeting a dashboard scope row. Phase 2 exists for this.

**The scope-local switch is one-way per scope.** A scope that has received a projection reads its permissions from its own storage and has no path back. Turning `SCOPE_LOCAL_PERMISSIONS` off after scopes have switched stops the fan-out while those scopes keep reading their projection, so a later revocation would not reach them. Turning the flag off is therefore **not** a rollback for phase 1. Re-running `reconcileTenantProjection` is.

**A tenant's directory object has one writer, the shared directory** (constraint 1). `TenantDirectoryDO` checks its owner on every call, keeps a ledger of what it owes the shared directory, and is held to the shared directory by K-68's comparison (step 3d) and the cut-over's gate (step 3e). A row the dashboard wrote into the object directly would be a row the shared directory does not hold: the comparison would report it and the gate would refuse that tenant's cut-over. So until the write cut-over (step 3f) the dashboard writes **through the shared directory**, which dual-writes into the tenant's object where its mirror is on, and writes into the object first for a tenant that is cut over. The data still moves once: what the copy writes lands in the object in the same pass, and nothing is moved again when 3f lets the dashboard address the object.

**The dashboard's permission rows are not the tenant's** (constraint 2). The four role definitions, their tenant-level tuples and the `dashboard` and `invites` entitlements say what a person may do in the dashboard scope. As rows in the shared tenant they would say it for every scope of the tenant: the control plane's host projects a tenant's roles and tuples into every app scope it serves, and `invites` is the entitlement key of the invites module (`engine-invites`), so it would entitle that module in any of the team's apps that compose it. They stay with the dashboard scope.

## Target shape

The tenant's directory object holds the team's record: its status and name, its people's identity links (each naming the team's dashboard scope) and its org. The registry holds the identity pool. The dashboard scope holds what decides inside it: its role definitions, its members' tuples, written there by a scope-level membership executor, its two entitlements as a constant of the dashboard's host, and its GitHub connection, sealed under the dashboard's own key. Permissions are evaluated scope-locally, so no `ctx.check` reads any directory. The dashboard scope has no directory row; it is admitted on the tenant's status plus the scope's own `provisioned_for` receipt.

Until step 3f the dashboard reaches the tenant's record through the shared directory, over a privileged path that only the platform's own dashboard holds: a **direct Durable Object binding** to the control plane's directory class, needing no new HTTP routes and keeping the control-plane API's policy that identity resolution is not an HTTP route. Builder-facing routes stay tenant-narrowed. After 3f the same port in the dashboard addresses the tenant's object and the registry instead, and no data moves.

The builtin catalog is not written into any directory: it is a deploy constant (`CATALOG`), merged at read.

## Phases

The invariant every phase holds: **a login that resolves today resolves to the same principal the moment after, and no phase depends on a user returning to `/api/me`.** The local directory stays authoritative until phase 6. From phase 6 until 7a the shared directory decides, with a fallback to local whenever the shared side has no membership for a login the local side does. 7a requires an observation window with no fallback at all.

Every phase's code merges with its switch off, or its route answering 404, so the code alone changes nothing in an environment and reverting it is its rollback. **Setting a credential, turning a switch on or off and adding a binding are the owner's own steps in every environment, and so is everything in production.** One exception, for phases 1 and 2b in the test environment: once the owner has said yes to the run, the agent building this may call the routes there (the reconcile, the conversion as a dry run and for real, the catch-up, and the `scope-membership-owed` read), and asks the owner for each switch when the checks before it have passed. The inventory, which each walk's `inactive` is compared with, has a credential of its own and is not one of those routes: the owner reads it and pastes its `local` block, or the agent reads it there once the owner has said yes to that read. `scope-membership-take` and `scope-membership-redrive` act on one named row, and need the owner's word for that row. The phases go in the order below, and none starts before the previous phase's exit check is met. "Paste back" means the operator posts the named output on the tracking issue's private channel, not in a public comment.

**Phases 1 and 2b end on checks, not on a number of days.** The owner decided on 2026-12-19 that the 7-day waits both had are replaced by the checks each names below, done in the test environment first and then in production. A check that fails stops the phase where it stands: nothing further is switched on in that environment or the next, the cause is found and fixed, and every check of the phase is done again from the first. Production starts only when the owner says so, whatever the test environment showed. The waits of phase 6 (14 days with no fallback) and before 7b (at least 30 days) are not changed: they watch for a person who signs in seldom, which no check can stand in for.

**Each check names the answer that fails it.** A check that could not fail is no evidence, so each table below says what output stops the phase, and where a pass proves less than it seems, the check that covers the rest. A **whole walk** of a paged route is the first request without a cursor, then each with the `nextCursor` of the one before, until one answers null. Every answer is pasted back. A walk with a page that is not a 200, or whose last answer still carries a `nextCursor`, is not a pass. Nor is an answer that lacks a field its row reads (`enabled`, `switchOn`, `failed`, `owed`…): a missing list is not an empty one.

**A team that was not read is not a pass.** This holds for every walk in both tables, the dry run after the matrix, the rehearsal's second `owed` read and switch-off step 2 included:

- **A team in `failed`** was not finished, and is in none of the answer's other lists, so nothing else there would show it. Any walk with one is not a pass.
- **A team counted in `inactive`** (any status but `active`) was skipped, and the answer does not name it. A team being deleted (`deleting`) or already cleared (`reaped`) may be skipped: nobody is admitted to it. A suspended one has to be active again or deleted, and the walk run again. So `inactive` summed over the walk is compared with `deleting` and `reaped` together in `local.tenantsByStatus`, read from the inventory route (`GET /api/internal/directory-inventory`) as soon as that walk ends, never from phase 0's paste or an earlier walk's: each matrix deletes a team, so the count grows. One page is enough, since `local` covers every team. A walk where they differ, or where the inventory counts a suspended team, is not a pass; if a team was deleted while it ran, walk again and read again. A deletion can be undone while the team is `deleting`: one brought back goes through the environment's walks before anybody uses it. What was not done for a skipped team differs per walk:
  - the reconcile did not project it, so once active again its scope would decide on an older copy, a revoked role included;
  - the conversion, as the dry run, the pass before the switch and the catch-up alike, neither seated nor compared anyone, so once active again with the switch on, a member no earlier pass had seated would have no role;
  - the `owed` read did not ask it, so it may owe a copy, and with the switch off a person removed there would have their role back.
- **A team in `noScope`** is active and has no dashboard scope, so there was nothing to read. The conversion and the `owed` read name each one; the reconcile does not, and counts it as converged. Each has to be accounted for, a creation that stopped halfway for instance, and one that people use is not a pass.

The **matrix** is the same walk each time, by hand, against the deployed dashboard, pass or fail per row:

| Person or team | Expected | Fails when |
|---|---|---|
| Owner | reads the team, and may manage apps and members | any of the three is refused |
| Invited, after accepting | in the team at once, with the invited role and no more | the team is missing or a read is refused: the role did not reach the scope. Or an action the role lacks goes through |
| Removed | denied within 30 seconds, and the team is gone from their switcher | any read of the team still answers after that, or the switcher lists it |
| Left by themselves | denied within 30 seconds, and not back after any later step | the same, also when tried again after the last step |
| Deleted team | nobody reaches it after 30 seconds | any read still answers for its former owner after that |
| A permission-gated action | allowed to a role that holds the key, refused to one that does not | either half: both people try the same action |

**"Removed" and "left" do not show that the role is gone.** Both also sever the person's login in the team, and that alone denies them, so the two rows pass with their role still standing in the scope. For the removed person, the log check in phase 1 and the dry run after the matrix in phase 2b are what would show it. For the leaver only that dry run does, with the switch on. With it off, leaving keeps the role at the tenant node by design and projects nothing, so there is no line to find: the severed login is the whole of the denial, and what the row tests.

The 30 seconds are the dashboard's own: each isolate may keep a login's resolved team that long (`NODE_TTL_MS`), and only the one that served the removal drops it at once. Every invite accepted makes a new principal, so the same account invited again is a new person to the checks below. Note each one's `principal` from the team's member list before they are removed or leave: the conversion's answer names people by nothing else.

### Phase 0 — inventory, and an honest unlink

Code (on `main`): `GET /api/internal/directory-inventory`, gated on a credential set for it alone per environment, and a 404 while that credential is unset. It answers counts only: every local directory table with its row count, local teams by status, and, a page of teams at a time, the identity comparison with the shared directory summed over the page (local, shared, missing, extra, conflicting, teams that diverge, teams whose shared side could not be read). No team, person, login or id is in the answer. A failed shared unlink on member removal and leave is logged as `dashboard.identity-unmirror.failed`.

Steps: run the inventory in the test environment, then production, walking every page. Paste back the `local` block and the summed `identities` totals.

Exit check: every table with rows has a phase below that owns it, or the explicit decision to discard it. Rollback: none needed; the route reads only.

### Phase 1 — scope-local permissions in production

Code (on `main`): `POST /api/internal/projection-reconcile` walks the dashboard teams a page at a time (`?limit`, `?cursor`) and runs `reconcileTenantProjection` on each active one, answering how many converged, how many were inactive and left alone, which did not converge and why, and the next cursor. It answers 404 while its own credential is unset; the inventory's credential does not open it. It flips no flag: with scope-local permissions off it answers that it is off and reaches no team, since the host projects nothing then and a count of converged teams would be false. A dashboard team's directory holds one dashboard scope, so the fan-out is one scope per team (`scope-local-permissions.md` §9 question 1); phase 0's counts confirm it.

Steps: in the test environment, where the flag is already on, run the reconcile and paste back its summary. Walk the matrix and paste it back. Then the owner sets the production flag and does the same there, on a team staff own.

Exit check, in the test environment and then in production (the owner's decision of 2026-12-19, in place of 7 days without a projection failure):

| Check | When | Stops the phase |
|---|---|---|
| Reconcile, a whole walk: every active scope reads locally | right after the flag (production), and first in the test environment | any answer without `enabled: true`. `enabled: false` says the flag is not on in the running build, nothing was projected, and no later check means anything. A team in `failed`. A walk that is not whole. `reconciled` 0 over the walk |
| The matrix | after that reconcile | any row that fails |
| No `substrat.projection-failed` line in the dashboard worker's log since the first reconcile, read as below | after the matrix, whose changes are the projections under test, and before the second reconcile, which repairs what it would show | any such line, or a log read that does not find the first reconcile's own line |
| Reconcile once more, a whole walk | last | the same as the first. `enabled: false` here says the flag went off during the phase, and the matrix and the log are done again too |

`converged` is not a check of its own: the route counts `reconciled` as `converged` plus `failed`, so it is below `reconciled` exactly when `failed` has a row. A team with no dashboard scope has nothing to project into and counts as converged; phase 2b's `noScope` is what names it, as above.

**Both phases' log check needs a build that writes the line** ([#4849](https://github.com/substrat-run/substrat/pull/4849)), running in that environment before the first reconcile: the deployed commit contains it, or the check is not done. Without it, a projection that failed was answered to the caller as a 409 or retried as a delivery, and no log said so, so an empty log proved nothing. The line is written by the host for every projection that fails once it has begun, whichever write, delivery or route asked for it, with the team, the scopes that refused and an error code, and no person. An empty result counts only if the same search, over the same period, finds the `dashboard.projection-reconcile` line the reconcile wrote, with its counts: that shows the log was kept and read. It also has to show the matrix's last request, so that a log still catching up is not read as an empty one. The line the route writes with the flag off, `enabled: false`, does not count. Two cases leave no line: a request cut off between its write and its projection, and the projection of one scope (a new team's, or one brought back from the archive) whose record cannot be read, which fails before it begins and answers the caller with the error. The second reconcile repairs either without showing it. The matrix is what would show it: the row of the person whose write was cut off, or a new team's owner who is refused.

Rollback: re-run the reconcile; a misbehaving scope is repaired by reconciling its tenant, and a wrong projection is fixed in code and then reconciled. Not the flag.

### Phase 2 — guards before any shared write

Code (on `main`): the catalog writes nothing to a directory; the platform's pass over scopes steps over a scope no script it reaches serves (`servedElsewhere`); a host given `projectsVerticals` projects only into scopes of the verticals it serves. The dashboard does not set `projectsVerticals` yet. Setting it is an operational checkpoint: a scope already reading its projection never falls back to the directory, so a projected scope the option would exclude stops receiving revocations and needs continued projection or an explicit reconciliation first.

### Phase 2b — the dashboard scope holds its own permission rows

Code: behind a switch, off by default, the dashboard's host takes its role definitions and its members' tuples from the dashboard scope and nowhere else, and holds `dashboard` and `invites` as a constant of its own host instead of reading stored grants. Its later writes go there too: the owner seat, an invite accepted, a member removed or leaving and a role reconcile are written in the dashboard scope through its bounded role doors, by a scope-level membership executor that keeps its removal fence in the scope. That executor's shape is [K-82](../decisions/K-082-a-scope-whose-roles-are-its-own-effects-membership-in-its-own-store-with-the-removal-fence-beside-the-role.md), ratified on 2026-12-17 with its three questions answered. Off, the local directory decides as today. This phase is a permission checkpoint: the pull request shows where each role, tuple and entitlement is decided before and after.

What is built of it: the members' tuples, behind `DASHBOARD_SCOPE_MEMBERSHIP` (the steps below), and the role definitions, behind a switch of their own, `DASHBOARD_SCOPE_ROLE_DEFINITIONS`, off. On, a check inside the dashboard scope resolves a role against `ROLES` in the dashboard's code (`DECLARED_ROLES` in `apps/dashboard/src/provision.ts`, passed to `defineScopeDO` as `declaredRoles`) and never against the stored row, so no stored definition, however it was written, widens or narrows a role there; a role door's bound at the scope reads the same definition, on both hosts. A check at the tenant node and every directory unit keep the stored rows, which `reconcileRoles` keeps equal to `ROLES`. Only the definitions move: who holds a role is read where it was, so a removal takes effect at once with the switch on or off, beside a concurrent write, and after the switch goes off again. The set is judged when the worker loads, with `defineRole`'s reserved-key rule, against every module the scope lists or registers. It reads the switch at every check and writes nothing, so off needs no copy and no step before it: the stored rows are what it reads again. It can go on before or after `DASHBOARD_SCOPE_MEMBERSHIP`, and its check is one row of the matrix with a stored definition changed by hand. The two entitlements, behind a switch of their own, `DASHBOARD_SCOPE_ENTITLEMENTS`, off: on, the §4.3 gate answers from `DECLARED_ENTITLEMENTS` in the dashboard's code (`apps/dashboard/src/provision.ts`, the entitlement keys of `MODULES`: `dashboard` and `invites`), in the coordinator (`CloudflareScopeHost`'s `declaredEntitlements`) and in the dashboard scope's own gate (`defineScopeDO`'s), and never reads `_substrat_entitlements`. It fails closed both ways: a declared key is held though no grant is stored, a key the set does not name is not held though one is, and a switch that cannot be read refuses the call. The scope's gate answers from the set whatever its permission source, so it never trusts upstream for a key the set omits. Team bootstrap keeps writing the stored grants, and the switch writes nothing, so off needs no copy and no step before it. It can go on before or after the other two switches; its check is one row of the matrix with both stored grants revoked by hand. It has not run anywhere.

Steps: after phase 1's exit check in the same environment, run the one-time conversion (`POST /api/internal/scope-membership-convert`), a dry run (`?dryRun=1`) first and then for real. A request handles one page of teams (20 unless `?limit` says otherwise, at most 50), and one without a cursor starts at the first page again, so every run, the dry run, the conversion and the catch-up alike, follows `nextCursor` until it is null. Before the switch goes on:

- **No team is left in `failed`.** A failed team is reported and the pass goes on. Retry it (the conversion is idempotent) until it converts; the switch waits for every one.
- **`unmatched` is empty, or the owner has reviewed every row.** Each pass, a dry run too, ends by comparing the roles the scope holds with the team's memberships, and names each seat (team, person, role, why) that no membership answers for: the tenant role was taken, has expired or will, was never held, or the person has no login in the team. The pass takes none of these, because the admin log does not tell a seat an earlier pass left from one somebody meant. A reviewed seat that should go is taken by name, `POST /api/internal/scope-membership-take` with `{ teamId, principal, roleKey }` on the same credential; it compares again first and refuses a member's own seat. One left in place keeps its role in the team once the switch is on.
- **The last pass is a whole one.** Both lists are read from one run over every page, with no other pass running, after the last failure or take. A request that never answered counts as a failed page. A team counted in `inactive` was neither converted nor compared, so each is one being deleted, or is passed over again once it is active.
- **Every role skipped for carrying an expiry is reviewed.** A scope seat has no expiry, so the conversion seats none of them, and a person holding only such a role has no access in the scope once the switch is on. Wait until each has expired, or the person holds a role without one, before switching on; nobody extends an expiry to make a role convert.

Then the owner switches it on in the test environment, and at once the conversion runs once more, every page again, as the catch-up for an invite accepted in between, and phase 1's matrix is walked again; then production, in the same order, every step the owner's.

The conversion seats through the conditional seat (`HostAdmin.seatScopeRoleUnlessRemoved`): a person is seated only while their latest scope membership record is not a take, judged in the same task as the seat on both hosts, so a removal at the scope that commits while a pass runs is never undone. That lifts the first of the two holds #4805 set on running it.

With the switch off, a removal takes the person's dashboard-scope seats in the membership executor (`takeScopeSeats` on the tenant-level mount), on the inline run and when the retry carries a pending removal out alike. It reads the seats before the directory unit, holding each to the remover's bound, so a removal the remover could not make whole is refused whole, and reads them again after the unit has taken the tenant role, taking what is there then. A removal at the tenant node records no take at the scope, so the conditional seat cannot see it; instead each pass ends by reading the scope's roles, the tenant roles and the team's logins again, also when one of the team's seats failed, and takes back each seat it asked for itself whose person is no longer a member. Whichever of a removal and a pass runs second sees the other's write. Leaving severs the login and leaves the tenant role in place, so the conversion seats nobody without a login in the team. Whatever is left when a pass stops short is named by the next one, in `failed` or `unmatched`, and the two lists above are what the switch waits for. That lifts the second hold. Nothing calls the route on its own: the owner does, or, in the test environment, the agent on the owner's yes to that run.

Exit check, in the test environment and then in production (the owner's decision of 2026-12-19, in place of 7 days with no changed refusal):

| Check | When | Stops the phase |
|---|---|---|
| The four conditions above, from one whole walk | before the switch goes on | any answer without `dryRun: false` and `switchOn: false`: it is not the pass meant. A team in `failed`. A team in `noScope` nobody can explain. A row of `unmatched`, or a role with `skipped`, nobody has reviewed. Everyone who left with the switch off is `skipped` for having no login, each matrix's leaver included: reviewed means it is confirmed that they left. A walk that is not whole. The switch stays off |
| The catch-up, a whole walk | at once after the switch, since an invite accepted or a team made after the last pass has no access until it runs | any answer without `dryRun: false` and `switchOn: true`: it seated nobody, or the switch is not on in the running build and nothing after this would test it. A team in `failed`. A role with `skipped`, or a row of `unmatched`, that the pass before the switch did not have and nobody can account for: a person who should have access, or a seat nobody should hold. Somebody who left in between is accounted for, and so is a seat whose copy is still in `owed`. Switch off, by the steps below |
| The matrix | after the catch-up | any row that fails: switch off |
| `GET /api/internal/scope-membership-owed`, a whole walk: no copy waiting, retrying or given up | after the matrix, whose changes are the copies under test; a sweeper pass (two minutes) may be needed first | any answer without `switchOn: true`. A copy in `gave-up`, or any still in `owed` after ten minutes. A team in `failed`. `checked` below the number of teams the catch-up converted, less those deleted since |
| The conversion as a dry run, a whole walk: the matrix's changes are in the scope and in the copy | after `owed` is empty | any answer without `dryRun: true` and `switchOn: true`. A team in `failed`. The person this matrix invited, who is still in the team, without a row in `roles` that has both `tenantNode` and `scopeBefore` true: the scope did not write the role, or no copy of it was made. This matrix's removed person or leaver, by the principal noted, in `roles` or `unmatched`: their role still stands on one side. (Somebody who left earlier, with the switch off, stays in `roles` as `skipped`, as reviewed before the switch.) Any other row of `unmatched` nobody can account for: every copy has landed by now. `seated` above 0: somebody has no role in the scope |
| No `substrat.projection-failed` line in the dashboard worker's log since the switch, read as in phase 1 against the `dashboard.scope-membership-convert` line the catch-up wrote (`dryRun: false`, `switchOn: true`) | where scope-local permissions are on, after the copies have landed, since a copy is projected too, and before the reconcile below | any such line, or a log read that does not find the catch-up's line |
| Reconcile, a whole walk | last, where scope-local permissions are on | as in phase 1, an answer without `enabled: true` included |
| Off, by the steps below, and on again from the conversion, with the matrix after each | the test environment only, before production is asked for | off: the second read of `owed` does not answer `switchOn: false`, names a copy, has a team in `failed`, or has `checked` below the first read's, less the teams deleted since. The reconcile of step 3 fails as in phase 1. A row of the matrix fails. A `substrat.projection-failed` line since step 3's reconcile, read after that matrix as in phase 1, since with the switch off the tenant node's writes are what is projected. On again: any row above, done again from the first, the conversion before the switch included |

Two of these need the others. The matrix passes with the switch off as well, so it says nothing about the switch without `switchOn: true` before and after it. An empty `owed` is also what a switch that recorded nothing would answer, so it counts only with the dry run after it, where the invited person's row can be there only if the scope took the role and its copy landed.

Rollback: switch it off. While it is on, each decision is copied into the local directory as a versioned copy of the scope's state that the directory never re-decides, and a delivery counts as done only once its copy has landed, so off decides as the scope last decided; the switch-off step first confirms that no delivery is pending or dead-lettered (K-82).

The switch-off step, in order:

1. With the switch on, read `GET /api/internal/scope-membership-owed` over every page (`?limit`, `?cursor`, on the conversion's credential). It changes no role and names each write whose copy has not landed: `waiting` and `retrying` clear on their own as the sweeper passes (every two minutes), `gave-up` does not. Go on only when it answers `switchOn: true`, and `owed` and `failed` are empty over every page. A team in `inactive` was not read, so each has to be one being deleted or already cleared, by the count above. For one in `gave-up`, fix what its `error` names, then `POST /api/internal/scope-membership-redrive` with `{ teamId, eventId }` on the same credential makes it due again for the sweeper, and the read is run over every page again. It decides no role: the copy takes the person's roles from the scope when it runs, and the directory takes them only at a later position than it holds. It answers with a refusal while the switch is off.
2. Switch off, and read the same route again. The copies are mounted only while the switch is on, so one for a write that committed between the first read and the deploy is never delivered with it off. Go on only when it answers `switchOn: false`, `owed` and `failed` are both empty over every page, and `inactive` holds only teams being deleted or already cleared. If a copy is named, switch on again, let it land, and start over. A team in `failed` was not read and may still owe one, a removal included, which would give the person their role back: read again, and if it still does not answer, switch on again and find out why.
3. Where scope-local permissions are on, run `POST /api/internal/projection-reconcile` over every page, so each scope reads the tenant roles the copies left rather than an older projection.

The scope's own seats stay after switching off, and still confer. An invite accepted while it is off seats its person at the tenant node only, so switching on again starts from the conversion, as the first time.

### Phase 2c — the GitHub connection moves into the dashboard scope

Code (on `main`): behind `DASHBOARD_GITHUB_IN_SCOPE`, off by default, the dashboard scope holds the team's GitHub connections in a table of the dashboard module's own (`dashboard_github_connections`, migration `0016-github-connections`), one row per connection keyed by the id the local directory gave it, with the installation reference sealed under the dashboard's own key (`SECRET_BOX_KEY`). A scope's store has no connection tables (connections are directory rows in both adapters), and the module's own table keeps them inside the dashboard scope without a kernel change. Two operations are the whole store: `dashboard/github-connections` reads the live rows and any rows the caller names, and `dashboard/adopt-github-connections` takes the directory's rows in, inserting a row whose id the scope lacks and carrying a revoke onto a live one, and nothing else, so a revoked row is never made live again and a held row's sealed pair is never replaced by a retried or older copy. A revoked row keeps no sealed pair, as the directory keeps none: it is blanked whether it arrives revoked or is revoked in the scope, and no read answers one. What the copy seals names the team and the connection it belongs to, and is opened only there, so one team's row copied into another opens nothing. With the switch on, every repository read first copies in what the local directory holds and the scope lacks, then opens the connection in the scope; the install callback asks `begin-connection` again as the signed-in person before it writes (a person whose right was taken while they were on GitHub connects nothing), writes the local directory's row first as today, and copies it in at once. Off, the local directory holds and opens it as before.

One difference from the plan as first written: no `HostAdmin` read hands out a connection's sealed pair, so the copy opens the installation reference in the dashboard's worker (`openConnection`), which does so on every repository read already, and seals it again under the same dashboard key. The key never changes and nothing leaves the dashboard's script; adding a read of sealed pairs to both adapters only to avoid that open was not taken.

The dashboard has no route that disconnects GitHub without connecting again; a reconnect of the same account is what revokes one. When phase 7a removes the local directory, the callback writes the scope directly and the copy goes.

Exit check: in the test environment, with the switch on, connect, list repositories and branches, set up CI on a repository, and reconnect the same account; then production. Rollback: switch it off; the local copy is written first while it is on, so off reads what was connected last.

### Phase 3 — the port, and a shadow read

Code (on `main`): the dashboard's host takes its directory from `directoryFor` (`apps/dashboard/src/directory-shadow.ts`), the one place every directory call it makes, its own reads of scope admission and identity included, passes through. `DASHBOARD_DIRECTORY` selects the mode: unset or `local` hands the host its own binding, the same object as before; `shadow` also reads the shared directory for a sample of the reads that decide who a login is and which team it may enter (`getTenant`, compared as the team's status and name, not its slug, which on the shared row is whatever its first writer chose; `resolveIdentity`, `identityMemberships`, `identityTenants`, and scope admission, compared as the team's tenant status on both sides, the rule the shared side will admit by; a local refusal about the scope itself is not compared), and logs one line `dashboard.directory-shadow` naming the read and the outcome (`same`, `missing`, `extra`, `conflicting`, `unreachable`, `slow`), never a login, team or principal. Local always answers. Any other value, `shared` included until phase 6 builds it, refuses. Permission reads are never shadowed (constraint 2), and the shared directory is never asked to publish a login's teams. Only the paths a person or the builder drives are shadowed: the sweeper's scheduled pass and the serving notices keep the dashboard's own binding under any mode, since they admit every team scope on each pass and would otherwise make up most of the shadow's traffic while saying nothing about who a login is. The binding, `SHARED_CONTROL_PLANE`, is optional in code and is **not** in `wrangler.jsonc` until the owner adds it; without it, or without a rate, `shadow` compares nothing and says so once per isolate. Sampled conservatively, because the shared directory is one Durable Object with a history of running out of memory: `DASHBOARD_DIRECTORY_SHADOW_RATE` is the fraction of those reads compared, none unless set (one in twenty, `0.05`, is the intended start), and a shared read slower than 250 ms is logged `slow` while the request goes on with the local answer, so a request waits at most that long beyond its own read.

Steps: add the binding, select `shadow` with a rate, and in the test environment after 24 hours group the shadow lines by kind and outcome and paste the table, with the shared directory object's CPU and memory over the same window. Production after 72 hours, the same.

Rollback: select `local`. Nothing reads the shadow's result.

### Phase 4 — continuous copy of the team's record, local to shared

Code: an idempotent per-team copy, keyed on the local ids, through the privileged path, of the team's record only: the tenant with its status (the dashboard scope row is **not** copied), its identity links, and its org. Every identity link is copied **naming the team's dashboard scope**, including a local link that names no scope: with no scope row in the shared directory, the link's own scope is the only place a login's landing scope can come from (phase 6). Role definitions, tuples and entitlements are **not** copied (constraint 2). GitHub connections are **not** copied: they stay with the dashboard scope (phase 2c). The copy runs after every local tenant-level write, at the same hook as the fan-out, and as a paged staff sweep; both are off until switched on. It replaces the `/api/me` mirror. A row only the shared side holds is **reported, never deleted**: the builder plane writes some of them. A conflict is reported, never overwritten. Where the shared directory's mirror is on, what the copy writes lands in the tenant's object in the same pass. That is the test environment today; in production the copy stops in the shared directory, and no phase here waits for production's mirror and backfill, which are K-68's own rollout. Nothing is lost by that order: the team's record is in the shared directory, the one place K-68's backfill reads from.

Built, behind `DASHBOARD_TEAM_RECORD_COPY`, which is off (`apps/dashboard/src/team-record-copy.ts`): the copy plans each team's writes from a read of both sides (`planTeamRecordCopy`) and writes only what is missing, so a second run writes nothing. It writes through the shared directory's own object over `SHARED_CONTROL_PLANE`, with an admin row for each write as the dashboard's actor, never through a host: a host's tenant-level write fans out into the team's app scopes, and from the dashboard's script that would reach them through its own scope namespace. On, the copy replaces the mirror at the mirror's call sites (team creation, an accepted invite and `/api/me`); a write elsewhere (a rename, an org, an unlink) waits for the sweep. `POST /api/internal/team-record-copy` is the sweep, a page of teams at a time (404 without its own credential, 503 without the binding), and writes nothing while the switch is off or with `?dryRun=1`, answering what it would write. **One departure from the code paragraph above: the tenant's status is reported (`status-differs`), never written.** The shared tenant's status governs the team's apps, and the directory's own status write to `deleting` arms the reap of the shared tenant, apps included, which a copy must never start; a status is moved by the doors that own it. Neither is a team copied into the shared directory that is not active locally (`local-closed-not-created`), nor a team the shared side has reaped (`shared-tombstone`). A link to a login pool the shared directory does not hold, or holds for another tenant, is refused before any write (`link-pool-refused`); a shared link that names another scope is reported (`link-other-scope`), not rewritten. Every finding is a kind, a team and the row's key; the logged lines carry the kinds alone.

Steps: run the sweep in the test environment and paste the phase-0 inventory totals, with K-68's comparison of the copied teams' objects against the shared directory (step 3d); then production, where the inventory alone applies.

Exit check: two consecutive daily inventories with nothing missing, nothing conflicting, and every extra row explained by the shared-side writer that made it. Rollback: stop the copy. What it wrote is additive and nothing decides on it yet.

### Phase 5 — resolve conflicts

A person reviews every conflicting identity link. The truth is the principal on the team's roster row in its dashboard scope; the wrong side is corrected by a staff unlink and relink. Then a final sweep and inventory. Paste back the totals: zero missing, zero conflicting. No writer hold is planned: phase 4's per-write copy keeps the difference at zero, and a short hold of directory writers is the fallback if the inventory will not stay there.

### Phase 6 — cut over, with a fallback and a reverse copy

Code: under `shared`, login reads go to the shared directory. The dashboard lands a login in the scope **its identity link names**, not in a scope row: the shared directory holds no dashboard scope row, so today's membership read, which takes the scope from a join on `scopes`, answers no scope, and `landIn`'s fallback to `listScopes` finds none. The membership read therefore also returns the link's own scope id (an additive field), and the dashboard confirms that scope by asking the scope itself: its `provisioned_for` receipt must name the team's tenant and the scope must run the dashboard. **When the shared side has no active membership for a login, or has one whose link names no scope or a scope that fails that confirmation, and local has one, the local answer is used and `dashboard.directory-fallback` is logged.** That is what keeps every signed-in user resolving. Scope admission reads the shared tenant status and the scope's own receipt, the status cached 60 seconds (Decisions). Writes of the team's record go to the shared directory, and the phase-4 copy runs in reverse, shared to local, so the local directory stays a valid rollback target.

Steps: in the test environment, sign in as an existing member, switch team, create a team, invite and accept, remove a member, leave, delete a team, list GitHub repositories, create and update an app; paste pass or fail per step. The same in production on a team staff own. Daily, paste the fallback count and the inventory in both directions.

Exit check: **14 days** with no fallback and no difference in either direction; any fallback restarts the count. Rollback: select `local`. Run the inventory in the local direction first to confirm the reverse copy holds every write made since the cutover.

### Phase 7a — remove the binding, keep the data

Starts only once phases 2b and 2c have run (Decisions; K-82, ratified). Code: remove the fallback, the reverse copy, the mirror (`identity-mirror.ts`'s write half, the `/api/me` background call, the per-team mirror route), the embedded-mode arms, and the dashboard's `CONTROL_PLANE` binding. **Keep the `ControlPlaneDO` export and change no migration**, so the local data is retained and reachable again by restoring the binding. Rollback: restore the binding and the variable; first reverse-copy any write made since 7a, from code still in history.

### Phase 7b — delete the class

Only after: 7a has run **at least 30 days** with no rollback; a final export of the local directory has been taken and verified readable, and kept privately under the retention decision (below), never in the repository or a public artifact. Then a new migration tag, in **both** environments' migration lists:

```jsonc
{ "tag": "v4", "deleted_classes": ["ControlPlaneDO"] }
```

and the export goes. This deletes every row in the **dashboard's** namespace of that class and nothing else: the control plane's class of the same name belongs to a different script. The test environment proves it first, with the shared-side inventory counts unchanged across the deploy. This step cannot be undone. The original v1 tag stays in history.

### After step 3f

When the write cut-over takes the shared directory out of the tenant's write path, the port's shared implementation addresses the tenant's object and the registry directly. The rows are already there, so nothing is copied.

### A link that fails to reach the shared directory during the move

Before phase 6 the person is unaffected, because local decides. The failure is logged, the per-write copy and the daily sweep retry it without waiting for them to sign in again, the inventory counts it as missing, and phases 5 and 6 do not start while any is missing. Between phase 6 and 7a, the fallback resolves the person from local, logs it and restarts the 14-day count while the copy retries. A conflicting link (one login, two principals) is never repaired automatically in either direction; it blocks the cutover until a person resolves it against the roster. After 7a there is no local copy, which is why 7a needs a window with no fallback.

## Tests

- One table-driven test of the divergence derivation over every fact the copy carries: missing, extra, conflicting, a tombstone not resurrected, a tenant status that differs.
- Phase 2b: with the switch on, a member's check is decided by the dashboard scope alone, and no tenant-wide role, tuple or entitlement row is read or written.
- Phase 4: the copy between two real directories writes the tenant, its name, every link named for the dashboard scope and the orgs, and no role, tuple or entitlement; a second run writes nothing; a status, a conflicting link, a pool the shared side refuses and a slug clash are reported, with nothing written after a refused tenant; the sweep reports a team with no dashboard scope and an unreachable shared side, and a dry run writes nothing (`team-record-copy.test.ts`).
- Phase 2b's entitlements: with `DASHBOARD_SCOPE_ENTITLEMENTS` on, a declared key is held with no stored grant and an undeclared key is not held with one, on both hosts and in the Cloudflare scope's own gate behind a coordinator that declares nothing; off, the stored grants decide again, and on again the set does (`declaredEntitlementsContractSuite`, `members-team-routes.test.ts`).
- Phase 2b's role definitions: with `DASHBOARD_SCOPE_ROLE_DEFINITIONS` on, a stored definition changed by hand changes no check inside the dashboard scope and no door's bound there, and does again once it is off; a removed member loses access at once in both states, beside two concurrent writes, and after the switch goes off again (`declaredRolesContractSuite` on both hosts, `members-team-routes.test.ts`).
- Phase 2c: with the switch on, a copied connection opens in the dashboard scope under the dashboard's key, repository reads and the callback use it there, a revoke reaches the scope once and no later copy undoes it, and a person whose right was taken before the callback connects nothing (`test/github-connections-scope.test.ts`, `test/github-team-routes.test.ts`).
- The copy against two real directories: after a copy the two agree; a second copy writes nothing; a conflicting link is reported and left alone; every copied link names the team's dashboard scope, a local link that named none included; no role, tuple, entitlement or connection row reaches the shared directory.
- The fallback: the shared side lacks a link the local side has, and the login resolves to the same principal and writes one fallback line.
- Landing with no scope row: a shared membership whose link names the dashboard scope lands there once the scope's receipt confirms it; a link that names no scope, or a scope whose receipt names another tenant, falls back to local and writes one fallback line.
- The fan-out guard, on workerd: a directory listing a team's dashboard scope and an app scope; a membership change projects into the dashboard scope only and creates no Durable Object under the app's id.
- With 7b, a source assertion that the dashboard's configuration binds no local `ControlPlaneDO` and lists it in `deleted_classes` in both environments.

No test runs against a live environment; the test environment is driven by the steps above.

## Checkpoints

| Phase | Checkpoint |
|---|---|
| 0 | Staff route and its answer's shape |
| 1 | Permission: changes how production answers `ctx.check`, one way per scope |
| 2 | Adapter contract: which scopes a fan-out and the shared enumerators reach |
| 2b | Permission: where the dashboard's roles, tuples and entitlements are decided and written |
| 2c | Migration: where the dashboard scope keeps its GitHub connection |
| 3 | Privileged path from the dashboard to the shared directory |
| 4, 5 | Migration: the team's record written into the shared directory and its tenant's object |
| 6 | Migration: authority moves |
| 7a | Migration: the rollback target's binding is removed |
| 7b | Migration, destructive: `deleted_classes` |

## Decisions

Settled with the second revision, and still holding:

- The plan is the staged dual-read and cutover, with the phases above. A one-shot copy and keeping login local are not pursued.
- Historical embedded-mode rows are discarded (above).
- The observation windows are 14 days with no fallback (phase 6) and at least 30 days (7a to 7b). Phase 1's 7 days were replaced on 2026-12-19 (below).
- Shadow reads are sampled as phase 3 states.
- The privileged path is a direct Durable Object binding (Target shape).
- **The local admin and access logs** are exported privately, before 7b, to a staff-only storage location; the export is kept 90 days and then deleted. The rows themselves go with the class in 7b.
- **The dashboard scope has no directory row** (`scope-local-permissions.md` §9 question 4): none in the shared `scopes` table and none in the tenant's object. It is admitted on the team's tenant status plus the scope's own `provisioned_for` receipt, which names its tenant and refuses any other. A team has exactly one dashboard scope, created and removed with it, so the tenant's status carries its whole lifecycle. Nothing in front of the dashboard checks lifecycle, so the dashboard reads the tenant's status itself, once per sign-in and team switch, cached for **60 seconds**: suspending or deleting a team takes effect within that window, not on the very next request. Staff tools that need the dashboard scopes derive them from the team list, one per team.

Settled by the owner on 2026-12-17, with this revision:

- **The destination is the tenant's directory object, reached through the shared directory until step 3f**, and addressed directly after it (constraint 1). Waiting for 3f before any of this starts is not pursued.
- **The dashboard's role definitions, tuples and entitlements stay with the dashboard scope** and never become tenant-wide rows (constraint 2, phase 2b). This replaces the second revision's copy of them into the shared directory.
- **The new Durable Object binding stays out of `wrangler.jsonc`** until the owner decides to add it; the code treats it as optional.
- **This work is code behind switches that are off, and documentation.** Every run, switch and binding is the owner's step. (For runs in the test environment, amended on 2026-12-19, below.)

Decided by the owner on 2026-12-17, after the questions were reopened:

- **A GitHub connection stays with the dashboard scope**, sealed under the dashboard's own key, and never enters the shared directory or the tenant's object (phase 2c). The earlier answer (open with the dashboard's key, seal under the control plane's) could not be built: the connection box is symmetric, the dashboard's host opens and seals its connections itself, and a directory's canary refuses a host whose key does not open it. Having the control plane seal and open them was the other option, not taken.
- **The dashboard's later permission writes are written in the dashboard scope itself**, through its bounded role doors, by a scope-level membership executor with the removal fence moved into the scope (phase 2b). Role definitions and the two entitlements are constants of the dashboard's code, so only the tuples need the executor. Its shape is [K-82](../decisions/K-082-a-scope-whose-roles-are-its-own-effects-membership-in-its-own-store-with-the-removal-fence-beside-the-role.md), ratified on 2026-12-17 with its three questions answered as recommended: no skew at scope level, the admin rows in the scope beside the role, and only a scope whose host declares its roles its own. Keeping the local directory as a store for these rows alone was the other option, not taken.

Settled by the owner on 2026-12-19:

- **Checks replace the 7-day waits of phases 1 and 2b**: the matrix, one whole pass with `failed` empty and `unmatched` reviewed, no rollback copy waiting or given up, and no `substrat.projection-failed` line, each with what stops it (the two exit checks above). The waits of phase 6 and before 7b stand.
- **The test environment goes through all of phase 2b, the switch off and on again included**, before production is asked for. Production needs the owner's word each time: for phase 1's flag, for the conversion and for the switch.
- **The agent building this may call the routes in the test environment**, once the owner has said yes to the run, as was given for phase 2b's conversion there: the reconcile, the dry run, the conversion, the catch-up and the `scope-membership-owed` read. Setting a credential and turning `DASHBOARD_SCOPE_MEMBERSHIP` on or off, the rehearsal's off and on included, stay the owner's own steps in the test environment too, done when the agent says the checks before them have passed. Everything in production stays the owner's.

[#1343]: https://github.com/substrat-run/substrat/issues/1343
