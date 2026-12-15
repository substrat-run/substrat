# Any tenant may own apps: what still assumes a team (the spike)

Evidence for the row "Any tenant may own apps" in
[target §1](../../docs/target-architecture.md#1-the-model-and-its-words), the part
[D-80](../../docs/decisions/D-080-any-tenant-may-own-apps-a-host-it-depends-on-never-co-owns-them-and-a-managed-tenant-is-billed-through-its-manager.md)
proposes. It asks one question, for the owner's decision on D-80: **what in the registry, push and
billing assumes that an app's owner is a team signed up on the dashboard, or the platform itself?**
Each assumption is listed with its file.

Only the findings are kept here (D-82). The experiment ran from commit `64b903758` (full sha
`64b9037587759e6d1320acd3c6a94d3e9afe7c66`), on the branch
`ao/substrat-739/spike-any-tenant-owns-code`, which holds nothing else. The paths named below as the
experiment's (`packages/control-plane-api/test/any-tenant-owns-spike.test.ts`,
`spikes/any-tenant-owns/run-output.txt`) are in that commit, not in this tree. Every other path is
on `main` at `92b687e12`.

**The short answer.** The registry, push and cost attribution already take any tenant as an
owner. A managed tenant (one with `provisionedByTenant` set) registered an app under its own prefix,
its owner history names it, its own credential lists it, and the manager's credential is refused.
What assumes a team is everything *around* that:

1. **Who can act for the tenant.** A builder is a login in the platform's own identity pool,
   linked at dashboard sign-up. A managed tenant's people sign in at their manager's issuer, so
   none of them can push, open the studio or ask for a review.
2. **Where an owner works.** The dashboard, the studio and the CI push token are reached through a
   team, so a managed tenant has no screen to promote or review its app from.
3. **Billing through the manager.** A managed tenant is metered against itself, and nothing reads
   its meters for its manager. The manager's credential is refused on its usage.

So D-80's first sentence holds in code already. Its second (who may author) and fourth (who is
billed) are not built, and both hinge on `provisionedByTenant`, which no billing, usage or builder
code reads today.

## Method

Two parts, run on 2026-12-08 at `origin/main` `92b687e12`:

- **A probe**, `any-tenant-owns-spike.test.ts`: the real control-plane API (`createControlPlaneApi`)
  over the SQLite host, with the authentication readers the hosted plane wires: the dev staff
  header, the dashboard's tenant token and the CI push token. Two tenants: a manager (as a team
  signs up) and a tenant it provisioned (`provisionedByTenant` = the manager). Every step prints what
  the API answered (`[d80]` lines). Three tests, all passing, with CI's preloads.
- **A reading** of every place `ownerTenant`, `owner_tenant`, `provisionedByTenant` and the builder
  principal are read in `packages/` and `apps/`, tests excluded.

## What the probe showed

| Step | Answer |
|---|---|
| Staff mint a push token for the managed tenant (`POST /push-tokens`) | `201`: the mint checks only that the tenant exists |
| Its builder registers `field-notes` (`POST /verticals`) | `201`, as `tenant-a/field-notes`, owner the managed tenant |
| The owner history (`GET /verticals/:slug/owners`) | one open period, the managed tenant |
| The managed tenant's own credential lists its apps | `200`, `["tenant-a/field-notes"]` |
| The manager's credential asks for the managed tenant's apps | `403`, outside this credential's tenant |
| The manager's builder names that slug | `400`: its own prefix makes it `acme/tenant-a/field-notes`, which does not parse |
| A person linked in the manager's issuer pool, asked of the platform pool | no tenant; asked of the issuer's pool, the managed tenant |
| The managed tenant reads its own metered usage | `200` |
| The manager reads the managed tenant's metered usage | `403` |
| A manager's manifest declaring `builder`, `review` or `dashboard` | refused: platform keys are never declarable |

The fifth and sixth rows are D-80's "a host never co-owns" already holding: a manager cannot list, read
or push its managed tenant's app, through confinement and the slug prefix alone.

## What does not assume a team

| Part | Why it takes any tenant | File |
|---|---|---|
| The owner column | `ownerTenant` is any tenant id; `null` is platform-owned | `packages/contracts/src/registry.ts` |
| The owner history | one period per registration, any owner | `packages/kernel/src/vertical-owners.ts` |
| Register and push | a builder principal's tenant becomes the owner, under its slug as prefix; no check of how the tenant came to exist | `packages/control-plane-api/src/api.ts` (`POST /verticals`, the push's owner resolution) |
| Promote to production | a builder promotes its own app while it is private, whoever the tenant is | `packages/control-plane-api/src/api.ts` (`POST /verticals/:slug/channels/:channel/promote`) |
| Visibility | a private app is its owner's only; every other credential is refused | `packages/control-plane-api/src/api.ts` (`GET /verticals`), `packages/control-plane-api/src/auth.ts` (`confinedTenant`) |
| Cost attribution | a script's cost goes to its app's owner on the day, read from the owner history | `packages/kernel/src/cost-rollup.ts` (`scriptInfoOf`, `ownerBySlug`) |
| A private app's installs | the owner's own scopes (`listScopes({ tenantId: v.ownerTenant })`), which is what D-80 means by private | `packages/control-plane-api/src/api.ts` (promote's scopes, `adopt-serving`, the prod export gate, previews) |

## What assumes a team, or the platform

| # | Assumption | File | What D-80 needs instead |
|---|---|---|---|
| 1 | A builder is a login in the platform pool (`PLATFORM_IDENTITY_PROVIDER`), linked to tenants at dashboard sign-up; `builderTenantsFor` asks no other pool | `apps/control-plane/src/builder-auth.ts` (`oidcBuilderReader`, `builderTenantsFor`) | a reader for a person signed in to the tenant's app, through K-63's person contract, as D-80 leaves to a later entry |
| 2 | The CI push token is minted only by staff or the dashboard's service credential, and the dashboard mints it for its own team during git-import setup | `packages/control-plane-api/src/api.ts` (`POST /push-tokens`), `apps/dashboard/src/authority.ts` (`mintPushToken`), `apps/dashboard/src/worker.ts` (one-click deploy setup) | a way for a managed tenant, or its manager on its behalf, to get one; the mint itself would accept it |
| 3 | The studio lists a team's apps and is turned on by the `builder` entitlement, which only staff grant; a manager cannot declare it for the tenants it provisions | `apps/builder/src/worker.ts` (`/verticals?ownerTenant=<team>`), `apps/control-plane/src/builder-auth.ts` (`studioTenantsFor`, `BUILDER_ENTITLEMENT`), `packages/contracts/src/entitlement-namespace.ts` (`PLATFORM_ENTITLEMENT_KEYS`) | the studio keyed on any tenant, and a decision on who grants it to a managed one |
| 4 | The hosted review runner admits staff or a builder, through the same reader as 1 | `apps/control-plane/src/reviews.ts` | follows 1 |
| 5 | The owner's screens (Deployments, promote, and the migration and permission checkpoints D-36 leaves to the owner) are the dashboard's, reached by a team's login | `apps/dashboard/src/authority.ts` (`ownerTenant === this.tenantId`), `apps/dashboard/src/deployments.ts`, `apps/dashboard/src/catalog.ts` | an owner surface a managed tenant's people can reach: the CLI once 1 holds, or the manager's own product |
| 6 | The studio's model use is recorded "under the team's tenant", and its own ledger is the studio's | `apps/builder/src/metering.ts` | the same line under any tenant; it already carries a tenant id |
| 7 | Metered usage is confined to the credential's own tenant; the manager is refused on a managed tenant's | `packages/control-plane-api/src/api.ts` (`GET /tenants/:tenantId/metered-usage`, `outsideTenant`) | a manager's read of its managed tenants' meters, amounts only, per D-80 |
| 8 | Nothing in billing, usage, cost or the builder reads `provisionedByTenant`; it is read only by tenancy, the directory, the drain, managed sign-in and the console | `run-output.txt` (the `git grep`) | the invoice routed to the manager by it, and a limit per managed tenant that the manager sets (#3186) |

`ownerTenant: null` meaning platform-owned is handled apart in a few places (`adopt-serving` is
refused for it, a preview names "no owner tenant"). None of them stands in a tenant's way.

## What this does not answer

- **A full deploy.** The probe registers and lists. It does not upload a bundle or promote, since
  those need a dispatch namespace. The push's owner resolution was read, not run: it is the same
  builder branch the registration took.
- **The hosted plane.** Everything here is the SQLite host with the hosted plane's readers. The
  Cloudflare host's directory holds the same columns, but was not run.
- **The studio's entry for a person without a platform login.** D-80 leaves it to a later decision,
  and this spike only shows that nothing today lets that person in.
- **The money.** Whether a manager pays for its tenants' model use before the platform billing app
  (#3186) exists is a product question, not answered by code.
