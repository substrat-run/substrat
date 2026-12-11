---
id: D-91
date: 2026-12-09
layer: plan
title: "A credential is injected only at the platform's exit; app code names it and never reads it, and a connector is structure, not a security boundary"
status: accepted
aliases: []
amends: ["D-46", "D-64"]
tracking: ["#3476", "#3786"]
---

# D-91 — A credential is injected only at the platform's exit; app code names it and never reads it, and a connector is structure, not a security boundary

> **Proposed 2026-12-09, ratified 2026-12-10**, as Track D of [rfc/broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md)
> (§8, §11), which proposes two records there; they are one decision here, since the second (a
> connector is structure) follows from the first. Binding a credential to its host was decided
> separately, as D-81. It records the owner's decision of 2026-12-08 that the
> gate runs in a platform worker and not in the app's own script. The injection, the gate's decision,
> its packaged entrypoint and the resolver are on `main`, each behind a switch that is off; what is
> built is in [target-architecture.md](../target-architecture.md) §8, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**
>
> **Amended 2026-12-11 by the owner: the value goes field by field, with no notice period (Q3).** A
> field that declares how it is injected is never handed to app code. A field the platform cannot
> inject, such as a key that signs, still is, and the install review says that the app sees it. The
> owner controls every app on the platform today, so 90 days of notice would protect nobody. The rest
> of this record stands.

**Traffic to the internet leaves through one exit, in two parts.**

- **The gate** is an entrypoint in a platform worker, never in the app's own script. It decides
  whether a call may leave: the platform's deny list, then the app's declared hosts (D-46) or, for a
  version that declares one, a public read as [D-86](./D-086-a-public-read-is-an-egress-class-get-and-head-to-any-public-host-without-credentials-capped-and-metered-through-the-one-exit.md)
  admits it (`GET` or `HEAD` with no body and no credential, to any public host, within its caps and
  its daily budget per (tenant, app), metered as `public-read`), then the tenant's own policy, which
  narrows and never widens, then a rate limit per (tenant, app, host). It meters the call. **It never
  touches a credential.** A request that names a credential is never a public read: it needs a
  declared host.
- **The fence** is the outbound worker (`apps/vertical-egress`), the only place a credential is
  injected.

**App code names a credential and never reads it.** A request names a credential by reference
(provider, field and, for a keyed provider, an account; never a tenant, app or scope). The fence asks
the platform's resolver for the value with the caller the dispatch proved, and the resolver opens only
the caller's own connection. The fence removes the reference, adds the value the way the connector's
declaration says it rides, and sends the request without following a redirect, so each hop meets the
binding again. It refuses a request whose host, method or path the credential's binding (D-81) does
not admit, or that goes anywhere but over https to a third-party host the version declares. No value
reaches a refusal, a log line or a meter.

**Injection covers credentials sent as they are**: a bearer token, or one named header. A scheme that
needs the key itself (a signed request, a client assertion, mTLS, an OAuth refresh) is either
implemented by the platform, which then injects its result, or stays an ordinary binding the app
declares it sees, so the tenant knows what it trusts. A response that carries tokens is the platform's
to handle, never passed on.

**A credential is captured where the app never sees it.** By default the person types it into a form
the platform owns, or completes an OAuth round with the platform's callback, and the app's operations
and scope never hold it: the write-only door. An app may capture a credential in its own form only by
declaring that it sees the credential at capture, which the install review shows.

**A connector is structure, not a security boundary.** Security comes from injection. A connector is
the anti-corruption layer between an outside API and the app's words (a typed surface, the probe,
consent, OAuth, refresh, webhooks and sync, a fake for tests), and everything that holds a customer's
credential goes through one. A call without a credential to a declared host may go straight through
`fetch`. D-64's `ConnectionContext.secret` carries only the fields a connector does not have injected:
a field that declares `injectAs` is never handed to app code, and a field without it is, which the
install review shows.

**Until the script's own isolate runs no app code (Track B, broker RFC §6.4), the gate trusts only what
an upload set.** The tenant a call claims is used for its log line and rate limit, never for billing or
for a tenant's policy; what is billed is the app's.

**What this amends.** D-46: the declared hosts stay the rule, and the exit gains the gate and the
fence's injection. D-64: an app-defined connector stops receiving the plaintext. D-86 is unchanged:
a public read passes the gate as D-86 says, and since it carries no credential the fence never injects
into one.

## Why

**Today an app-defined connector holds the plaintext in every call.** D-64 hands `secret` to the
connector's code, so any code in the app's worker, including code an AI wrote, can log or forward it.
A platform connector keeps its credential only because the control plane runs it. Injection at the
platform's exit gives every connector the platform connector's property, whoever wrote it.

**Use without reading is the property that can be guaranteed.** Code that can use a credential can
misuse it against the declared host; nothing at the exit can tell intent. What can be guaranteed is
that it cannot carry the credential anywhere else, and that every use is bounded by the declaration,
the rate limit and the log.

**The gate cannot sit in what a deployment holds.** A gate in the app's own script shares an isolate
with the app's code until Track B lands, and the platform does not trust what a deployment holds. The
owner decided this on 2026-12-08.

**The door closes the one moment injection cannot.** A credential typed into the app's own form has
been in the app's code once, and that is enough to log it. A form the platform owns removes the
moment.

## Alternatives rejected

- **Keep the plaintext in the connector.** It is today's D-64, and it is the hole.
- **The app fetches the credential from a vault at run time.** The app then holds the plaintext, which
  is the same hole one call later.
- **Inject in the gate, or in the app's script.** The gate would then hold credentials as well as
  policy, in a place a read's direct calls and every tenant's traffic pass; and the app's script is not
  trusted.
- **Only platform connectors may hold credentials.** It forbids app-defined connectors (D-64), which
  exist because apps need providers the platform does not run.
- **The platform implements every scheme first.** It postpones the simple, common case for the rare one.

## What it changes in the build

- The resolver bound to the fence in an environment, and the injection switched on.
- The packaged gate deployed as a platform worker, bound by the uploader to an app's script with the
  version's static props, and a facet's exit pointed at it (with Track B).
- The tenant's policy, and where a tenant's admin writes it.
- The connection-level calls (`probe`, `sweep-connection`, `probeCandidate`) taken off the value, with a
  connection-level caller the fence and the resolver accept.
- The write-only door as the default capture, and the declaration an app's own form needs.
- A field that declares `injectAs` taken out of `ConnectionContext.secret` for app-defined connectors.
- Schemes beyond bearer and header, one at a time.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Which scheme beyond a bearer token or a header does the platform implement first? | OAuth refresh: most providers an app connects to use it, and it is the case where the app would otherwise hold a long-lived refresh token. Request signing (HMAC) next; SigV4 and mTLS only when an app needs them |
| Q2 | May an app capture a credential in its own form? | Yes, declared as "sees the credential at capture" and shown at install and in the permission diff. The platform's form is the default and the generated screens use it |
| Q3 | When does `ConnectionContext.secret` go away for app-defined connectors? | Field by field, with no notice period: a field that declares `injectAs` is not handed to app code, and a field the platform cannot inject still is, named in the install review (amended 2026-12-11; first answered as the next major after 90 days' notice, K-65) |
| Q4 | Who writes a tenant's egress policy? | The tenant's admin, on the dashboard, as a narrowing list per app. Empty by default, which changes nothing |
| Q5 | Do the platform's own connectors move onto injection too? | Not as a goal. They never hand the value to app code, and D-81's binding already holds them. They move when they become scripts of their own (D-73) and the fence is their exit |
