---
status: building
layer: plan
description: "A connector is its own deployable unit with one call contract, and where it runs is a choice. Phase 1 is a pilot: Bolagsverket as its own script in the dispatch namespace, called by the control plane through the router behind a flag, TEST only, to measure the extra hop. D-73 records it, ratified as a contract and a placement rule."
---

# RFC: connectors as their own scripts

> **Target architecture — this RFC is a source of the target.** It is the contract and the
> placement rule of [target §8](../target-architecture.md#8-egress-credentials-and-connectors).
> What this document says is built, or not built, was true on the day it merged; the current state
> is in [target-architecture.md](../target-architecture.md) and only there.

**Status: building.**
[D-73](../decisions/D-073-a-connector-is-its-own-deployable-unit-with-one-call-contract.md) was
ratified on 2026-11-23 as a contract and a placement rule; moving a connector into a script of its
own in production waits on phase 1's measurement. Phase 1 is a **pilot to measure**, not a rollout:
it runs one connector out of process, in the test environment only, behind a flag that is off
everywhere. **Extends:**
[D-64](../decisions/D-064-a-vertical-may-define-its-own-connector-and-it-runs-in-the-vertical-s-worker.md)
and [vertical-connectors.md](../architecture/vertical-connectors.md) (the call contract).
**Follows, where it fits:** the store-driver scripts of D-63, D-65, D-67, D-69 and D-70.

## 1. Problem

Every first-party connector runs inside the control plane. Its code is a dependency of the control
plane, it is handed a `ScopeHost` whose `HostAdmin` reaches every tenant, and adding, changing or
rolling back one is a control-plane deploy. A connector's fault — a hung provider, a memory spike, a
dependency with a vulnerability — is a fault of the worker that holds every tenant's directory.

Store drivers already left: a driver is its own script in the dispatch namespace, reached by the
router, holding no platform authority (D-63, D-70). Vertical-defined connectors run in the vertical's
own worker, handed one connection per call (D-64). First-party connectors are the last provider code
that runs with the whole platform in reach.

## 2. Direction (D-73)

- **A connector is its own deployable unit, with one call contract.** The contract is D-64's:
  `connectorCallRequest` → `connectorCallResponse`, one shape per role (`probe-candidate`, `probe`,
  `bind`, `sweep`, `dispatch`). A first-party script speaks the same roles over the same response,
  with a plain provider slug instead of a dotted one (`connectorScriptCallRequest`).
- **Placement is a choice, not a kind.** The same connector may run as a platform script or inside a
  vertical's worker (D-64). Which one is a registration fact, not a different interface.
- **Connectors stay stateless.** They return state writes; the control plane applies them, under the
  scope's lease where a scope is involved — the fenced batch write of #3158. A connector never opens
  storage of its own.
- **The platform keeps credential custody.** A connector is handed the one credential a call needs, in
  the call, or (later) a per-connector secret binding. It never reaches the control plane's storage.
- **Egress only through the hop, only to declared hosts.** The router dispatches the script with an
  outbound policy, and the egress worker holds every provider call to it (D-46).
- **The contract evolves additively**, like an engine surface: a field is added optional, a role is
  added, nothing is renamed or narrowed.

## 3. Phase 1: the pilot

### 3.1 What runs where

```
control plane            opens the credential; later records the uses the script reports
  │ CONNECTOR_CALLS.callScript(target, request)
  ▼
router                   DISPATCH.get('substrat-connector-bolagsverket', { outbound: { OUTBOUND_POLICY } })
  │ POST /internal/connector-probe
  ▼
script                   probes with the credential in the call; answers the probe and its uses
  │ fetch (token mint, ping)
  ▼
egress worker            admits only the hosts in OUTBOUND_POLICY
  │
  ▼
Bolagsverket
```

- **The script** is `connectors/bolagsverket/src/script.ts`, deployed by its own `wrangler.jsonc`
  into the dispatch namespace as `substrat-connector-bolagsverket`. It declares **no binding at all** —
  no storage, no secret, no var, no service — and the suite fails if one appears. It serves
  `probe-candidate` and `probe` on the probe path. Another path is a 404, another method on the
  probe path a 405, and another role, provider or configuration a 400.
- **The router** gains `ConnectorCalls.callScript(target, request)` beside `call`. It parses the
  target (`connectorScriptCallTarget`: the script, the tenant to meter, the hosts) and the call, refuses
  a scoped role, a script that is not the provider's, or a connection of another tenant, and dispatches
  with `OUTBOUND_POLICY = { slug: <script>, tenant, hosts, scope: '' }`. The empty scope gives the
  script no identity at the relay, a peer or a store; the slug meters its egress under its own name.
  It sends no platform secret and no signed envelope: the script holds nothing a caller could reach
  through it, and every value it uses arrives in the call.
- **The control plane** keeps Bolagsverket's registration. With `bolagsverket` in
  `REMOTE_CONNECTORS`, the two probes go through the script (`placedProbes` in
  `apps/control-plane/src/connector-scripts.ts`); without it they run in-process, exactly as before.
  The credential summary (a read of the platform's own store) and the sweep (a no-op that calls
  nothing) stay in-process either way. So does the organisation lookup dispatch, added after the pilot
  shipped: `dispatch` is a scoped role, which phase 1 does not carry (§3.5), so "its operations" here
  are the probes. *Since the owner's TEST pilot (#3377):* with `bolagsverket` also in
  `CONNECTOR_DISPATCH_HOP`, set in no environment, the lookup goes to the script on
  `CONNECTOR_CALL_PATH`, which is handed no door and answers what it would land; the control plane lands
  it and raises any failure, and never runs it in-process instead. `CONNECTOR_HOP_TIMING` runs it both
  ways and logs one `connector-hop-timing` line per delivery.

### 3.2 Credentials and configuration travel per call

A `probe` opens the tenant's live connection in the control plane, as the in-process probe does, and
sends `connection.secret` in the call; a `probe-candidate` sends the pasted secret. The deployment's
configuration — the provider environment and any host overrides — travels too, as `config`, so the
script holds no configuration either, and the egress hosts the router admits are derived from the
same values the script will call (`bolagsverketEgressHosts`). The script builds a fresh client per
call, so no token outlives the request it was minted for. The uses it made come back in the answer,
and the control plane records them against the connection it opened.

### 3.3 Refusals keep their meaning across the hop

A credential the provider refuses is `refused: true`, as in-process. Anything that is the
platform's failure — no route, a script that is not deployed (503 after the router's one retry), a
call the script or the router refuses (400), an answer that is not the contract, a provider call the
egress worker refuses (its 403 marked `x-substrat-egress: refused`) — is `ok: false, refused: false`
with the reason, never a refused credential.

### 3.4 The name space

`substrat-connector-<provider>` is reserved in `@substrat-run/contracts` (`CONNECTOR_SCRIPT_PREFIX`),
as `substrat-store-` is: `platformScriptCollision` refuses a vertical slug whose stem falls inside it,
so a vertical can never deploy under a connector's name in the shared namespace, and the router never
dispatches a connector call into a vertical.

### 3.5 What phase 1 does not do

- **No release pin.** The script is deployed by an operator with wrangler, not uploaded by the control
  plane against a reviewed sha256 (D-63) or an approved release (D-65). A connector release follows
  the store-driver route before any production placement.
- **No scoped roles.** `bind`, `sweep` and `dispatch` are refused by the router and the script. They
  need the scope lease and the state application of §2, which Bolagsverket does not exercise.
  *Since #3377 the router admits one:* a `dispatch` that carries everything the platform opened for it
  (`opened`), its attachments' bytes framed into the call's body. The control plane sends one only for
  Bolagsverket's lookup behind `CONNECTOR_DISPATCH_HOP` (§3.1), with nothing opened.
- **No connector state** crosses the call; Bolagsverket keeps none. A script that answers state writes
  is treated as a failure.
- **The egress refusal text names a vertical's `package.json`.** It is the vertical's message, and
  reads wrongly for a connector script; the refusal itself is right.
- **The script authenticates nobody.** It is reachable only through the router's dispatch, which only
  the control plane's binding drives, and it holds nothing. A connector that holds a secret binding
  (§4) needs the router's signed envelope (K-58) first. *Since then:* that envelope is built behind
  the router's `CONNECTOR_SCRIPT_WIRE`, set in no environment, for `probe-candidate` and `probe` only
  (contracts' `CONNECTOR_SCRIPT_SIGNED_ROLES`), and Bolagsverket's script verifies it
  (`connectors/bolagsverket/src/wire-door.ts`). The script reads the router's public keys and its state
  (`SUBSTRAT_WIRE_ROUTER_KEYS`, `SUBSTRAT_WIRE_STATE`) from its own configuration, committed per
  environment, and none is committed yet, so it is `legacy-only`. In `signed-only` it refuses an
  unsigned or wrongly signed probe (401) and every role the door does not cover (403) before anything
  runs: it keeps no nonce memory, so a role that acts at the provider or carries bytes beside the call
  joins only with a replay guard and its attachments' digests. Every answer names its state in
  `x-substrat-wire-state`, which the router logs (`connector-script-wire`). No secret binding is added
  and no connector moves.

### 3.6 Measurement

*Removed once read.* TEST's timing was read on 2026-12-23, and the comparison, its var and the local
opt-in probe are gone; what it measured is recorded in [the target document](../target-architecture.md)
(D-73's row). Every connector's credential binding is now enforced (D-81), so a probe reaches the script
only carrying its binding, where the deployed script declares it enforces one. As written:

`PROBE_CONNECTOR_HOP` (a control-plane var, set in the test environment only) runs each probe both ways, in a random
order, answers from where `REMOTE_CONNECTORS` places it, and writes one `connector-hop-probe` log line
per call: each side's wall clock, the provider's share of it (the sum of its calls' durations), and
`hopMs`, the extra time beyond the provider. The shadow side calls the provider and records no use.
The same comparison runs locally as an opt-in probe (`SUBSTRAT_PROBE_CONNECTOR_HOP=1` on the control
plane's suite), which with every hop in one process measured a floor of about 1 ms median, 2 ms p90.
The figure that decides anything is the log line from the test environment.

### 3.7 Trying it on the test environment, and turning it off

1. Merge, so the router and the control plane in TEST carry `callScript` and the flag (their normal
   deploys; the flag is off).
2. Build the script's workspace dependencies, then deploy it:
   `pnpm --filter @substrat-run/connector-bolagsverket... build`, then
   `pnpm --filter @substrat-run/connector-bolagsverket cf:deploy:test`
   (`wrangler deploy --dispatch-namespace substrat-verticals-test`). The script imports
   `@substrat-run/kernel` and `@substrat-run/contracts`, which resolve from their built `dist`.
3. Turn the flag on for TEST only: add `"REMOTE_CONNECTORS": "bolagsverket"` to `env.test.vars` in `apps/control-plane/wrangler.jsonc`,
   in a reviewed change the test deploy carries. A var set by hand in the Cloudflare dashboard works
   too, until the next deploy of the control plane replaces the vars with the file's.
4. Press **Test connection** on a Bolagsverket connection, or paste a candidate pair.

To turn it off, remove `REMOTE_CONNECTORS` (or let the next deploy drop a hand-set one). Once the control
plane runs without it, every call is in-process and there is nothing else to undo. Only then delete the script, if
wanted, from the `substrat-verticals-test` namespace in the Cloudflare dashboard.

## 4. Later phases

**Mock profile.** Once a connector is a script, a second deployment of the same code can answer from a
recorded profile instead of the provider, selected per environment or per scope. Previews and forks
(#2005, already inert) and CI then exercise the real connector code and the real call contract against
a profile, instead of hand-stubbed provider hosts in each suite, and a builder can run a connector they
hold no credential for.

**Local cloud proxy.** `substrat dev` reaches the hosted connector scripts through an authenticated
proxy, so a vertical running on a laptop uses the real connector with a credential that never leaves
the platform: the proxy opens the connection and makes the call, exactly as the control plane does.
Nothing on the laptop holds the secret, and the dev loop needs no copy of the connector.

**A stateful second connector.** The second pilot is one with a sweep and a dispatch — Planima or
WooCommerce, whose state is small — to exercise `sweep`, `dispatch` and `bind` over the contract: the
script returns state writes and recorded uses, and the control plane applies the writes fenced on the
scope's lease (#3158), as it already does for a vertical-defined connector. This is the phase that
proves "stateless" holds for a connector that has state, and the first that needs the router's
signed envelope on the script's door.

**Vertical placement.** With one contract, placing a first-party connector inside a vertical's worker
(D-64) is a registration choice: the same package is mounted by `defineConnectors` there, and the
control plane resolves where to call by the registration instead of by the provider's spelling. A
vertical that wants a connector's code close to its own (no extra hop, its own `outbound`) takes it;
the platform keeps the credential and the bindings either way.

**Catalog and third-party.** A connector script is a release like a store driver's: registered here,
its bytes uploaded and approved by a person (D-65), canaried and rolled back. A catalog lists them,
and a third-party connector is admitted through the same gate a third-party store driver is, with the
isolation of D-70 — its own loaded isolate, no network but the hop — standing between its code and
every tenant's credential it is handed.

## 5. Landing over the contract, and what it does not cover yet (#3377)

A platform connector's `reconcile` lands an outcome in an app's scope: Stripe's sweep lands a
checkout's payment, Scrive's lands a signed document. In process, the connector is handed a door into
that one scope and invokes the binding's operation itself. A hop carries no door, so the call has to
**answer** what it lands, and the platform lands it.

**Built, behind a switch that is off everywhere** (`CONNECTOR_LANDING_IN_ANSWER`, only with the
provider in `CONNECTOR_STATE_IN_CALL` too): an ok answer may carry `land` (operation and input, in
order, at most 16) and `holds` (the carried rows the landings were decided against, each with the
value it was carried). The platform (`withCarriedState`) judges the whole answer first, then reads
each held row live, before the scope is opened and again just before each landing, and lands nothing
more once one moved; it invokes each landing as the connection, in the call's one scope, and stops at
the first that fails, writing nothing; only then does it apply the answer's writes or swaps. The check
is not atomic with the landing, as the in-process re-read is not: it narrows the window to the check. A caller handed no landing door refuses an answer that lands, since a
landing dropped is an outcome lost. Stripe's reconcile is the first to answer this way. It holds its
checkout row and its scope's binding, which restores the re-read the in-process path makes after
Stripe is read: an unbind, or a webhook landing the same checkout, while Stripe answers means nothing
lands and the next pass reads the record again.

Two roles remain that no answered landing covers. Both were written as **proposals below** so a
person could decide them, and the owner accepted both as written on 2026-12-08. No code in the
repository builds either yet.

### 5.1 Decided 2026-12-08 (owner decision, as proposed): a signed callback door for Scrive's reconcile

**Why an answered landing is not enough.** Scrive's reconcile does not land one input and stop. It
branches on what each landing answers (a signature on a request already cancelled on the app's side
is held for a person, one already recorded counts as done), and only once every party has landed does
it upload the sealed PDF through the scope's attachment surface, keeping the attachment id it gets back
in its ledger. An answer is written before anything lands, so it cannot depend on what a landing
answered.

**Proposal.** A reconcile served over a hop is handed, in the call, a short-lived **callback door**:
a URL on the router and a token, signed with the router's envelope (K-58), naming the connection,
the call's one scope, the record and an expiry no longer than the call's own timeout. Through it the
script may make two kinds of request, and only these: invoke the binding's operation as the
connection, and upload one attachment to that scope. Each answers what the in-process door answers,
including the app's refusals, so the connector's branching is unchanged. The platform records every
use against the call, and the door dies when the call answers.

**Open questions**, with the answer this section's build takes. Each is the safer answer, written
here so it can be reversed by a later decision rather than discovered in code.

1. *Decided 2026-12-08, with the proposal:* the door is on the router, beside the dispatch and the
   envelope keys, not on the control plane.
2. *Answered in the build:* each landing carries a nonce of its own, as the owner suggested. One token
   per call is not enough, because the token is the same for every landing of the call: a retried
   request could not be told from a second one. The platform keeps each landing under its door with the
   answer it was given, so a retried request lands once and is answered what it was answered the first
   time. A request still in flight under the same nonce is told to retry (`unavailable`) and lands
   nothing. The token itself is not spent, since the call needs it for every landing; the router
   verifies it on each one and the control plane judges the nonce.
3. *Answered in the build:* the sealed PDF goes through the door, buffered, with nothing staged. Staging
   would need storage of its own (an object, and a pass to remove what an answer never moved), which this
   change does not add. An upload is held to the most one buffered connector upload may carry
   (`CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES`, 16 MiB), refused at the egress worker by its declared
   length before it is read, or, with none declared, as soon as the read passes the limit, and again by the router, and to exactly the length its landing declares. A door admits one upload, which
   is what Scrive's reconcile makes. A larger file is a streamed upload, which no door takes yet. An invoke's
   body is bounded the same way, at `CONNECTOR_LANDING_INVOKE_MAX_BYTES` (256 KiB): it carries a record's
   fields, never a file.
4. *Answered in the build:* answered landings are kept, as the owner suggested, for connectors that do not
   branch (Stripe's reconcile, `CONNECTOR_LANDING_IN_ANSWER`). They are the cheaper path: no door, no token
   and no round trip per landing. A connector takes the door only when what it lands next depends on what
   a landing answered.

**Built, behind switches that are off everywhere.**

- **The door.** `placedReconcile` places a reconcile on the connector's script only where the registration
  declares a script serving `reconcile` and `REMOTE_CONNECTORS` names the provider. The call must also carry
  its state (`CONNECTOR_STATE_IN_CALL`), since no live state crosses a hop, and, as for a probe or a send (D-81, B16),
  the deployed script must declare that it enforces a binding carried in the call, which the reconcile
  then carries. Scrive declares no script, so nothing is placed. Where
  one is placed, the control plane opens a door in the connection's own state first
  (`substrat:landing-door:<id>`, `openLandingDoor` in control-plane-api). The door holds its one scope, its
  record, the operations it may invoke, the uploads it has left and its expiry. Scrive's door admits
  `protocol/record-signature` and one upload.
- **The token.** The router signs the door with its own K-58 key (`signLandingDoor`) when it dispatches the
  reconcile, and puts it in the call. The envelope's audience is the script. Its tenant and scope are the
  call's. Its target names the connection and the record (`connectorLandingDoorTarget`), its body is the
  door's id, and it expires no later than the call's timeout, at most K-58's longest envelope (120 s). The
  router refuses a reconcile to a script that carries no door, or a door of its own, and sends nothing
  when it cannot sign (`WIRE_SIGN` off, or no usable key). The door is signed in, never by the control plane.
- **A landing.** The script lands through `connectorLandingDoorClient` in contracts, which gives it the
  `scope().invoke` and `attachments().upload` it is handed in process. A scope's refusal comes back in the
  words the in-process door threw, so Scrive's branching is unchanged. The request goes to the egress
  worker's `connector.substrat.internal` line (`/landing/invoke`, `/landing/upload`) rather than a public
  URL, because a script's outbound reaches nothing else. The egress worker answers it only for a dispatch into
  a `substrat-connector-*` script for one connection, and hands the router that policy as the caller. The
  router's `ConnectorLandings` entrypoint verifies the token against that caller, never against anything
  the script says. It then hands the control plane what it verified: the script, the tenant, the token's
  scope, the connection, the record and the door.
- **The platform's half.** The control plane's `ConnectorLandingCalls` (`landConnectorScriptLanding`) refuses a
  caller that names no live connection of its tenant for the script's provider. It then judges the landing
  against the door in that connection's state (`landThroughDoor`): the door's id and record, its scope,
  open or closed, its expiry, the operation, the upload left and the nonce. It lands in the door's one scope
  as the connection, through the same connector doors an in-process call is handed, so the connection's
  standing grants still decide what it may do there.
- **The close.** When the call is over (answered, failed or thrown), the door is closed, and every later
  landing through it is refused. Every landing, an invoke as well as an upload, is fenced on the door row
  before it reaches the scope: it moves the row over what it read, so a landing already past its read when
  the call answers lands nothing (`closed`). The close always wins: it writes `closed` over whatever the
  row holds rather than swapping over what it read, so a burst of landings moving the row cannot make it
  lose, and a landing fenced after it loses its own swap, re-reads a closed door and is refused. A landing left `pending`, because the control plane stopped
  between its claim and its answer, answers `unavailable` to every retry until the door expires. The
  connector cannot then tell whether it landed. That fails closed: the record is reconciled again by a
  later call, under a new door. Doors and landings are removed once expired, by the next door opened on
  the same connection, so no pass is needed.
- **Refused, each with a test:** a replayed landing (answered the same, landed once), a token past its
  expiry, tampered, absent or signed by another key, or presented by a router that no longer signs
  (`token`). Also refused as `token`: a token for another script, tenant, connection, record or door. A
  landing in another scope than the door's, an attachment to another scope, an operation the door was not
  opened for, a second upload, an upload whose bytes are not the length it declares, and a landing after
  the call answered (`scope`, `operation`, `uploads`, `door`, `closed`). A caller that is no connector
  script's dispatch, another provider's script, or a connection outside its tenant (`caller`). A carried
  state may not name a `substrat:` key, so no carried call reads or writes a door.
- **Off:** the router's door (`CONNECTOR_LANDINGS` on the egress worker, bound to the router's
  `ConnectorLandings`) and the control plane's (`CONNECTOR_LANDINGS` on the router, bound to the control
  plane's `ConnectorLandingCalls`) are bound in no environment, so every landing is `unavailable`. To turn
  Scrive's reconcile on in one environment, four things are needed. Scrive's registration declares a
  script serving `reconcile` and reads its binding (`bindings`), and its script lands through the client,
  enforces the binding the call carries and declares so. The two bindings are set, the
  control plane deployed before the router and the router before the egress worker. The router signs
  (`WIRE_SIGN`). `CONNECTOR_STATE_IN_CALL` and `REMOTE_CONNECTORS` name Scrive, in a reviewed change for
  that environment.

Until then, Scrive's reconcile is served in process, handed its doors beside the call.

### 5.2 Decided 2026-12-08 (owner decision, as proposed): a nonce for `send` over a hop

**Why.** A `send` is connection-level: it names no scope, so no scope's store holds a nonce for it,
and the wire signing of a call (K-58) has nowhere to spend one. In process that is harmless, because
nothing crosses a wire. Over a hop, a replayed send call is a second message sent, which a recipient
sees.

**Proposal.** Before the hop, the platform claims a nonce by compare and swap in the **connection's
own state** (the store every connector already has, under a platform-reserved key such as
`substrat:send-nonce:<id>`, the way a carried call's lease is kept), with an expiry no shorter than
the signature's window, and carries it in the call. A script cannot read that store, so the replay
check is the platform's, on the way in: the call is signed over its nonce, and the script's door asks
the platform to **consume** it, one compare and swap from `claimed` to `spent`, before anything is
sent; a nonce that is not `claimed` (absent, or already `spent`) is refused. The `spent` record is
kept until the signature's window has passed, and only then removed, so a replay that reaches any
isolate inside the window finds it spent. An in-memory set in the script is only a fast path. No new
table, column or permission key is needed: the record lives in a store that exists, under a reserved
prefix like the lease's.

**Open questions**, with the answer this section's build takes. Each is the safer answer, written
here so it can be reversed by a later decision rather than discovered in code.

1. *Decided 2026-12-08, with the proposal:* the nonce lives in the connection's own state, under a
   platform-reserved key; no nonce store of its own and no new table.
2. *Answered in the build:* the window is the signature's, K-58's longest envelope lifetime plus the
   clock skew a verifier allows (120 s + 30 s = 150 s, `CONNECTOR_SEND_NONCE_WINDOW_SECONDS`), so a
   replay inside it finds the nonce spent and one after it finds the nonce expired or gone. A nonce is
   spent only for `send` (`CONNECTOR_NONCE_ROLES`). `activity` and the probes read and change nothing, and
   `sweep-connection` answers what the platform lands from its own call, so a replay of any of them
   reaches no one but the replayer. A nonce on those would add a round trip for no effect it guards. A
   role that gains an effect outside the platform joins the list.
3. *Answered in the build:* yes, where the provider honours one. The nonce is what a connector passes as
   the provider's idempotency key, so a replay that got past the platform is still deduplicated there.
   Microsoft Graph's `sendMail`, the one send today, has no such key, so nothing is passed for it.
4. *Answered in the build:* the consume is one call inside the platform (the script → the egress
   worker's `connector.substrat.internal` line → the control plane's `ConnectorSendNonceCalls` → one
   compare and swap on the connection's state). That is the path a credential injection resolve already
   takes, set against a send that is itself a provider round trip of hundreds of milliseconds. It is not
   measured: no send runs on a script anywhere, and the hop probe measures it once one does. Nobody runs
   a pass to remove `spent` records. The next claim on the same connection removes every record of that
   connection whose window has passed, so no alarm and no new phase in the scheduled pass is needed. A
   connection that stops sending keeps at most the records of its last window.

**Built, behind switches that are off everywhere.**

- **The claim.** `placedSend` places a send on the connector's script only where the registration
  declares a script serving `send` and `REMOTE_CONNECTORS` names the provider. Microsoft 365 declares none.
  D-81 holds on that path as it does for a probe (B16): the deployed script must declare, asked first and
  with no credential, that it enforces a binding carried in the call, and the send carries the credential's
  binding (`credentialBinding`). A script that does not declare it is never sent the credential, and the
  send is served in process through the guard.
  There, before anything leaves the control plane, it mints a nonce, builds the call carrying it, and
  claims it in the connection's state (`substrat:send-nonce:<nonce>`, `claimConnectorNonce` in
  control-plane-api). The claim is bound to the `send` role and to the SHA-256 of the call's canonical
  body (`connectorScriptCallBody` in contracts: the call parsed, then serialized). The router sends
  exactly those bytes, and a script rebuilds them from the call it read, framed or not.
- **"Signed over its nonce", as built.** The script holds no key, so it could not verify a K-58 envelope
  (§3.5: it declares no binding at all). The binding a signature would give is held by the platform
  instead. The claim records the digest of the exact body, the consume must present the same digest, and
  the platform is the one that compares them. A call whose message was changed under its nonce is refused
  (`mismatch`) and sends nothing. If the script later carries the router's verification keys (the
  stateful phase of §4 needs them for its door), the envelope can be added beside this without changing it.
- **The router** admits a `send` to a script only with a nonce, sets the call's connection on the
  dispatch policy (as a vertical's connection-level call already has it), and frames the message's
  attachments into the body as it frames a dispatch's.
- **The consume.** The script's door (`ConnectorSendNonceGate` in contracts) asks before it sends
  anything, with the nonce and the digest of the body it received. The egress worker answers the
  `connector.substrat.internal` line only for a dispatch into a `substrat-connector-*` script for one
  connection. It hands the control plane that policy as the caller, never what the script says about
  itself. The control plane's door (`consumeConnectorScriptNonce`) refuses a caller that names no live
  connection of its tenant for the script's provider, and then compares and swaps `claimed` to `spent` in
  that connection's state. The gate keeps what it consumed in memory as a fast path only.
- **The close.** When the call is over (answered, failed or thrown), the control plane spends a nonce
  still claimed, so a consume that arrives afterwards is refused.
- **Refused, each with a test:** a replay (`spent`), a nonce past its window (`expired`), another body
  or role under the nonce (`mismatch`), a nonce of another connection (`unknown`, since that connection's
  state never held it), a caller naming a connection outside its tenant, another provider's script or a
  vertical's dispatch (`caller`), and a consume after the call answered (`spent`). A connector's carried
  state may not name a `substrat:` key, so no carried call reads or writes a nonce.
- **Off:** the egress worker's door (`CONNECTOR_NONCES`, bound to the control plane's
  `ConnectorSendNonceCalls`) is bound in no environment, so every consume is refused `unavailable` and a
  script's door sends nothing. To turn a send on for one provider, it needs three things. The provider's
  registration declares a script serving `send`. Its script consumes through the gate before it sends, enforces the binding the call carries and declares so.
  And the binding and `REMOTE_CONNECTORS` are set in a reviewed change for that environment.

Until then, `send` is served in process, where no wire is crossed.
