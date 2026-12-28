---
id: D-79
date: 2026-11-25
layer: plan
title: "A tenant at rest costs the platform storage only, and every platform change is held to that"
status: accepted
aliases: []
amends: []
tracking: ["#3316"]
---

# D-79 — A tenant at rest costs the platform storage only, and every platform change is held to that

> **Proposed 2026-11-25, ratified 2026-12-09.** The numbers are in [rfc/tenant-scale.md](../rfc/tenant-scale.md)
> (§5.6). Nothing in it is built.
>
> **Ratified 2026-12-09 by the owner.**
>
> **Amended 2026-12-28, by owner decision: a test holds the rule.** CI runs an app nobody uses through
> two simulated hours, a routine one and the one holding the once-a-day work, and refuses a change that
> makes it read or write more rows, fire more alarms, wake an object more often or make more calls than a
> checked-in budget ([`idle-day.test.ts`](../../apps/control-plane/test/idle-day/idle-day.test.ts)). The
> budget is what the code did when the test was written, not the target below. Lowering it is free, and
> the test asks for it. Raising it takes the approval this record requires, and shows in the pull
> request's diff; CI cannot tell whether it was given. For what the test counts, that answers the third
> open choice below: a change adds nothing without approval.
>
> **What the test does not say.** Its world is one tenant, one app and one scope, with the platform's own
> fixed work in the same numbers, so they are not one tenant's share and not money. It runs on local
> workerd with a faked clock, which measures no duration, CPU, memory or stored bytes and no rows inside
> D1, and it does not run what needs a production secret. It counts two hours, not a day: work tied to
> another hour of the day is not seen, and what grows with a day of history is smaller there than in
> use. The test itself leaves out requests between Durable
> Objects, the delivery broker and the start of the objects every tenant shares, and evicting an idle
> object is its assumption. A custom domain, a per-tenant database or bucket,
> and logs kept from earlier use are not in its world.

**A tenant nobody uses costs the platform its stored bytes and nothing else.** No scheduled job wakes
its objects, writes rows for it, or calls Cloudflare on its behalf
([K-69 (no scheduled walk over tenants)](./K-069-nothing-iterates-over-every-tenant-on-a-schedule-work-starts-from-an-event-or-the-owning-object-s-alarm.md)).
A platform change that adds a per-tenant cost at rest says so in its pull request, with the cost at
100,000 tenants, and needs the owner's approval.

**The target is about $0.00005 a month per idle tenant** at list price: a directory object of about
25 KB, a home scope at rest of about 200 KB, two edge keys, a registry row, an index row and a few
issuer rows. Three things a tenant may have cost more, and each is a plan decision rather than a
storage cost:

- **A custom domain**: $0.10 a month for each above the first 100 on the account, and at most 50,000
  custom hostnames below an Enterprise plan.
- **A per-tenant D1 database or R2 bucket** a vertical declares: 100,000 of each included on the
  account, then $0.10 a month each.
- **Logs kept from earlier use.** A tenant that was active and is now idle keeps its recent window in
  its object (about 100 to 150 KB) until it ages out; ageing out is due work, so one alarm at the
  window's end prunes it. Older history is in the lake at $0.015 per GB-month. A tenant with no recent
  history holds none.

**A free tier is priced from this.** A free tenant at rest is a storage cost; a free tenant's use is
priced from its requests, rows and logs, which are metered already (#3316).

## Why

**Today an idle tenant costs about $0.38 a month**, about 7,600 times the target, nearly all of it rows
written in the directory: the pass's bookkeeping and access-log rows and the daily whole copy, plus 96
wakes of each scope a day. At 100,000 tenants that is about $38,000 a month for tenants that do
nothing, if the single object survived it. The cost of an idle tenant is the number a free tier
multiplies by the largest factor, so it is the one worth holding as a rule.

## Open choices for the owner

- Whether a free tier includes a custom domain.
- Whether to move to Enterprise for Cloudflare for SaaS before 50,000 custom hostnames, or price a
  custom domain so that tenants who want one pay for the plan.
- The budget for an idle tenant's cost that a change may add without approval (zero proposed).

## Not built

The rule. The measurement exists: the daily cost rollup (#3329) attributes Cloudflare's billed usage
per scope.
