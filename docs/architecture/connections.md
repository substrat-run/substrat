---
status: built
layer: plan
description: The integrations hub: connections, connectors, executor runtime.
---

# The integrations hub — connections, connectors, and the executor runtime

> **Target architecture — this document describes today's shape.** The target changes where a
> connector runs and who can see a credential
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)), and where a
> connection's record lives
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)). Whether each change
> is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

Status: **built** — the hub and `connectors/scrive` are live

> **Relationship to canon.** Master plan §6 and the decision log rule; this document
> proposes, it doesn't decide. It exists to be reviewed against decisions 18 (the triage
> rule), 30/31 (the actor seam and what `PlatformActorId` costs), and 27 (extract at the
> second consumer) — and to sequence work that touches `packages/kernel`.

## 1. What this is, and why now

[master-plan.md §6](../master-plan.md) commits to the whole thing in one line:

> | Integrations framework | **Build** | Connection store + token refresh, connector interface,
> webhook ingress (signatures, replay protection), outbox with idempotent retries, per-tenant
> config + health. Steal Nango's interface design; own it for EU sovereignty. |

[kernel-design.md §1](kernel-design.md) then deferred it — *"the integrations hub beyond its
contract stub"* — and **even the stub was never written**. There is no `Connection` type, no
connector interface, and no credential storage anywhere in `packages/*/src`.

**The forcing function is now real.** `engine-protocol` milestone D shipped
`requestSignatures` → `recordSignature` ([engine-protocol.md §5.1](../engines/protocol.md)), which
emits a fat `protocol.signatures-requested` that nothing can act on. And it is not the only
one waiting: `invoicing.underlag-exported` has been emitted at `schemaVersion: 2` since the
invoicing module shipped ([engines/invoicing/src/index.ts:55](../../engines/invoicing/src/index.ts)),
shaped deliberately for an accounting connector that was never written.

**Two consumers, on the table today.** That matters more than convenience: D-27 says published modules
are extracted at the second consumer, never designed ahead. The same discipline applies to the
connector interface — designing it against Scrive alone would be guessing. Designing it against
Scrive *and* Fortnox is extraction.

### 1.1 Placement is already decided

Not a judgement call. [master-plan.md §5.7](../master-plan.md)'s triage rule (the
"generalized" paragraph), verbatim:

> Three buckets, decided per capability: (1) **kernel-owned** — anything that is enforcement
> input or a contract (tenancy tree, directory, permission model, event schema, entitlements,
> attachment contracts, module manifest, **the integrations hub itself**); (2) **adapter** —
> infrastructure the kernel consumes, swappable behind a pure interface; (3) **connector** —
> third-party capability *tenants* use, living in the integrations hub.

So: **the hub is kernel-owned; individual connectors are not.** `connectors/scrive` is bucket
3 and lives outside `packages/kernel`. The connection store, the connector interface, and the
executor runtime are bucket 1. The KMS that protects credentials at rest is bucket 2 (D-18
names it explicitly).

This is also what the app prohibition rests on ([master-plan.md §4](../master-plan.md),
"Why runtime enforcement is the moat"):

> call third-party APIs raw — credentials live in the integrations hub; apps see only the
> connector interface

enforced mechanically today by boundary-lint R3
([packages/boundary-lint/src/index.ts:238](../../packages/boundary-lint/src/index.ts)).

---

## 2. The runtime defect that comes first

**Before a connection store is worth building, the executor path has to survive a failed HTTP
call.** It currently cannot, and an outbound call to Scrive is the most likely thing in the
system to fail transiently.

`ExecutorHandler` ([scope-host.ts:142](../../packages/kernel/src/scope-host.ts)) is the only
outbound seam. Its dispatch loop
([adapter-sqlite/src/index.ts:885-914](../../packages/adapter-sqlite/src/index.ts), mirrored at
[adapter-cloudflare/src/host.ts:350-366](../../packages/adapter-cloudflare/src/host.ts)) is
`try` / `finally` with **no `catch`**:

| Property | Today |
|---|---|
| Backoff | none |
| Dead letter | none |
| Retry driver | **the next operation on that scope** — no timer, queue, cron or alarm exists |
| A handler that throws | escapes `invoke()` **after `COMMIT`** (commit `:813`, dispatch `:822`) — the caller sees a failed operation that in fact succeeded |
| A poison event | wedges permanently: `ORDER BY o.id` re-selects it first every drain, and executor *N+1* never runs while *N* throws |
| Attempt count / last error | not recorded — `_substrat_deliveries` has `error`, and executors never write it |

The asymmetry is backwards. Module **consumers** already have a v0 dead-letter
([adapter-sqlite/src/index.ts:948-958](../../packages/adapter-sqlite/src/index.ts)) with its
own comment — *"so one poison event can't wedge the loop"* — while executors, the only path
doing network I/O, have none.

### 2.1 What changes

> **Landed.** Implemented in #100 — retry state on the delivery journal, exponential
> backoff with jitter, dead-letter at `maxAttempts`, per-event and per-executor
> isolation, and `drainDue`/`executorDeadLetters` on the host contract. Both adapters,
> enforced by the shared contract suite. The remaining open piece is *scheduling*
> `drainDue` (§2.1 item 4) in a deployment.

1. **Catch.** A failing handler must not escape `invoke()`. The operation committed; the
   delivery failed. Those are different facts and the caller is owed the first one.
2. **Record the attempt.** `attempts`, `next_attempt_at`, `last_error` on the delivery journal
   (executors only — consumer semantics are unchanged).
3. **Backoff**, exponential with jitter, and a dead-letter after *N*. A dead-lettered delivery
   is a health signal, not a silent drop.
4. **A driver.** There is no queue, cron trigger or `alarm()` in any wrangler config today, and
   `alarm()` on the ScopeDO is unused. That is the natural fit on Cloudflare; the SQLite
   adapter gets an explicit `drainDue()` the harness and dev server call.
5. **Isolation.** One executor's poison event must not block the others.

### 2.2 Open question — is a failed delivery visible to the caller?

**Proposed: no.** Dispatch is post-commit and at-least-once by construction; a user whose work
order was created should not see an error because Fortnox was down. It belongs in the admin
log and a per-connection health surface (§3.7), not in the operation's result.

The cost is honest and worth naming: "it worked" becomes "it was accepted", and the user learns
about failure through a health view rather than a thrown error. That is the correct trade for
an outbox, and it is the trade the outbox was already making silently — just without anywhere
to look.

---

## 3. Connections — the store

### 3.1 What a connection is

One tenant's authorization to act against one external provider.

```
connection        id, tenant_id, VERTICAL, provider ('scrive'|'fortnox'|…), label,
                  status, external_account_ref, scopes, created_by, created_at,
                  expires_at, last_ok_at, last_error, last_error_at, revoked_at
                  UNIQUE (tenant_id, vertical, provider) WHERE revoked_at IS NULL
connection_secret connection_id, key_id, ciphertext — never in the same read path
```

Split deliberately: **metadata is readable, secret material is not.** Listing connections for
a console, checking health, and resolving "does this tenant have Scrive?" must not touch
ciphertext.

### 3.1.1 Keyed on (tenant, app, provider) — not on tenant alone

An earlier draft keyed on `tenant_id` alone, which would have made one connection visible to
**every app deployment serving that tenant**. That is wrong on three counts:

- **D-30 makes an app a blast-radius boundary.** One deployment per app exists so a
  problem in one does not reach another; a shared credential punches straight through it.
- **D-33 makes app builders third parties.** Apps are built and hosted by different
  companies. Tenant-wide credentials would let vendor A's host code act against a provider
  that vendor B connected. Module code still cannot read a credential — but the connector is
  host code in that app's own deployment, so the boundary would be doing no work.
- **It is not how the provider issues credentials anyway.** Scrive is OAuth2 with registered
  clients: two vendors acting for one tenant each register their own client and hold their own
  tokens. A single shared row is a shape we would be inventing, not one that exists.

`vertical` is already first-class — `scopes.vertical` is a real column, `RouteTarget` carries
`verticalSlug`, and the admin log has a `vertical` target — so a connector resolves it from the
scope the event came from. No new plumbing.

**Cross-app sharing is therefore an explicit grant, if a real case ever appears.**
Additive, auditable, revocable, and fails closed meanwhile. Building the sharing machinery now
would be designing ahead of the second consumer, which is exactly what D-27 forbids.

The honest cost: a tenant running two Substrat apps connects Scrive twice. Given they
would hold two OAuth clients regardless, that is the true shape rather than a tax.

#### 3.1.1.1 …and the account is a fourth leg of the key

Live-uniqueness is per **(tenant, app, provider, account)**, where the account leg is
`COALESCE(external_account_ref, '')`. A provider that never sets an account ref keeps the
original singleton semantics — all its NULLs collide — but a multi-namespace provider holds
one live connection *per external account*. The motivating case is GitHub for git-import
(the shape Vercel calls "Git namespaces"): one team connects two GitHub orgs, each App
installation is its own connection, and the dashboard selects among them by account login.
`openConnection` grew an optional `externalAccountRef` selector to match; omitted with
several accounts live, it **throws** rather than picking one arbitrarily — acting against
the wrong tenant account is worse than failing.

### 3.2 It lives in the directory, not the scope

> **Target architecture — the target moves this.** A tenant's connections, their sealed secrets and
> their connector state move with the tenant to its own directory object
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)). They still do not
> live in a scope, for the reasons given here.

Three reasons, in order of force:

- A connection is **tenant-wide**, and a scope database is not. One Scrive account serves every
  scope a tenant has.
- **Module code must never read it.** K-8 and boundary-lint R3 exist precisely so an app
  cannot reach credentials; putting them in `ctx.sql`'s reach would undo that with a
  `SELECT`.
- The executor already holds `HostAdmin`, which is directory-side
  ([scope-host.ts:138](../../packages/kernel/src/scope-host.ts): *"It receives `HostAdmin`, not
  `ctx`: it acts with platform authority, which is precisely what module code must never
  hold"*).

### 3.3 Secrets — a new adapter surface

> **Target architecture — the target adds to this.** A credential is bound to the host its
> connector declares, and is injected by the platform's outbound worker so that connector code can
> use it and never read it
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)).

**There is no encryption primitive in this codebase.** Every `crypto.subtle` call today is a
one-way digest. Every secret is a plaintext Worker binding compared in constant time
([wire-auth.ts](../../packages/contracts/src/wire-auth.ts)). Nothing is per-tenant,
rotatable, or encrypted at rest.

D-18 classifies the KMS as an **adapter**, so:

```ts
/** Bucket 2. Seals per-tenant credentials; the kernel never sees plaintext at rest. */
export interface SecretBox {
  /** Returns the sealed blob plus the key id that sealed it (rotation). */
  seal(plaintext: string): Promise<{ keyId: string; sealed: string }>;
  open(input: { keyId: string; sealed: string }): Promise<string>;
}
```

- **dev / self-host** — AES-GCM via Web Crypto, key from env. Fail closed if unset. The rule is
  already written down at [wire-auth.ts](../../packages/contracts/src/wire-auth.ts):
  *"An unset secret is a failure, not a bypass."* The router secret has done the same since
  #966: with no secret configured, [`readRoutedNode`](../../packages/vertical-host/src/routed-node.ts)
  refuses an assertion unless the worker opts into `allowUnsigned` for local dev. Better Auth,
  by contrast, ships a hardcoded fallback
  ([staff-auth.ts:32](../../apps/control-plane/src/staff-auth.ts)), which is not a precedent to
  copy here.
- **hosted** — Cloudflare Secrets Store binding, or an external KMS behind the same interface.

Plaintext credentials must never be written to the directory, and **never** returned by any
`HostAdmin` read. Only the connector runtime gets an opened handle, for the duration of one
call.

### 3.4 The audit log will leak credentials unless we stop it

Two concrete hazards, both load-bearing:

1. **`_substrat_admin_log.before`/`after` are arbitrary JSON**
   ([control-plane-do.ts:309](../../packages/adapter-cloudflare/src/control-plane-do.ts)) and
   `recordAdmin` writes the admin payload
   ([host.ts:1242](../../packages/adapter-cloudflare/src/host.ts)). A naive
   `createConnection(actor, {…, refreshToken})` puts an OAuth refresh token into an
   **append-only** log in cleartext. Connection mutations must log metadata only — provider,
   label, scopes, actor — and never the secret, by construction rather than by care.
2. **`adminAction` is a closed enum**
   ([contracts/control-plane.ts:19-48](../../packages/contracts/src/control-plane.ts)) and
   `auditLog` parses **every row** through it
   ([host.ts:1212](../../packages/adapter-cloudflare/src/host.ts)). An unrecognised action does
   not degrade — it fails the read of the whole log. New members are mandatory, not optional.

### 3.5 The actor problem — the real fork

Every `HostAdmin` method takes a `PlatformActorId`. For connections that is wrong in exactly
the way D-31 already diagnosed for membership:

> a tenant admin is a `PrincipalId` and cannot act as itself, so routing those methods would
> launder every self-serve membership change through a platform actor

Connecting a Scrive account is a **tenant admin's** act, not platform staff's. Three options:

| | Shape | Cost |
|---|---|---|
| **A** | `HostAdmin` only, `PlatformActorId` | ships fastest; inherits the known defect; no self-service, ever, without redoing it |
| **B** | In-scope capability, like D-31 proposes for membership — module asks, executor effects | consistent with where membership is going; needs the same kernel seam membership needs |
| **C** | A third actor brand (`TenantAdminActorId`) | solves it narrowly; adds a third actor concept before anyone asked for one |

**Settled (2026-07-23): B.** The authority to connect a provider **originates in-scope**, from a
tenant admin's permission-checked act — never a `PlatformActorId` conjured in a request handler.
The earlier "A now" deferral is retired: the console flow that A warned would "freeze the wrong
answer" is exactly the flow we are about to build (GitHub connect), so the question had to be
answered before it, not after.

B is far cheaper than the fork implied, because **the executor seam it needs already exists**:
`ScopeHost.registerExecutor(id, eventType, handler)` (scope-host.ts) — out-of-band host code that
effects, with `HostAdmin` authority, what a module asked for inside a scope; delivered
at-least-once from the outbox and stamped `causedBy` the causing event, so the authorizing
principal and the privileged write join in the trail. It is implemented in both adapters,
covered by the contract suite, and was used in anger by the racket-club demo (a
`member-adder` reacting to `member.add-requested`; the demo was removed 2026-09, so the
contract suite is its only in-repo executor now). Membership's own dashboard path still launders through `STAFF` inline
instead of using this seam — that is the **parallel cleanup** this decision commits to, so the two
converge as §3.5 always intended.

#### 3.5.1 The secret wrinkle — why connections use a signed-state callback, not the outbox executor

Membership carries no secret; an OAuth connection does, and **the credential must never traverse
the outbox** — the same law as §3.4 (the audit log) and the invites module hashing identifiers so
"no outbox executor could recover an address." A raw token in an event payload written to the
append-only spine is precisely what the platform forbids. So the plain rally shape (event carries
everything → executor effects) does not transfer. Two independent facts steer the effect mechanism:
the secret cannot ride the outbox, and an OAuth connect is a **synchronous one-shot**, not a
durably-retried post-commit effect (its "retry" is the user clicking Connect again). The outbox
executor exists for the opposite case; forcing it here would add a staging store and a retry loop
a synchronous flow does not want.

The shape, therefore — same **essence** as membership (authority in-scope, effect with platform
authority, attribution preserved), different **mechanism**:

- **Authorization is in-scope.** A tenant admin invokes an in-scope op `beginConnection(provider,
  vertical)` whose first line is `assertAllowed(await ctx.check(<manage-integrations>))`. It mints a
  **signed state token** binding `{ tenant, vertical, provider, principal, nonce, exp }`. *This* is
  the attributed, permission-checked act.
- **The effect is host-side, gated on that proof.** The provider redirects to the worker's OAuth
  callback with the state; the callback verifies the signature (proving the act was authorized
  in-scope by that principal), exchanges the code for a token, seals it via `SecretBox`, and effects
  `createConnection` **stamped with the principal from the state** — not with whatever actor the
  handler happens to hold.

`createConnection`'s signature is left as-is for now (it takes a `PlatformActorId`, which the
callback legitimately holds); B is satisfied by *where the authority comes from and how it is
attributed*, not by retyping the store. A later `TenantAdminActorId` (option C) can still slot in
without touching the store, the sealing, or the audit shape — the one thing §3.5 always promised
would stay stable.

#### 3.5.2 The connection relay — pasted credentials from the app's own UI

The signed-state callback (§3.5.1) covers OAuth authorization-code providers, where the
credential is minted host-side. It does not cover the other common case: the tenant admin
**holds** the credential — a Scrive OAuth1 four-part, a Fortnox API key — and the natural
place to paste it is the app's own Administration screen, not a console staff can see and
the tenant cannot. For a hosted CP-less app (apps are sandbox-clean; only the
dashboard is privileged) that screen has no path to the connection store at all.

**The route is retired** (K-58 step 7). `POST /internal/connections/upsert` answers 410 and stores
nothing, whoever calls: a person types the credential into the platform's own form (*A pasted
credential is typed into a form the platform owns*, below), which runs the same core. What the core
does is described here as it was built for the relay; the routes that did the rest of an app's
connection work are retired with it, and each bullet says what replaced it.

The mechanism was `POST /internal/connections/upsert` on the control plane, mirroring the email
relay (#303) — same secret, same trust derivation, same one uniform posture:

- **Authorization is in-scope**, exactly as B demands: the app's operation opens with
  `assertAllowed(await ctx.check(<manage-integrations>))`, emits a textless fat event, and
  returns the credential as a harness-side *effect* (stripped from the response) — the same
  shape `user/set-password` and the support-mail effect established. No scope row, event, or
  intent payload ever holds the plaintext.
- **The effect is host-side, gated on the platform secret.** The harness POSTs
  `{tenantId, scopeId, provider, label?, externalAccountRef?, scopes?, expiresAt?, secret,
  grants?, createdBy}` with the injected `PLATFORM_SECRET`. That shared secret only proves "a
  platform script is calling" — the relay re-derives WHICH app from its own scope record
  for `(tenantId, scopeId)`. The `(tenantId, scopeId)` itself is the caller's claim unless the
  call arrives through the control plane's `RelayGateway` entrypoint, which the egress worker
  forwards relay calls into with the caller the router dispatched: a proven caller naming any
  scope but its own is refused. A call that cannot carry a caller (one made from inside a Durable
  Object, or while serving a dispatch the router did not make) is unproven, and every route an app
  still calls refuses it, except the drain prompt's (`/internal/drain-scope`), which checks its
  caller only when `RELAY_REQUIRE_CALLER` names it. The setting is judged on the route that
  matched. A name no route answers to is warned about, and the names beside it still hold.
- **A read on the worker's own request path needs no credential** (K-58 step 6, #3374
  decision (d)(2)). The binding list, the poll-now, the checkout, the connect-link list and
  reading the mail-in address are opened by the caller `RelayGateway` proved, and by nothing else
  (K-58 step 7): the proof is the dispatch, which the deployment does not hold, and the shared
  credential does not stand in for it. So a call from inside a Durable Object is refused, and so is
  one from a version whose egress predates the gateway. A source file's read link, process task and
  upload step are held the same way. Every write (this upsert, bind, unbind, the connect-link mint
  and revoke, the mail-in request, rotate and revoke) is retired: its route answers 410, naming what
  an operation writes instead, and writes a `relay-refused` log line with the reason `retired` for
  an app that still calls it.
- **A write with no credential in it is asked for by writing** (decision (d)(1)). Bind, unbind,
  a scope's revoke of its own connection (#4828), the connect-link revoke and the mail-in request,
  rotate and revoke are platform intents an operation writes after its own check
  (`requestConnectionBind`, `requestConnectionUnbind`, `requestConnectionRevoke`,
  `requestConnectLinkRevoke`, `requestMailInAddressChange`). The drain runs the same core as the
  route, for the scope it read the row from and the principal the kernel stamped on it, and writes
  the outcome back as an event (platform-intents.md §3f). This upsert has another replacement, the
  next bullet: it carried the credential itself, which may not rest in a scope's journal.
- **A pasted credential is typed into a form the platform owns** (decision (b), the write-only
  door of broker RFC §8, #3476). An operation writes a `connect-credential` intent
  (`requestConnectCredential`) naming the provider and, for a provider the platform runs, the
  fields; its worker sends the browser to `/connect-credential/…` (`connectCredentialUrl`). The
  page reads the request out of the scope, renders the form, and hands what the person types to
  this upsert's own core with the scope proven, then writes back `connection.credential-stored` or
  `connection.credential-refused` (platform-intents.md §3h). The value is never in the scope. The
  form is paired with the browser that opened it by a per-request cookie and refuses another
  origin. Always on since its switch was removed (#3374). A version rebuilt onto the form no longer
  names the upsert's path, so its bundle stops counting in the `connection-relay` up-call family.
- **A mailed connect link is minted and mailed by the platform** (decision (b)). Its URL is a
  bearer capability, so no answer may carry it into the scope. An operation writes a
  `connect-link-send` intent (`requestConnectLink`) naming whom to mail and what to say; the
  drain mints the link with the relay's core, mails it through the platform's sender, and writes
  back `connect-link.sent` with the link's id (platform-intents.md §3g, §3.5.4 below). Always on
  since its switch was removed (#3374); the mint relay is retired.
- **Upsert keyed (tenant, app, provider, externalAccountRef).** No live connection →
  `createConnection` under a fresh id; one live → `updateConnectionSecret` in place —
  rotation preserves the connection id, and with it every `grantToConnection` tuple. The
  relay is how the tenant rotates a credential without a support ticket. Where the account leg
  comes from depends on the provider: a field of the credential that names it (Fortnox's
  DatabaseNumber, the dashboard door's `accountRefField`), or the account the provider's probe
  names for a credential that holds none (Stripe, #3211 — see *The account a probe names* below).
- **A scope can own its connection** (#2732), for an app whose spaces each connect one folder
  of a file source.
  - **The store.** The owner is part of the live key (`_substrat_connections.owner_scope_id`, in the
    directory's unique index), so two scopes of one app each hold, and rotate, their own
    connection to one account.
  - **How a scope gets one.** The upsert takes `owner: 'scope'` (default `tenant`, and the
    dashboard's door always makes a tenant one). It is accepted only when all three hold:
    - the call comes from the app's worker for the scope it names;
    - the scope's running version declares an `on-request` landing for the provider;
    - the provider's connector opens a scope's own connection: a namespaced provider, or a
      registration marked `scopeOwned`: Fortnox, WooCommerce, Shopify and iCal. WooCommerce was the
      first (#3201): an app whose scopes are each a store with its own shop connects each shop as that
      store's, so no store is delivered another store's customers. Fortnox followed (#3410), for stores
      that each keep their own books; its credential comes from a consent round, so a scope gets its own
      through a consent round instead (§3.5.3, *A scope's own round*).
  - **Binding.** A `connection-bind` intent (`requestConnectionBind`) binds a connection to that scope alone: the scope's own, or, for an install, a live
    connection of the tenant's whose share list names the scope
    ([D-99](../decisions/D-099-a-tenant-s-connection-may-be-used-by-the-scopes-its-holder-names-and-by-no-other.md)).
    It is for an `on-request` landing only. An `every-install` one is bound by the connector pass, in
    every install, so an app that stores a tenant connection for one makes no bind call. The landing's
    operation and key come from that declaration and the options from the scope, validated by the
    connector's bind. It grants the key on that scope, in the connector pass's order, and settles with
    `{ connectionId, scopeId, options, boundAt }`.
  - **Unbinding.** A `connection-unbind` intent (`requestConnectionUnbind`) takes back the key the binding records (`revokeFromConnection`, below) and drops
    the binding; the connection's standing grants stay. It needs only that the scope owns the
    connection or is on its share list, so a version that has since dropped the landing or changed its
    key still lets the scope unbind. What the scope landed stays, and binding again
    resumes. A second unbind answers the same.
  - **Taking one app off the tenant's connection.** `DELETE /tenants/:t/connections/:id/bindings/:s`
    is the tenant's half of the unbind: for a connection bound to more apps than it belongs in, where
    disconnecting would end it for all of them. It takes back the key the binding records and drops
    the binding, in the unbind's order, and audits both with the person who asked; the connection, its
    credential and its other bindings stay. It is tenant-callable as disconnecting is, and the
    dashboard gates both on `dashboard:manage-integrations`. It is refused (409) for a scope's own
    connection, and while the app's running version declares the landing for every install, since the
    next pass would bind it again.
  - **Rules for both.**
    - The drain reads each from the scope's own journal, so the scope is not the app's claim.
    - Any connection but the scope's own, or one shared with it, answers as an unknown one (404).
      The scope that stored a tenant connection is on no share list until the person who connected it
      names it.
    - Bind refuses a landing that is not `on-request` (409) and options the connector refuses
      (422); a refused bind leaves no key and no binding behind.
    - An app whose vertical-host predates the revoke cannot be unbound yet (503).
  - **What else sees it.** A scope-owned connection is never landed by the connector pass and is not
    projected as a sealing key. It is opened only by naming its owner (`openConnection`'s
    `ownerScopeId`). An app connector's routed event is handed its scope's own connection when
    that connection is bound on the scope, else the tenant's, never another scope's. A first-party
    connector that is `scopeOwned` records the owner on each binding and names it on every open, and
    refuses a binding of a scope's own connection to any other scope (WooCommerce, #3201; Fortnox,
    #3410).
  - **Inspection and the dashboard** (#3201). The tenant's `/verify` and `/credential` routes answer
    for a scope's own connection only when its provider's inspector says it opens one
    (`ConnectionInspector.scopeOwned`, set from the registration); otherwise it reads as absent, as
    before. An app's Integrations tab lists the tenant's connections and that app's own, marked as
    its own, and never a sibling app's own: listing, inspecting and disconnecting all go through the
    same filter. Disconnecting a scope's own connection revokes it, which ends that scope's sync and
    no other's.
- **One key back, on one scope** (#2732). `revokeFromConnection` is `grantToConnection`'s inverse
  for a connection that stays live, the half an unbind needs. It removes the scope's
  `connection:<id>` tuple first: in the scope's own store, or, hosted, through the deployment
  serving the scope (`/internal/connector-revoke`). Then it tombstones the directory record (K-21),
  so the additive provision/reconcile never delivers it again, and writes the admin row only if
  something changed. A deployment whose vertical-host predates the revoke route cannot take it:
  the call refuses with `ConnectorRevokeUnsupported` and changes nothing, so such an app cannot
  be unbound until it upgrades. `ConnectionInspector.unbindScope` is the binding's half.
- **A key on one entity of the scope** (#4857). `grantToConnection` takes an optional `entity`, so
  the landing key is held on one entity (and what the scope's entity graph puts under it) rather
  than the whole scope. The entity's existence is not checked. The directory records such a grant in
  `_substrat_connection_entity_grants`, a table of its own, never in `_substrat_connection_grants`:
  code from before the entity reads that table alone and delivers every live row there as a
  scope-wide grant, so a narrowed row in it would widen on a rollback. A (connection, permission,
  scope) is live in at most one of the two tables. A revoke by code from before the entity (a rolled-back
  control plane) finds no record in the table it reads and changes nothing: the key stays live on
  its one entity, never wider, until a revoke by current code takes it back. The reconcile delivers the narrowed grants apart
  (`connectionEntityGrants`); a deployment whose vertical-host predates them drops them, so the
  grant itself fails closed through `/internal/connector-entity-grant`, which such a deployment
  answers 404. When the list is delivered, the scope's connection keys on entities converge on it:
  one no record holds (a restore by older code, a revoke it never saw) is taken off. A bind on one
  entity is the same intent with an `entity`, and runs a core of its own; the scope-wide core refuses a
  request naming an entity rather than dropping it. The preflights before a bind, a sweep or a write-back ask
  for the key on the whole scope and do not count one held on an entity.
- **Attribution is the tenant principal's** (§3.5.1's law, both sides): `createdBy` lands on
  the connection row at create, and in the audit metadata as `rotatedBy` at rotate
  (`updateConnectionSecret` grew an additive `opts.rotatedBy`). The relay effects under a
  dedicated `CONNECTION_RELAY_ACTOR`, so the admin log distinguishes a relayed tenant act
  from staff.
- **Grants ride along**: `grants: PermissionKey[]` is applied via `grantToConnection` on the
  calling scope on every upsert (tuples are idempotent), so a re-connect heals a missing
  grant. The store's own guards pin every grant inside the connection's (tenant, app) —
  the relay adds no authority an app did not already have over its own scopes.

Why a relay and not a platform-request intent: an intent's payload is a row in the scope's
`_substrat_platform_requests` spine — a plaintext credential in every export, backup, and PITR
window, precisely what §3.4 forbids the audit log for. The relay keeps the plaintext alive for
the length of one harness call, then it exists only sealed.

Deliberately **not** gated on a staff-set capability (unlike the email relay's `emailSender`):
the email relay spends the *platform's* credential on the caller's behalf; this relay stores
the *tenant's own* credential for the caller's own app, and its blast radius is already
pinned by the scope-record derivation and the store's grant guards. If provider/grant
allowlists ever prove necessary, the `package.json substrat` declaration + staff capability
shape is the known pattern to add.

### 3.5.2 What a connection may do, and why there is no button for it (#726)

A connection's grants were, for a long time, the one authority in this model that could
only be *written* from where an app sits. The permission surface is diffed at promote,
role tuples are readable from the scope, entitlements and identity links are projected and
read back locally — and the grants behind the one actor that is not a person were readable
only with staff access to the control plane. That blind spot cost a live tenant months of
silently failing sealed-copy landings, found by a human reading a diff on an unrelated PR
(#716). Three things closed it, and one deliberate absence keeps it closed.

**The read.** `connectionGrantsInScope` (and `conn.grants()` inside a dispatch) answers
from the scope's own delivered tuples — the rows the checker itself walks, both stores,
because a scope check consults both. The directory's view is a different fact and stays on
`HostAdmin`; a caller asking "will this be refused *here*" wants the enforced one. A
read-back that could disagree with enforcement would be worse than none, since it is the
read an operator would believe.

**The per-dispatch capability.** The check site is entity-aware and the grant site is not
— `connectionGrant.node` has no entity leg — so a connector's inherently per-dispatch read
could only be modelled as a standing scope-wide grant. It no longer is: a connector
dispatch may open the attachments of the entity the delivered event names, and no others.
The entity is derived from the deployment's own kernel-stamped spine row, so what crosses
the `/internal` seam is the *name* of a delivery rather than a claim about what the
platform may reach. There is no fallback to a grant on mismatch, and none on an
unresolvable delivery: "we could not resolve it, so check the grant instead" is how a
narrowing becomes a no-op.

**The declaration.** A connector exports the standing grants its RETURN path needs — the
path that runs top-level, with no delivered event behind it, and therefore genuinely
requires standing authority. `pnpm lint:connector-grants` fails when the dashboard's
provider catalog cannot carry one, so a requirement no door can grant is a red in CI
rather than a dispatch that dead-letters months later.

**The repair, and the button that is deliberately not it.** Every reconcile now heals a
connection toward its connector's declaration before gathering
(`reconcileConnectionGrants`): a declared key the connection does not hold is granted
tenant-wide, so the operator's existing lever — the idempotent re-provision — repairs a
missing capability, and a connector that declares a new one delivers it on the next
reconcile. No credential is anywhere in that path.

That is not the same thing as a grant-only write route, and the difference is the whole
reason this one is legitimate. A button would let a person add an arbitrary permission to a
connection from a console: an authority decision, taken by someone, with no tenant
principal behind it — precisely the laundering §3.5.1 forbids. This decides nothing. It
materializes a requirement the connector declared in code, exactly as a module's declared
schedules are projected as `system:<moduleId>` grants at provisioning. No one chose it, so
there is no act to attribute and `grantedBy` being the platform actor is honest rather than
a stand-in for a person. What a connection may do still follows from a declaration that
lands in a diff; it simply no longer needs a credential to deliver.

**A floor, never a ceiling.** Declared keys are granted; nothing is ever revoked. A
connection may legitimately hold more than its connector declares — a second connector on
the same provider, a key granted for a path not modelled here — and a reconcile that pruned
to the declaration would revoke authority nobody asked it to touch, on every tenant at once
the day a declaration shrinks. `lint:connector-grants` checks the same floor against the
dashboard's catalog, so the two cannot drift apart in the direction that matters.

The consequence worth stating: a key that stops being declared is not cleaned up. Removing
one is still a deliberate revoke, and `protocol:read` — no longer needed by anything after
the per-dispatch capability — stays on connections that were granted it. Harmless, and
visible in the read-back, which is the trade this makes on purpose.

#### 3.5.3 The connect-url relay — a consent round started from the app

> **Target architecture — the target replaces this.** An app's calls up to the control plane give
> way to its outbox ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)). The round below
> is asked for by writing, as *Asked for by writing* at the end of this section describes.

§3.5.2 covers the provider whose credential the tenant admin already **holds**. It cannot
cover the provider that mints one only at the end of a browser consent round, and the gap
is not academic: the client credentials for that round are the platform's, and the
`redirect_uri` is a single string registered once with the provider. An app cannot run
it. §3.5.1's connect link cannot cover it either — minting one takes a dashboard session.

The case that forces it is a **bookkeeping bureau**. It connects a new client company most
weeks; Fortnox consent is per company with no bulk grant, so that is one round each. The
people doing the work sit in the app, have no dashboard account, and have no reason to
be given one. Today the only path is a Substrat administrator minting a link by hand and
passing it along — which works, and does not survive two hundred clients.

The division, and it is the same one §3.5 has drawn twice already — **authority in-scope,
effect host-side**:

- **The app's operation is the authorizing act.** `assertAllowed(await
  ctx.check(<manage-integrations>))`, then it returns which provider and (optionally) which
  of its own rows this is for. No URL is minted in module code, which has no `fetch` and
  should not acquire one.
- **The harness POSTed `/internal/connections/connect-url`**, retired with K-58 step 7 (*Asked for by
  writing*, below, replaced it) — same platform-secret gate,
  same trust derivation, same one uniform posture as the email and credential relays. The
  control plane re-derives the app from its own scope record, checks the return URL
  against the hostname map, signs a state, and answers with a URL.
- **The app redirects its user there and is done.** Consent, exchange, sealing and the
  upsert all happen on the platform origin that owns the registered `redirect_uri`. The
  connection is stamped `createdBy` the principal from the state, so the trail leads back to
  that `ctx.check` rather than to a platform actor.

**What crosses the seam is a link, not an authority.** The app never learns the
provider client id, the consent code, or the token, and holds nothing new when the round is
over. That is the property that makes this safe to expose to third-party app builders
(D-33) where handing over the platform's provider credentials never would be.

**No link row, and that is a difference in kind rather than a shortcut.** §3.5.1's connect
link is minted, mailed, and opened days later by someone else, so it needs a row: single-use,
revocable, dead when the minting admin loses access. An app-started round is clicked
in-session by the person who just pressed the button. Its expiry is minutes, and a replay
re-consents the **same company**, which the account leg of the connection key (§3.1.1.1)
turns into a rotation in place rather than a duplicate — so the harm the row guarded against
does not arise. The consent code is single-use at the provider regardless. Both rounds meet
at one callback, which asks the row about liveness only when there is a row. (An app
that needs to MAIL a round to someone else is the other case again, and gets a row — §3.5.4.)

**The two states are separate MAC families.** The link's key is HKDF from the dashboard's
`SESSION_SECRET`; the platform round's is HKDF from `CONNECT_STATE_KEY`, a key of its own held
by the control plane and the dashboard alone, under its own purpose label (`signConnectState`,
in `control-plane-api` — two workers hold the halves, so it must not be written twice). A token
verifies under at most one, and neither key can sign for the other.

**The return URL is checked against the hostname map**, and must be. The round lands on the
platform's consent origin first — the origin the dashboard's session cookie lives on — so an
unvalidated `returnUrl` is an open redirect there. K-26's map is the right authority: "a
hostname bound to this scope" and "a hostname this scope answers on" are the same sentence.
Refusals return the same way, as a stable `?error=` slug: a bureau's staff must not be
stranded on a platform page whose only advice is to contact an administrator they do not have.

**A scope's own round** (#3410). An app whose scopes each keep their own books in their own
company asks for the round as the scope's own: `owner: 'scope'` on the request
(`requestConnect(ctx, { …, owner: 'scope' })`). Without it the round ends in the tenant's connection,
which an `every-install` landing binds to every scope of the tenant, so every store would land every
store's books.

- **At mint**, the request is held to the upsert relay's three conditions for a scope's own
  connection (§3.5.2): a proven caller, a provider whose connector opens a scope's own connection
  (`scopeOwned`), and an `on-request` landing in the scope's running version. The state records
  `owner: 'scope'`. A mailed link (§3.5.4) never carries it: a link is the tenant's.
- **At the callback**, the dashboard does not use the tenant's upsert route, which is always the
  tenant's. It relays the state as it arrived to `POST /tenants/:t/connections/consented`. The
  control plane verifies its own signature again and takes the scope, provider and principal from
  the claim, so the worker holding the callback relays the proof rather than supplying it. The store
  judges the three conditions again against the scope as it stands.
- **The round binds** the connection to that scope alone through its `on-request` landing, because
  the app never learns the connection's id to ask for the bind itself. The
  store and the bind are two steps: a bind refused after the store leaves the connection stored and
  unbound, and the round returns `?error=bind_failed`. After a passing refusal, the next round for
  the same company from the same scope rotates that connection (the owner is part of the key) and
  binds it. When the running version no longer declares the `on-request` landing, the next round is
  refused at mint as well, so the landing has to be restored and promoted before a retry can bind. The same company
  consented from another scope becomes that scope's own connection.

**Asked for by writing** (#3374, K-58 step 6, decision (b) of 2026-11-30). The relay above was a call
up with the shared platform credential, which an app stops holding at K-58 step 7. The same round
is asked for without it:

- **The operation writes the request.** After its own `ctx.check`, it calls `requestConnect(ctx, {
  provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` (`@substrat-run/kernel`), which writes a
  `connect-provider` platform intent in the operation's transaction and returns its id.
- **The worker redirects to the platform's page for it**, `GET {CONTROL_PLANE_URL}/connect-request/
  :tenantId/:scopeId/:requestId` (`connectRequestUrl`), and is done. No call, no credential.
- **The page mints the round** (`redeemConnectRequest`, `control-plane-api`). It reads the scope's
  pending intents over the drain's own path into the scope's deployment, finds the request by id and
  kind in that scope only, and holds it to the relay's checks through the one function both doors run
  (`mintConnectRound`): the consent origin and the connect-state key are configured, the provider has
  a platform round, the scope is the primary install, a scope's own round meets the three conditions
  of §3.5.2, and the return URL is bound to the scope. Then it spends the request and redirects to the
  consent origin with a state it signs itself. The callback, the exchange and the store are §3.5.3's,
  unchanged.

What the page holds, and why:

| Property | How |
|---|---|
| The principal is the one whose check passed | It is the kernel's `requestedBy` stamp on the intent, never a value a harness passes. A requester that is not a principal (a schedule, a consumer, a connector), or one under impersonation (K-42), starts no round. |
| Bound to its tenant and scope | The request is looked up only in the scope the path names, and the directory read is keyed on the tenant too. A URL naming another scope or tenant finds nothing, and spends nothing. |
| Single-use | Redeeming settles the intent `done` with a compare-and-set on `pending` and a random nonce in `result`, then reads the row back. Only the visit whose nonce the row holds is redirected, so of two racing visits exactly one starts the round. A refresh or a replay finds no pending request. The signed state is never written to the row. |
| Short-lived | `ttlSeconds`, at most 900, counts from the operation that wrote the request, and the state's `exp` is that same instant: redeeming late buys no time. Once the state is minted it is the relay's in-session state, with the relay's properties (a replay re-consents the same company, the consent code is single-use at the provider). |
| No open redirect | The page sends a browser to two places only: the consent origin (a deployment var) at the provider's start path, and the request's `returnUrl` after the hostname map vouched for it. A refusal returns there with `?error=` (`connect_unknown`, `connect_expired`, `connect_refused`, `connect_unavailable` or `connect_interrupted`) only when that check passed; otherwise the page renders fixed copy that echoes nothing. Answers are `no-store` and `no-referrer`. |
| Nothing spent on a platform fault | When the deployment cannot run a round (no consent origin or key, the scope's deployment unreachable), the request stays pending and redeemable (`connect_unavailable`). A failure from the settle on may come after the request was spent, so it is answered `connect_interrupted`, which sends the person back to press Connect again. Every other refusal spends it. |

The drain never redeems a request: its `connect-provider` handler leaves a fresh one pending
(`deferred`, no attempt counted) however often the scope is drained, and settles one past its expiry
`failed` as `expected`, which frees its pending-intent slot without an ops-failure row. A request
holds one of the scope's 32 slots until it is redeemed, or until the first platform drain after its
`ttlSeconds` elapses.

The relay is retired: a version built with `requestConnectUrl`, which `@substrat-run/vertical-host` no
longer exports, is answered 410 and starts no round. The mailed link (§3.5.4) is asked for by
writing too, and revoked so (`requestConnectLink`, `requestConnectLinkRevoke`, platform-intents.md §3f
and §3g).

**What is deliberately still absent.** The app cannot list its tenant's connections —
it learns a landing from the return, and thereafter from the connector's own delivered
payload (Fortnox's carries the `connectionId` and the organisation number). A read-back for
"197 of 200 connected" is a separate question, and the §3.5 posture for it is a metadata-only
read, never one that touches ciphertext.

#### 3.5.4 The connect-link relay — a mailed round, held as a row

§3.5.3 serves the bureau's own staff. It does not serve the other half of the same job: the
person who must **approve** at Fortnox is the client company's administrator, not the
bureau. The bureau mails them a link, and they open it days later, from an inbox, with no
account on the bureau's app or on Substrat. §3.5.3 said an app-started round has no
row because it is clicked in-session within minutes. A mailed link is clicked by someone
else, days later, and that undoes each reason the row was unnecessary:

- **It must be single-use.** A link forwarded once too often, or opened by a client who
  administers two Fortnox companies, would otherwise connect a second company on a round
  meant for one. The account leg of the key (§3.1.1.1) prevents a duplicate of the *same*
  company; it does nothing about a *different* one.
- **It must be revocable.** A bureau that mailed the wrong client, or lost the engagement,
  has to be able to kill a link before it is opened. A signature cannot be withdrawn.
- **It must expire on a scale of days, not minutes,** which is exactly the window over which
  the first two matter.

So the link is a row, `_substrat_connect_links`, held by the platform in the directory
beside the connections it leads to — not in the app, which never sees the callback and
so cannot enforce single-use on it, and not in the dashboard's scope, which belongs to the
tenant's dashboard rather than to the app that minted the link. The DDL is kernel-owned
(`CONNECT_LINKS_DDL`, `connect-links.ts`), and so are its statements, so the pure and hosted
adapters build and run the same thing; `connectLinkContractSuite` holds both to it. Each row
carries the tenant, the scope (half its key: another scope's link reads as absent), the
app as the directory had it at mint, the provider, a status (`outstanding` / `used` /
`revoked`), the authorizing principal, the app's opaque `subjectRef`, the return URL,
the expiry, and what the consent attached once it is spent.

An app asks for a link by writing a `connect-link-send` intent, and the platform mints it
and mails it itself, so the URL never reaches the app (#3374 (b), platform-intents.md §3g).
The relays that minted and revoked one are retired (K-58 step 7); the list stays.

The relays were `/internal/connections/connect-links` (mint → URL), `…/list` and `…/revoke`,
with the same derivation as `connect-url`, which the intents' cores keep: the app is
re-derived from the scope record, a preview or fork is refused (#2005), and a `returnUrl`
must be a hostname bound to the scope. A link lives 7 days unless asked, and at most 30.
That is a separate request shape, **not** a wider `ttlSeconds` on `connect-url`: the two
are different authorities, and widening the URL's 15-minute clamp would have handed out
week-long rounds with neither single-use nor revocation.

`…/list` and the revoke name links by id; neither browses a scope. The list requires
`linkIds` (1 to 100, the ids the app's own mints answered) and returns those that are
this tenant's and this scope's, omitting any other rather than refusing it; the app keeps
each id on its own row beside the `subjectRef` it minted for. The rule is from when the gate was
the shared credential, which proved *a platform script* and not the app whose `(tenantId, scopeId)`
it named, so a browse would have let any app that learned another tenant's two ids read that
tenant's links. The list is now opened only by the caller the egress proved, for that caller's own
scope, and still takes holding the link's id.

The signed state is the same `signConnectState` claim with one more field, `linkId`, and
an `exp` equal to the row's expiry. The dashboard treats it as a platform round that has a
row: the **landing** asks whether the row is outstanding and unexpired and spends nothing
(a mail scanner or a link preview fetching the URL must not burn it); the **callback**
consumes the row before it stores the credential — so of two racing callbacks exactly one
connects, and a revoked link never reaches the store — and restores it if the store fails,
so a platform fault costs a retry rather than a new link mailed to a client. The row is
reached through the control plane's tenant routes (`/tenants/:t/connect-links…`) with the
dashboard's tenant credential, as the callback's `upsertConnection` already is.

Where the round ends is the app's call. With a `returnUrl`, success and every refusal
return there as they do for §3.5.3, with `link=<id>` added and refusals as
`?error=link_used|link_revoked|link_expired|link_unknown`. Without one, the platform's own
pages close the round, and their copy sends the reader back to whoever sent the link — the
client's administrator has no Substrat administrator to ask. The tenant admin sees an app's
outstanding links on the dashboard's integrations card beside its own (marked
`source: 'app'`) and can revoke them there.

Every move of the row is in the admin log — mint, revoke, consume and restore — because
restore clears `used_at`, and without those rows the directory would forget a link was ever
spent. Each move commits in one directory transaction with its audit row: a consume whose
audit write failed would otherwise leave the link spent, with no connection and no record,
and its retry refused as `used`. Nothing on the row is a secret: the credential exists only after a consume, and it
lands in the connection store, never here.

### 3.6 Token refresh

> **Correction (#1690).** This section used to say *"Scrive is OAuth2: 1-hour access token,
> 30-day refresh"* and to conclude that refresh needs a driver. That described an OAuth2 design
> **no shipped connector adopted**, and it is kept here as a plain statement so nobody re-derives
> it from the old text.

What the three connectors actually hold:

| Connector | Credential | Refresh token | Horizon to record |
|---|---|---|---|
| Scrive | OAuth1 "personal access credentials" — four static parts, PLAINTEXT signature ([`connectors/scrive/src/api.ts:25-40`](../../connectors/scrive/src/api.ts)); `oauth2.scrive.com` rejects them | none | none — no expiry is reported |
| Fortnox | `client_credentials` triple; a 1-hour access token is minted on demand and cached per instance ([`connectors/fortnox/src/api.ts:30-75`](../../connectors/fortnox/src/api.ts), `:238-300`) | none — the single-use rotating refresh token belongs to the authorization-code flow this connector deliberately avoids | none. The only expiry the code computes (`:300`) is the **access** token's, which must never be stored as `Connection.expiresAt`: it would make every row warn hourly |
| Planima | one static token ([`connectors/planima/src/api.ts:26,63`](../../connectors/planima/src/api.ts)) | none | none — the provider reports no expiry |

So `Connection.expiresAt` is `null` for all three, and that is the true answer, not a gap: the
Health → Connections view (§3.7) shows "not reported" because there is nothing to report. The
`expiresAt: null` inside the connectors is a **probe stub** for a credential with no row yet; a
real row is written by the connect flows (`apps/dashboard/src/integrations.ts`,
`packages/control-plane-api/src/connection-relay.ts`), which pass `expiresAt` through when a
caller supplies one.

The early warning (`deriveExpiryWarning`, contracts) stays wired end to end for a **future OAuth2
connector** whose provider has a refresh credential with a horizon. That connector would record
the refresh credential's horizon, slid on each rotation — from the provider's token response
where it sends one — and would need the refresh **driver** §2.1 introduces, built once rather
than as a provider-specific timer.

### 3.7 Health

`last_ok_at` / `last_error` / `last_error_at` on the connection, written by the runtime. This
is where a dead-lettered delivery (§2.2) surfaces. Master plan §6 lists "per-tenant config +
health" as part of the framework; this is the minimum that makes §2.2's trade honest.

Staff read it fleet-wide at `GET /connections/health` (#1690), the console's Health → Connections
view. What the columns *mean* is one pure function, `deriveConnectionHealth` in contracts:
**erroring** when the latest outcome is an error (a tie counts as one) or the stored status is
`expired`, **never used** when there is
no outcome at all — deliberately not healthy, for §3.8's reason — **stale** once the last success is
7 days old, and **healthy** otherwise. Seven days is a stated trade-off: it fires three weeks before
a 30-day refresh credential (the OAuth2 shape §3.6 describes; no shipped connector has one) idles out, and it misreads a connection that only a monthly job uses,
which is why the response carries the window it applied. Rows are projected through an allow-list
(`toConnectionHealthEntry`) rather than spread.

A connection whose syncs keep failing also reads **erroring**, with `syncFailing` (since when, how
many, the last success on record; no reason text). The rule is the one `GET /failing-syncs` answers
with, so staff and the tenant are told by one definition: no successful sweep for 24 hours while it
was attempted. A paused or revoked connection is not listed by it. It reads the sweep record in one
statement for all connections (`listConnectorSweepStreaks`; one more per tenant whose ledger has left
the directory, eight tenants at a time). A connection that succeeded within the day costs two index
probes. One skipped on every pass (paused, held at the allowance, nothing to poll) costs its newest
row and its attempt rows, and its history is not read. Any other costs the rows the record still
holds for it. One read judges at most 500 connections; with more, the oldest 500 by id are judged and the answer says so
(`syncFailingTruncated`, and `truncated` on `GET /failing-syncs`). It runs when the view is opened or
the assistant asks, never in a scheduled pass. The contract suite holds the statement to the same
answer as the rule applied over `listSweepRuns`, on both adapters. Connector dead letters are counted per provider from
the ops-failure record, where a CP-less app's terminal `connector:<provider>` intent lands. An
in-process drain's dead letters journal only in the scope, and that count cannot see them.

The line says what happened last and nothing about a trend, so every settlement of it also
becomes one data point (#1691). Both hosts do this inside `recordConnectionUse`, after the line is
written, and hand a `ConnectorCallRecord` to their `ConnectorCallRecorder` (kernel
`connector-calls.ts`). The record is keyed by OpenTelemetry semantic-convention names, so the
Analytics Engine row, a future custom span and a future self-host OTel metric share one
vocabulary: `substrat.tenant.id`, `substrat.vertical` (the slug) and
`substrat.connection.provider`, all read off the connection row, plus OTel's own `error.type`,
`http.response.status_code` and `http.client.request.duration` (in seconds, OTel's unit).
`error.type` is absent on success and otherwise a closed enum (`4xx`, `5xx`, `other_status`,
`timeout`, `network`, `_OTHER`) derived from the status and the abort alone. No field has room
for a URL, a header, a body, a credential or an error message, and there is deliberately no
`server.address` or `url.*`. The recorder is fire-and-forget: the host never awaits it and
swallows a throw, and the Analytics Engine recorder counts the writes it drops. Self-host defaults
to a no-op recorder with the same shape. The hosted control plane binds its own dataset
(`CONNECTOR_ANALYTICS` → `substrat_connector_calls`, `…_test` on TEST), never the router's,
because the two shapes' ordinals mean different things. The ordinals, each with its OTel name
and unit, are published beside the router's in `packages/control-plane-api/src/cf-observability.ts`
and only ever grow. Staff read
the trend at `GET /connections/calls?hours=&provider=`. The read is sampling-weighted and
bucketed, answers 501 when no dataset is named, and the console charts it per provider above the
connections table.

### 3.8 Inspection: verify, and what it did (#605)

Health is the minimum, and the minimum turned out to be too little. It is one line,
last-write-wins, and it is written by whatever call happened last — so a **freshly connected
credential carries no health at all** until the first real dispatch, which for Scrive means a
legal document going to real signatories. A tenant admin pasting four OAuth1 fields had no way to
learn they had pasted one wrong.

Two reads, both provider-agnostic, both on the control plane (the only place that holds the
directory, the secret box, and sanctioned egress):

| Route | Answers |
|---|---|
| `POST /tenants/:t/connections/:id/verify` | Does the provider accept this credential, and whose account is it? |
| `GET /tenants/:t/connections/:id/activity[?live=1]` | What has this connection sent? |
| `GET …/activity?source=provider` | What does the provider's own archive hold? |
| `GET /tenants/:t/connections/:id/credential` | Which credential is loaded here? |

Four properties make them safe to have:

1. **A refusal is a result, not an error.** `200 { ok: false, error }` carries the provider's own
   message. "This feature is disabled" and "No valid access credentials were provided" send an
   operator to different places, and collapsing both into a 502 destroys the only useful signal.
2. **Verify is a POST.** It spends an authenticated call at the provider and writes health — not
   the safe, cacheable read a GET promises. It is not audited, for §3.4's reason: it is a
   connection USE, and the audit log records control-plane mutations, not outbound calls.
3. **Activity is a projection, never a raw ledger row.** The source is the connector's own
   `listConnectorState` bookkeeping, which may hold secrets — Scrive's rows carry the callback
   capability token (§4.4). The connector maps its rows into a declared shape
   (`connectionActivityEntry`), which makes redaction structural rather than something each route
   has to remember.
4. **The ledger's view and the provider's view are different facts.** `?live=1` joins current
   provider state onto our rows; the response says which it got (`live`), and a provider failure
   degrades to the ledger rather than failing the read. `?source=provider` asks the *other*
   question — list the provider's own archive, including records nobody here created — and it
   deliberately does NOT degrade: an empty list would read as "the account is empty", which is a
   lie an operator would act on. Neither view is a superset, so `source` travels in the answer.

Wiring is `connectionInspectors`, host-injected and keyed by provider — the same idiom as the
sweep's `sweepers` — so `control-plane-api` still imports no connector. An unregistered provider
**501s**: "this platform cannot verify a Fortnox key yet" is true, and an empty `200` would read
as "your Fortnox key is fine".

On the control plane those keyed maps are no longer written by hand ([#990](https://github.com/substrat-run/substrat/issues/990)).
`apps/control-plane/src/connectors.ts` holds one `ConnectorRegistration` per connector — inspector,
dispatch handler, sweeper, declared grants, callback route — and `worker.ts` derives every map from
that array. The reason is the failure mode of the old shape: of the six sites a connector had to be
added to, five are a silent no-op when missed. An unwired sweeper simply never polls, an unwired
inspector 501s as though the provider were unsupported, an undeclared grant heals nothing — so a
half-added connector looked exactly like a connector that was not there yet. Present or absent is
now a property of one array entry. The dashboard's `PROVIDERS` catalog stays separate on purpose:
it is a different worker answering a different question (the credential FORM a human fills in), and
`pnpm lint:connector-grants` is what holds the two declarations to each other.

#### A connector carries a probe (#1326)

`ConnectionInspector` leaves `probe` and `probeCandidate` optional, because it describes what a
caller may *find* — and a provider that offers no cheap authenticated read genuinely cannot be
probed. A connector on **this** platform's fleet is a different question, and the answer is that it
carries both. `apps/control-plane/src/connectors.ts` therefore types `inspector` as
`RegisteredConnectionInspector`, which is `ConnectionInspector` with those two required, so a
registration without them does not compile.

The 501 above is why. It is the honest answer to "can this platform verify a provider it does not
operate"; it is a *misleading* answer for one it does, because the person who reads it is standing
in the dashboard having just pressed **Test connection**, and what they see is "Couldn't reach the
provider" — the provider blamed for our missing wiring. `connector-planima` shipped exporting
`probePlanimaSecret` and `probePlanimaConnection`, with a dashboard door in front of them, and no
entry in `CONNECTORS` behind it: the first tenant to press the button got that 501, and the token
they had pasted was never probed, never swept and never dispatched. `pnpm lint:connector-grants`
now checks the pairing in both directions — a registration with no door, a door with no
registration — for the reason the whole array exists: every one of those failures is silent.

Where a provider truly offers nothing to probe with, the registration still carries a probe and
that probe *says so*: `{ ok: false, refused: false, error: '<provider> exposes no verification
read' }`. A stated absence a console can render beats a route that 501s, because only one of the
two distinguishes "we cannot check this" from "we have never heard of this provider".

The same change made a connector's provider base **required** rather than defaulted. The connector
used to fall back to Scrive's testbed, which is right for a developer and wrong for a deployment: a
production credential sent to the testbed comes back 401, indistinguishable from a mistyped key, and
that is exactly how production called the testbed for weeks ([#610](https://github.com/substrat-run/substrat/issues/610)).
Unset now throws, naming the variable, inside the call rather than at wiring time — so one
connector's missing config fails that connector's dispatch and not the whole drain pass.

#### 3.8.1 Who refused, recorded rather than assumed (#841)

A dispatch crosses two authorities. On the way to the bytes the connector calls back into the
**app** — opening the bound attachment, invoking the return-path operation — and that call is
checked against the connection's grants. Only once those pass does anything reach the provider.

Both ends refuse by throwing, and for a long time both landed in the same `lastError` string with
nothing recording which was which. The drain asked `isTerminalProviderError`, which reads a bare
numeric `status` — and every `SubstratError` carries one from the problem catalog. So a
`permission denied: protocol:read` raised *inside the app* answered yes, and the delivery was
journaled as **"a client error the provider will refuse identically on retry"** for a request the
provider never received. The integration drawer then captioned it *"what Scrive said, in full"*.
An operator read that, went to audit their Scrive account, pressed **Test connection** — which
passed, because the credential was fine — and concluded the platform was broken.

Three rules now hold, and they are the general form of that bug rather than a patch for it:

1. **Terminality and attribution are different questions.** `isTerminalDispatchFailure` decides
   whether to retry and is deliberately blind to who refused: our own `validation_failed` is as
   final as the provider's 409. `isTerminalProviderError` answers only "may this be quoted as the
   provider's words", and one of ours never may. No delivery changed its retry behaviour when
   these were split — only what is said about it.
2. **The attribution is a value, not a sentence.** `PlatformRequestFailure` (`origin`, `code`,
   `permission`) is journaled beside `lastError` in the scope's own spine, so a reader never
   parses prose to learn who refused. `origin: 'unknown'` is a real answer — a socket that never
   opened is not the provider's refusal either — and a NULL is a *different* fact again: nobody
   classified this row, rather than somebody classifying it as unattributable.
3. **A `ControlPlaneError` is always ours.** It is constructed in exactly one place — a call *we*
   made to the app's `/internal` surface came back non-2xx — so whatever status it carries is
   the app's answer to the platform, never the provider's to us. That is what lets the fix
   land in the control plane alone: a 403 raised by a deployment that predates the change is still
   attributed correctly, with no app redeploy in the path.

The drawer joins it to the grants it already renders: when a failed delivery names a permission
absent from the connection's live grants, it says so where the failure is, instead of leaving both
halves of the diagnosis on screen inches apart and unconnected. When the key *is* held the sentence
is deliberately not written — that is a different bug, and guessing at it would rebuild the wall
this removes.

The repair itself is §3.5.2's reconcile, not a button.

#### Connecting means verified, not stored

The upsert (§3.5.2) used to mean *store it*: the row landed, the console said **Connected**,
and the first evidence the provider disagreed arrived on the next dispatch — after a
signature request had already failed. "Connected" was a claim about our own database.

So the relay now **pre-flights the candidate credential** through the provider's
`probeCandidate`, ahead of every write:

- **Refused** (the provider answers 401/403) ⇒ `422`, and **nothing is written**. Order
  matters most on a rotation: writing first would replace a working credential with a
  broken one. The response carries the provider's own message, so the console corrects a
  field instead of reporting "couldn't save".
- **Unreachable** (timeout, 5xx, DNS) ⇒ stored, and reported as unverified. Refusing here
  would make a provider outage look like every tenant's keys going bad at once, and would
  block the rotation someone is attempting *because* things are broken. `refused` on the
  probe is what keeps the two apart.
- **Accepted** ⇒ stored, and `recordConnectionUse(ok)` is written: a real successful call
  happened with that exact credential moments before the row existed, so a just-verified
  connection reads "last used just now" rather than "connected, not used yet" — which was
  the same "a row exists" claim in different words.

A provider with no `probeCandidate` registered behaves exactly as before: stored,
unverified, no gate. The check is available, never assumed.

#### The account a probe names (#3211)

The upsert key's account leg used to come only from the caller, which takes it from a field of the
pasted credential (`accountRefField`). A Stripe key holds no account id, so every paste landed on
the one unkeyed row and rotated it — a key for another account included, after which state written
under one account was read with another's key.

A registration marked `accountFromProbe` is keyed on the account its `probeCandidate` names instead,
on every door a credential comes in by:

- **The candidate is probed first**, before preparation and before the lookup, because the account
  decides which connection is replaced (and so which `previous` a `prepareCandidate` is shown). A
  provider that keys this way must not have its preparation change which account the key reaches.
- **The probe's `accountRef` is the account.** The same account rotates its connection in place; another
  becomes a connection of its own. A caller that names an account must name the probe's (`422`).
- **No account, nothing stored.** A refusal is `422`; a probe that accepts the key and names no account
  is `422`; an unreachable provider (or none registered) is `503`. The *store it unverified* rule
  above does not hold here: without the account, a rotation cannot be told from a new connection.
- **A connection made before stays as it is.** One with no account (`externalAccountRef` null) is still
  what a paste rotates, while it is live, and the provider's preparation, shown it as `previous`, is
  what refuses a key for another account (Stripe's does). No keyed connection is made beside it: with
  both live, a read that names no account would find two. Once it is disconnected, the next paste
  makes a keyed one. Nothing is backfilled.
- **The connector opens a connection by its account.** With two accounts, `openConnection` without one
  throws, so the binding records the account (`accountOnBinding`, as Fortnox's does since #2316) and
  every open names it. Bindings stay on the connection they were made on.
- **An install pays through one account, and the tenant chooses which (#3221).** A checkout goes through
  the one connection bound to the scope, and two bound is a `409`: which account takes the money is never
  guessed. So a provider that takes payments (a registration with `checkout`) has an `exclusive` binder,
  and the landing pass binds each install only to the connection already bound there or, when none is,
  to the oldest active tenant connection; every other connection of the provider is passed over there,
  key and binding both. A second account connected later therefore binds nowhere until the tenant
  chooses it for an install, on the app's Integrations tab (`PUT /tenants/:t/scopes/:s/connections/:provider/choice`,
  tenant-callable). The choice binds the chosen connection in the pass's order, audited with the person
  who chose, and only then takes every other tenant connection off the install (its key revoked there,
  its binding dropped). A checkout still open on a connection taken off is held, not landed, until that
  connection is chosen for the install again: an outcome lands through its own connection's binding.
  The tenant's docs say to switch only once the install has none. The choice is not stored beside the binding; it is the binding, and the pass,
  finding the install bound, keeps it. Disconnecting the chosen connection leaves the install unbound
  until the next pass gives it the oldest active one left. An install already bound to two (bound by
  the pass before this rule) is left as it is and reads `chosen: null` until the tenant chooses.
  Considered and not taken: letting an `on-request` bind reach a tenant connection (it moves #2732's
  ownership boundary), and making Stripe `scopeOwned` (each install would paste its own key, where the
  account is the tenant's).
- **The door says so too** (`accountFromProbe` on the dashboard's `ProviderSpec`), which makes it list
  the connections as a fleet; `pnpm lint:connector-grants` holds the door and the registration equal.

Only a provider whose probe always names an account opts in. Planima's cannot (a token is an
account of several organizations), so it keeps one connection per (tenant, app) that every paste
rotates.

WooCommerce opts in too (#3219). Its account is the store, named by its own `home_url` with the
scheme and any trailing slash dropped (`woocommerceStoreRef`), so two spellings of one store are one
connection and an `http`→`https` move changes nothing. Not by `environment.store_id`: a staging site
cloned from production copies that id, and its key would then rotate production's connection. The
price is that a store moving domain is a new connection. Its preparation pins every key to its store
(`store` in the stored credential), and that is what refuses another store's key for a connection made
before keying: such a credential holds no `store`, so it is judged by the address it was pasted with.

#### A deployment that cannot store at all

One refusal is neither the caller's nor the provider's: a plane deployed **without a seal
key**. `SecretBox` fails closed (§3.3) — correctly, since storing unsealed is not an option —
but the throw was a plain `Error`, so it landed in the generic `500`. The operator read a
server fault in the relay or the credential; only a worker tail named the real cause, a fact
the process knew at boot.

So the relay asks `host.admin.canStoreSecrets` **first**, ahead of the probe, and refuses with
a `503` naming the missing key. Ahead of the probe deliberately: a host that can never keep the
answer has no business spending an outbound call to learn it — or handing the plaintext to the
provider on the way. The store still refuses on its own (`SecretBoxUnconfiguredError`, thrown
by the box); asking first is what turns the refusal into a status a console can read, and the
typed error is what keeps every *other* consumer of the box — subject keys, a dump seal — out
of the same unexplained `500`.

`503`, not `4xx`: the request was well-formed and nothing about it needs correcting. It is the
deployment that is incapable, until an operator sets `SECRET_BOX_KEY`.

#### The credential view — a bounded exception to write-only

The store's rule is that a credential goes in and never comes out: `Connection` cannot carry a
secret (contract-tested), and no route returns `connectionSecret`. That rule stands, but taken
alone it produced a screen where **"connected" and "connected with a mistyped token" looked
identical**, and the only repair offered was to paste every field again blind.

So `GET …/credential` answers a *reduced* view, under two rules:

1. **Only the connector may produce it.** It is the one party that knows which of its fields are
   identifiers and which are secrets — Scrive's own UI calls two of its four "credentials
   identifier". The platform cannot guess, and must not.
2. **A secret is never returned whole.** The shipped rule is a bullet run plus the last four
   characters; anything shorter than eight characters is masked entirely rather than mostly
   revealed. Enough to tell two credentials apart by eye, never enough to sign a request.

The plaintext is unsealed control-plane-side for the length of the call, like `openConnection`,
and is not audited for the same reason. Replacing a credential is still rotation — there is no
edit-in-place and no reveal.

**Still open.** A bounded outcome history (a ~20-row ring buffer next to `recordConnectionUse`)
would turn "last error" into "the last twenty calls"; the activity view covers dispatches, not
every call. That is a kernel + adapter change, deliberately deferred.

---

## 4. Connectors — the interface

### 4.1 What an executor is missing

The one real executor the repo had (the racket-club demo's seed, removed 2026-09) needed
only `admin`. A connector
needs two things the signature does not carry:

```ts
export type ExecutorHandler = (admin: HostAdmin, event: DomainEvent) => void | Promise<void>;
```

— no per-tenant connection, and no sanctioned egress. Proposed:

```ts
export interface ConnectorContext {
  readonly admin: HostAdmin;
  /** The tenant's live connection for this provider, refreshed; throws if absent/expired. */
  connection(provider: string): Promise<ScopedConnectorConnection>;
}
// Sanctioned egress — policy, timeout, and per-connection health recording — landed on the
// opened connection (`(await ctx.connection(p)).fetch(…)`), not on the context: the
// credential it spends belongs to one connection, and a tenant may hold two.
export type ConnectorHandler = (ctx: ConnectorContext, event: DomainEvent) => Promise<void>;
```

`registerExecutor` stays for directory-effecting handlers (membership); `registerConnector`
takes the above. Both ride the same hardened dispatch.

Giving the connector its `fetch` rather than letting it import one is what makes egress policy,
timeouts and health recording enforceable instead of advisory — the same move `ctx.sql` makes
for module code.

### 4.2 Where it runs

> **Target architecture — the target replaces the first placement.** Every connector speaks one
> call contract and where it runs is a registration fact. The control plane running provider code
> in its own process, with a `HostAdmin` in reach, is the interim placement
> ([target §8](../target-architecture.md#8-egress-credentials-and-connectors)).

Coordinator/host code, not the ScopeDO — already the stated intent
([scope-do.ts:391](../../packages/adapter-cloudflare/src/scope-do.ts): *"Executors run on the
COORDINATOR, not here"*). Module code remains unable to `fetch` at all.

> **Landed (#574 phase 3).** For a hosted CP-less app "the coordinator" is the
> PLATFORM's coordinator: the app's host cannot build a `ConnectorContext` (no
> directory, no secrets, no sanctioned egress), so it routes each connector delivery as
> a `connector:<provider>` platform intent — enqueued and journaled atomically in the
> scope's own DO — and the control plane's drain executes the same handler via
> `host.dispatchConnector`, writing back over the §"write-back" seam. Self-host keeps
> the in-process path; the registration is identical in both.

> **A third placement: the app's own worker ([D-64](../decisions/D-064-a-vertical-may-define-its-own-connector-and-it-runs-in-the-vertical-s-worker.md), ratified).**
> An app may define its own connector, named `<namespace>.<name>`. The platform keeps the
> credential, the bindings, the state and the schedule, and calls the app's worker through the
> router's `ConnectorCalls` entrypoint, so the app's declared `outbound` bounds it. The code is
> handed a `ConnectionContext` narrowed to one connection, never `HostAdmin`. See
> [vertical-connectors.md](./vertical-connectors.md).

---

## 5. Ingress — the return path

Tracked as [#96](https://github.com/substrat-run/substrat/issues/96) (transport) and
[#97](https://github.com/substrat-run/substrat/issues/97) (authority). Two findings from the
Scrive API that shape both:

**Scrive callbacks are unauthenticated.** The documented callback POSTs `document_id`,
`document_json` and `document_signed_and_sealed` to whatever `api_callback_url` you set, with
**no signature to verify** (retry: 5-minute delay, 10 attempts). So #96 cannot be built around
HMAC verification. The available design is:

- a **capability URL** — an unguessable secret in the callback path, since we choose the URL —
  and
- **never trust the body**: treat the callback as a hint, re-fetch document state from Scrive,
  and only then write.

That second rule is worth generalising: a webhook is a *cache invalidation*, not a fact.

**There is a polling endpoint** — `GET /api/v2/documents/{document_id}/get` returns the full
document with its status. So **#96 is optional for v1**: poll on the §2.1 driver, add webhooks
when latency justifies them. That removes the piece with the most security surface from the
critical path.

`surfaceName` is an open string ([contracts/routing.ts:24](../../packages/contracts/src/routing.ts)),
so a callback surface needs no contract change. The auth pattern to copy is
`/internal/provision`'s platform-secret gate
([packages/vertical-host/src/index.ts](../../packages/vertical-host/src/index.ts), `mountPlatformSurface`, which every deployed app's entry mounts) — deliberately *not*
under `/api/*`, which is the tenant-facing surface.

> **Landed (#96).** Push exists beside poll, exactly as scheduler.md §2 shaped it. The
> dispatch mints a 256-bit capability token, stores it on the ledger row
> (`ScriveDispatchState.webhookToken`), and registers
> `${base}/hooks/scrive/{connectionId}/{instanceId}/{token}` as the document's callback URL.
> `handleScriveCallback` (connector) is the ingress: constant-time token check against the
> ledger, one uniform rejection for every failure mode (no oracle, and **zero provider
> egress** without a verified token), then the SAME `reconcileScriveDispatch` the sweep
> runs. No body is ever read, so replay protection needs no seen-set — a replayed callback
> can assert nothing; it only triggers an idempotent re-read of `documents/{id}/get`. The
> deployment mounts `SCRIVE_CALLBACK_ROUTE` and sets a public base (Meridian's node dev
> server did, with `SCRIVE_CALLBACK_BASE`, until it moved onto its generated entry in #3378;
> its mock mode delivered callbacks against the server itself, so the loop ran offline). Poll
> remains the floor.

---

## 6. The Scrive connector, concretely

```
vertical                     hub (kernel)                  Scrive
────────                     ────────────                  ──────
requestSignatures(…)
  freezes content
  ctx.emit('protocol.
    signatures-requested') ──▶ connector, on the outbox
                               connection('scrive')
                               POST /api/v2/documents/new ──▶
                               POST …/{id}/setfile        ──▶
                               POST …/{id}/start          ──▶
                                                              (days)
                               poll …/{id}/get            ◀──  status: closed
                               invoke recordSignature(…)
                                 ← blocked on #97
```

Mapping: one `protocol_signature_requests` row per Scrive **party**;
`authentication_method_to_sign: "se_bankid"`; the Scrive document id lands in the request's
`external_ref`; the sealed PDF and history become `evidence_ref`.

**The dependency this exposes: Scrive signs a PDF, and we have none.** There is no PDF
capability anywhere in the repo, [master-plan.md §6](../master-plan.md) puts generation on the
build list against a documents published module that does not exist, and
[engine-protocol.md §7](../engines/protocol.md) lists PDF rendering as an explicit non-goal.

### 6.1 The PDF question, answered

Investigated. Three findings:

1. **Scrive has no HTML/text → PDF endpoint.** It takes an uploaded file, or a template that
   already exists in Scrive.
2. **The template path is real**: `POST /api/v2/documents/newfromtemplate/{template_id}`
   uploads nothing. But per-document values must be threaded as **signatory fields**, so an
   avtal's salary and start date get modelled as attributes of a person rather than of the
   document — and the template itself then lives in Scrive's UI, outside version control and
   outside the protocol module's immutable-template guarantee.
3. **Generating it ourselves is far smaller than "the documents published module".** PDF is a text
   format; a single page of text needs no library and no font embedding, because Helvetica is
   one of the base-14 fonts every reader ships. A working prototype — valid PDF 1.4, correct
   Swedish text — is **34 lines and 1.1 KB of output**, using only Web-standard APIs, so it
   runs unchanged in Workers.

**Recommendation: generate it, in the connector, for v0.** The decisive argument is not size,
it is consistency: the bytes we send to Scrive are derived from the same rows the content hash
covers, so the artifact and the attestation cannot drift. With a Scrive-side template they are
two independent renderings of the same intent, and nothing checks that they agree.

Keep the documents published module (master plan §6) for when a customer wants branded, laid-out output.
A Scrive-side template remains available per-customer without any code change.

::: danger The sharp edge, found by rendering rather than parsing
The first prototype produced a PDF that `file(1)` accepted, that parsed cleanly, and whose
em-dash rendered as **`€24`** and ellipsis as **`€46`**. Anything outside the character map
fell through and was silently mangled.

PDF text encoding is WinAnsi (CP1252), which differs from Latin-1 exactly in `0x80`–`0x9F`,
which is exactly where typographic punctuation lives. So the failure mode is silent
substitution in a legal document — and it is invisible to every check short of looking at the
rendered page.

The mitigation is to **throw on any character that cannot be encoded**, never approximate. A
contract that fails to render is recoverable; one that renders wrongly and gets signed is not.
:::

---

## 6.2 The inbound seam, specified against a real caller (#97)

`connectors/scrive` is built and its outbound half works end to end. Building it turned "we
need an authority seam" into four concrete requirements, which is the point of having built it
first.

### 6.2.1 What the connector actually needs

| # | Need | Why it is not optional |
|---|---|---|
| 1 | Write `external_ref` onto a signature request | Delivery is at-least-once. Without it a retry creates a **second Scrive document** — duplicate legal paperwork to real signatories |
| 2 | Write a signature (`recordSignature`) | The whole point of the flow |
| 3 | Read pending requests for a scope | Polling needs to know what to poll for |
| 4 | Somewhere for connector state | Even "this event → that document id" has no home outside the scope |

(1) is the sharp one and it was a surprise: the correctness problem is not the *missing*
signature, it is the *duplicated dispatch*. Any design that solves (2) and not (1) leaves the
system sending contracts twice.

### 6.2.2 Why the existing actors do not fit

- `PrincipalId` — a provider callback is not a person, and minting one per connection would
  make a connector indistinguishable from a user in every audit view. That is exactly the
  confusion `PlatformActorId`'s separate brand was introduced to prevent.
- `PlatformActorId` — staff. A tenant's Scrive callback is not Substrat staff acting, and
  routing it that way would put provider traffic in the control-plane audit log.
- The **system actor** (`{ system: ModuleId }`) exists only in the event envelope, and the
  adapters back it with a synthetic principal minted per host instance — a random,
  non-reproducible id. Anything durable recorded against it is unattributable after a restart.

### 6.2.3 The shape proposed

A connector already has an identity the directory knows: **the connection**. So rather than
invent an actor, let the connection *be* one.

```ts
/** A scope stub whose authority is a connection, not a person. */
getConnectorScope(connectionId: ConnectionId, scopeId: ScopeId): Promise<ScopeStub>;
```

- **Authority is narrow by construction.** A connection is already keyed
  (tenant, app, provider), so the stub can only reach scopes of that tenant running that
  app. The isolation §3.1.1 argues for is inherited rather than re-implemented.
- **`ctx.principal` stays a `PrincipalId`.** Widening it would touch every operation and every
  permission check. Instead the *actor* on emitted events becomes
  `{ connection: ConnectionId }` — a third member of the `actor` union that already holds
  `{ system: ModuleId }`, so the spine can say "this was a connector" without lying about a
  person.
- **What it may invoke is declared, not implicit.** A connection carries a small set of
  operation names it may call. `protocol/record-signature` is on Scrive's; nothing else is. So
  the blast radius of a compromised provider token is one operation on one app's scopes,
  and it is readable in the permission diff rather than inferred from code.

Requirement (4) then falls out: connector state is a table in the directory keyed by
connection, written through `HostAdmin`, never touching a scope.

### 6.2.4 Open questions this raises

1. Does a connection-scoped stub bypass `ctx.check`, or does it resolve tuples like any other
   caller? Bypassing is simpler and makes the declared operation list the only gate;
   resolving keeps one enforcement path but needs a principal-shaped subject to resolve
   against.
2. Is the declared operation list on the connection (runtime, console-managed) or on the
   connector's registration (code, review-gated)? The permission-diff discipline argues for
   code; per-tenant reality argues for runtime. Probably both, intersected.
   *The runtime half landed with [#592](https://github.com/substrat-run/substrat/issues/592):
   `grantToConnection` records each grant directory-side (`listConnectionGrants`, tombstoned by
   the revoke cascade), so "what may this connection invoke" is readable without walking scope
   DOs — and provision/reconcile gather from those rows and deliver per scope, the same
   authoritative channel as entitlements (#310) and identity links (#406), so a scope
   provisioned after the grant holds the same tuples as one provisioned before it.*
3. Does `protocol:record-signature` stay a permission key at all, or become "an operation only
   a connection may call"? Two mechanisms for one gate is worse than either.

## 6.3 File-bearing sources: the reference shape

Every connector above calls an API and reconciles a record. A source that holds **files**
is the second shape ([#1578](https://github.com/substrat-run/substrat/issues/1578),
[rfc/file-bearing-sources.md](../rfc/file-bearing-sources.md)), and its first
implementation is `connectors/microsoft365`'s channel files (#2353): one Teams channel folder,
writes dispatched from an event, reads a delta sync landed through the app's own
operation. Until a second provider exists, that connector is the reference v1 file shape, and
a new file source holds the same four invariants:

- **Nothing outside the fence is persisted.** Metadata about an item outside the bound folder
  is held in memory for one pass and never stored, logged, landed or put in an error. An item
  that was landed and then leaves the folder lands one `delete` with reason `moved-out`,
  carrying its `itemId` and its prior path and name. Where it went is never said.
- **The conflict mode is explicit.** A write names `replace`, `rename` or `fail`; the
  connector never lets the provider pick.
- **Delivery is at least once, keyed by `itemId`.** An app's landing operation upserts by
  the item's id and may see the same change twice.
- **A delete lands only on an answer about that item**: its own deleted facet, or its own
  read answering gone or outside the folder (a `moved-out` delete). Never from a deleted parent, the held tree, or a re-read's silence.

**The vocabulary an app sees is provider-neutral** ([#2499](https://github.com/substrat-run/substrat/issues/2499)).
The two shapes that cross to the app live in `@substrat-run/contracts` (`file-source.ts`),
so an app codes against these names and a second provider lands on the same words:

| Neutral name | What it is | Microsoft 365 name (the same schema object) |
|---|---|---|
| `fileSourceChange` | the change a sync lands through the app's operation — `upsert`, `content` or `delete` with a reason, keyed by `itemId` | `microsoft365ChannelChange` |
| `fileSourceWriteRequest` | the payload of the event an app emits to write files, with its explicit `conflict` | `microsoft365FilesRequested` |
| `fileSourceConflict` | `replace` \| `rename` \| `fail` | — |
| `fileSourceUpsertAnswer` | what the landing operation answers to an upsert whose bytes follow: `{ entity }` | — |
| `FILE_SOURCE_MAX_FILES_PER_WRITE` · `…_MAX_FILE_BYTES` · `…_MAX_WRITE_BYTES` | the caps | `MAX_FILES_PER_EVENT` · `MAX_FILE_BYTES` · `MAX_EVENT_BYTES` |

The connector re-exports them under its old names, so an existing consumer is unchanged. What is
still the provider's is the **event type** a write travels under
(`microsoft365.channel-files-requested`): it is what routes a delivery to that provider's connector,
so a neutral type could not say which provider to run. The schemas carry only the structural
half of the four invariants above: `conflict` is required, and a `moved-out` delete has no field
for where the item went. The rest (at-least-once delivery keyed by `itemId`, a delete only on an
answer about that item, nothing outside the fence persisted) are properties of the provider's sync
loop, and no schema holds them: a second provider is held to them by review and by its own
tests.

The shared `FileSource` facet and where a walk runs (the RFC's Q1) are decided when a second
file-bearing provider is committed, when an app needs the freshness of its own mirror, or
when the Microsoft 365 check against a large library shows the current approach cannot finish
a first sync. The facet is extracted from two implementations rather than from one.

---

## 7. Non-goals (v0)

~~Webhook ingress (poll first, §5)~~ — landed, see §5. ~~A general connector marketplace~~ — an app
may now define its own connector ([vertical-connectors.md](./vertical-connectors.md), D-64 ratified);
listing one for other apps is that document's §8 and is not built. A per-tenant connector
enablement UI. OAuth **authorization-code** flows in the console — v0 accepts credentials
administratively, which since §3.5.2 includes the tenant admin pasting them into the
app's own UI (the connection relay). Rate-limit orchestration across tenants. Replacing
the module consumer path, which is unchanged throughout.

---

## 8. Tracking

- [#100](https://github.com/substrat-run/substrat/issues/100) — executor runtime (§2), the prerequisite
- [#101](https://github.com/substrat-run/substrat/issues/101) — connection store (§3)
- [#96](https://github.com/substrat-run/substrat/issues/96) — webhook ingress (§5) — landed as the push layer beside the poll floor
- [#97](https://github.com/substrat-run/substrat/issues/97) — inbound authority seam (§5)

---

## 9. Review questions for the human

1. **§2.2** — is a failed executor delivery genuinely invisible to the caller? It is the right
   answer for an outbox and it does mean an operation can report success while its external
   effect has not happened.
2. **§3.5** — accept option A (platform actor now, structured so B is cheap), or settle the
   actor question here together with membership's rather than deferring it twice?
3. **§2.1** — is a ScopeDO `alarm()` the right driver, given nothing uses alarms yet and it
   would become the first scheduled work in the system?
4. **§4.1** — `registerConnector` as a second registration alongside `registerExecutor`, or
   widen `ExecutorHandler` in place? The latter is fewer concepts and a breaking change to a
   surface with exactly one caller.
5. **§6** — how much PDF is acceptable in v0: a minimal generated avtal, a Scrive-side template,
   or is this the trigger for the documents published module master plan §6 describes?
6. Sequencing sanity check: **§2 before §3** — the runtime before the store — because a
   connection store whose consumer cannot retry is a store nobody can use safely.
