# Substrat — agent conventions

Substrat is a hosted substrate for vertical business software: a multi-tenant kernel
(tenancy, permissions, events, migrations) + headless **engines** owning invariants +
**verticals** owning everything a user touches. Canonical docs: [docs/master-plan.md](docs/master-plan.md)
(strategy, decision log), [docs/architecture/kernel-design.md](docs/architecture/kernel-design.md) (architecture)
and [docs/target-architecture.md](docs/target-architecture.md) (where the platform is going, and how much of that is built).

## This repo is public, and it names no customer

`substrat-run/substrat` is a **public** repository. Everything in it — source, tests,
fixtures, docs, commit messages, branch names, issue and PR titles — is world-readable
the moment it is pushed, and stays readable in the git history after it is removed.

**Never write a customer's name, their app's name, or their repo's path.** Not in a doc,
not in a code comment, not as a test tenant slug, not in a changeset, not in a PR title.
This holds even when the surrounding text is unambiguously flattering, and even when the
fact is already public somewhere else: a customer decides what to say about their own use
of a vendor, and the repo does not decide it for them. It is sharper still for anything
that is *theirs* rather than ours — a private repo path, the size or shape of their
schema, a production incident they had — which is their information appearing in our
public repo without them.

**Write the shape instead of the identity**, because the shape is the part a reader needs:
"the SDL adopter — a whole vertical modelled as SDL and re-emitted, 55 tables, arriving
mid-life" carries every fact that makes the evidence worth citing. Link the issue number
if the thread has more. For fixtures and test slugs, use a demo name that already exists
(`todo`, `ticket0`, `manyfold`) or an obvious placeholder (`acme`, `tenant-a`).

`docs/briefs/model-package-adoption.md` is the reference for how an adopter-derived
document reads once the name is out of it.

This rule is prose, not a gate — nothing in CI refuses a name today, so it is the
reviewer and the author who hold it. It is written down because the hourly issue→PR
automation reads this file and had no other way to know.

## Where the platform is going, and which document wins

The platform is moving from one shape to another, and both are written down: `docs/architecture/`
describes what runs, and the target is argued across several RFCs and some thirty decision
records, parts of them built. [docs/target-architecture.md](docs/target-architecture.md) is the
one document that says, for every part of the target, **whether it is decided and whether it is
built**. Read it before any document under `docs/architecture/` or `docs/rfc/`.

- **For the direction, the target document wins** over an RFC, an `architecture/` document, the
  master plan and the kernel design. An RFC argues for a change. It does not say what holds today,
  and its "nothing here is built" is true only on the day it merged.
- **For what exists, the code wins.** A part the target document marks `not built` does not
  exist, whatever an RFC says about it: do not call it, assume it or design on it. `switched`
  means the code is on `main` behind a switch that is off by default, so the old path is what
  runs. Write against today's mechanism and say in the PR which part of the target replaces it.
- **For module code, this file wins**, with the lints behind it. None of the rules below change
  under the target.
- **Do not deepen what the target replaces.** No new caller of the shared credential between the
  router and a vertical, no new phase in the scheduled pass over every scope, no new table in the
  one directory that grows with tenants times time. If a change cannot avoid it, the PR says so.
- **The words change outward only** (D-75). In code, in this file and in directory names,
  `vertical`, `engine` and `connector` stay. Rename nothing.
- **A marker stands where another document describes something the target replaces.** Every one
  starts with the same words, so `git grep "Target architecture — "` lists them. A marker points at
  the target document and never says how far a part has come.
- **Keep it true.** A PR that builds a part of the target, or that ratifies, proposes or
  supersedes a record it names, changes that row of the target document in the same PR. This is
  prose, not a gate: nothing in CI refuses a stale row, so the author and the reviewer hold it.

## Layout

Every package, engine, connector, demo and app, plus `examples/` and `spikes/`. The licence
and publish state in each row are the ones that directory's `package.json` actually carries;
**"private" means `"private": true`** — the member is never published, whatever its licence
field says. A browser app (`demos/*/app`, `apps/*/web`) is its own workspace member but has
no row: every one of them is `private`, and ships inside its parent's deploy.

| Path | What | Published |
|---|---|---|
| `packages/contracts` | Zod schemas + branded IDs — the shared vocabulary | Apache-2.0 |
| `packages/kernel` | Scope-host contract, permission checker, ulid | AGPL + commercial |
| `packages/adapter-sqlite` | Pure-SQLite scope host (dev, CI, self-host, escrow) | AGPL + commercial |
| `packages/adapter-cloudflare` | The hosted scope host — a Durable Object per scope | AGPL + commercial |
| `packages/adapter-email` | Inbound/outbound email for a vertical that speaks it | AGPL, private |
| `packages/contract-tests` | Suites every adapter must pass | AGPL + commercial |
| `packages/attachment-extractors` | The file-format parsers behind the kernel's attachment extractor seam (K-43): text, HTML, DOCX, XLSX, PPTX, PDF. A host passes them in; the kernel and the adapters never import them (`lint:deps` refuses it) | AGPL + commercial |
| `packages/control-plane-api` | HTTP surface over `HostAdmin` — the audited control-plane transport | AGPL + commercial |
| `packages/control-plane-client` | The typed HTTP client for the control-plane API — the one transport (credentials, problem documents, `ControlPlaneError`) the CLI, the console and a vertical's connect seam share. Apache-2.0 because the CLI imports it; `lint:deps` refuses an AGPL dependency in it or in the CLI. `control-plane-api` re-exports it | Apache-2.0 |
| `packages/vertical-host` | The host a deployed vertical runs on — routing, guards, input parsing | AGPL + commercial |
| `packages/platform-host` | The platform's own host for an app version whose scopes and routes all run in their facets: the generated entry as one function reading the app's declarations as data (`platformHostData` in contracts, made by model-emit's `platformHostDataOf`). Published prebuilt: `dist/platform-host.js` is one self-contained module (`build-host.mjs`, deterministic), and the platform trusts a build only by its sha256 in contracts' `PLATFORM_HOST_BUILDS` (`trusted` or `revoked`, `pnpm lint:platform-host-builds`). In the `fixed` group, so it is rebuilt with every kernel release. Its first version is published by hand (`tools/publish-guard.mjs`). `substrat push` ships it as the main module of an app declaring `substrat.entry.platformHost`, and the uploader takes that only behind `PLATFORM_HOST=on`, set in no environment (scope-facets.md §9, broker RFC §6.4) | AGPL + commercial |
| `packages/vertical-auth` | One auth composition a vertical mounts (OIDC RP + session + identity) | AGPL + commercial |
| `packages/oidc-rp` | The relying-party half, shared by the platform apps | AGPL + commercial |
| `packages/dev-issuer` | A real local OIDC provider you sign into by picking a name — so a vertical needs no dev auth branch. **Published**: the scaffold template imports it, so it must resolve from npm. Its signing key is checked in, which is why it is for dev only | AGPL + commercial |
| `packages/cli` | `substrat push`, `dev`, `secrets` — the builder's command line | Apache-2.0 |
| `packages/create-substrat` | `npm create substrat` + its template (the template is not a workspace member). `--template blank` (#4590) is `template-blank/`, the sample's files less the sample: its own `src/` and tests, the instruction layer shared. `tools/template-sync.mjs`'s `templates()` lists both and every tool that reads the template loops over it | Apache-2.0 |
| `packages/template-check` | The template, and the blank one (`blank/`), materialized as a member so the compiler sees them (#878) | private |
| `packages/model-emit` | `spec/model.ts` → `model.json`, `openapi.json`, migrations | Apache-2.0 |
| `packages/model-view` | An emitted `model.json` → one self-contained HTML page (ER diagram, entity cards, declared lifecycles); behind `substrat model` and the dashboard's Model tab. Also the bump classifier (`@substrat-run/model-view/bump`, #3539): what `substrat changeset` writes and both hosts rank a listed app's promote by (K-65) | Apache-2.0 |
| `packages/console-data` | The one contract the console's views read from (query-first, with capabilities each source declares), the local source over the working tree and a trace reader, and the contract suite every source passes (#2360). No React, Cloudflare or `node:*` | Apache-2.0, private |
| `packages/boundary-lint` | The layer rules, as a package a scaffolded project can run | Apache-2.0 |
| `packages/model-providers` | The model catalogue + rate card behind platform-provided models | AGPL + commercial |
| `packages/psl` | The public suffix list, for hostname decisions | AGPL + commercial |
| `packages/engine-test-kit` | What an engine's own suite is written against | AGPL, private |
| `packages/imap-server` | IMAP4rev1 written against the inbound-connection contract (`apps/tcp-bridge`, #5228): framing and parsing with hard limits, then the commands over a mail store and a password check it is handed. Knows no app, no mailbox table and no deployment, and is connected to nothing deployed. Private so it moves easily | AGPL, private |
| `packages/builder-generator` · `packages/builder-workspace` | The builder studio's agent loop and its workspace/snapshot half | AGPL, private |
| `packages/ui` | Shared UI primitives. `@substrat-run/ui/wa` draws them with Web Awesome and `<sub-entity-table>`, for the dashboard and the console; the root export stays for the apps that register no Web Awesome. It reaches Web Awesome through `@substrat-run/elements` alone: a dependency of its own resolves a second copy, and two copies defining one custom element throw on load | AGPL, private |
| `packages/portal-starter` | The app shell a generated vertical's `app/` starts from — Lit over `@substrat-run/elements`: themes, user menu, hash routing, one entity table. A builder reference (`copy_reference`), so it compiles on every PR | Apache-2.0, private |
| `packages/elements` | Web components for a vertical's screens — Lit on Web Awesome's free core, themed by its `--wa-*` tokens: `<sub-entity-table>`, `<sub-user-menu>`, `<sub-avatar>`, `<sub-assistant>` (over `AssistantModel`, loading no Web Awesome component), and the session read they share. Framework-free, so a vertical's app need not be React | Apache-2.0 |
| `packages/app-client` | Pages that stay current (#4361): an app names the reads it shows with `live` / `useLive`, and the library asks for them together over `POST /api/reads`, refreshes them, and shows a pending write at once (`act`). The core has no dependency; `/query` holds the store on TanStack Query, `/lit` and `/react` the two framework parts. `demos/todo`'s list screen is the reference | Apache-2.0 |
| `engines/*` | The nine domain engines — `workorder`, `invoicing`, `booking`, `protocol`, `invites`, `metering`, `absence`, `notifications`, `assistant`. `notifications` is published; `assistant` is configured for public publication, first npm release pending | AGPL + commercial |
| `connectors/*` | Third-party capability connectors (D-18 bucket 3) — host code, never module code. `scrive`, `fortnox` and `planima` are published; `microsoft365`, `bolagsverket`, `woocommerce`, `shopify`, `stripe` and `ics` (a calendar from its secret iCal address) are private until their first release is set up | AGPL + commercial |
| `demos/*` | The demo verticals — `todo`, `ticket0`, `manyfold`, `tock`, `notes` (a plugin of `todo`: it takes its people from it, `docs/rfc/dependent-people.md`), `start` (the dialog on the homepage: a visitor describes how they work and leaves with a draft specification before signing in; static pages in `site/`, no web app) — plus `auth-server` (a Better Auth issuer, not a vertical) | Apache-2.0, private |
| `apps/router` | The environment-wide router — hostname → (tenant, scope, surface), then dispatch | private |
| `apps/control-plane` | The control plane, and the worker that serves the console | private |
| `apps/console` | Control-plane admin console (tenants, fleet, admin log, permissions) | private |
| `apps/dashboard` | The customer-facing dashboard — teams, verticals, deploys, data | private |
| `apps/billing` | The platform's billing app (D-88): each team's card on file, landed by its Stripe connection, and the standing it reports to the control plane. Headless, and pushed with `substrat push` like a vertical | private |
| `apps/builder` | The builder studio | private |
| `apps/vertical-egress` | The egress hop a vertical's outbound call takes (D-46) | private |
| `apps/social-relay` | The platform's social sign-in relay — one OAuth client per upstream (Google, GitHub, Apple), held where no tenant can reach it, behind one OIDC issuer per provider (#1544) | private |
| `apps/docs` | Docs site | private |
| `examples/environment-effects` | A test fixture pushed to TEST by hand (D-83, #3530), installed from npm — not an example to copy | not a member |
| `spikes/*` | What a spike found — one file each, naming the commit that holds the experiment's code, which is not kept (D-82) | not published |

## Commands

A PR adds a `.changeset/*.md` file for every **published** package it changes: `patch` for a
fix, `minor` for a feature, one short line per package. The `fixed` group bumps together;
a private package needs none. If `lint:changeset-bump` fails, fix the changeset in the PR.

**Demos keep fixed versions.** `todo`, `ticket0`, `manyfold`, `notes`, `tock`, `start` and `auth-server`
(and each one's `-app` package) are in `ignore` in `.changeset/config.json`: a kernel or engine release
no longer gives them a follow-on patch through their workspace dependencies, so the Version PR carries no
demo noise and no demo is redeployed only because a release happened. A demo's deploy workflow triggers on
a push to `main` that touches its own directory (or `.github/workflows/**`, the root `package.json` or the
lockfile), so **to deploy one, change something under `demos/<name>/`** — raising `version` in its
`package.json` by hand is the usual way, and the Version PR no longer does it. A changeset may not name an
ignored package together with a non-ignored one (changesets refuses the mix), and one naming only an ignored
package changes nothing: leave a demo's version to the hand bump. A new demo is added to `ignore`.

**A PR that removes a setting's last reader names the setting to delete, per environment, in its text.** A
Worker may have 128 variables and secrets together, and one nothing reads still takes a place. A new on/off
switch or list of the control plane goes in its `SWITCHES` line, not in a place of its own; which may not is
said in `apps/control-plane/src/switch-line.ts`.

- `pnpm install` · `pnpm build` · `pnpm typecheck` · `pnpm test` (builds first) — the root
  scripts, not `pnpm -r …` directly, **in a local checkout**: they exclude
  `.builder/projects/**`, the gitignored builder-studio scratch projects that are also
  workspace members. A half-built one otherwise reddens repo-wide gates and blocks every
  push (#769), which is why `.githooks/pre-push` calls the script rather than the sweep.
  `build` and `typecheck` run through **Turborepo** (`turbo.json`, `tools/turbo-run.mjs`): a
  package whose inputs are unchanged is replayed from the cache, locally and from the shared
  remote cache (`pnpm turbo-cache setup`, `secrets/README.md`). A build step that reads a file outside its package, or an env var,
  declares it in `turbo.json`, or a cache hit hands back output built from other inputs.
  **CI runs `pnpm -r` instead, and that is deliberate, not a violation of this bullet**:
  both reasons the root scripts exist are absent there. A CI checkout has no
  `.builder/projects/**` to exclude — the directory is gitignored, so it is never cloned —
  and a PR wants a filter the root script cannot carry.
  In `.github/workflows/ci.yml` the `checks` job builds everything (`pnpm -r build`, as
  `deploy-test` does again), because its lints read built output from every package, and
  runs typecheck over a selection; the six `test-shard` jobs each build and test only
  their slice of that same selection. The selection is `tools/ci-scope.mjs`: the packages
  the diff touched plus everything that depends on them (pnpm's `...[<base>]`), plus the
  importers a lockfile change can be pinned to, widening back to everything when the
  change lands outside every package or the lockfile change cannot be pinned. A suite that
  reads another package's files off disk has no edge pnpm can see, so it is listed in the
  tool's `READS` table instead — apps/console's SKU test scans every engine's manifest,
  and a new engine went red only on main until it was (#2164). A job
  named `test` aggregates the verdict. That scoping is what #878's
  template gate rides on, so neither side is the other's mistake: don't "fix" the workflow
  into the root scripts, and don't teach a local agent to run the unfiltered sweep.
- `pnpm test:affected` — the local answer to "what does my change need tested": the
  packages the working tree changed against the merge-base with `origin/main` (untracked
  files included), plus everything that depends on them, plus the demo around a changed
  `app/` — built and tested with the same preloads `pnpm test`
  adds. It imports `tools/ci-scope.mjs`'s rules, so it widens to the full `pnpm test` on
  the same changes the PR's CI does (anything under `tools/`, the catalog, the root
  importer), and `--dry-run` prints the selection. It maps files to packages by
  directory rather than through pnpm's `...[ref]` selector, which selects nothing inside a
  linked worktree. A push to `main` selects everything in CI less each unit that already passed
  with identical inputs, and the nightly run tests everything.
- `node tools/boundary-lint.mjs` — the layer rules below, enforced mechanically (runs in CI)
- `pnpm lint:cycles` — the declared workspace graph, checked for dependency cycles (the
  package edges, not source-level imports). Runs BEFORE
  the build in CI, because a cycle makes the build's result a coin flip: pnpm cannot order
  one, so it builds the members in parallel and whether that passes depends on which `tsc`
  wins. A warm `dist` hides it locally.
- `pnpm lint:tests` — a scenario suite must not read the emitted model to decide what to
  assert. A test that does agrees with the generator rather than with the vertical, so a
  wrong model passes its own test. It also refuses a **bare RegExp as a `toMatchObject`
  value** (#2313): a RegExp has no own keys, so `toMatchObject({ detail: /zzz/ })` matches
  any value and asserts nothing (22 such assertions hid in the scope-store suites). Write
  `expect.stringMatching(/zzz/)`. Only `toMatchObject` has the flaw — `toEqual`,
  `toHaveProperty` and `expect.objectContaining({ a: /re/ })` apply the pattern — so
  those are not refused (`tools/bare-regexp.mjs`, fixtures via `pnpm test:bare-regexp`).
  It also refuses a **version label cut from an id** (#2402): `version: \`1.0.${id.slice(-4)}\``.
  `vertical_versions` is unique on `(slug, version)` and the kernel's ulid re-draws its random
  half in every later millisecond, so a suffix collides with another version of the slug now and
  then — a red on `main` that no change caused. Write the label from the whole id,
  `1.0.${id.toLowerCase()}`. Scoped to `version:` values, so a slug or tag taking an id's tail is
  untouched (`tools/version-label.mjs`, fixtures via `pnpm test:version-label`).
  A pattern reached through a variable is out of its sight; write it inline.
- **Every node suite runs with a Durable Object's `LIKE`/`GLOB` pattern limit on** (#1655).
  A DO's SQLite refuses a pattern over **50 bytes** (`LIKE or GLOB pattern too complex`);
  node's allows 50 000, so a 92-byte `GLOB` passed every suite and failed every hosted
  `ticket0/wake-snoozed` call (#1646). `better-sqlite3` exposes no `sqlite3_limit`, so
  `tools/vitest/like-pattern-limit.cjs` overrides `like()`/`glob()` on each connection —
  `--require`d by the root `pnpm test` and by the CI test step through `NODE_OPTIONS`, which
  is why a bare `pnpm --filter … test` does **not** have it: run the suite as
  `NODE_OPTIONS="$(node tools/vitest/node-options.mjs)" pnpm --filter … test` to see what CI
  sees: it prints every preload in `tools/vitest`, so the command cannot fall one behind. A
  test whose oracle is a longer pattern lifts it on ONE connection with `liftLimit(db)` and
  says why. `pnpm lint:like-pattern` is the source half: a `LIKE`/`GLOB`
  literal over 50 bytes, or a `const` of three or more `[0-9]`-style classes over it, is
  refused — the run-time limit is what catches a pattern built from input.
- **The same preload chain judges ALL node adapter SQL against the DO's other limits** (#1786):
  `tools/vitest/sql-limits.cjs` runs the kernel's `assertWithinSqlLimits` on every statement
  the driver prepares or execs — platform-internal ones included, which `guardSqlLimits`
  (module `ctx.sql` only) never saw — so a 101-parameter `IN (?, …)` fails the node suite
  instead of a deployed scope (#1776). Wired beside the LIKE preload in the root `pnpm test`
  and CI's test step; it reads the kernel's built `dist`. No opt-out exists yet: add one, with the
  reason at its call, when a node-only path legitimately exceeds a limit.
- **An operation that declares a `permission` and never calls `ctx.check` fails every node
  suite** (#2387). Both scope hosts count each invocation's checks (a refused, caught or
  throwing check counts, and so does one made in a helper), and on zero they write a `warn`
  line through `ctx.log`. In production that line is all that happens. `tools/vitest/unchecked-operations.cjs`,
  wired with the two preloads above, makes the operation throw `UncheckedOperation` and roll
  back. Not held: derived handlers, `narrows` walks (an empty walk asks nothing, and is right
  to), and `undeclaredOperations` modules. An operation that deliberately checks nothing
  declares `narrows: { reason, checks: [], unchecked: true }`. `pnpm test:preloads` refuses a
  preload missing from the root `test`, CI's test step or `test:affected`.
- **`overrides:` in `pnpm-workspace.yaml` are checked at every severity** (#1601).
  Dependabot reads package.json ranges and the catalog blocks, never `overrides`, so a
  pin there has no updater. An override that only needs a version says `'catalog:'`
  (as `hono` does), so the version lives in the catalog Dependabot moves.
  `tools/override-advisories.mjs` (a step in `.github/workflows/audit.yml`, tests via
  `pnpm test:override-advisories`) judges every key at the version it resolves to in
  `pnpm-lock.yaml`, against the `pnpm audit --json` report: any advisory whose
  `vulnerable_versions` contains it fails; the rest of the tree keeps the critical-only
  gate. A consciously accepted advisory is a GHSA id in `pnpm.auditConfig.ignoreGhsas`,
  same as the critical gate. It also refuses a **stale** override: a newer release on its
  line (same major) out for more than 30 days, read with `pnpm view <name> time versions`
  (an unpublished version keeps its `time` entry, so only one still in `versions` counts). That
  one fails the weekly run, a push to main and a PR that changes what an override says
  (catalog entry included) or the accept file, and is only a warning on any other PR, a
  lockfile-only one included, so the calendar never reddens an unrelated PR. A
  consciously held version is an entry in `tools/override-advisories.accept.json`
  (package, version, reason, expiry); an expired entry fails like the pin it held. The
  same step asserts that `hono` and `better-sqlite3` (`ONE_VERSION` in the tool) each
  resolve to exactly one version — the guarantee the overrides used to give.
- `pnpm lint:permissions` — emit each vertical's `PERMISSIONS.md` (the permission-diff
  checkpoint below); CI runs it with `--check` and fails on drift
  It also refuses (exit 2) a role or entity grant shape that holds a key reserved to a
  system principal (`tools/reserved-keys.mts`, tests via `pnpm test:reserved-keys`). A key
  is reserved by its own declaration: `holder: 'system'` on the manifest's permission entry
  (`assistant:run` is), read off the loaded manifests, never a table in the tool. One module
  marking a key reserves it whatever another declaring it says, so a vertical cannot lift an
  engine's reservation by re-declaring the key. The system side is a schedule's or a peer's
  `permissions`, or a role declared `holder: 'system'` (K-55). §1 of `PERMISSIONS.md` marks
  each reserved key, so dropping a declaration shows in the reviewed diff. The rule is one
  function set in `@substrat-run/contracts` (`reservedKeysOf`, `reservedKeyOffences`), and
  three more places apply it (#2430): `buildPermissionRegistry`, so `substrat push` refuses
  before upload in this lint's words; the push boundary (`pushedPermissionRegistry` and
  `pushedOwnerGrantProblems`, read off the `holder` the registry rows now carry); and a scope
  host's doors (the kernel's `reservedRoleRefusal`, `reservedGrantRefusal` and
  `reservedShapeRefusal`, reading the modules the host REGISTERS and those its `permissions`
  lists). An owner grant (a module's `ownerGrants`, or `substrat.ownerGrants`) is judged as a
  person's. A person's doors (`assignScopeRoleBounded`, `changeScopeRoleBounded`, a membership
  add, `canAssign`) refuse any role carrying a reserved key; a raw grant (`HostAdmin.grant`,
  `grantToOrg`, `grantEntityShape`, `ctx.grant` whoever calls it) of one is refused, and so are a
  reconcile of declared shapes holding one and a connection grant of one (`grantToConnection`,
  `connectorGrantLocal`: a connection acts for the external provider holding its token, and
  `lint:connector-grants` refuses one in a connector's standing grants); `HostAdmin.assignRole` and `assignScopeRole` refuse
  a role mixing reserved and other keys and admit an all-reserved role, since a stored role does
  not record its holder. The diff a promote shows itemises a moved reservation and a moved role
  holder (`reservationChanges`, `roleChanges[].holder`), and marks a system-held role
  (`roleChanges[].systemHeld`). A role a host defines or seats itself is held too (#2447): `defineRole` and
  the role set a CP-less provision or restore projects refuse a person's role holding a reserved key (and a
  system-held role holding a person's key), the provisioning owner seat and the owner hand-over are person
  doors, and every person door refuses a role stored `holder: 'system'`. A module-less host counts the
  tenant's system-held roles' keys as reserved, and a key a host knows nothing about is admitted
  (deliberately: push judges the whole surface). Nothing already seated is revoked, and a directory
  fan-out is not re-judged. `pnpm lint:role-seat-paths` refuses a host path that seats or defines a role
  without asking (`tools/role-seat-paths.mjs`, fixtures via `pnpm test:role-seat-paths`). The
  reservation follows the vertical's `permissions.modules`, so that list has to be what the
  host registers: a host given the same `permissions` (`new SqliteScopeHost({ …, permissions })`,
  `defineScopeDO(MODULES, {}, { permissions })`) refuses a module it leaves out, and
  `pnpm lint:host-permissions` refuses a host construction that registers modules without it
  in any package declaring a surface.
- `pnpm lint:changelog` — the published weekly changelog (`apps/docs/changelog/`).
  With no flag it prints a week's raw material — every first-parent merge grouped by
  area, the commits that landed without a PR, and each package's version span
  (`--week 2026-w34` for a named week). With `--check`, CI asserts **completeness**:
  every merged PR inside an entry's declared `range` is named somewhere in its source
  (a commit that landed without a PR is reported as a note, not failed on). An entry
  states its week **twice, in opposite conventions**, and that is deliberate: frontmatter
  `range:` is half-open Monday-to-Monday (`2026-08-17..2026-08-24`, end excluded) because
  a git range wants it that way, while the H1 is prose and inclusive ("17–23 August 2026").
  They are supposed to differ by a day; `--check` derives one from the other and refuses if
  they part company, so nobody "fixes" the gap again (#988). `--check` also refuses on a
  **missing week**, which coverage-inside-a-range cannot see: the entries must form a
  contiguous run of **settled** weeks, a week being settled once the week after it has
  ended too. That exempts the newest complete week by construction, so the gate never
  argues with the parking rule below — the price is that an absent week is reported up to
  two weeks late, which is the only clock-dependent answer in the tool. The prose
  is written for a **platform user** — what changed for them, no PR references — so
  each entry accounts for its merges in a coverage-ledger HTML comment at the end.
  The prose is authored, not generated, and deliberately carries none of the three marks
  below — no producer could re-emit a digest. What rots invisibly is coverage, and
  that is what the gate holds. Written each Monday by the **Weekly changelog** Scape
  playbook (Substrat project) — the authoring rules live in its writing step, not in
  this repo — which opens a PR and never merges it. **Never merge an entry before its
  week has ended**: the gate reddens on the first later merge the entry does not name,
  and the Monday run's refresh is what turns it green again. Needs real history, so
  the CI checkout is `fetch-depth: 0` and the check refuses to run on a shallow clone.
- `pnpm lint:scaffold` — the scaffold checkpoint (#797): `npm create substrat` at the
  published version, `npm install` from the registry with no workspace links, then the
  three gates a scaffolded project ships with. `packages/create-substrat/template` is
  **not** a workspace member — deliberately, since its job is to prove an npm install
  works. Runs post-release and weekly (`.github/workflows/scaffold.yml`), never on a
  PR: between a merge that adds a surface and the release that publishes it, the
  template legitimately runs ahead of npm. `--from=local` checks this checkout's
  template instead of the published one.
- **The template is compiled on every PR too** (#878), against the **workspace** rather
  than the registry: `tools/template-sync.mjs` materializes it into
  `packages/template-check`, a member that owns the `workspace:*` links, and
  `pnpm -r typecheck`, `pnpm -r test` and `node tools/boundary-lint.mjs` all reach it
  with no new command to remember. On a **PR**, `typecheck` and `test` run only over the
  packages the diff changed plus everything that depends on them — pnpm's own
  `--filter="...[<base>]"`, decided by `tools/ci-scope.mjs` in `.github/workflows/ci.yml`;
  a change outside every package (`tools/`, the catalog) widens it back to everything,
  a lockfile change adds the importers it can be pinned to (or widens when it cannot),
  and a push to `main` selects everything, less each test unit that already passed with byte-identical
  inputs (`tools/ci-scope.mjs`, "Passed units": a hash of the git trees of the unit and everything it
  builds against, every file a widening change would name, and the runtime). The changesets `Version
  packages` PR, the last gate before a publish, and the nightly scheduled run always test everything and
  reuse no pass. The graph has to name every
  edge for that to hold, which is why `template-check` declares `create-substrat` as a
  devDependency: the edge is a file copy, not an import, and pnpm cannot see it otherwise.
  This is the gate that makes a **non-additive engine
  surface** red in its own PR: the template is a call site of every engine it imports,
  and it used to be the only one the compiler never saw — so #811's paged `listOrders`
  was merged, released, and reached `npm create substrat` failing all three of the
  gates a scaffold ships with. Registry-vs-workspace is the whole distinction: being
  ahead of npm is a pass here and a legitimate red there.
- `pnpm todo-demo dev` — run the Todo demo (issuer :8879 + API + web).
  Demo dev ports live in a private `887x`/`527x` block to stay clear of the Vite (5173) and
  Wrangler (8787) defaults; `PORT=… WEB_PORT=… ISSUER_PORT=…` overrides all three. That block
  is full — `8872`–`8878` are taken or retired (`8871`, `8872` and `8873` were the removed Callout, Handlebar and shop demos') and `8879` is the issuer — so `tock`
  sits just above it at `8880`/`5280`, and `notes` after it at `8881`, with the copy of Todo it is
  a plugin of on `8882` (`substrat serve --peer ../todo` serves both, each on its generated entry). Notes has
  no web app: its dev command runs Todo's own on `5278` against that copy,
  so it cannot run beside `pnpm todo-demo dev`. `start` is at `8883`, with no web app of its own: its
  pages are static assets its worker serves on the same port, so it has no Vite proxy either. The Vite
  proxy must set **`changeOrigin: false`, written out**: the API derives its OIDC
  `redirect_uri` from the forwarded Host header, and rewriting it sends the login callback
  to the wrong port. Writing nothing is not the same as writing `false` — Vite's string
  shorthand (`proxy: { '/api': 'http://…' }`) expands to `{ target, changeOrigin: true }`,
  so the object form is the only spelling that keeps Host (#1388, `pnpm lint:vite-proxy`).
  **That block is for demos only.** A project `npm create substrat` hands out is not a demo
  and gets no claim on it: the template's API default is `8891` (#983 — it used to be
  `8873`, the since-removed shop demo's, so a scaffold would not boot beside the demo it was read from). Its
  issuer default stays `8879` because that is `@substrat-run/dev-issuer`'s own default and
  the scaffold's `issuer` script passes no `--port` — the two numbers must agree.
- **Every demo vertical has no dev auth branch.** Their `… dev` scripts
  start `packages/dev-issuer` — a real OIDC provider whose only shortcut is that
  `/authorize` lists names instead of asking for a password — so the local login IS the
  production round-trip and changing issuer is a change of `OIDC_ISSUER`. Each vertical's
  cast lives in its own `src/personas.ts`, read both by the issuer and by its seed, which
  links each `sub` to a principal in the identity directory. Impersonation for scripts is
  `POST {issuer}/dev/token {sub}` — in the issuer, never in the vertical. The Vite proxy in
  front of a demo must set **`changeOrigin: false`, written out**: the API derives its OIDC
  `redirect_uri` from the forwarded Host header, and rewriting it sends the callback to the
  wrong port. The shorthand does not mean what it looks like — `proxy: { '/api': 'http://…' }`
  expands to `{ target, changeOrigin: true }`, which is why nine demo configs had this bug
  while the rule read as "leave it alone" (#1388). `pnpm lint:vite-proxy` now refuses it.
  `ALLOW_DEV_NODE` still exists in the workers and is a different thing — it addresses an
  un-routed local instance and authenticates nobody.
- **Every demo vertical is OIDC-only** (`docs/architecture/oidc-only-demos.md`):
  they run no credential store — login/sign-up/password/reset live at the OIDC issuer, and
  the vertical only maps the authenticated `sub` → a scope principal (owner-claim + invites
  in the per-tenant `IdentityDO`). `demos/auth-server` is the full Better Auth issuer for
  exercising real accounts, and is now the ONLY workspace member that runs Better Auth at
  all. No vertical carries `ALLOW_DEV_HEADER` or an `x-principal` seam any more.
- One vitest scenario per demo vertical: `pnpm --filter @substrat-run/demo-todo test`
- `pnpm --filter @substrat-run/docs cf:deploy` — build + ship the docs site to
  [substrat.net](https://substrat.net) (Cloudflare Pages). Every **platform** workspace that
  ships to Cloudflare directly uses the `cf:deploy` script name — router, control-plane,
  dashboard, builder, vertical-egress, docs — chosen over `deploy` so `pnpm cf:deploy` never
  collides with pnpm's built-in `deploy` command. A **vertical** does not: it reaches
  production through `substrat push`, which is the whole point of the dispatch namespace.
  Manyfold and ticket0 are pushed.

## Writing tests: lean and fast

One test per distinct failing scenario. A positive twin is owed only where it proves something
its refusal does not; a case that restates another's assertion is a merge, table-driven where
that reads better. Beyond the shape `pnpm lint:tests` refuses (above), these are held by review:

- **No real wait for a platform constant.** Code that waits `X_MS` takes `X` as a host option
  with the production default; the test injects a small value, keeps the ratios, and one test
  asserts the default. A 3 s settle repeated across ~45 tests was minutes of every CI run.
- **Never fill a production-size page through the public API.** Make the page or cap an option, or
  plant the rows in one SQL batch, and assert the boundary rather than the production N.
- **Twins share the subject's fixture** when the initial state allows it; one that rebuilds the
  same world is a merge. A twin that needs a different world keeps its own.
- **Budget for a new test: a node test under 1 s, a workerd test under 2 s, and under half its timeout on main.**
  Over that, say why in a comment and set an explicit timeout of at least 3× its CI duration.
  A test at 80 % of its timeout is the next flake; raising a timeout after main went red is not a fix.
- **Keep files small.** A new workerd test file joins a CI part, never an 8000-line file; a file
  over ~300 s of CI time is split, and one over ~120 s needs a reason in the PR.
- **Cost measurements are opt-in probes** (`__PROBE_*__`), never part of the gate.
- **New vitest configs do not set `retry:`** (`apps/control-plane` has one, a known exception).
  Absorb a named transient at its call site; a retried flake is a hidden red.
- **No reading state another `it` left behind.** Workerd suites carry state across `it` blocks, so
  one timeout cascades into unrelated failures; shared setup belongs in `beforeAll`, which fails as setup.
- **No test for a hypothetical problem, and no code written only to be tested.**

## The three-layer rule (never violated)

1. **Kernel owns no domain entities.** It provides `OperationContext` (`ctx.sql`,
   `ctx.emit`, `ctx.check`, `ctx.link`, `ctx.grant`/`ctx.revoke`), scope provisioning,
   roles/grants, migrations. **User-initiated sharing is `ctx.grant(principal, perm,
   entityRef)` and `ctx.revoke(principal, perm, entityRef)`** — entity-required and
   delegating (the caller's own decision on that entity is re-checked), transactional with
   the operation. Neither alternative is this: a `ctx.link` edge can be moved
   (`ctx.relink`, #1864) but never removed, so it is not a revoke, and org membership is
   revocable but coarse — a whole org, not one record. Never mint an org per domain row to get a revoke (#798);
   `demos/todo/src/module.ts` is the two-line reference.
2. **Engines own invariants**: state machines that can't skip states, append-only
   entries, immutable-after-export, every mutation emits an event, every operation
   checks a permission. Engines never import other engines (**star topology**) —
   they cooperate via fat event payloads and opaque `EntityRef`s only.
3. **Verticals own vocabulary, pricing, screens, roles.** A vertical composes engine
   **in-scope functions** (plain exports like `createWorkOrder(ctx, …)`) inside its own
   operations — same transaction — and does the permission check itself. If a vertical
   needs to fork an engine, the engine drew its line wrong.

## Module code rules (mechanically linted)

Module code = everything reachable from a `ModuleRegistration` (operations, consumers).

- Data access is `ctx.sql` **only** — never import `better-sqlite3`, adapters, `node:*`,
  or `cloudflare:workers` in module code. Harness code (`seed.ts`, `server.ts`, tests) is
  exempt. `cloudflare:workers` exports an ambient `env`: one import gives module code every
  binding and secret the script declares, including its own `SCOPE` DO namespace — which
  reaches another scope's data, where `ctx.sql` cannot. Capabilities come from `ctx`.
- No `fetch`/network in module code; connectors handle the outside world. A connector is
  host code and **answers for itself**: a registration in
  `apps/control-plane/src/connectors.ts` carries a **probe** — `probeCandidate` for a
  credential not stored yet, `probe` for the one a live connection holds — reading the
  cheapest authenticated call that *names the account*, because "does this token see the
  customer I meant" is the question, not "does it parse". Not optional: `verify` answers
  `501` without one, which the tenant pressing **Test connection** reads as the provider
  being down (#1326, planima). A provider with genuinely nothing to probe returns a probe
  saying so rather than leaving the route to 501. The type refuses a registration without
  one and `pnpm lint:connector-grants` refuses a door with no registration behind it.
- Never write to `_substrat_*` tables (reads for projections like timelines are fine —
  writes forge the spine). This one is a **mechanism**, not only a lint rule (#954):
  `ctx.sql` itself refuses a write whose target is a `_substrat_*` table, on both
  adapters, so the rule holds on the hosted push path too — where boundary-lint never
  runs. Only the write's target is judged, so `INSERT INTO my_timeline SELECT … FROM
  _substrat_outbox` still works. The allowed read has a **helper, and it is the one to
  use**: `readTimeline` / `readHistory` from `@substrat-run/kernel` take an `EntityRef`,
  page like an HTTP list read, and decode the envelope. `readHistory` adds the payload,
  the K-34 authorization chain, the K-42 impersonation stamp, the PII class, the emitting
  `operation` (the `invoke()` string, #1243) and the `version` the emitting code was
  deployed as (#1253) — and on all but the PII class a `null` is a *fact* (the payload was
  erased, the row predates authorization recording, nobody was impersonating, a consumer
  emitted it or the row predates the column, no version identity was present), which a
  hand-rolled `SELECT` reads as missing data instead. `version` lives on the outbox column
  only, never the envelope, so `readHistory` is the one sanctioned join from an event to
  its push. The scope-wide counterparts are `readScopeTimeline` / `readScopeHistory`
  (#1582): everything since a watermark (the last applied event `id` — not `nextCursor`,
  which is null once caught up), each entry carrying its `entity`, decoded the same way —
  so a projection or an offline mirror never hand-rolls the outbox walk either. None of
  them checks a permission; the caller does, first, as always — and in front of a
  scope-wide walk that check must itself be scope-wide.
- **Archive and trash are declared, never hand-rolled** (#119, K-45). An entity that may be
  filed away or binned declares `archive: { permission }` / `trash: { permission }` in its
  model — each its own key — and the kernel adds `_substrat_archived_at` /
  `_substrat_trashed_at` to its table, leaves archived and binned rows out of `ctx.page` and
  `ctx.search`, and moves them only through `ctx.archive`/`ctx.trash`/`ctx.restore`, which
  check the declared key and emit the event. `ctx.sql` refuses a write naming any
  `_substrat_*` **column**, as it does a `_substrat_*` table. The **host** refuses an operation
  addressed by `permission: { entity, idFrom }` on a trashed entity (`not_found`, after the
  declared key, so a caller without it cannot probe the bin) unless it declares
  `trashed: 'admits'` or `'purges'`, reading each operation's target off the declarations
  `operationInputsOf(ops)` hands it — a module with a trashable entity that binds an undeclared
  operation does not register. An operation whose check
  is `resolved` still asks `ctx.entityState(ref)` itself, and `lint:model` warns about each.
  `ctx.link` refuses a trashed parent. `trash: { permission, purgeAfterDays }` derives a purge
  schedule (`schedules: purgeSchedulesOf(ops, entities)`) running the entity's
  `trashed: 'purges'` operation as the system principal, whose key is withheld from every other
  call. The moves and the bin are **derived** handlers (`derive: 'archive'|'unarchive'|'trash'|
  'restore'|'trashed'`, output `entityStateOutput`), so a vertical writes none of them. Not erasure
  (#37) and not tenant deletion (#36) — the events stay. `demos/todo` is the reference;
  `apps/docs/concepts/archive-and-trash.md` explains it.
- Every operation's first line: `assertAllowed(await ctx.check(PERM))`; per-entity
  checks (`ctx.check(perm, entityRef)`) for portal-style walks.
- Every mutation emits a **fat** event (consumer must never need a cross-module read);
  payload validated by the consumer's own Zod parse, never the producer's types.
- Migrations are append-only ordered `SqlMigration[]`; never edit a shipped version.
- Another module's tables are **private** — never reference them in SQL (decision 28).
  Engine data is reached through the engine's exported in-scope functions; the stable
  surface is entity ids, `EntityRef`s, and event payloads. A vertical needing extra data
  on an engine entity adds its **own side table keyed by the engine's id** — never a
  column upstream. One-time extraction handoffs use an explicit
  `boundary-lint-allow R5` … `boundary-lint-end R5` comment block (reviewable escape hatch).
- An engine is composed **by call** or **by event**, and that decides its shape.
  - **By call** (workorder, protocol, booking, notifications): operations are thin — the permission
    check + one exported in-scope function. All logic lives in composable exports, so a
    vertical wraps it inside its own transaction and extends by composition, never forks.
  - **By event** (invoicing): the vertical *emits*, the engine consumes, and the vertical
    reads the result back through the engine's own operations or by consuming its events
    (side table keyed by the engine's id, per decision 28). There are deliberately **no
    in-scope exports** — the engine is the only writer of its rows, which is what keeps
    invariants like immutable-after-export safe from a half-finished caller.
  Which mode an engine is, is a fact about its exports; state it in the engine's header
  so an absence reads as intent rather than an omission. That is **mechanical** now
  (#976): `pnpm lint:model` reads every engine's `src/index.ts` header and refuses one
  that states neither `composed **by call**` nor `composed **by event**`, or both. It
  was prose until then, and all seven engines agreeing was a fact about those seven
  rather than a gate — the eighth could have said nothing and stayed green. What the
  gate does NOT judge is which mode is the *right* one: that would mean importing every
  engine into the tool, so the header is held to being present and unambiguous, and a
  reviewer still reads it against the exports.
- **Catching an engine error requires `ctx.atomic`** (#770, `docs/architecture/sub-transactions.md`).
  An engine call composed inside your transaction has no boundary of its own, so a bare
  `catch` leaves you holding its partial writes — the rows its invariants were protecting —
  and commits them. Wrap it instead:

  ```ts
  try {
    await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
  } catch {
    // the engine's rows, events, links, grants and platform intents are all gone;
    // your own writes survive, and it still commits once
  }
  ```

  A succeeded `atomic` is still **provisional**: if the operation later throws, its writes
  go too. Sub-transactions nest but must not interleave — starting two concurrently throws.
  Outside `ctx.atomic`, catching an engine error stays forbidden, and boundary-lint **R7**
  rejects it (#786) — so this is a mechanism, not a convention. `try`/`finally` with no
  `catch` is fine, and so is a catch that always rethrows (`catch (e) { log(e); throw e }`):
  the operation still fails and the whole transaction rolls back. R7 has **no**
  `boundary-lint-allow` hatch — there is no legitimate reason to swallow an engine error
  unprotected.
- Engine surfaces evolve **additively only**: new operation inputs are optional with
  behavior-preserving defaults; emitted event payload fields are frozen once shipped —
  rename/remove/retype means a `schemaVersion` bump; permission keys are never renamed.
  A bump is a **replace, and dual-emit is not an available option** — K-39, amending D-28.
  Consumer dispatch selects on event *type* alone (`WHERE o.type = ?`, and the
  `schemaVersion` a manifest's `consumes` entry carries is discarded at registration), so
  emitting v1 and v2 side by side delivers **both** to the same consumer: for
  `invoicing.underlag-exported`, whose consumer is by design an accounting connector, a
  double invoice in production, silently. A replace fails loudly instead — a v1 consumer's
  strict parse rejects v2 and the event dead-letters, where somebody sees it — so no plan
  should promise a deprecation window that nothing can deliver. `engines/invoicing` is the
  precedent (`src/index.ts`, and `test/underlag.test.ts` pins it at exactly one emission).
  Routable dual-emit wants `(type, schemaVersion)` in the dispatch predicate plus a version
  dimension on the consumer registry: that is #128, postponed rather than abandoned.
  That rule now has a **runtime half** (#771): a value crossing the engine seam is
  `.parse`d by the schema the engine publishes, on the way OUT as well as in, and a read
  names its columns rather than `SELECT *` — which pins the published shape to whatever
  the physical table currently holds. Without it, a vertical compiled against 0.3 and
  running against 0.4 reads a field that moved and gets *wrong data on a screen*, never a
  throw. Parse **always**, including bulk reads: dev-only validation is absent exactly
  where the version skew lives. The two helpers — `returns(schema, surface, value)` and
  `columnsOf(schema)` — are in `@substrat-run/contracts`, and an engine binds them to
  its own name in one line (`engineSeam('engine-workorder')`, #970); `engines/workorder`
  is the reference conversion, and every other engine — booking, protocol, absence,
  invites, invoicing, metering — is converted the same way, each with a
  `test/seam.test.ts` that moves its tables under it and asserts a throw rather than
  wrong data. The `SELECT *` half of that is now **mechanical**: boundary-lint **R8**
  fires on a star read (`SELECT *`, `SELECT DISTINCT *`, `SELECT t.*`) anywhere in an
  engine's module code, with the same reviewable `boundary-lint-allow R8` …
  `boundary-lint-end R8` hatch R5 and R6 carry — for a maintenance read whose row never
  leaves the engine. Going out through `returns()` is still convention: proving a
  row-returning export is parsed needs the type checker the linter deliberately does
  not carry, so a new engine is expected to do that half itself.
- IDs come from `ulid()`; money/decimals are strings via `@substrat-run/contracts`
  helpers (`moneyOf`, `mulMoney`, `addDecimal`, `compareDecimal`) — never floats.
- **Time comes from `ctx.now()`** — module code has no other clock, and `new Date()` /
  `Date.now()` are boundary-lint **R6** violations (the same class of ban as `node:*`).
  It is stable for the whole invocation, so rows and the events announcing them agree
  about when. Timestamps are stored as **ISO 8601 text**, never epoch integers. The
  **pure** host takes a `clock` — since #1160 it is what that host judges elapsed time
  against, not only what `ctx.now()` reads — so a scenario asserts elapsed time with
  `manualClock`/`frozenClock` instead of sleeping or shrinking the window to zero. The
  **Durable-Object** host takes none (`clock?: never`, #956): the reads that matter happen
  inside the ScopeDO workerd constructs, which a host option cannot reach, so an expiry
  *transition* is held to the contract on SQLite only — `grantExpiryContractSuite` and
  `facetRecencyContractSuite` (#1234: a facet bucket's `lastSeen` is its *latest* event,
  which the wall clock cannot tell from its first) are the two suites the two adapters do
  not share, for that one reason. Code that must read the *real* clock — a JWT
  whose `exp` a remote server judges — opts out with a reviewable
  `boundary-lint-allow R6` … `boundary-lint-end R6` block.
- Web-standard APIs always, node-only imports never: hashing/crypto is
  `globalThis.crypto` (Web Crypto — same API in Node, Workers, browsers), encoding is
  `TextEncoder`/`TextDecoder`, URLs are `URL`. Never hand-roll a hash to dodge an
  import ban. (Harness code may use `node:fs` etc. for genuinely node-only needs.)
- Parse, don't trust: operation inputs go through Zod schemas at the boundary — and the
  **host** is what applies them. A module binds its handlers with `...operationsFor(ops)({
  … })`, which hands the host the handler map AND the schemas (`operationInputsOf(ops)`),
  the concurrency and the idempotency opt-outs of the same declaration, so every
  invocation is parsed before the guards and the handler, on every path in (HTTP, test,
  seed, schedule). Handlers do not hand-parse; a declared input that nobody parses is no
  longer possible rather than merely discouraged, and "possible" is carried by a **type**
  (#1835): `ModuleRegistration.operations` is a `BoundOperations` — the handlers and their
  derived maps in one value, with no separate `operationInputs` field to forget — which
  only the binder produces, so a hand-written map does not compile, and the binder refuses
  a missing, extra, mistyped or cast handler at the exact entry. A module with no declared
  surface (the dashboard, a test fixture) says so with `undeclaredOperations(reason,
  handlers)` — `testOperations` in contract-tests for fixtures, which is also the one test
  seam that may hand the host raw derived maps (through `@substrat-run/kernel/testing`).
  The brand is an ES-private field, so a spread or a copy with one map swapped is not a
  `BoundOperations` either, and both adapters refuse one at registration. The spellings no
  type can see — a cast of the WHOLE map, of one entry handed to a binder, or to
  `BoundOperations` anywhere — are boundary-lint **R11**, with the reviewable
  `boundary-lint-allow R11` … `boundary-lint-end R11` hatch; R2 refuses module code
  importing the test seams (`@substrat-run/kernel/testing`, `contract-tests`,
  `engine-test-kit`). It used to be prose plus a text rule (`lint:module-inputs`,
  #953/#959), and the optional field let nine modules — both reference demos and the
  scaffold among them — parse nothing while everything stayed green.

## Two human checkpoints (agents never self-approve)

1. **Migration diff** — new/changed `SqlMigration[]` presented for review before merge.
2. **Permission diff** — new permission keys and role definitions presented as a readable
   table (key → description → which roles hold it). This one has a **mechanical home**:
   each vertical exports `MODULES` + `ROLES` from its seed, and `pnpm lint:permissions`
   renders `demos/*/PERMISSIONS.md` from those same objects. The file is checked in and CI
   re-emits with `--check`, so a widened role cannot merge without appearing in the PR diff.
   Entity-narrowed **grants** are per-principal and ULID-keyed, so only their declared
   *shapes* (`ENTITY_GRANTS`) are in the artifact — the grants themselves are a runtime
   console concern (control-plane.md §4.5).

Both are still a *human* reading a diff. CI going red is what makes the reading unskippable;
it is not itself the approval.

Everything else the platform pushes back on mechanically: the typed SDK rejects invalid
states at compile time, `tools/boundary-lint.mjs` blocks raw access, contract tests and
the demo scenarios fail fast.

## Generated files carry three marks, or they are not generated

A file derived from something else in the repo is worth nothing if a reader cannot tell
it apart from one a person maintains — and worth less than nothing if it *says* it is
generated while nothing re-emits it. So a generated file has all three of:

1. **The `.generated.ts` suffix** (or, for a document, a `<!-- GENERATED … -->` first
   line). The filename is the signal a reviewer reads in a PR diff without opening it.
   On a page with VitePress frontmatter the marker goes **directly after** the closing
   `---`, not above it: frontmatter must be the first thing in the file, and a marker
   pushed above it stops being frontmatter and starts being rendered prose.
2. **A header naming the producer and the source** — `GENERATED by tools/client-emit.mts
   from spec/model.ts — do not edit by hand.`
3. **A `--check` re-emit in CI.** This is the only one that enforces anything. "Do not
   edit" is a request; the gate is what makes it true. `src/migrations.generated.ts` had
   the comment for a year and no gate, so a hand-edit to shipped SQL passed every check
   in the repo.

The re-emit gates today: `lint:permissions`, `lint:model`, `lint:api`, `lint:asyncapi` (`tools/asyncapi-emit.mts`, #3488: each vertical's `asyncapi.json`, the events its registered modules send and receive, each payload's JSON Schema from the sending operation's `emits` (#3651) or, for an event emitted from code, the module's `emittedPayloads` (#3367), and the delivery policy each travels under — the sender's ordering key, time to live and repeat-safe, the platform's receiver defaults), `lint:client`,
`lint:entry` (`tools/entry-emit.mts`, #3378: a vertical's `runtimeNeeds.entry`, emitted by model-emit's
`renderEntry` from its declared operations and provision module; every deployed demo and the scaffold
template, whose declaration `packageJson()` in `create-substrat/project-files.js` carries, so the tool loads
it from `packages/template-check`, `docs/architecture/generated-entry.md`),
`lint:conformance`, `lint:migrations`, `lint:migration-ledger` (`tools/migration-ledger.mts`, #2365:
each package's `MIGRATIONS.md`, the digest of every migration its own modules author as the
kernel's `migrationSteps` computes it; its `--base <ref>` half refuses a row the base branch
shipped that is now changed, missing or renumbered, since a scope that applied it fails closed on
the edit at its next migration pass, #2066, and a new one placed or numbered before what the base
shipped, which an existing scope would run out of order), plus `lint:decisions`, `lint:playbook`, `lint:docs`,
`lint:llms`, `lint:agent-rules`, `lint:problem-codes` (`tools/problem-codes-emit.mts`, #113: one page per
problem code at `apps/docs/errors/`, served at the `type` URI each problem document carries; the facts
read from contracts' `errors.ts`, the prose keyed by code in the emitter, which refuses a code it has
none for; fixtures via `pnpm test:problem-codes`), `lint:launch`, `lint:plugin`, `lint:pins`, `lint:review-checklist`
(the hosted review runner's rules module, #2365),
`lint:platform-entry` (`tools/platform-entry-emit.mts`: the entry module the uploader puts
in front of every vertical's bundle, #1893, bundled from vertical-host's `withInvocationLog` —
and the scope sweeper it supplies beside it to a vertical that declares schedules and exports
none, #1902, bundled from adapter-cloudflare's `defineScopeSweeperDO`),
`lint:auth-schema`, `lint:lake-schema` (`tools/lake-schema-emit.mjs`: the Tier-2 stream
schemas, derived from the outbox DDL the same way `lint:spine-ddl` reads it, from the directory
outbox's, and (#3472) from the broker's `broker_delivery_events` as the kernel's built
`migrateBrokerStore` creates it, so it needs the build; plus that last schema's identity, which
control-plane-api's `broker-delivery-stream.generated.ts` carries and `BROKER_DELIVERY_LAKE_STREAM`
must name before the uploader binds the stream), `lint:mtls-wasm`
(`tools/mtls-wasm-emit.mjs`: the social relay's TLS module, rustls compiled to WebAssembly from
`apps/social-relay/mtls-wasm/` inside a digest-pinned image as linux/amd64. A `.wasm` is the one
artifact a reviewer cannot read, so CI's `mtls-wasm` job rebuilds it and refuses one differing
byte; it runs only when the crate, the module or the emitter changed, and on every push to main.
Needs Docker, which `pnpm build` does not, so a checkout without it still builds).

A gate must be the thing that **refuses**, and it must be the only thing that touches the
file. `demos/auth-server`'s schema had marks 1 and 2, and its `--check` lived inside a
vitest case while a `pretypecheck` hook re-emitted the same files on the way past — so a
hand edit was overwritten instead of caught, and the diff a reviewer would have read never
appeared (#987). A `pre*` hook that regenerates a gated artifact cancels its own gate;
emit on demand, and let CI be the one that says no.

CI runs more than those. The checks that emit nothing and simply refuse — the ones that
turn a rule in this file into a red build — are `lint:boundaries` (`node
tools/boundary-lint.mjs`), `lint:cycles` (`tools/workspace-cycles.mjs`),
`lint:lockfile` (`tools/lockfile-scratch.mjs`: the committed `pnpm-lock.yaml` names no
`.builder/projects/*` scratch project. Those are gitignored studio projects and
deliberate workspace members, so every `pnpm install` run while one exists writes it in
as an importer — under whatever name the person building it typed — and the lockfile is
committed and public. Four reached main unnoticed (#769): nothing downstream complains,
because `--frozen-lockfile` does NOT fail on an importer whose directory is absent, so
CI installed cleanly and stayed green. `.githooks/pre-commit` refuses the same thing
locally and stays — it catches it while the fix is still `git restore` — but it cannot be
the only answer: it is bypassable with `--no-verify`, absent on a checkout that never ran
the `prepare` script (which no-ops under CI), and it reads the staged DIFF, so a commit
removing ONE scratch importer and leaving a second adds no offending line and passes. The
gate reads the FILE. In a local checkout that means the working tree, so a studio project
you have open goes red here before you have committed anything — expected, and the message
says so), `lint:deps`
(`tools/declared-deps.mjs`: an import whose package the graph does not declare, and, for
`@substrat-run/cli` and `@substrat-run/control-plane-client` — the two Apache-2.0 packages a
builder's tooling installs — a licence off an explicit permissive ALLOWLIST (SPDX expressions
parsed by a grammar-checking parser, a malformed one refused; MPL, EPL, CDDL, UNLICENSED and anything unnamed are refused) anywhere in the runtime
closure (`dependencies`, peer, optional; workspace and registry; every resolved instance),
and an import in what they SHIP — the emitted `dist` JS and types, plus the `src/` imports that survive compilation — of a dependency declared only for development. An AGPL dependency would
leave their tarballs saying Apache-2.0 while `npm install` pulled the server in beside them,
#971),
`lint:generated-marks` (`tools/generated-marks.mjs`: marks 1 and 2 of the three above,
in both directions — a file that SAYS it is generated carries the `.generated` suffix
(a document may carry the `<!-- GENERATED … -->` marker instead), and a file NAMED
`*.generated.*` names its producer. Mark 2 is held in full on every file that declares:
the header reads `GENERATED by <tool> from <source>`, and "by" alone is refused, because
the source is the file a reader needs to edit instead. A `*.generated.json` cannot carry
the header, so it is allowlisted in the tool beside its producer (`COMMENTLESS`) and
refused otherwise. The files allowed to *contain* the header without being generated —
the emitters — are named one by one; a directory-wide exemption once covered an emitted
file with no suffix, the exact case #987 reported. Mark 3 is deliberately NOT inferred:
whether a gate exists is a fact about `package.json`, and guessing it from a filename is
the same guess this gate exists to stop. The rule was prose until #987 found six files
short of a mark, including `packages/psl/src/data.ts`, which carried a producer header
and no suffix for a year while this file asserted it had both),
`lint:spine-ddl` (`tools/spine-ddl-drift.mjs`: the `_substrat_*` spine is built
independently by each adapter, and the copies have nothing keeping them in step — it
executes each side's DDL *plus* the columns it ALTERs in afterwards and compares the
schemas a query would actually meet — columns, indexes, foreign keys and triggers — so only a real
divergence between what self-host runs and what production runs is red, #969. It compared
columns ALONE until #969's own review, which meant a one-sided `CREATE INDEX` or `UNIQUE`
passed green: the worst-behaved drift this gate exists for, since the query is correct on
both sides and only plans a scan in production. Triggers joined the comparison with the
first spine triggers (#1575's attachment text index keeps itself in step with them). Two
things it still does not judge — a table on one side only is a note, because the adapters
genuinely partition the spine, and CHECK constraints are not compared at all, which is
affordable only because the spine has none), `lint:bound-fetch` (`tools/bound-fetch.mjs`: the
runtime's `fetch` is handed on as **`globalFetch` from `@substrat-run/kernel`** — the one
place the `FetchLike` cast lives — never as the bare global, in any spelling. workerd
throws `Illegal invocation` when a connector calls the bare global as `input.fetch(…)`,
and neither Node nor the workers vitest pool does, so no suite can catch it; the Fortnox
consent callback shipped green and failed every hosted round that way, #1291. It also refuses
`redirect: 'error'` in Worker source, which workerd throws on before sending and a fake `fetch` accepts:
use `'manual'` and refuse the redirect by its status),
`lint:alarm-info` (`tools/alarm-info.mjs`, fixtures via `pnpm test:alarm-info`: an `alarm` method, or the
private `#alarm` a handler hands its body to, that hands the wake on, by `super.alarm(…)` or by forwarding
`'alarm'` to an inner object, takes the `AlarmInvocationInfo` and passes it. The kernel's `runAlarm` sets a
handler's next alarm after the time the running one is for, and a handler handed no info is judged against
now alone. An `alarm` that forwards nothing is its own handler and is not judged; a reasoned exception is
`alarm-info-allow: <reason>` on the line above the method or the call),
`lint:vite-proxy` (`tools/vite-proxy-host.mjs`: a demo's dev proxy passes Host through, in
the object form with `changeOrigin: false` written out — the string shorthand expands to
`changeOrigin: true`, and the API builds its OIDC `redirect_uri` from the Host it is handed,
so the shorthand puts the login callback on the API's port. Nine of eleven demo configs
carried it and every suite stayed green, because a scenario drives the module and never
reaches `server.ts`, #1388. A whole file opts out with `vite-proxy-allow: <reason>` —
`demos/auth-server` does, taking its origin from `PORT` instead),
`lint:peer-floor` (`tools/peer-floor.mjs`, tests via `pnpm test:peer-floor`: every package under
`engines/` and `connectors/` takes `@substrat-run/kernel` and `@substrat-run/contracts` as **peers**
in the shape `>=X.Y.Z <1.0.0`, with a `workspace:*` devDependency, never as a regular dependency —
the vertical owns the one kernel, and a kernel minor no longer republishes every engine. The floor is
installed from npm and each package's `src` typechecked against it, because the workspace only ever
proves HEAD. A package that starts using newer kernel surface raises its floor to a published version.
`docs/architecture/dependency-policy.md` §1 says why),
`lint:workspace-cli` (`tools/workspace-cli.mjs`, fixtures via `pnpm test:workspace-cli`: a workflow
in this repo runs the CLI built from its checkout, `node packages/cli/dist/cli.js`, never a registry
`@substrat-run/cli` or `@substrat-run/boundary-lint`. `substrat push` gates on the layer rules its
bundled boundary-lint carries, so a registry CLI judges main by the last release's rules while
`lint:boundaries` judges it by main's: #3274 added a harness entry, passed CI, and the auth-server
deploy's push refused the same file. A line that must read the registry says why with
`# workspace-cli-allow: <reason>`),
`lint:invocation-log` (`tools/invocation-log.mjs`: a **deployable** vertical — one that
declares `substrat.slug` and ships a `src/worker.ts`, plus the scaffold template — mounts
`app.use('*', invocationLog({ routerSecret: … }))` as the **first** registration on its
Hono app, or it has no tenant-facing logs. Observability is keyed on the worker script,
which serves every tenant that installed the vertical, and a trace does not cross the
dispatch hop, so the router cannot stamp the tenant onto a vertical's log lines the way it
does its metrics; the vertical writes the line itself. Order is the property checked, not
presence: Hono composes handlers in registration order, so a mount below some routes logs
part of the surface and is silent for the rest, which reads as no traffic. A call handed
the app (`door.mount(app)`) counts as a registration, since it can add routes (#3526). A bare
`invocationLog()` with no `routerSecret` is refused too — it mounts, verifies nothing and
writes nothing, which from the outside is the same empty view. Same shape as
`lint:vite-proxy`, for the same reason: no scenario suite drives the mounted app, #1418.
Local-only demos with a `server.ts` harness and no worker entry are out of scope, since
no router fronts them and no request carries an asserted tenant),
`lint:host-permissions` (`tools/host-permissions.mjs`: in a package that declares
`substrat.permissions`, and the scaffold template, every `new SqliteScopeHost`/`new
CloudflareScopeHost` in a file that registers modules, and every `defineScopeDO` over a
non-empty module list, passes `permissions` in its options literal, so the host refuses a
module the surface push reads leaves out, #2430. Tests are out of scope; a file that cannot
pass it says why with `host-permissions-allow: <reason>`),
`lint:like-pattern` (`tools/like-pattern-length.mjs`: a `LIKE`/`GLOB` pattern written into
source is at most 50 bytes, the limit a Durable Object enforces and node does not, #1655),
`lint:cold-app-build` (`tools/cold-app-build.mts`, CI's `cold-app-build` corner job: every workspace
vertical declaring `runtimeNeeds.build`, built as the platform builder builds it — its dependency build
(`apps/builder/src/workspace-build.ts`, imported, so the two cannot part), then the declared build in its
directory — from a cold tree, one vertical at a time. Every other job builds the whole workspace first, so
an app reading a package's `dist` the builder never built passed them all and failed only when pushed
(demos/todo's app and `@substrat-run/elements`). Refuses a tree that already holds a built `dist`: run it
locally in a fresh worktree after `pnpm install --frozen-lockfile`),
`lint:fixture-entries` (`tools/fixture-entries.mjs`, CI's `fixture-entries` corner job: mark 3 for the
`src/worker.generated.ts` of each fixture under `examples/` that declares `substrat.entry`. `lint:entry`
does not judge those, since this checkout's emitter is ahead of the releases they pin, so each is copied
outside the workspace, installed from its own lockfile and held by its own `substrat entry --check`. It runs on a
PR that touches them and in the nightly run, not on a push to main, because it needs npm),
`lint:worker-node-imports` (`tools/worker-node-imports.mjs`: a worker deployed without
`nodejs_compat` — the dashboard, the router, the scaffold — statically or dynamically imports no node builtin
its flags do not give it, and `nodejs_als` gives `node:async_hooks` alone. workerd refuses to start such a bundle, and no node suite can see it; a shared
package growing a `node:async_hooks` import would fail every flagless deploy at once, #2245. The
platform entry in front of a pushed vertical is the exception the uploader answers for itself, by
adding `nodejs_als`),
`lint:worker-entry-exports` (`tools/worker-entry-exports.mjs`, fixtures via `pnpm test:worker-entry-exports`:
a worker's entry module exports only functions and classes, besides its default handler. Local workerd reads
every export of an entry as an entrypoint, so one exported constant stops `wrangler dev`, while a deploy
accepts the bundle and no suite runs a module as an entry. It imports each bundled entry inside workerd and
reads what every export is. Declare a value another module needs outside the entry
(`apps/control-plane/src/constants.ts`), #3495),
`lint:worker-startup` (`tools/worker-startup.mjs`: the dashboard's, the control plane's and the router's bundles, as
`wrangler deploy` and `substrat push` build them, imported in Node, and the heap each module scope
leaves allocated held to a budget. Cloudflare refuses a Worker whose startup takes too much CPU
(validation 10021), nothing else runs a bundle that way, and CPU time is not steady enough in CI to
gate on, so the heap stands in for it: building schemas is most of a startup, and the collector's
share grows with what they allocate. Release 0.262's uploads of the dashboard and the (since removed)
meridian demo were refused at 84 and 77 MB, and the control plane's TEST deploy after it at 96 MB; zod
4.6 brought them to 36, 47 and 44 MB. A worker grown near the limit joins its `WORKERS` table. A row with
`scriptBudgetMB` also holds the script's own text, which workerd keeps for the isolate's life and
Node 24's heap does not count: the control plane's deploys minified, and one character above U+00FF
doubles what it takes, so write `\uXXXX` in a regular expression there (#4442). The control plane's budgets sit a few MB above its value, not at the refusal limit, because its growth was steady and no single change; it also prints how many zod schemas its module scope leaves alive, which is not judged. Raising either budget takes a line beside it saying what the growth bought),
`lint:publish-manifests` (`tools/publish-manifests.mjs`: the package.json each public package
SHIPS — read out of the tarball `pnpm pack` writes, not the source file, because `pnpm publish`
rewrites `workspace:` and `catalog:` at pack time — names no specifier npm cannot resolve, only
registry specs (a version, range or dist-tag as npm-package-arg classifies it; never git, a URL,
a file or a tarball) as runtime, peer and
optional dependencies, and no private member among them. Also runs in front of `pnpm publish -r` in `pnpm release`.
Its `--registry` half reads what npm actually serves for each current version, post-release and
weekly (`scaffold.yml`), because `pnpm publish -r` skips a version npm already has: a broken copy
published another way is never replaced, and no packed manifest can see it.
`control-plane-client@0.1.0` reached npm with `workspace:^` that way, and `npx @substrat-run/cli`
failed to install for everyone. The prevention half is `tools/publish-guard.mjs`, every public
package's `prepublishOnly`: it refuses any publisher but pnpm — including for a package's first,
hand-published version — and this gate refuses a public package that does not declare it),
`lint:export-schemas --base <ref>` (`tools/export-schema-diff.mts`: D-22 for exported events,
#1705. Each exported type's payload schema in `model.json` is compared with the merge-base. At an
unchanged schemaVersion a removed, retyped, newly required or no-longer-required field is red,
because another vertical's deployed code parses it. A base the checkout does not hold is exit 2,
never "every model.json is new". CI runs the tool's own tests first. What makes the schema BE in
`model.json`: `lint:permissions` refuses (exit 2) a vertical whose manifest exports a
(type, schemaVersion) its checked-in `model.json` does not carry, and `lint:model --check` holds
that file to the declaration. No vertical in the repo exports yet, so today all three pass over
nothing; the first export is held by all three),
`lint:changeset-bump --base <ref>` (`tools/changeset-bump.mts`, #2364: each vertical's
`model.json`, `openapi.json`, `PERMISSIONS.md` and `asyncapi.json` diffed against the merge-base by the classifier
`substrat changeset` writes with (`packages/cli/src/bump.ts`) — removed or narrowed → major, added →
minor, docs → patch, any permission change at least minor and flagged for the checkpoint, and
anything it cannot rank → major — and a changeset naming the vertical with a LOWER bump is red. A
vertical no changeset names is a warning carrying the computed bump, since most demo artifact
changes are a platform regeneration. A reviewed exception is `<!-- bump-override: <package>
<level> — <reason> -->` in that changeset, printed in CI; a malformed one is red. Engines and the
`fixed` group are not judged: their surface is more than an artifact carries, so maintainers
judge their release bumps by hand (#760)),
`lint:skills` (`tools/skill-paths.mjs`: a repo-rooted path a skill cites in code — a bare
`demos/todo/src/module.ts`, or the `tools/…` inside a command — exists, spelled the way the
tree spells it. `.claude/skills/*` and `plugin/substrat/skills/*` are both read; a
placeholder such as `demos/<name>/…` is held to the part written before it. No allowlist
and no opt-out: a skill pointing at a removed file is teaching something removed, which is
how `new-vertical` sent agents to two files that did not exist, #982),
`lint:schedule-sweeper` (`tools/schedule-sweeper.mts`, #1646, #1902: a deployable vertical
that declares recurring work (`manifest.schedules`) has a sweeper to run it on a pushed
deploy — the control plane's own cron iterates only its own module-less host's registered
schedules (`docs/architecture/scheduler.md` §3.3). Since #1902 the uploader SUPPLIES one
(`SweeperDO` bound as `SWEEPER`) to a vertical whose entry exports none, so the gate no longer
refuses "no sweeper" — only wiring that would still leave schedules unrun: an own
`defineScopeSweeperDO` export nothing binds, the platform's names bound to something else, a
`@substrat-run/vertical-host` too old to register the host the supplied sweeper runs. It
shares `sweeperOffence` with `substrat push`'s own check. Loads the same `MODULES` `lint:permissions` does, rather than grepping declared
text, because a composed ENGINE can contribute a schedule the vertical's own source never
names — `engine-absence`'s `absence/expire-stale` reaches a vertical composing it only by
being in its `MODULES` array, and a text rule would call that vertical clean. Needs the build,
same reason `lint:permissions` does; the scaffold template is materialized through
`tools/template-sync.mjs` first, since it is not a workspace member. This gate does not
prove a schedule actually fires in production — only that the wiring a hosted deploy
needs is present in source — so #1646 keeps its own production check open after this
merges. The supplied sweeper's firing half is held in workerd on a fixture vertical
(`packages/adapter-cloudflare/supplied-sweeper`), run as the uploader ships it
(`tools/workerd-as-uploaded.mjs`); the in-repo deployed verticals keep their own sweeper until
the release carrying #1902 is live),
`lint:migration-fence` (`tools/migration-fence.mts`, #115: every authored migration in the repo,
replayed in host order against a scope where every table holds a row and every column a value,
through the kernel's own `runMigrationStatements` — the data-loss fence both adapters run at
apply. A migration that loses rows or values, or retypes them, without declaring it on
`SqlMigration` (`moves`, verified; `discards`, with a required reason) is red in its own PR
instead of failing a populated scope closed after a promote. Each declaration is printed with
its reason. Foreign keys and CHECKs are off in the replay, since a synthetic row satisfies
neither, so a cascade's loss is the run-time fence's to catch. The replay is the kernel's own
`replayMigrations` (#2321), which `substrat push` also runs through the vertical's pinned kernel
before upload, so an external vertical is refused at push rather than at promote. Needs the build),
`lint:tests`, `lint:floating-promises` (`tools/floating-promises.mjs`, #2131: oxlint's
type-aware `no-floating-promises` over every workerd suite, found from the vitest configs that
load `@cloudflare/vitest-plugin`, and the shared contract-tests suites they run; a suite whose
nearest tsconfig.json does not include it with the plugin's types is refused, not read untyped.
Its run-time half is `tools/vitest/workerd-rejections.mjs`, the setup file those configs share
(`pnpm test:workerd-rejections` holds it): a rejection still unhandled when a test ends fails it
and its file, so a retry cannot clear it, paired by workerd's own `rejectionHandled` so an
awaited RPC rejection does not — and it refuses
`expect(<RPC promise>).rejects`, which vitest asserts on a pipelined call on the result: write
`expect(() => stub.method()).rejects`), `lint:connector-grants` (`tools/connector-grants.mts`: a dashboard door and
the `CONNECTORS` registration behind it are the two ends of one connector — this checks
both directions and the standing grants the door must carry, none of them a key an engine
reserves to a system principal (#2430), see the connector rule
below), the review checklist's mechanical half (#2365: `plugin/substrat/review/checklist.md`
gives each item a machine-read `gates:` line, and a review runner trusts what it names) —
`lint:review-checklist` (`tools/review-checklist.mjs`: every command a `gates:` line names is a
root script or file that exists AND that this workflow runs with those arguments, or a gate the
scaffold ships; `judgement` marks what no script decides. It is also the re-emit gate of
`apps/control-plane/src/review-rules.generated.ts`, the hosted runner's copy of the checklist, the
procedure, the rules digest, the plugin version and each item's severity: `--write` re-emits it, and
without the flag a stale copy is refused), `lint:secret-literals`
(`tools/secret-literals.mjs`: no credential-shaped literal — a PEM, PGP or JWK private key, a
provider token prefix, a chat webhook URL, a URL with `user:password@` — in any tracked file;
prints `file:line` and the shape, never the value; an intended literal is an `ACCEPTED` entry
with its reason and the sha256 of each accepted match, so a different value of the same shape
is refused; a shapeless secret, or a shaped one encoded or split, gets past it), `lint:entity-check-adoption` (`tools/entity-check-adoption.mts`: a package whose operations
declare `{ key, entity, idFrom }` calls `entityCheckConformanceSuite` for each module that does, the only thing
that holds a handler to that declaration), `lint:lifecycle-writes` (`tools/lifecycle-writes.mjs`:
every write of a declared lifecycle's state field — an `UPDATE`, an upsert's `DO UPDATE`, a
`REPLACE INTO` — has `assertTransition`/`transitionFor`, or a
local wrapper of one, before it — in its function or in every caller of the one helper that
writes), `lint:role-seat-paths` (`tools/role-seat-paths.mjs`, #2447: in the hosts' shipped source, every
role tuple, role-table write, kernel scope-role writer and ScopeDO role projection has a reserved-key refusal
before it in its function, or sits in a function its `ALLOWED` list names with the reason — a revoke, or a
fan-out of definitions already judged; a stale entry is refused too),
`lint:problem-refusals` (`tools/problem-refusals.mjs`, #113, fixtures via `pnpm test:problem-refusals`:
every route file's response built with a literal status of 400 or more serves `application/problem+json`
in that same call, as the problem helpers do, or is in its `ALLOWED` list — `protocol` for a body another
specification owns (OAuth, JSON-RPC, the store wire, a page for a person), `pending` for a site not yet
converted, grouped by owner area — with an exact per-file count, so the list only shrinks; a computed
status is out of its sight),
`lint:platform-host-builds` (`tools/platform-host-builds.mts`, RFC §6.4, tests via `pnpm test:platform-host-builds`: the
platform host builds the platform trusts, by the sha256 of `dist/platform-host.js`. Each row is well formed and no digest or
version appears twice; against the base, rows are only appended, a row never changes but `trusted` → `revoked` (with the
date and the reason), a revoked build is never trusted again, and a new row is the version this tree releases with the
digest this tree builds, which `pnpm version-packages` records. Its `--registry` half, post-release and weekly, holds each
row to the bytes npm serves for its version),
`lint:store-driver-repository` (#2297: contracts' `*.repo.test.ts` suite, which the package's own run
excludes. It holds every public workspace manifest's `repository.url` to the platform repository, the
one a `writtenInRepo` isolation basis admits approvals from. It reads the whole workspace, so it runs in
the checks job rather than through a `READS` row, which would select contracts with all its dependents
on nearly every change), and `lint:operation-tests --base <ref>`, which is advisory and never fails (a
`::warning` for an operation new since the base that no test in its package names) — and
`lint:changelog --check` — which asserts a hand-written digest accounts
for every merge in its range and could not re-emit prose if it wanted to. `lint:scaffold`
is the exception that runs **off** the PR — post-release and weekly, for the reason its
bullet above gives.

**The one exception, stated rather than hidden:** a file generated from a *remote* source
cannot be re-emitted hermetically in CI, so it gets marks 1 and 2 plus a `GENERATED_AT`
stamp instead of mark 3 — `packages/model-providers/src/rate-card.generated.ts` (models.dev),
`packages/model-providers/src/unit-rate-card.generated.ts` (LiteLLM, #3321),
`packages/psl/src/data.generated.ts` (the public suffix list). And one accepted shape, not a
category: a **JSON** artifact cannot carry a comment, so `model.json`, `openapi.json`, `asyncapi.json` and
`.claude/launch.json` have mark 3 only — their producer is named in the gate list above and
in the tool that emits them — and `scripts/lake/outbox-stream-schema.generated.json`, which
does carry the suffix, names its producer in `lint:generated-marks`'s `COMMENTLESS` list
instead of in a header it cannot hold. Never invent a fourth category; an in-repo source with no gate
is a defect, not a style. The inverse also holds: a file that is *hand-adapted* from a source
and only drift-guarded (`.substrat/playbook.md` under `lint:playbook`) is not generated, and
must not claim to be.

**A vertical's browser client is generated** (`substrat.client` in its package.json →
`app/src/api.generated.ts`). Every fact in it — the entity interfaces, the paths and
methods, the request bodies, the paged `Link` walk — is already in `spec/model.ts`. What
stays hand-written beside it is only what the model does not declare: which principal a
request is made as, and the error envelope the vertical picked in its own `app.onError`.

## Building a new vertical

Two phases, in order. **Design** with the **substrat** skill
(`.claude/skills/substrat/SKILL.md`): interview the user, map the domain onto the engines,
and land a reviewable `spec/concept.md` the user approves *before any code*.
Then **build** with the **new-vertical** skill (`.claude/skills/new-vertical/SKILL.md`),
which turns that approved design into a working vertical. Two reference implementations,
each for a different question — and both are references *because they are used* (todo is
what a scaffolded project's docs point at, ticket0 is the production support desk), which
is what keeps them from rotting; an idle demo is not a reference, however complete:

- `demos/todo` — **the shape**: a vertical built forward from its model (`spec/model.ts`
  → generated migrations, manifest, routes, OpenAPI, browser client, `PERMISSIONS.md`),
  with the smallest module that is still a real one. Shared lists, per-list sharing by
  email, revoke, and a React app that tells a 403 wall from an empty list. Its
  `src/module.ts` is where `ctx.grant`/`ctx.revoke` are shown doing that in one line each —
  read it before designing any "share this with a person" feature.
- `demos/ticket0` — **a deployed vertical**: an engine composed by call (`engine-metering`,
  registered in `src/provision.ts`, called from `src/module.ts`), the sandbox-clean
  worker (`src/worker.ts`), the `substrat.runtimeNeeds` / `outbound` declaration a push
  reads, and the deploy workflow (`.github/workflows/substrat-deploy.yml`). Too large to
  read whole; the new-vertical skill names the files.

A vertical declares **what exists** — entities, operations, permissions — in one typed
module, and the compiler checks the joins between them: a parent naming no entity, an
`entityIdFrom` naming no output field, a payload carrying an `erasable` field are compile
errors. `pnpm lint:model --check` gates the emitted `model.json`, as `lint:permissions` gates
the permission surface. See `apps/docs/concepts/model.md` (published at
[substrat.net/concepts/model](https://substrat.net/concepts/model)).
