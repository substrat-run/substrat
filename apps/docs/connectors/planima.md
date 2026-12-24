# Planima (facility maintenance)

Reads a **maintenance plan** out of [Planima](https://planima.se/) — facilities, buildings,
components, and the costed actions a property owner intends to carry out in a given year — and
lands it into a scope through the consuming app's own operation.

::: warning Not yet verified against a live account
Everything below is written from [Planima's published OpenAPI
document](https://developer.planima.se/) and is checked by a mock that encodes the same reading.
That means mock and client can agree with each other while both disagree with Planima. The
`connector-fortnox` page above is what that looks like when it goes wrong — two premises held for
months because the mock shared them.

`test/live.test.ts` is written and skips until `PLANIMA_TOKEN` is present. Until it has run, treat
the credential shape, the paging envelope and the nullability of every field as *claims*, not
facts.
:::

## At a glance

| | |
|---|---|
| **Provider** | Planima (Swedish planned facility maintenance), REST API v1 |
| **Category** | Facility maintenance |
| **Status** | **Built, not yet live-verified** — poll-only, read-only, no outbound writes |
| **Package** | `@substrat-run/connector-planima` — `0.x` |
| **Consumes** | *nothing* — this connector answers no event |
| **Registered with** | *nothing* — `sweepPlanimaConnection` answers the platform's sweep of each connection |

## What it consumes

**Nothing, and that is the design** — the same shape as
[Fortnox](/connectors/fortnox), and for the same reason. Nobody inside a scope initiates this. An
app does not *ask* for next year's maintenance plan the way it asks for a signature; the plan
changes in Planima — a surveyor walks a roof and moves an action from 2031 to 2027 — and the
platform finds out by looking.

So there is no `registerConnector` call and no dispatch handler. `sweepPlanimaConnection` is the
connector's half of a sweep: the platform calls it once per connection with every binding, it reads
each binding's plan and answers what that scope should land, and the platform lands it. That is the
entire trigger surface.

What replaces the event is a **binding**: a one-time, explicit declaration of which scope this
connection syncs into, made by `bindPlanimaScope`.

```ts
await bindPlanimaScope(connectionBindingDoor(host, connectionId), {
  tenantId,
  scopeId,
  vertical: 'maintenance',
  operation: 'maintenance/record-plan', // the CONSUMER's operation
  permission: 'plan:record',            // which that operation checks
  organizationId: 1,                    // or null for every one the token sees
  horizonYears: 10,                     // rolling: this year .. this year + 10
});
```

`bindPlanimaScope` **refuses a binding whose grant is missing**, naming the permission to grant.
That is deliberate and it is the whole reason binding is a function rather than a config object:
the alternative is to write the binding, then discover at sweep time that the connection cannot
invoke the operation — in a background timer nobody is watching, with a whole maintenance plan
already fetched against a rate limit that only allows ten requests every ten seconds.

## How a binding comes into existence

**Declare it, and the platform makes it.** The consuming app names the landing in its module
manifest:

```ts
connections: [
  { provider: 'planima', operation: 'maintenance/record-plan', permission: 'plan:record',
    options: { organizationId: null, currency: 'SEK', horizonYears: 50 } },
],
```

On the connector pass after a Planima connection appears — pasted into the dashboard's door, or
stored by the app's own relay — the platform grants that connection `plan:record` on every
primary, active install of the app in the tenant, and binds it with these options, through
`bindPlanimaScope` and its grant check. The landing is part of the app's permission registry,
so `PERMISSIONS.md` shows it and a change to it is acknowledged at promote. See
[connection landings](/concepts/permissions#a-provider-s-connections-connection-landings) for the
rules.

`options` takes exactly what the binding door takes: `organizationId`, `currency`, `window` and
`horizonYears`. Anything else is refused and counted on the connection's sweep row, never bound
with a default. A pass that finds the binding already matching writes nothing, so the sync cursor
survives; a changed declaration re-binds. An option the declaration leaves out is left as it is.

**An install that is already running** picks the landing up with no reconcile, promote or command:
pushing and promoting the version that declares it is enough, and the next pass (every quarter
hour) grants and binds. A connection created before the declaration is bound on that same pass.

## Bind a hosted connection by hand

The declaration is the normal path. A staff or service operator can still bind a connection
directly — for an app that declares nothing, or to narrow one install to one organization —
without handling its token:

```sh
substrat connection bind <connection-id> --tenant <tenant-id> --scope <scope-id> \
  --operation maintenance/record-plan --permission plan:record \
  --organization-id null --currency SEK --horizon-years 50
substrat connection bindings <connection-id> --tenant <tenant-id>
substrat connection unbind <connection-id> --tenant <tenant-id> --scope <scope-id>
```

`unbind` takes one scope off the connection: its landing key there and its binding. The connection,
its other bindings and everything the scope received stay. It is refused while the app declares the
landing for every install, because the platform would bind the scope again.

The API is `PUT /tenants/:tenantId/connections/:id/bindings/:scopeId`; the body contains
`operation`, `permission`, and optionally `organizationId`, `currency`, `window` and
`horizonYears`. Omit `window` for a rolling horizon; the CLI's `--from-year` and `--to-year`
set a fixed window. `GET /tenants/:tenantId/connections/:id/bindings` reads the targets and
reports `permissionHeld` from each target scope's live grants. If a target cannot be inspected
(for example, its scope is suspended or its deployment is unavailable), the stored binding
remains in the response with `permissionInspectionError` and no `permissionHeld` value.

This door does **not** grant permissions. The connection must already hold the landing key — from
a declaration, or from the app's own relay. A missing or undelivered grant returns 409 before a
binding is written. The scope must be active, primary, and run the connection's app.
Tenant-service and builder credentials cannot use this staff/service route. Binding changes are
audited with the request actor and target scope.

For hosted apps, deploy a version of `@substrat-run/vertical-host` that serves
`/internal/connector-grants` before binding: the platform reads permissions from the deployment
serving the scope. An older deployment fails explicitly; the control plane's placeholder scope
cannot stand in for it.

## What a sweep reports

Each poll writes one row per connection, shown in Health › Connections:

- **ok** — every bound scope synced, was unchanged, or got further with a plan that takes
  [several passes](#a-plan-too-large-for-one-pass).
- **skipped** — the connection has no binding, so nothing was polled.
- **failed** — a scope could not be landed in (the landing operation refused, the key was missing,
  Planima answered with an error), or a declared landing could not be granted or bound. The row
  names each scope and why.

The platform checks landings on every quarter-hour pass. Planima is polled only when its two-hour
interval is due; a pass waiting for that interval writes no new row, leaving the last poll outcome
visible.

## Run it locally, against a mock

A local dev server has no control plane, so nothing sweeps there. `devConnectorPlatform` is the
control plane's own code over your dev server's host, and it takes the platform's connectors beside
[the ones your app defines](/connectors/your-own#running-it-locally). Name Planima in `platform`,
with the network that answers it:

```ts
// src/server.ts: the dev entrypoint, never the worker
import { devConnectorPlatform, sweepFirstPartyConnection, type DevPlatformConnector } from '@substrat-run/control-plane-api';
import { PLANIMA_CONNECTION_GRANTS, PlanimaMock, bindPlanimaScope, planimaConnectionBindings, runPlanimaCall } from '@substrat-run/connector-planima';

const planima: DevPlatformConnector = {
  provider: 'planima',
  label: 'Planima',
  grants: PLANIMA_CONNECTION_GRANTS,
  serve: async (request, { fetch }) => {
    const answer = await runPlanimaCall(request, { fetch });
    if (answer.status !== 200) throw new Error(answer.body.error);
    return answer.body;
  },
  bind: (door, target) => bindPlanimaScope(door, target),
  sweep: ({ host, fetch }, row) =>
    sweepFirstPartyConnection(host, row.id, 'planima', { fetch }, { bindings: planimaConnectionBindings, config: {}, serve: planima.serve }),
};

const mock = new PlanimaMock({
  facilities: [{ id: 10, name: 'Kvarteret', organizationId: 1 }],
  actions: [{ id: 1, name: 'Roof', facility_id: 10, year: 2027, status: 'planned' }],
});

const platform = devConnectorPlatform({
  host,                       // the dev server's SqliteScopeHost
  actor: staffActor,          // the local platform actor
  vertical: 'acme-facilities',
  declarations: [],           // the connectors your app defines, when it has any
  outbound: [],
  call: async () => { throw new Error('this app defines no connector'); },
  platform: { connectors: [planima], networkFor: () => mock.fetch },
});

const { connectionId } = await platform.connect({ tenantId, scopeId, provider: 'planima', secret: { token: 'planima-test-token' } });
await platform.bind(connectionId, { scopeId, operation: 'maintenance/record-plan', permission: 'plan:record' });
await platform.sweep();
```

The connector, the sweep and the landing are the ones that run hosted: your operation is invoked as
the connection, with the key you bound it by. `bind` grants that key first, as the dashboard does.

`networkFor` is asked for every call and has no default, so a local run never sends Planima a
request. To answer from a recording instead of the mock, pass the `networkFor` of
[`devConnectorProfiles`](/connectors/your-own#recorded-calls), keyed with `scopeId: null`: a probe
and a sweep read the provider once for the whole connection. A request the recording lacks is
refused, and the error names it.

Every platform connector fits the same slot. One that also writes to its provider, such as
WooCommerce or Scrive, adds `dispatch`: the events routed to it, and the handler that runs one.

## The credential

**One static API token, and nothing else.** A person creates it in Planima under *account settings
→ API*.

| Stored | Never stored |
|---|---|
| `token` — the API token, sealed by the host's `SecretBox` | a Planima password; there is no OAuth flow, so no refresh token and no rotation hazard |

Two things about this token are worth stating plainly, because they are the entire security model:

1. **It carries the access level of the user who minted it.** There are no scopes. A read-only
   user's token cannot write; an admin's token can do everything that admin can. So the narrowing
   that matters is operational — **mint it as a read-only user**. This connector never writes, so
   nothing is lost by doing so, and a leaked read-only token costs a plan someone could already
   see.
2. **It does not expire.** That removes the rotation hazard Fortnox's refresh tokens carry, and
   replaces it with a different one: revocation is out-of-band, so the first the platform hears of
   a revoked token is a `401`. `PlanimaApiError.refused` is what carries that distinction — a
   `401` marks the connection unhealthy, while a timeout or a `429` does not, because neither is a
   fact about the credential.

The connect-time probe reads `/organizations` rather than merely checking the token parses. That
is the cheapest authenticated read Planima offers *and* it answers the question an operator
actually has: not "is this token valid" but "does it see the account I meant". A token from the
wrong Planima login is perfectly valid and syncs somebody else's buildings.

## The flow

One sweep pass, per bound scope:

1. `GET /facilities` (optionally `?organization_id=`) — every facility the token can see.
2. For each facility, in order: `GET /facilities/{id}/buildings`, `GET
   /facilities/{id}/components`, `GET /actions?facility_id={id}&start_year=…&end_year=…`.
3. Assemble, sort by id, and hash. **An unchanged hash lands nothing.**
4. Otherwise page the plan and `invoke` the consumer's operation once per page, as the connection
   itself.
5. Write the cursor — but only **after** every page landed, so a failure mid-way leaves the
   previous hash in place and the next sweep lands the same pages of the same sync again.

### A plan too large for one pass

The platform ends one connection's poll after ten minutes. At ten requests per ten seconds that is
some 600 requests, so past about 200 facilities a plan cannot be read in one pass. The connector
stops by itself after eight minutes, stores how far it came, and goes on from there on the next
pass, two hours later.

Such a plan is read twice. The first read stores a fingerprint of each facility, never its rows;
together they give the `syncId` and the `pageCount` that page 0 has to carry. The second read
lands the pages. The consumer sees one ordinary sync, spread over time: one `syncId`, pages in order,
and `final` only on the last page, once every facility has landed. **Until `final` arrives, the plan
in force is the previous one**, so a half-read plan never reads as "the rest was deleted".

- **How long it takes.** A pass makes some 480 requests. Each list Planima returns comes 50 rows to
  a request, so a facility costs three requests, plus one for every further 50 components or actions
  it has: a pass reads about 160 small facilities, and far fewer large ones (35 facilities of some 500
  rows each). The plan is read once to fingerprint it and once to land it, two hours apart each pass,
  so a plan of 120 such facilities takes about eight passes for its first sync.
- **An edit while it lands.** The sync that started finishes, over the facilities it started with
  and in the pages it announced. A facility edited since it was fingerprinted lands as it is when
  its turn comes; a facility added waits for the next sync. The cursor records what actually landed,
  so the next sync lands whatever changed after that, and a plan edited every day still lands.
- **One `syncId`, one content.** A page sent again under a `syncId` carries the same rows, and no
  later sync reuses one, so skipping a page or a sync you already hold is safe. A plan landed over
  several passes is therefore sent under an id of that landing's own rather than its content hash.
  A sync ends before its `final` only when it cannot finish under its id: a facility it holds was
  removed, grew or shrank across a 500-action page, or was edited after a landing of it was refused
  partway. The connector then lands the plan from page 0 under a new `syncId`. Drop the pages of a
  sync that never finished when a new one starts.
- **What you see.** Under the connection's activity, a scope whose plan is under way shows how many
  facilities are read and how many have landed.
- **Several scopes on one token** take turns: the one that has waited longest goes first.

### Five things the API will bite you with

**A number may arrive as a string.** `co2_equivalent` is documented as a number and has been sent as
a string, so every numeric field reads both spellings. A decimal field (a price, a rate, a quantity,
an area) reads a number or a plain decimal string (`"12.34"`) and lands as the same decimal string. A
whole-number field (an id, a year) must be whole in either spelling and stays a number. In an optional
numeric field an empty string is "not set" and lands as `null`; a required one, such as an action's
`year`, refuses it. Anything else, a decimal comma included, is refused with the field named, and that
scope lands nothing until it reads.

**The `Authorization` header is the bare token.** No `Bearer` prefix. Planima's own example is
`-H "Authorization: NotARealToken+tm6rdPsx23u+4/HiguLIFQw="`, and a prefix fails identically to a
bad token — a `401` that reads like a credential problem and is not. The mock refuses a prefix for
exactly this reason.

**`page[limit]` is capped at 50, silently.** Asking for 500 returns 50 with no error and no hint
that the answer was cut, so a client that trusts its own limit and stops after one page syncs a
truncated plan and reports success. The walk asks for 50 and pages until a short page arrives.

**Ten requests per ten seconds, per token.** A sweep costs *at least* `1 + 3 × facilities`
requests — twenty facilities is sixty-one requests and about a minute of mostly waiting — and any
collection over the 50-item page cap adds more. The client throttles itself with a sliding window
shared across every binding in a pass (Planima meters per token, not per client) and, when Planima
answers `429`, obeys the `Retry-After` it sends rather than backing off on a schedule of its own
invention. That is why the sweep interval is a real decision rather than a free knob.

**There is no currency anywhere.** Planima sends `unit_price: 1200` and nothing else — no currency
on the action, the facility, the organization or the account. Substrat money is an
`{ amount, currency }` pair that cannot be built without one, so the **binding declares it**,
defaulting to `SEK`. It is a value this connector chose, not one it read, and naming it on the
binding is what keeps that visible.

### What the sweep does *not* save

An unchanged plan skips the **writes**, not the round trips. Planima offers no collection-level
`updated_at` or ETag to ask "has anything changed" cheaply, so every check costs its full request
budget whether or not anything moved. Saying so is the point — a connector that implied otherwise
would make the sweep interval look free.

## Where the data lands, and why the connector does not decide

Pages are global across one sync and each names exactly one facility. A facility's buildings and
components ride its **first** page (`facilityHead`); actions ride every page, 500 at a time;
`final` marks the last page of the whole sync.

A sync that finds **no facilities at all** lands exactly one page with `facility: null`,
`actions: []` and `final: true` — a *clear* page. Landing nothing would be the one answer that
corrupts a consumer: it swaps on `final`, so a silent pass would leave last month's plan in place
for ever while the cursor recorded the empty plan as synced, and no later sweep would repair it. So a consumer upserts on `facilityHead`, appends
actions as they arrive, and commits or swaps on `final`. Every page of one sync carries the same
`syncId` — which *is* the content hash — so a redelivered page cannot double a cost.

What lands is neutral Planima fact: a component, a year, a price, a status string. What a business
*means* by any of it — which status counts as committed spend, which category rolls into which
budget line, whether a deferred action still books — is vocabulary, and vocabulary is the
app's layer. A connector that mapped statuses to budget states would be an app wearing a
connector's clothes, and the second customer who categorises differently would have to fork it.

One consequence worth naming: **`status` is passed through unmapped and unvalidated.** Planima
types it as a plain `string` even though it documents eight values for the matching filter, so a
ninth is an ordinary product change rather than a protocol break. Parsing against a closed set
would turn that into a sweep-wide throw — a whole tenant's plan failing to land because one action
moved to a status added last week.

## What's missing

- **A live verification.** The one that matters. Everything here is read from the OpenAPI document
  and held up by a mock that shares its assumptions. `connector-fortnox` shipped two wrong
  premises that way.
- **No outbound half.** Planima can create and update organizations, facilities, buildings and
  components; this connector uses none of it. That is a deliberate first cut — no app has
  asked for a write path, and adding one forfeits the read-only-token argument above. When one
  does, it belongs behind an event and a dispatch, in the shape `connector-scrive` already has.
- **Projects, categories and component types are not synced.** `GET /projects`,
  `GET /categories` and `GET /component_types` exist and are not read. Actions carry their
  `project_id` and their category *name*, which is enough for a consumer to group by; the
  catalogue reads would cost three more requests per pass against a tight budget for data that
  changes rarely.
- **No per-binding interval.** The platform pass runs every quarter hour, but Planima polls each
  connection no more than once every two hours. A pass stops after eight minutes, some 480 calls,
  so twelve passes a day use at most some 5,800 of the 10,000 calls Planima allows, whatever the
  plan's size. A larger plan is checked less often instead. A per-binding interval is not built.
- **No incremental sync.** The whole window is re-read every round because the API offers no
  "changed since" filter. `updated_at` is on each row but cannot be filtered on.
