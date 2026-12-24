---
id: D-88
date: 2026-12-09
layer: plan
title: "A team uses 5 USD a month free; past it, changes need a card on file, and usage over it is charged monthly at the markup schedule's price"
status: accepted
aliases: []
amends: [D-30]
tracking: ["#3186"]
---

# D-88 — A team uses 5 USD a month free; past it, changes need a card on file, and usage over it is charged monthly at the markup schedule's price

> **Decided by the owner on 2026-12-09.** These decisions replace #3186's first draft, which had fixed plans,
> and they bring usage-based charges into scope. #3186 had left those for later. The design #3186 argued is
> kept: Substrat's billing is an app in a platform tenant on `connectors/stripe`, the control plane effects
> what it decides, and Stripe never decides access. The per-meter prices were a **proposal**, which
> the owner confirmed on 2026-12-11. The slices and their switches are on
> [#3186](https://github.com/substrat-run/substrat/issues/3186#issuecomment-7557133708).
>
> **Amended 2026-12-09, by owner decision.** Running apps keep serving past the allowance only up to a
> ceiling. A team with no card on file whose month reaches the ceiling, 50 USD by default and set on the
> control plane, stops serving too, until a card is added or the month turns. A team's owner pays for all
> usage within the team, so a managed tenant's usage (D-80) counts toward its manager team's one
> allowance, gate and ceiling. How serving stops is designed on #3186 before it is built.
>
> **Amended 2026-12-11, by owner decision.** The per-meter prices proposed on
> [#3186](https://github.com/substrat-run/substrat/issues/3186#issuecomment-7557133708) are confirmed as they
> stand. January 2027 is the first month charged: usage before it is never charged, and the charge refuses an
> earlier month. The charge may be switched on before December's figures are reviewed, since it charges
> nothing until staff start it.
>
> **Amended 2026-12-21, by owner decision: the hard cap is the free allowance.** A team with no card on file
> stops its background work and its new builds at its 5 USD allowance, where the amendment of 2026-12-09 let it
> serve on to a ceiling of 50 USD. Its apps keep answering reads, and nothing is deleted, at the cap or after it.
> A card, or the month's turn, lifts it. This replaces the 50 USD default ceiling and its stop of serving; the
> gate on changes and the monthly charge stand. What is built is in
> [target-architecture.md](../target-architecture.md), and only there.
>
> **Amended 2026-12-24, by owner decision.** The owner approved this on #5126, with each of the five choices
> below as it recommends them. Staff may mark a team
> **not billable**. A marked team is never refused a change, never paused or capped, never asked for a card
> and never charged, not even with a card on file. Its usage is metered as before and shown to staff.
> The mark follows the payer: it covers every tenant the marked team pays for (D-80). It carries a required
> reason, who set it, and an optional end. Only platform staff set or remove it, and both are in the admin
> log. A tenant admin, an app and the billing app's `set-payment-standing` can do neither. Every place that
> judges a payer asks one rule (`readPayerStanding` in `@substrat-run/contracts`), and a test lists those places. If the
> mark cannot be read, the team is neither charged nor refused. The mark covers whole UTC months: the month
> it is set in is not billed from its first day, the month it ends in is not billed to its last, and
> removing it charges nothing for the months it covered.
>
> It is the platform-granted entitlement `not-billable`, granted with no `plan` and with its end as its
> `expiresAt`. The grant is copied into every scope of the team, so it carries nothing private. The reason is
> written only to the admin log: the staff route passes it as the grant's audit `note`, which the log row
> keeps and the grant never stores, and `GET /admin-log` leaves it out for anyone but staff. Who set the mark
> and when is that row's actor and time. Removing the mark ends the grant now, keeps the row, so the month
> stays unbilled, and is a row of its own, so who ended it is recorded beside who set it and the setter is
> never overwritten. There is no migration. A mark is not a card: a person whose only team is marked still
> needs a card to make a second team.
>
> **The five choices, each decided as recommended:**
>
> 1. *A marked managed tenant under a paying manager.* Recommended: refuse the mark (409) until it is decided,
>    because the manager is the payer and the mark would mean nothing. Later, if wanted, the managed tenant's
>    usage could be left out of its manager's month. *Decided: refused.*
> 2. *Where the reason lives.* Recommended as built: in the admin log alone, read by staff. It is never in a
>    scope, the dashboard or a tenant's admin-log read. A row older than the directory's log window reads
>    with no reason; a column of its own would keep it forever, and needs a migration.
> 3. *Whole months.* Recommended as built: the charge works by the month, so a month the mark touches is
>    not billed.
> 4. *A second team.* Recommended as built: a mark does not lift the card guard on making a second team,
>    since the guard asks whether the person can pay, and a mark says the platform does not charge them.
> 5. *Existing exemptions.* The staff exemption of 2026-12-10, a `payment-method` grant with an end, could
>    move to the mark. Recommended: move them by hand once this is decided. This change moves none.
>    *Decided: staff move them by hand; no change moves them.*


**Every team gets 5 USD of usage free each calendar month, counted in UTC.** Usage is what the Billing page
already meters: requests, CPU, database requests and time, rows read and written, storage, containers
(hosted builds and passes) and platform-provided model calls. Each is priced as #3316 already prices it:
Cloudflare's dated list rate for the meter or the model rate card's, marked up by the markup schedule's
percent in force for the team, the meter, the kind and the day: cost × (1 + percent / 100), so a dollar of
cost at the default 100 % is priced at two. The percent is 100 by default, 30 on model calls and 0 in a
preview, so a preview's platform usage counts against the allowance at cost. A model call is priced at the
model-call percent wherever it ran: that row outranks the kind's, and the model ledger does not tell a
preview's call from a live one. Build time is priced only as the
container time it ran on, so a build is not charged twice. Code reviews stay free while the reviewer is in
preview, and logs and traces are not priced.

**Past the allowance, a team with no card on file cannot make changes.** Push, promote, deploy, a hosted
build, a preview, an environment, a new install, a new site, a new project and a studio turn are each
refused; resuming an install that stopped part-way is refused with them, since it runs the same install.
The refusal is a
problem document that tells the owner to add a card in Billing: `forbidden` (403), narrowed by the reason
`payment_required`, since the problem taxonomy is closed and a refusal narrows a code rather than adding one. Apps that already
run keep serving, up to the ceiling below. Reading, Billing itself and adding a card are never gated. The
gate compares a lower bound of the month's usage and fails open: a team is never refused on usage it may
not have, and never refused because the usage read failed.

**Past a ceiling, a team with no card on file stops serving as well.** The ceiling is the month's
priced usage, allowance included, and it is 50 USD unless the control plane sets another figure. A team
that reaches it with no card has its apps stop answering, so a team that never adds a card costs the
platform a bounded amount each month. Serving resumes when a card is added or when the month turns. Like
the gate, the ceiling compares a lower bound of the month's usage, so a team is never stopped on usage it
may not have. A team with a card on file has no ceiling.

**A person without a card may create one team.** A second team needs a card on file on a team the person
owns: one card is enough for any number of teams (owner decision, 2026-12-09). Each new team still has its
own allowance and is refused changes past it until it has a card of its own. "Owns" is the team's roster
naming the person `owner`, so a card on a team they are only a member of does not count, and a team a
manager provisioned (D-80) is not counted. The limit is a check made when a team is created, not a lock:
two teams created at the same moment can both pass it, and each is still held by its own allowance.

**A card is added through the control plane, never the dashboard straight to Stripe** (owner decision,
2026-12-09). Billing's "Add a card" asks the control plane, which opens Stripe's Checkout in setup mode,
and later the customer portal, through the Stripe connector on the billing app's own connection, in test
mode until the owner says otherwise. The billing app keeps the Stripe webhooks, the record of each team's
customer and card, and the card fact it reports through `set-payment-standing`.

**Usage over the allowance is charged monthly through Stripe, as invoice items.** Once the cost rollup has
read every day of a month, the billing app sets each team's overage, the priced total minus 5 USD, as
invoice items on the team's Stripe customer, with one item per meter. Each item's idempotency key is its
team, month and meter, reused only to retry that item, and the invoice is charged to the card on file.

**The card-on-file fact reaches the control plane as one platform-granted entitlement,** `payment-method`.
The billing app sets it through a platform request kind of its own, `set-payment-standing`. That request
kind is admitted only from the app a control-plane setting names, and it grants or revokes that one key on
a team through the audited entitlement writes. Nothing is projected into the team's apps, since the control
plane's gate is the only reader. `set-entitlements` and managed tenants are unchanged. The key is a
platform key, so no app can declare it and no install can grant it. Before the gate is switched on, any
`payment-method` grant that predates that reservation is revoked, so the gate reads only the billing app's
word.

**A managed tenant (D-80) has no allowance of its own.** Its usage counts in its manager's team's month,
against that team's allowance, and its changes are judged by that team's card and month (the owner,
2026-12-09). It counts toward that team's serving ceiling too (amended 2026-12-09).

## Why

A free allowance in dollars lets a team try the platform without a card, using only the price the team
already sees. Past it, the gate limits new changes, but that alone does not bound what a team costs, since apps
that already run keep serving and keep using requests, storage and model calls. Refusing changes rather
than suspending apps keeps a lapse from breaking anyone's running business, and it still stops the usage
that grows fastest, which is building and deploying. The ceiling is what bounds the cost: a team that
never adds a card cannot run up more than the ceiling in a month, while a team below it keeps serving. The figures are the markup schedule's, so there is one
price list and no second copy in Stripe to drift from it.

Invoice items beat Stripe Meters here, for three reasons:

- **The figure has to settle first.** The usage figure is final only once the cost rollup has read a closed
  month, and Meters expect usage streamed as it happens.
- **The price lives in one place.** The price is list rate times a dated markup per team, meter, kind and
  day, so Meters would need that schedule mirrored as Stripe Prices.
- **The allowance spans every meter.** A dollar allowance across meters has no single Stripe price to sit
  on.

A request kind for the one key, rather than making every team a managed tenant, keeps the billing app's
reach to exactly the fact it owns. That leaves the dashboard's own move to a platform app (#1185) for later.
