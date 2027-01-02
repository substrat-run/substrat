---
id: D-84
date: 2026-11-29
layer: plan
title: "A plugin is a module with a scope the host's home scope owns, in an object of its own, and where it runs is a registration fact"
status: accepted
aliases: []
amends: [D-75, D-80, K-64]
tracking: ["#3535"]
---

# D-84 — A plugin is a module with a scope the host's home scope owns, in an object of its own, and where it runs is a registration fact

> **Accepted 2026-11-30** by the maintainer. It was proposed on 2026-11-29, from the maintainer's
> lean: once a scope's code is a loaded facet, a plugin need not be an app of its own. A person
> should be able to write a plugin, install somebody else's and publish one, and a plugin is always
> attached to the home scope. The maintainer chose the starting point: an object of its own, owned
> by the home scope. The placement as an app of its own is what runs today, and it keeps running.
> The placement inside the host app is not built: it needs scope types, which are not built, and
> scopes as facets, which are spiked.
>
> **Amended by [D-94](./D-094-a-person-builds-in-the-studio-with-their-sign-in-at-an-app-for-each-scope-the-app-says-they-may-build.md) on 2026-12-10**: a plugin is installed into the scope it is for,
> the host's home scope or one of its child scopes, and one built by a store owner signed in at the
> host app is admitted by that store owner for that scope only.
>
> **Owner decision 2026-12-10: the host link is contracts ([rfc/app-contracts.md](../rfc/app-contracts.md)).**
> A plugin declares that it is one with a `plugin: true` marker beside the contracts it offers and
> uses, declared as `offers` and `uses` in its model and carried by its manifest. It names no host:
> its host is the one app its uses bind to at install, and that app is not a plugin. A use matches
> only an offer of the same contract name (`@<owner>/<name>@<major>`, the owner being the registry slug
> as written, and `@substrat/…` the platform's own), by shape, and bounds, formats and defaults are
> ignored when shapes are compared. A private app's contract can be used only within its owner's
> workspace. A host's publisher does not limit who builds on what it offers: the store's approval of
> a listing and the installing admin's confirmation are what protect a tenant.
>
> **Owner's answer, 2026-12-21: what is admitted is the exact files, and the admission is permanent.**
> A person's review of a release covers the exact bytes it was given, and an approval of those bytes does not
> lapse. A changed byte is a new release and needs its own. A build the platform makes itself is approved
> automatically, so no person's review is asked for it. This changes nothing in where a plugin runs. What is
> built is in [target-architecture.md](../target-architecture.md), and only there.
>
> **Amendment proposed 2027-01-02, for the owner: where the directory keeps a plugin inside its host.** The plugin's scope
> has the host's scope as its parent, as decided here, and its own object says so from its birth. The directory does not give it
> a row, as [K-64](./K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md) gives a child scope: the row of the scope it is installed into lists it. A child's row would have
> every walk over scopes call the app's own class for it, in an object that does not exist. With the list nothing meets it by accident,
> and whatever must reach it reads the list or refuses.
>
> **In the same amendment: what a deletion does in the first version.** This record says a plugin is deleted with its parent, and
> that an uninstall deletes its data once that was offered for export. There is no export of a plugin's data yet. So until there is, an
> uninstall keeps the data, the parent's deletion is refused while it is there, and staff delete it first, by name. Nothing is installed
> outside a test environment meanwhile.


**A plugin is a module, not an app.** Its owner publishes and releases it on its own. The owner
is the app's owner, a tenant, or a third party. A plugin is installed into one app of one tenant.
It declares a dependency on its host's contracts, and the host declares what can be extended:
entity contracts, events and places in the interface. This replaces
[D-75](./D-075-five-concepts-and-one-glossary-scope-module-app-store-dependency.md)'s "a plugin
is an app with a dependency on its host".

**Where a plugin runs is a registration fact**, as
[D-73](./D-073-a-connector-is-its-own-deployable-unit-with-one-call-contract.md) says of a
connector. There are two placements, and the contract between a plugin and its host is the same
in both.

- **An app of its own.** This is what runs today: `demos/notes` beside `demos/todo`, with the
  person contract of
  [K-63](./K-063-a-tenant-s-people-are-owned-by-one-app-and-its-plugins-keep-the-master-s-answer-for-a-bounded-time.md)
  and the delegated call of #3161. It stays a placement.
- **Inside the host app**, as a scope of a type the plugin declares, whose parent is the host's
  home scope
  ([K-64](./K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md)).
  This needs scope types, which are not built, and scopes as facets
  ([target §7](../target-architecture.md#7-isolation-scopes-as-facets)), which are spiked.

**Inside the host app, a plugin has an object of its own.** Its scope is a Durable Object with its
own supervisor and its own facet. It is never a second facet in the home scope's object. Its code
is loaded under an id that names the plugin's release, the tenant and the app, so it shares an
isolate with neither the host's code nor another plugin's. Its database is its own, and neither
the host's code nor the supervisor reads it.

**A plugin is attached to the home scope, and to nothing else.** The home scope is its parent. It
is reached, and reaches, only through the door and only along that link. It is deleted with its
parent, and an uninstall deletes it once its data has been offered for export. A plugin does not
depend on another plugin.

**A plugin and its host are two transactions.** Nothing they write commits together. The host
announces through the events and contracts it declares, and a call in either direction passes the
door, as the person or as the app, as the dependency says. A plugin stops a write of the host only
through a step the host declares: reserve, ask, confirm. That needs the processes of
[target §6](../target-architecture.md#6-waiting-segments-and-processes). Until they exist there
is no synchronous hook.

**No plugin runs unadmitted or unseen.** A release of a listed plugin is admitted by staff on its
uploaded bytes, as a listed app is
([D-36](./D-036-the-staff-admission-gate-moves-to-the-audience-boundary-a-pr.md)) and a store
driver is ([D-65](./D-065-a-store-driver-release-runs-after-a-person-approves-its-uploaded-bytes.md)).
A plugin its tenant owns is admitted by its owner. Installing one is the act of the tenant's
admin, and it shows them the plugin's permission keys and roles, its migrations, the host
contracts it uses and the hosts it declares. Those are the two checkpoints, taken at install. An
install follows its publisher within a major
([K-65](./K-065-one-version-rule-an-install-follows-its-app-within-a-major-and-a-breaking-change-is-a-new-major-served-beside-the-old.md)).

**A plugin has no network of its own.** Once the gate of
[target §8](../target-architecture.md#8-egress-credentials-and-connectors) exists, it reaches the
hosts it declares and the tenant's admin allowed at install. Until then it reaches the outside
through a connector.

**Ownership stays as [D-80](./D-080-any-tenant-may-own-apps-a-host-it-depends-on-never-co-owns-them-and-a-managed-tenant-is-billed-through-its-manager.md)
has it.** The publisher owns the plugin's code. The tenant owns the install and its data. The
host's publisher holds what the host's contract gives and cannot read a plugin's data, in either
placement. A plugin owns no people (K-63).

**What runs today keeps running.** `demos/todo` and `demos/notes` run as two apps. An app that is
a plugin today does not have to move, and changing placement is its owner's choice. No contract a
plugin and its host speak today changes shape.

## Why

**A plugin was an app because a script was the only unit of isolation.** Somebody else's code
could not go into an app's own bundle: [D-30](./D-030-control-plane-the-shared-layer-across-n-per-vertical-deploym.md)
refused merged bundles for what they cost in migration order, blast radius and lockstep upgrades
between companies. A script of its own was the one way to keep that code apart, and a script of
its own is an app. A facet gives the same three things without a script. The first Track B spike
(`spikes/scope-facet-kernel`, measured locally only) loaded the kernel and an app's modules under
an id, and found a separate isolate per id, a separate database, rows that survive a load under a
new release id, and a `fetch` that throws. Isolation becomes a property of how a module is loaded
and stops being a reason for a second concept.

**"Attached to the home scope" can only be said from inside the app.** A parent link is declared
by an app between its own scope types (K-64). An app of its own has no parent in another app, so a
plugin that is an app is kept in step with its host by other means: an answer about a person that
is kept 300 seconds (K-63), an erasure that has to reach it, a deletion that has to find it. Inside
the host app the link does that work, and a call does not leave the app.

**An object of its own, because three things about a second facet are not known.** They are from
the same spike and from Cloudflare's documentation as read on 2026-11-29.

- Whether a facet and its parent run concurrently is not shown, locally or in the documentation. If
  they do not, a slow plugin in the home scope's object holds the home scope, and a plugin from a
  marketplace must not be able to do that.
- An object may have at most ten distinct loaded workers with requests in flight. The scope's own
  facet, a broker and a rollout take three.
- A newly loaded id grew memory by 28 to 66 MB locally, and the limit per object is not documented.

An object per scope is also the shape the target gives every scope, so a plugin's scope is an
ordinary one. What is given up is one point-in-time restore for the host and the plugin together.

**Placement as a registration fact keeps the plugin that works.** Plugins as apps run today, and
Track B is a spike whose deployed half has not run. Tying the definition to facets would make the
whole of it wait for the riskiest track in the target. With placement left to the registration, the
listing, the admission and the install checkpoint can be built on the app placement, and Track B's
fallback is the plugin's fallback too.

**What it costs.**

- **What an install runs is no longer fixed by the host's release.** Which scope types and modules
  an app has in one tenant becomes a fact about that install. The byte check of
  [D-76](./D-076-a-generator-writes-typed-typescript-and-the-platform-refuses-a-release-whose-re-emitted-surface-differs-by-a-byte.md)
  is taken per release of the host and per release of the plugin, and what is installed where is
  directory state.
- **A loaded worker per plugin and tenant.** The list price read by the spike is $0.002 per unique
  loaded worker and day, so a plugin a tenant uses every day costs about six cents a month for that
  tenant. An install nobody uses loads nothing, which keeps
  [D-79](./D-079-a-tenant-at-rest-costs-storage-only-and-every-platform-change-is-held-to-that.md).
- **The app's broker is shared.** A plugin's messages queue in the same broker as its host's
  ([K-74](./K-074-a-broker-per-tenant-and-app-owns-every-message-a-scope-sends-once-the-scope-has-handed-it-off.md)).
  A cap per plugin is needed and is not designed.
- **The pure SQLite host has no isolates.** There a plugin's code runs in the host's process. The
  contract is the same ([D-14](./D-014-every-kernel-contract-ships-a-cloudflare-adapter-and-a-pure-.md)),
  and the isolation is a property of the hosted placement. That has to be said where a plugin is
  offered to someone who hosts for themselves.
- **A fourth reader of telemetry.** A plugin's publisher needs to see how its own steps run, and
  nothing of the host's or of the tenant.
- **A restore of the host does not rewind the plugin.** They are two objects, as two apps are
  today.

## Not decided here

- **A second facet in the home scope's object**, once the edge has answered the three questions
  above.
- **A plugin in an app with many scopes.** Whether it may hold a link to a scope other than the
  home scope. [broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md) §7 proposes
  reference links that would carry it, and that section amends nothing yet.
- **Where a plugin's screens live**: in places the host declares, or in a sandboxed frame acting
  through a capability ([K-56](./K-056-a-runtime-installed-extension-acts-only-as-a-capability-the-vertical-mints-for-it.md)).
- **Marketplace terms**: price, revenue and who is billed.
- **Whether an install belongs to an environment**
  ([D-83](./D-083-an-app-has-environments-production-always-and-others-beside-it-and-the-dashboard-shows-an-app-and-its-installs-as-one-object.md)).
- **How a tenant's own plugin is written in the studio**, which is #3439.

## Order

A plugin as a listed module on the app placement, with the admission and the install checkpoint,
waits for nothing in the target. Then what a host declares as extensible. Then scope types (#2992,
#2993), then Track B (#3463, #3466), and last the placement inside the host app. Tracked in #3535.
