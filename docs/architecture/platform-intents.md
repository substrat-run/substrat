---
status: built
layer: kernel
description: How a sandbox-clean app requests a privileged platform action.
---

# Platform intents — how a sandbox-clean app requests a privileged platform action

> **Target architecture — this document describes today's shape.** The target changes who delivers
> an intent after it commits ([target §5](../target-architecture.md#5-delivery-the-broker)) and
> which credential an app holds
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).
> Whether each change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** **built** — the durable pull, the router kick and the sweep backstop run in
production (#444, verified against the prod cron). · **First consumer:** Manyfold self-serve
site creation (`multi-scope-manyfold.md` M3) · **Related:** #303 (outbound policy), K-27 (apps
reach the platform only through the router), K-31 (the platform owns provisioning).

## The problem (general, not Manyfold-specific)

A hosted, **sandbox-clean** app sometimes needs to cause a **privileged, platform-owned
mutation** — provision a sibling scope, request more quota, bind a custom domain, provision a
tenant-store — **on behalf of a user it has authorized with its own roles**. Today it cannot,
and every obvious way to let it erodes something load-bearing:

- **It has no upward channel.** `assertSandboxContract` ([`deploy.ts`](../../packages/control-plane-api/src/deploy.ts))
  refuses `CONTROL_PLANE`/`service`/`dispatch_namespace` bindings — an app reaches the
  platform "only through the router (K-27), never a service binding." Its only secrets are the
  **global** `PLATFORM_SECRET` and `ROUTER_SECRET` (the same value in every app), so a
  secret it holds can never *identify* it, and accepting that secret inbound would authorize
  "any app" as "the platform."
- **A synchronous outbound call erodes the sandbox.** Giving the app a URL + `fetch` to the
  control plane means an injected endpoint, an egress hole (the outbound policy #303 is still
  undecided), and a credential to mint/rotate — spending the isolation invariant for one feature.

Site creation is merely the **first** instance of this shape. The right answer is a *general
primitive*, and it should not cost the sandbox contract.

## The idea: apps don't push to the platform — the platform pulls from them

Substrat already has this pattern. An app records intent in its **own** DO; a platform
component drains it and acts with `HostAdmin` authority. That is exactly how **executors** work
today — the scope DO's `pendingExecutorEvents` is a *read* in the DO, and "executors run on the
COORDINATOR, not here: they act through `HostAdmin`, which is outside this DO"
([`scope-do.ts`](../../packages/adapter-cloudflare/src/scope-do.ts) ~L802). The outbox
(`_substrat_outbox`) → delivery (`_substrat_deliveries`) → coordinator-side effect is the same
shape.

**Platform intents apply that shape to platform lifecycle actions.** An app enqueues a typed
intent in its scope DO; the platform drains it and executes with `HostAdmin`. The decisive
property: **identity is inherent, never asserted.** The platform is reading *a specific scope's
DO*, so it already knows `(tenant, scope)` — there is no secret to identify the caller, no
tenant to derive from a claim, nothing to forge. The intent's authority comes from *where it
physically lives*.

```
vertical operation (after its OWN permission check):
    ctx.requestPlatform({ kind: 'provision-sibling', payload: { slug, name, owner } })
        │  kernel writes _substrat_platform_requests  (this scope's DO, spine — module code can't)
        ▼
platform drains it (knows THIS scope's tenant inherently) ──▶ host.provisionScope + provisionInstance
        │                                                        └─▶ /internal/provision ─▶ M2 site registry
        ▼
result recorded on the request row; the app polls and the new site appears
```

Nothing here is an outbound call. The app writes to its own DO (allowed) — the sandbox
contract is **untouched**.

## Latency: durable pull, router-kicked, sweep-backstopped

> **Target architecture — the target replaces the delivery path.** A broker per (tenant, app) takes
> ownership of an intent right after commit. The router kick and the 15-minute sweep stop being how
> an intent is delivered ([target §5](../target-architecture.md#5-delivery-the-broker)). The intent
> record and `ctx.requestPlatform` stay.

While an app runs broker-live, the scheduled pass leaves young intents with the broker even if the
scope's wake has not asked for a drain. Outside that broker window, the usual K-69 scope-wake check
applies. Both holds yield once the scope holds 16 pending rows (`PLATFORM_REQUEST_HOLD_CEILING`, half
of the 32-intent cap) so the scope can keep accepting intents during delivery trouble. The number is
fixed: a scope whose caps are lifted (below) is drained by the drain itself from 16 pending rows on,
judged by its whole pending count, which every page of the drain's read carries.

The caps are lifted for the apps the broker delivers for (B18, owner decisions 2026-12-08 and
2026-12-11). The uploader binds `SUBSTRAT_INTENT_CAPS=broker` on every app's script at each upload; the
issuer whose mail the broker carries is never bound, and a script uploaded before the uploader bound
every app keeps the caps until its next upload. A scope in shadow, of a named environment or not told
yet keeps the caps. A scope of a bound app stops refusing at `MAX_PENDING_PLATFORM_REQUESTS` and
`MAX_PENDING_CONNECTOR_DISPATCHES` only while its intents are its broker's, and it then refuses at
nothing. Every control-plane read of a scope's pending intents is bounded however many it holds: the
drain reads them in pages (#4183) of at most 50 rows and 1 MiB of stored bytes, a larger row read
alone (a Durable Object row is at most 2 MB), so one answer stays near 6 MiB, or 12 MiB for one such
row, even after JSON escapes a control character sixfold (#4193),
and the connect doors read the one request they redeem by id. Until #4183 the drain listed every
pending row in one Durable Object RPC, and a lifted scope refused at a ceiling of 256 rows and 4 MiB
to keep that read bounded; both are gone. A kind is a handler's name, so `ctx.requestPlatform`
refuses one over 256 UTF-8 bytes (`MAX_PLATFORM_REQUEST_KIND_BYTES` in contracts) in every scope, as
a parse failure. A kind the platform builds itself, such as a `connector:` delivery's, does not pass
that parse. The lift holds only with the platform's broker
bound, which the uploader does only for a version whose recorded `platformBroker` says so, and the
scope told `live` for production's broker (`intentCapsLifted` in the kernel, which both adapters
call; the pure host takes `intentCaps: 'broker'`). Off, shadow and a named environment's scope keep
the refusal unchanged, and so does every scope while the setting is unset, which is the default.
The drain kick and the pass are unchanged: a crowded scope's young intents are still run by the
drain itself, which only drains more.

A `provision-reconcile` intent settled while its app runs broker-live includes `deliveryPath` in its
journal result. `broker-kick` means the drain ran with a broker's kick and `drain` means the ordinary
drain settled it. This field identifies the runner even when the scope was already up to date. Older
results and results written with broker-live off omit the field.

Successful connector dispatches also include `deliveryPath` in the journal result during broker-live.
The control plane supplies it for both platform and namespaced connectors. The event payload
does not determine the path, and a pending retry records the path only once a delivery succeeds.
A sent `send-email` intent, a landed `sweep-runs` intent, a recorded `model-usage` intent, a
delivered `peer-invoke` intent, a settled intent of the provisioning family (`provision-sibling`,
`provision-child`, `archive-scope`, `provision-tenant`, `set-entitlements`) and an applied relay write
(`connection-bind`, `connection-unbind`, `connection-revoke`, `connect-link-revoke`, `mail-in-address`) record it the same way,
from the drain's own context: an intent that waits for a retry records none until it is settled
`done`. A `connect-provider` intent records none: the platform's consent page settles it when a
person redeems it, and a drain only leaves a fresh one alone or settles an expired one `failed`.

Naive pull is too slow — the hosted control plane runs the platform sweep from its
`scheduled()` handler on a cron of **every 15 minutes** (`*/15 * * * *`,
[`apps/control-plane/wrangler.jsonc`](../../apps/control-plane/wrangler.jsonc)). It binds no
[`PlatformSweeperDO`](../../packages/adapter-cloudflare/src/platform-sweeper-do.ts); that
alarm-driven, kickable trigger exists for a deployment that wants one, and the `intervalMs: 120_000`
in its docstring is a wire-up example, not the hosted cadence. The sweep is the *safety net*, not
the trigger. So real latency is "how fast we kick a drain," and a platform component sits right in
the request path to do so: **the router.**

Three layers, each doing one job:

1. **Durable queue (reliability).** The intent is a committed row in the scope DO. It cannot be
   lost; it will execute even if every fast path fails.
2. **Router kick (interactivity).** The app returns its response with a header flagging
   "I enqueued a platform request" (e.g. `x-substrat-platform-request: 1`). The router, already
   relaying that response and already knowing `(tenant, scope)` from routing
   ([`router worker`](../../apps/router/src/worker.ts)), fires `ctx.waitUntil(promptDrain(tenant, scope))`.
   This is **router→platform, not app→platform** — the app made no outbound call. The
   intent executes in **seconds**.
3. **Periodic sweep (backstop).** The existing 15-minute sweep gains a platform-request drain
   phase, so a missed kick still lands — within a quarter of an hour, not seconds.

## The pieces

### 1. The intent record — `_substrat_platform_requests` (spine, per scope DO)

```sql
CREATE TABLE _substrat_platform_requests (
  id            TEXT PRIMARY KEY,              -- ulid; the idempotency key
  kind          TEXT NOT NULL,                 -- 'provision-sibling' | 'request-quota' | …
  payload       TEXT NOT NULL,                 -- JSON; validated by the platform handler for `kind`
  requested_by  TEXT NOT NULL,                 -- the principal from ctx (audit; NOT re-checked below)
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | done | failed
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  result        TEXT,                          -- JSON, e.g. { scopeId } once done
  requested_at  TEXT NOT NULL,
  settled_at    TEXT,
  mail_due      TEXT                           -- a settled mail's next step (§3b)
);
CREATE INDEX _substrat_platform_requests_pending
  ON _substrat_platform_requests (status) WHERE status = 'pending';
```

The partial index (#4282) is what every read of the pending rows takes: the drain's page, the caps,
the scope's alarm. Settled rows stay in the table and are not in the index. Nothing in a kernel
scope deletes them, whatever their kind, the `sweep-runs` reports of its own scheduled work included
(#4282 was filed assuming that settled rows are pruned). An app that keeps a journal of its own
prunes it by its own rule (§3e).

**One kind is pruned (#4282): the platform's own `sweep-runs` reports.** A report that settled `done`
has landed in the directory, which is where it is read, so the scope's copy goes after seven days
(`pruneSweepReports`), at most 500 rows each time the scope files a new one. A pending report, a failed
one and every other kind stay.

**A report is filed for a schedule's idle run once a window, not once a run.** A schedule run that went
ok, emitted no event and asked the platform for nothing is held back by the scope that files the
report: while the last row it filed for that schedule is younger than the window, the run writes nothing.
The window is an hour (`SWEEP_IDLE_HOLD_MS`, less one pass) when the report says its sweeper pulses a
scope whose pass ran only such runs (`idlePulse`), so the scope's liveness is the pulse and not a filed
row, and ten minutes (`SWEEP_IDLE_HOLD_LEGACY_MS`) otherwise. A failed run, a run that did something, a
first run and a new version are filed at once. The customer dashboard's schedule panel reads the newest
row, so a schedule that stopped while its sweeper keeps running is shown overdue after its cadence plus
about an hour (`overdueGraceMinutes`), not its cadence plus fifteen minutes; a stopped sweeper is silent
after 32 minutes, as before.

It is **spine** — written only by the kernel (module code may never write `_substrat_*`), read
and settled only by the platform drain.

**Being spine, it is also reached by subject erasure (#1600).** Nothing ever deletes a
request somebody made — that retention is the point of `ctx.platformRequests` and
`listPlatformRequestHistory` — so a payload holding a person's data would otherwise outlive their erasure indefinitely, here
and in every copy taken from the scope afterwards. `HostAdmin.shredSubject` therefore redacts
this table alongside the outbox, on the same Tier-1 line (kernel-design.md §13.1): the payload
is replaced by an obviously-redacted tombstone rather than nulled, because the column is `NOT
NULL`; `last_error` goes with it; so does a non-NULL `result` — a connector handler's return is
the provider's answer about this person — replaced by the same tombstone, and `last_failure` is
nulled so the redaction note is not captioned as the provider's words (#1632); a still-`pending`
intent is settled `failed` in the same statement, so nothing is ever handed a tombstone to drain; and the row itself stays, so the
journal still shows that something was asked of the platform, by whom and when. Which intents
are selected is the outbox's own predicate applied to whatever `DomainEvent` the payload
embeds — which today means the `connector:<provider>` family, the one kind that carries a whole
event by design.

That is also why **settling an intent is a compare-and-set on `status = 'pending'`**. The drain
reads pending rows, runs a handler, then settles, so a settle can arrive after an erasure has
redacted the row — and settling by `id` alone put a provider's reply, which can quote the
person, back into `last_error` on a row whose payload had just been emptied. Nothing legitimate
is refused: the drain only ever reads pending rows, so every settle targets one that was
pending when it was read.

### 2. The kernel verb — `ctx.requestPlatform`

A new `OperationContext` method, sibling to `ctx.emit`/`ctx.check`/`ctx.link`:

```ts
ctx.requestPlatform({ kind: string, payload: unknown }): string  // returns the request id
```

Called by an app operation **after its own permission check**, in the same transaction as
the operation. The kernel records the row (stamping `requested_by` from `ctx`) and returns the
id so the app can report "pending" and the app can poll it. **The kernel does not interpret
`kind`** — it is an opaque, durable, typed queue, exactly as the outbox is agnostic to event
types. Intent vocabulary is the *platform's*, keeping the kernel domain-free (three-layer rule).

### 2b. The kernel read — `ctx.platformRequests` (#618)

> **Target architecture — the target removes the cap as a refusal.**
> `MAX_PENDING_PLATFORM_REQUESTS` and `MAX_PENDING_CONNECTOR_DISPATCHES` refuse today and are what
> module code has to write against until every tenant is switched to the broker
> ([target §5](../target-architecture.md#5-delivery-the-broker)).

The write had been a first-class verb since day one and the read was nothing, which meant a
app could ask the platform to do something and then had no supported way to learn whether
it happened. An app showed a contract as "out for signature" while its `connector:scrive` intent
had been `failed` for a fortnight.

```ts
ctx.platformRequests({ kind?: string, status?: PlatformRequestStatus, limit?: number }): PlatformRequestEntry[]
```

Synchronous, scope-local (it is this scope's own spine table), newest first. Rule 3 already
permits a projection read of `_substrat_*`, but a hand-rolled `SELECT` pins an app to a
private schema — this is the stable shape, returning the same `PlatformRequest` the platform
settles. Read-only by construction: the kernel owns every write to that table, so an intent's
status is only ever the platform's answer.

**A row that does not decode is named, never thrown for the list** (#1588, #1637). Every read of
the journal returns a list, so a strict decode let one bad row hide every other intent on the
scope. Only a restored dump can hold one: `importDump` replays rows verbatim, and no column has
a CHECK constraint. The reads tolerate it at two depths.

- **Content.** A JSON column or nullable scalar that does not decode comes back empty (`null`,
  or the `{ system: 'undecodable' }` requester). The row is still a `PlatformRequest`, and
  `decodeError` names the column.
- **Identity.** An id, kind, status, attempts or `requested_at` that does not decode has no
  honest empty value. The row comes back as an `UndecodablePlatformRequest` instead. It holds
  those five columns as stored, as text, plus `decodeError`, and carries no content: named, not
  carried, the same grammar as `withheldEvent`. Narrow with `isUndecodablePlatformRequest`.

The drain runs no handler on either kind of bad row. It settles each one `failed`
(`validation_failed`, platform origin), except an identity row whose stored id is not a ULID:
the settle route parses the id, so nothing can address that row. The drain decides this on the
id itself, never on a caught settle error, which would also swallow an outage. It leaves the row
pending, reports it as `PlatformDrainReport.unsettleable`, and drains the rest of the queue past
it.

The pass's fleet `platform-request` sweep row reads `failed` while any such row exists, and the
sweep report's `platformRequestUnsettleable` names each scope, in the `platform-sweep` log line. **The row keeps one of the
scope's `MAX_PENDING_PLATFORM_REQUESTS` slots** until an operator repairs it, in the SQL console
or with a corrected dump.

### 3. The drain-executor (platform / control plane)

> **Target architecture — the target replaces the drainer.** The control plane stops being the
> drainer of every scope's messages ([target §5](../target-architecture.md#5-delivery-the-broker)).

A registry of `kind → handler`, run in two places that share one code path:
- **the prompt scoped drain** (router-kicked, one scope), and
- **a new phase in `runPlatformSweep`** ([`platform-sweep.ts`](../../packages/kernel/src/platform-sweep.ts)) — the backstop, all scopes.

For each `pending` request the handler runs with `HostAdmin` authority. `provision-sibling`:
parse the payload (Zod), and — reading *this* scope's DO, so the tenant and the parent scope are
known — mint the sibling scope id **once** and write it to `result` before provisioning
(two-phase, like previews/snapshots), then `provisionScope` + `provisionInstance` for the sibling
under the same tenant + app, and mark the row `done`. Failure increments `attempts`, records
`last_error`, and leaves it `pending` for retry. Idempotency key = the request id; the
pre-recorded sibling id makes a retried provision a no-op (K-31).

### 3b. `send-email` — an intent that reports back as an event (#2102)

Email was the first intent whose outcome an app must *act on* without a domain effect to
watch. Module code calls `requestEmail(ctx, mail)`, which writes a `send-email` row with
the operation, so a rolled-back operation sends nothing. The control plane's handler
(`packages/control-plane-api/src/email-intent.ts`) routes it to
the platform's sender, or the tenant connection whose `MailSender` covers `from`. The caller
needs no relay proof here, because the drain read the row out of the scope that wrote it.

Five additions to the general mechanism, each usable by later kinds:

- **A settle can write one event.** `settlePlatformRequestIn` (kernel, shared by both
  adapters) writes a kernel-authored outcome event (`email.sent`, `email.refused`,
  `email.dead-lettered`) in the settle's transaction. It does so only when that settle moved
  the row out of `pending`, so a repeated settle writes nothing. The scope then dispatches the
  event to its consumers. The settle route accepts only the types in `platformOutcomeEvent`,
  so it cannot be used to write an arbitrary event. The payload carries no address or provider
  prose; the full refusal stays in `last_error`, which erasure reaches.
- **A handler can defer.** A `deferred` outcome means the handler did not try on this pass, so
  nothing is settled and no attempt is counted. The email handler keeps its earliest next try
  in `result` (`Retry-After`, else a doubling backoff from 30 s, capped at 30 min) and defers
  until then. Without this, the router's kick after every intent-writing operation would
  retry a throttled mailbox as fast as the app writes. Within one pass, a sender that
  answered `429` is not tried again.
- **Its own bound.** `MAX_EMAIL_SEND_ATTEMPTS` (10) is well under the drain's ceiling. When a
  send reaches it, the handler settles the send itself and writes `email.dead-lettered`, rather
  than leaving the give-up to the generic ceiling, which writes no event.
- **A spent daily quota is waited out (#4374).** The platform's sender has one quota a day for the
  whole account. Ten attempts last about three hours and the quota is back within a day, so a mail it
  refuses waits up to `EMAIL_QUOTA_WAIT_MS` (48 hours from the request) and counts only the first
  refusal as an attempt. After that it is dead-lettered and `last_error` says the quota was still spent.
  One call per pass asks the quota again. At most `EMAIL_QUOTA_WAIT_ROOM` mails of a scope wait (8, a
  quarter of its pending cap), oldest first, so the app's other requests keep their places. Mail past
  that, mail with `clearOnSettle` (a link or a code) that names no `expiresAt`, and mail from a tenant's own
  address keep the ten attempts. A mail with `expiresAt` (#5488, at most 48 hours ahead, judged by
  `requestEmail`) waits for the quota as any mail does, and is refused (`email.refused`) once that time has
  passed, whatever kept it, so a link or code is never sent late. The time is read when the row is picked up and again right before the
  send. The link or code stays in the waiting request until the mail is sent or the time passes, and a settle
  clears it either way. The platform must be on this version before an app sets the field: an older one refuses
  the whole mail as invalid, for good.
- **A part of the quota is kept for sign-in mail (#4374).** With `PLATFORM_MAIL_DAILY_QUOTA` set on the
  control plane, one object (`MailQuotaDO`) counts what it sends as the platform over the last 24 hours,
  and an app's mail stops at `APP_MAIL_SHARE` (80%) of the number. An app's mail is then refused with the
  service's own code for a spent quota, so it waits as above. Mail of
  an app that provides `oidc-issuer`, and the platform's own, goes on until the service refuses. Mail that
  other workers of the account send is not counted. Off by default, and a count that cannot be read never
  stops a mail.
- **Each tenant's app has a share of it (#4374).** With `PLATFORM_MAIL_APP_SHARE` set as well, an app's
  mail for one tenant is also counted in an object of its own over the same 24 hours, and waits as above
  once that app has sent its share: a fraction of the quota, at least one mail. The setting is a comma list
  of a fraction for every app and `<app id>=<fraction>` for one, such as `0.25,acme/todo=0.5`. An app with
  no fraction, an issuer's mail and the platform's own have no share. Unset or `off`, no app has one; a
  value that does not parse is logged and names none. Staff read the platform's count at
  `GET /api/mail-quota`, and the failure digest says it once a day at 80%.
- **One drain at a time per mail.** Two drains can read the same pending row: a scheduled pass
  beside a kick's, or a pass started twice. The settle keeps one outcome, but by then both have
  sent. So the handler runs under a claim (`oncePerIntent`) at the scope's drain object, which every
  drain can reach whatever bundle the app runs. A drain that finds the mail claimed defers it. The
  object also keeps a sent mail's outcome for seven days, written before the settle, so a lost settle
  is answered from there and nothing is sent again.

**Sent twice rather than never.** A claim ends by itself after five minutes. A drain that dies before
sending therefore delays the mail, and one that dies between the provider's answer and the note of it
has it sent a second time. Neither provider documents a key that would close that gap. Where the
object cannot be reached, the mail is sent without a claim. `connect-link-send` runs under the same
claim.

**Personal data.** A `send-email` row holds a recipient's address and a message, which is the
case §13.1 limit 7 warns about: an intent kind carrying a person directly. `requestEmail`
therefore takes the recipient's `subjectId` and stamps `piiClass: 'direct'` beside it. The
intent redaction's kind-agnostic walk already matches that pair, so erasing the subject
tombstones the row and cancels it if it is still pending. A send without a `subjectId` is not
linked to anybody.

**The message goes when the send is over, for every mail.** A confirmation link, a password reset or a
sign-in link is a credential while it is valid, and nothing deletes a request. So the kernel replaces the
subject, the bodies and the attachments of a `send-email` row, and the subject and message of a
`connect-link-send` row, with a `_substratCleared` marker naming what went and when. No flag asks for it. It
happens in the transaction that moves the row out of `pending`, whichever way it ends: sent, refused,
dead-lettered, settled inert on a preview (#2005), given up at the ceiling, or settled "not carried" by a copy
(#1686). Every settle writer runs it: `settlePlatformRequestIn`, the Durable Object's event-less settle verb,
and `settleCopiedWork`. `clearOnSettle: true` (#3568) is still accepted, and is what `clearAlso` needs: it
names `fromName`, `attachments` or `about` to go at once too. The outcome event never carried the message. A
cleared payload fails `sendEmailRequest`, so it can never be sent as mail. Module code still writes no
`_substrat_*` table.

**Who it was to, and why it failed, go 14 days later.** Until then the row answers the two questions somebody
asks about a mail: was it sent to me, and why not. After `MAIL_PERSON_DAYS` the row keeps what the code lists
to stay (`MAIL_FIELDS`, `MAIL_RESULT_KEPT`): the sending address, `about`, the requester, the times, the status,
the outcome's code and the provider's message id. `last_error` then says that the reason was cleared. The
recipient's address is taken out of an error before it is stored at all (`withoutRecipient`). An error it cannot
be taken out of is withheld whole, and the request settles like any other.

- **How a row says where it is.** `mail_due` on the row: NULL is no step taken, an instant is when the second
  step is due, `done` is nothing left, `unreadable` is a payload that does not parse, which is left whole. The
  mark is on the row, so a load, a copy or a rollback takes it along. A partial index holds the mail that still
  has a step to come, and mail that still waits, which each read leaves out: a condition on `status` would have the
  index's build load every stored mail in full, at a scope's first wake. A row settled by a version older than the column has no mark, and counts as stored mail.
- **When.** At least 14 days, until the scope is next visited: `clearSettledMail` runs on the retention prune's
  visit, in the scope's own hour. A scope the platform does not visit, a suspended one, keeps them until it does.
  A visit takes at most `DUE_MAIL_PER_VISIT` rows, and each mail settled takes two due ones with it, so a scope
  that sends more than its visits clear does not fall behind. The visit's prune is committed first, so a failure
  here is logged by the scope and costs the prune nothing.
- **Stored mail** is mail settled before the scope ran a version with this. The first visit of a scope's hour counts it, and the pass
  logs one `settled-mail` line with the figures. It is cleared only while the control plane's `CLEAR_STORED_MAIL`
  is `on`, at most `STORED_MAIL_PER_VISIT` rows a visit, after what is due and under its own limit. A scope with a
  lot of it takes days. Switched off again, stored mail stays as it is and newer mail goes on being cleared.
- **An erased row** keeps what the erasure wrote and is only marked done. **A pending row** is never touched,
  whatever it waits for: a retry, the daily quota or its sender. Every statement checks the status itself.
- The scope owns the work: `clearSettledMail` takes the time, the limits and what to do with stored mail. The
  pass's visit is only today's caller. In the target the scope's own alarm makes the call (K-69).

Where the message is kept, copy by copy:

| Copy | Keeps the message? |
|---|---|
| The intent row, while pending | Yes. The platform reads it to send. |
| The intent row, once settled | No. The recipient and the error's text stay for 14 days, then go. |
| The outbox and the outcome event | Never. The outcome payload carries no address and no message. |
| The delivery broker (K-74; `broker_messages.body`, which every dead letter is) | No, and no recipient. A mail is handed off already cleared, since no receiver reads an intent's body: the live receiver reads the intent's state and asks for a drain, which sends from the row in the scope. |
| A dump, export, snapshot or fork taken while pending | Yes, in that artifact, for as long as the artifact is kept. A copy loaded from it settles the intent "not carried", which clears the copy's row. |
| The platform's failure records | No, and neither the recipient nor the sender's answer: a record about a mail says the code, the stage and the request. An older record's answer goes after 14 days, under the same switch as stored mail. |
| A backup or dump taken after the settle | What the row held when it was taken, for as long as the artifact is kept. |
| Durable Object point-in-time recovery | Yes, for the storage's recovery window. Restoring to a bookmark taken while pending brings the row back pending. |
| SQLite free pages | Possibly, until the page is reused. Neither adapter runs `secure_delete`. |
| Logs | No. Neither the kernel, the drain nor the email handler writes a payload into a log line. The local `devMailOutbox` writes each mail to a `.eml` file and logs its subject line; it is a development tool and runs nowhere hosted. |
| The lake | No. Tier 2 ships outbox rows, and the directory lake carries drain counts. |
| The provider | Yes. What a provider keeps of a sent message is outside the platform. |

Retry classification follows the drain's rule (`isTerminalDispatchFailure`), read through the
`cause` a tenant send's 502 carries, so the provider's own status decides. Delivery is at least
once: if a send succeeds but its settle is lost, the mail is sent again on the next pass.

### 3b-2. `deliver-logout` — an issuer's logout, posted to one app

An issuer inside a Durable Object may not reach an app's hostname, and has no retry. So it asks by writing:
`{ scopeId, logoutToken }`, the app's scope and the signed OpenID Connect logout token for that app's client. The handler
(`packages/control-plane-api/src/logout-intent.ts`) posts the token to `/api/auth/backchannel-logout` there.

- **No address in the payload.** The scope must belong to the tenant the row was read from; another tenant's and an
  unknown one are refused with the same words. The hostname is an active one from the directory, a platform name before
  a custom domain. Redirects are not followed.
- **Outcomes.** A 2xx is done. So is a 404 (an app not rebuilt since it could take one) and an app with no active
  scope or hostname. A redirect and any other 4xx are final. A 5xx, a 408, 423, 425 or 429, and no answer are retried
  after 30 s, doubling to an hour, until `DELIVER_LOGOUT_WINDOW_MS` (24 hours) after the request. No retry starts later,
  so a token valid for longer than that from the moment its row is written covers them all. Repeating one is harmless:
  an app ends only sessions made up to the token's `iat`.
- **Nothing waits for a dead app.** The drain runs these after everything else it listed. One attempt ends after 5 s, an
  app that is down is not called again in the pass, and past 10 s of logouts the rest wait for a later pass.
- **The token is shown nowhere.** Every settle clears it, with no flag to ask, and no view shows it while the row is
  pending (§3j). No error text quotes the app's answer or a thrown message.
  An issuer with a journal of its own has to clear it in its own settle, with `clearedIntentPayload`.

### 3c. `provision-reconcile` — a scope asking for its own reconcile (K-69)

A platform-authored kind, like `sweep-runs`: `ctx.requestPlatform` refuses it from module code. The
scope's host writes it on the first wake on a version it has not asked about, after a migration pass
that succeeded, and never from a copy (`docs/architecture/scheduler.md`, "On wake, beside the
batch"). The payload names the version the scope woke on, and is informational: the handler
reconciles against what the directory says the scope runs, and settles `up-to-date` when the receipt
already matches. A refused reconcile is a thrown handler, so the intent stays `pending` and the next
drain retries it, up to the attempt ceiling. The ask takes one slot of the shared 32; a journal at its
cap asks on the next wake instead. A later wake on the same version reads the settled row and asks
again when it gave up or was answered for another version (a drain that ran before the promote's
serving pointer moved), at most three times a version. The handler reads the directory and writes the
receipt as its own actor (`RECONCILE_ON_WAKE_ACTOR`), so the admin log says which path reconciled an
install.

### 3d. `connect-provider` — a request a page redeems, not the drain (#3374)

An app asks for a provider consent round with `requestConnect(ctx, …)` and redirects its user to
the platform's page for the request (connections.md §3.5.3, *Asked for by writing*). The page, not the
drain, reads the row out of the scope and spends it. So the kind's drain handler never runs the
request: it answers `deferred` while the request is fresh, and settles it `failed` once it has expired,
with `expected` set on the outcome so the give-up files no ops-failure row. An abandoned request holds
its pending slot until the first drain after it expires.

### 3e. An app with no kernel scope host keeps its own journal (#3374, decision (e))

The drain reads a scope through its deployment's `/internal/platform-requests` routes (the pending
read, the journal, the settle), never through the kernel directly. So an app that runs no kernel
scope host can ask by writing too, by answering those three routes over a table of its own with the
kernel table's columns and rules. The Auth Server is the one that does (`demos/auth-server/src/platform-requests.ts`):

- **What it writes.** Each mail a hosted issuer sends (a reset, a verification, an invitation, a
  sign-in code) is a `send-email` row with `clearOnSettle`, sent by the ordinary `send-email` handler
  above. A standalone issuer, which the platform never provisioned, still sends through its own
  `EMAIL` binding.
- **The same rules.** Pending oldest first, a settle that is a compare-and-set on `pending` counting
  one attempt, and the kernel's `clearedEmailPayload` run by the settle that ends a send. The outcome
  event the drain hands a settle is dropped: the issuer has no outbox and no consumer for it, and the
  outcome stays on the row, as with a vertical-host too old to know the field.
- **Its own bounds.** It refuses at 256 pending rather than the kernel's 32, because an issuer's mail
  comes from many people at once, and a refused send fails the request as a refused relay call did.
  Settled rows are pruned after 30 days on the next write, and a person's erasure deletes every row
  addressed to them.
- **The kick.** The issuer object flags its response with `x-substrat-platform-request` when the
  request wrote a row, so the router asks for a drain as it does for a kernel scope. A row written
  outside a router-served request (the bootstrap administrator's verification mail, at provision)
  waits for the pass.
- **Handed to the delivery broker while live (#3695, K-74).** The drain's pending read tells the
  issuer its tenant's broker mode (`?broker=`, `deliveryOfScope`), since it has no scope wake to be
  told on; a kernel scope ignores the parameter, and `shadow`, from a control plane from before, is
  off. While the issuer's mail is live ([Auth Server mail](#auth-server-mail)), each row it writes past the live fence is handed
  to the app's broker after the request, carrying its id, kind and time and nothing else: the
  address, the subject and the link or code stay in the journal for the drain that sends them. The
  handoff stores its retry before it calls, runs it from the issuer's alarm on the kernel's back-off,
  and is idempotent by id at the broker. Not live, the issuer hands off nothing.

### 3f. The relay writes — asked for by writing (#3374, decision (d)(1))

Four writes an app's worker used to make by calling up with the shared credential are intents
now. Module code writes each after its own `ctx.check`, with a helper from `@substrat-run/kernel`:

| Helper | Kind | Replaces | Outcome events |
|---|---|---|---|
| `requestConnectionBind` | `connection-bind` | `/internal/connections/bind` | `connection.binding-applied`, `connection.binding-refused` |
| `requestConnectionUnbind` | `connection-unbind` | `/internal/connections/unbind` | the same two, with `action: 'unbind'` |
| `requestConnectionRevoke` | `connection-revoke` | nothing (#4828: no relay ended a scope's own connection) | `connection.revoked`, `connection.revoke-refused` |
| `requestConnectLinkRevoke` | `connect-link-revoke` | `/internal/connections/connect-links/revoke` | `connect-link.revoked`, `connect-link.revoke-refused` |
| `requestMailInAddressChange` | `mail-in-address` | `/internal/mail-in/address` (`request`, `rotate`, `revoke`) | `mail-in.address-applied`, `mail-in.address-refused` |

The control plane's handlers (`relayWriteIntentHandlers`, `control-plane-api`) run each relay's own
core. Two inputs the relay took on the caller's word are read from where they cannot be forged:

- **The scope** is the one the drain read the row from. The relay needed a caller the egress hop
  proved. A row in the scope's own journal is the stronger proof, so each core is handed a proven
  caller.
- **The principal** is the kernel's `requestedBy` stamp. A bind, an unbind, a connection's revoke and
  a mail-in act record a person (`boundBy`, `revokedBy`, `createdBy`), so a requester who is not a
  principal (a schedule, a consumer) is refused. A link's revoke only takes something away and records nobody, so any requester may
  ask for it.

**What the journal keeps.** No payload or result carries a credential. The mail-in address is a
capability that delivers into the scope, so a request or a rotation settles `{ action, active }` and
its event says whether the scope holds an address, never which. A screen reads the address when it
shows it, through the proven-caller read (`action: 'get'`, decision (d)(2)). A bind's `result` is the
binding as the connector stored it, which is never a secret. A `mail-in-address` payload holds its
`allowlist` (addresses or `@domain`s) only while the row is pending (#3374). The directory's address
record is where the list is kept and read; the row's copy has no reader once the request settles, and
no `subjectId` an erasure could find it by. So every settle clears it, with no flag to ask: the same
writers that clear a mail that asked (#3568, above: `settlePlatformRequestIn`, the Durable
Object's event-less settle verb, `settleCopiedWork`) replace it with the `_substratCleared` marker,
keeping `action`, and a broker handoff passes it on already cleared. A request with no allowlist is
left as written. A cleared payload fails `mailInAddressIntent`, so no drain can run it again.

**A connection's revoke** (#4828) reaches only the scope's own connection (`owner: 'scope'`); the
tenant's, another scope's and an unknown one are refused alike, as `not_found`. It takes the
binding's landing key back and drops the binding, takes back every other key the connection holds in
the scope, then revokes it, which deletes the sealed credential and the connector's state; the row
and its audit entry stay, without the credential, naming the person who asked (`revokedBy`) beside
the relay actor. A binder with no unbind does not hold the revoke back: its key is taken back, and
the binding it could not remove is recorded as a failed binding change. A part-way failure leaves a live connection that a
repeat finishes, and the scope's own connection already revoked answers revoked again.
`connection.revoked` is written only once the directory reads the connection revoked. A connector
sweep still running on it is refused its next state write, so it lands no state afterwards. The
sealed credential still exists in the directory's backups until they age out: the daily copies and
point-in-time recovery. An app that tells a person the login is deleted is right about the live
directory, not those copies.

**Outcomes.** The event payloads carry the request id, the attempts, and on a refusal the taxonomy
code and the relay's status, never its prose (that stays in `last_error`). A relay's refusal (a 4xx,
or 501 for a provider with no binder) is final. Anything else is retried with a doubling wait from
30 s, capped at 30 minutes and deferred between, so a kick after every operation does not burn
attempts. The handler gives up itself at 10 attempts, writing the refused event with `gaveUp: true`
rather than leaving the give-up to the generic ceiling, which writes none. The six types are
kernel-authored, so `ctx.emit` refuses them from module code.

**At least once.** A write whose settle is lost runs again. Bind, unbind, a link's revoke and a
mail-in request are idempotent. A rotation's repeat is caught by the address's own time: a live
address no older than the request was made since the scope asked, so the handler does not rotate
again.

**What is not an intent, and why.** Storing a pasted credential (`/internal/connections/upsert`):
its payload is the credential, and an intent row is in every dump, fork and recovery window of the
scope. Its replacement asks by writing without carrying the value, §3h; the relay is retired. Minting a mailed connect link is not a relay
write either: its URL carries a state the platform signs for the link's life, up to thirty days, so a
result holding it would be a bearer credential at rest. It has its own replacement, §3g.

The relay routes are retired (K-58 step 7). Each answers 410 `application/problem+json` naming the
helper above, acts on nothing in the body, and writes a `relay-refused` log line with the reason
`retired` when an app calls it. The one action left on `/internal/mail-in/address` is the read
(`action: 'get'`), for the proven caller alone.

### 3g. A mailed connect link — the platform mints it and mails it (#3374, decision (b))

`mintConnectLink` (`@substrat-run/vertical-host`) called `/internal/connections/connect-links` up with
the shared credential and got the link's URL back, which the app mailed itself. Decision (b): the
app writes a request, and the platform mints the link and owns it. Because the URL is a bearer
capability, the platform also **mails** it, so the URL never reaches the scope:

| Helper | Kind | Replaces | Outcome events |
|---|---|---|---|
| `requestConnectLink` | `connect-link-send` | `/internal/connections/connect-links` | `connect-link.sent`, `connect-link.send-refused` |

The payload is the relay's body without the caller's identity, plus the mail: `provider`, `to`,
`subject`, `message` (plain text), and optionally `fromName`, `returnUrl`, `subjectRef`, `ttlSeconds`
(7 days by default, 30 at most) and `subjectId`. The control plane's handler (`connectLinkSendHandler`,
`control-plane-api`):

- **Mints** the link with the relay's own core (`mintConnectLinkUrl`): the app from the directory,
  a preview or fork refused, the `returnUrl` held to the hostname map. The link's `createdBy` is the
  kernel's `requestedBy` stamp, so the requester must be a person acting as themselves: a schedule, a
  consumer or an impersonated principal is refused.
- **Mails** it through the platform's own sender, as `send-email` does with no `from`, and only for an
  app holding the email-sender capability. The message is the app's words, escaped for the
  HTML part; the platform appends the link and its expiry.
- **Settles** `done` with `{ linkId, expiresAt, messageId }` and writes `connect-link.sent`, whose
  payload names the link by id. That id is all the list (the proven-caller read) and the revoke
  (`connect-link-revoke`, §3f) take. No row, result, retry state or event holds the URL or the state.

**Retries.** A refusal of the mint (a 4xx) is final. A mail the sender refused for good is final too,
and the handler revokes the link it minted, so nothing nobody holds stays openable. A transient failure
waits (`Retry-After` when given, else a doubling wait from 30 s capped at 30 minutes) and is deferred
between. The minted link's id rides in the retry state, so a retry signs and mails the **same** link
rather than minting another; a link revoked, used or expired meanwhile ends the request refused. At 10
attempts the handler revokes the link and gives up with `gaveUp: true`. A mail accepted whose settle is
then lost is mailed again for the same link: the row still opens once.

**Always on.** The setting that held it off until production had proven it is gone (#3374). The relay
route is retired (K-58 step 7).

### 3h. A pasted credential — the platform's form takes it (#3374, decision (b); #3476)

`upsertConnection` (`@substrat-run/vertical-host`) called `/internal/connections/upsert` up with the
shared credential and the value a person had pasted into the app's own screen. An intent cannot
carry that value (§3f). Decision (b), and the write-only door of broker RFC §8: the app writes a
request that names no value, and the person types the value into a page the **platform** owns.

| Helper | Kind | Replaces | Outcome events |
|---|---|---|---|
| `requestConnectCredential` | `connect-credential` | `/internal/connections/upsert` | `connection.credential-stored`, `connection.credential-refused` |

The payload is the relay's body without the value and the caller's identity: `provider`, `fields` (for
a provider the platform runs; a namespaced provider's are its serving declaration's), and optionally
`label`, `externalAccountRef`, `grants` (refused for a namespaced provider), `owner`, `returnUrl`,
`subjectRef` and `ttlSeconds` (15 minutes by default, 30 at most). The harness redirects the browser to
`connectCredentialUrl`. Like `connect-provider`, the kind is settled by a page, never by a drain:

- **GET** renders the form for a pending request read out of the scope's own journal, and spends
  nothing. A requester who is not a person acting as themselves, a provider with a consent round or
  none the platform runs, a namespaced provider its serving version does not declare, a `returnUrl`
  this scope does not answer on, and an expired request are refused, spending the request with
  `connection.credential-refused`. The form sets a per-request `__Host-` cookie and carries the same
  random token.
- **POST** is refused, storing and spending nothing, without that pair or from another origin. Only
  the fields the form asked for are read; a required one left empty shows the form again. The value
  goes to the upsert relay's own core (`relayConnectionUpsert`) with the options its route gave it and
  the scope proven, so the preview refusal, the scope-own rules, the account keying and the probe
  before the store (#605) are the relay's. Stored, the intent settles `done` with
  `connection.credential-stored` (`connectionId`, `created`); a provider's refusal (`422`) or another
  refusal settles it `failed` with `connection.credential-refused`; a deployment that cannot store or
  probe now (`503`) spends nothing. Every outcome is a page of the form's own, with a link to the
  vouched-for `returnUrl`, never a redirect: a browser holds a redirect answering the form's POST to
  the form's `form-action 'self'`, so a 303 to the app's origin would be blocked.
- **The drain** leaves a fresh request alone and settles an expired one `failed` as expected with its
  event. The form's setting is gone (#3374): the form is always served.
- **A named environment given connections of its own** (D-83, #3530 step 6) has its request settled
  inert, as a preview's is, unless `ENVIRONMENT_OWN_CONNECT_CREDENTIAL` is `on`. The page reads the
  same switch and the scope's reach before anything else, so it refuses such a request (and any other
  scope's that is not an install) without spending it, whether or not the drain has reached it yet.
  On, the drain leaves it to the form, and the upsert core stores it only as the environment's own (`owner: 'scope'`),
  never the tenant's. `connect-provider` and `connect-link-send` stay inert in an environment either
  way: both end at the platform's one consent callback, which stores the tenant's connection.

The value is never written to the intent row, its result, an event, an error or a log line: the
page answers a failure it did not expect with a fixed sentence (on a submission, that the outcome
could not be confirmed, since the failure may follow the store) and logs only that it happened. A
refused store leaves a fixed sentence per status on the row, never the provider's answer, which can
quote the value. The settle carrying `connection.credential-stored` is retried while it fails
transiently, and sent without its event only when the app's platform surface refuses the event (a
`400`). A namespaced provider's candidate probe is the app's own connector code, handed the value
to check it, as on the relay; an unreachable provider not keyed on its account is stored unverified,
as on the relay (#605). A
double submission stores twice, the second a rotation of the first with the same value, and one
settle lands. The upsert relay is retired (K-58 step 7); its core is the form's.

### 3i. A queued call to another app — it reports back (D-90)

A `peer-invoke` intent (#1706) ends with an event in the scope that asked, written by the settle as a mail's
is (§3b). `peer-call.done` and `peer-call.refused` carry the request id, the target app and operation, the
attempts, the taxonomy code of a refusal, and `gaveUp` when the drain's ceiling ended it. Never the answer,
nor the sentence of a refusal: both stay on the row, read with `peerInvokeAnswerOf`. The handler keeps the
drain's generic ceiling, so it hands the give-up's event over beforehand (`gaveUpEvent`) and the drain
writes it on the pass that reaches the ceiling.

An app built before the event types refuses a settle that carries one, with a `400`. The drain then settles
without it, for every kind: the outcome is on the row, and the work does not run again.

### 3j. What a person may see of an intent

A payload is whatever the app wrote, and some hold a message or a token. So every door that shows the journal to a
person goes through one allowlist by kind, `packages/contracts/src/platform-request-view.ts`: a kind names the payload
and result fields that show, a kind not named there shows none, and `_substratHidden` stands beside what is left when
something was left out. The row's own columns always show: kind, state, times, attempts, who asked and the error. A mail
shows its addresses, never its subject, text or links, pending or settled; a masked export is the one place
where the addresses are fakes. A connector delivery shows its event's
envelope; the content is in the event's own history.

| Door | What it does |
|---|---|
| `GET …/intents` | The view above |
| The table browser | The same, for the journal's rows. The working tables of a copy in progress are refused |
| The SQL console | A statement over the journal may name neither `payload` nor `result`, nor select `*` |
| An export, masked | The same view, for every kind, then the masking pass: a mail's addresses get the fakes they have elsewhere in the file (the two mail kinds, by row) |
| A full export, and a backup read over HTTP | A message kind (`send-email`, `connect-link-send`, `deliver-logout`) is reduced and the rest is whole. A reduced row fails its kind's parse, so a restored one is refused, never sent |
| The delivery broker's dead letters and queue | An intent's row is reduced the same way; an event's is the app's own data |

The control plane applies it, so it holds whatever version an app is on. The drain, the app's own code
(`ctx.platformRequests`) and a stored backup read or keep the row itself. A new kind that support should be able to
read adds its fields to that file.

### 4. The router kick

The router recognises a generic response header ("this scope has a pending platform request") and
fires a fire-and-forget scoped drain for that `(tenant, scope)`. It is **generic**: the router
never learns "site creation" — it only knows "drain scope S," and the control-plane handler
interprets the `kind`. Wiring the router → drain path (a binding to the sweeper/control plane) is
an implementation detail below.

The kick goes to the control plane's `RouterKicks` entrypoint. A binding to a named entrypoint is
the proof of who calls, so no credential travels with it, and an upload can declare no such binding.
A router without the binding (dev, self-host, a regional router) sends no kick, and a kick that fails
is not asked again another way: the sweep drains the scope.

**Where a kicked drain runs, and how a backlog drains (#3365).** The control plane hands a kicked
scope to that scope's own drain object (`PlatformDrainKickDO`), which runs the drain from its alarm,
never inside the router's `waitUntil`, whose ~30 s cut a drain off with a connector call in flight.
A drain re-lists the scope's intents until it finds nothing new, its rounds or its two-minute budget
run out, trying each intent at most once. After each round that settled something, the scope routes
the connector deliveries a full room left due (`/internal/platform-requests/route-due`). A drain that
stops with more to do runs again at the end of the object's two-second window. Kicks within one
window cost one drain and a trailing one.

A drain that throws (its app or the directory did not answer) keeps what it was asked for and is tried
again after a wait that doubles with each failure in a row, up to fifteen minutes. Only a drain that runs
through starts the steps over. The object ends with its scope: a run that reads the scope's record as
`reaped` calls no app and deletes the object's alarm and everything it stored. A record that could not be
read says nothing about the scope, so the ask is kept at those steps.

An archived or suspended scope can come back with its intents. Its drain object keeps the ask, does not
call the app for it and reads the record again a day later. Unarchiving or unsuspending the scope kicks the
object as its last step (`afterScopeReturns`, a host option both adapters run), so the kept ask runs then
and not at that day's end. A suspended tenant holds its scopes the same way, and making it active again
kicks each of its active scopes. Events asked for the lake are still shipped while a scope is held.

The scope's own wake is answered `pass` for its intents while it is held, so it stops asking instead of
asking every fifteen minutes. An ask reads only the scope's record, which says `active` under a suspended
tenant, so there the first ask is answered `scope` and the second `pass`, once the drain between them has
read the tenant. What waits is then the drain object's: the run after the return comes back by itself for
an intent it left pending, at the steps below and for as long as one is pending. A scope still being
provisioned is held too, but its activation kicks nothing, so it goes on asking.

A kick that does not reach the drain object is not tried again at once: the object may be overloaded, which
another call makes worse. The scope goes on asking instead, and a held scope is answered `pass` only when its
drain object took the kick. Two kicks have no ask of the scope's behind them, a return from a hold and a failed
request staff made pending again: one of those that is lost is tried once more 15 seconds later
(`DRAIN_KICK_LATER_TRY_MS`), after the caller has its answer. That try is not stored: where it is lost too, or the
worker stops before it, the request waits for the platform's next look at the scope, which is up to a day away once
the scheduled pass is gone.

**What a broker's drain leaves pending (K-74).** An intent can stay pending for hours: a provider's
`Retry-After`, or a person who has not given consent. Where the app is broker-live, the drain object
that ran the broker's kick comes back for it by itself after 15 seconds, one minute, four minutes and
then every fifteen, until the scope has nothing pending or the app is no longer live. Another kick
does not start these over, and while the scheduled pass still runs the app's old intents
(`DELIVERY_DRAIN_RETIRED` does not name it) the fifteen-minute ones only look whether any is left:
an intent has 100 attempts, counted for one run every fifteen minutes. The wait is
stored before the drain runs, so one cut off is come back for too. The kick's answer says so
(`brokerKept`), and the broker then counts the intent as handed over. One built before that answer
counts it as failed: five in a row pause the app's other intents, and after eight it gives up, which
loses nothing, since the object still comes back. Where `DELIVERY_DRAIN_RETIRED` keeps the pass from
running an intent older than the hold, the pass hands it to the same object. That covers one no broker
was told of: raised before the app was live, or by a new install before it first heard that it is.

A scope learns that its app is live from the answer to its own wake, and hands its broker only what it
commits after that. So the wake that hears it asks once more, as a broker would, for the intents still
pending. Without that ask a new install's first intent waits out the hold (`BROKER_LIVE_HOLD_MS`, ten
minutes) and then the next kick or pass.

Routed connector deliveries have a room of their own, `MAX_PENDING_CONNECTOR_DISPATCHES` (32). It is
kept apart from module intents and `sweep-runs` reports, and neither counts against the other. A
scope whose caps are lifted (B18, above) has no room to fill: a routed delivery is always routed, and
a connector backlog takes nothing from `ctx.requestPlatform`, which refuses at nothing either. A
delivery that finds the room full is
not an attempt. It stays due, and the call, the scope's sweeper
pass and a connection being connected or rotated each ask for a drain. Staff re-drive a `failed`
connector intent or a dead-lettered executor delivery with `POST /tenants/:t/scopes/:s/redrive`,
which is audited as `redriveDelivery`.

### 5. The scope wakes itself (K-69, step 4)

The router's kick covers a request the router served. An intent enqueued anywhere else (a consumer,
a settle's follow-up, a peer call) and every event bound for the lake waited for the `*/15` pass,
which visits every active scope to look, whether it has work or not. Under
[K-69 (no scheduled walk over tenants)](../decisions/K-069-nothing-iterates-over-every-tenant-on-a-schedule-work-starts-from-an-event-or-the-owning-object-s-alarm.md)
the scope asks instead (`packages/adapter-cloudflare/src/scope-wake.ts`):

- After every commit (`settleCommitted`, which every committing door runs), the scope reads by index
  whether an intent newer than the last one it asked about exists, and whether an event of its own is
  unshipped. Either arms the scope's one alarm, shared with the live reaper, earliest wins: two seconds
  for an intent, five minutes for the lake, which coalesces a busy scope's shipping.
- The alarm checks again and, if the work is still there, posts the router's kick body to
  `/internal/drain-scope` with `events` and `source: 'scope'`, over the door its upload bound, or over the
  `CONTROL_PLANE_URL` and the `PLATFORM_SECRET` minted for its script alone. Without them nothing is armed.
- The answer's `wake` says who owns each phase. `scope`: the scope's drain object (`PlatformDrainKickDO`)
  drains it, and the scope looks again after one, two, four, eight and then every 15 minutes while
  the work stays. `pass`: the pass drains it as always, and the scope makes no retries, since an
  intent's attempt ceiling is counted in drains at the pass's cadence; for the lake, it asks no more
  for an hour. A control plane that predates the answer reads as `pass`.

The intent phase is the scopes' wherever the control plane binds the drain object, with no switch:
it ran behind `SCOPE_WAKE_PHASES=platform-requests` in production from 2026-12-11, and the switch
was removed after the wait. The lake is the pass's, fixed in code (`LAKE_DRAIN_OWNER` in
`apps/control-plane/src/scope-wake.ts`): a scope's own kick for it is answered `pass`, and nothing
changes for it but that kick (but under `LAKE_PASS_NET=on`, for a scope the pass leaves outside its own hour, the answer is `scope` while its drain can ship, and `pass` again for one holding only rows the lake refuses). `SCOPE_WAKE_PHASES` once named whether the scopes owned it too
(`events`), and it is no longer read, whatever value an environment still holds. Handing the
lake to the scopes would first need the `unwoken` split below for events, which the lake's check
never had; the lake leaves the pass per install through its broker instead (K-74, A6,
`DELIVERY_BROKER_LAKE`). The intent phase runs in check mode in the pass: work younger than an hour
is left to its scope and counted `held`, older work is drained as before and counted `rescued` (a
lost alarm, a drain that keeps failing), and each pass logs the counts as `scope-wake-check`.

For intents, check mode holds only where holding can delay an intent and never fail an operation
(#3461). A scope's drain object remembers when the scope's own wake last asked for its intents
(`source: 'scope'`), and the pass holds an intent only if that ask came after the intent was
requested. That ask's drain runs every pending intent, and the wake keeps asking while one stays.
An intent no such ask covers is drained by the pass as before check mode and counted `unwoken`.
These are mostly apps on an adapter that does not wake itself, whose intents made outside a
router-served request would otherwise wait the full hour and fill the scope toward the cap. And
no hold applies in a scope that already holds half of `MAX_PENDING_PLATFORM_REQUESTS`; those
intents are counted `crowded`, since `ctx.requestPlatform` refuses at the cap. `unwoken` falling to
about zero is the evidence that the pass's phase can be replaced. Replacing the
pass's phase with a safety net over a due index is the next step; until then the walk still reads
every scope, so the idle cost falls only when that lands.

## Authorization & isolation

> **Target architecture — the target replaces the shared credential.** Calls down to an app
> carry a signed envelope, an app holds public keys only, and its few calls up to the control
> plane move to its outbox
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).

- **Authorization is the app's.** It calls `ctx.requestPlatform` only after checking its own
  role (Manyfold: the tenant-wide `admin`, or a `manyfold:manage-sites` permission). The platform
  does **not** re-check a domain permission it does not own; it records `requested_by` for audit
  and applies **platform** policy (quota, entitlement) at drain time — the natural gate.
- **Isolation is the platform's, and inherent.** An intent physically lives in one tenant's scope
  DO. The platform executes it against *that* tenant — it never reads a tenant from a claim. A
  app can only write intents to scope DOs it owns, so it can only ever cause actions for its
  own tenants. A buggy/hostile app's blast radius: extra scopes for tenants that already run
  it, bounded by quota. **No global secret, no outbound channel, no cross-tenant reach.**

## First consumer — Manyfold site creation (M3)

- A Manyfold permission (`manyfold:manage-sites`, held by the owner/admin) + an operation
  `manyfold/request-site` that checks it and calls
  `ctx.requestPlatform({ kind: 'provision-sibling', payload: { slug, name, owner } })`.
- Worker `POST /api/sites` invokes it, returns `202` + the request id, and sets the response
  header that triggers the router kick.
- The `provision-sibling` handler provisions the sibling → `/internal/provision` → the M2 site
  registry records it.
- Manyfold UI: **New site** → `POST /api/sites` → "creating…" → poll `/api/sites` (M2) → the new
  site appears → switch to it.

## Non-goals

- **Not general synchronous RPC.** Intents are fire-and-forget with polled results, for occasional
  privileged *lifecycle* actions — not a hot-path request/response channel.
- **No tenant naming by the app.** Identity is inherent to the DO; an app can never target
  another tenant.
- **No relaxation of the sandbox contract.** The app stays purely inbound. This is the whole
  point.

## Resolved decisions (implementation-ready)

- **Router→drain wiring.** The router gets a **service binding to the control-plane worker** (it is
  privileged platform infrastructure, not a sandbox-clean app, so a service binding is
  legitimate — the same pattern the dashboard already uses). On seeing the
  `x-substrat-platform-request` response header from a dispatched app, it fires
  `ctx.waitUntil(cp.drainScope(tenant, scope))` against the drain on the control plane
  (the router's own door, `RouterKicks`), which runs the drain-executor scoped to that
  one scope. Best-effort: a failed kick is caught by the 15-minute sweep.
- **Result delivery.** v1 relied on the **domain-observable effect** — `provision-sibling` completes
  when the site shows up in the M2 registry, so the app polls `GET /api/sites`. The generic form
  landed with **#618**, when the first intent kind with no observable domain effect arrived:
  a `connector:<provider>` delivery that fails leaves the app's own state (a contract in
  `pending_signature`) looking exactly like success. Three reads, one journal:
  `ctx.platformRequests` in the app (2b above), `ScopeHost.listPlatformRequestHistory` for the
  platform, and `GET /tenants/:t/scopes/:s/intents` on the control plane — which is what the
  dashboard's integration detail renders, `lastError` **verbatim and untruncated**. What it shows of a payload is
  §3j's.
- **Retry classification (#618).** `pending` means *try again*, and a handler that throws gets it by
  default — correct for a provider outage, wrong for a provider's refusal. A **4xx carrying a
  status** (`isTerminalProviderError`, `packages/control-plane-api/src/provider-error.ts`) settles `failed` on
  the first attempt: it is the provider telling the caller its request is wrong, and attempt 101
  sends the identical bytes. 5xx, timeouts (408), locks (423/425) and rate limits (429) stay
  retryable, as does anything with no status — an unclassifiable failure must never be settled
  terminally. Every terminal settle now also lands an **ops-failure row** (`stage: 'terminal'`),
  the same visibility the attempt ceiling already got.
- **Intent-kind registry + validation.** The platform holds a `Record<kind, { schema, handle }>`
  (registered where `runPlatformSweep`'s connector sweepers are). The drain parses `payload` with the
  kind's Zod schema and runs `handle` with `HostAdmin`; an **unknown kind or a parse failure marks
  the request `failed` with a clear `last_error`** — never a silent drop. The kernel stays agnostic
  (opaque `kind`/`payload`), mirroring the outbox.
- **Backpressure.** Two bounds for v1: `ctx.requestPlatform` **refuses when the scope already has N
  pending requests** (the operation fails, surfacing to the user; a broker-live scope of an app
  whose caps are lifted refuses at nothing, B18, #4183), and the drain processes a
  **bounded batch per scope per pass**. For `provision-sibling` specifically, the per-plan site
  quota (the M1 gate) is the real limiter. Sophisticated per-tenant rate limiting is deferred.
- **Ordering.** **Unordered** per scope (each request is independent + idempotent). Site creation
  needs no ordering; if a future intent kind does, it carries its own sequencing in `payload`.

## Why this is the right long-term shape

It resolves the tension that broke every other design: **sandbox purity vs. interactive latency.**
Durable pull keeps the app purely inbound (the invariant intact); the router kick gives
seconds-scale latency; the sweep guarantees delivery. It is **general** — one primitive for every
privileged action an app needs — and it reuses the machinery the platform already runs
(spine queue + coordinator-side execution + the kickable sweeper). Site creation is intent #1.

## Auth Server mail

The Auth Server keeps its own mail journal. Its broker hands off the intent id, kind and time and reads back only the status. The control plane's existing per-scope drain still sends the mail and settles the same journal row.

The live receiver is off by default. To prepare it, set `AUTH_SERVER_MAIL_BROKER_APP` to the exact registry app and `AUTH_SERVER_MAIL_BROKER_SERVICE` to this environment's control-plane Worker service. Serve the selected app again so its broker gets the platform-supplied service binding. With both set, every primary production install of that app is told live; no other setting selects it (K-74). Only primary installs can use this receiver. The issuer acknowledges its live mode on a pending read and supplies the last intent id owned by ordinary drain. Older deployments, earlier mail and requests that do not acknowledge the mode stay with drain.

The broker kick, the router kick and the reserve pass for the selected app use the same per-scope drain object. A retry rereads the intent before asking for a kick. A mail that settled before a broker acknowledgement was lost does not send again. As with ordinary drain, this is not a provider deduplication guarantee if a provider accepted a send and the platform never learned the outcome.

To cut back without replacing the app, unset `AUTH_SERVER_MAIL_BROKER_SERVICE` and keep `AUTH_SERVER_MAIL_BROKER_APP` in place. The service declines subsequent live kicks and the same drain object accepts the work by its ordinary path.
