---
id: D-96
date: 2026-12-11
layer: plan
title: "A call between two apps runs as the signed-in person in either direction, and may name the scope it means"
status: accepted
aliases: []
amends: [D-90, K-63]
tracking: ["#3161", "#3436"]
---

# D-96 — A call between two apps runs as the signed-in person in either direction, and may name the scope it means

> **Proposed and ratified 2026-12-11**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md) §5.6.
> What is built is in [target-architecture.md](../target-architecture.md) §3, and only there.
>
> **Ratified 2026-12-11 by the owner, with the recommended answer to each question below.**
>
> **Owner's answer, 2026-12-17.** The path for a call made as the person never reads the control plane's
> `ControlPlaneDO` directly. It reads the edge read model of
> [K-72](./K-072-the-router-reads-routes-from-a-kv-read-model-the-directory-publishes.md) with a short
> in-memory cache, at most 60 seconds, and 10 seconds was chosen. A rebind therefore takes effect after KV's
> propagation plus that cache, which is accepted because bindings change very rarely. A KV miss must not
> fall back to a synchronous directory read. Built in
> [#4727](https://github.com/substrat-run/substrat/pull/4727), open on this date.

**An app calls another as itself, or as the person signed in to it.** The dependency says which, per
contract, and as itself is the default (D-89). Both work the same way whichever app is the plugin and
whichever is the host.

**A call as the person carries a token made for that one call path.** The calling app exchanges the
person's live sign-in at the issuer for a token that names the person, the receiving app as its
audience, the calling app as the one acting, and the `peer` channel. It never sends a token of its own
making or the one it signs the person in with. The token proves that the person signed in to the calling
app, and that the app's session for them still lives. It does not prove that they are still signed in at
the issuer, or that they are behind this request.

**An app calls as the person only while it answers a request of theirs.** This is a rule for the calling
app, and nothing at the receiving app enforces it: the calling app keeps what it trades for the token on
its own server, and could trade it while the person is away, for as long as their session there lives.
Only a schedule with no session behind it is ruled out by the token. What bounds a caller that breaks
the rule is the keys the receiving app delegates to it.

**Such a call may write directly when both apps have one owner, or when a host calls a plugin bound to
it.** D-90 queues a write between apps. A call with the person's token is made by host code with no
transaction open, so between those two it may write without the queue (Q5). Any other app may only read
as the person, whether or not it declares itself a plugin. It writes as itself, through the queue. That
limit stands until the platform can prove that the person is present. A write from module code, or as
the app, stays queued.

**The receiving app decides who the person is, and what they may do.** It verifies the token itself. An
app that owns its people reads its own directory. An app that takes its people from a host asks the
install of the host that made the call. A person the receiving app does not admit is refused. The call
creates no account.

**The call may do what both allow.** The person's own keys in the receiving app are the first limit, and
the keys the receiving app's declaration delegates to that caller are the second. Neither adds to the
other.

**An answer about a person is the calling install's answer.** It is kept per install, and where a host
has several installs in a tenant, what one says about a person is never used for a call from another.
The roles in it hold for the one call and are not seated. Only the person's own sign-in to the dependent
seats roles there, from the install the dependent is bound to. This replaces K-63's one seat per person
for calls a host makes.

**The person is whoever the calling install says.** The id it answers is the principal in the dependent,
as in K-63. Two installs that answer the same id for a login name one person there. Two that answer
different ids name two, each with rows of their own. An erasure at one install removes what was kept
from that install's answers, and refuses that person in calls from it.

**A peer call may name a scope:** an install of the receiving app in the same tenant, or a child scope
under one. A bound caller may name the install it is bound to and the scopes under it, with one
exception: while it serves a call from another install of its host, a dependent may ask that install the
person contract's questions, and nothing more. The router admits that from the caller it verified
itself, never from a scope the dependent names. A scope that does not exist, is not that app's, or that
the caller may not name gives one and the same refusal, and the call is never served by another scope
instead. A call that names none is resolved as today: the tenant's one install, or the bound one.

**The history names both.** An event and a denial written during such a call carry the person as the
actor and the calling app as the one that acted for them.

## Why

**The two directions are one problem.** A host can call its plugin as the person today (#3161). The
plugin cannot call back as them, because only an app that takes its people from another has the check
that admits such a call. A plugin that needs one of the host's records therefore reads it as itself,
with keys that see every person's records, and has to filter in its own code. That is the check the host
exists to make.

**The receiving app is the only one that can decide.** If the caller's word were enough, the code of any
one app could name any person in the other. With the issuer's token it can name only those who signed in
to it. Only the receiving app knows what that person holds in it.

**One fixed install is the wrong one to ask.** A business with one install per store has plugins called
from every store. Asking one bound store who a person is refuses someone in every other store because
that one has never seen them (#3436). The router has already verified which install made the call, so
that one can be asked without a setting.

**Seated roles cannot hold two answers.** A plugin has one scope. If each store's answer were seated
there, store B's would take away the roles store A's gave, and two calls at once could each run with the
other's.

**A queue is the wrong place for a person's token.** A queued write would have to keep the token, or
write without the person. So a direct write is the only one that is theirs in the host's own checks.

**A direct write rests on trusting the calling app's code.** That app can act for someone who is away. Two
apps of one owner already share that trust. A host has it over a plugin bound to it, because it decides
who the plugin's people are. An app by another author does not. The limit rests on two facts the
calling app cannot state for itself: the registry holds who owns an app, and the tenant's binding says
which app is the host of which. A rule on the `plugin` marker would be one an author escapes by leaving
the marker out. The limit can be lifted later without breaking an app. Adding it later would break them.

**A fall-back to another scope is a silent wrong answer.** The caller named a scope because it means the
data in it. Data from another install of the same app has the right shape and belongs to someone else.

## Alternatives rejected

- **The calling app forwards the person's own token.** Whoever receives it could use it at every app
  that accepts it.
- **The calling app states who the person is**, signed as an app. The author of one app could then act
  as anyone in another.
- **The host's answer is carried in the call**, written by the host's code (a choice #3436 names). The
  receiving app would take a role from the body of a request.
- **A person is admitted by the plugin once, for all installs of the host.** It is simpler, and it
  gives a person removed in one store the answer another store gave.
- **Any app may write directly as the person.** It is one rule instead of two, and it lets an
  author the host does not know write as a person who is away.
- **The scope is part of the operation's input.** Then each app checks it by hand, and one that
  forgets reads the wrong scope.

## What it changes in the build

- The door of an app that owns its people admits a person's token as a dependent's does now, judged by
  its own directory and held to its `delegations`. An app that declares none answers as today.
- An optional scope on the peer call. The router finds it within the tenant and the app, or refuses.
- The router tells a dependent's outbound call which install it is serving a call from, and admits the
  person contract's questions to that install. Today it passes on a depth and no scope.
- A dependent keeps answers, erasures included, per calling install. The scope host takes a call's
  roles with the call, where today it reads only seated ones.
- D-90's refusal of a synchronous command lets a call with a person's verified token through when
  both apps have one owner, or when the caller is the host the called plugin is bound to. From any
  other app such a call reaches declared reads only.
- `demos/notes` reads a list of `demos/todo` as the person, in place of the question it asks as itself.
- All of it is off for an app until it declares a use. No app changes by upgrading.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-11.

| | Question | Answer |
|---|---|---|
| Q1 | May a person's call reach an app that has never seen them, and create them there? | No. They are refused, and the app's own invite or sign-in lets them in. A dependent is no exception: it admits whoever the host vouches for, as today |
| Q2 | Is what one install of a host says about a person kept for calls from its other installs? | No. The answer holds for calls from that install, and its roles for the one call. They are not seated, which amends K-63 |
| Q3 | May a bound caller name another install than the one it is bound to? | No. The binding is the tenant's choice of install. The one exception is the question above: who the person is, asked of the install whose call it is serving |
| Q4 | Is a person the same principal in a plugin whichever of the host's installs called it? (#3436) | Only where the host gives them the same id in each. The plugin takes the id it is answered and does not match people across installs itself: with two ids they own separate rows, and each install's erasure reaches its own |
| Q5 | May a call that carries the person's own token write directly, where D-90 queues a write between apps? The token proves that the person signed in to the calling app and that their session there still lives. It does not prove that they are at the screen: an app that breaks the rule could write for someone who is away, within the keys the receiving app delegates to it | Yes when both apps have one owner, or when a host calls a plugin bound to it. Any other app only reads as the person, plugin or not, until the platform can prove presence. It can still write as itself, through the queue. This amends D-90 |
