---
status: proposed
layer: plan
description: "The shortest safe way to the first plugin that runs inside its host app (D-84's second placement): Notes inside Todo. The plugin's own release carries its module packaged for a facet, the control plane puts those admitted bytes beside the host's release, and the plugin's scope has the host's home scope as its parent, in an object of its own. The host calls it through the contract it already uses. A test of the biggest risk, the build in pieces, a trial in TEST, and what must be there before an install that is not a test."
---

# RFC: the first plugin that runs inside its host app

> **Target architecture — this RFC designs one row of a ratified part.** It is a source of
> [target §1](../target-architecture.md#1-the-model-and-its-words), the row on a plugin inside the
> host app, and it stands on [target §7](../target-architecture.md#7-isolation-scopes-as-facets).
> How much of either is built is in [target-architecture.md](../target-architecture.md) and only there.

**Status:** proposed. **Decided by:** [D-84](../decisions/D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md),
which says what a plugin inside the host is. This RFC says how the first one gets there. It was written before the code:
where the two differ, [scope-facets.md §10](../architecture/scope-facets.md) says what was built. §2 and §3 are corrected where the
design changed while it was built: the directory lists a plugin on the row of the host's home scope, and gives the plugin's scope no row.
**Tracking:** #3535. **Reuses:** [plugin-listing.md](./plugin-listing.md) (admission on bytes),
[app-contracts.md](./app-contracts.md) (the link to the host),
[K-64](../decisions/K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md)
(child scopes) and [scope-facets.md](../architecture/scope-facets.md) (the supervisor and its facet).

Every claim about the code is marked. **Read**: read in the source on `main`, 1 January 2027.
**Tried**: run in local workerd for this RFC, with scratch files that are not kept, or in PR 1's suite, which is.
**Assumed**: follows from what was read, and not checked. **Nobody has tried**: as it says.

## 1. The short answer

**The first version** is Notes' module in an object of its own inside Todo's script, drawn by Todo's own
screens as today. `demos/notes` and `demos/todo` are a plugin and its host today, as two apps. The path is shorter than D-84's order suggests, for four reasons.

1. **The host's own scopes need not be facets.** A plugin's scope is a new child scope. No scope that
   exists moves. This answers Q7 of the target document, and the decision on one form for every scope
   (accepted 1 January 2027, #3466) says the same: a plugin's scope starts in a facet. (Read.)
2. **Notes can be packaged today.** Its entry keeps a copy of each person's profile, and a generated
   *entry* refuses that beside a supervisor. A plugin inside the host ships its module and no entry,
   and Notes' module never reads the copy. The CLI's
   `bundleScopeFacet` packages Notes' module as it stands, into one file, with the same bytes
   each time. (Tried.)
3. **Todo needs no new code of its own.** It calls Notes by contract, through `door.peerAs`, and never names
   the app behind it. Where that call lands is the door's business. (Read.)
4. **No new screen is needed.** Todo already draws Notes with its own screens, from
   `demos/todo/src/notes-plugin-routes.ts`. (Read.)

**What was tried.** Notes' packaged module was loaded by the platform's supervisor class in Todo's
script, in an object of its own. Todo's scope host made the calls and knew nothing of Notes.

| Asked | Answer |
|---|---|
| Write a note and read it back | It works. The rows are in the plugin's own database. |
| Can the plugin's code reach the network? | No. The runtime refuses `fetch`. |
| What is in its environment? | The app's name and the release's id. No secret and no binding. |
| A person seated nowhere in the plugin, calling through the bound contract with a role for this call | Admitted, and recorded as the note's author. |
| The same call from a host that is not bound | Refused. |
| The same call with no role | Refused. |
| An operation outside the contract | Refused. |
| The same person with no host behind the call | Refused. |

**What that run did not prove:**

- **The edge.** It was local workerd. Nothing ran on Cloudflare.
- **Updates apart.** All of it came from one checkout. §2 has what PR 1 tried since. No migration of a
  plugin's own ran on a scope that held data.
- **Removal.** No plugin scope was archived, deleted, exported, restored or erased from.
- **A hostile plugin.** Notes is an honest module. Nothing tried to break out, lie in an answer, ask the
  platform for something, or use up time or memory. Only `fetch` and the environment were probed.
- **The way in.** The scope had no parent. A test made the calls that Todo's door would make, and chose
  the role that Todo would answer. No upload, install or sign-in took part.

So the runtime part works for an honest plugin.

## 2. How the plugin's module gets into the host's running release

**The bytes.** The plugin keeps one release. With `substrat.plugin.inside: true` in its
`package.json`, `substrat push` adds two text modules to it: the packaged module, and its facts (the
plugin's name and version, its roles, its offers, and how the host's roles map to its own). The
release then serves both placements. The version's own script keeps the two files as text that nothing
imports, because that script is the release's archive: each later upload reads it back and takes its
digest. The scripts that serve the plugin as an app of its own are uploaded without them.

**Who approves them.** Whoever approves that release today. The digest of a release covers all its own
modules (`bundleDigestOf`, read), so the two files are inside what was admitted. A changed byte is a new release.

**How they reach the host.** The control plane already adds modules and Durable Object classes of its own to a
script when it uploads it: the sweeper, the delivery broker, the pass box (read,
`platform-entry.ts`). They are kept out of the app's own digest. The plugin goes the same way:

1. The host's release is about to be served. The control plane looks up which plugin versions the
   app holds.
2. It reads each one's stored release, takes the digest again and compares it with the admitted one. A
   difference refuses the upload with the plugin.
3. It adds the plugin's text, a small facts module, and **a scope class of its own**, which the platform
   builds: it stands where the supervisor stands, knows only how to open plugin scopes, and has in it nothing that a plugin is not lent.

The host's digest does not change, and its publisher approves nothing. Every upload of a host's script
must do this. There are four calls of `deployVerticalScript` in `control-plane-api/src/api.ts` (read):
a version served in place (a promote, a step back, a staff re-serve), a named environment, a push's own
script, and that script uploaded again. An environment and a push's own script hold no plugin in the first version.

**A plugin cannot stop its host's release for good.** The plugin's text has a size limit, held at the plugin's own push. If a
plugin's bytes are missing, changed or of an unknown protocol, staff can serve the host without it, a step
back included. The plugin's scope is then shut: every call that needs the plugin's code is refused,
and its data stays. Two things still work, because they load no plugin code: deleting the scope, and saying that it is shut. Once a
script has run the plugin class, every later upload carries that class, also with no plugin in it.

**A plugin version is kept while a host has it.** The clean-up of stored releases counts a version as held while
any plugin scope, an archived one too, is on it.

**Why a class of its own.** The host's supervisor class opens a scope with the host's code. If a
plugin's data were in that class, a release that lacks the plugin would open it with the wrong
code. In a class of its own that cannot happen: with no plugin text there is nothing to load, and the
call is refused.

**How everybody knows that a scope is a plugin's.** It is a fact from the scope's birth, and not a choice between
the forms a scope can have. So it does not use the record that says which form serves a scope, which goes away (#3466).

- The directory lists the plugin on the row of the host's home scope. The plugin class writes the same name once, in its
  object's own table, before the first load. The plugin's code cannot write there. The record is never written again: the same
  name given again, as a second provision does, changes nothing, and any other is refused, the same plugin under another major too. A test in PR 2 holds it.
- The plugin's scope has no row of its own in the directory. So no sweep, listing, bill or drain meets it, and a door asked for
  its id answers as for an id that never was. A child's row would have every walk over scopes call the host's own class for it,
  in an object that holds nothing. What walks the host's scope and must reach the plugin reads the list, or refuses while the
  list names one: an erasure, a deletion, a move, a copy. A list that cannot be read refuses too. It never counts as no plugin.
  The platform's calls to a plugin's scope have routes of their own, so a host
  release that does not know them answers 404, and never opens the id as a scope of the host.
- A wrong name opens nothing. An object with no such record refuses, and under the host's own class the id
  holds no scope. No dump carries the name: at a restore the control plane gives it.

**How the supervisor loads the code for one child scope.** It asks the loader for
code under an id made of the plugin, its version, its digest, the tenant and the host app. The loader keeps
code by id, so an id without the version would go on running old code. The plugin's events carry the
plugin's version, not the host's.

**When they are updated separately.**

| What happens | What follows |
|---|---|
| The host releases | The same plugin version is added again. The plugin's facet restarts and its data is untouched. |
| The plugin releases, within its major | The host's *running* version is uploaded again with the new plugin text. The door that serves a version in place exists. In the first version a person presses it. |
| The plugin's migrations | They run in the child at its next call, append-only, as for any scope. |
| The plugin's new major | Nothing by itself. The scope's record names its major and is never rewritten, so in the first version data does not follow to a new major. It is a new install decision ([K-65](../decisions/K-065-one-version-rule-an-install-follows-its-app-within-a-major-and-a-breaking-change-is-a-new-major-served-beside-the-old.md)). |
| The host moves to a new major | That is another script, and a child follows its parent there (read). For a plugin's scope nobody has tried it, so the first version refuses the move while the app holds a plugin. |
| The host steps back | The plugin version stays as it is. If the older host was built before this design, staff serve it without the plugin, whose scope is then shut. |
| The plugin steps back | As for an app today: only to a version whose migrations the data allows. |

**One version of a plugin serves every tenant of the host's script.** That follows from adding it to
the script. Loading a plugin at run time by its digest would lift this. It is a later step.

**Releases that differ.** Today a supervisor and its facet always come from one build. Here the supervisor and
the scope host are as old as the host's upload, and the facet is as old as the plugin. PR 1 tries that.
(Tried: host, supervisor and facet each from 0.290.0, 0.300.0, 0.310.0 or `main`, all 64 combinations, each event naming the
releases that wrote it.) Every call as a person, every refusal, each update and each step back held. One thing did not: the
export in pages, asked by a host of 0.300.0 or later, is refused when the supervisor or the facet is 0.290.0. It came with **0.298.0, which is the floor**.

So the packaged file states the version of the protocol it speaks. The control plane refuses one it does
not know before it uploads anything, and says to package the plugin again. The oldest release that
works is a named constant beside the test that proves it.

## 3. What happens to the plugin's scope

The plugin's scope has the host's home scope as its parent, and its own object says so from its birth. The directory keeps one
nullable column on the home scope's row: a list of the plugins inside, each with its major, its scope's id and its state
(`installing`, `installed`, `removed`, and `loading` while a copy of its data is loaded back). An amendment to D-84 says so, and is the owner's to ratify.

The column "What exists" is what was there when this was written.

| Event | The child scope | What exists |
|---|---|---|
| **Install** | Made as a child. The plugin's roles are defined in it, never the host's. Nobody is seated, and it has no owner. The contract binding from the host is written in the same call. | The child provision exists (read). That it takes the plugin's roles and no owner is new. |
| **Update** | §2. | The serve-in-place door (read). |
| **Remove** | The plugin is shut and its data stays. Staff delete the data later, by name. A copy is taken first. Where none can be taken, nothing is deleted unless they say so in writing. The host's own data is not touched. | The archive, export and reap doors take a scope id (read). That they work for a child alone is assumed. |
| **Restore the plugin** | Its own copy is loaded into its own scope. Everybody erased since the copy is erased in it again before the plugin opens, and until then no install opens it. | The restore door, tried in PR 1's suite. **Known fault:** a load drops the host's binding, so the host is refused until the next pass over scopes writes it again. PR 8 writes it in the same call. A copy is loaded only into a scope of the same plugin, which PR 8 checks. |
| **Restore the host** | The plugin is **not** rewound. Notes may then name an item the host no longer has. | D-84 says so. A copy of a host carries no child (read). |
| **Erase a person** | The erasure in the host goes on to each of its plugin scopes, under the same person's id. One that cannot be reached is owed and tried again, as now. If a plugin never answers, staff delete its scope, which pays the debt. | The redact door exists. The step from host to plugin child is **new**: today the search for an app's plugins passes over scopes of the same app, and this child is one (read). |
| **Export** | The host's export holds the plugin's data as a dump of its own, which says which plugin it is of. | The export door (read). |
| **Delete the host** | Refused while it has a plugin's data, by a person or by a deadline. Staff delete that data first. | New. |

**Erasing a person must be built before the first install that is not a test.** It is the one row where doing
nothing is silently wrong. An erasure removes what a module declares about its own rows. Notes declares
nothing (read), so today a note stays as it was, in either placement. PR 9 has Notes say it.

**An install needs a permission review**, as a plugin's does today: its keys, roles and migrations are shown. In
TEST that is a person reading the two files that are already checked in.

## 4. What the plugin may read and do

**What holds it.** Its database is its own. It has no network, no secret, no binding and no handle
to the platform. It runs only when it is called. These are requirements on the plugin class,
each with a test in PR 2:

- **Only data crosses the seam.** Every answer and every error leaves the facet as JSON text of a limited size,
  and as nothing else. What the platform copies out, such as an export, is plain data and bytes, checked the same way.
- **The door parses.** It holds each answer to the contract's own output schema and drops what the schema does not name, so no
  host can forget.
- **A time limit.** A call has a time on the clock. Past it the facet is ended, and the same object answers the next
  call (tried). The class also sets a limit on processor time, which local workerd does not hold (tried). It must be measured on the edge before any plugin is switched on.
- **No wake of its own.** The class has no alarm at all. A time the plugin asks to be woken at is ignored, and its
  migrations run at the next call.
- **The host does nothing for it.** The host's own modules, schedules and event handlers are not the plugin's: a call to a
  plugin's scope goes out from a view of the host in which nothing is registered.

**How a person reaches it.**

1. The person asks Todo, signed in to Todo.
2. Todo's door sees that the contract is bound to a child scope of its own.
3. It asks Todo's own `todo/resolve-person` who the person is and what they may do, as Notes does today.
4. It maps the answer to the plugin's roles, from the facts module. For Notes: `member` becomes `writer`.
5. It calls the child as the person, with those roles for this call only and the contract's keys as
   the limit.

The child then decides by itself, by rules that exist (tried, §1). No token is traded and no second
sign-in happens, since both scopes are in one script. Nothing about the person is kept in the plugin except
what the plugin writes, such as who wrote a note. So there is no seat to take away later. A person who
loses access in Todo loses it in Notes at the next call.

**The attacks looked at.** Details that would help somebody are kept out of this document.

| Attack | Answer in the first version |
|---|---|
| The plugin sends data out | No network. The egress gate of target §8 is not passed to it either. And a rule for hosts: what a plugin answers is drawn as text, never as markup or as an address the page loads. Todo does so (read). |
| The plugin reads the host's secrets | They are never in its environment. |
| The plugin reads another scope, or another tenant's | It has no binding and no handle. Its code is loaded under an id with the tenant in it. |
| The plugin asks the platform for something, and it is done **in the host's name** | The child is registered under the host app, so this is the one to take seriously. Every platform request and every event delivery from a plugin scope is refused by the platform, by default. An allowed list comes later. |
| The plugin lies in an answer | The door parses it. The platform trusts nothing a plugin's facet says about its tenant, its version or its work left. |
| The plugin claims another plugin's bytes, or changed ones | The control plane takes the digest again at every upload, and the bytes come only from the stored release. |
| The plugin is called by someone the host never vouched for | Refused by the child, which needs the binding, a role and a key. |
| The plugin uses up the host's time or memory | The time limit above, a limit on the answer, and no wake of its own. The door also gives up after a set time. Not measured on the edge. |
| **The host reads the plugin's data** | **Not held in the first version.** See below. |

**The limit to say out loud.** **In the first version a plugin and its host have the same owner. Another owner waits
until the host's own code runs isolated too** (target §7). D-84 promises that a host's publisher cannot read a
plugin's data, and until then that is a rule and not a wall. Todo and Notes have one owner. The control plane
refuses any other pair. For another owner one more thing is needed: the packaged file is built by the
platform, from the plugin's source and with the platform's own kernel, and that is what is approved.

## 5. Screens

Todo draws Notes with the screens it has today. What comes later is in §8, and nothing before this depends on it.

## 6. What must not change for a plugin that is an app of its own

- Notes' generated entry, routes, sign-in and tokens. Its entry file stays the same byte for byte.
- The person contract, the kept answer and the seats at Notes' own door.
- Contracts. The same offer serves both placements. A plugin does not know where it runs.
- Installs that exist. None moves. A tenant that has Notes as an app is refused a second one inside
  Todo, because one binding names one scope.
- A host without a plugin uploads exactly what it uploads today. A test holds this.
- `demos/todo`'s checks over the pair of apps stay, and run as they do now.

## 7. The PRs

Sizes: small is under about 300 changed lines, medium under 900, large above that, tests included. They are estimates.

The order is what gives a plugin in TEST soonest. The biggest risk is tried first, before anything is built on it.

| # | PR | Size | Merged first |
|---|---|---|---|
| 1 | **Two releases in one scope, as a test.** A plugin's module packaged with an older release of the platform's packages, loaded by today's supervisor and called by today's host, and the other way round. Written, and it passes (§2). No product code. | small | nothing |
| 2 | **The plugin scope class.** The platform's class, its once-written record of which plugin, the load id, the protocol version, and the limits of §4. Notes in Todo as a kept workerd suite, and a module that misbehaves: it computes for too long, answers what is not data, asks to be woken, and names a false tenant. | large | #5842 and the facet work's own changes to the same files |
| 3 | **The release carries the packaged module.** `substrat.plugin.inside` and the two text modules. The version's own script, its archive, keeps them; a script that serves the app does not get them. Notes declares it. | medium | nothing |
| 4 | **The control plane adds an admitted plugin to a host's upload.** At all four calls, with the digest taken again, the size limit, the class kept in every later upload, the plugin's release kept, and the way to serve the host without it. Behind a setting that names the pairs, off everywhere. Same owner only. | medium | 2, 3 |
| 5 | **[CHECKPOINT] Install.** The directory column, the plugin's scope made with its roles and the binding, a staff door. Every platform request from a plugin's scope is refused. So is every door without a route for one (restore, rewind, snapshot, copy, move), with a test that walks the doors. A migration for a person to read. | large | 4 |
| 6 | **The door finds the child.** `peerAs` by contract goes to the child, with roles for this call, and parses the answer. | medium | 2, 5 |
| 7 | **First light in TEST.** Todo and Notes pushed, the pair named in TEST's setting, a throwaway tenant, a page with the steps. The first step measures the limit on processor time, on a pair made for it (§9). | small | 6, and the facets trial in TEST |
| 8 | **Remove and restore.** A staff door for remove, and a restore into a plugin's scope that writes the binding again and compares the plugin. | medium | 5 |
| 9 | **Erasing a person reaches the plugin.** Notes declares what happens to its notes. Also what an export of the host says about its plugin. | medium | 5 |

2 and 3 can be made at the same time. 8 and 9 can be made beside 6 and 7. They come after first light because
a throwaway tenant holds no real person's data, and deleting its host deletes the plugin's scope.
**No install outside TEST before 8 and 9 are merged and tried there.**

**No npm release is needed for first light.** The host's own release does not carry the plugin: the control
plane adds it at the upload. TEST's control plane is deployed from `main`, and Todo and Notes take the
platform's packages from the workspace (read). Production's control plane comes with a release, and an app
outside this repository needs the packages from npm.

**What it needs from the facet work.**

- **F6** (the supervisor answers a profile read) is **not needed**. Notes' module reads no profile
  (read). A plugin that does must wait for it, and PR 3 should refuse to package it.
- **#5842** (the way back out of a facet) is not needed. A plugin's scope has no other form to go back to.
- **The facets trial in TEST** is needed before PR 7, and not before PR 1 to 6. It shows on the edge
  what is shown here in local workerd. The plugin trial should not be the first to meet its faults.
- In production: new scopes as facets must have run there first, for the same reason.

**The first line in TEST that proves it works.** On a Todo in a throwaway tenant that has no Notes app:

> A person signed in to Todo writes a note on Todo's Notes page and reads it back. The row is in the
> child scope's database, and the request log shows no call to a Notes script.

**The second line, after PR 8 and 9:** the person is erased in Todo, their note is gone and the receipt names
the plugin's scope. Then the plugin is removed, and Todo's lists are as they were.

**What it does not deepen.** There is no new phase in the scheduled pass over every scope, and no new
caller of the credential the router shares with an app. The directory gets a column and no table. The
list of pairs is a setting, as the other trials have, and it goes away with the trial.

## 8. After the first version

- **A frame for a plugin's own screens.** It is assumed to be a frame of its own with limited access. That has
  been asked and not answered. It needs an address for the plugin's files, and a limited right for the frame to
  act with ([K-56](../decisions/K-056-a-runtime-installed-extension-acts-only-as-a-capability-the-vertical-mints-for-it.md)).
- **Routes of the plugin's own.** Until then, writing a note *on an item* stays out: that is a route of Notes'
  own door today. The notepad is what the first version shows.
- **Reading a person's profile copy** in the plugin's module (F6).
- **Plugins with another owner than the host**, and plugins a person builds in the studio (D-94). They wait for
  the wall in §4.
- Events in either direction, schedules, jobs, attachments, stores, connectors and network.
- More than one plugin in a host, and a plugin for a child scope such as one store.
- Loading a plugin at run time by its digest, so that tenants can hold different versions.
- Data that follows a plugin to its new major, as an install of its own does.
- A host's own step back that leaves the plugin out by itself, when the plugin is what stops it.
- Uploading the host again by itself when the plugin releases.
- Named environments and previews: until then an environment's copy holds no plugin.
- The dashboard: until then install and remove are staff doors.
- Moving a plugin from an app of its own to inside, or back.

## 9. What nobody has tried

1. A plugin's facet on the edge. All of this is local workerd.
2. A limit on processor time, and what a plugin that computes does to its host and to other scopes. Local
   workerd does not hold the limit. **It must be measured on the edge before any plugin is switched on**, in TEST's trial first: on a pair of throwaway apps made for it, since no script has the plugin's class before a pair is named.
3. A host script that holds a plugin's text: what it adds to the script's size and its start.
4. A plugin that means harm (§1), and each of the limits in §4.
5. An older host that meets a plugin's scope. The design says it is refused. PR 2 and PR 4 must show it.
6. Across releases (§2): a wake, a live read, a call the control plane signs, and a plugin whose own migrations moved on.

## 10. Questions for the owner

The work goes on with the advice on O1, O2 and O3 until the owner says otherwise.

| # | Question | Advice | What it holds up |
|---|---|---|---|
| O1 | Until the host's own code is shut in too, it could technically read a plugin's data. May the first version be limited to a plugin and a host with the same owner? | Yes. It gives a working plugin soon, and others wait for a wall that is already planned. | PR 4, and what we tell anyone who wants to publish a plugin. |
| O2 | When a plugin gets a new version, the host app must be uploaded again with it. Should that later happen by itself for small updates, without asking the host's owner? | Yes, within the same major version, and by hand in the first version. | Nothing now. It decides the step after the trial. |
| O3 | When a plugin is removed, should its data stay until a person deletes it, as a removed app's does today? The other way is to delete it by itself after a set time. | As today: a person deletes it, and a copy is taken first. Nothing is lost by a wrong click. | PR 8. It does not hold up first light. |
| O4 | Does a plugin show its own screens in a frame with limited access? | Yes. This has been asked already. | Nothing in this RFC. It decides the first plugin with its own screens. |
