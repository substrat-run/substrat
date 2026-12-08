---
id: D-83
date: 2026-11-29
layer: plan
title: "An app has environments: production always, and others beside it, and the dashboard shows an app and its installs as one object"
status: accepted
aliases: []
amends: [D-43, D-75, K-74]
tracking: ["#3530"]
---

# D-83 — An app has environments: production always, and others beside it, and the dashboard shows an app and its installs as one object

> **Accepted 2026-11-30**, with all four positions, by the maintainer. It was proposed on 2026-11-29,
> from the maintainer's lean on reading the target against a glossary of their own: the dashboard
> should stop showing a vertical and an app as two things, every app should have a production
> environment, and more should be addable. Step 1, the merged dashboard, was built before it was
> ratified (#3545), as the record allowed. Nothing in it changes what an app that runs today does.
>
> **Owner decision 2026-12-08: several installs and the home scope ([#3625](https://github.com/substrat-run/substrat/issues/3625)).** A tenant has one install of an app that declares scope types. An app that declares none keeps today's rule, under which its earliest install is its home. Nothing is moved into a home scope until what it would hold is measured.

**The dashboard shows one object, the app.** [D-75](./D-075-five-concepts-and-one-glossary-scope-module-app-store-dependency.md)
made *app* the outward word for what the code calls a vertical. The dashboard had two pages:
Verticals, for the pushed versions, their admission and their promotion, and Apps, for an install
with its data and hostname. They become one. The owner of an app sees its versions and promotes
them. A tenant that installed an app somebody else published sees its own install, and nothing of
the publisher's versions, other installs or other environments.

**Every app has a production environment, and it is what runs today.** The channel `prod`, the one
serving script, the installs and their hostnames are that environment. `prod` is its identifier. A
command, a route or a link that names no environment means production.

**More environments can be added beside it.** An environment is a name on an app. It has the scopes
that belong to it, the version bound to them, and hostnames, settings and connections of its own. A
tenant has scopes in an environment only when it has been given that environment. An environment is
never a pointer without scopes: that is what `dev` and `staging` were, and why #509 retired them.
The registry's channel stays `prod` alone.

**A preview is an environment with an expiry.** A tagged preview that is pinned
([D-43](./D-043-per-pr-preview-instances-a-private-vertical-s-pr-forks-prod-.md), `preview create
--tag … --ttl none`) is already a named set of scopes with its own bound version, its own hostname,
and data that is empty, seeded or forked. Environments are built on it. There is not a second
mechanism beside previews.

**Four positions, decided with it.**

- **An environment other than production causes no outside effects, unless it is given connections
  of its own.** That is today's rule for every scope that is not the install
  ([preview-and-snapshots.md](../architecture/preview-and-snapshots.md) §6). Giving an environment
  its own connections, to a provider's sandbox say, is a choice a person makes per environment. It
  never inherits production's.
- **An edge between two apps is bound per environment.** Production of one app is paired with
  production of the other. Another environment is paired with an environment of the other app, or
  it has no pair and its calls are answered from recorded ones, which is the lean of
  [one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md) §7.10. Nothing but
  production writes to production. Whether an environment with no pair may read the other app's
  production stays that section's question. Today a preview is never an end of an edge.
- **The two checkpoints are judged per environment.** A promotion's migration diff and permission
  diff are taken against what that environment serves, and an acknowledgement given in one
  environment does not carry to another.
- **A broker belongs to one environment.** [K-74](./K-074-a-broker-per-tenant-and-app-owns-every-message-a-scope-sends-once-the-scope-has-handed-it-off.md)'s
  broker per (tenant, app) becomes one per (tenant, app, environment). What an environment other
  than production sends never shares an object, a queue, a pause or a dead-letter list with
  production. Production's broker is the one K-74 names, and its name, `<tenant>/<app>`, does not
  change. Today a preview or a fork never hands off, so no second broker exists.

**Existing apps keep working, with no step by anyone.** No scope moves, no data is copied and
nothing is pushed again. Scope ids, the serving script and its Durable Objects, platform and custom
hostnames, secrets, settings, connections, schedules, the issuer registration and the channel history
are untouched. `substrat push`, `push --promote prod`, `promote`, `preview create` and the deploy
workflow the CLI generates take the flags they take today. The control-plane API changes additively
only. Every dashboard link to an app or to a vertical lands where it lands today. The pure SQLite
host behaves the same (D-14). This holds for each step separately, and a step that cannot hold it
is not taken.

## Why

**Two pages for one thing was a model of the marketplace, shown to people who are not in one.** The
split separates what is published from what is installed, and that separation is real when the two
belong to different tenants. For a private app they belong to the same tenant, which is the common
case, and its owner has to learn that "the app" is under Apps while "deploying
the app" is under Verticals. D-75 then gave both the same outward name. One object with two views,
decided by whether the reader owns it, keeps the separation where it is real.

**The objection to channels was to a pointer, not to an environment.** #509 traced every reader of
a channel row and found that each one filtered for `prod`: `dev` and `staging` could be written and
listed, and served nothing. Its conclusion was that the isolation boundary here is the scope, so a
non-production environment is a scope with data, which is a preview. This entry agrees and takes
the next step. A preview that is tagged and pinned already is an environment. What it lacks is a
name in the directory, a place in the dashboard, and the three rules above, so each team writes
those down for itself in a CI file.

**Production as an environment changes a word, and that is the point.** If production were the
app and the others were something else, every surface would carry two code paths: the real one and
the preview one. Calling production an environment with the identifier `prod` lets one path serve
both, and it lets the default (no environment named) keep every existing caller correct.

**No effects by default, because the failure is silent and outward.** A staging environment forked
from production holds production's customers. If it inherited production's connections it would
invoice them and mail them. The rule that a copy is inert has held since #2005 and has cost nothing
it was not meant to cost. Making effects a deliberate choice with separate credentials keeps the
mistake from being one click.

**What it costs.**

- **A script per environment.** A scope's Durable Object belongs to the script that serves it
  ([K-33](./K-033-verticals-serve-in-place-from-one-stable-script-per-version-.md)), and a promotion
  moves every scope on that script. An environment on another version than production cannot share
  production's script. Either it gets a stable script of its own and serves in place, or its data
  is carried onto each version's script, as a preview's push carries it today. In place is the lean,
  because carrying a large environment on every push is the cost K-33 was written to end. It
  multiplies with [K-65](./K-065-one-version-rule-an-install-follows-its-app-within-a-major-and-a-breaking-change-is-a-new-major-served-beside-the-old.md)'s
  script per major, and nobody has counted the result.
- **A dependency graph per environment.** Pairing environments across apps needs the dependency of
  the target ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)),
  and recorded calls need the mock profile of [target §8](../target-architecture.md#8-egress-credentials-and-connectors).
  Neither is built. Until one is, an environment other than production has no edges, as a preview
  has none.
- **Personal data in more places.** An environment forked from production is a copy of personal
  data that lives as long as the environment does. Who may fork production data is already gated
  (#3108), a sample can be taken in place of the whole (#3232), and a subject erasure has to reach
  every environment of the app.
- **A broker per environment.** One more object per tenant, app and environment that sends
  anything. It is addressed only when one of its environment's scopes hands off, so an idle one
  costs its storage. What it buys is that a flood or a paused receiver in a test environment cannot
  delay a production delivery, and that a dead-letter list never mixes the two.
- **A tenant at rest should cost storage only** ([D-79](./D-079-a-tenant-at-rest-costs-storage-only-and-every-platform-change-is-held-to-that.md)).
  An environment is more scopes, and scopes hibernate, so an idle one costs its storage. A schedule
  that ran in every environment would break that, and an inert environment runs none.

## Not decided here

- **Several installs of one app in one tenant** is decided (owner decision 2026-12-08): a tenant
  has one install of an app that declares scope types, and an app that declares none keeps today's
  rule, under which its earliest install is its home. Left open is the transition: whether an
  existing second install of an app that comes to declare scope types becomes a tenant of its own or
  a child scope under the home scope
  ([K-64](./K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md)).
  Existing second installs keep working whichever is chosen.
- **Modules per environment.** Which modules a tenant has is held by entitlements per tenant. Whether
  an environment may run a subset of an app's modules is left out.
- **What a tenant other than the owner may be given** in an environment of a listed app other than
  production, and whether a listed app may have one at all before K-65's majors are built.
- **Whether a loaded isolate is named per environment.** The target's facets are loaded per
  (release, tenant, app) ([target §7](../target-architecture.md#7-isolation-scopes-as-facets)). Two
  environments of one tenant on one release would then share an isolate, though never storage.
  Adding the environment to the id costs a loaded worker more per environment.
- **A ring or a cohort**: a named set of production installs moved to a version before the rest.
  That is a rollout inside production, not an environment.

## Order

The merge of the two pages is presentation only. It changes no directory row and no contract, and
it can ship before this entry is ratified in the rest. After it: the environment as an object in the
directory, built on the pinned preview; then where an environment's data lives when its version
moves; then edges; then effects. Tracked in #3530.
