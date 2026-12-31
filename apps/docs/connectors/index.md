# What is a connector?

A **connector** is the platform's bridge to a third-party service a *tenant* uses — Scrive for
e-signing, Fortnox for accounting, a BankID provider for identity. It is the one place in
Substrat allowed to talk to the outside world.

Connectors are **host code, never module code.** An app cannot call an external API: the
[boundary lint](/concepts/modules) bans `fetch` outright, and there is nowhere for an app to
keep a credential. That prohibition is the whole point — it means "this tenant's Scrive
account" lives in one audited place, and an app's modules see only the capability, never the
secret. The one exception is a connector an app [defines for itself](/connectors/your-own): its
code runs in the app's own worker and is handed the credential the tenant connected for that app.

## Where a connector sits

[Decision 18](https://github.com/substrat-run/substrat/blob/main/docs/master-plan.md)'s triage
rule sorts every outside dependency into three buckets, and a connector is the third:

| Bucket | What | Example |
|---|---|---|
| **Kernel-owned** | enforcement inputs and contracts | tenancy, permissions, the event spine, **the integrations hub itself** |
| **Adapter** | infrastructure the kernel consumes, swappable behind a pure interface | the SQLite/Cloudflare scope host, the `SecretBox` that seals credentials |
| **Connector** | a third-party capability tenants use, in the hub | **Scrive, Fortnox, BankID, Swish, Peppol, Kivra, EDI** |

The *hub* — the connection store, the runtime, the authority seam — is kernel-owned. Individual
connectors are not: they accrete one at a time, as an app needs one, and live in
`connectors/*` outside the kernel.

## The seam a connector plugs into

A connector never invents its own machinery. Four kernel-owned pieces do the load-bearing work,
and a connector is small because they exist:

1. **The connection store.** A tenant's authorization for one provider, held by one app,
   keyed **(tenant, app, provider)**. Credentials are sealed at rest by a `SecretBox`
   adapter — the metadata is readable, the secret never is. See
   [Permissions](/concepts/permissions) for how a connection becomes a subject. The hub is
   not the only way in: an app whose users have no dashboard account starts a
   provider's consent round itself by writing a request and redirecting to
   [`connectRequestUrl`](/reference/vertical-host#connectrequesturl-controlplaneurl-ids) — or asks the platform
   to mail a [single-use, revocable link](/reference/vertical-host#listconnectlinks-request) to whoever
   must approve —
   and the connection still lands in this store, stamped with the principal whose permission
   check authorized it.

2. **The connector runtime.** `registerConnector(id, eventType, handler)` binds a handler to an
   event. When a module emits that event, the runtime hands the handler an opened credential and
   a **`fetch` bound to the connection** — so a timeout, egress policy, and per-connection health
   recording come for free, and module code still cannot reach any of it.

3. **At-least-once delivery with retry.** The handler rides the same journal, backoff and
   dead-letter as every executor. A provider being briefly down is ordinary; the runtime retries
   with backoff and surfaces a dead letter rather than dropping the effect.

4. **The inbound authority seam.** A provider's callback is not a person, so it cannot hold a
   `PrincipalId`. Instead **a connection is a subject**: `getConnectorScope(connectionId,
   scopeId)` opens a scope stub whose authority is the connection's own grants, narrowed by
   construction to that tenant and app. Events it causes are stamped `{ connection }` on the
   spine — the audit trail says "Scrive did this" without naming a human who did not.

<ConnectorLoop />

## What a connector must answer for itself

The seam supplies the machinery; four answers are the connector's own, and only the last is
optional.

1. **What it does at the provider** — the handler, or the sweep for a poll-only connector.
2. **Whether this credential is any good** — a **probe**, and this one is not negotiable. Write
   it as a pair: one that checks a candidate secret at connect time, before anything is stored,
   and one that checks the credential a live connection already holds. Reach for the cheapest
   authenticated read the provider offers that *names the account* — Fortnox's
   `/companyinformation`, Planima's `/organizations` — because the question an operator actually
   has is not "is this token valid" but "does it see the customer I meant". A valid token from
   the wrong login is the failure a syntax check cannot catch.
3. **What this connection has been doing** — activity, projected from the connector's own ledger
   into a declared shape, so redaction is structural.
4. **Which credential is loaded** — identifiers whole, secrets masked by the connector's own rule.

The probe is mandatory because of what its absence looks like from the outside. Verify answers
`501` for a provider with no probe registered — correct for a provider the platform does not
operate, and actively misleading for one it does: the tenant pressing **Test connection** reads
"Couldn't reach the provider", and blames the provider for our missing wiring. A connector that
skips it also skips its own connect-time gate, so a mistyped credential is stored and looks
healthy until the first real dispatch fails.

If a provider genuinely exposes nothing to probe with, the connector still carries a probe that
*says* so, rather than leaving the route to 501. A stated "this provider exposes no verification
read" is something a console can render and a person can act on.

## How much a connection may run in a day

A connector that polls can have a connection **swept on its own schedule**. When it is, the time
its sweeps run is bounded per UTC day:

- Every connection has **20 minutes** a day that nothing else can take from it.
- Above that it uses a **common part of 320 minutes** that all connections share.
- One connection stops at **80 minutes** (160 for a connector that reads in long passes, such as
  Planima) or at **200 runs**, whichever comes first.

At any of these limits, and above 20 minutes once the common part is used up, the connection's
scheduled syncs wait until 00:00 UTC and then continue from where they stopped. The connection's
sync history says that it stopped and when it starts again. Data is late, never lost, and
**Test connection** and a sync your app asks for itself are not bounded.

## What a connector is *not*

- **Not a [published module](/engines/).** A published module owns invariants, operations, events and domain
  state inside a scope. A connector owns none of those — it *consumes* an event and *effects*
  something outside. It has no tables, no permissions of its own, no domain model.
- **Not swappable infrastructure.** The KMS behind `SecretBox` is an *adapter* (bucket 2). A
  connector is a capability a tenant deliberately connects, not plumbing the kernel picks.
- **Not a way around the module rules.** A connector cannot read an app's tables. If a
  connector needs an app's data, the app puts it in the event payload — the connector
  works from that and nothing else.

## Available connectors

Connectors accrete per app need, so this list is short by design and grows one entry at a
time. **Status** is honest: a connector can be documented and half-built, because the seam it
needs may not exist yet.

| Connector | Category | Status | Provider |
|---|---|---|---|
| [Scrive](/connectors/scrive) | E-signing & identity | **Published** ([npm](https://www.npmjs.com/package/@substrat-run/connector-scrive), `0.x`) — both halves built and running in production; two caveats: the app schedules the poll, and BankID is off on the testbed | Scrive eSign (Swedish BankID) |
| [Fortnox](/connectors/fortnox) | Accounting | **Live-verified** (`0.x`) — poll-only, reads bookkeeping as SIE4; client-credentials auth, so no refresh token to rotate. The live run corrected the export charset (PC8/CP437, not latin1) | Fortnox (Swedish accounting) |
| [Planima](/connectors/planima) | Facility maintenance | **Built, not yet live-verified** (`0.x`) — poll-only and read-only, reads a maintenance plan and its costed actions; one static API token, so nothing to rotate. Every claim still rests on the published OpenAPI document and a mock that shares its reading | Planima (Swedish maintenance planning) |
| [WooCommerce](/connectors/woocommerce) | Commerce | **Built, not yet verified against a production store** (private) — poll-only and read-only; lands products and orders in a provider-neutral commerce shape, so another store platform's connector can feed the same app. Checked against a real WooCommerce in Docker in CI | WooCommerce (WordPress online stores) |
| [Shopify](/connectors/shopify) | Commerce | **Built, not yet verified against a real shop** (private) — poll-only and read-only; lands products and orders in the same provider-neutral commerce shape as WooCommerce, so one app operation takes either store's records. Connects with a Dev Dashboard app's client ID and secret | Shopify (online stores) |
| [Stripe](/connectors/stripe) | Payments | **Built, not yet verified against a Stripe account** (private) — opens a hosted checkout from your app inside the request, hears Stripe's webhook and re-reads the outcome from Stripe, and lands it in a provider-neutral payment shape. Every claim rests on Stripe's API reference and a mock that shares its reading | Stripe (cards, wallets, bank debits) |
| [Bolagsverket](/connectors/bolagsverket) | Company registers | **Connection only, not yet live-verified** (private): you can paste your own client id and secret from Bolagsverket into the dashboard and test the connection, but an app cannot ask for a validation through the platform yet. The client behind it validates a Swedish organisation number (name, legal form, address, SNI codes, whether it is active, deregistered, in liquidation or bankrupt) over the free value-datasets API. Every response shape still rests on community clients, not a recording | Bolagsverket (Swedish Companies Registration Office) |
| [Inbound mail](/connectors/mail-in) | Mail, inbound | **Built** — a scope's address on `in.substrat.run`, delivered through the operation the app declares, attachments stored as files; refused at SMTP time when unknown, revoked or off its allowlist | the platform (Cloudflare Email Routing) |
| [iCal calendar](/connectors/ics) | Calendars | **Registered, flow verified on synthetic feeds, not yet against a live one** (private) — poll-only and read-only, polled every 30 minutes; reads one calendar from its secret iCal address, with no OAuth, and lands its events in a provider-neutral calendar shape the Google connectors will land too. Tested against Google-, Outlook- and iCloud-shaped feeds | Google Calendar, Outlook, iCloud |

A provider that is not on this list does not have to wait for it: your app can
[define its own connector](/connectors/your-own) and ship it with `substrat push`.

Categories, as they will fill in (from the master plan's build list):

- **E-signing & identity** — Scrive, BankID, Kivra
- **Accounting** — Fortnox, Visma
- **Facility maintenance** — Planima
- **Commerce** — WooCommerce, Shopify
- **Payments** — Stripe, Swish
- **Calendars** — iCal secret addresses; Google Calendar and Tasks next
- **E-invoicing & EDI** — Peppol, Ahlsell / Rexel / Sonepar

## How these pages are organized

Every connector documents itself the same way — a different shape from a published module's five pages,
because a connector is a different thing. One page, these sections:

| Section | Answers |
|---|---|
| **At a glance** | provider, category, status, the npm package |
| **What it consumes** | the event that triggers it, and what the payload must carry |
| **The credential** | what the connection stores, and what must *never* be stored |
| **The flow** | what it does at the provider, step by step |
| **What's missing** | the seams it still needs — stated plainly, because an incomplete connector that pretends otherwise is worse than none |

If a connector cannot fill "What's missing" with an empty list, it is not done, and the page
says so.
