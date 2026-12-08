---
description: "An app metering and invoicing its own customers, and the platform metering a tenant: what is counted, what is priced, and what (like storage) is measured but not yet priced."
---

# 14. Metering and billing

Two different subjects share these words, and mixing them up leads to wrong designs in both
directions:

- **An app billing *its* customers.** A support desk charging for AI answers, or a
  field-service firm invoicing hours and parts. That is domain logic, so it belongs in
  published modules and apps.
- **The platform billing a *tenant* for using Substrat.** Apps installed, published modules licensed,
  models called, storage held. That is platform logic, so it belongs in the control plane.

They share one principle, and it is the thread through this chapter: **count exactly, price
separately, and never let a price change a count.**

## Part one: an app meters its own customers

### Quantities, not prices

The metering published module records *how much*. It has no currency, no rate, no plan, and no idea
what anything costs. That line is drawn deliberately. One customer rounds differently, another
offers a volume discount, a third changes price mid-month. None of those decisions can be
wrong for *every* app, so by chapter 7's test none of them belongs in a published module. What
would be wrong for every app is losing a unit or counting one twice, so that is what the
published module owns.

A **meter** has a key, a unit, and a kind:

- a **counter** sums what is recorded (tokens used, messages sent);
- a **gauge** records a level and takes the maximum within a window, carrying the last level
  forward into windows where nothing was recorded (seats, stored documents).

A meter's kind and unit are **frozen** once set. A counter that later became a gauge would
reinterpret every entry already written.

### Recording, and the invariants that make it safe

```ts
// inside the vertical's own operation, in the same transaction as the work
recordUsage(ctx, {
  meter: 'ai.tokens.output',
  qty: String(outputTokens),
  subject: { entityType: 'conversation', entityId: conversationId },
  dedupeKey: `${turnId}:out`,
});
```

The published module is composed **by call** (chapter 7), and that choice matters here more than
anywhere. The usage entry commits in the same transaction as the work it measures. There is
no gap in which an answer was delivered and its tokens were not recorded, or the tokens were
recorded for an answer that rolled back.

What the published module refuses:

- **A replay with the same dedupe key** returns the original entry, marked as deduplicated,
  and emits nothing. **The same key with a different quantity** throws. That is not a
  replay but two different claims about one event, and one of them is wrong.
- **An entry dated inside a closed period** throws. Once a period is closed, its numbers
  cannot change underneath an invoice built from them.
- **An entry dated more than five minutes in the future** throws. The close horizon only moves
  forward, so an entry dated past a close that has not happened yet could end up counted by no
  period at all.
- **A negative gauge**, or an entry against an inactive meter, throws.

### Closing a period

`closePeriod` totals every meter over a window and freezes the result as **period lines**.
Closes are monotonic: a new period may not overlap one already closed. It emits
`metering.period-closed` with the lines in the payload, fat as chapter 5 requires, so a
consumer never has to read back. **Nothing schedules a close.** When a period ends is a business
decision (calendar month, contract anniversary, on demand), so it belongs to the app.

### Where the price comes in

The app holds the rate card, in its own table, with its own permission. The support-desk
reference app stores rates per meter with an effective date, and prices usage for display
by joining each entry to the rate in force when it was recorded. A rate change next month does
not reprice last month.

### Handing it to invoicing

Invoicing is the other half, and it is composed **by event**. An app or published module emits a
billable event, and the invoicing published module consumes it into the customer's single open **billing
basis**: the set of lines a real invoice will be issued from. Today it consumes three events:
a completed work order, a placed commerce order paid by invoice, and a closed timesheet period.

Each line copies its price from the event payload at write time, so last month's work is never
billed at today's price. A basis holds one currency, checked on every write. Once exported it is
**immutable**, which is why invoicing has no in-scope exports (chapter 5): nothing may call in
halfway through and change a basis the accounts already hold.

Two gaps are worth stating plainly:

- **Metering does not feed invoicing yet.** Invoicing does not consume `metering.period-closed`.
  The intended shape is for the app to price the closed lines with its own rate card and
  emit them as a billable event. On the invoicing side that is an additive new consumed event,
  designed and not built.
- **Nothing consumes the export event.** No accounting connector takes an exported basis today.
  The accounting connector that exists reads bookkeeping *from* the ledger and writes back only
  decisions about supplier invoices, and its write-back has a measured limit written down
  beside it.

Taking the money is a separate piece, and a first one exists. A Stripe connector opens a hosted
checkout through the **tenant's own** Stripe account and lands the outcome in the app as a
provider-neutral payment change. It is not connected to a billing basis: an app that wants a
paid invoice to settle a basis writes that join itself.

## Part two: the platform meters a tenant

### Meter, don't bill

The platform's rule is **count what can be counted exactly, label what cannot, store no
bill**. Usage is recorded as facts, and a figure that comes from sampling, such as requests,
says it is an estimate. Prices and margins are applied when someone reads, and nothing stores a computed
charge. So a pricing change never requires a data migration, and a count is never tangled
with a number that was a commercial decision.

The commercial design names four meters. Here is the state of each:

| Meter | Counts | State |
|---|---|---|
| **1. Base fee** | active tenants and active scopes | counted, live |
| **2. Published module licensing** | entitlements, grouped by key and plan, with expired ones counted apart | counted, live |
| **3. Usage** | platform-provided model calls, with tokens and list price | **counted**, and priced when read |
| | event history retained | measurable in the lake, and nothing reads it yet |
| | storage (scope databases) | **sampled daily** and read on demand, per tenant. Not priced |
| | API calls | **estimated** per day, per tenant, app and scope, from sampled traffic. Not priced |
| | hosted build time | **counted** per successful build, per tenant and app |
| | code reviews | **counted**, priced at zero beside what each would cost, with a daily spend limit per tenant |
| | what the platform pays for (rows, storage, CPU, requests, containers) | **counted** per closed day, per tenant, app and scope, and priced when read |
| **4. Network transactions** | orders flowing between tenants | not countable, because that flow does not exist |

Meters 1 and 2 are folds over the directory, computed on read and never stored. Operators see
them, and model usage, in the console's **Meters** view, with a per-tenant card on each tenant.

"Computed on read" has one hole, and it is about time: a fold over the directory answers for now,
not for a past day. So the platform now also **captures usage day by day**, because a past day
cannot be recovered later. One row per UTC day, tenant, app and scope counts requests, split
by status class and marked as estimates. One snapshot per UTC day and tenant records the meters:
status, scopes by status and by app, and every entitlement with its expiry. Both are taken
by the first pass of the day in one directory transaction. An app's **ownership** is kept as
a history of periods rather than a current owner, so a slug deleted and registered again by
someone else still bills the builder who owned it then. Nothing in billing rollups is pruned until
a retention period is decided.

### What the platform pays, per tenant, per day

Those meters count what a tenant *has*. What a tenant's work *costs* is a different question,
and until recently the platform could attribute almost none of its own infrastructure bill. Now
the scheduled pass keeps a **daily cost rollup**: one row per closed UTC day, per script, scope,
object class and billed dimension, holding cost inputs only. Rows read and written, storage and
database time come from exact aggregates; CPU and database requests come from sampled data and
carry their confidence interval. The provider's own analytics keep about ninety days, so a day not
rolled up in time is gone, which is why the rollup had to come before anything that reads it. Each
row is attributed through the directory to a tenant, an app and its owner *on that day*. An object
no scope was recorded for is reported apart, with no tenant, rather than guessed at.

The first measurement was instructive. Rows written were about 95% of the cost, and preview forks
about 84% of it, which is why previews now happen when you ask for one (chapter 10).

A scope is one Durable Object, and the provider bills rows per object, so its analytics cannot
tell an app's operation from the platform's own work in the same object: a fork's load, a
migration pass, a drain, a purge. So the scope host counts that itself, each statement's rows
read and written attributed to the entry that ran it, as one analytics point per invocation and
no rows of its own. That is what makes "your work" and "the platform's work" two numbers.

**The markup schedule turns cost into a price, at read.** It is data, not code: a default plus
overrides per tenant, per billed dimension and per kind (live or preview), the most specific row
winning. Rows are **dated and never edited**, so a past day is always priced at the markup in
force that day and changing a rate never reprices history. Staff change it, every change is an
admin-log row, and a change dated before today is refused. The seeded defaults are 100%, previews
at cost, and model calls at 30%. The builder studio used to carry its own 20% and now reads the
same row, so a studio model call is priced at 30%.

**Model calls have a second account.** The ledger below is self-reported by the app's model
host. Each closed day is folded against the provider's own gateway and inference analytics, per
tenant, scope and model, into matched, discrepancy, ledger-only and gateway-only rows. The ledger
is never corrected from either side; a gap is filed for staff, so it is visible rather than
silently closed.

### Entitlements: the licence, not the enforcement

An entitlement is a row naming a tenant and a key, optionally with a plan, a quota and an
expiry. The kernel enforces **presence and expiry**: a module whose key the tenant does not
hold is not registered, so its operations do not resolve (chapter 3). `plan` and `quota` are
**expression only**. A module can read them through `ctx.entitlement(key)` and act on them,
but **nothing in the platform enforces a quota**.

### Model usage, end to end

Platform-provided models are the one part of usage that is complete from call to price:

1. An app calls a model through the **model host**. That happens *around* an operation, never
   inside one, because a model call is a multi-second network round trip (chapter 4).
2. The host resolves the provider with platform-held credentials, makes the call, and builds a
   **usage line**: token counts, the list price computed on the platform's side from a generated
   rate card, and five attribution keys (tenant, scope, app, version, operation).
3. The app records that line through its own operation, which raises it as a platform
   intent, atomically with whatever the answer changed.
4. The platform drain checks that the line's tenant, scope and app match the scope it was
   drained from, so an app cannot bill a model call to someone else, and writes it to the
   directory. The write is idempotent on the request id and kept for 400 days.
5. When staff read the summary, each line is priced at the markup schedule's model-calls rate
   in force for its tenant on its day: 30% unless staff have set a dated row for it. Nothing
   stores the result.

Two attribution bugs were found by looking at the ledger and finding it empty. A hosted
app's usage line was labelled with its package name while the directory knows a scope by
its slug, so every hosted line failed the check in step 4 and nothing reached the ledger. And a
builder studio turn was metered in the studio's own scope rather than against the team it ran
for. Both are fixed: the line is filed under the scope's app, and a turn counts against its
team.

Two numbers exist, and both are correct. The platform's list price plus margin is what the
platform charges the tenant. The app's own rate card is what the tenant charges *its*
customers. Reconciling them is the tenant's business.

One known hole: an app that holds the models binding can call it directly, outside the
model host, and that call is not on the ledger. It does show up in the second account above, as
a call through the gateway with no ledger line, or as one nothing can attribute.

### Storage: the honest answer

**Storage is measured, not yet priced.** It is the sum of a tenant's scope databases, each
one's size as the Durable Object SQL API reports it (`page_count × page_size` on SQLite).
There are two readings of it.

The **stored** figure is in the console's Meters view and on each tenant's page. It covers
every scope that holds data, archived and suspended ones included, since their storage is
kept until they are reaped. The scheduled pass samples each scope at most once a day. A
serving scope is read only when another part of the same pass already woke it; a scope that
is not serving is read anyway, since nothing else wakes it. The pass keeps one sample per
scope per day for thirteen months, and a reaped scope's days stay for the same thirteen
months, so the month it was reaped in can still be billed. The figure says how many scopes it covers, how old its
oldest sample is and how many scopes' last read failed, and it is called a total only when it
covers every scope, none is failing and every sample is under two days old.

The **live** reading is a button on the tenant's page. It wakes every scope it reads, so it
waits to be asked.

What both leave out, and say they leave out:

- **Attachment files.** Attachment rows record their own byte size, but the bytes live in a
  blob store rather than in the scope. The stored figure keeps what those rows sum to beside
  it, as its own number per scope per day, never added into it.
- **Per-tenant D1 databases.** They are separate databases.
- **The lake's `bytes` column** (chapter 13), which records every event's serialized size as
  shipped. Summed per tenant after dedupe, it is exact, but it measures **event history
  volume**, not database size. It excludes a scope's current rows, its indexes, its
  attachments, and every row an update overwrote. It is a defensible basis for billing history
  retention, and it is not a storage meter.

A reading covers at most one page of the tenant's scopes and says when it is partial: a page
still to read, or a scope whose read failed. A sum is only called a total when a single page
covered every scope and every one answered. A walk over several pages never is, because the
directory can change between pages. The daily samples are what a GB-month figure would be
built from, but a storage line on an invoice still needs a decision: how to price days the
pass did not sample, or whether event-history bytes are the unit being sold instead.

### Requests are estimated, not billable

The router's per-request datapoints (chapter 12) are sampled. The daily capture above turns them
into a figure per day, and every such figure says it is an estimate. That is good enough to draw
a chart and not good enough to put on an invoice. A read emits no event, so the spine cannot count
API calls exactly either.

### What a tenant sees

The dashboard's **Billing** page shows a team its real entitlements and its metered usage, to
owners and admins: sampled database bytes, estimated daily requests, and model calls with the
tokens the provider reported, plus a chart by day with requests and tokens stacked by app.

Below that, **Platform usage** shows what the team's usage on the platform would cost: per day,
split by app or by live and preview, priced from the daily rollup and the markup schedule, with
each meter named and the one a day mostly went on explained. Code reviews show the same: what
they would cost, and what was charged, which is nothing while the reviewer is in preview. These
are prices, and nothing takes payment for them: meter, don't bill.

The care is in how each figure describes itself. Every number names its coverage, whether it is
an estimate, how fresh it is and whether it is a lower bound. **Absent data is never drawn as
zero.** A model call whose provider reported no tokens adds to the call count and adds no tokens,
and a day with no reading is hatched rather than plotted at zero, because those are different
facts. Empty, unavailable, truncated, loading, failed and "you are not an owner" are six distinct
states on the page.

No payment provider is integrated on the platform's side, no invoice is generated, and nothing
takes payment from a tenant. The platform counts, and the operator bills from those counts
outside the product.

## The shape, once more

In both halves a billable count is exact, deduplicated, and written in the same transaction or
intent as the thing it counts; what is sampled, like requests, is labelled an estimate and kept
off an invoice. The price is applied later, by whoever owns the commercial decision:
the app for its customers, the platform for its tenants. What is missing is also the same
in both halves: the hand-off from a closed count to a document someone pays.

---

**Next:** [Operating it →](/book/15-operating-it)
