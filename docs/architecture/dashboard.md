---
status: built
layer: plan
description: The tenant-facing self-service surface. apps/dashboard.
---

# The Dashboard — the tenant-facing self-service surface

> **Target architecture — this document describes today's shape.** The target changes where the
> dashboard's own control-plane state goes: to the tenant's directory object, not to the one shared
> directory ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)); and it
> shows an app and its installs as one object, where this document's **My apps** is a list of
> installs ([target §9](../target-architecture.md#9-versions-and-releases)). Whether
> each change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** **built** — `apps/dashboard`. §4's authority model is enforced by the control plane,
and the audit row names the customer's own member beside the service that carried it (#977). Sibling to
[control-plane.md](control-plane.md) (the operator console) and
[kernel-design.md](kernel-design.md) (tenancy, permissions, provisioning). The prompt:
*"Vercel, but for Substrat."*

## 1. What it is, and why it is not the console

Substrat already has one control surface: `apps/console`, the **operator** console — Substrat
staff run the fleet from it (every tenant, the admin log, provisioning for anyone), gated by staff
SSO. It answers *"run the platform."*

The Dashboard answers a different question — *"run **my** org"* — for a **customer's tenant
admin**, self-service, seeing only their own tenant. Same underlying platform; opposite audience
and blast radius.

| | audience | sees | auth | job |
|---|---|---|---|---|
| **Console** (built) | Substrat operators | *all* tenants, the fleet | staff SSO/MFA | run the platform |
| **Dashboard** (this doc) | a customer's admin | *only their own* tenant | customer sign-up | run their org + apps |

Naming is deliberate: "console" reads as an operator/back-office tool; "dashboard" reads as the
customer's home. The docs already use "portal" for a *vertical's* own end-user surface
(boendeportal, customer portal), so the Dashboard does not take that word.

## 2. Vercel, mapped to Substrat

The analogy is close to one-to-one, which is the reason to lean into it:

| Vercel | Substrat |
|---|---|
| Team / account | **Tenant** |
| Project | **Vertical instance** — "Acme HR" is a Meridian instance |
| Deployment / version | a registered **vertical version** bound to a scope |
| Environment (prod/preview) | **Scope** — a tenant holds several |
| Team members | **principals + role assignments** |
| Domains | **hostname bindings** (`bindHostname`) |
| Integrations | **connections** (Scrive, Fortnox — the connection store) |
| Env vars / secrets | connection secrets + module config |
| Plan / billing | **entitlements** (SKU flags) |
| "New Project from a template" | **create instance** (catalog → provision) |

## 3. The bet: the Dashboard is a Substrat vertical

The Dashboard is built **as a Substrat vertical** — the platform, dogfooded on itself. This is the
load-bearing decision, and it is what makes the hard part (authorization) fall out of the kernel
instead of being re-invented.

Concretely:

- **A customer is a tenant.** Sign-up bootstraps that tenant, one **dashboard scope** (the
  customer's home), and the signer as its **owner** (a tenant-admin role).
- **A customer's apps are scopes** in that same tenant — a Meridian scope, a ticket0 scope — each
  running a vertical. Vercel's Team→Projects is Substrat's Tenant→Scopes.
- **The dashboard scope holds the account's own data**: the app list (a projection of the tenant's
  scopes), the member roster (a projection of role assignments), connected providers, bound
  domains, the plan. Its **operations** are "provision an app", "invite a member", "bind a domain",
  "connect Scrive" — each a vertical operation with a permission check.

So the Dashboard is not special because it is a new kind of thing; it is a vertical whose *domain
is the platform*. Everything a vertical gets for free, it gets: tenancy isolation, the
role/grant permission model, the append-only audit spine, entitlements, and (K-realtime) live
scope updates for an app-status view.

### What it reuses vs what is new

| Reused, unchanged | New for the Dashboard |
|---|---|
| Tenancy (customer = tenant) | Self-service **sign-up** + tenant bootstrap (today a staff action) |
| Roles/grants — **invite = grant a role** | A **tenant-scoped platform authority** (§4) — the crux |
| The provisioning handshake (K-31, `/internal/provision`) | The vertical **catalog** — surface the registry that already exists |
| Hostname binding, the connection store, entitlements | The Dashboard vertical itself + its screens |
| The audit spine (every action recorded) | Sign-up guard rails (verification, quotas, abuse) |

### What the privileged deployment may contain (#978)

The Dashboard is a vertical, but it is the one vertical that holds the control plane's service
credential — so what its worker *bundles* is a security property, not a packaging detail. It used
to bundle Callout, Meridian and Manyfold plus five engines and register them in its own ScopeDO,
the "M0 embedded path": a vertical's operations executed inside the process holding that
credential, and master-plan D-33 says a demo is a template that is **copied**, not imported.

That path is retired. Two things are now true of the deployed worker:

- **There is exactly one mode: connected.** `CONTROL_PLANE_SVC` + `CP_SERVICE_TOKEN` are
  *required*; `controlPlaneFor` (`src/worker.ts`) throws 503 without them. The binding used to be
  optional and its absence selected a second, embedded mode — so every surface carried two arms
  and the quiet one wrote into DOs nothing could route to. A misconfigured deployment now says so
  on the first request that needs the plane, instead of half-working.
- **Its ScopeDO runs the Dashboard vertical and `engine-invites`, and nothing else.** Every app is
  a scope on its own vertical deployment, reached through the shared plane.

What remains of the old dependency list is deliberate, and is of three kinds (paths relative to
`apps/dashboard`):

| kind | where | why it may stay |
|---|---|---|
| **Permission keys** — `PROTOCOL_PERM` | `src/catalog.ts` | Frozen maps of key strings, read to seed a fresh app's owner-grants. The guarantee is narrower than "the compiler keeps them in step", so state it exactly: each key the grant list names is read off the engine's own map, so a key the engine removes or re-spells is a **build error** here, where a literal would compile and seed a grant matching no permission the engine checks. It does **not** notice a key the engine *adds* — `ownerGrants` enumerates an owner's grants by hand and a wider engine surface leaves this file unchanged, which is right (what an owner holds is a product decision) but is not drift detection. |
| **Harness mounts** — `meridianModule`, `protocolModule`, `absenceModule` | `test/scenario.test.ts` | A single-process scenario has nowhere else to put the app's vertical; `provisionEmbedded` stands in for the separate deployment. `demo-meridian` and `engine-absence` are **devDependencies**, which never reach the worker bundle. |
| **`engine-invites`** | `src/module.ts`, `src/provision.ts` | Not residue — the Dashboard *composes* it as a vertical composes an engine (layer 3), which is the architecture working. |

`test/no-embedded-verticals.test.ts` is what holds this rather than the prose: it reads **every**
file in `src/` — by listing the directory, not by a hand-kept list, because the regression is one
added import line and it does not care which file receives it — and refuses a `…/module` import,
refuses a demo subpath other than `/manifest`, refuses an engine import binding anything but a
SCREAMING_SNAKE constant, and asserts the test-only dependencies stay in `devDependencies`. No
behavioural test can see an import that merely widens what is bundled, which is why these are
source assertions.

**Still open, deliberately — tracked as #1343:** the deployment's own `ControlPlaneDO`
(`wrangler.jsonc`). Its identity links are best-effort mirrored into the shared control-plane
directory on every `/api/me` (#265) — two sources of truth for identity, healed on the next
request that re-mirrors (`/api/me`, team creation, invite acceptance), never by anything
scheduled: a link whose mirror failed stays missing until that user comes back.

The links are the visible half and not the whole of it. `env.CONTROL_PLANE` is what `hostFor`
hands `CloudflareScopeHost` as its `controlPlane`, and the dashboard is itself a vertical (#1185)
running a scope per team, so that DO is **the directory backing the dashboard's own host** — its
tenants, scopes, roles, grants, entitlements, vertical catalog and audit log. Only the tenant row
and the identity links are mirrored; the scope, entitlements, roles and tuples exist locally and
nowhere else; and the vertical catalogue is split — the builtin entries are `CATALOG`, a constant
of the deployed code merged in at read and written to no directory (`catalogRows`, #1343 phase 2),
the pushed verticals are the shared plane's, and a read merges the two.

Retiring it is therefore a **live-data move**, not a refactor: existing state has to arrive in
the shared directory without a window in which a signed-in user resolves to no principal. The
inventory, the open questions that need production reads, and a staged plan with its rollback are
in [briefs/dashboard-control-plane-retirement.md](../briefs/dashboard-control-plane-retirement.md).
It is a migration with a human on it, tracked separately from the bundling question this section
closes.

## 4. The authority model — the crux

Provisioning a scope, binding a hostname, granting a role, storing a connection credential are all
**platform actions**: methods on `HostAdmin`, and today the control-plane API authenticates only a
`PlatformActorId` (an operator). A customer's tenant-admin is a **principal**, not staff, and must
be able to do these — *but only inside their own tenant, never another's.* That boundary does not
exist yet, and it is the whole project.

The Dashboard-as-a-vertical gives it the right shape, in two moves the kernel already knows:

1. **Authorize in-scope, with an ordinary permission.** A Dashboard operation's first line is the
   same as any vertical's: `assertAllowed(await ctx.check('dashboard:provision-app'))`. The
   customer's owner role holds `dashboard:*`; an invited member holds a narrower subset. This is
   the *can they?* question, answered by the kernel's permission checker in the customer's scope —
   nothing bespoke.

2. **Effect through a platform authority narrowed to the tenant — a privileged seam.** The
   underlying `HostAdmin` call is made by the Dashboard as **host code**, with a platform actor
   **fixed to the caller's own tenant** (read from the dashboard scope's node). The tenant is not
   an argument the customer supplies; it is ambient — the same move the #97 connector-authority
   seam makes ("authority is inherited, not re-declared") — and every effected action lands on
   the audit spine attributed to the customer's own principal, not to a shared operator.

So "a tenant-admin manages only their tenant" is **not** a new check bolted onto the control-plane
API. It is: the kernel's permission model deciding *can they*, and a **tenant-narrowed platform
actor** deciding *where* — the two halves the kernel already enforces for every scope operation and
every connection.

### Move 1 is built; move 2 is built — narrowing and attribution (#977)

The seam exists and has the right shape. `TenantNarrowedControlPlane`
(`apps/dashboard/src/authority.ts`) takes `tenantId` as a **constructor** argument, fixed from the
caller's session, and no method on it accepts one — so Dashboard operation code physically cannot
name another tenant. Move 1 is likewise real: an operation checks its permission in the customer's
own scope before any of this runs.

**That used to be the whole of it, and it was not enough.** The Dashboard authenticated to the
shared control plane with `SERVICE_TOKEN`, which `packages/control-plane-api/src/api.ts` turned
into a `kind: 'staff'` principal — the same class, and the same reach over every tenant, that a
Substrat operator's SSO session gets. The plane was never told which tenant a call was on behalf
of, so it could not refuse one that named another. "Cross-tenant is impossible by construction"
held only as far as `apps/dashboard/src/worker.ts`, the same process that held the token: a bug at
any of its ~90 call sites was a cross-tenant bug rather than a 403.

**The credential half is now built.** `packages/control-plane-api/src/tenant-token.ts` mints an
`stt1.…` **tenant token** — the same stateless HMAC shape the CI push token established next door,
with a claim that carries the tenant and nothing else. It resolves to a third principal kind,
`kind: 'tenant'`: the Dashboard's *capability*, one tenant's *reach*.

Confinement is the plane's, in one place (`createControlPlaneApi`):

- a **default-deny route allowlist**, the same reflex `BUILDER_ROUTES` uses — a route not listed
  403s, so forgetting one costs a Dashboard feature and never reach. It names the Dashboard's
  routes **one by one**, including under `/tenants/<own>/…`: a path confined to one tenant is not a
  harmless route, and a catch-all there reached entitlement self-grant, the tenant's own status and
  the staff-only redrain doors. The Dashboard's `credential-reach` test reads its authority seam's
  call sites and holds the list to them;
- **what a route may do, where the pin alone would allow too much**: an entitlement grant is
  limited to a key a vertical the tenant can see declares (what an install grants — never
  `builder`, never plan fields), and a rebind's target vertical must be one the tenant can read;
- every listed route declares **how its tenant is named** — the `/tenants/:tenantId/…` path, a
  forced `?tenantId=`, a body field, or ownership of the vertical/hostname it addresses — and the
  pin must be **present**, because a missing filter is exactly what made these routes answer
  fleet-wide;
- any tenant named anywhere the middleware can see it — including the `x-substrat-tenant` header —
  must be this credential's own, so the pre-#977 shape (a fleet credential plus a caller-asserted
  tenant) cannot survive as a way to ask for someone else's.

The Dashboard holds `CP_SERVICE_TOKEN` for exactly one remaining act: asking the plane to mint a
tenant token (`POST /tenant-tokens`, staff-only and on neither allowlist, so a tenant token can
never mint another). That is the one fleet-wide capability a multi-tenant dashboard cannot avoid,
and it is now a single audited route rather than ambient staff reach across sixty.

**The audit half records the chain, not one of its links.** The first design retyped the audit
actor into the customer's `PrincipalId`. It was dropped for recording both: a service acting for a
person is two facts, and a staff member impersonating that person (K-42) is a third, so any one
field names somebody and hides the rest. An admin row keeps `actor` — the credential that executed,
still a `PlatformActorId` — and gains `onBehalfOf`: the member's principal, their tenant, and the
impersonation stamp when there was one. Additive, so no reader of `actor` changes.

The person comes from the **token**, never a header or a body: the Dashboard mints one per (tenant,
signed-in member), the staff-only mint writes `principal` into the signed claim, and the plane
writes through `host.attributed(onBehalfOf)` — a view of the host, per request, whose every admin
row (the `admin` surface and host-level writes such as `provisionScope` alike) carries it. It is
attribution, not authority: the tenant pin is the whole of what the token may do, with or without a
person. A token minted for nobody — a webhook, a background reap — writes a row that names nobody,
which is true. Audit › Activity reads the row as the member, "via Dashboard".

### The privileged seam, concretely

A normal vertical cannot reach `HostAdmin` (module code gets `OperationContext`, not the
directory) and cannot cross tenants — those bans are the point. The Dashboard needs exactly what
they forbid, so it is a **privileged vertical**: its provisioning operations run as host code with
a **tenant-scoped `HostAdmin`** injected — a facade over the real `HostAdmin` that pins `tenantId`
to the dashboard scope's tenant and refuses any argument that names another. Options for where that
lives (an open question, §6): a dedicated host capability the Dashboard deployment is granted, or a
"control-plane connector" reusing the connector seam's egress + authority machinery. [D-60](../decisions/D-060-the-dashboard-is-an-ordinary-sandbox-clean-vertical-its-privile.md)
proposes a third answer — **neither**, because a sandbox-clean Dashboard needs no privileged
*mutation* capability at all: its writes ride `ctx.requestPlatform`, and what stays in the shell is
a read-only, tenant-scoped seam for the platform-owned facts it displays — and is awaiting
ratification. Either way the
safety rests on three things already true elsewhere: the permission check runs first, the tenant is
ambient not supplied, and the action is audited — and the audit row names the member beside
`SERVICE_ACTOR`. Neither is a qualification any more: since #977
the tenant is carried by the credential and enforced by the plane, and the row names who clicked.

This also settles the recursion cleanly: the Dashboard vertical is *deployed once* (like Meridian),
and each customer runs a *scope* of it. The bootstrap (creating the customer's tenant + first
dashboard scope on sign-up) is the one action that cannot be tenant-narrowed — there is no tenant
yet — so it stays a controlled platform action, triggered by sign-up behind quotas and
verification, not by an arbitrary principal.

## 5. The flows

**Sign up (bootstrap).** OIDC through the platform Auth Server — the Dashboard is a relying party through
`@substrat-run/oidc-rp` (`apps/dashboard/src/worker.ts`), and runs no credential store of its
own, so login/sign-up/password/reset all live at the issuer → the platform creates
a tenant, a dashboard scope running the Dashboard vertical, links the login to a new owner
principal, and assigns the tenant-admin role. The customer lands in an empty Dashboard.

**Create an app.** Pick from the **catalog** (the registered, admitted verticals — Meridian,
ticket0, …; entitlements decide which the tenant may instantiate) → name it → the Dashboard's
`provision-app` operation checks the permission, then provisions a **new scope in the customer's
tenant** running that vertical (control-plane `provisionInstance`, tenant pinned), activates it,
and binds a default hostname. The app appears in **My apps** with its URL.

**My apps.** A projection of the tenant's scopes (excluding the dashboard scope itself): name,
vertical, version, status, hostname — with live status if realtime is wired.

> **Target architecture — the target merges this list with the list of verticals.** A row here is
> an install. The target shows it as the production environment of its app, on the same page as the
> app's versions ([target §9](../target-architecture.md#9-versions-and-releases)).

**Invite a member.** By email → creates/links a principal in the tenant → grants a Dashboard role
(and, later, roles inside chosen apps). Invitation *is* a grant; the roster is a projection of
assignments; revoke tombstones (K-21).

**Connect a provider / bind a domain / plan.** Thin operations over the connection store,
`bindHostname`, and entitlements — each authorized in-scope, effected tenant-narrowed (with the
caller-side qualification §4 records).

## 6. Staged plan

- **M0 — the real flow (this is the walkthrough):** sign-up → tenant + dashboard scope → catalog →
  provision a Meridian app-scope → My apps + URL. Proves the bootstrap, the catalog, and the
  provisioning authority end to end — the *narrowing* half of that authority only as far as the
  caller, per §4.
- **M0.1 — close §4's server half (#977). Built.** A tenant-scoped credential class on the
  control-plane side (`tenant-token.ts`), so a request naming another tenant is refused by the
  server rather than by the Dashboard, over an allowlist that names the Dashboard's routes one by
  one; and the audit row records the member the Dashboard acted for (`onBehalfOf`) beside the
  service actor, rather than replacing it.
- **M1 — team:** invite members, roles, roster (grant/revoke).
- **M2 — ops:** custom domains, connections (connect Scrive from the Dashboard), settings.
- **M3 — plan:** entitlements surfaced read-only. **Billing stays out** (control-plane.md is
  explicit) — this is only the hook.

## 7. Open questions

1. **App = scope-in-tenant, confirmed?** This doc assumes Vercel's Team→Projects → Substrat's
   Tenant→Scopes (one customer tenant, many app-scopes). The console's operator flow instead makes
   *one tenant per instance*. The Dashboard should be scope-in-tenant; the console flow is an
   operator convenience, not the customer model. Worth ratifying.
2. **Where the privileged seam lives** (§4): a new host capability granted to the Dashboard
   deployment, vs a control-plane connector. The connector route reuses #97's authority-narrowing;
   the host-capability route is more direct. Prototype both against one `provision-app` call.
3. ~~**The catalog is registry-fed.**~~ **Answered — the registry is on the HTTP surface.**
   `registerVertical`, `publishVersion`, `promoteVersion` and `bindScopeVersion` are all
   routed by `packages/control-plane-api` (`POST /verticals`, `POST /verticals/:slug/versions`,
   `POST /verticals/:slug/channels/:channel/promote`, `POST /tenants/:t/scopes/:s/version`),
   and `apps/console` reaches them over HTTP through `src/lib/api.ts` rather than through
   `HostAdmin` directly — all but `publishVersion`, which is deliberately a CI/CLI action
   (`substrat push` carries the build's digests) rather than a form. What is left of this
   question is a Dashboard one: which of those the customer-facing catalog surfaces, and
   under which entitlement.
4. **Sign-up guard rails.** Anyone-can-create-a-tenant is the SaaS default and an abuse vector —
   email verification, per-account quotas, and a soft-provision-then-confirm path (K-31 already
   models the two-phase state).
5. **Console ↔ Dashboard sharing.** The console is the operator superset; the Dashboard is the
   tenant-scoped subset over the same control-plane surface. Shared components (Domains, Members,
   Connections views) parametrised by "all tenants" vs "my tenant" would avoid two implementations
   drifting.
6. **Does the Dashboard compose engines,** or is it a thin control-surface vertical over the
   privileged seam? Likely the latter to start; an "org" engine (members, audit-for-the-customer)
   may factor out later.
