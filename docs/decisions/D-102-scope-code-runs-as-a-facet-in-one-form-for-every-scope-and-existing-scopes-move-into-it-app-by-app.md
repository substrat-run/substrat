---
id: D-102
date: 2027-01-01
layer: plan
title: "Scope code runs as a facet, in one form for every scope, and existing scopes move into it app by app"
status: accepted
aliases: []
amends: []
tracking: ["#3466"]
---

# D-102 — Scope code runs as a facet, in one form for every scope, and existing scopes move into it app by app

> **Decided by the owner, 2027-01-01**: one form at the end, a first app in production once TEST has passed,
> the owner asks the other teams, and an app may move without its entry being rewritten first. It follows the
> owner's word of 2026-12-25: few concepts, and moving data is cheap now. It answers what
> [target-architecture.md](../target-architecture.md) §17 asked as Q5, Q6 and Q7. What is built is in §7
> there, and only there.

**On the hosted platform, the code that handles a scope's data runs as a facet.** The platform's supervisor
receives every call and holds the alarm and the sockets. The app's modules and the scope's data are in the
facet, in an isolate named per (release, tenant, app), with an empty environment and no network of its own.

**At the end a scope has one form.** The object form, where the app's scope class is the Durable Object itself,
is there for the transition only. No app is exempt. Two things come first: none of the app's scopes needs the
object form, and nothing needs the record kept in it, which says for every scope, a new one too, which form
serves it. The second is not built. Deleting the old class is a step after that, and has no way back.

**Existing data moves, app by app.** An app first ships a release that carries both forms, and from then on its
new scopes start in a facet. Its existing scopes move after that. The order is: the trial in TEST, there and
back; one of the owner's own apps in production, new installs only; then, once that is seen to work, that app's existing
install. Only when that has been seen do any other app's existing scopes move. A person takes a backup right
before each move. A moved scope can be moved back for as long as the app's
release carries both forms. **Each step in production is asked on its own**: the release with both forms, the
move, and the step that takes the object form out of use. Another team's app moves only when that team has said yes.

**Archived scopes, copies kept as scopes and previews are not moved with the rest.** They stay in the object
form, and each needs an answer before that form is taken out of use for the app: it is moved on its own
(an archived one may be brought back first), its data is restored into a new scope, which starts in a facet,
or it is deleted by someone who may delete it. While one has no answer, the app keeps the object form.
Taking the form out of use never decides it. A stored backup belongs to no form: it can be restored into a new scope in
a facet, before that step and after it.

**An app with a hand-written entry moves without a generated one**, with the two additions #5836 asks for: it exports
the second scope class, and tells every host it builds about both. Its scope class has to be the plain one, with
nothing added to it. Its own data classes stay. Once no scope needs the object form, the step that takes
it out of use needs no change to that entry. A generated entry
([D-76](./D-076-a-generator-writes-typed-typescript-and-the-platform-refuses-a-release-whose-re-emitted-surface-differs-by-a-byte.md))
is needed for what is read from its declaration: routes in a facet, the delivery
broker's own facet, and the platform's own host.

**A plugin's scope inside a host app starts in a facet**
([D-84](./D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md)).
The host's release has to carry the facet form. The host's existing scopes do not have to move first.

## Why

**The primary goal is to turn off the old way of doing things**, with facets, the broker and the gate in place.
This record is the part about facets.

**Scope code in the object form has the network, and the platform can only observe it**
([D-58](./D-058-d-46-s-durable-object-limit-is-enforcement-only-do-originat.md),
[D-61](./D-061-do-originated-egress-is-observed-and-never-refused-d-46-s-limit.md)). Scopes of different
tenants may also share an isolate. A facet closes both, but only for the scopes that are in one.

**Two forms for good is two of everything.** Every later change to scopes would be built and tested twice, and
what the platform promises about isolation would depend on when an app was installed. Facets for new scopes only
was the alternative, and is not chosen for that reason.

**Moving data and rewriting an entry are two jobs.** Each has its own risk, and isolating an app's data needs only
the first. Tied together, the object form would stay until the last entry had been rewritten.

## What this costs

- A move copies the scope, and calls to it can wait while the copy is finished.
- A scope cannot be rewound to a point before its move, even after it is moved back. The backup taken right
  before the move is what remains.
- Until the last app has moved, both forms are kept working.

## Not decided here

- When the delivery broker itself moves into a facet, and its step that has no way back.
- Where a plugin's screens live, and routes and outgoing calls through the gate (§8).
- The self-hosted SQLite host, which has one process and no facets, and an auth server, which runs no scope.
