---
id: D-94
date: 2026-12-10
layer: plan
title: "A tenant's people build in the studio with the sign-in they have at its app, and its owner decides per person who may build"
status: accepted
aliases: []
amends: [D-80]
tracking: ["#3439"]
---

# D-94 — A tenant's people build in the studio with the sign-in they have at its app, and its owner decides per person who may build

> **Decided by the owner on 2026-12-10**, answering the question
> [D-80](./D-080-any-tenant-may-own-apps-a-host-it-depends-on-never-co-owns-them-and-a-managed-tenant-is-billed-through-its-manager.md)
> left to a separate entry: how the studio learns who a person is when they sign in to an app of the
> tenant and never to the platform, and what the tenant has allowed them. The example the owner
> answered: a company runs a back office on Substrat for its customers, one customer is a managed
> tenant, and a person who works there signs in to that back office at the company's sign-in page and
> has no Substrat account. They want to add a module of their own with the agent in the studio. The
> owner's answer: they build with the sign-in they already have, and the tenant's owner decides per
> person who may build. Nothing here is built yet.

**The studio signs a tenant's person in where the tenant's people already sign in.** A tenant's
people app is the app that owns its people
([K-63](./K-063-a-tenant-s-people-are-owned-by-one-app-and-its-plugins-keep-the-master-s-answer-for-a-bounded-time.md)'s
master). For a managed tenant it is the app `provision-tenant` installed for it, and its issuer is
the manager's team auth-server
([D-72](./D-072-a-managed-tenant-signs-in-at-its-provisioner-s-team-auth-server-and-the-platform-registers-its-client-and-place-there.md)).
The studio offers that tenant a sign-in at that issuer. The platform registers the studio's client
there the way D-72 registers a managed tenant's own client: through the issuer's platform-gated
keyed ensure, keyed by the tenant, never by a client the manager names. No platform account and no
second sign-up is asked of the person.

**Who the login is comes from the tenant's people app, never from the browser.** After the sign-in
the studio holds a login: the issuer, the `sub` and the address the issuer verified. It asks the
people app who that login is, which is the question K-63's person contract already asks: a person id,
a status and the app's role keys, or nobody. Only an `active` person is let in. The answer is kept
for at most 300 seconds (`PEOPLE_TTL_SECONDS`), so blocking a person at the people app closes the
studio to them within that time, as it closes every dependent. When the answer has expired and the
people app does not answer, the studio lets nobody in.

**The tenant's owner decides per person, with a role in the people app.** The people app names one
of its roles as the role that lets a person build (its authors' role). The tenant's owner gives it
to a person, or takes it away, on the people screen the app already has, and the studio lets in a
person the people app answers `active` with that role. A person the app knows without it is told
that their tenant has not let them build. The manager has no say: D-80's rule that a host or a
manager never decides who may author a tenant's apps holds here too, since the role is assigned
inside the tenant.

**What such an author may do is what a team member may do in the studio, for that one tenant.** They
build, preview and release the tenant's own apps. The rest is unchanged: each change passes D-88's
gate as their tenant's, their use is metered against their tenant and billed through its manager
(D-80), and a release is promoted by the tenant as any release is. A studio session acts in one
tenant, and this sign-in reaches only the tenant whose issuer it came from.

**A platform login still works.** A person who signs in to the platform keeps building for the
teams they are a member of, as today. The two ways in meet at the tenant, and neither widens the
other: a platform login reaches no managed tenant it is not a member of, and an app sign-in reaches
no tenant but its own.

## Why

**The person already has a sign-in, and the tenant already decides who its people are.** Asking for
a platform account would recreate D-80's ownership problem as a sign-up step, and it would give the
platform a second list of the tenant's people to keep in step with the first. The people app is
where the tenant's owner already invites, blocks and gives roles. Deciding who may build there
needs no new screen and no new store, and a block reaches the studio by the same bound it reaches
every other app of the tenant.

**The issuer and the answer are both the platform's to trust, not the person's.** The studio's
client at the issuer is one the platform registered, keyed by the tenant, so a manager cannot point
it at another team's issuer. The person's identity is the people app's answer to a login the issuer
proved, read by the platform. Neither a header nor a claim a browser sends decides it. This is why
the record reuses K-63's question rather than adding a sign-in path of its own.

**A role, not a platform list.** A platform list of authors per tenant was the alternative. It needs
a new directory table and a screen where the owner edits it, and the owner would first have to be
recognised as owner by a platform that has never seen them sign in. The role costs one name in the
people app's declaration.

## What it costs

- The people app has to declare its authors' role, and a tenant whose app declares none has no
  authors who sign in this way. Its people can still be invited to a team and build with a
  platform login.
- The studio becomes a client at each issuer whose tenants build this way, registered and removed
  with the tenant as D-72's client is.
- A person blocked at the people app keeps a session that is already open for up to 300 seconds.

## Built, and not built

Nothing is built. The parts, each behind a control-plane setting set in no environment until it is
complete:

- the studio's client at a tenant's issuer, ensured through the keyed route and removed at the
  tenant's end;
- the studio's sign-in at that issuer, with a session that names the tenant;
- the platform's read of who a login is, from the tenant's people app, kept for at most 300 seconds;
- the authors' role in a people app's declaration, and the studio's check of it;
- `substrat push` for such an author. Until it is built, they build in the studio only.
