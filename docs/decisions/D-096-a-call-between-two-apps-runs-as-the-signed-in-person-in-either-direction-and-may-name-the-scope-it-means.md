---
id: D-96
date: 2026-12-11
layer: plan
title: "A call between two apps runs as the signed-in person in either direction, and may name the scope it means"
status: proposed
aliases: []
amends: [D-90]
tracking: ["#3161", "#3436"]
---

# D-96 — A call between two apps runs as the signed-in person in either direction, and may name the scope it means

> **Proposed 2026-12-11**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md) §5.6.
> The questions below are the owner's. What is built is in
> [target-architecture.md](../target-architecture.md) §3, and only there.

**An app calls another as itself, or as the person signed in to it.** The dependency says which, per
contract, and as itself is the default (D-89). Both work the same way whichever app is the plugin and
whichever is the host.

**A call as the person carries a token made for that one call path.** The calling app exchanges the
person's live sign-in at the issuer for a token that names the person, the receiving app as its
audience, the calling app as the one acting, and the `peer` channel. It never sends a token of its own
making or the one it signs the person in with. A sign-in that has ended gives no token, so such a call
is never made later, from a queue or a schedule, in the person's name.

**The receiving app decides who the person is, and what they may do.** It verifies the token itself.
An app that owns its people reads its own directory. An app that takes its people from a host asks the
install of the host that made the call. A person the receiving app does not admit is refused. The call
creates no account.

**The call may do what both allow.** The person's own keys in the receiving app are the first limit,
and the keys the receiving app's declaration delegates to that caller are the second. Neither adds to the other.

**An answer about a person is the calling install's answer.** It holds for calls from that install and
is kept per install. Where a host has several installs in a tenant, what one says about a person is
never used for a call from another.

**A peer call may name a scope:** an install of the receiving app in the same tenant, or a child scope
under one. A bound caller may name the install it is bound to and the scopes under it, and nothing else. A
scope that does not exist, is not that app's, or that the caller may not name gives one and the same
refusal, and the call is never served by another scope instead. A call that names none is
resolved as today: the tenant's one install, or the bound one.

**The history names both.** An event and a denial written during such a call carry the person as the
actor and the calling app as the one that acted for them.

## Why

**The two directions are one problem.** A host can call its plugin as the person today (#3161). The
plugin cannot call back as them, because only an app that takes its people from another has the check
that admits such a call. A plugin that needs one of the host's records therefore reads it as itself,
with keys that see every person's records, and has to filter in its own code. That is the check the
host exists to make.

**The receiving app is the only one that can decide.** If the caller's word were enough, the code of
any one app could name any person in the other. The issuer's token proves the person is signed in and
which app is asking. Only the receiving app knows what that person holds in it.

**One fixed install is the wrong one to ask.** A business with one install per store has plugins
called from every store. Asking one bound store who a person is refuses someone in every other store
because that one has never seen them (#3436). The install that made the call is already known and
verified, so it can be asked without a setting.

**A fall-back to another scope is a silent wrong answer.** The caller named a scope because it
means the data in it. Data from another install of the same app has the right shape and belongs to
someone else.

## Alternatives rejected

- **The calling app forwards the person's own token.** Whoever receives it could use it at every app
  that accepts it.
- **The calling app states who the person is**, signed as an app. The author of one app could then act
  as anyone in another.
- **The host's answer is carried in the call**, written by the host's code (a choice #3436 names). The
  receiving app would take a role from the body of a request.
- **A person is admitted by the plugin once, for all installs of the host.** It is simpler, and it
  gives a person removed in one store the answer another store gave.
- **The scope is part of the operation's input.** Then each app checks it by hand, and one that
  forgets reads the wrong scope.

## What it changes in the build

- The door of an app that owns its people admits a person's token as a dependent's does now, judged by
  its own directory and held to its `delegations`. An app that declares none answers as today.
- An optional scope on the peer call. The router finds it within the tenant and the app, or refuses.
- A dependent asks the calling install of its host who the person is, and keeps the answer per install.
- `demos/notes` reads a list of `demos/todo` as the person, in place of the question it asks as itself.
- Both are off for an app until it declares them. No app changes by upgrading.

## Questions for the owner

| | Question | Recommended answer |
|---|---|---|
| Q1 | May a person's call reach an app that has never seen them, and create them there? | No. They are refused, and the app's own invite or sign-in lets them in. A dependent is no exception: it admits whoever the host vouches for, as today |
| Q2 | Is what one install of a host says about a person kept for calls from its other installs? | No. The answer and the roles in it hold for calls from that install only |
| Q3 | May a bound caller name another install than the one it is bound to? | No. The binding is the tenant's choice of install, so a caller cannot pick another by naming it |
| Q4 | May a call that carries the person's own token write directly, where D-90 queues a write between apps? | Yes, as an amendment to D-90. It is made by the app's host code while the person waits, with no transaction open, and they see the answer. The queue would have to keep a person's token, or write without the person. A write from module code, or as the app, stays queued |
