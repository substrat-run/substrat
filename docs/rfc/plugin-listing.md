---
status: proposed
layer: plan
description: "How a plugin is listed, admitted on its bytes and installed with the two checkpoints shown to the tenant's admin, placed as an app of its own. It reuses what a listed app has (the listing, staff admission and an install that follows within a major) and adds three things: a host link through contracts (app-contracts.md), a digest the control plane takes of the bytes it stores, and an install review. Design for #3535 step 2. D-84 decides the direction. Q1 is answered (owner decision 2026-12-08: through the one dependency declaration, then contracts), and seven owner questions are open."
---

# RFC: a plugin as a listed module, placed as an app of its own

> **Target architecture — this RFC designs one step of a ratified part.** It is a source of
> [target §1](../target-architecture.md#1-the-model-and-its-words), the plugin row, and it reads
> the separate declarations between two apps that
> [target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)
> replaces with one dependency. How much of either is built is in
> [target-architecture.md](../target-architecture.md) and only there.

**Status:** proposed. **Decided by:** [D-84](../decisions/D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md),
ratified 2026-11-30. **Tracking:** #3535, step 2. **Reuses:**
[marketplace-publish.md](../architecture/marketplace-publish.md) (listing, publish gate, §5.1
versions), [D-36](../decisions/D-036-the-staff-admission-gate-moves-to-the-audience-boundary-a-pr.md)
(admission at the audience boundary), [K-65](../decisions/K-065-one-version-rule-an-install-follows-its-app-within-a-major-and-a-breaking-change-is-a-new-major-served-beside-the-old.md)
(follow within a major), and the shape of
[D-65](../decisions/D-065-a-store-driver-release-runs-after-a-person-approves-its-uploaded-bytes.md)
(an approval names the bytes).

## 1. What this designs

D-84 says of a plugin: "No plugin runs unadmitted or unseen." A listed plugin's release is
admitted by staff on its uploaded bytes. A plugin its tenant owns is admitted by its owner.
Installing one is the act of the tenant's admin, and it shows them the plugin's permission keys and
roles, its migrations, the host contracts it uses and the hosts it declares. An install follows
its publisher within a major.

This note says which of today's mechanisms carries each of those sentences on the placement that
runs today, **a plugin as an app of its own**, and what has to be added. It does not design the
placement inside the host app (steps 4 to 6 of #3535), what a host declares as extensible (step 3),
a plugin written in the studio (#3439), or marketplace terms.

## 2. What a listed app has, and what is missing for a plugin

| D-84 asks for | What a listed app has on `main` | Missing for a plugin |
|---|---|---|
| A listing | `substrat publish` requests it, staff flip `listed` (`setVerticalListed`), and the catalog shows `listed \|\| ownerTenant === tenant` | The catalog does not know that a plugin needs its host installed |
| Staff admission of a listed release | A listed app's push lands `pending`, and staff `admitVersion` admits it. `setVerticalListed` refuses while prod points at an auto-admitted version | The admission vouches for the version's digests as the uploader reported them. The control plane stores `manifestDigest` (a sha256 of the modules, computed where the push ran) and does not hash the bytes it stores |
| A tenant's own plugin admitted by its owner | A private app's push lands admitted with `AUTO_ADMISSION_NOTE` (D-36) | Nothing |
| An install that follows its publisher within a major | Built (K-65): a listed promote reaches every install on the major, a breaking one is refused within it, and a new major is served beside the old one | What the admin was shown can widen inside a major, and nothing ranks that (§6) |
| The two checkpoints at install | The app's **owner** acknowledges a promote review bound to a digest (`promoteReviewDigest`). The **installer** sees the env-spec form and the identity choice | Everything: nothing shows the installer the permission surface, the migrations, the host contracts or the outbound hosts |
| Attached to its host, and deleted when uninstalled once its data has been offered | Retire, and the app export (`GET /apps/{scopeId}/export`) | The host link itself, and an uninstall that offers the export first |

So a plugin as a listed module is a listed app with **a host link**, **admission on its bytes**
and **an install review**. The three sections below design them, and §6 and §7 cover a release
inside a major and the uninstall.

## 3. The host link

A plugin is linked to its host **through contracts**, as D-84 says: the host offers contracts, the
plugin uses them, and an install binds each use to one install that offers it.
[app-contracts.md](app-contracts.md) designs it. This section earlier recommended that a plugin name
its host app, `substrat.plugin: { host, major }`. That tied a plugin to one app's name and the whole
app's major, which is the shape D-84 replaced, and it is not built. The maintainer gave the contract
direction on 2026-12-04 (owner decision Q1).

- **An install needs its host.** Installing a plugin is refused unless a live install in the tenant
  offers every contract it uses, with a shape that fits. The catalog shows a plugin only to a tenant
  that has one.
- **A host install is not retired from under its plugins.** Retiring an install is refused while a
  live install is bound to one of its offers, and the refusal names that install. This is the same
  answer `adopt-major` gives about the apps a move would break.
- **The link is a fact, not a new channel.** The plugin still reaches its host through the door:
  peer calls, delegations, events it imports and the person contract (K-63). The binding says which
  install those reach, in place of a name each side writes about the other.
- **One host, and not a plugin.** An app declares that it is a plugin, every use of a plugin binds
  to an install of the same app, and that app is not a plugin (D-84). An install that would bind a
  plugin to two apps, or to a plugin, is refused ([app-contracts.md](app-contracts.md) §4 and §6).

> **Target architecture — the target replaces the separate declarations.** The contracts are the
> contract half of the one dependency of [target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency).
> When that dependency is built, the separate declarations a plugin and its host write today stop
> being separate.

What a plugin may use of its host is **what the host offers**. Today a host names its plugins:
`demos/todo` admits Notes as a peer for the person contract, and a third party cannot write a plugin
against a host that does not name it. With offers, a third party can write against exactly what a
listed host offers ([app-contracts.md](app-contracts.md) §6), and the host's publisher does not limit
who does (owner decision Q2, answered 2026-12-10).

## 4. Admission on the bytes

D-65 gives a store driver an approval keyed by `(driver, sha256)`. A listed release gets the same
property with less machinery, because a listed app's admission is already a staff act on one
version:

1. **The control plane takes the digest.** At publish, before it uploads the version's archive
   script, the control plane computes a sha256 over the module bytes it received, in the order it
   uploads them, and stores it on the version as `bundleDigest`. The reported `manifestDigest`
   stays on the version as what the push said. The admission reads `bundleDigest` and never the
   reported one.
2. **Staff admit those bytes.** `admitVersion` on a listed app's version records the
   `bundleDigest` it vouched for, with who and when, in the admin log. Since D-66 the platform
   builds every release from a source revision, so the reviewer reads the revision the version
   names (`origin.gitRepo`, `origin.gitCommit`) and the hosted review runner's findings for it
   (#2365).
3. **Every upload re-hashes.** Serving a version in place, serving a new major from its own script
   and a rollback all read the module bytes back from the archive script. Each re-hashes them and
   refuses the upload when the result is not the admitted `bundleDigest`.

A tenant's own plugin is admitted by its owner as a private app is (D-36). Its `bundleDigest` is
recorded all the same, so it is admitted on its bytes when it is later listed.

The digest is a new fact on the registry's versions table, which is the platform's registry and
not a tenant's data. Whether it joins the K-68 mirror is checked when it is built, and the step is a
checkpoint (`[CHECKPOINT]`): a directory column, its deploy order, and a fleet of versions pushed
before it, which carry no `bundleDigest` and are refused listing until re-pushed.

## 5. The install review

The tenant's admin sees one review before an install binds. The control plane computes it from
the version the install would bind (the plugin's prod version), as a read:

| Shown | From |
|---|---|
| **Permission keys**, each with its description; the keys reserved to a system principal marked | the version's permission registry |
| **Roles**, each with its keys, and the keys granted to the installing admin (`ownerGrants`) | the registry's role templates and the install spec |
| **Entity-grant shapes** | the registry |
| **Migrations**, in host order, with their declared moves and discards | the version's stored migrations, as the promote review reads them |
| **Host contracts used**: the host and its major, the operations it calls, the delegations it accepts, the events it imports, and whether it takes its people from the host (`identity.person@1`) | the stored manifest |
| **Hosts it declares**: its outbound hosts and the connectors it declares | `outbound`, `connectors` |

- **It is bound like a promote review.** The read returns a digest over exactly what it shows,
  computed as `promoteReviewDigest` is (`'install-review/2'` since the contracts joined it, the server's stored rows, never the
  client's). The install request carries it, and the install is refused when the plugin's prod
  version has moved or the review no longer matches.
- **It is recorded.** The install writes the review's digest and the admin who acknowledged it to
  the admin log, beside the install.
- **The admin is whoever may install an app today**: the caller `dashboard/provision-app` admits.
  No new permission key.
- **One rendering.** The dashboard draws the permission half with the section tree `lint:permissions`
  writes into `PERMISSIONS.md` (`permissionsSections` in `@substrat-run/model-view`), so the admin
  reads the table the publisher's reviewer read.

## 6. A release inside a major

An install follows its publisher within a major (K-65), and one script per major serves every
install on it. One install cannot be held on an earlier release inside a major. So the only place
an admin can be asked again is a move between majors, which is already the tenant's choice
(`adopt-major`).

This note proposes that, for a listed plugin, **a release that widens what the install review
showed is ranked major**: a key added to a role template or to `ownerGrants`, a new delegation, a
new call target or a new host major, a new imported event, a new outbound host or connector. The
classifier (`@substrat-run/model-view/bump`) already ranks a permission change at least minor. It
would read the host contracts and outbound hosts from the manifest as well. A migration inside a
major follows as it does today, shown in the release notice with K-33's badge. The move to the new
major shows the install review again, over the version it moves to.

[marketplace-publish.md](../architecture/marketplace-publish.md) §5.1 leaves "whether a release
within a major that asks for more permissions waits for the installing tenant's approval" undecided.
That is owner decision Q5.

## 7. Uninstall

Uninstalling a plugin retires its app's install. Before it does, the dashboard offers the app
export, and the retire asks the admin to confirm that the export was offered. A refusal to wait for
the export is the admin's to make. The plugin's data is deleted with its scope, as an app's is.

## 8. What stays as it is

- `demos/todo` and `demos/notes` run as two apps, with the person contract (K-63) and the delegated
  call (#3161). Notes may add the host link; nothing requires it to.
- An app that is a plugin today and declares no host link keeps running as an app. Adding the link
  is its owner's choice.
- No contract between a plugin and its host changes shape.
- On the pure SQLite host a plugin's code runs in the host's process. A listing offered to someone
  who hosts for themselves says that the isolation is a property of the hosted placement (D-84).

## 9. Owner decisions

| | Question | Recommendation |
|---|---|---|
| Q1 | How a plugin names its host | **Direction given, 2026-12-04:** through contracts, not a host app. The host offers contracts named `@owner/name@major`, the plugin uses them, a use matches an offer by shape, only a declared offer can match, and the admin confirms the match at install. [app-contracts.md](app-contracts.md) designs it, with its own owner questions C1 to C8. This replaces the earlier recommendation, `substrat.plugin: { host, major }`. **Answered, owner decision 2026-12-08:** a plugin names its host in the one `dependencies` declaration (one-model §5.4), which comes before the contracts and keeps the five older declarations working. The uses it carries are matched to a host's offers as app-contracts.md designs, over the widened schema subset (#3977). Q2 to Q8 stay open. D-80 was ratified on 2026-12-08, after lane 4's spike. |
| Q2 | Who may list a plugin before the host declares what can be extended (step 3) | With contracts ([app-contracts.md](app-contracts.md) §6), any plugin that uses only what a listed host offers. Until hosts offer contracts: only a plugin that uses what the host's current major opens to it by name. Step 2 then covers the host's own publisher and the publishers it names. A third party listing against a host that does not name it waits for step 3. **Answered, owner decision 2026-12-10:** no limit. A host app's publisher does not restrict who builds on what it offers; the store's approval of a listing and the installing admin's confirmation are what protect a tenant. |
| Q3 | Admission on the bytes for plugins only, or for every listed release | Every listed release. A plugin is a listed app on this placement, and one admission rule is cheaper to hold than two. **Answered, owner decision 2026-12-21:** wider than recommended, and permanent. An uploaded module always waits for an approval of exactly the bytes reviewed, whoever owns the app; a release the platform itself built from a source revision is admitted automatically, a listed app's included, so staff review a listed app at its listing. |
| Q4 | The install review for plugins only, or for every install of an app the tenant does not own | Every install of somebody else's listed app. Nothing in it is plugin-specific except the host-contract row. Plugins first, if the order matters. |
| Q5 | A release inside a major that widens what the admin saw | Ranked major for a listed plugin (§6), so the admin sees the widening at the move between majors. Leave a listed app that is not a plugin under today's rule until it is decided for apps. |
| Q6 | Whether an install belongs to an environment (D-83) | Production only. A named environment installs no plugins until this is decided. |
| Q7 | Marketplace terms | List free plugins only until price, revenue and billing are decided. |
| Q8 | Where an installed plugin appears in the dashboard | On the host app's object (D-83), inside the existing tabs: listed on its Overview and managed under its Settings. No new tab. The catalog shows a plugin only where its host is installed. |

## 10. Build steps

Each is filed as its own issue and labelled `dibs`, so the hourly pipeline leaves them alone. None
waits for facets or scope types.

1. **The host link** (§3, #3611), built as [app-contracts.md](app-contracts.md) §11 steps 1 to 3: the
   declarations, the comparison, the install refused without an offering install, and the retire
   refused while a plugin is bound. Needs its owner questions C1 to C8, and Q2.
2. **Admission on the bytes** (§4, #3612): `bundleDigest` taken at publish, recorded by `admitVersion`,
   re-hashed before every upload. `[CHECKPOINT]`. Needs Q3. Independent of the others.
3. **The install review** (§5, #3613): the read, its digest, the install's refusal when it is stale, the
   admin-log line. After step 1. Needs Q4.
4. **The dashboard** (§5, Q8, #3614): the catalog filtered by host, the review in the install dialog, the
   plugins on the host app's object. After step 3.
5. **Ranking a widening release** (§6, #3615): the classifier reads host contracts and outbound hosts.
   After step 1. Needs Q5.
6. **Uninstall** (§7, #3616): the export offered before the retire. After step 1.
