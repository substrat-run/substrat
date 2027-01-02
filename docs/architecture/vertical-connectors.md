---
status: built
layer: plan
description: An app defines its own connector, ships it with substrat push, and the platform runs it in the app's worker.
---

# RFC: namespaced connectors

> **Target architecture — this document describes today's shape.** The target changes who sees a
> connection's credential
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)) and how two apps
> declare what they use of each other
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).
> Whether each change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** built, for the private and the package tier. **Decision:** [D-64](../decisions/D-064-a-vertical-may-define-its-own-connector-and-it-runs-in-the-vertical-s-worker.md)
(ratified 2026-11-23). **Extends:** [connections.md](./connections.md) §4 (the connector interface) and §4.2
(where it runs). **Leaves for later:** the listed tier of [§8](#8-publishing--the-marketplace-tiers), built when an app
asks for it (owner decision 2026-12-11).

## 1. Problem

This section describes the platform as it was before D-64.

Every connector is a first-party package registered in `CONNECTORS`
(`apps/control-plane/src/connectors.ts`), mirrored by the dashboard's `PROVIDERS` catalog, and held to
it by `lint:connector-grants`. A new provider is a dependency, a registry entry and a control-plane
deploy. A builder who needs a provider the platform does not ship — a regional document box, a
sector system with a dozen customers — has no way in short of asking us.

The interfaces are not what stops them. `ConnectorSweeper`, `ConnectionBinder` and
`ConnectorHandler` are injected; the drivers depend on no specific connector. Three things stop them:

1. **A connector is handed the whole platform.** A sweeper receives a `ScopeHost`, a dispatch
   handler `ctx.admin: HostAdmin`. Both reach every tenant. The shipped connectors use five
   directory verbs (`openConnection`, `recordConnectionUse`, and get / put / list connector state)
   and three scope verbs (`connectionGrantsInScope`, `getConnectorScope(…).invoke`,
   `getConnectorAttachments`). The breadth is the reason a connector must be first-party.
2. **It runs in the control plane,** so adding one is a control-plane change.
3. **The provider list is written down in three places,** none of which an app can reach.

## 2. Decision in one paragraph

An app declares connectors in its own source and ships them with `substrat push`. The platform
keeps every piece of state and authority it holds today — the sealed credential, the bindings, the
connector state, the sweep schedule, the intent drain, the probe routes — and, for a
namespaced provider, calls **into the app's own worker** to run the provider code, handing
it a capability narrowed to one connection. The call is dispatched by the router, so the app's
declared `outbound` hosts (D-46) bound what its connector can reach. Platform connectors are
unchanged.

## 3. Why the trust argument holds

> **Target architecture — the target replaces the plaintext.** A namespaced connector is
> handed the credential today. The target binds a credential to its declared host and injects it
> outside the app's code
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)).

`docs/strategy/commercial-model.md` §5 keeps connectors first-party because *"a third-party connector
is a credential-exfiltration and reportable-breach surface"*. That is true of code running **in the
control plane with `HostAdmin`**. A connector an app defines for itself, running in its own
worker, is a different and much smaller surface:

- Connections are keyed `(tenant, vertical, provider)` (§3.1.1). The platform only ever hands a
  app's connector a connection made **for that app**, never another app's and never
  another tenant's.
- The call that runs it is dispatched with the app's declared `outbound` allowlist, enforced by
  the egress worker.
- What it writes, it writes by invoking operations **as the connection principal**. The
  connection's standing grants come from the **running version's** declaration (the platform
  ignores grants a caller supplies for a namespaced provider), and they are part of the
  permission registry and its digest.

What this does **not** claim, stated so nobody relies on it:

- **The app holds the plaintext.** That is the design: its code is the code that uses the
  credential. A tenant who connects one is trusting that app with it, whether they paste it
  into the app's own UI (the relay, connections.md §3.5.2) or into the dashboard's form. The
  second door is new: before this, a credential entered on the dashboard never reached an app.
- **The outbound allowlist bounds the connector call, not the secret.** Once the app holds a
  secret it can persist it (connector state round-trips through the platform; its own Durable
  Object and attachments too), and egress from a Durable Object or from an invocation the control
  plane dispatches directly carries no outbound policy (D-46's documented gap; D-61 observes
  Durable-Object egress and never refuses it). Closing those paths is a follow-up, not something
  this design delivers.
- **Health is self-reported.** The uses a call records come back in the app's answer.

So the risk is the one a tenant already takes in choosing an app: its code, with a credential
the tenant gave it. What the platform guarantees is the boundary around that — no other tenant's or
app's credential, no `HostAdmin`, writes only as the connection under reviewed grants. The
caveat returns in full where a connector would hold credentials connected for **another** app
— the listed tier (§8), which is not built here.

## 4. Naming: a dot marks a namespaced provider

A provider is `connectionProvider`: a lowercase slug. A namespaced provider is
**`<namespace>.<name>`**, both halves plain slugs (`acme.docbox`). First-party slugs never contain a
dot, so the two can never collide, and a platform connector added later can never start
receiving an app's connections.

The namespace is the author's choice, like an npm scope. It is not the app's slug (a slug may
carry `/`, which a provider in a URL path cannot), and the platform never resolves anything from it:
which app a connection belongs to is already on the connection row. Two apps that import
the same connector package both declare `acme.docbox`, and their connections stay apart because the
key includes the app.

## 5. What an app writes

### 5.1 The declaration and the code, in one value

A connectors entry module, named by `substrat.connectors` in the app's `package.json`, exports
`connectors`:

```ts
// src/connectors.ts — host code, never module code
import { defineConnectors } from '@substrat-run/vertical-host/connectors';

export const connectors = defineConnectors({
  'acme.docbox': {
    label: 'DocBox',
    description: 'The document box an accounting firm shares with its client.',
    fields: [
      { key: 'company', label: 'Company code', secret: false },
      { key: 'user', label: 'User', secret: false },
      { key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] } },
    ],
    grants: ['documents:land'],          // the connection's standing grants
    events: ['documents.files-requested'], // routed to dispatch()
    async probeCandidate(secret, { fetch }) { … },   // before the credential is stored
    async probe(ctx) { … },                          // the live connection
    async bind(ctx, options) { … },                  // optional: validate binding options
    async sweep(ctx) { … },                          // optional: the poll floor, per bound scope
    async dispatch(ctx, event) { … },                // optional: one routed event
  },
});
```

`substrat push` imports the module, reads the static half (`connectors.declarations()`), validates
it (§7.1) and sends it in the manifest. The worker mounts the same value:
`mountPlatformSurface(app, { …, connectors })`. A generated entry writes both this and the event
routing below when the app declares `substrat.entry.connectors: true` (#3525). An app whose modules emit a declared event
routes it with `declareConnectorEvents(host, connectors)` on its scope host, so the delivery
becomes a `connector:<provider>` intent as a first-party routed connector's does.

Probes are **required**, as #1326 requires them of platform connectors: a connection a tenant
cannot test is a door that 501s.

A secret field names where its value may be sent (`sentTo`, D-81): the hosts, and optionally the
methods and path prefixes; `hosts: []` is a value sent nowhere. The vocabulary is
`credentialBinding` in `@substrat-run/contracts`.

**A server only the customer can name** ([D-98](../decisions/D-098-a-connection-may-reach-the-address-its-customer-typed-in-for-its-own-calls-and-no-other.md)).
One field may say `reaches: true`: it holds the address of the customer's own server, and a call for
that connection may reach that host beside the declared ones. It is required and not secret, and a
connector has at most one. What the decision asks of the address, and what it does not protect
against, is in the record; what is built is in
[target-architecture.md](../target-architecture.md#8-egress-credentials-and-connectors). A connector
that signs with its secret says `sentTo: { hosts: [] }` on it, since a secret may still be sent only
to a declared host. Such a connector is connected in the dashboard or through a `connect-credential`
request; `/internal/connections/upsert`, the app's own server's door, answers `403` for it. An address a
connection held before its version declared the field is not reached until a person types it in again.

### 5.2 The capability a connector is handed

> **Target architecture — the target changes this contract.** `secret` in `ConnectionContext` goes
> away or becomes optional once the platform injects credentials
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)).

Defined in `@substrat-run/kernel` (`connection-context.ts`), implemented by `vertical-host`:

```ts
interface ConnectionContext {
  readonly connection: {
    id: ConnectionId; provider: string; tenantId: TenantId; vertical: string;
    externalAccountRef: string | null; expiresAt: string | null;
  };
  /** The credential the tenant connected. This connection's, nothing else. */
  readonly secret: Readonly<Record<string, string>>;
  /**
   * Deadline-bound; every call is recorded as a use of this connection (health, §3.7). A request
   * carrying a secret field's value to a host, method or path its `sentTo` does not admit is
   * refused before it is sent, redirects judged hop by hop (D-81, the kernel's `credentialBoundFetch`).
   */
  readonly fetch: FetchLike;
  /** Key/value state: the connection's own on a probe, the scope's own on a scoped call (never both). */
  readonly state: {
    get(key: string): Promise<unknown | undefined>;
    put(key: string, value: unknown | null): Promise<void>;   // null deletes
    list(prefix?: string): Promise<{ key: string; value: unknown }[]>;
  };
}

interface ScopedConnectionContext extends ConnectionContext {
  readonly scope: { tenantId: TenantId; scopeId: ScopeId; operation: string | null; options: Record<string, unknown> };
  /** Invoke the binding's landing operation as the connection principal. */
  land<O = unknown>(input: unknown): Promise<O>;
  /** Invoke any operation as the connection principal; its grants decide. */
  invoke<O = unknown>(operation: string, input?: unknown): Promise<O>;
  readonly attachments: {
    upload(input: ConnectorUploadInput): Promise<AttachmentRecord>;
    open(attachmentId: string): Promise<OpenedAttachment | null>;
  };
}
```

There is no tenant argument, no scope host and no admin. A connector that throws
`ConnectorRefusal` fails terminally (an intent settles `failed`, a probe answers `refused: true`).
A sweep that throws `ConnectorWaitsForPerson` says that a person has to act at the provider first
([scheduler.md](scheduler.md) says how long the platform then waits). Any other throw is retried by
whoever called it.

## 6. How the platform runs it

### 6.1 The platform owns the bindings

For a platform connector, the connector writes its own binding records into connector state. For
a namespaced one, **the platform does**: a binding is `{ scopeId, operation, permission,
options, declared, boundAt }`, stored under the reserved key `vc:binding:<scopeId>`. The connector's
optional `bind(ctx, options)` hook only validates and normalises `options` (resolve a folder path to
an id, say) before the platform writes the record. `declared` keeps the options as the landing
supplied them, and the landing pass compares against it — otherwise a hook that normalises would
re-bind on every pass.

This is forced, not chosen. A tenant's scopes can run different versions (installs pin, previews
fork), and each version has its own Durable Object class. A sweep that invoked every bound scope
from one call would reach some of them through the wrong script. So a sweep is **one call per bound
scope, dispatched to that scope's own deployment**, and the platform — which knows the bindings —
makes those calls. The connector gets simpler for it: it says how to read and how to land, and keeps
no binding bookkeeping.

**A whole connection in one call (#3376).** A per-scope call reads the provider once per
bound scope, so a connection bound to five scopes spends five reads of one account's rate limit on
every tick. A connector may also define `sweepConnection(ctx)`: one call with every binding
(`sweep-connection`, connection-level, sent to the app's serving deployment), which reads the
provider once and **answers** what each scope lands instead of landing it. The platform then lands
each scope's inputs in **that scope's own deployment**, as the connection, through the binding's
operation (`getConnectorScope(…).invoke`), so the wrong-script problem above does not arise: the
connector never touches a scope. The answer per scope is `{ scopeId, land: [...], state }`. The
answer's own state writes apply when the call succeeds; a scope's `state` writes, which are
connection state too, apply only once every input of that scope landed, so a per-scope cursor never
runs ahead of its scope, and a scope that fails is read again without holding the others back. A
scope the call did not carry is refused. One whole-connection sweep of a connection runs at a time
(the lease `vc:sweep:-`).

It is used whenever the serving version declares `sweepsConnection`, whether the scheduled pass or
the connection's own alarm ([scheduler.md §3.2.2](scheduler.md)) runs the sweep. The call carries
only the bindings of scopes on the serving script. A scope on another one, such as an install on an
earlier major (K-65), runs other code, so it gets its own `sweep` call in its own deployment, and so
does every binding of a connector without the role, of a connection with more than 100 bindings, of
one a named environment owns (D-83: it serves that one scope, whose version is not the serving one),
and a poll of one scope asked for between sweeps. That is why `defineConnectors` refuses a
`sweepConnection` without a `sweep`.

Bindings come from the same two doors a platform connector's do: the landing pass, from a
module's declared `connections` (#2316), and the staff binding door
(`PUT …/connections/:id/bindings/:scopeId`).

### 6.2 State travels with the call

The connector's state for the call — the connection-level keys for a connection-level call, the
scope's keys (stored under `vc:state:<scopeId>:`) for a scoped one — is sent **in** the request.
The connector reads and writes an in-memory copy; its writes come back **in** the response and the
platform applies them only when the call succeeded. A connector that throws leaves state as it was,
so a sweep cursor never advances past work that did not land. Delivery is therefore at least once,
keyed by whatever the connector keys its items by — the same contract as `file-source.ts`.

State is capped: `CONNECTOR_CALL_STATE_MAX_BYTES` (512 KiB serialised) and
`CONNECTOR_CALL_STATE_MAX_KEYS` (2 000) — on each call's writes, and on the **total** a connection or
scope holds once they are applied. A call whose writes would take the total over either cap applies
nothing and fails, so state never grows past what the next call can carry. The failure is recorded on the
connection as its last error, in the team's words: which cap (a key over `CONNECTOR_STATE_KEY_MAX_BYTES`,
1,024 UTF-8 bytes, what an object key may have; the count; the size), whose state (the connection's or one app's), and the
numbers against the cap, and nothing taken from a key, which can be a file path, a person's name or
an account (`connectorStateFullLine` in contracts). One answer's own writes that break a cap are
told as sent, not kept, so an answer of only deletes is not told it would keep too much. A sweep per app lands during its
own call (`def.sweep(ctx)`), before the platform sees any state, so a refused state leaves those
landings behind a cursor that did not move, and the next sweep lands them again: at least once, as
the connector is told. A whole-connection sweep's landings are the platform's, so it judges all its
writes as if every scope landed before it lands anything, and again after the landings against the
state as stored then: a scope whose landing failed leaves its writes (and their deletes) out, and a
call outside the sweep's lease (a probe) may have written the connection's state meanwhile. Before a
cap is reached, the platform keeps one row per connection, `vc:usage` (outside `vc:state:`, so no
connector is sent it), with an entry for each state at or over 80 percent of the key count or the size:
written only when an entry is new, moved or gone, so a healthy connection's state write costs one read
and no write. The tenant's connection list reads it by key, one read per app connector connection, and
carries the fullest entry as `stateUsage`. One read for the whole list would need a new host read across
connections, in both adapters and in the tenant objects K-68 moves connections to; not worth it for a
list that is one tenant's connections. A provider whose index
outgrows that (a Microsoft 365 drive) is a platform connector's job; a document box of a few
hundred items fits.

State is stored as the connector wrote it. A connector that keeps a session there seals it itself, and
one whose password is injected (D-91) has no key of its own to do that with. So a connector may declare
`sessionKey`: each call for a stored connection then carries a random key the platform made for that
connection, as `ctx.sessionKey`. The platform keeps it under the reserved key `vc:session-key`, in the
same connector-state table, sealed by the control plane's `SecretBox` as a credential is; that needs no
migration. The row goes in no call, and is deleted with the connection. The sealed value names the
credential it was made for, by fingerprint, and a call gets the key only for the credential that same call
opened: a replaced credential gets a new key, whichever door replaced it. A control plane that cannot open
the stored key makes no call and replaces nothing.

Two limits, stated: writes are applied key by key, so a platform fault partway through applying
them can leave some applied (the call is then reported failed and re-run); and a sweep and a
dispatch on the same scope each work from their own snapshot, so a key both write is
last-writer-wins. A connector keys what a sweep and a dispatch each own apart.

### 6.3 The call

```
control plane ──CONNECTOR_CALLS──▶ router.ConnectorCalls ──DISPATCH.get(ref, outbound: policy)──▶ vertical
                                                         POST /internal/connector-probe | -call
```

One request/response, `connectorCallRequest` → `connectorCallResponse` in `@substrat-run/contracts`
(`vertical-connector.ts`), discriminated on `role`:

| role | path | sent to | carries | answers |
|---|---|---|---|---|
| `probe-candidate` | `/internal/connector-probe` | the app's serving deployment | what the tenant typed, without the fields the version declares `injectAs` for | `connectionProbe` |
| `probe` | `/internal/connector-probe` | the app's serving deployment | connection, connection state | `connectionProbe` |
| `bind` | `/internal/connector-call` | the scope's deployment | connection, scope, raw options | normalised options |
| `sweep` | `/internal/connector-call` | the scope's deployment | connection, binding, scope state | `{ landed, more }` |
| `sweep-connection` | `/internal/connector-probe` | the app's serving deployment | connection, every binding carried, connection state | `{ scopes: [{ scopeId, land, state }], more }` |
| `dispatch` | `/internal/connector-call` | the scope's deployment | connection, binding or null, event, scope state | nothing |
| `activity` | `/internal/connector-probe` | never sent: a namespaced connector declares no activity read, and refuses one | connection, connection state, `source`, `live` | `connectionActivity` |
| `reconcile` | `/internal/connector-call` | never sent: a namespaced connector lands through its bindings alone, and refuses one | connection, the scope its own record names, `record`, connection state | the connector's own |
| `send` | `/internal/connector-probe` | never sent: an app sends mail through the platform's email relay, and a namespaced connector refuses one | connection, the message with its attachments named, connection state | `connectorSendResult` |

Two paths because of wire signing (K-58). A scoped role changes the scope, so its envelope names
tenant and scope and spends a nonce in that scope's store. A probe, and a whole connection's sweep,
names no scope, changes nothing in the app (its state writes and its landings come back in the
answer, for the platform to apply), and so is replay-free
(`WIRE_REPLAY_FREE_CALLS`). Each path serves only its own roles, and the router refuses a target whose
scope does not match the role's shape, or whose app is not the connection's.

Every answer carries the connector's state writes and its recorded uses; the platform applies the
writes, records the uses against the connection (`recordConnectionUse`), and settles the caller —
the sweep report, the intent, the probe route — from `ok`, `refused` and `error`.

**Why the router dispatches it.** Only the router's `DISPATCH` binding names the egress worker. A
`dispatch.get(ref)` from the control plane passes no outbound policy, so a connector run from it
would reach any host. The router's `ConnectorCalls` entrypoint (beside `PeerCalls` and
`ScopeStoreCalls`) dispatches with `OUTBOUND_POLICY = { slug, tenant, hosts, scope, … }`, the hosts
being the target version's declared `outbound`. The entrypoint is reachable only through the control
plane's `CONNECTOR_CALLS` service binding, so the policy it is handed is the platform's.

**Where the code runs when the script runs none of the app's** (D-91): an entry whose scopes and routes all
run as facets, the platform's host included, mounts its connectors without importing them. `substrat push` packs
the module `substrat.connectors` names into the routes facet's text, and the script answers both paths by
handing the call to that text in an isolate of its own (`facetConnectorCalls`, the text's `ConnectorCalls`
entrypoint). The app's source does not change.

- One isolate per release, tenant, app and connection, never the one the app's pages run in: what a connector
  is handed is in no page's memory, nor in another connection's. The trial of a typed credential names no
  connection, and is given an isolate no other call gets.
- It has no network and an empty env. What a call may do is one target the script makes for that call: invoke
  an operation, store or open an attachment, and make a request. The scope, the connection and the event are
  read off the platform's request, and the target takes none of them, so code cannot name another's. A call
  that names no scope is refused the first three.
- A request is made by the script, inside the router's dispatch, with four options of a `fetch` (method,
  headers, body, redirect) and no `x-substrat-` header but the reference to a credential. So the egress worker
  judges it under the policy the router set, as it always did. The script ends one no provider answers in 30
  seconds, ends a call the code has not answered in 14 minutes (what the control plane waits), sends nothing for a connection answered from a recording, and drops a sweep's word that nothing
  landed once the sweep has reached its scope.
- The target ends with the call: a request still open is ended, and one the code kept is refused.
- A file crosses between the isolate and the script, and one message there holds at most 32 MiB. A larger one is
  uploaded as a stream, and a connector cannot open one it landed.
- The one change an app can meet: a connector that calls the global `fetch` rather than `ctx.fetch` has no
  network there.

**The gate in front of it.** For a script the directory records as running on the platform's host, the control
plane writes `hostRelease` on the call's target: the host build's digest and the team's own list for the app, both
or neither, and the router carries it on the policy. Where
`GATED_FENCE=on`, the egress worker runs each of the connector's requests through the gate before the fence
(`apps/vertical-egress/src/connector-gate.ts`): the platform's deny list, the version's hosts with the address this
one connection names, then the team's list, then the rate limit. So such a connector cannot call the platform's own domains, which one
in an app's own script can. A build that is revoked, not known or older than the gate takes (`EGRESS_GATE_HOST_FLOOR`) and a list that cannot be read refuse the
request; where the directory cannot give the team's list, the call itself is not made.

The record behind `hostRelease` is written beside an upload and may be missing: a write that failed, an upload
that is running, or a row that cannot be read. So the platform's host says itself, on each request it makes for a
connector, that the gate must judge it (`x-substrat-egress-must-gate`, which the code can neither set nor take
off). With the gate on, such a request without a record is refused, and the platform tries the call again. The
egress worker removes the header from every call. A call into any other script, a generated entry's included,
carries neither and is judged by the fence alone, as before.

The rate limit is asked last: one count per team, app and host name, kept apart in each Cloudflare location, so it
stops a runaway loop and is no quota. An app that declares a wildcard host has one count for each name under it, and
a preview shares its install's count. A spent one answers 429 as the platform's own refusal: the sweep fails as one
to try again, and the connection's credential is not blamed.

**Authentication** is the platform surface's own: both paths sit behind `mountPlatformSurface`'s
platform-secret gate, and `wireEndpoint` admits the router as a signer on exactly these two paths and
`/internal/vertical-invoke`.

### 6.4 Where the platform looks a provider up

Every site that today indexes a `Record<provider, …>` built from `CONNECTORS` keeps doing so, and
falls back, for a provider containing a dot, to the app connector proxy:

| Site | Today | Fallback |
|---|---|---|
| cron connector pass (`runPlatformSweep`) | `sweepers[provider]` | `sweeperFor(connection)` |
| landing pass (`connectionLandings`) | `binders[provider]` | `binderFor(connection)` |
| intent drain | `handlers['connector:<p>']` | `handlerFor(kind)` |
| inspection routes (`verify`, `bindings`, `activity`, `credential`) | `connectionInspectors[provider]` | `inspectorFor(provider)` |
| connection relay probe | `connectionInspectorsFor(env)[p]?.probeCandidate` | the same `inspectorFor` |

The proxy resolves the declaration from the **running version's stored manifest**
(`connectorsOfManifestJson`), never from a cache of the latest push, so a promote that drops a
connector stops it at the next call. A connection whose provider the running version no longer
declares fails its call with a reason naming that, and its bindings are left in place for a later
version that declares it again.

### 6.5 Webhook ingress (#4806, D-100)

A connector whose provider calls back declares it, and the platform verifies the call:

```ts
'acme.hub': {
  fields: [
    { key: 'token', label: 'Token', secret: true, sentTo: { hosts: ['api.hub.example'] } },
    { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
  ],
  webhook: {
    scheme: 'github',               // or 'slack-v0'
    secretField: 'signingSecret',   // secret, required, sent nowhere, never injected
    async handle(ctx, delivery) { … return { scopes: [{ scopeId, land: [ … ] }] }; },
  },
  …
}
```

The provider is pointed at `POST /connectors/webhooks/<connectionId>.<mark>` on the control plane, served only
while `CONNECTOR_WEBHOOKS=on`, which no environment sets.

The mark is HMAC-SHA-256 over the connection id, under a key derived (HKDF) from the control plane's
`SECRET_BOX_KEY`, so an app cannot make up an address: it is given one. The answer to storing a
credential carries it when the request asks (`webhookAddress: true`), and a person who manages
integrations reads it on the connection in the dashboard. Both answer `null` for a connection that takes no
webhook now. It is in no list, no log line and no admin-log row. The mark says that the platform handed the address
out, checked by calculation in any copy of the worker; the signature below is still what authenticates a
call. It covers the id and not the hostname. Replacing `SECRET_BOX_KEY` ends every address handed out.

An address without a right mark is a 404 before anything is looked up, the same whether or not its id exists.
Behind a right mark, a call whose declared length is over 1 MiB is
a 413 before anything else, the same for every id. Otherwise the route finds the connection and the
serving version's declaration, reads the signing secret from the connection's credential, only then
reads the body up to 1 MiB (a larger one is answered as an unknown connection is), and verifies the
call (control-plane-api's `receiveConnectorWebhook`):

| scheme | signature | age | remembered by |
|---|---|---|---|
| `github` | `X-Hub-Signature-256: sha256=` HMAC-SHA256 of the body | none signed | the signature, for up to a day |
| `slack-v0` | `X-Slack-Signature: v0=` HMAC-SHA256 of `v0:<timestamp>:<body>` | at most 300 s either way | timestamp and signature, for up to ten minutes |

Only `slack-v0` signs a time, so only it has an age bound. The route reads the one connection the id names (`listConnections` narrowed by `connectionId`), never the tenant's roster. Before any of it, each source at each connection, and each
connection id, is held to a per-minute limit, and an id the directory did not know, or whose connection is
revoked, is answered from memory for ten minutes (`WebhookAdmission`, per isolate), so a refused id costs
no body read. A connection that takes webhooks, with what its serving version declares, is held for a
minute; any other refusal is asked again at the next call, so a version that starts to declare a webhook
is seen at once (but for the bound on asking, below). A version that stops declaring one is seen within the minute: until then a signed call is
answered 200, its run lands nothing and files a row for staff. A version that names another `secretField`
is seen within it too, and until then a call signed with that field's secret is refused. The sweep is the floor for both. The
credential is never held: it is opened for every call. A call that does not verify thus writes nothing to
the directory but the recorded reads of one lookup a minute. A refusal's log line begins with the connection id the call named, or says that its address has no right mark,
and no line carries the provider's or the app's words.

A source is the address a call comes from, an IPv6 one counted by its /64. Calls without a right mark are held to 120 a minute for each source, on a count apart from every other. A call with one takes
one of 120 places of its source at that connection when it arrives and
gives it back once its signature verifies; one that is refused, throws or hangs up first keeps it until the minute is over.
No limit holds a source across connections: a provider may send for many customers from one address, and a wrong secret at one of
them stops no other. A connection's own limit, 600 a minute from any source, counts the calls that verified, in each copy of the worker; refused
calls are held per address and connection. The directory is asked about one id at most 600 times a minute; with those
used up, a version that starts to declare a webhook is seen once that minute is over, and until then the answer is 429. The counts and the
connections remembered are bounded in number, the oldest forgotten first: with no room left a call is judged, never refused for that.
Over a limit the answer is 429 with `Retry-After: 60`, and one over its source's limits writes no log line. A provider that never sends again
(GitHub does not) loses that event unless the connector declares a sweep.

These counts are each copy's own. One is shared: after the answer, a refusal that was the caller's own fault (no right signature, too large a
body, a connection gone for good) is counted by address and connection in the rate-limit binding `CONNECTOR_WEBHOOK_FAULTS`, 120 a minute. It is not asked
for a call that verified, for a credential the platform could not open, or for a refusal a promote can cure. Once it says the limit is passed, a copy refuses that address
at that connection for 30 seconds, unread, and logs one line. A copy that verified a call of theirs in the last ten minutes goes on judging them, under its own 120. So a good call is
refused where one address sends both good and bad calls to one connection: in a copy that has not verified one lately, or that has seen 120 bad ones. The binding counts
approximately and within a Cloudflare location. Absent or failing, it refuses nothing, and each copy's own limits hold.

The comparison is Web Crypto's `verify`, in constant time. A delivery is remembered by what is signed,
never by an unsigned header; one already remembered is answered and runs nothing. The memory is one row
per connection (`vc:webhook:seen`, at most 500), so it never grows with time, and it is bounded: a
delivery is forgotten after its window, or sooner once 500 later ones have arrived, and then runs again.
A landing must be safe to repeat. A body that is not UTF-8, or does not fit what an app is handed, is
refused before it is remembered, so its retry is judged again. Every refusal of a call that is not
admitted or does not verify is one 404. Slack's `url_verification` challenge is answered
here, after the signature, and the app never sees it.

Only after the answer does the platform call the app: one `webhook` call on the probe path, carrying
the delivery (its id, the scheme's forwarded headers, never the signature, and the raw body), every
binding on the serving script, and the connection's state read only. A connection with more than 100
live bindings takes no `webhook` call at all, and a scope that moved to another version while the
connector answered lands nothing from it. `handle` answers what each scope
lands, as `sweepConnection` does, and the platform lands it. A delivery writes no state, since
deliveries run side by side under no lease; the sweep keeps the cursors. The sweep is the floor for
what a delivery misses only when the connector declares one (`sweep` or `sweepConnection`): a connector
with a webhook and no sweep has nothing that recovers a missed delivery, so one that must not miss any
declares a sweep too. A scope that is not active is not carried in a delivery and is named in the run's `held` list, so for a connector with a webhook and no sweep that delivery is not recovered once the scope is active.

A delivery that fails after the answer is filed for staff as a failed sweep is (`webhook.connector:<provider>`:
a pair for a failure in a scope, staff's row alone for one of the whole call), with its status, type and
code and none of the app's words. What was filed is kept in the same `vc:webhook:seen` value, at most 120
kinds (more than the scopes one call carries), so a repeat writes nothing: the same failure unbroken is filed once in seven days, one that comes back
after a delivery that worked at most once an hour, and a kind the full list does not hold at most once an
hour for the connection (`judgeDelivery`). The call has no deadline of its own: one that hangs until the
runtime ends the request's background work leaves neither a row nor the log line.

The signing secret is withheld only from a version that declares the webhook. A version of the same
connector that does not (an install on an earlier major) is handed the field like any other secret field.

### 6.6 A connector the platform connects by OAuth (#4806)

A provider whose credential a person cannot paste (a GitHub App's user token, Slack's user scopes) is
connected by a consent round the **platform** runs, and its token is renewed by the platform. Behind
`APP_CONNECTOR_OAUTH` on the control plane, set in no environment.

```ts
export const connectors = defineConnectors({
  'acme.hub': injectedConnector({
    label: 'Hub', description: '…',
    fields: [{ key: 'accessToken', label: 'Access token', secret: true,
               sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } }],
    oauth: {
      authorizeUrl: 'https://hub.example/login/oauth/authorize',
      tokenUrl: 'https://hub.example/login/oauth/access_token',
      scopes: ['repo'],
      accessField: 'accessToken',
    },
    async probeCandidate(_typed, { fetch }) { … },   // names the account: a person's own
    async probe(ctx) { … },
  }),
});
```

- **The declaration.** `oauth` needs `credential: 'injected'`, and `accessField` names a secret field
  with `sentTo` and `injectAs`: the access token is never handed to a hook. Every other field is
  optional, since the round fills only that one. Endpoints are `https`, with no query; extra authorize
  parameters may not set one the platform sets.
- **The round.** Minted as every platform-hosted round is (`mintConnectRound`: the connect-url relay or
  a written connect request), for a provider whose app's serving version declares `oauth`. The browser
  goes to the control plane's `/connect-oauth/start`, which re-reads the declaration and the platform's
  approval, and sends it to the provider with an S256 challenge; the verifier stays in a `__Host-`
  cookie named for that state. The one `redirect_uri` is `/connect-oauth/callback` on the control
  plane's public origin, the same for every app-defined provider. The callback verifies the state,
  requires the cookie, exchanges the code at the declared token endpoint, and stores the credential
  through the upsert relay's core, keyed on the account the connector's probe names, as the person
  the state names and for the scope it names (`owner: 'scope'` for a scope's own).
- **Who the round is bound to.** The state is signed and bound to the browser that started it (the
  cookie). The start page also checks the signed-in person before the switch goes on.
- **The client and its approval.** The platform holds the app's OAuth client (`APP_CONNECTOR_OAUTH_CLIENTS`,
  keyed `<app>/<provider>`), never the app. A registration names the authorize and token hosts it is
  approved for, and a round or a renewal runs only while the declaration names the same two.
- **Where the tokens live.** The access token under its field; the refresh token and the access
  expiry under `_oauth_refresh` and `_oauth_access_expires_at`, keys a field can never take, so
  `credentialForCode` never hands them to code and the resolver never injects them.
- **Renewal.** The credential resolver renews a due access token before injecting it
  (`refreshConnectorOAuth`), one renewal per connection at a time under a compare-and-swap lease
  (`vc:oauth:refresh`), and writes it back with `updateConnectionSecret`. A token request (a refresh or
  a code exchange) is given up after 10 s, well inside the 30 s lease, and a refresh re-takes the lease
  before each write and writes only if it is still its own, so a caller that outlived its lease cannot
  overwrite a newer token or lapse a live grant. A reconnect and a typed credential write under the same lease (#5269), so the credential has one writer at a time: one that finds the lease held is refused with a 503 to try again, and a refresh still reads the credential again just before it writes and writes only over the one it renewed. A renewed token is judged again on a fresh clock before it is injected, and only the provider's exact error code lapses a grant. A due token is never injected. A grant the provider says is gone (`invalid_grant` and its kin) drops the refresh token and
  records the connection's health as needing a new round; a new round for the same account renews the
  connection in place. Any other error leaves the credential as it was.
- **With a webhook (#5269).** A connector may declare `oauth` and `webhook` together, for a provider whose
  app is both signed into and calls back. The field `webhook.secretField` names is the one field besides
  `accessField` that may be required, and it keeps every rule of §6.5. The connection is written one half
  at a time by the upsert relay: the round writes the access token and the `_oauth_*` keys and keeps the
  signing secret of the connection it renews; a person types the signing secret for a named account (the
  platform's form asks for it alone) and keeps the round's keys. Each half is read only from the same
  account's connection, never from the other write's input, never from another connection, and never from
  a row no account owns that a round adopts; a typed credential naming a key of the round's half is
  refused (400), and one naming no account is refused (409). The account is the one the app names in its
  connect request, and a secret typed for an account before that account's first round is adopted by that
  round. Each write reads the half it keeps, merges and writes under the connection's refresh lease
  (`vc:oauth:refresh`, as every write of an OAuth connection's credential does), so a round, a typed secret
  and a token refresh on one connection run one at a time: one that finds the lease held is refused with a
  503 to try again, and one that outlived its lease writes nothing. A first write has no connection to
  lease: of two first writes for one account at once, the directory keeps the first (one live connection
  per account), and the second is refused with the same 503, so tried again it renews that connection and
  keeps its half. A consent round refused this way has spent its authorization code, so trying again
  means a new round. First writes for different accounts each make their own connection. The signing secret is held per
  connection, never per app: one value per app would make every tenant of the app depend on it. A round-made connection holds no signing secret until
  one is typed, and its webhook is refused as any unverified call is.

- **Connected again from the dashboard.** The team's connection whose sign-in has ended has a Reconnect
  button for a person who may manage the team's integrations. The control plane mints the same round
  (`POST /tenants/:t/connections/:id/reconnect`) with the connection it renews in the signed state. The
  callback stores the new token on that connection when the provider names the account it already holds,
  and stores nothing for another account or for a connection disconnected meanwhile. A renewal grants
  nothing: the control plane runs it through an install where the connection already holds a key, refuses
  when there is none, and leaves every key as it was. However the round ends, the person comes back to
  the page they pressed the button on, which says how it ended. A scope's own
  connection is changed only by that scope, so the page sends the person to the app for it.

Not built yet: a door for an app's owner to register its client.

## 7. The door and the gates

### 7.1 Push

`substrat push` (and `--check`) refuses a declaration that:

- names a provider without a dot, or declares one twice;
- carries a standing grant the app does not declare, or one a module reserves to a system
  principal (`reservedKeyOffences`, #2430);
- routes an event type none of its modules emits;
- lacks `probe` or `probeCandidate`;
- has a secret field that names no host it may be sent to (`sentTo`), or names one the version's
  `outbound` does not declare (D-81). A version pushed before the binding still parses; its unbound
  fields are not watched by `fetch`;
- says `reaches` on a secret or optional field, or on more than one (D-98).

The control plane re-parses the manifest (`deployManifest`) and repeats the reserved-key and
credential-host refusals, since the CLI is the builder's machine.

A connector's standing grants are lifted into the permission registry (`registry.connectors`), so
they move the permission digest a promote acknowledges, and `push --check` prints them. Whether a
connector reaches a typed address (`reachesTypedHost`, D-98) is in the same row, so it moves the digest
too; it is left out when no field says `reaches`, so every other connector keeps its digest. They are
**not** yet rendered into an app's `PERMISSIONS.md`: `lint:permissions` builds from the
app's modules and roles and never loads the connectors entry. Until it does, a reviewer sees a
widened connector in the digest, the CLI's output and the permission diff, not in the checked-in file.

### 7.2 The dashboard door

The dashboard reads an app's declared connectors off its registry record (the latest push, as
`requires` already is) and renders the credential form from `fields`. An app that declares a
connector requires it; nothing else lists it. Connecting is refused unless the **serving** version
declares the provider, and the standing grants are that version's declaration's — never the latest
push's and never the caller's — applied when the connection is created or its credential updated. A
promote does not revisit existing connections (standing-grant healing, §9). A live connection whose provider no declaration names any more stays
listed and revocable: a tenant can always withdraw a credential. `lint:connector-grants` keeps
checking the first-party pairs, and refuses a dotted slug among them; the namespaced ones are
checked at push.

## 8. Publishing — the marketplace tiers

The app tiers carry over (`marketplace-publish.md` §2, D-36): self-serve while the audience is
your own team; the human vouch where it widens.

| Tier | Who can bind it | Where the code runs | Gate | Built |
|---|---|---|---|---|
| Private | the declaring app's own connections | that app's worker | push validation | **yes** |
| Shared as a package | any app that imports it | each importer's own worker | none — each importer runs its own copy under its own `outbound` and grants | **yes**, by construction |
| Listed | other apps, through `provides: ['connector:<provider>']` / `requires` | the providing app's worker | staff review at listing | no |
| First-party | everyone | the control plane | adopted into this repo | as today |

The listed tier is where the old caveat applies in full: a listed connector would hold credentials
connected for other apps' tenants, and write into their scopes. Two questions are open before it
can be built: whether the connection stays keyed on the consumer with the code run from the provider,
and what the consumer's permission diff shows for writes that arrive from another app's code.

## 9. Out of scope

- **Webhook ingress** was here until D-100 (#4806), which built it behind a switch (§6.5).
- **OAuth consent rounds** were here until #4806, which built them behind a switch (§6.6).
- **Mail senders** (#2098) and **certificates.**
- **Standing-grant healing** (`reconcileConnectionGrants`). A namespaced connection carries its
  grants from the door that created it; healing them is a follow-up.
- **Porting the platform connectors** onto `ConnectionContext`. Done since, by separate changes
  (#3377, D-73): none is handed a `HostAdmin`.
- **Self-host in-process running.** The proxy takes its transport as a parameter, and the node suites
  run it in-process. A local dev run does too (`devConnectorPlatform`, #3379), with
  `localConnectorCalls` as the transport; wiring it into a self-hosted deployment's sweep is a
  follow-up.

## 10. Open questions

1. **Version skew.** Bindings outlive a promote that drops a provider (§6.4). Should the landing pass
   tombstone them instead, as it does for an un-declared landing?
2. **Cost and quotas.** Sweeps are platform-initiated invocations of a tenant's worker. They should
   count against the app's quotas; today they are metered as connector calls only.
3. **Sweep continuation.** `more: true` is recorded but the pass makes one call per binding per run;
   a long backfill catches up over several passes.
4. **`PERMISSIONS.md`.** Render `registry.connectors` there (§7.1), which means teaching
   `lint:permissions` to load an app's connectors entry.
5. **Policy-free egress.** Route the control plane's own calls into an app, and Durable-Object
   egress, through the egress policy, so §3's second caveat can be removed.
