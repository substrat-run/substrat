---
status: canonical
layer: plan
description: "The target architecture in one place: what the platform is being built toward, each part marked with whether it is decided and whether it is built. Read it before any architecture/ or rfc/ document. Where one of them disagrees with it about where the platform is going, this document wins."
---

# Target architecture

The platform is moving from one shape to another, and the two are described in different
documents. `architecture/` describes what runs today. The target is argued across four RFCs
and some thirty decision records, several of them built in part. Read one at a time, they
contradict each other, and a reader cannot tell which sentence still holds.

This document is the one place that answers three questions for every part of the platform:

1. **What is the target?**
2. **Is it decided?**
3. **Is it built?**

It argues nothing. The reasoning stays in the RFC and the record each row names.

## How to read it, and which document wins

| You want to know | Read | It wins over |
|---|---|---|
| where the platform is going | this document | every `architecture/` and `rfc/` document, the master plan and the kernel design |
| whether a part of the target is built | the **Build** column here | an RFC's own "nothing here is built", which is true only on the day it merged |
| what a decision says, exactly | the record in [`decisions/`](decisions/) | this document's one-line summary of it |
| how something that is built works | the code, then `architecture/` | this document, which does not describe mechanisms |
| what a rule for module code is | `CLAUDE.md`, and the lints behind it | everything else. None of those rules change under the target (§12) |

Two consequences for anyone writing code or a design:

- **Build on what is built.** A part marked `not built` does not exist. Do not call it, do
  not assume it, and do not design as if it were there. Write against today's mechanism,
  and say in the PR which part of the target will replace it.
- **Do not extend what the target replaces.** Where a row's **Replaces** names today's
  mechanism, a new feature does not deepen the dependence on it: no new caller of the
  shared secret, no new phase in the scheduled pass, no new table in the one directory that
  grows with tenants times time. If a change cannot avoid it, the PR says so.

Other documents carry a marker where they describe something this document replaces. Every
marker starts with the same words, so `git grep "Target architecture — "` lists them all.
A marker says what is replaced and points here. It never says how far a part has come: that
is kept in this document and nowhere else, so that it can be wrong in only one place.

## Legend

**Decision** says how firmly a part is agreed.

| Value | Meaning |
|---|---|
| `ratified` | An accepted record in [`decisions/`](decisions/). This is the direction. |
| `proposed` | A record exists and waits for the owner. Treat it as the direction unless the owner says otherwise; several are already built in part. |
| `rfc` | Argued in an RFC with no record yet. It is the working assumption, and it may change before it is decided. |

**Build** says what is on `main`.

| Value | Meaning |
|---|---|
| `built` | On `main`, and the only path. |
| `switched` | On `main` behind a switch that is off by default. The old path is what runs until an environment or a tenant is switched. Whether a given environment has switched is a fact about that environment, read from its settings, and is not recorded in this repository. |
| `partly` | Some of it is on `main`. The row says what is missing. |
| `spiked` | No code on `main`. A spike under `spikes/` answered some of its questions. |
| `not built` | No code on `main`. |

## The whole target on one screen

| § | Part | Decision | Build |
|---|---|---|---|
| 1 | Five concepts and one glossary | `ratified` D-75 | `partly` |
| 1 | Scope types, a parent link, a home scope | `ratified` K-64 | `partly` |
| 1 | Any tenant may own apps | `proposed` D-80 | `not built` |
| 1 | A plugin is a module, placed as an app of its own or inside the host app, where the host's home scope is its parent | `ratified` D-84 | `partly` |
| 2 | A build runs to a recorded outcome without a client holding the request | `ratified` D-66 | `partly` |
| 2 | A generated entry replaces the hand-written worker entry | `ratified` D-76 | `partly` |
| 2 | A release is refused when its re-emitted surface differs | `ratified` D-76 | `built` |
| 2 | Stores per scope, run by the platform in a loaded isolate | `ratified` K-49, D-63, D-65, D-70, D-71 | `partly` |
| 2 | A store is reached with a proof an operation minted | `ratified` K-64 | `partly` |
| 3 | A signed envelope on every platform call; an app holds public keys only | `ratified` K-58 | `partly` |
| 3 | The envelope names the calling app, its scope and the actor | `ratified` K-66, K-67 | `partly` |
| 3 | One dependency between two apps, in place of five declarations | `rfc` | `not built` |
| 3 | A write in another app is queued, and a command has three outcomes | `rfc` | `not built` |
| 3 | Entity contracts and master data | `rfc` | `not built` |
| 4 | People are owned by one app; the others ask it | `ratified` K-63 | `partly` |
| 4 | A shared issuer prunes what expires and partitions by person | `proposed` K-71 | `partly` |
| 5 | A broker per (tenant, app) owns every message after commit | `ratified` K-74 | `switched`, and `partly` |
| 5 | The lake's payloads are sealed per subject | `ratified` K-74 | `switched` |
| 6 | An operation waits outside the scope's queue; a waiting write is a process | `rfc` | `not built` |
| 7 | Scope code runs as a facet per (release, tenant, app), with no network | `rfc` | `spiked` |
| 8 | One connector contract; where a connector runs is a registration fact | `ratified` D-64, D-73 | `partly` |
| 8 | A credential is bound to the host its connector declares | `proposed` D-81 | `partly` |
| 8 | Credentials are injected by the platform; app code never sees one | `rfc` | `not built` |
| 9 | One version rule: follow within a major, a breaking change is a new major | `ratified` K-65 | `partly` |
| 9 | An app has environments: production always, and named ones beside it | `ratified` D-83 | `partly` |
| 10 | The router reads routes from an edge read model | `proposed` K-72, D-77 | `switched` |
| 10 | The directory is a small registry and one object per tenant | `proposed` K-68 | `partly` |
| 10 | Nothing walks every tenant on a schedule | `proposed` K-69 | `partly` |
| 10 | A schedule is due by an event; a fixed cadence is a stated cost | `proposed` K-69, the owner's word on #3540 | `partly` |
| 10 | Data that grows with tenants times time leaves the objects | `proposed` K-70 | `partly` |
| 10 | Recovery by point-in-time restore and an incremental export | `proposed` D-78 | `partly` |
| 10 | A tenant at rest costs storage only | `proposed` D-79 | a rule, held in review |
| 11 | A trace id follows a call through every hop | `rfc` | `partly` |
| 11 | A local run speaks the hosted contract | `rfc` | `partly` |

---

## 1. The model and its words

**Target.** A tenant has a number of apps. An app is what is deployed: a set of modules at
fixed versions. Five concepts carry everything: **scope, module, app, store and
dependency**. An engine is a module published for reuse. A connector is a module with a
network part. A plugin is a module someone other than the app's owner may publish (D-84). Inside
the host app its scope has the host's home scope as its parent; placed as an app of its own, it has
no parent in another app. A rule attaches to one of
the five or to a property of one, and never to a noun of its own.

The words change outward only. The code keeps `vertical`, `engine` and `connector`, and the
directories keep their names.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| Five concepts and one glossary | `ratified` [D-75](decisions/D-075-five-concepts-and-one-glossary-scope-module-app-store-dependency.md) | `partly` | The record fixes the words. The published manual, the CLI's output and most of `docs/` still say vertical, engine and connector as separate kinds. Nothing in code is renamed, by decision. |
| A scope has a declared type and may have a parent | `ratified` [K-64](decisions/K-064-a-scope-has-a-declared-type-and-may-have-a-parent-and-nothing-crosses-a-scope-s-boundary-inside-its-transaction.md) | `partly` | A vertical declares its types on its permission surface (`scopeTypes` on `definePermissions`, `packages/contracts/src/scope-types.ts`): each type's modules, roles, stores, child types and how it is reached, checked at load, with one implicit `home` type when none is declared. `lint:permissions` shows the types and the keys each one has. Both hosts record a scope's type when it is provisioned, never change it, and run on each scope only its type's modules (`scopeTypesContractSuite`, on the pure host and on workerd): the pure host in its directory, the Durable Object in the scope's own `_substrat_meta`, read at wake, one class for every type. The hosted directory writes `scopes.scope_type` (mirrored to the per-tenant objects), `/internal/provision` carries the type to the vertical and is refused without its echo, and a copy or a sibling takes its source's type. A role a type does not hold is refused at the scope-role doors. The parent link (#2995) is built on both hosts: a `provision-child` intent (`provisionChildHandler`, registered in the control plane's drain) is the only writer of `scopes.parent_scope_id`, the link is fixed once written, and the host refuses another tenant's scope, a type the parent's type does not declare as a child, a parent not active, a copy and a child of a child (one level, also refused in the declaration). The hosted directory judges the parent again in the write's own unit. A new scope of a type other than `home` is refused without a parent, a copy excepted. On a deployed vertical the child's own object holds its link beside its type (`childOf` on `/internal/provision`, echoed back), which the CP-less host's doors read. Host code reaches a child through `getChildScope`, as a person whose own grants in the child are checked, and only from the child's own parent; a child whose type accepts `parent` only refuses a direct request. Archiving a parent archives its children in the same directory unit, and none comes back while it is archived. On the pure host, reaping a parent reaps its children. The hosted directory refuses a parent's reap while a child is not reaped, and every control-plane reap path reaps the children first. A copy carries no link and holds no children (`childScopesContractSuite`, on both hosts). The deploy manifest carries the types in its permission registry (left out when none, so no digest moves); a push is refused when they do not hold together, a type's stores are not the declared `runtimeNeeds.scopeStores`, or a store operation's key is not one the type's modules declare. A module-less coordinator judges a vertical's typed scope, and a child's parent rules, by the types its deployed version declares, and a promote or in-place serve that leaves out a type some scope holds is refused (`verticalScopeTypesContractSuite`, both hosts). The permission diff lists each type that changed. `substrat promote` and the dashboard and console promote dialogs name the types each migration runs on for an app with several types. The shared bump classifier ranks adding a type as minor and removing a type, narrowing what it admits, or an unrankable type change as major. Removing the sole declared `home` type restores the implicit `home` type and ranks as minor. Both hosts use that rank to refuse a listed app's breaking promote within its major, and `lint:changeset-bump` uses it to check the declared release bump. Missing: the call into a child over the router carrying K-66's calling scope and actor (until then a deployed vertical's host code calls a child in its own deployment only, and a child on another script reads as unknown), a child following its parent onto another major or environment script, and the app calling a child as itself, which waits on what a child type admits. Tracked in #2992, #2993 and #2995. |
| A home scope holds what concerns the whole tenant within an app | `ratified` K-64, D-75 | `partly` | Every (tenant, app, environment) has one, and nothing is stored for it (`packages/kernel/src/home-scope.ts`, one rule for both directories): production's is the app's earliest live install in the tenant (primary, parentless, of type `home`, earliest by when it was provisioned), so an existing install is its home scope with no column, backfill or step, and of a tenant's several installs the earliest is home and the rest stay ordinary scopes of the same type; a named environment's is its own preview. `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it on both hosts. An install (`install: true`, set by the dashboard's install and a manager's `provision-tenant`) is refused while the app has a live home scope in the tenant, judged in the directory write's own unit on both hosts (`homeScopeContractSuite`). A new typed scope that names no parent is a child of the home scope on a host that declares its types, and `provision-child` takes `parent: 'home'`. A sibling beside the home scope of an app that declares scope types (`provision-sibling`, the scopes route: `ProvisionScopeInput.sibling`) is refused as a second install is, in the same unit on both hosts, by the host's own types or, on a module-less coordinator, the deployed version's (`conflict`, reason `sibling_of_home`, which the drain settles at once); a new scope there is a child (`verticalScopeTypesContractSuite`, `childScopesContractSuite`). Missing: refusing a sibling of the home scope of an app that declares no types (what multi-scope verticals add sites with, and which has no child type to offer instead), which waits on D-83's open question on several installs; the peer resolution answering the home scope where it now answers `ambiguous`; and everything the home scope is to hold. Nothing is moved into it: it is measured before storage per tenant is removed. Tracked in #3625. |
| Any tenant may own apps; a host never co-owns them; a managed tenant is billed through its manager | `proposed` [D-80](decisions/D-080-any-tenant-may-own-apps-a-host-it-depends-on-never-co-owns-them-and-a-managed-tenant-is-billed-through-its-manager.md) | `not built` | |
| A plugin is a module; where it runs is a registration fact. Inside the host app, its scope has the host's home scope as its parent, in an object of its own | `ratified` [D-84](decisions/D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md) | `partly` | On `main`: a plugin as an app of its own (`demos/notes` beside `demos/todo`, K-63's person contract, the delegated call of #3161). Missing: the plugin as a listed module with an admission of its bytes and a checkpoint at install, what a host declares as extensible, and the placement inside the host app, which needs scope types (K-64) and facets (§7). The listing, the admission and the install checkpoint on the app placement are designed in [plugin-listing.md](rfc/plugin-listing.md), with eight owner questions open. Tracked in #3535. |

**Replaces.** Eight names for shipped code (engine, module, vertical, plugin, first-party
connector, vertical-defined connector, store kind, extension). Two-level tenancy as the
whole story (D-3): scopes gain types and a parent.

**Open between sources.** K-64 gives a scope one parent.
[broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §7 proposes replacing
the parent link with link types an app declares, with ownership as a property of a link
type. K-64 is the ratified one and it holds until a record amends it. Nothing of either is
built, so the choice is still cheap.

Source: [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md) §2, §5.1, §7.1;
[plugin-listing.md](rfc/plugin-listing.md) for a plugin's listing, admission and install.

## 2. Inside an app: scope, worker, store

**Target.** An app has three places.

- **The scope** is the data: one database, one transaction at a time, one unit of
  isolation. Operations run there and every permission is checked there.
- **The worker** is the app's code outside the scope. It holds no state, takes HTTP,
  composes answers and is the only part that calls anything else.
- **The store** is data that belongs to a scope and lives in an object the platform runs:
  a graph, files, a search index.

An app's author writes the model and the modules. The entry and the wiring to the platform
are generated, as the last link of the same chain that generates the migrations, the
manifest and the client. The platform builds every release from a source revision, re-emits
the surface from it, and refuses a release where a byte differs.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| The scope is a Durable Object holding the kernel and the app's modules on one SQLite database | `ratified` (K-28, K-6, K-11) | `built` | Unchanged by the target, except as §6 and §7 say. |
| The platform builds every release from a repository revision | `ratified` [D-66](decisions/D-066-projects-use-github-or-artifacts-and-the-platform-builds-every-release.md) | `built` | The build runs the layer rules, the data-loss replay and the surface check on every release. A project's own `typecheck`, `test` and `lint:boundaries` scripts run in the build container only when its package.json asks (`"substrat": { "checks": "run" }`, #2956): as the build user, after the install and the workspace build, each under a limit inside the build's lifetime. The first that fails or runs past its limit stops the release and names the script; the version records the scripts that passed (`origin.checks`), or a skip the project declared with its reason. A project that says nothing runs none of them and records nothing, so the generated workflow's `Gate the push` step stays where they run. Missing: the default for a project that says nothing, which waits on whether a failing check run is metered (#2946), and the dashboard showing the verdict. |
| A build runs to a recorded outcome without a client holding the request | `ratified` D-66 (the pipeline around the build, #2950, has no record yet) | `partly` | `substrat push` and the studio wait on `POST /verticals/:slug/deploy` by default, which answers once the build has finished. A client that sends `Prefer: respond-async` has its build accepted instead, for a builder's own workspace as for staff acting for one, after the same pin and ownership checks, and is answered 202 with the build's id and where to follow it (`GET /verticals/:slug/deploy/:buildId`, the tenant's own): building, publishing, the published version as a waited-for deploy answers it, or the sentence it would have refused with, never the record's build output. A control plane that cannot accept ignores the preference and builds while the client waits, so a client asking keeps working against an older one. `substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) asks and follows, printing what a waited-for push prints; the record keeps the release's data-loss check and warnings for that. Beside it, a build of a pinned revision or of submitted source (a snapshot) can be accepted (#2951): the builder stores it, a snapshot kept in its agent's storage in chunks before anything is answered, answers its id at once, and runs it from its agent's alarm through to an outcome on the record a waited-for build keeps (`GET /builder-builds/:tenantId/:buildId`). A reset of the agent is noticed by the next alarm and the build started again in a new container, staging a kept snapshot again, three starts at most before it ends `interrupted`; a build that waited out its vertical's queue is queued again rather than failed, until two hours after it was accepted. An accept the builder stops answering, its agent's stub rejecting or a write inside it throwing, is answered with the build's id and a sentence that claims neither outcome, and the runtime's text is kept on a row only staff read, under the reference the caller was shown, as for a waited-for build; nothing marks a record for it, so a build that was stored is still started by the alarm (#2931). Cloudflare Workflows was weighed and not used: a step's retry would re-run the whole build, as the alarm does, since its work lives in a container a reset loses. Staff accept one with `POST /verticals/:slug/builds`, the opt-in beside the deploy route; the snapshot is dropped once the build has built, failed or been given up. Once built, the agent keeps the release in its storage and hands it to the control plane (`POST /verticals/:slug/builds/:buildId/release`), which publishes it through the same checks, upload and admission as the deploy route, meters its minutes, and answers a repeated hand-over with the version the first one published; a hand-over that is not answered is tried again from the kept release, never by building again, five times at most, and the record ends naming the version and its admission, or the control plane's refusal. A repository connected with the dashboard's one-click CI setup becomes the vertical's `github` project when the vertical has none, with the branch and directory the workflow was set up with, so the first push finds it rather than creating a hosted one and a pinned revision fetches from the repository holding the commit (#2953): the control plane sets and reads it at `/tenants/:tenantId/verticals/:slug/repository`, held to the tenant's own verticals or, unregistered, to its slug, and the builder checks the repository is readable through the team's own GitHub connection before it creates anything. A project that already exists is kept as it is, and the setup says which repository it builds from. Missing: the CLI asking by default, which waits on the opt-in being proven in deploys (released CLIs keep waiting, so the waited-for path stays until they are gone); the studio following an accepted build; re-pointing a connected vertical that already holds a hosted project at its GitHub repository, which is undecided (#2953); and what starts a build from an event (#2955). |
| A platform entry sits in front of every pushed bundle | `ratified` (D-61 as narrowed) | `built` | `tools/platform-entry-emit.mts`, gated by `lint:platform-entry`. It carries the invocation stamp, the envelope check and the supplied sweeper. It stays. |
| A generated entry replaces the app's hand-written `src/worker.ts` | `ratified` [D-76](decisions/D-076-a-generator-writes-typed-typescript-and-the-platform-refuses-a-release-whose-re-emitted-surface-differs-by-a-byte.md) | `partly` | `renderEntry` in `@substrat-run/model-emit`, run by `tools/entry-emit.mts` and gated by `lint:entry --check`. `demos/todo` and `demos/manyfold` run on generated entries, with routes of their own declared beside them (`substrat.entry.routes`, #3523); a vertical's own sign-in options (`/api/me`'s fields, invite links, the member verbs) are declared the same way (`substrat.entry.door`, #3524), and so are Manyfold's sites, selected in-app. `demos/meridian` runs on one too, its sign-in the door's and its generic invoke a declared route (#3524). `demos/ticket0`, the production support desk, runs on one with its service accounts minted by the door (`substrat.entry.services`) and its widget, sign-up, mail and live routes declared beside it (#3524). The scaffold template runs on one too, its generic `/api/invoke` a declared route, and a scaffolded project re-emits it with `substrat entry` (#3524). An outside app emits one with `substrat entry`, rendered by the model-emit it pins. A builder studio build runs on one too: the host declares `substrat.entry` once the build's model and provision module exist, re-emits the entry after every turn, and gates it with `substrat entry --check` (#3591). Every app written before the template moved keeps its own, studio projects laid before #3591 among them, and `substrat push` does not refuse a hand-written entry (#3525). A declared entry is held to its declarations before anything is built: `substrat push` (`--check` too) and `substrat serve` refuse one that is missing or differs from what the pinned model-emit renders, and name `substrat entry` as the remedy; a project declaring no `substrat.entry` is not judged (#3525). Every PR runs that path from outside the workspace: a fresh scaffold in a temporary directory, with only the CLI, model-emit, wrangler and worker packages its package.json names, finds its entry current, re-emits it byte for byte, is refused a stale one, and serves it in workerd (`packages/template-check/outside`, #3525). The same entry runs locally with `substrat serve` (#3525): in workerd, one scope provisioned, seeded and signed in at the dev issuer as a seeded preview is. `demos/todo`, `demos/manyfold`, `demos/meridian`, `demos/ticket0`, `demos/handlebar`, `demos/tock`, `demos/shop`, `demos/notes` and the scaffold template run that way and have no node dev server: each demo seats the sample world its entry names (`substrat.entry.world`), one scope of it, and `substrat serve` serves the static files a push uploads and keeps the scope's attachments in a local bucket (#3378, PRs #3663 and #3670). Tock keeps a delivered file in the scope's attachment store, and the shop's anonymous visitor is a service account. Missing: open sign-up, which the shop's node server did (any sign-in became a shopper) and no door option does. `substrat serve` carries peer calls (#3378): `--peer <dir>` serves another app beside the main one, each on a dev node of its own, and every fetch a served worker makes passes a local egress that carries a call to the reserved peer address to the target's `/internal/vertical-invoke`, the caller named by `substrat serve` and held to its declared `substrat.calls` and the chain depth, so the target's own door decides what runs, as hosted. The entry declares the person contract (#3378): a dependent's `substrat.entry.people` names its master's resolve operation, the master and how long an answer is kept come from the `substrat.people` a push carries, its roles from the provision module's `rolesFromMaster` and the calls a master may make for a person from its modules' declared `delegations`; a master's `substrat.entry.refreshTokens` keeps each session's refresh token, so its routes call another app as the person with `door.peerAs`. `demos/notes` declares `people`, taking its people from Todo, and Todo declares `refreshTokens` and serves the Notes notepad as the signed-in person (#3378). Served with peers, each app signs in at the dev issuer as a client of its own, named by its slug, and is told the issuer is shared, as an app on a team auth-server is, so a bearer minted for one app is refused by another and the person contract can tell master from dependent; a project served alone keeps its one `substrat-local` client and its bearer path (#3378). `demos/notes` runs as `substrat serve --peer ../todo`: no world of its own, its people let in as the Todo served beside it answers, its item-note routes asking Todo to vouch with a peer call (#3378). Missing: the item-note panels Todo's own screens draw, which reached Notes through a dev proxy with Todo's session and see a session of Notes' own refuse it now; reaching them through Todo, as `dependent-people.md` §6 decides, first needs a decision on delegating the item-note keys. What the entry covers is [generated-entry.md](architecture/generated-entry.md). Tracked in #3378. |
| A release is refused when `model.json`, `openapi.json` or `PERMISSIONS.md`, re-emitted from its source, differs by a byte | `ratified` D-76 | `built` | The platform build re-emits each of the three files the revision's source declares, after its workspace dependencies are built and before `buildRelease` adds the platform's parts, compares it with the committed blob, and refuses the release with the file, its first differing line and the fix named; nothing is uploaded and no version recorded. A file the source declares and the revision does not carry is refused as a difference, and so is a file nothing in the source emits. It is the same build behind `substrat push` and the studio's **Build release** (#3623). `PERMISSIONS.md` is rendered by `renderPermissionsMd` from the `@substrat-run/model-emit` the app pins, and an app that declares a permission surface and pins none with the renderer (before 0.14.0) is refused with the pin to add; `model.json` and `openapi.json` are the app's own `emitModel` and `API_DOCUMENT` exports, so they follow its pinned packages without a renderer version. The scaffold template ships both files (`lint:model` and `lint:permissions` emit them into it), and a studio project pins the scaffold's model-emit, which its turn renders `PERMISSIONS.md` with. `substrat surface [--check]` is the same check, and the fix, for an app anywhere. |
| A store is a platform-run object per scope, its driver's code in its own loaded isolate with no network, a release approved by a person | `ratified` [K-49](decisions/K-049-a-scope-store-is-a-platform-run-object-per-scope-reached-by-its-own-door.md), [D-63](decisions/D-063-a-store-kind-is-platform-code-registered-and-pinned-like-a-connector.md), [D-65](decisions/D-065-a-store-driver-release-runs-after-a-person-approves-its-uploaded-bytes.md), [D-70](decisions/D-070-a-store-driver-s-code-runs-in-its-own-loaded-isolate-outside-the-verifier-with-no-network.md), [D-71](decisions/D-071-a-store-object-a-deletion-has-fenced-refuses-what-it-left-in-flight.md) | `partly` | The door, the envelope, the lifecycle, paging and the approval flow are on `main`. A store holding a fixture at the canary's cap (300 rows, room for a graph repository's 241) backs up to R2 and restores in pages inside one request, at the production budget and page size, whether the driver cuts it at its registered page size (several pages) or a row a page (300 pages, the whole budget) (`packages/control-plane-api/test/canary-sized-store-backup.test.ts`). Whether a move hands off to a job is decided by the request's budget of 300 pages or 20 s, not by a row count: the same test's 301 rows cut a row a page are 301 pages and go on in a job. One driver (graph) is registered and no release of it is approved, so no store runs. The first-rollout attestation gate is missing. |
| A store is reached only with a proof an operation minted after checking the permission | `ratified` K-64 | `partly` | A vertical declares the key each store operation is called under, beside the scope types on its permission surface (`definePermissions({ stores })`); it is in `PERMISSIONS.md` and the permission digest, and `substrat push` refuses a declared store with no keyed operation. `ctx.storeProof(binding, operation)` checks that key as the caller and records a proof in the scope's spine, in the operation's transaction, good for one call by that caller's stub for a minute. Every host's store door (`getScopeStore`, both adapters, every transport) spends the proof on the scope's own queue before it calls the store, and refuses a call without a live one (`storeProofContractSuite`). The router refuses a call that carries no proof and strips it before it signs. Missing: the router checking that a proof is authentic, which needs a signer it can verify and is an open owner question (#2996); the actor on the router's call (K-67, #3567); a child's store (#2995); and the generated entry's "check, mint, call, record" for the common case (#3378). The spike in `spikes/scope-store-read` left K-64 as written: no read from inside the scope. |
| A semantic index is scope-local; an external one only as a store driver | `ratified` [K-57](decisions/K-057-a-semantic-index-is-scope-local-a-semantic-read-is-declared-eventual-an-external-index-only-as-a-store-driver.md) | `not built` | Built when an app needs one. |

**Replaces.** A tenant-level store instance that several apps connect to (K-53, superseded
by K-64). A hand-written worker entry per app.

Source: [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md) §5.3, §5.8, §7.2;
[scope-stores.md](rfc/scope-stores.md); [store-driver-release-approval.md](rfc/store-driver-release-approval.md).

## 3. Between apps: one door, one envelope, one dependency

**Target.** Everything between two apps passes one door. Every call carries a signed
envelope that names the calling app and who it acts for, and the receiver checks for itself.
A deployed app holds public keys only: it can verify a signature and cannot make one.
Nothing a deployment holds is accepted by a platform worker.

Between two apps there is a **dependency** and nothing else. Both sides declare it. It names
the contracts used and how: as the app or as the signed-in person, with or without personal
data. `substrat push` checks it against installed consumers, and an install binds the two.

A read across apps is made directly, from the worker, never inside an operation. A write in
another app is queued, because two apps are always two transactions. A command answers one
of three ways: done, accepted with a request id, or failed.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| The platform signs what it sends an app with Ed25519; an app verifies | `ratified` [K-58](decisions/K-058-a-call-from-the-platform-to-a-vertical-carries-an-ed25519-envelope-and-a-deployed-vertical-holds-public-keys-only.md) | `partly` | On `main`: the primitives, the verifier in the platform entry, the signers in the router and the control plane (each off until its flag is set), the uploader's key lists, the fleet walk, the readiness report and the nonce store. Each environment's state (`legacy-only`, `dual`, `signed-only`) is a setting. The router asserts a client's coarse geo as `x-substrat-geo-*` headers (#3708), which no envelope signs and the entry does not list as carrying no authority, so a request the envelope alone admits (`signed-only`) reaches the app without them: before an environment moves there, they are listed (RFC §5) or signed in a second envelope version. |
| An app's calls up to the control plane give way to its outbox | `ratified` K-58 | `partly` | Rollout step 6, #3374. ticket0's signup confirmation is an email intent that is cleared once it settles (#3568), and no longer calls up (B1). A consent round started in session is asked for by writing a `connect-provider` intent, which the control plane's own page reads out of the scope and redeems once, so no credential crosses for it (decision (b)); the connect-url relay stays accepted until step 7 for versions not rebuilt. The Auth Server, which runs no kernel scope host, keeps an intent journal of its own that the drain reads over the same wire, so its resets, verification mail, invitations and sign-in codes are email intents cleared once they settle (B2, decision (e)); its platform sign-in self-heal is accepted on the caller the dispatch proves, with no credential (F, decision (d)(2)). So are the synchronous reads a worker makes on its own request path (the connection bindings, a poll now, a checkout, the connect-link list, the mail-in address): a call the dispatch proves needs no credential, and one it does not prove, such as a call from inside a Durable Object, still presents it (decision (d)(2)). No in-repo app sends mail through the relay now; the relay and the self-heal's credential path stay accepted until step 7 for versions not rebuilt. The relay writes that carry no credential are asked for by writing too (decision (d)(1)): binding and unbinding a scope's own connection, revoking a connect link, and requesting, rotating or giving up the mail-in address are intents the drain runs through each relay's own core, for the scope it read the row from and the person the kernel stamped on it, and each reports back as an outcome event. The mail-in address never enters the journal; the outcome says only whether the scope holds one. Their routes stay accepted until step 7 for versions not rebuilt. Two writes are not replaced, because an intent would leave a credential at rest in the scope: storing a pasted connection credential, and minting a mailed connect link, whose URL is a bearer capability for up to thirty days. They, and the drain prompts, which start inside a Durable Object and have no proven caller, still call up with the shared credential. The `@substrat-run/vertical-host` exports that call up and that nothing in this repository calls (the consent URL and connect links, the connection relays, the checkout, the mail-in address) are deprecated, and go in its next major (decision (d)(3)); the connect links' platform-owned replacement is not built yet. |
| The shared secrets between router, control plane and app are retired | `ratified` K-58 (amends [K-27](decisions/K-027-the-router-presents-a-shared-secret-and-the-vertical-verifie.md)) | `not built` | Rollout step 7. It waits for step 6. The shared credential is still injected into every deployment. The readiness report names every version that holds the withdrawal back: each upload records the up-calls its bundle can make with the credential, read from the route paths its modules name, and a record from before that is named as unknown. For a version never rebuilt the owner decided both a bridge and an end (#3374, decision (c)): Q10's per-deployment values for the versions that still have installs, and a notice from the platform to the app's owner with a retirement date at least 90 days out (K-65). Neither is built. Nothing is retired or switched off. |
| The envelope's second version names the calling app, its scope and the actor | `ratified` [K-66](decisions/K-066-the-wire-envelope-s-second-version-names-the-calling-app-its-scope-and-the-actor-and-the-router-signs-only-what-it-verified.md) | `partly` | The verifier accepts both versions. The router does not send version 2. Tracked in #3372. |
| A store call's second envelope version names the actor | `ratified` [K-67](decisions/K-067-a-store-call-s-second-envelope-version-names-the-actor-and-the-router-names-a-person-only-after-verifying-their-token.md) | `partly` | Both store entries, TypeScript and Python, accept both versions and hand the driver a version 2 call's actor. The router does not send version 2 and verifies no token, the control plane signs version 1, and no driver ties a session to an actor. Tracked in #3567. |
| One dependency in the manifest, replacing `calls`, `peers`, exported and consumed events, `provides` and `requires`, and `delegations` | `rfc` (one-model §5.4, phase 2) | `not built` | The five declarations are what an app writes today, and all of them work. |
| A call as the signed-in person, in both directions, and a peer call that names a scope | `rfc` (one-model §5.6) | `partly` | A master can call its plugin as the person, with an exchanged token (#3161). A plugin cannot read the master's data as the person, and a peer call names an app, not a scope in it. |
| A write in another app is queued; a command has three outcomes | `rfc` (one-model §5.11) | `not built` | Cross-app events are delivered today by [cross-vertical-events.md](architecture/cross-vertical-events.md), which is `building`. The broker (§5) is what the queue becomes. |
| Entity contracts: lifecycle events, a paged list for start-up, a sequence number per entity; a consumer that does not handle merge and erasure is not installed | `rfc` (one-model §5.7, phase 3) | `not built` | |
| A runtime-installed extension acts only as a capability the app mints | `ratified` [K-56](decisions/K-056-a-runtime-installed-extension-acts-only-as-a-capability-the-vertical-mints-for-it.md) | `built` | Unchanged by the target. |

**Replaces.** The shared secret the router presents and an app verifies (K-27). An app's
direct calls up to the control plane (K-31's exceptions). The separate declarations between
two apps.

Source: [wire-signing.md](rfc/wire-signing.md); [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md)
§3, §5.2, §5.4 to §5.7, §5.11, §8 phases 1 to 3.

## 4. People and master data

**Target.** One app of a tenant owns its people: the master. It decides who exists, who is
blocked and which base roles each has. Every other app asks the master who a sign-in is and
keeps the answer for a bounded time, which is also the revocation bound. A person has one id
across the apps that share a master. Names and addresses come from a profile copy the
platform holds, so that an erasure at the master is shown to reach every holder.

Every entity has one master too: the module where it is created and removed. Other apps
point at it, keep their own data beside it, and may hold copies they only read.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| A dependent asks the master through `identity.person@1` and keeps the answer 300 seconds | `ratified` [K-63](decisions/K-063-a-tenant-s-people-are-owned-by-one-app-and-its-plugins-keep-the-master-s-answer-for-a-bounded-time.md) | `built` | The contract, the door on both hosts and the reference pair `demos/todo` and `demos/notes`. |
| A dependency may shorten the kept time and never lengthen it | `ratified` K-63 | `built` | A dependent declares `substrat.people` (its master, and `ttlSeconds` at most 300); `substrat push` refuses a longer time and a master `calls` does not name, and the door clamps its wiring to 300 on both hosts and asks again about a copy kept under a longer setting. The door's time comes from its wiring, not from the declaration, so an app repeats the value there. The declaration is the one §3's dependency replaces. |
| An erasure at the master reaches every dependent | `ratified` K-63 | `built` | The control plane's subject erasure finds every scope of the tenant whose running version declares the erased scope's app as its `people.master`, and asks its door (`/internal/people/erase`) to remove the person's login and seat rows, the roles seated for them and their logins' bindings. The receipt names each dependent and its outcome. One that does not answer is `outstanding`, kept in the directory (`_substrat_dependent_erasures`, tenant-placed for K-68) and asked again by the scheduled pass until it answers. The same contract on the pure host, held by one shared suite. The scheduled pass is today's mechanism, and the broker (§5) is what replaces it once it reaches another app's deployment. |
| The profile copy, held by the platform | `ratified` K-63 | `not built` | No contract carries a name. |
| A declaration `substrat push` reads, and an install that binds a dependent to its master | `ratified` K-63 | `not built` | It belongs to the dependency of §3. |
| A managed tenant signs in at its manager's auth server | `proposed` [D-72](decisions/D-072-a-managed-tenant-signs-in-at-its-provisioner-s-team-auth-server-and-the-platform-registers-its-client-and-place-there.md) | `built` | Built on a record that still waits for ratification. |
| A shared issuer deletes what has expired | `proposed` [K-71](decisions/K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md) | `built` | `demos/auth-server/src/expiry-prune.ts`, from the issuer's own alarm. |
| A shared issuer partitions its people by person | `proposed` K-71 | `not built` | Built when a shared issuer is measured approaching a limit. |

**Replaces.** Nothing that is built. The master's failure mode is new: every dependent
closes when the master does not answer for longer than the answer lives.

Source: [dependent-people.md](rfc/dependent-people.md); [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md)
§5.5, §7.3, §7.4; [tenant-scale.md](rfc/tenant-scale.md) §10.

## 5. Delivery: the broker

**Target.** Every message a scope sends leaves through a broker, one Durable Object per
(tenant, app). That covers platform intents, events to other apps, connector deliveries,
replies, and the outbox rows shipped to the lake. An operation writes the message to the
scope's outbox in the same transaction as its data. Right after commit the scope hands it to
its broker, and from the acknowledgement the broker owns it: delivery, retries, ordering,
pairing a reply with its request, and dead letter. A handoff that fails is retried from the
scope's own alarm. A pass over scopes is never the delivery path.

Delivery is effectively once inside the platform and at least once outward, with an
`Idempotency-Key` the kernel sets. A scope's outgoing work is not refused because a queue is
full. The lake is one subscriber among others, and its payloads are sealed per subject so
that an erasure reaches the lake's copy.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| Handoff after commit to a broker per (tenant, app), with dedup by message id | `ratified` [K-74](decisions/K-074-a-broker-per-tenant-and-app-owns-every-message-a-scope-sends-once-the-scope-has-handed-it-off.md) | `switched` | Two switches, both off by default: `DELIVERY_BROKER_SHADOW` selects tenants for recording beside the drain. `DELIVERY_BROKER_LIVE` accepts tenant IDs or exact `<tenant id>:<registry app slug>` entries in one comma list, as well as `all` and `off`. For an app-only pilot, use only a pair such as `<tenant id>:t-5ra4yxscep/drive-vertical`. Removing the pair restores the ordinary drain for that app, and shadow recording continues if the tenant remains on the shadow list. A broader live entry for the same tenant still applies. Scopes of the same tenant in other apps, including the shadow-only Auth Server issuer, keep their ordinary drain while the pair is the only live entry. An eligible named environment of the app uses the same mode with its separate broker. A preview or a fork never hands off. Dedup by message id cannot see one delivery routed into two intents, which the shadow pilot found on the hosted connector path (#3676): the scope now decides a connector delivery's route in the transaction that writes its intent and journal row, so each (event, delivery) becomes one intent however many passes read it due. The staff comparison reads one broker's retained history, or, for a controlled trial (#3684), one scope of it and only what was committed since an instant, applied on both sides before their limits, with the 20-minute grace as the upper bound. The scope must be the tenant's, of the app and of the environment asked for. A deployment from before #3684 ignores both and answers the whole app's comparison, so an answer that does not name the filters it was asked for is refused, never shown as filtered. The Auth Server, which runs no kernel scope, hands its mail journal off too (#3695): it is told the mode on the drain's pending read, hands off ids and times only, and its broker records in shadow whatever the switch says, so the drain stays the one path that sends its mail. |
| The same contract on the pure SQLite host, held by one shared suite | `ratified` K-74 | `built` | `packages/adapter-sqlite/src/delivery-broker.ts`, `packages/contract-tests/src/delivery-broker-suite.ts`. |
| A broker belongs to one environment: per (tenant, app, environment) | `ratified` D-83 | `built` | `brokerName(tenant, app, environment)`: production's keeps `<tenant>/<app>`, so an existing broker and what it stores are addressed as before with no step by anyone, and a named environment's is `<tenant>/<app>@<name>`. A scope hands off to the broker of the environment the directory decides (`deliveryEnvironmentIn`, the rule `connectionReach` asks): an install to production's, the scope of a named environment given connections of its own to that environment's, every other scope (a preview, a fork, an environment nobody gave connections) to none. The control plane tells a hosted scope its environment on its wake's answer, and only a scope that says it can name one, so a scope on an older adapter is told `off` as every preview was; the pure host decides from its own directory, and one shared suite holds both. Its tenant's two switches decide its mode, as they do production's. Subject erasure reaches the broker the scope handed off to. The dead-letter view through an environment's scope reads that environment's broker and says which (`environment`, `prod` for production's), the staff comparison takes `environment`, and the counts shipped to the lake and the Analytics Engine points carry it (production's exactly as before). The dashboard's environment switcher reaches each named environment's broker dead letters through its own scope (#3648). See §9. |
| Broker to broker through the router, and request-reply pairing | `ratified` K-74 | `built` | Its scope ends are wired on both adapters (`relayScopeEnds` over each host's `relayScopeDoors`): the producer's export read, a pushed import that leaves the #1705 watermark where it is, and a resume as the system. No deployment is given a relay yet; the hosted transport is #3491. |
| Retries, a pause per receiver, dead letter kept 14 days, ordering per key | `ratified` K-74 | `built` | The dead-letter view shows content to the tenant's admin and none to staff. |
| The sender's half: an ordering key, a time to live and repeat-safe, declared per emitted type | `ratified` K-74 | `partly` | Declared on `events.emits[].delivery` and carried by the handoff on both adapters (#3488): the key reaches `BrokerMessage.key`, a delivery past its time to live goes to dead letter and is not resent. `repeatSafe: false` travels with the message and shows in the dead-letter view, and changes nothing the broker does yet. No subscription declares its own receiver policy, so every receiver runs the platform's. |
| A message keeps its trace; the broker counts exactly for the lake | `ratified` K-74 | `built` | |
| Subject erasure reaches the broker's stored messages | `ratified` K-74 | `built` | |
| The lake's payloads are sealed per subject on the way out | `ratified` K-74 (closes K-37's limit 6) | `switched` | `LAKE_PAYLOAD_SEAL`, off by default. Only an event's payload is sealed, and only when the event is classified as carrying personal data. The envelope stays readable: `subject_id`, the actor and the entity's id. A row shipped while the switch was off stays unsealed, so an erasure does not reach it. Open beside it: the directory's own shipping sends admin-log and access-log rows whole (#3481). |
| The lake becomes a subscriber of the broker | `ratified` K-74 | `not built` | The control plane's drain still ships each scope's outbox. Tracked in #3472. |
| The pending-intent caps stop being refusals; the drain kick stops being the delivery path; the pass is removed | `ratified` K-74 | `not built` | `MAX_PENDING_PLATFORM_REQUESTS` (32) and `MAX_PENDING_CONNECTOR_DISPATCHES` still refuse, and callers still route around them. Removed only once every tenant is switched. Tracked in #3473. |
| The delivery rules appear in a generated AsyncAPI contract | `ratified` K-74 | `built` | Each vertical's `asyncapi.json` (`pnpm lint:asyncapi --check`, #3488): its channels, what it sends with the sender's declaration, what it receives, its exports, and the platform's receiver defaults. Each message carries its payload as JSON Schema, converted from the sending operation's `emits` by `eventPayloadSchemasOf` — the conversion the exported payloads in `model.json` go through, so the two cannot disagree — and a message no operation declaration states carries `x-substrat-payload` saying why (#3651). An event a module emits from code states its payload in `ModuleRegistration.emittedPayloads`, a Zod schema converted the same way; the dashboard's `member.remove-requested` does, with the membership executor's own parse, and so do meridian's six `hr.*` events, manyfold's six `content.*` events and shop's `commerce.order-placed`, each field the parser of the operation input, row or read it carries, with a test per vertical parsing what its outbox holds (#3367). Every event a vertical in the repo emits from code now carries its schema. An engine states its events the same way, and every engine a vertical in the repo composes now does: workorder, invoicing, absence, invites (with the `member.add-requested` it sends the membership executor), metering, notifications and protocol, each field the parser the engine already holds the value with, each schema held at compile time to exactly the payload type the engine publishes, and a test per engine parsing what its outbox holds; the schemas are not exported, since a consumer parses with its own. Every message a vertical's own modules send now carries its schema. A reader sees it in the app's own reference: `/api/docs` offers it beside the OpenAPI document as one Scalar reference with a switch, served at `/api/asyncapi.json` behind the same door and built at run time by the same kernel function from the modules the generated entry registers, so every vertical on a generated entry has it with no route of its own; an app with no event contract renders HTTP alone (#3691). Receive-only messages use the platform schema or the consumer’s existing runtime parser when no sender schema is declared in the app. A sender schema takes precedence where present. All generated messages in the repository now carry a payload schema. #3367. |

**Replaces.** The control plane as the only drainer of every scope's messages. The
`*/15` pass as the delivery path. The cap of 32 pending intents as a refusal. The lake drain
run by the control plane.

**What a writer of module code does today.** `ctx.requestPlatform` still refuses at 32
pending intents, the same transaction's own included. A batch is still bounded by the
headroom, with each unit in its own `ctx.atomic`. That stays true until #3473.

Source: [broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §4, §9.2.

## 6. Waiting: segments and processes

**Target.** An operation that needs an answer from another app or an outside service does
not hold the scope while it waits. The kernel splits an operation into segments: a segment
runs in the scope's queue, and waiting happens outside it, between segments. A read fetches
its remote answers outside the queue and answers 200. A write that needs an outside answer
becomes a **process**: steps, each committed on its own, with progress saved in the scope.
It holds the entity it addresses until it completes or the hold expires. It answers 200 when
it finishes in time and 202 with a status URL otherwise.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| The kernel serialises per segment, not per operation; a read waits outside the queue | `rfc` (broker RFC §5, Track C) | `not built` | Today K-6 holds: strictly one operation at a time per scope, on both adapters. |
| A write that waits is a kernel process with a step journal in the scope's own SQLite | `rfc` (Track C) | `not built` | Today's pattern is K-62's: commit an attempt, call from host code, record the answer in a second operation. It is written by hand each time. |
| Entity holds: a waiting write refuses conflicting writes on the entity it addresses | `rfc` (Track C) | `not built` | |
| A step runs as the person who started the process, re-checked at every step | `rfc` (Track C) | `not built` | |

Track C is waiting (#3475). It is built at the first flow that waits on a person or a time
across two apps, and no such flow exists today.

**Two sources disagree, and this is which holds.**

- **What the engine runs on.** [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md)
  §7.6 names Cloudflare Workflows as the default candidate.
  [broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §5.8 replaces it with
  a step journal in the scope. The spike (`spikes/workflows-wfp`) found Workflows fails the
  rule the first RFC set for keeping it. **The step journal in the scope holds.** Do not
  design on Workflows.
- **Who a step acts as.** The first RFC leans to the app. The second says the person who
  started the process, re-checked at every step. **The second holds**, as the working
  assumption, until Track C has a record.
- **No request and response verb in `OperationContext`.** [K-62](decisions/K-062-an-operation-does-not-await-an-outside-call-inside-its-transaction.md)
  is ratified and built against. Track C would amend it and K-6. Until a record does, K-62
  is the rule: an operation never awaits an outside call inside its transaction.

Source: [broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §5;
[synchronous-port.md](rfc/synchronous-port.md).

## 7. Isolation: scopes as facets

**Target.** The code that handles a tenant's data runs isolated from other tenants' code.
Each scope stays one Durable Object, split in two layers. A **supervisor**, which is
platform code, receives every call, checks the envelope, and holds the alarm and the
WebSockets. A **facet** holds the kernel, the app's modules and the scope's data, loaded
into an isolate the platform names per (release, tenant, app), with no network of its own
and an empty environment. The script's own isolate runs no code the app wrote.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| Scope and broker code run as facets in an isolate per (release, tenant, app) | `rfc` (broker RFC §6, Track B) | `spiked` | `spikes/scope-facet-kernel` (the kernel runs unchanged as a facet, locally and on the edge: a cold load of 0.3 to 0.6 s per object, an isolate per object in practice, and a facet that runs on its supervisor's thread), `spikes/scope-facet-wakeups` (alarms and WebSockets through a supervisor), `spikes/scope-no-network` (a facet loaded with `globalOutbound: null` is the one route that closes the network), `spikes/celld-facets`. Not yet shown on the edge: memory, and whether the bill counts ids or isolates, which needs a test account. Tracked in #3466. |
| Scope code has no network of its own | `rfc` (Track B) | `spiked` | Today a Durable Object's requests do not pass the outbound worker. They are observed and never refused ([D-58](decisions/D-058-d-46-s-durable-object-limit-is-enforcement-only-do-originat.md), [D-61](decisions/D-061-do-originated-egress-is-observed-and-never-refused-d-46-s-limit.md)). |
| Existing scopes' data moves into facet storage, in stages | `rfc` (Track B, parked) | `not built` | Designed in detail before it is built. |

**Today, and until Track B is decided and built.** Scopes of different tenants on one app
may share an isolate, so two tenants' code may share JavaScript memory. Each scope has its
own storage. The fallback is today's shape, and it stays runnable until a move is complete.

**Replaces.** Shared isolates between tenants. The rule that Durable-Object egress can only
be observed (D-58, D-61). The app's hand-written entry running in the script's own isolate
(with §2's generated entry).

Source: [broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §6.

## 8. Egress, credentials and connectors

**Target.** A connector speaks one call contract, whoever wrote it, and where it runs is a
fact in its registration: the app's own worker for a network part the app's author wrote, a
script of its own run by the platform for the platform's connectors and third-party code,
and a mock profile for local runs, CI and previews. The control plane runs no provider code.

Traffic to the internet leaves through one exit: a gate that checks policy, limits and
meters and never touches a credential, then the outbound worker, which is the only place a
credential is injected. A credential is bound to the host its connector declares. App code
can use a credential and cannot read one. A connector is then structure and not a security
boundary: everything that holds a customer's credential goes through one.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| A worker's outbound calls are held to the hosts its version declares | `ratified` [D-46](decisions/D-046-a-hosted-vertical-s-outbound-egress-is-a-declared-per-versio.md) | `built` | `apps/vertical-egress`. Unchanged by the target; it becomes the place of injection. |
| A vertical may define its own connector, run in its own worker | `ratified` [D-64](decisions/D-064-a-vertical-may-define-its-own-connector-and-it-runs-in-the-vertical-s-worker.md) | `partly` | [vertical-connectors.md](architecture/vertical-connectors.md) is `building`. The listed tier is not built. The connector receives the credential's plaintext in every call. |
| One call contract for every connector; placement is a registration fact | `ratified` [D-73](decisions/D-073-a-connector-is-its-own-deployable-unit-with-one-call-contract.md) | `partly` | Bolagsverket, WooCommerce and Shopify speak the contract: the control plane calls each in its own process, handed one connection per call and no `HostAdmin`, and sends Bolagsverket's probes to its own script instead behind `REMOTE_CONNECTORS`, in the test environment only (#3377). A failed call's answer may carry what the drain decides from: the failure's HTTP status, who refused (#841's origin) and the taxonomy code of a refusal that was the platform's. Bolagsverket answers them, so the control plane calls it in process without having the throw handed back, and rebuilds a failed answer as an error the drain settles exactly as it settled the throw; every other first-party connector still has its throw handed back in process, and a vertical-defined connector's answer carries none of them yet. WooCommerce's and Shopify's sweeps (and WooCommerce's dispatch) are handed a door into the one scope and that scope's connector state, both in process only. Scrive speaks it in the control plane's process only: its probes and dispatch are contract calls, and a dispatch is also handed the connection's state live and the delivery's sealed-cell opener and attachment stream, which no hop carries. A console read of a Scrive connection that asks Scrive (its own archive, or its current state joined onto the ledger) is a contract call too, the `activity` role: connection-level like a probe, the connection opened by the platform and its credential and configuration carried in the call, the ledger handed beside it live (a ledger row holds its callback's capability token, which no call carries), and nothing written. The ledger alone is projected with nothing opened, as every other connector's activity is, so it still answers when the credential cannot be opened; a live join of a connection that cannot be opened, or whose provider fails, degrades to it, and an archive read fails. A vertical-defined connector is asked for no activity and refuses one. Scrive's return path (the sweep, the callback) is a contract call too, the `reconcile` role (#3377): one call per row of its dispatch ledger, scoped to the one scope the row says the document was sent from. The connector reads its ledger to decide which rows (the sweep skips settled ones, the callback checks its token first) and opens nothing; the platform opens the connection where the row says (`firstPartyReturnDoor` in `control-plane-api`: the tenant's, or a named environment's own only for its scope and only while that scope may make effects), carries the credential, the row, its scope and the provider base in the call, and hands the ledger live and doors into that one scope beside it, in process only. A row whose connection cannot be opened there fails before Scrive is asked, and a call whose row names another scope is refused (`connectors/scrive/test/reconcile.test.ts`, `call.test.ts`, `environment-dispatch.test.ts`). A vertical-defined connector refuses a `reconcile` call. Every Scrive request to the provider is now a contract call, and its code is handed no `HostAdmin` and no opener. Planima's probes are contract calls in the same process, and its sweep answers in the `sweep-connection` shape (next row). Stripe's probes and its bind are contract calls in the same process, opened by the account the connection is keyed on: a bind is refused before the call while the connection does not hold the landing key, the connector answers that a Stripe binding carries no options, and the platform keeps the binding at the connector's key and in its shape (`keyedInspection`'s `bind`, the first keyed provider's `bind` call). Its checkout, webhook and sweep are no role of the contract and are handed one connection's door, whose state carries a compare-and-swap write for its reference claims, in process only. Mail-in, a provider the platform mints rather than calls, answers its probes through the contract in the same process (`runMailInCall`): a candidate is always refused, and a stored address's probe opens the row it is handed, by its minted tag among the tenant's several live addresses, and is handed that address's state live beside the call, since a month of dedupe records outgrows what a call carries. Its accept and delivery are handed one address's connection (its state, doors into its scope, a recorder of its uses) and, for an address's life, one tenant's addresses, whose connections the platform creates, grants and revokes; no role of the contract fits either, and both run in process. Microsoft 365's probes, file writes and folder bind are contract calls in the same process: a probe carries the connection's mail-verified rows as its state, a write is handed the state live and the event's attachment streams, and a bind (the contract's `bind` role, its first first-party caller) answers the folder's drive path resolved to its drive and item as the binding's options, each use recorded as it settles so a refused bind keeps its status and its uses; the binding itself is recorded through the connection's door, at its key. Its sweep and send are handed one opened connection or its door. Fortnox's probes are contract calls in the same process, opened by the company the connection is keyed on and the scope that owns it; a stored connection's probe answers what the consent covers as a write of the connection's state, which the platform makes. A poll of one scope on request is a contract `sweep` call in the same process, opened where the scope's binding says the connection lives and carrying the deployment's configuration (the provider hosts and the consent set) in its `config`, with nothing of it handed beside the call; the connection's live state and doors into its scopes and their attachments, which no hop carries, are handed beside it (`sweepFirstPartyScope`). Its bindings and its sweep of every binding (one budget and rate window across a connection's bindings) are no role of the contract and are handed one connection's door (its state, an opener held to that connection, and, opened, doors into its scopes and their attachments), in process only. The iCal connector (`connectors/ics`, #3562), which reads one calendar from its secret iCal address and lands the provider-neutral `calendarEventChange`, answers its probes and one scope's `sweep` through the contract (`runIcsCall`) and is handed one scope's door and state beside the call, as Shopify's is; the control plane registers it on Shopify's platform half (`keyedInspection`, `keyedSweeper`, its record of a sweep written back only over the binding the pass read), in process only, polled every 30 minutes per bound scope, with a dashboard door that takes the address (#3562). Its whole flow runs through that registration in the control plane's suite on a synthetic feed: saved through the door, tested, granted and bound from the app's declared landing, swept, revalidated by a `304`, a reset address failed and a new one pasted over it, with the address in no answer, record or log line (`apps/control-plane/test/ics-connection.test.ts`); no live feed has been read. No first-party connector is handed a `HostAdmin` (#3377). A first-party `dispatch` may carry the deployment's configuration (`config`), as a probe does: Bolagsverket's carries its environment, so its lookup is answered from the call alone; every other first-party dispatch is still handed its configuration beside the call, in process. A first-party `sweep` may carry it too, and Fortnox's poll of one scope does; WooCommerce's and Shopify's sweeps have none to carry. The contract does not yet carry configuration on a `bind` or `sweep-connection` call (Planima's sweep is still handed its host override beside it), connector state for a first-party provider over a hop (Scrive's dispatch, activity read and reconcile are handed theirs beside the call), a sealed cell or an attachment stream, a compare-and-swap write of connector state, or a checkout opened inside a vertical's request. A return path that lands where the connector's own records say is the `reconcile` role, served in process only: its landing doors cross no hop. |
| A sweep role per connection, so a rate-limited provider is polled once per connection | `rfc` (one-model phase 1) | `switched` | A connection's sweep runs from its own alarm (§10). The call contract has a `sweep-connection` role: one call for every binding of a connection, whose answer the platform lands in each bound scope. A vertical-defined connector that declares it is called that way only behind `CONNECTOR_SWEEP_OWNER=connection`. Planima, the first first-party connector to speak it, answers in its shape in the control plane's own process: one call per connection with every binding, landed by the platform per scope with the cursor written after the last page (#3377). It is not carried over the wire, whose caps on one answer (500 landings) are below what one large plan pages into. |
| A credential is bound to the host its connector declares | `proposed` [D-81](decisions/D-081-a-connection-s-credential-is-bound-to-the-host-its-connector-declares-and-is-never-sent-to-another.md) | `partly` | A vertical-defined connector's secret field names its hosts (`sentTo`, `credentialBinding` in contracts); `substrat push` and the control plane refuse one that names none or names a host outside `outbound`; and the `fetch` a vertical-defined connector is handed refuses a request elsewhere carrying the value, redirects judged hop by hop, recorded as a failed use (the kernel's `credentialBoundFetch`, #3626). The ten first-party connectors declare theirs (`credentialHosts` on each registration), and the iCal connector's registration reads its own (`icsCredentialHosts`: the secret address goes only to its own host, by `GET`; the binding names no path, because a binding is shown on the console, logged and worded into a refusal, and every provider keeps the address's token in its path), `lint:connector-grants` refuses a door's secret field without one, and each package's suite runs its calls through its binding. The control plane hands every first-party connector's in-process `fetch` through a guard built from its registration's `credentialHosts`, at every door a connection's credential meets an egress (the call contract's probes and dispatches, the keyed calls, an opened connection, a candidate being prepared), beneath the use recorder so a refusal is a failed use; it observes by default, sending every request as before and writing one `credential-binding` log line per would-be refusal, and refuses for the providers named in `CREDENTIAL_BINDING_ENFORCE` (#3640). A connection's credential hosts are a read the console shows on the opened connection, and `GET /connectors/unbound-credentials` names each running version whose vertical-defined connector binds a secret to no host. Missing: enforcement switched on for the first-party providers (it is off in every environment), a refusal for a version that binds no host, and the guard on a connector run as its own script, whose credential leaves this process. |
| The gate, credential injection in the outbound worker, and a write-only door for configuring a connection from inside an app | `rfc` (broker RFC §8, Track D) | `not built` | Waiting on Track B (#3476). |
| Outside connector packages run after a staff approval of their exact bytes | `rfc` ([outside-connectors.md](rfc/outside-connectors.md)) | `not built` | |

**Replaces.** First-party connectors in the control plane's process with a `HostAdmin` in
reach. The plaintext credential in `ConnectionContext.secret` (D-64). Three connector
implementations (in process, in the app's worker, the pilot script).

**What a writer of a connector does today.** A first-party connector is still a registration
in `apps/control-plane/src/connectors.ts` with its probe, held by `lint:connector-grants`.
That rule in `CLAUDE.md` is unchanged.

Source: [connector-scripts.md](rfc/connector-scripts.md);
[one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md) §5.9;
[broker-and-tenant-isolation.md](rfc/broker-and-tenant-isolation.md) §8.

## 9. Versions and releases

**Target.** One rule: code you import, you pin. What the platform or another app runs for
you is versioned per major and changes only additively within it. A breaking change is a new
major, which lives beside the old one until a stated date.

An app is served from one script per major. A tenant that installed a listed app follows the
publisher within a major. A breaking promote of a listed app is refused within its major.

An app has environments. Production always exists, and it is what `prod` names today. A named
environment beside it has scopes of its own, a version bound to them, and its own hostnames,
settings and connections. A preview is an environment with an expiry. The dashboard shows an app
and its installs as one object.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| A module, an engine included, is pinned in the app's `package.json` and bundled at build | `ratified` [K-65](decisions/K-065-one-version-rule-an-install-follows-its-app-within-a-major-and-a-breaking-change-is-a-new-major-served-beside-the-old.md), D-66 | `built` | |
| An app serves in place from one script, and every scope on it migrates on a promote | `ratified` [K-33](decisions/K-033-verticals-serve-in-place-from-one-stable-script-per-version-.md) | `built` | This is what runs within a major. A listed app's new major is served from a script of its own (next rows), so an install follows every promote of the major its script serves. |
| A breaking promote of a listed app is refused within its major | `ratified` K-65 | `built` | Both hosts rank a listed app's promote with the classifier `substrat changeset` writes with (`@substrat-run/model-view/bump`), over the `model.json`, `openapi.json` and `PERMISSIONS.md` each version records at push. The control plane keeps them for a listed app only. A promote ranked major, or one that cannot be ranked, is refused unless its semver major is greater, and no acknowledgement passes it. A rollback is ranked like any promote. Not ranked: a first promote, and one over a version that recorded nothing (pushed by an earlier CLI, or while the app was private). A new major is not ranked: the control plane's promote serves it from a script of its own (next row). A new major is refused (`new_major_unserved`) where it cannot be served so: a version with no archive script, or a host promoted without the control plane's in-place serve. A release into a major earlier than the one prod names is refused (`earlier_major_release`) unless it names that major (`earlierMajor`, next row); named, it is ranked against the version that major's script runs. A private app is judged by none of these. |
| A serving script per major, and a major's end date | `ratified` K-65 | `built` | A listed app's first promote to a new major uploads it as a fresh script, `<stem>_m<major>`, with its full class set, and records the script it was served from as an earlier major (`verticals.earlier_majors`), with its end: 90 days after the new major's first serve, or the later date the publisher stated on that promote (`earlierMajorEndsAt`, `substrat promote --earlier-major-ends`). The installs on the earlier script stay there with their data, run what it runs, and dispatch under that version's outbound hosts, peer calls and stores (both directory reads and the KV read model). New installs are born on the new major's script. An app that never released a second major keeps its one script and name. An earlier major takes additive releases on its own script (#3539, #3662): the promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and every gate is judged against the version that major's script runs, in place of prod's — the ranking within the major, the #2178 strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. It moves neither the channel nor the newest major: the control plane uploads it onto that major's script in place, and only that major's entry of `earlier_majors` moves, compare-and-set on what the release read. A release that adds a migration the newer major does not carry makes `adopt-serving` refuse its installs (`major_migrations_diverge`) until the newer major does. Its store backfill reads that major's declaration: a tenant store or bucket the release newly declares is minted for the tenants installed on that major's script, and attached to that script, never for an install on another major. A scope's `/health` and its re-provision (`substrat scope provision`) judge an install by the major its own script serves, so a relational store such a release minted reaches the vertical's ready-gate, which migrates it, on that reconcile, as one a newest-major promote mints does (#825). Not built: anything done at the end date (not decided). |
| The notice to an install; `adopt-serving` between majors | `ratified` K-65 | `built` | An install on an earlier major moves to the newest one by its tenant's choice (`POST /tenants/:tenantId/scopes/:scopeId/adopt-major`, staff or the installing tenant's credential, never the publisher's): K-33's hop, judged first and then data-first. Refused before anything moves: a major that is not the newest one served, a newer major whose stored migrations do not continue from those the scope applied (`major_migrations_diverge`), the apps in the tenant it would break, and a scope over the copy size. The tenant's stores are bound on the newer script, the data moves a page at a time, a snapshot of the scope is taken on the earlier script once the copy has landed (the rollback point, kept like a pre-promote snapshot), and the route flips and the version moves in one write that a promote, a bind or an erasure since refuses (`major_move_stale`), leaving the earlier script serving the scope intact. A bind naming another major than the scope's script runs is refused (`cross_major_bind`). The notice is a read (`GET …/release-notice`), derived from the directory and never stored per install: what the install runs; the update it was given within the major its own script serves, with K-33's badge and the date it landed — on the newest major the `prod` move onto what its script runs, on an earlier major the release that major's entry of `earlier_majors` records (`released`, the version it replaced and when), and in either case none from another major, none that landed before the install was created, and none from a release into an earlier major recorded before `released` was; and a newer major with the date its own major ends. Nothing in the notice asks the installing tenant to approve an update, and nothing is said or done at the end date: both are K-65's undecided questions. The dashboard shows the notice on an app's Deployments tab, with the badge, and offers the move as **Move to major N** to whoever may update the app; on an earlier major it offers no Update to the newer one. Not built: a move back to an earlier major (the snapshot is the way back, by staff), and a notice sent to the tenant rather than shown. |
| A changed event payload is a replace, never emitted twice | `ratified` [K-39](decisions/K-039-payload-changes-are-loud-failure-replaces-until-dispatch-rou.md) | `built` | Unchanged. Entity contracts (§3) will need two majors of one contract carried side by side, which this does not give. |
| A store driver's release runs once a person approves its uploaded bytes | `ratified` D-65 | `partly` | See §2. |
| The dashboard shows an app and its installs as one object | `ratified` [D-83](decisions/D-083-an-app-has-environments-production-always-and-others-beside-it-and-the-dashboard-shows-an-app-and-its-installs-as-one-object.md) | `built` | One Apps page and one menu item (#3530 step 1). The owner of an app sees its versions and promotes them on an install's Deployments tab and on the app's page across its installs; a tenant that installed somebody else's listed app sees its own install and nothing of the publisher's. Every link that named a vertical lands on that app. Presentation only: the worker still sends an installer the publisher's version list, and the dashboard does not draw it. An install whose app keeps no sign-in of its own, and is given no issuer the app accepts, reads **Needs setup** on its row, its header and Settings → Identity (#3462), judged from the install's stored Identity and Environment settings by the app's own issuer rule; a setting the dashboard could not read is not a finding, and a sign-in the platform delivers without the dashboard is not seen. |
| Production is an environment, and a named environment beside it has its own scopes, bound version, hostnames, settings and connections | `ratified` D-83 | `partly` | Production is what runs, unchanged, and the registry's one channel is `prod`. A tagged, pinned preview (`preview create --tag … --ttl none`) is a named set of scopes with its own bound version and hostname, with data that is empty, seeded or forked, and it causes no outside effects. The environment is a name in the directory (#3530 step 3): `app_environments` per (tenant, app), over the preview tagged with that name, on both adapters and in the K-68 mirror; `HostAdmin.listEnvironments` answers production first, read off the installs and never stored, and `substrat environment ls`, `add` and `rm` and `/verticals/:slug/environments` reach it. A named environment's preview stays pinned and is not reaped while it holds the name. A named environment may serve from a script of its own (#3530 step 4, `substrat environment serve`): its first serve uploads the version onto a fresh script and moves the preview's data there once, and every later serve, CI's `preview create --tag` included, replaces that script in place and moves only the version, so the environment can run another version than production without its data being copied per push. The record is four columns on `app_environments`, with a lease that runs an environment's serves one at a time; the route runs the preview's bound version there, in both directory reads and the KV read model; the script carries the version's own bindings and nothing of production's. Its name comes off only with its data (`--delete-data`), and the empty script stays, as a per-version script does. A named environment causes no outside effects unless a person gives it connections of its own (#3530 step 6, `substrat environment effects <name> own-connections`): one column on `app_environments`, and one rule every connection door asks (`connectionReachIn`: an install reaches the tenant's connections and its own, the environment's scope its own alone, every other scope none). With the choice made, its scope stores, binds, polls and charges through connections it owns, the sweep polls them, and a vertical-defined connector's routed event, WooCommerce's routed write-back, Scrive's signing requests, Microsoft 365's channel-file writes and Bolagsverket's organisation lookups go through them (a first-party provider opens its dispatch to an environment by declaring one held to the scope's own connection, `ownDispatch`; every first-party provider that dispatches does: WooCommerce, Scrive, Microsoft 365 and Bolagsverket). A Scrive account is an environment's own alone, which no install's scope may hold: the environment seals its parties' addresses to its own account's key in place of the tenant's, sends through it, and reads signatures back through it into its own scope. A Microsoft 365 connection is likewise an environment's own alone: the environment binds its own channel folder through the binding relay, under an on-request landing its running version declares, writes into that folder through its own connection, and its sweep reads that folder back into its own scope; the tenant's mail never goes through it. A Bolagsverket connection is likewise an environment's own alone: the environment binds it through the binding relay, under an on-request landing its running version declares, and its lookups go through it and land in its own scope. It never reaches the tenant's, which are production's, and everything else (mail, peer calls, schedules, its own code's egress) stays inert. What it sends goes to a broker of its own, never production's (§5, #3639). Taken back, its connections stay and nothing reaches them. The dashboard switcher lists production first and then the app owner's named environments (#3648). A listed-app installer sees only its install. An address without an environment opens production. A named environment shows its served version, tables, broker dead letters and scoped logs. Sections without an environment-specific read show a notice. Missing: a script per major within an environment (one script serves every version it is given), deleting a script, mail sent from an environment through a mail connection of its own, and a hosted environment's scope being handed its own Scrive account's sealing key without a reconcile of that scope (`substrat scope provision`): the sweep reconciles installs alone. |
| An edge between two apps is bound per environment, and the two checkpoints are judged per environment | `ratified` D-83 | `partly` | The checkpoints are built (#3638): a serve onto a named environment's own script (`substrat environment serve`, and CI's `preview create --tag` once it serves from one) takes the permission and migration diffs against the version that environment serves (its own script's, or before its first serve its preview's), and is refused before anything is uploaded until it is acknowledged for that serve, with the review read against that version (`--ack-permissions`, `--ack-migrations`, `--review`). The acknowledgement is recorded on that environment's serve alone, so another environment's and production's never count for it, and the directory judges it again where the record moves, on both adapters. A promote to production is unchanged. Missing: edges per environment (a preview is never an end of an edge), and a named environment that has never served from a script of its own, whose pushes are a preview's carry and are not judged. |

**Replaces.** The promise that an installed instance pins its version and a publisher
cannot force an upgrade ([marketplace-publish.md](architecture/marketplace-publish.md) §5.1
was rewritten to the new rule; the mechanism behind the new rule is what is missing). A vertical
and its installs shown as two objects. A preview as the only thing beside production, named by a
tag in a CI file and nowhere else.

**What does not move.** An app that runs today is its production environment, with no step by
anyone: no scope moves, nothing is pushed again, and a command or a link that names no environment
means production (D-83).

Source: [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md) §6, §7.5;
[D-83](decisions/D-083-an-app-has-environments-production-always-and-others-beside-it-and-the-dashboard-shows-an-app-and-its-installs-as-one-object.md).

## 10. The platform's own data, at scale

**Target.** Four rules, set for 100,000 tenants.

1. **No global object on the request path.** The router reads routes and per-version policy
   from an edge read model. A routing change or a suspension takes effect within five
   minutes, as a target and not a guaranteed maximum.
2. **Nothing iterates over all tenants on a schedule.** Work starts from an event or from
   the owning object's alarm. A fleet-wide change is applied on each scope's next wake,
   warmed by a queue and counted.
3. **Anything that grows with tenants times time does not live in one SQLite database.**
   Each object keeps a bounded recent window, and the rest is in the lake.
4. **A tenant at rest costs storage only.**

The control plane's directory becomes a small global registry, which owns only what must be
unique across tenants, and one directory object per tenant, which owns everything that is
the tenant's. A change across two objects commits its intent in the deciding object first.
The pure SQLite host keeps one database.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| The router resolves routes and serving policy from a KV read model the directory publishes | `proposed` [K-72](decisions/K-072-the-router-reads-routes-from-a-kv-read-model-the-directory-publishes.md), [D-77](decisions/D-077-routing-changes-and-suspension-take-effect-within-five-minutes-through-the-edge-read-model.md) | `switched` | `ROUTE_READ_MODEL` (`compare`, then `on`), and `PEER_READ_MODEL` for peer-call answers. Off, the router reads the directory object on every request, as before. The flag is a secret, so its value cannot be read back; each request line and router datapoint records the mode that ran and what answered (memory, KV or the directory, [#3707](https://github.com/substrat-run/substrat/issues/3707)). Missing: `on` as the default, and the flag as a plain variable. |
| The directory is a registry and one object per tenant | `proposed` [K-68](decisions/K-068-the-control-plane-directory-is-a-small-global-registry-and-one-directory-object-per-tenant.md) | `partly` | Step 3a (the inventory of every transaction site, and the two classes), step 3b (dual-write behind `DIRECTORY_MIRROR`, off by default) step 3c (the backfill, owner by owner through the dual-write's apply path, behind `DIRECTORY_BACKFILL`, off by default and only beside the mirror), step 3d (the comparison per owner, with the router's read-model entries built from the objects and compared, never published, behind `DIRECTORY_VERIFY`, off by default) and step 3e's mechanism with its first family (behind `DIRECTORY_CUTOVER`, off by default, and only for a tenant whose last comparison verified with the mirror on: a tenant flipped on reads its role definitions from its own object and writes them there first, the directory written after it as the fallback and refusing any other write of them, and a flip off drains every write the object made before reads return to the directory; the flag is kept in the directory, which dispatches, and recorded in the registry) are on `main`, and so are 3e's second family, a tenant's memberships, tenant-level grants and removal fences (every unit that writes them runs first in the object, with what only the directory holds, a system switch or a connection, read in one exclusive step with the object's write, and every read of them, the scope projection's included, is the object's), its third, the tenant's organizations (created first, read and judged in the object), and its fourth, the tenant's entitlements (granted and revoked first, read and held in the object, the scope projection and one tenant's meters included). A flip on freezes the tables it moves into the tenant's flag, so a deploy that moves another family never widens a tenant already on. Everything else a tenant owns is still read and decided in the one directory, for every tenant. Missing: 3e for every other family of a tenant's rows (scopes, hostnames, connections, identities), the dispatch reading the registry's flag, and the write cut-over (3f). |
| The dashboard's own `ControlPlaneDO` is retired into the tenant objects | `proposed` K-68 (#1343) | `not built` | [dashboard-control-plane-retirement.md](briefs/dashboard-control-plane-retirement.md) plans it against the old shared directory. The target moves it to the tenant objects directly. |
| Work starts from the owning object's alarm | `proposed` [K-69](decisions/K-069-nothing-iterates-over-every-tenant-on-a-schedule-work-starts-from-an-event-or-the-owning-object-s-alarm.md) | `partly` | A scope arms its own wake for the platform-intent drain and the lake drain (behind `SCOPE_WAKE_PHASES`, unset by default). A connection's sweep runs from its own alarm. Work due by event (a purge, a `due: 'event'` schedule) runs from its scope's own alarm, without the sweeper in between (the next row). Reaps and scope-copy ledger recovery are `switched` (#3650). With `REAP_OWNER=tenant` or `SCOPE_COPY_OWNER=tenant`, respectively, directory writes arm the tenant’s due-work object and the `*/15` pass checks the handoff. New background preview carries already run from their copy-job object’s alarm. A custom domain's issuance steps, the `verifying` poll and a create that never landed, are `switched` too (#3540, #3660): with `HOSTNAME_OWNER=tenant`, a bind or a verify that leaves a domain owed a step makes it due on the same tenant object a minute on, the alarm polls it each quarter hour until Cloudflare answers active or failed, and the pass's hostname reconcile only hands over what it finds owed. The platform-hostname heal (#423) is `switched` on its own (#3540): with `HOSTNAME_HEAL_OWNER=tenant`, a status write that leaves a platform hostname off `active` makes its heal due on the same tenant object, the alarm releases a relic's Cloudflare object and flips the row `active`, and the reconcile only hands over the platform hostnames it finds owed one. The orphan unbind still runs in that reconcile, which still reads every hostname. The retry of a failed lifecycle delivery (#1713, #3119) is `switched` (#3540): with `LIFECYCLE_OWNER=tenant`, a delivery that fails makes its retry due on the same tenant object a minute on, the alarm delivers it again on the directory's back-off until it lands, and the pass's lifecycle heal delivers none of the scopes owed a retry and only hands them over. A scope's first delivery after a directory restore is `switched` behind the same switch (#3540): a restore is no event any one scope sees, so the heal finds each live scope whose deployment has acknowledged nothing in the restored epoch and hands it to the same tenant object, undelivered, and the alarm delivers it; one that fails is a retry from then. A hold its deployment has acknowledged is `switched` behind the same switch (#3540): the heal used to deliver every held scope again on every pass, in case a carry or a restore landed a store without its hold. A store keeps a hold through every load into it, so the hold can only be missing from a store that serves the scope since it acknowledged. A receipt now names the deployment that acknowledged it. The heal delivers nothing to a hold acknowledged where the scope is still served, and hands one acknowledged before the scope or its vertical moved (or before receipts named a deployment) to the same tenant object, whose alarm delivers it where the scope is served now. The rest of the heal, a hold not acknowledged yet and the tenant-record asks (#2016), and the gauge still run in the pass, which still walks every scope as the check. Missing: move the rest of the heal and the gauge, then remove the walk. |
| A schedule is made due by the event that causes it, and the scope arms its one alarm for the earliest due row. A fixed cadence stays only where time is the one trigger, as a stated cost counted per tenant (#3316), and the declaration says which kind a schedule is. The scope sweeper becomes the safety net, and is removed when nothing declares a cadence without a due date | `proposed` K-69; option 3, the owner's word on [#3540](https://github.com/substrat-run/substrat/issues/3540) (2026-11-30) | `partly` | The first step is `switched`: the derived purge schedules of `trash: { purgeAfterDays }`. A trashed row's own `_substrat_trashed_at` plus the horizon is its due date, so a restore cancels it and a row binned before the switch needs no backfill. A commit arms the scope's alarm for the earliest, and the alarm asks the deployment's scope sweeper to run that scope's purges through the host's door. The sweeper's pass runs none and only re-arms the alarm, so a purge is never run by both. Behind `SUBSTRAT_PURGE_DUE=event` on a pushed script, bound at upload from the control plane's `VERTICAL_PURGE_DUE`, unset by default; the pure host's counterpart is `purgeDue: 'event'`. The second step is `switched` behind the same switch: a schedule declares its kind (`due: 'event'`, beside a `cadence` that stays required and valid), an operation writes when it is due with `ctx.scheduleDue` in its own transaction, and every run of the schedule clears that date first and writes the next. Until a schedule has run once under that form its cadence decides, so work from before needs no backfill. The scope's alarm runs it once a pass has said its sweeper takes `runScopeDue`, and that pass then only arms the alarm; a pass from an older sweeper runs it on its cadence, as before. Two engines declare it: `engine-absence`'s stale-request expiry (a request makes it due on the day it goes stale) and `engine-notifications`' digests (a held message makes them due when it is a day old). So do ticket0's own seven schedules: every operation that writes makes each due from that schedule's own scan, each run makes itself due for what it left, and work a run could not act on waits one cadence. The third step is `switched` behind the same switch: once a pass has left a scope's due work to its alarm, the alarm runs it through the vertical's own host, which `mountPlatformSurface` hands the scope object (`SCOPE_DUE_HOST_KEY`), so no sweeper stands between a scope and its due work and the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until a pass has said so, or when a bundle gives the scope no host, the alarm asks the sweeper as before. The sweeper's pass is the safety net: it still walks its roster, runs what no alarm covers and re-arms the rest. Missing: counting a cadence in the cost per tenant; and removing the sweeper. |
| A promote's reconcile is applied on each scope's next wake | `proposed` K-69 | `partly` | A scope asks for its provision reconcile on wake. The batched phase (`PROVISION_RECONCILE_BATCH`, 50 a pass) still runs beside it until the count has been watched. |
| Logs and meters are shipped to the lake; the directory keeps a window | `proposed` [K-70](decisions/K-070-data-that-grows-with-tenants-times-time-leaves-the-sqlite-objects-each-object-keeps-a-bounded-recent-window.md) | `partly` | Capture and shipping per data set, the lake reads and the backfill are on `main`, each data set off until switched. Pruning to a window exists and refuses until a data set is captured and backfilled. Admin-log and access-log rows are shipped whole (#3481). |
| The platform's own bookkeeping reads are one access-log row per pass | `ratified` [K-73](decisions/K-073-the-platform-s-own-bookkeeping-reads-are-recorded-as-one-access-log-row-per-pass.md) | `built` | |
| A directory object recovers by point-in-time restore and an incremental export to R2 | `proposed` [D-78](decisions/D-078-a-directory-object-recovers-by-point-in-time-restore-and-an-incremental-export-not-a-daily-whole-copy.md) | `partly` | The interim is on `main`: the daily copy reads append-only and log tables by reference, resumes across passes and restores a page at a time. The per-object export, the copy outside the account, and restore by point in time as the first tool are missing. |
| A tenant at rest costs storage only | `proposed` [D-79](decisions/D-079-a-tenant-at-rest-costs-storage-only-and-every-platform-change-is-held-to-that.md) | a rule | Held in review. Cost per tenant is measured (#3316). |

**Replaces.** One `ControlPlaneDO` that every request's route read, every tenant's rows and
every log pass through. The `*/15` platform sweep as the thing that does the work. The daily
whole-directory copy.

Source: [tenant-scale.md](rfc/tenant-scale.md) §2, §7, §12, §13.

## 11. Tracing and the local run

**Target.** A W3C trace id follows a call through the router, egress, calls between apps,
connector calls and the broker. What runs on a developer's machine speaks the contract the
hosted platform does: `substrat dev` runs network parts through the hosted contract, holds
them to the declared hosts and answers from recorded calls.

| Part | Decision | Build | On `main`, and what is missing |
|---|---|---|---|
| A trace id follows a call through every hop | `rfc` (one-model §5.12) | `partly` | The router sets `traceparent` on what it dispatches, on connector, peer and store calls, the egress worker hands it on, and a broker message keeps the trace it was committed under. The trace view is on `main` (#3628): one read (`GET /observability/trace`, the dashboard's "Follow its trace" in Logs) answers a trace's hops in one tenant, from where each is recorded today: the router's and the apps' lines in Workers Logs, the events in the lake by the invocations those lines name, and the broker's points in Analytics Engine, from the tenant's own apps only. One control-plane setting, `BROKER_ANALYTICS_DATASET`, names the dataset the uploader binds on every pushed script and the trace read reads. Each source says whether it was read, and a hop owed but not arrived is listed. The lake read also follows the lake's own `caused_by` links from the trace's events, up to three rounds, so a consumer's emission in another of the tenant's apps is a hop even where no line names it, and a trace past Workers Logs' retention says `expired` rather than reading as empty (#3628). The setting is held before it is turned on: the control plane judges it once for both halves and hands a name that is not a dataset identifier, or that another writer's dataset already uses, to neither, the trace's broker source saying why; in CI, `pnpm lint:broker-dataset` refuses the same names in `apps/control-plane/wrangler.jsonc`, and two environments naming one dataset. Missing: no environment names the broker's dataset yet, so its points are written and read nowhere; and the lake holds no trace id, so a trace is followed for as long as Workers Logs keep the lines that name its invocations (7 days). Keeping hops in the lake needs a new writer: a trace id on the outbox row changes the events stream's schema (a stream recreated per environment), and the broker shipping its own deliveries is #3472. |
| A local run speaks the hosted contract, with mock profiles and recorded answers | `rfc` (one-model §5.12; [connector-scripts.md](rfc/connector-scripts.md) §4) | `partly` | A vertical-defined connector runs locally through the hosted call contract (#3379): `localConnectorCalls` in `@substrat-run/vertical-host/connectors` posts each call to the routes a deployment serves, with the connector's `fetch` held to `substrat.outbound` by the egress worker's own matcher and refusal, and `devConnectorPlatform` in `@substrat-run/control-plane-api` runs the control plane's proxy over the dev server's SQLite host. `substrat dev` hands the dev process the declared hosts. `substrat dev --connectors record` keeps each exchange under `.data/` and `replay` answers from it (`devConnectorNetwork` in `@substrat-run/adapter-sqlite`); `substrat recording scrub` is the only way a recording leaves `.data/`, and a replay refuses an unscrubbed one from anywhere else. A local run's model calls go through the platform (#3420): for a project that declares `usesModels`, `substrat dev` (in the dev script's environment) and `substrat serve` (in the served worker's vars, where hosted the platform binds `AI`) point the `cloudflare` row at a loopback relay holding a short-lived model token the control plane issues to a signed-in member of the selected workspace, good for model calls in that workspace alone; the control plane makes the Workers AI call and files it on that workspace's ledger, and the app holds no Cloudflare credential, login session or model token. Missing: a mock profile (a deployment answering from a recording, per environment or scope, for previews and CI), the platform's first-party connectors (they still run in the control plane), and the rest of the vertical's own network, which still runs on node with no router and no egress policy. The differences there are caught by the preloads `pnpm test` adds and by workerd suites. |

Source: [one-model-for-shipped-code.md](rfc/one-model-for-shipped-code.md) §4.3, §5.12.

## 12. What does not change

The target changes how apps hang together and how the platform's own data is placed. It
leaves the ground an app is written on where it is. All of this holds before, during and
after:

- **The three-layer rule.** The kernel owns no domain entities, engines own invariants,
  verticals own vocabulary, pricing, screens and roles.
- **Module code rules.** `ctx.sql` is the only data access. No network, no clock but
  `ctx.now()`, no write to a `_substrat_*` table. Every operation checks a permission and
  every mutation emits a fat event. Boundary-lint's rules are unchanged.
- **Engines.** Composed by call or by event, star topology, additive surfaces, the seam
  parsed on the way out.
- **A scope is one database with one transaction at a time**, and a transaction never spans
  two scopes. §6 changes how long the queue is held, not this.
- **Every kernel contract has a pure SQLite counterpart** held by a shared suite in
  `packages/contract-tests` (D-14). Every part of the target carries one.
- **The two human checkpoints**: the migration diff and the permission diff.
- **Generated files carry three marks.**
- **The permission model** (K-12, K-48), reserved keys, archive and trash, subject erasure.

When a document under `architecture/` describes one of these, it is right, and no marker is
owed.

## 13. Where today's documents describe what the target replaces

Each document below carries a marker at the place it happens, and a banner at its top. This
table is the index, by section of this document. The RFCs that are sources of the target
carry a banner too, and are named under each section's **Source** line, not here.

| Target | Today's mechanism | Described in |
|---|---|---|
| §1 | Eight names for shipped code; two-level tenancy as the whole story; who may own an app | [master-plan.md](master-plan.md), [kernel-design.md](architecture/kernel-design.md), [multi-scope-manyfold.md](architecture/multi-scope-manyfold.md), [dashboard-teams.md](architecture/dashboard-teams.md), [plane.md](architecture/builder/plane.md), [cross-scope-read.md](rfc/cross-scope-read.md) |
| §2 | A hand-written worker entry; a surface held only by the app's own CI; a store shared at tenant level | [self-serve-deploy.md](architecture/self-serve-deploy.md), [studio.md](architecture/builder/studio.md), [model-phase-plan.md](rfc/model-phase-plan.md), [store-instances.md](rfc/store-instances.md) |
| §3 | The shared secret between router and app; calls up to the control plane; separate declarations between two apps | [control-plane.md](architecture/control-plane.md), [kernel-design.md](architecture/kernel-design.md), [platform-intents.md](architecture/platform-intents.md), [self-serve-deploy.md](architecture/self-serve-deploy.md), [cross-vertical-events.md](architecture/cross-vertical-events.md), [marketplace-publish.md](architecture/marketplace-publish.md), [vertical-connectors.md](architecture/vertical-connectors.md), [preview-and-snapshots.md](architecture/preview-and-snapshots.md), [multi-scope-manyfold.md](architecture/multi-scope-manyfold.md), [master-plan.md](master-plan.md) |
| §4 | Membership as one app's concern only | [membership.md](architecture/membership.md) |
| §5 | The control plane drains every scope's messages; the `*/15` pass as delivery; the cap of 32; an unsealed lake | [platform-intents.md](architecture/platform-intents.md), [scheduler.md](architecture/scheduler.md), [control-plane.md](architecture/control-plane.md), [kernel-design.md](architecture/kernel-design.md), [cross-vertical-events.md](architecture/cross-vertical-events.md), [notifications.md](engines/notifications.md), [master-plan.md](master-plan.md), [disclosure-register.md](rfc/disclosure-register.md), [subject-access.md](rfc/subject-access.md) |
| §6 | Strict serialisation per operation as the whole contract; the committed attempt written by hand | [kernel-design.md](architecture/kernel-design.md), [synchronous-port.md](rfc/synchronous-port.md) |
| §7 | Durable-Object egress observed and never refused; isolates shared between tenants | [self-serve-deploy.md](architecture/self-serve-deploy.md), [observability.md](architecture/observability.md), [kernel-design.md](architecture/kernel-design.md) |
| §8 | First-party connectors in the control plane's process; the plaintext credential handed to connector code | [connections.md](architecture/connections.md), [vertical-connectors.md](architecture/vertical-connectors.md), [kernel-design.md](architecture/kernel-design.md), [self-serve-deploy.md](architecture/self-serve-deploy.md), [commercial-model.md](strategy/commercial-model.md), [outside-connectors.md](rfc/outside-connectors.md), [file-bearing-sources.md](rfc/file-bearing-sources.md) |
| §9 | One serving script for every major; an install that follows every promote; a vertical and its installs as two objects; a preview as the only thing beside production | [marketplace-publish.md](architecture/marketplace-publish.md), [orchestration.md](architecture/orchestration.md), [kernel-design.md](architecture/kernel-design.md), [preview-and-snapshots.md](architecture/preview-and-snapshots.md), [dashboard.md](architecture/dashboard.md), [plane.md](architecture/builder/plane.md) |
| §10 | One directory object for every tenant; the router's per-request read; the pass that walks every scope; logs kept in the directory; the daily whole copy | [control-plane.md](architecture/control-plane.md), [kernel-design.md](architecture/kernel-design.md), [scheduler.md](architecture/scheduler.md), [connections.md](architecture/connections.md), [scope-local-permissions.md](architecture/scope-local-permissions.md), [dashboard.md](architecture/dashboard.md), [dashboard-teams.md](architecture/dashboard-teams.md), [membership.md](architecture/membership.md), [observability.md](architecture/observability.md), [orchestration.md](architecture/orchestration.md), [orphan-attachment-sweep.md](architecture/orphan-attachment-sweep.md), [preview-and-snapshots.md](architecture/preview-and-snapshots.md), [cross-vertical-events.md](architecture/cross-vertical-events.md), [dashboard-control-plane-retirement.md](briefs/dashboard-control-plane-retirement.md), [hostadmin-cross-store-audit.md](rfc/hostadmin-cross-store-audit.md), [master-plan.md](master-plan.md) |
| §11 | A trace that stops at a hop | [observability.md](architecture/observability.md) |

A document under `architecture/`, `engines/` or `strategy/` that is not in this table was
searched for the mechanisms named here and none was found in it. That is a search, not a
proof: a reader who finds one adds the marker and the row. The published manual
(`apps/docs/`) and the book carry their own notes, listed in §15.

## 14. Records that wait for ratification

Nineteen records are `proposed`. Several are built in part or in full, which means code on
`main` rests on a record the owner has not ratified. They are listed so that can be seen in
one place.

| Record | Says | Build |
|---|---|---|
| [D-60](decisions/D-060-the-dashboard-is-an-ordinary-sandbox-clean-vertical-its-privile.md) | The dashboard is an ordinary sandbox-clean vertical | not assessed here; #1185 is open |
| [D-72](decisions/D-072-a-managed-tenant-signs-in-at-its-provisioner-s-team-auth-server-and-the-platform-registers-its-client-and-place-there.md) | A managed tenant signs in at its manager's auth server | `built` |
| [D-74](decisions/D-074-a-subject-access-export-reads-what-erasure-reaches-from-the-dashboard-data-tab-audited-and-outside-the-residency-gate.md) | A subject access export reads what erasure reaches | `built`, without the recipients section |
| D-77, D-78, D-79 | Five-minute bound; recovery; idle tenant cost | §10 |
| D-80 | Any tenant may own apps | `not built` |
| D-81 | A credential is bound to its declared host | `partly`; §8 |
| [K-44](decisions/K-044-a-paged-read-is-served-in-its-declared-order-and-its-cursor.md) | A paged read is served in its declared order | `built` |
| [K-45](decisions/K-045-archive-and-trash-are-two-kernel-gated-states-on-the-entity.md) | Archive and trash are kernel-gated states | `built` |
| [K-46](decisions/K-046-subject-erasure-reaches-a-module-s-own-tables-by-declaration-or.md) | Erasure reaches a module's own tables | `built` |
| [K-47](decisions/K-047-notifications-are-an-engine-composed-by-call-the-kernel-s-part.md) | Notifications are an engine composed by call | `built` |
| [K-51](decisions/K-051-the-assistant-s-record-is-an-engine-composed-by-call-the-run-is-host-code.md) | The assistant's record is an engine | `built` |
| [K-55](decisions/K-055-a-platform-host-s-standing-principal-holds-a-system-only-key-through-a-role-declared-holder-system.md) | A system-only key through a role declared `holder: 'system'` | `built` |
| K-68, K-69, K-70, K-71, K-72 | The directory split; no scheduled walk; data to the lake; the issuer; the routing read model | §10, §4 |

## 15. Notes outside `docs/`

**The published manual and the book** (`apps/docs/`) describe what runs today, for someone
using the platform. A page that describes something the target replaces carries a note
titled "Target architecture", in a builder's words, linking the section here.
`git grep "Target architecture" -- apps/docs` lists them. Pages generated from another
source, the reference pages held to their packages, the weekly changelog and the release
notes carry none.

| Target | Published page |
|---|---|
| The whole document | `guide/architecture.md`, `book/index.md` |
| §1 | `concepts/tenancy.md`, `book/08-apps-made-of-apps.md` |
| §2 | `concepts/scope-stores.md` |
| §3 | `guide/architecture.md`, `platform/router.md`, `concepts/cross-vertical.md`, `concepts/modules.md`, `book/03-one-request.md` |
| §5 | `concepts/platform.md`, `concepts/events.md`, `guide/architecture.md`, `book/05-one-event.md` |
| §8 | `connectors/your-own.md` |
| §9 | `concepts/deploying.md`, `book/10-one-deploy.md` |
| §10 | `platform/control-plane.md`, `platform/router.md`, `book/11-the-two-clocks.md` |
| §11 | `guide/running-locally.md` |

**Agent rules.** `CLAUDE.md` carries the reading rule ("Where the platform is going, and which
document wins"). `.claude/skills/new-vertical` and the plugin's `substrat` and `substrat-plan`
skills each carry one line: build on what is built. `.claude/skills/substrat` carries none,
because the scaffold's playbook is held to it by `lint:playbook` and a repository path does
not belong in a scaffolded project.

## 16. Keeping this document true

- **A PR that builds a part changes its row here, in the same PR.** That is the only way
  the **Build** column stays right. A row that says `not built` while the code exists is the
  failure this document was written to end.
- **A record that is ratified, proposed or superseded changes its row here** in the PR that
  changes the record.
- **A new RFC that changes the target adds or changes a section here** when it merges, and
  says which earlier source it overrides. An RFC that does not is not part of the target.
- **A marker in another document is added when a part is decided** and removed when the
  document is rewritten to the target or the part is built and the old mechanism is gone.
- **Switch state is not recorded here.** `switched` says the code is on `main` behind a
  switch. Which environment or tenant has it on is read from that environment.

The build statuses were read from `main` on 2026-11-29, by checking the code and the
tracking issues, not the documents' own accounts of themselves. No gate holds them. A reader
who finds one wrong fixes the row.
