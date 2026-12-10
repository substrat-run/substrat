---
id: D-94
date: 2026-12-10
layer: plan
title: "A person builds in the studio with their sign-in at an app, for each scope the app says they may build"
status: accepted
aliases: []
amends: [D-80, D-84]
tracking: ["#3439", "#3535"]
---

# D-94 — A person builds in the studio with their sign-in at an app, for each scope the app says they may build

> **Decided by the owner on 2026-12-10**, approving a joint proposal for the D-80 and D-84 work.
> It answers the question
> [D-80](./D-080-any-tenant-may-own-apps-a-host-it-depends-on-never-co-owns-them-and-a-managed-tenant-is-billed-through-its-manager.md)
> left to a separate entry: how the studio learns who a person is when they sign in to an app of a
> tenant and never to the platform, and what they may build. The case the owner answered is a host app
> with one scope per store, where each store owner signs in at the app and builds plugins for their
> own store. Nothing here is built yet.

**The studio signs a person in where they already sign in.** It offers a sign-in at the issuer a
scope of the app signs in at: the issuer the directory records the platform delivering to that scope
([K-67](./K-067-a-store-call-s-second-envelope-version-names-the-actor-and-the-router-names-a-person-only-after-verifying-their-token.md)'s
record), never one the person or the app names. The platform registers the studio's client there as
[D-72](./D-072-a-managed-tenant-signs-in-at-its-provisioner-s-team-auth-server-and-the-platform-registers-its-client-and-place-there.md)
registers a managed tenant's own: through the issuer's platform-gated keyed ensure, keyed by the
tenant. No platform account and no second sign-up is asked of the person.

**The right to build is per scope, and the app that holds the scope answers it.** The right is a
login's for one scope, never for a whole tenant. The app answers it through a platform contract it
offers, `@substrat/studio.builder@1`: given the issuer, the `sub`, the address the issuer verified and
the scope, it answers whether that login may build for that scope. The platform asks the app's install
that holds the scope directly, with no binding, since the platform is the caller. The answer is kept
for at most 300 seconds, and when it has expired and the app does not answer, nobody is let in. Only
an app whose model offers the contract can let anyone build this way: the offer shows in its
`model.json`, and the permission key of the operation that answers it shows in its `PERMISSIONS.md`.
A studio session acts in one scope.

**Whoever runs the sign-in and the app is trusted with who builds, on purpose.** The issuer proves
the login, and the app answers who may build. Whoever runs them can let a person build, as they can
already let a person sign in and say who owns which store: the app's owner, or, for a managed tenant
that signs in at its manager's issuer through an app its manager pushes, the manager. A tenant chooses
that when it chooses the app. This amends D-80, which gave a host and a manager no hand in deciding
who may author a tenant's apps: one that runs the issuer or the app answering the contract has that
hand. The rest of D-80 stands. The host app's publisher, where that is another tenant, and a manager
never own or co-own the tenant's apps or its plugins, and never read a plugin's data.

**What such a builder makes is a plugin for that scope.** They push only a plugin (`plugin: true`)
whose uses bind to the host app. The push records the scope it was built for, from the studio
session, and an install into any other scope is refused. The host app itself and the tenant's other
apps are not theirs to change. The platform holds these bounds at push and at install, not only in
the studio.

**D-84's placement is amended to reach a child scope.** A plugin is installed into the scope it is
for: the host's home scope, or one of its child scopes
([K-64](./K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md)).
Its binding points at that scope, and the keys the host's offer opens reach that scope only, since
permissions are judged per scope.

**The plugin is owned by the tenant that holds the scope.** Owning an app stays a tenant's, as D-80
has it. In the case decided, that is the tenant that installed the host app and holds the store
scopes as its children, since K-64 keeps a child in its parent's tenant. The store owner, the person
the app answers for that scope, acts for that tenant in admitting and confirming the plugin, for that
scope only. The plugin is admitted as
[D-84](./D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md)
admits a plugin its tenant owns. Staff do not review it, as the owner decided on 2026-12-09 for an
app a tenant owns. The same store owner confirms its install. The host app's publisher admits nothing:
its app only vouches for who the store owner is. That tenant's owner keeps D-80's owner's rights over
the plugin beside the store owner, and may remove or disable it. The builds and the plugin's running
are metered against that tenant's month under
[D-88](./D-088-a-team-uses-five-dollars-a-month-free-past-it-changes-need-a-card-and-usage-over-it-is-charged-monthly-at-the-markup-schedule-s-price.md).

**Every admission is written down.** Each time the platform lets a builder in for a scope, and each
install made this way, is written to the admin log of the tenant that holds the scope. That makes it traceable afterwards. It
is not a protection.

**A platform login still works.** A person who signs in to the platform keeps building for the teams
they are a member of, as today. The two ways in meet at the tenant, and neither widens the other: a
platform login reaches no tenant it is not a member of, and an app sign-in reaches no scope the app
did not answer for.

## Why

**The person already has a sign-in, and the app already knows which store is theirs.** In the case
decided, every store is a scope of the host app, and the app decides who owns each. Asking for a
platform account would add a sign-up step, and a platform list of builders would be a second list of
the app's people to keep in step with the first.

**Per scope, because the right belongs to a store.** A role across the tenant would let one store
owner build for every store. A question that names the scope is answered by the app that knows the
store.

**A contract the app offers, and not a role key.** It is opt-in: an app that offers nothing lets
nobody build this way. It is visible where a reviewer already reads an app's surface, its model and
its permission diff. D-84's declarations carry an offered contract as they are, so it needs no new
kind of declaration.

**The trust is stated, not denied.** A first draft of this record said the manager had no say. A
review found that it could not hold: the manager runs the issuer that proves the login and, in the
case decided, pushes the app that answers, so it could let anyone build. Nothing the platform can
check sits outside what the app controls. It gives the app no new power over a store's data, which
the app's own code can already reach. So the record says who is trusted, and writes each admission
down.

## What it costs

- A tenant whose issuer, or whose app answering the contract, is its manager's or its host's trusts
  it with who builds, as it already trusts it with who signs in.
- An app has to offer `@substrat/studio.builder@1`. One that does not has no builders who sign in
  this way. Its people can still be invited to a team and build with a platform login.
- The studio becomes a client at each issuer whose apps' people build this way, registered and
  removed with the tenant as D-72's client is.
- The tenant that holds the scope owns each plugin built for it and pays for its builds and its
  running, though a store owner, not its own owner, decided to build it.
- A person the app stops answering for keeps a session that is already open for up to 300 seconds.
- D-84 needs what it did not have: an install into a child scope, a binding to it and a peer call
  into it.

## Built, and not built

Nothing is built. The parts, each behind a control-plane setting set in no environment until it is
complete:

- the studio's client at the issuer, ensured through the keyed route and removed at the tenant's end;
- the studio's sign-in at the issuer a scope signs in at, with a session that names the scope;
- the definition of `@substrat/studio.builder@1`, and the platform's read of it, kept at most 300
  seconds;
- the push's bounds for such a builder and its record of the scope;
- the install into a child scope, its binding and a peer call into it;
- the store owner's admission and install confirmation, and the admin-log rows.
