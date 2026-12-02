---
id: D-86
date: 2026-12-02
layer: plan
title: "A public read is an egress class: GET and HEAD to any public host, without credentials, capped and metered, through the one exit"
status: proposed
aliases: []
amends: ["D-46"]
tracking: ["#3752"]
---

# D-86 — A public read is an egress class: GET and HEAD to any public host, without credentials, capped and metered, through the one exit

> **Proposed 2026-12-02**, from [rfc/container-passes.md](../rfc/container-passes.md) §6. The owner
> chose it on 2026-12-02 for work that reads what a user points at; the record waits for ratification
> of its text. Nothing here is built.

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
