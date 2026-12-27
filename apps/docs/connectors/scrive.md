# Scrive (e-signing)

Turns a signature request from the [protocol module](/engines/protocol/) into a real signing
flow at **Scrive**, authenticated with Swedish **BankID**.

::: warning Published, with two honest caveats a consumer must own
Both halves work and it now ships as a public package: a request becomes a started Scrive document
(**outbound**, verified against `api-testbed.scrive.com`), and a completed signature is recorded
back into the scope (**inbound**, via `reconcileScriveDispatch` on the [authority seam](/connectors/#the-seam-a-connector-plugs-into)).
It is a `0.x` release, which already signals an unstable surface, and two caveats travel with it —
neither in the connector code: **the consuming app must schedule the poll on a timer**
(`sweepScriveReconciliations` via `startPlatformSweeper` on node, or `definePlatformSweeperDO` —
a self-re-arming Durable Object alarm in `@substrat-run/adapter-cloudflare` — on Workers; see the
[scheduler](https://github.com/substrat-run/substrat/blob/main/docs/architecture/scheduler.md)),
and **BankID-to-sign is disabled on the testbed account**, so the real signing round-trip is
unverified. See [What's missing](#what-s-missing).
:::

## At a glance

| | |
|---|---|
| **Provider** | Scrive eSign, `se_bankid` authentication-to-sign |
| **Category** | E-signing & identity |
| **Status** | Published — both halves built (outbound + return path + poll driver); two caveats: the app must schedule the poll, and BankID is off on the testbed |
| **Package** | [`@substrat-run/connector-scrive`](https://www.npmjs.com/package/@substrat-run/connector-scrive) — public, `0.x`; npm carries the current version |
| **Consumes** | `protocol.signatures-requested`, `protocol.voided`, `protocol.signatures-cancelled`, `protocol.signatures-reminded` |
| **Registered with** | `registerFirstPartyConnector(host, scriveRegistration({ baseUrl }))` from `@substrat-run/control-plane-api` — one handler, registered once per event, handed one connection per delivery |

## What it consumes

The [protocol module](/engines/protocol/model) emits `protocol.signatures-requested` when an
app freezes a document and sends it for signature. This connector only answers when the
event's `method` is `scrive` — an app asking for BankID through another provider emits the
same event, and this must not answer for it.

The payload it reads is **fat by design** — a connector cannot read the app's tables, so
everything it needs travels on the event: the template key and version, the content hash, the
bound document hash, and the parties (each with a label, a `principal` / `external` kind, and a
`primary` / `counter` signature kind).

## The credential

The connection stores Scrive's **OAuth1 personal access credentials** — four parts:

```json
{ "clientId": "…", "clientSecret": "…", "tokenId": "…", "tokenSecret": "…" }
```

sealed at rest by the host's `SecretBox`. They combine into a PLAINTEXT signature header on every
call (`oauth_signature="<clientSecret>&<tokenSecret>"`); there is no token exchange.

::: tip Verified against reality
The connector was first written for OAuth2 bearer tokens, from the docs. A live call to the
testbed rejected that immediately — Scrive's UI labels "Client credentials" and "Token
credentials" are two *halves* of one credential, not two schemes. This is the
[connector seam's](/connectors/) "green means ready to check, never verified" caveat cashing
out, and why the connector carries an opt-in test that runs against `api-testbed.scrive.com`
when credentials are present.
:::

**A personnummer is never stored.** When a party signs with BankID, their Swedish personal
number is passed *through* to Scrive on the signing request and kept nowhere: it is `direct` PII,
and the protocol module deliberately records an opaque `DataSubjectId` as the signatory instead.
The provider needs the number; our tables must not have it.

## The flow

Given a `scrive` signature request, the connector:

1. **Renders an attestation sheet** — a one-page PDF naming the template, the parties, and the
   content hash the signature refers to. This is **not the contract**: rendering the real avtal
   belongs to the app that owns its content (see [What's missing](#what-s-missing)). The
   PDF writer is dependency-free and web-standard, and its text encoder *throws* on any character
   it cannot represent rather than substitute silently — PDF text is WinAnsi, where an unmapped
   character otherwise turns an em-dash into a euro sign on a document someone is about to sign.
2. **Creates the document** — `POST /api/v2/documents/new`.
3. **Attaches the file** — `POST …/setfile`. Separate from creation in Scrive's own API, which
   is what makes the no-file creation step possible.
4. **Sets the parties** — `POST …/update`. The API account holder is sent as a **non-signing
   author** (`is_author: true`, `is_signatory: false` → `signatory_role: "viewer"`), and
   **every party the app names signs as itself**. This is deliberate: Scrive binds the
   author party to the account holder and silently overwrites the name and email sent on it, so
   while the issuing party was the author, the account owner signed for whoever the app had
   actually named — and the return path, which refuses to attribute a signature when the
   provider's party name disagrees with the dispatched label, could never record it. The
   dispatch state records that the sender was sent (`senderParty`), because the reconcile matches
   the Nth signatory to provider party N+1. Each party's authentication method follows its
   `authLevel`: `strong` → `se_bankid`, `basic` → the connector's `defaultAuthMethod`
   (`standard` unless configured). And because every party is invited, **a party with no email
   or mobile is refused before egress**, and the error names the party by its label. Left to
   Scrive, the same mistake comes back as a positional `participant #2` error — an index into a
   party list the app never saw. A party may also carry a `signOrder` (a positive integer): when
   any party does, every signatory is sent with Scrive's `sign_order` (a party that named none in
   step 1; equal values are one step, gaps are only an order), and when none does the request is
   exactly what it was.
5. **Sets a capability callback URL** — an unguessable secret in the path, because Scrive's
   callbacks carry **no signature to verify**, so a callback can only ever be a *hint* to re-read
   the document, never a trusted fact.
6. **Starts it** — `POST …/start`. The document is now `pending` and the parties are invited.
7. **Records the dispatch** in a directory-side ledger (`putConnectorState`, keyed by the
   connection), carrying the document id, the frozen content hash, and each party's request id and
   signatory ref. Two jobs: a redelivery finds this row and **skips** instead of sending a second
   document, and the poll driver reads it to map a signed party back to the request it resolves.
   Directory-side because a connector runs *inside* the scope's dispatch and re-entering the scope
   actor deadlocks.

Retry is tuned for a contract, not a directory write: **8 attempts**, 5-second base backoff, up
to a 15-minute ceiling. Giving up on a signature after the executor default of five tries would
be giving up on a contract.

## Reminding the parties who have not signed

`remindSignatures` (`protocol/remind-signatures`) emits `protocol.signatures-reminded`, and the connector
calls Scrive's reminder, `POST /api/v2/documents/{id}/remind`, once for the instance's document. Scrive's
documentation: "Send a reminder invitation message to all signatories that have not yet signed". It takes
no signatory, so **the reminder is the whole document's**: it reaches every party who has not signed, and
that is why the operation is per instance and the module limits it to one a day. The documentation does
not say whether a party whose signing-order step has not begun is left out; this is **unverified**.

- **The event alone does not mean a reminder was sent.** It is the order. Scrive answers `409` when the
  document is no longer pending, which is a normal race (the last party signed between the event and the
  call): the delivery is settled at once, not retried and not failed, and the activity view's row shows
  **Last reminder: not sent — the document was `<status>` at Scrive**. Any other refusal (a 4xx), a 5xx or a
  transport failure is thrown as every call of this connector is: the platform settles a final 4xx failed
  and retries the rest. An app that must know reads the delivery's status and the row, not the event.
- **A retried delivery may remind twice** when the answer was lost after Scrive queued the reminder.
- A tenant with no live Scrive connection, a document never sent from here and one every party has
  signed are delivered and do nothing.

## Taking a document out of signing

An app takes a document out of signing in two ways: `voidProtocol` (`protocol.voided`) and
`cancelSignatureRequests` (`protocol.signatures-cancelled`, the renegotiation path). Either way the
published module cancels the pending requests, and the connector **cancels the Scrive document**
(`POST /api/v2/documents/{id}/cancel`), so no invited party can sign it any more.

- **Scrive answers 409** when the document is no longer pending, so the connector reads it back.
  `canceled`, `rejected` and `timedout` mean it had ended already. `closed` means every party
  signed at Scrive before the cancel landed: each request the instance did not record is shown as
  **needs attention** on the connection's activity view. Scrive then holds a signed agreement the
  instance refused, and a person has to decide what that means.
- **The dispatch row is settled** (`withdrawn`). The sweep stops polling it, no sealed copy is
  stored for it, and a signature Scrive reports on it is never counted as recorded.
- **A new request on the same instance goes out as a new document.** After
  `cancelSignatureRequests` and a fresh `requestSignatures`, the first document keeps its row in
  the activity view, marked withdrawn.
- **A request withdrawn before its document went out** (its delivery failing and retrying) is
  never sent.
- **Voiding a signed instance** leaves its closed document alone; there is nothing to withdraw.

Two things the connector deliberately does not do:

- **It does not tell the parties.** Scrive's API documentation does not say whether a cancelled
  document notifies the invited parties, so the app should not count on it. A party who was
  invited should hear from the app that the document was withdrawn.
- **It does not send the void reason to Scrive.** The cancel call takes none, and the reason is
  the app's own text.

An app deployed before this change gets the new registrations by upgrading the connector and
pushing again.

## Reaching the signature back

Once a party signs, Scrive changes the document status, and the connector records that signature
onto the protocol instance in the scope. Two ways to learn of the change; this connector is built
for the first, and the second is a later optimization on the *same* write-back:

- **Polling** — `GET /api/v2/documents/{id}/get` returns the full document and its status. This
  needs no ingress at all, which is why webhook transport
  ([#96](https://github.com/substrat-run/substrat/issues/96)) is *not* on the critical path.
- **Webhooks** — Scrive can POST on status change, but unauthenticated, so the callback URL is a
  capability and the body is never trusted. A webhook is an optimization over polling, not a
  replacement for it — even with one, the handler re-reads `…/get` and runs the same reconcile.

The write-back goes through the [inbound authority seam](/connectors/#the-seam-a-connector-plugs-into):
each reconcile is one call of the connector contract's `reconcile` role, for one ledger row: the
platform opens the connection where the row says and hands the call a scope stub from
`getConnectorScope` for the row's scope alone — the connection acting as itself — and it records the signature by invoking `protocol/record-signature`, gated on the
connection's own `protocol:record-signature` grant (visible in the permission diff). It runs as a
**top-level operation, outside any dispatch**, so re-entering the scope is safe; it re-checks the
provider-reported content hash against the frozen one and fails closed on a mismatch; and it is
idempotent across polls. `sweepScriveReconciliations` is the poll driver over it — it enumerates
the dispatch ledger (`listConnectorState`) and reconciles every outstanding instance.

The **timer** that calls the sweep now exists for both runtimes: `startPlatformSweeper` (node, a
self-rescheduling interval) and `definePlatformSweeperDO`
(`@substrat-run/adapter-cloudflare`, a self-re-arming Durable Object alarm — chosen over a cron
because an app pushed into a Workers-for-Platforms dispatch namespace gets no `triggers.crons`).
Both drive the same `runPlatformSweep` (the kernel's
[scheduler](https://github.com/substrat-run/substrat/blob/main/docs/architecture/scheduler.md) unit of
work), and the control-plane worker is deliberately not the home, because its scope DO is
module-less. The call site belongs in the app's own runtime — what remains is a *deployed*
app wiring one up with a live connection.

## What's missing

Most of the gaps found by building it have since closed. What is done, and what is left:

1. ~~**Recording the provider's document id / dispatch idempotency.**~~ **Done.** A redelivery once
   created a *second* Scrive document — duplicate legal paperwork to real signatories, the sharp
   correctness problem. The connector now records each dispatch in a directory-side ledger and
   skips if a prior one is found.
2. ~~**Recording a signature.**~~ **Done** via the
   [authority seam (#97)](https://github.com/substrat-run/substrat/issues/97): `reconcileScriveDispatch`
   records it as the connection, through `getConnectorScope`.
3. ~~**Connector state has no home.**~~ **Done** — the dispatch ledger above is that home
   (`putConnectorState` / `listConnectorState`).
4. **No document store.** There is still no place for rendered document *bytes*, which is why this
   sends an attestation sheet rather than the avtal, and why the real contract's rendering waits on
   the app plus a store.
5. ~~**Nothing schedules the poll.**~~ **Done — both triggers ship.** `startPlatformSweeper`
   drives the sweep on node, and `definePlatformSweeperDO`
   (`@substrat-run/adapter-cloudflare`) drives it on Workers: a singleton Durable Object whose
   alarm runs one `runPlatformSweep` pass and re-arms only after the pass settles — non-overlap
   by construction, and it works inside a Workers-for-Platforms dispatch namespace, where crons
   do not ([#96](https://github.com/substrat-run/substrat/issues/96), the poll path). For a
   hosted CP-less app the platform runs the whole pass
   ([#574](https://github.com/substrat-run/substrat/issues/574)): the control plane's scheduled
   sweep enumerates ITS connection directory (phase 1), the webhook ingress terminates on the
   control plane (phase 2), and outbound dispatch rides platform-requests (phase 3) — the
   app registers the connector as usual, its host routes each delivery as a
   `connector:scrive` intent, and the platform executes the same handler with the credential
   and egress the app must never hold.
6. **BankID-to-sign is disabled on the testbed account**, so `start` returns 409 for `se_bankid`
   and the real BankID signing round-trip (and Scrive's live `get` party shape and order) cannot
   be verified yet. The live test uses `standard` auth until it is enabled.

Because the return path landed, the connector no longer takes a required write-back callback: the
callback URL is now **optional** (polling is a complete strategy on its own), and where it is set,
a callback is only ever a hint to re-read — never a trusted fact.

## Testing without an account

`ScriveMock` implements the documented endpoints in memory, so the whole outbound lifecycle runs
without a Scrive account. What it proves is that *our shape* works — credential resolution,
egress, the document lifecycle, retry. It **cannot** prove our reading of Scrive's API is
correct, because it *is* that reading: same author, same misunderstandings, on both sides of the
call. A green suite means "ready to check against `api-testbed.scrive.com`", never "verified."
