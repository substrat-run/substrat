---
id: D-86
date: 2026-12-02
layer: plan
title: "A public read is an egress class: GET and HEAD to any public host, without credentials, capped and metered, through the one exit"
status: accepted
aliases: []
amends: ["D-46"]
tracking: ["#3752"]
---

# D-86 — A public read is an egress class: GET and HEAD to any public host, without credentials, capped and metered, through the one exit

> **Proposed 2026-12-02**, from [rfc/container-passes.md](../rfc/container-passes.md) §6. The owner
> chose it on 2026-12-02 for work that reads what a user points at, and **ratified it on 2026-12-03**.
> Built in #3752 for a container pass: the per-job declaration, the rule (contracts' `public-read`),
> the stripped credentials, the byte cap, the time limit and the metered `egress` line. Built since: the
> declaration for an app's worker, the daily budget per (tenant, app), the five-hop redirect count, and
> the tenant's view of its reads, and a container pass's bytes written to its record once per host rather
> than once per chunk. A full-size read is held on workerd by an opt-in probe. [target-architecture.md](../target-architecture.md) §8 says which of
> them are switched, and where. **As ratified** says why the container came first.
>
> **Owner decision 2026-12-08: the five-hop cap is the platform's.** The platform follows a public read's redirects itself: `redirect: 'manual'` is forced on every public read, whatever the client asked for, and the platform counts the hops, refusing a chain longer than five. A cap the client can opt out of is not a cap. Built for both exits: the pass box and the egress worker follow a public read's chain themselves, judge each next hop by the rule before anything is sent to it, and refuse a response that would send the read on a sixth redirect (contracts' `PUBLIC_READ_MAX_REDIRECTS`). The client gets the answer the chain ended at, under the address it asked for. **As ratified** below describes the box before this.
>
> **Added in #4880, for an app that imports addresses a person supplies.** Three things, none of which
> widens the class. An app may be enabled by name (`PUBLIC_READ=apps` with `PUBLIC_READ_APPS`), by the
> slug the router dispatched, and its version must declare the read as before; such an app reads over
> https on every hop. The **public-read line** (`public-read.substrat.internal`) reads an address as a
> public read even where the version declares its host, and fails from a Durable Object instead of leaving
> unjudged. And an app that goes away, a host that dies and a request that fails each settle the budget,
> where each left its maximum counted for the day. `on` keeps the rule as it was, http included.
>
> **Owner decision 2026-12-09: a container pass's reads are counted through a service binding the uploader sets (option b).** The pass box runs in the app's own script, and a Durable Object's fetch never passes the outbound worker, so how it reaches the egress worker's `PublicReadBudget` had three answers: a Durable Object binding across scripts, a service binding whose props the uploader sets, and routing the box's reads through the dispatch's outbound worker. The owner chose the service binding. The uploader gives a script that carries the pass box a binding to the egress worker's `PassPublicReads` entrypoint, with the app in the binding's props, which only an upload sets and the box cannot choose. The box admits each hop of its container's read against the `(tenant, app)`'s daily budget before sending it and settles it once done, as the worker's chain does: a redirect's hop at none of its bytes, the answer at what it carried, the read cut off at what the budget reserved. Past the budget a read is refused with a 429 that says when it opens. The decision named the app, the scope and the tenant as the props; one upload serves every tenant that installed the app, so only the app can be one. The tenant and the scope are the box's claim, from the run it was launched for, and until the broker RFC's §6.4 holds, code the app wrote shares the script with the box and could name another tenant of the same app. No argument can charge another app's budget. Built, with the binding given only where the control plane names the egress worker's service (`PASS_PUBLIC_READS_SERVICE`), which TEST does and production does not; a script uploaded without it reads unbudgeted, as before. The worker's switch (`PUBLIC_READ`) is unchanged: it decides whether a worker's public reads exist, and the box's budget does not read it.

**A version may declare a public read beside its declared hosts.** D-46's allowlist stays the rule
for every request a vertical makes: exact hosts and `*.`-wildcards, versioned with the code. A public
read is one more declaration in the same place, for an app's worker and for a job's container pass
(D-85) alike, rendered at admit beside the host list. It admits a request to a host the version did
not name, and only this kind of request:

- **`GET` or `HEAD`, with no body.**
- **No credential the platform holds or a header carries.** The exit drops `authorization`,
  `proxy-authorization` and `cookie` from the request and `set-cookie` from the response. No credential
  binding (D-81) may name a public read, and a request carrying a bound credential's value anywhere is
  refused, as D-81's tripwire refuses one sent to the wrong host. A secret the app's own code writes
  into a URL or another header is not something the exit can recognise, and it is not blocked; the
  platform guarantees only that a public read never carries what the platform holds for the tenant.
- **A public host, by name.** An IP literal, `localhost`, a single-label name and a host the platform
  itself serves are refused. A request to a platform host is refused rather than looped through the
  router as D-46 loops a declared one: a public read never reaches the platform with a tenant's
  context. No private network is ever bound to the exit.
- **Redirects judged hop by hop** by the exit, each hop held to the same rule, at most five.
- **Capped.** A response body is cut off at the version's declared maximum, itself at most the
  platform's, and a request at a time limit. Each `(tenant, app)` has a daily budget of requests and
  bytes; past it a public read is refused with a teachable 429, and the refusal is metered.
- **Metered and shown.** Every verdict writes the egress datapoint D-46 writes, as `public-read`, with
  the host and the bytes, attributed to the scope's tenant (for a listed app, the installing tenant),
  and the tenant sees its public reads per app and host.

**It leaves through the one exit.** A worker's public read passes the egress worker as every request
does; a container pass's leaves the container only through the platform's intercept, which hands it
to the same exit. A container has no other route out.

## Why

**Some work reads an address only the user knows.** Importing a feed means fetching the address the
user pastes, then the files it links to, wherever they are hosted. D-46 cannot express that, and is
right not to for a general request: a wildcard over everything would hand every vertical the
platform's network, methods and credentials included. What such work needs is narrow: read a public
document. Naming that shape, instead of loosening the allowlist, keeps every other request where D-46
put it.

**The danger of open egress is in what a request carries and where it lands, so the rule bounds
exactly those.** Without a body, and without the credentials the platform holds, a request cannot
act as the tenant anywhere. It can still cause an effect: a public endpoint may change state on an
unauthenticated GET, and the exit cannot tell. That risk is the same one any browser fetching the
address would carry, and the meter records each one by host. Without IP literals, internal names or
platform hosts, it cannot reach the platform's own surface with a tenant's context. The caps and the budget bound cost and abuse. The
meter makes the rest visible to the tenant who pays for it.

**One rule for the worker and the container.** If containers had their own open egress, the platform
would have two exits, two meters and two answers to "what did this app fetch". Deciding the class
once, in the exit target §8 already names as the only one, keeps a single place that judges and
counts.

**The honest limit stays written.** D-46 records that Cloudflare's outbound worker does not see a
request a Durable Object makes, and a public read in a worker inherits that limit. A container pass
does not: it has no network of its own, so its public reads are held whole.

## As ratified

Ratified 2026-12-03 as written, built first where nothing else could reach: a container pass has no
network of its own, so its public read is the only way its job can fetch what a user points at. The
declaration is the job's (`publicRead` on its placement in `substrat.jobs`, with an optional
`maxBytes`), and the pass box judges every request the container makes that is not its door, HTTP and
HTTPS alike. Each hop of a redirect comes back to the box as a request of its own and is judged
again, on its own: the box fetches with `redirect: 'manual'` and hands the 3xx back to the client. The
box counts no hops, so the five-hop cap is not built; the limit stands as decided. Until it is built,
the container's client decides how many hops a chain follows. On both curated runtimes (`node24` on
`cloudflare/debian-trixie`, `node24-ffmpeg` from `node:24-trixie-slim`) the box hands the pass Node's
own `fetch`, which follows at most 20, the Fetch standard's limit (observed on Node 24.13.1); a pass
that makes its requests with another client follows that client's rule. A cap the box enforces needs
two things first: a trusted contract that tells it which requests are hops of one chain, since neither
the redirect mode nor the count crosses the wire and a followed hop looks like any fresh request; and a
decision on keeping `Request.redirect` and `response.url` the client's, which a box that followed
redirects itself, or marked the `Location` it hands back, would change. A worker's public
read needs the router to carry the declaration in the outbound policy it already passes to
`apps/vertical-egress`, and lands with the budget, which needs state per (tenant, app).

