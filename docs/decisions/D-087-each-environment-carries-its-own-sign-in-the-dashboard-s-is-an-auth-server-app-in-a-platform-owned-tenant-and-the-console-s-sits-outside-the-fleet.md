---
id: D-87
date: 2026-12-08
layer: plan
title: "Each environment carries its own sign-in: the dashboard's is an auth-server app in a platform-owned tenant of that environment, and the console's sits outside the fleet it administers"
status: accepted
aliases: []
amends: []
tracking: []
---

# D-87 — Each environment carries its own sign-in: the dashboard's is an auth-server app in a platform-owned tenant of that environment, and the console's sits outside the fleet it administers

> **Proposed 2026-12-08, ratified 2026-12-09.** The owner asked for this proposal on 2026-12-08. Nothing in
> it is built, and nothing changes until the owner approves each migration window
> below, TEST first and production after it, each on its own.
>
> **Ratified 2026-12-09 by the owner.**

**Each hosted environment, production and TEST, carries its own sign-in. Nothing in another
environment has to be up for a person to sign in to this one, and no shared "auth environment"
serves more than one.** Some outside services are deliberate dependencies. The identity provider
behind the console's gateway is one, and the break-glass path below covers it. The social providers a
person may choose through the relay ([#1544](https://github.com/substrat-run/substrat/issues/1544))
are another; a person who signs in another way does not need them.

- **The dashboard.** An environment's dashboard signs people in at an auth-server app
  (`demos/auth-server`) in a **platform-owned tenant of that same environment**: one per
  environment, in the environment's own Cloudflare account, pushed and promoted like any other app.
  It is not on a separate account and not in a tenant made for something else. Every platform
  client of that issuer moves with the dashboard: the control plane, which brokers `substrat login`
  for builders, and any other platform app configured with the same issuer, such as the builder
  studio.
- **The console.** Staff sign in to the console **outside the fleet it administers**: an access
  gateway at the edge in front of the console's staff surface (for example Cloudflare Access) with
  an identity provider that requires multi-factor authentication. It covers the console's pages and
  staff routes, not the control-plane API a builder's CLI and the dashboard call, which keep
  authenticating as they do. The console verifies the gateway's
  signed assertion and keeps its staff roster as today (#42): the gateway says who the person is,
  the roster says what they may do. Beside it there is a **sealed break-glass path**: a credential
  held offline, used only when the gateway or the identity provider is down, whose every use
  alerts, is written to the admin log, and is followed by its rotation.

## Why

**The console is what repairs the platform, so it must work when the platform does not.** A broken
router, a promote that failed half way, a scope that does not start, a bad deploy of the auth-server
itself: each is fixed from the console. If staff sign in through an app the platform hosts, the
outage that most needs the console is the one that locks staff out of it, and a bad push of the
sign-in app cuts off the people who would roll it back. A sign-in at the edge depends on neither the
dispatch namespace nor any app in it, and the break-glass path covers the gateway and the identity
provider themselves. It also takes the console's staff sign-in out of a tenant-facing app, so a fault in that
app, or in a tenant's use of it, does not become access to the console.

**The dashboard is a tenant-facing app, so its sign-in can be one.** People who use the dashboard
are the platform's customers. Their sign-in is the same kind of thing a customer's own app offers
its people: an auth-server app on the platform, which the platform runs for itself the way any
tenant runs one (D-80: any tenant may own apps). Running it as one keeps it on the platform's own
deploy, previews and observability, and every fix to the auth-server reaches the platform's sign-in
the way it reaches a customer's.

**It sits in a platform-owned tenant because a tenant made for checks is not a home.** TEST's
dashboard signs in today at an auth-server app in **a probe team**, a tenant created to exercise the
platform. A probe tenant may be reset, re-provisioned or removed as part of what it is for, and each
of those would sign every TEST user out of the dashboard. A tenant the platform owns for its own
apps has no other job, so nothing done to test the platform touches it.

**One environment, one sign-in, because environments are kept apart everywhere else.** TEST exists
so a change is tried before production sees it. A sign-in both environments share has no TEST: a
change to it reaches production first, and a failure in it takes both down. With each environment
carrying its own, a change to sign-in goes through TEST like any other deploy, and a reset or an
outage in TEST never signs anyone out of production.

## Today

The dashboard and the control plane, which serves the console, are each an OIDC client of an issuer
their worker is configured with, and nothing environment-specific is checked in. They sign in
through the same issuer: `substrat login` holds the control plane's session, brokered through it,
and the dashboard asks the control plane whose that session is and reads the issuer's subject it
answers (`apps/dashboard/src/cli-bearer.ts`). The console keeps only its staff roster in the control
plane's own database (#42); who a person is comes from the issuer, so a staff member signs in where
a customer does. In each hosted environment that issuer is an auth-server app pushed to the platform
like any other app. TEST's sits in a probe team.

## Alternatives considered

- **The console on the platform's own auth-server, as the dashboard is.** One sign-in stack, one
  place for multi-factor authentication and passkeys, and nothing new to run. Rejected because it
  is circular: the console would depend on the fleet it exists to repair, a bad auth-server deploy
  would lock out the staff who roll it back, and staff accounts would live beside customers' people
  in a tenant-facing app.
- **One shared auth environment that TEST and production (and the console) depend on.** One place
  to run, one set of accounts, and one login per person across environments. Rejected because it is
  one dependency of both environments: a change to it reaches production with no TEST before it,
  TEST's probes and failures reach production's sign-in, and it couples the two environments where
  the rest of the platform keeps them apart.
- **A separate Cloudflare account for sign-in.** Isolates sign-in from a mistake or a compromise at
  the level of the platform's account. Rejected because it is a second account to run, secure and
  bill, with its own deploy and its own credentials; the auth-server would no longer be an app on
  the platform, and so would no longer get the platform's deploy, previews and observability; and
  it does not by itself solve the console's circularity, which the edge gateway solves at a smaller
  cost. The isolation the console needs is from the fleet, not from the account.

## Migration

Two windows, **TEST first, then production**, each approved by the owner on its own. Production's
window opens only after TEST has run on the new arrangement for a period the owner sets. Each window
does the same steps in its environment:

1. **Record where the sign-in is.** Name the tenant and app the environment's dashboard issuer runs
   in, every client registered at it, how the dashboard links a person to the issuer (subject,
   address), and which credentials the platform's apps accept that are not a signed session, since
   step 4 ends every session and leaves those alone. In production, if the issuer already runs in a platform-owned tenant, steps 2 to 4 are
   skipped.
2. **Stand up the new issuer.** Push the auth-server app to the platform-owned tenant, configured as
   the current one is: its identity providers, with its social sign-in registered through the relay
   (#1544), its branding and its languages.
3. **Carry the people.** Copy the issuer's people with their subjects, so every link the dashboard
   holds still names the same person; if subjects cannot be kept, re-point the links in the same
   window, after recording each link it changes, as it was and as it becomes, so rollback can write
   it back. A subject is never given to a different person than held it at the old issuer. TEST may instead let its few accounts sign up again, if the window's plan says so.
4. **Switch the dashboard and its fellow clients together.** Register the dashboard's client, the
   control plane's and every other client step 1 found at the new issuer, point them all at it in
   one step (the
   dashboard trusts the subject the control plane answers, so the two must never name different
   issuers), and **end every session in the same step**. A session the platform's apps sign
   (`packages/oidc-rp`) names the issuer's subject and not the issuer, and lives seven days; the
   control plane mints a builder's `substrat login` token in the same form, and the dashboard takes
   the bare subject the control plane answers for it. Without this, a session from the old issuer
   stays valid against the new one, and where step 3 re-pointed subjects it can lose its team access
   or, if a subject was reused, resolve to someone else. So each of those apps rotates its session
   signing key, and every browser session and every CLI token is refused until its
   holder signs in again at the new issuer. Recording the issuer in the session and refusing one
   from another issuer would do the same without signing everyone out; that is a code change, built
   and released before the window if it is wanted. Then check sign-in, sign-out, an invite accepted,
   `substrat login`, a push and the builder studio.
5. **Put the console behind the gateway.** Turn the gateway on for the console's staff surface,
   check that `substrat login`, a push and the dashboard's calls to the control plane still pass,
   have the console accept the gateway's assertion, keep the roster unchanged, then seal the break-glass credential and
   use it once to prove it opens the console.
6. **Retire the old issuer.** Keep it running and unchanged until the window closes, then remove it
   from the probe team (in TEST) after a period the owner sets.

## Rollback

Rollback reverses the coordinated step as one step, and nothing is deleted while the window is open.

- **Every client together.** The dashboard, the control plane and every other client step 4
  switched are pointed back at the old issuer at once, never one at a time, since the dashboard
  trusts the subject the control plane answers. The old issuer is kept running and unchanged until
  the window closes.
- **The links step 3 changed are restored** in the same step, from the record step 3 kept, so every
  subject at the old issuer names the person it named before.
- **Every session ends again.** The apps from step 4 rotate their session signing keys, so a session
  or CLI token minted against the new issuer is refused and everyone signs in at the old one. An
  account first created at the new issuer during the window is not carried back.
- **The console's** current OIDC sign-in stays configured until the window closes. Turning the
  gateway off restores it.
- A failure in TEST's window stops production's: it does not open until TEST's has closed cleanly.

## Not decided here

- **How the console's staff surface is told apart from the control-plane API.** The two share one
  hostname today. The gateway can cover the console's paths on it, or the console can be given a
  hostname of its own; TEST's window chooses, and production's follows it.
- **Staff sessions minted through `substrat login`.** A staff member's CLI session still comes from
  the environment's auth-server, so staff work that must survive an outage of the fleet is done in
  the console. Putting staff's CLI sessions behind the gateway as well is a later decision.
- **Which identity provider stands behind the gateway**, beyond that it requires multi-factor
  authentication and is not an app the platform hosts.

## What stays as today until it is approved

Everything. The dashboard and the console sign in as they do now, TEST's issuer stays in the probe
team, no gateway is put in front of the console, and no code or configuration changes. Ratifying
this record approves the direction; each window is approved separately.
