---
id: K-83
date: 2026-12-17
layer: kernel
title: "A shared issuer runs Better Auth in its stateless worker, and its configuration object keeps configuration only"
status: accepted
aliases: []
amends: ["K-71"]
tracking: []
---

# K-83 — A shared issuer runs Better Auth in its stateless worker, and its configuration object keeps configuration only

> **Decided 2026-12-17 by the owner**, as K-71's third question: where Better Auth runs once a shared
> issuer keeps its people in partitions. Of the five choices it leads to, the owner decided rate
> limiting the same day (Q9); the other four are still the owner's, below. What is built is in
> [target-architecture.md](../target-architecture.md), and only there.
>
> **Owner's note, 2026-12-18.** The partitioning this record builds on is paused
> ([K-71](./K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md), the note
> of the same day). Q7, Q8, Q10 and Q11 need no answer until that work resumes.
>
> **Owner's note, 2026-12-21.** The partitioned issuer this builds on runs behind a switch that is off by
> default, and the owner turns it on when an issuer reaches half of one of its limits
> ([K-71](./K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md), the note of the
> same day). Q7, Q8, Q10 and Q11 are answered when it is turned on.


**Better Auth leaves the issuer's Durable Object and runs in the issuer's stateless worker.**
[K-71](./K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md) splits a
shared issuer into one configuration object and a fixed set of partition objects, and says nothing
about where Better Auth itself runs. Today it runs inside the issuer's one object, over that object's
SQLite, and the worker only forwards to it. Under this record the worker builds Better Auth for each
request, over the partitioned adapter: the configuration models are read and written by a call to
the configuration object, and a person's rows in the partition object that holds them.

K-71's note of the same day, that Better Auth stays in the configuration object for now, holds until
this move is built: it is where Better Auth runs today, not where it is going.

**Better Auth moves only inside the auth server.** The worker it moves to is the auth server's own
entry, in the same script as the objects it leaves, and nothing else runs it. An app never runs
Better Auth and never reads the issuer's tables: it signs people in over OIDC, as it does today, and
whether the issuer answers from an object or from its worker is invisible to it.

**The configuration object keeps configuration only**: clients, resources, signing keys, identity
providers, branding, templates, the definitions of places, and the platform's calls that change them
(provisioning, client records, export, removal). It runs no Better Auth. What the object does with
Better Auth today moves to the worker with it: registering the platform's clients, checking a client
that reports a place, seeding the first admin, and the issuer's own routes (the admin and management
APIs, SCIM, token exchange, places, the session). They reach a person through the same person
operations the object calls today.

**An issuer that is one object is not decided here** (Q7).

## Why

**With Better Auth in the configuration object, that object still takes every request.** Moving the
rows out keeps one object from growing with the issuer's people, but the object that runs Better
Auth runs every query of every sign-in, refresh and account page, and the partitions only answer it.
Its requests would still grow with the issuer's people, and the 1,000 requests a second an object
handles is the other limit K-71 names. In the worker, a request asks the configuration object only
for the configuration it needs, which can be cached, and the person's own partition does the rest.

**The alternative kept the object as a router.** Better Auth could stay in the object and send each
person's query on to their partition. That needed no move, but kept one object in the path of every
request to the issuer, from every tenant it serves.

## Open choices for the owner

- **Q7 — An issuer that is one object**: a tenant's own install, self-host, the local server. Either
  it keeps Better Auth in its object, so the server has two shapes, or the worker runs Better Auth for
  every issuer and reaches the one object by a call, one shape with a call for every query. Either
  way Better Auth stays inside the auth server, and apps speak only OIDC to it. Recommended: the
  first, until Q11's measurement says otherwise.
- **Q8 — The signing key and Better Auth's secret in the worker's memory.** The worker reads them from
  the configuration object and keeps them for a short time in each isolate. The alternative signs in
  the object behind a call, so the private key never leaves it, and replaces the JWT plugin's own
  signing. Recommended: keep them in the worker, for a short time.
- **Q9 — Rate limiting. Decided by the owner, 2026-12-17: Cloudflare's rate limiting binding, behind
  an adapter.** Better Auth counts in memory, which in one object counts the issuer and in a worker
  counts one isolate, so in effect nothing. The binding is approximate and per location, and writes
  nothing; the adapter keeps the limiter replaceable, and lets the local server and the node suites
  count in memory. The counters already kept per person as verification rows (code attempts, email
  sends) stay as they are. Not taken: Better Auth's database limiter with its rows in partitions
  (exact, a write for every limited request), and KV (eventually consistent).
- **Q10 — The sign-in log.** It stays in the configuration object (a write there for every sign-in),
  moves to partitions by the address tried (the overview then asks every partition), or leaves SQLite
  for the analytics store or the logs. Recommended: it stays, written after the answer, and is
  revisited with Q11's numbers.
- **Q11 — Latency.** Every query Better Auth makes becomes a call to another object, where today it
  makes none. Whether the switch for a new shared issuer waits for a local measurement of each flow
  (sign-in, authorize, token, refresh, userinfo, the account page) and a budget the owner sets.
