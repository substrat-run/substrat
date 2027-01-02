# @substrat-run/cli

The `substrat` CLI — authenticated deploy tooling. You **push** an app to the platform,
then manage its versions and channels. It is the client half of the
[self-serve deploy](/guide/deploying) flow: it submits source and the platform builds an immutable release;
the [control plane](/platform/control-plane) holds the Cloudflare credential and does the
upload, so **you never hold a platform token** (decision D-34).

Published to npm as [`@substrat-run/cli`](https://www.npmjs.com/package/@substrat-run/cli),
Apache-2.0. For the narrative walkthrough — including *why* push is not deploy — see
[Deploying an app](/guide/deploying).

## Install

```bash
npm install -g @substrat-run/cli    # or pnpm add -g @substrat-run/cli
substrat --help
```

The package has no runtime dependencies and ships web-standard + `node:*` only. It needs Node
≥ 20, and Node ≥ 22 for `push`, since wrangler 4 does. It runs on macOS, Linux and Windows.
For `push`, the app must have **wrangler installed as a devDependency** (`pnpm add -D wrangler`; a project from
`npm create substrat` has it). The push builds with that pinned wrangler
(`wrangler deploy --dry-run`), run directly by Node rather than through `npx`. It never
downloads a wrangler for you, so a project without one is refused with that instruction.

On Windows, long paths should be on. A project's `node_modules` holds files deeper than Windows'
old 260-character limit, and many programs (PowerShell, Python, installers) stop at that limit
until the setting is on. `npm create substrat` offers to turn it on, and `substrat doctor --fix`
does it any time: Windows asks you to allow the change once, as it does for any machine-wide
setting. Node, npm, pnpm and this CLI work either way. `cmd.exe` and Explorer keep the old limit
whatever the setting says.

## Commands

| Command | What it does |
|---|---|
| `substrat init --ci github` | Write `.github/workflows/substrat-deploy.yml` — the deploy + preview workflow, generated rather than re-derived. |
| `substrat model view [dir]` | Render the entity model as a self-contained HTML page and print its path — the design gate, as something you can look at. Offline. |
| `substrat changeset [dir]` | Write a `.changeset` file whose bump is **computed** from what your model, API and permissions changed, instead of chosen. `--check` refuses a changeset that declares less. Offline. |
| `substrat concept sync [dir]` | Rewrite the generated sections of `spec/concept.md` — roles and permissions, the entity diagram, one state diagram per lifecycle — from `model.json` and `PERMISSIONS.md`. Offline, idempotent; `--check` writes nothing and exits 1 when the file is stale. |
| `substrat entry [dir]` | Emit the generated worker entry `substrat.entry` declares, rendered by the `@substrat-run/model-emit` your project pins. `--check` writes nothing and exits 1 when the checked-in entry has drifted. Offline. |
| `substrat client [dir]` | Emit the typed browser client `substrat.client` declares, rendered by the `@substrat-run/model-emit` your project pins. `--check` writes nothing and exits 1 when the checked-in file has drifted or is missing. Offline. |
| `substrat client --from <url> --out <file>` | Write the client a running app serves, with no source of the app's: `<url>` is its API (`https://desk.example/api`). `--check` as above. Reads `SUBSTRAT_APP_TOKEN`. |
| `substrat surface [dir]` | Re-emit `model.json`, `openapi.json` and `PERMISSIONS.md` from your source, `PERMISSIONS.md` with the `@substrat-run/model-emit` your project pins. `--check` writes nothing and exits 1 when one differs, is missing, or has no renderer pinned: the check the platform build refuses a release on. Offline. |
| `substrat plan [dir]` | The **concept delta** a design gate shows: entities before and after, lifecycle and permission changes, the spec-version impact, and the decisions-log entry approving it writes. `--approve <digest>` records a person's approval. Offline. |
| `substrat login` | Sign in via the browser (per-human), or store a CI service token with `--token`. One login per control plane: `--list` shows them, `--use <url>` picks the one used without `--cp`. [Several environments](#login). |
| `substrat logout` | Remove one control plane's stored login from this machine (`--cp`, else the current one). |
| `substrat doctor [dir]` | Check that this machine and project can push: Node, the project's wrangler and, on Windows, long paths. `--fix` turns long paths on. |
| `substrat whoami` | Print who you are and the workspaces you can build for. |
| `substrat dev [dir]` | Run the project's dev script with local request traces, your declared outbound hosts and recorded calls for a local connector run, and — for a project that uses models — real Workers AI through your login's workspace, with no Cloudflare token. |
| `substrat serve [dir]` | Run the project's generated worker entry locally in workerd, as the platform runs it: one scope provisioned with its sample world, sign-in at your dev issuer, mail written to `.data/outbox`. |
| `substrat recording scrub <in> <out>` | Write a copy of a recorded local connector run that is fit to commit: credentials, e-mail addresses and files removed. |
| `substrat push [dir]` | Build the app and push a version — **admitted** for a private app, **pending** for a listed one. No flags needed from inside the project. |
| `substrat promote <slug> --version <id>` | Point **`prod`** (the only channel) at a version. `--channel` defaults to `prod`. |
| `substrat versions <slug>` | List an app's versions + whether `prod` points at each. |
| `substrat status [slug]` | One app at a glance: what prod serves, the promote waiting for a person and what it needs, recent versions, live previews and recent failures. `--json` for a script. |
| `substrat changes [slug]` | The open changes: GitHub pull requests, or a hosted repository's studio chat branches, each with its checks and preview. |
| `substrat installs <slug>` | This workspace's installs of an app, with each one's directory status and served hostname. |
| `substrat install <slug>` | Install an app this workspace owns at its `prod` version. [No dashboard visit](#install-update). |
| `substrat update <slug\|scopeId>` | Move an install to its app's current `prod` version, or print why it cannot. |
| `substrat environment ls\|add\|rm\|serve\|effects\|record\|connector-recording\|pair` | An app's [named environments](#environment): name a pinned preview, serve a version on its own script, give it connections of its own. |
| `substrat review upload [dir]` / `review list` / `review <id>` | Upload a committed branch for the hosted code review, list your reviews, and print one in the checklist's report shape (`--wait` polls until it has run). Needs the `review` entitlement on the workspace. |
| `substrat dashboard <path>` | Read one of the dashboard's team routes as JSON with your browser login: an app's members, traffic, settings. [Reads only](#dashboard). |
| `substrat preview create [dir] --tag <t>` | Run a version against a fork of prod (or `--empty` clean room) at its own URL — the non-prod environment primitive. |
| `substrat scope bind <scopeId> --version <id>` | Pin **one** scope to a version of the same app — the per-scope rollout primitive (canary, test env). |
| `substrat scope rebind <scopeId> --to <vertical>` | Move **one** scope onto another app's serving version, data carried. |
| `substrat scope domain <scopeId> --domain <d>` | Bind a custom domain to **any** owned scope (a prod app, a preview, a test env). |
| `substrat publish <slug>` | Request a listing on the public marketplace (a staff operator reviews). |
| `substrat store-driver publish --driver <d> …` | Staff: upload a scope-store driver release, wait for its separate approval, and roll it out — [one command](#store-driver-publish), safe to run again. |
| `substrat unpublish <slug>` | Remove an app from the public marketplace (staff). |
| `substrat scope pull <scopeId>` | Pull a scope's data to a local SQLite file — pseudonymized by default (recognised PII columns get plausible fake values, stable across the whole pull; free text stays `[masked]`), `--full` is break-glass. |

Options on any command: `--cp <url>` (control-plane API base), `--token <tok>` (a service
credential), `--tenant <id-or-slug>` (which workspace to act for).

### `init`

```bash
substrat init --ci github                        # → .github/workflows/substrat-deploy.yml
substrat init --ci github --release changesets   # the repo owns its version
substrat init --ci github --previews every-pr    # preview every PR, not only those labelled `preview`
substrat init --ci github ./apps/helpdesk --branch main --force
```

Writes the deploy workflow: a merge to the deploy branch releases, a PR gets its
[preview](#preview) with the URL commented back, and closing the PR reaps it. It is the same
file the dashboard's [one-click CI setup](/guide/deploying#deploy-from-ci) commits — one
generator, so the two paths cannot drift — and it is for the case the one-click path does not
cover: you own your CI, or you want the release-train shape.

`--release` picks what a merge means:

| Mode | A merge to the deploy branch |
|---|---|
| `trunk` *(default)* | **releases.** The push carries no `--version`, so the registry patch-bumps and `--promote prod` points prod at it in the same run. |
| `changesets` | **releases only when `package.json` version moved.** The repo owns the version, so the merge that lands a changeset just moves the test env; prod moves when the version PR lands. |

`--previews` picks which pull requests get a preview
([why it matters](/guide/environments-and-previews#which-pull-requests-get-a-preview)):

| Mode | Which PRs preview |
|---|---|
| `on-request` *(default)* | only a PR labelled `preview`; every push to it updates the preview. Removing the label stops updating it, and closing the PR still reaps it. Without the dashboard's GitHub App there is no Build preview comment, so you add the label on GitHub. |
| `every-pr` | every PR, on every push. Each preview forks prod's data, so this costs a copy per push. |

Two behaviours are opt-in through **repository variables**, so enabling them never means
regenerating the file:

| Variable | Effect |
|---|---|
| `SUBSTRAT_TEST_SCOPE_ID` | Every merge pushes a prerelease build and runs [`scope bind`](#scope-bind) `<that scope> --version <it> --snapshot`: one long-lived scope follows the branch, with a snapshot before a bind that crosses a migration. It does not serve a [named environment](/guide/environments-and-previews#tracking-main): that recipe's `environment serve` (its own script, its own checkpoints) is a step you add to the job. A bind into a named environment's preview is refused when the version changes its permissions or migrations. |
| `SUBSTRAT_PER_BUILD_PREVIEW` | Set to `1` and each PR push also mints a frozen [per-build URL](/guide/environments-and-previews#sticky-per-pr-and-per-build-urls) alongside the sticky one. |

The command is **offline** — it never authenticates and never calls the control plane — so it
works in a fresh repo before the app exists. The slug comes from `package.json`, the
branch from `.git/HEAD`; `--slug` / `--branch` override, `--out` relocates the file, and an
existing file is never replaced without `--force`. You still add the
[push token](/guide/deploying#deploy-from-ci) as the `SUBSTRAT_SERVICE_TOKEN` Actions secret
yourself; the command prints the steps.

### `concept sync`

```bash
substrat concept sync                     # this directory's spec/concept.md
substrat concept sync ./apps/helpdesk     # a directory, or its model.json
substrat concept sync --check             # write nothing; exit 1 if it is stale
```

An app's `spec/concept.md` is the readable description of it for the people who own it,
and three of its sections are generated, between `<!-- substrat:roles -->`,
`<!-- substrat:entities -->` and `<!-- substrat:processes -->` markers (each closed by
`<!-- /substrat:… -->`): the roles and permissions table, a Mermaid `erDiagram` of the
entities, and a `stateDiagram-v2` per declared lifecycle. Everything outside the markers is
yours and is never touched. The same input gives byte-identical output, so running it twice
changes nothing.

`pnpm lint:concept` is the gate: it fails when a generated section is stale, and, given
`--base <ref>`, when `model.json` or `PERMISSIONS.md` changed without a new entry in the
document's *Decisions log*. Write that entry yourself; it is the part a tool cannot — or let
[`substrat plan --approve`](#plan) write it when the change was approved at the design gate.

### `entry`

```bash
substrat entry                            # write the entry substrat.entry declares
substrat entry ./apps/helpdesk            # a project in another directory
substrat entry --check                    # write nothing; exit 1 if the entry has drifted
```

A project that declares `substrat.entry` in its `package.json` runs on a **generated** worker
entry instead of a hand-written `src/worker.ts`: the sign-in door, the routes of the operations
`spec/model.ts` declares, the scope and its sweeper, and the platform's `/internal/*` calls, all
written from the declarations the rest of the project is emitted from.

```json
"substrat": {
  "permissions": "src/provision.ts",
  "entry": {
    "out": "src/worker.generated.ts",
    "model": "spec/model.ts",
    "operations": "helpdeskOperations",
    "ownerRole": "admin"
  },
  "runtimeNeeds": { "entry": "src/worker.generated.ts" }
}
```

`out`, `model`, `operations` and `ownerRole` are required. The rest are optional:

| Field | What it adds |
|---|---|
| `join` | the operation a person's first arrival runs, with `{ displayName }` |
| `world` | a module exporting `WORLD`, the sample a seeded preview and `substrat serve` seat |
| `document` | a module exporting `API_DOCUMENT`, served at `/api/openapi.json` and rendered at `/api/docs` beside the app's event contract |
| `attachments` | `true`: the door serves and removes files at `/api/attachments/:id` |
| `routes` | a module exporting `mountRoutes`, the project's own HTTP routes, mounted after sign-in and before the operations. They are outside the generated client, the OpenAPI document and every gate that reads the model |
| `door` | a module exporting `DOOR`, the door's own options: member `invites`, `inviteLinks`, `members` for the dashboard's Members section, `unbound: true` for an `/api/me` that tells signed out from signed in without a seat |
| `host` | a module exporting `configureHost(host)`, called on every host the entry builds, for a declaration the host itself must carry, such as a connector the app declares |
| `connectors` | `true`: mounts the module `substrat.connectors` names, for an app that [defines its own connector](/connectors/your-own), and routes the events its connectors declare |
| `services` | the key the app's service accounts are recorded under, one per role the provision module exports as `SERVICE_ROLES` |
| `people` | `{ "resolve": "<master>/resolve-person", "profile"?: "<master>/person-profile" }`, for a plugin that takes its people from another app; with `profile`, its operations can read the [profile copy](/concepts/identity) of each person (`ctx.personProfile`) |
| `refreshTokens` | `true`: the master's half, so a route of its own can call another app as the signed-in person |
| `signUp` | `{ "role", "admits"?, "record"?, "setting"?, "rateSetting"? }`: open sign-up, below |

**Open sign-up.** With `signUp`, someone signed in whom nothing else lets in (no binding, no open
owner seat, no invite) and whose issuer verified their address is seated in `role`, and the door
runs `record`, an operation that takes no input, as them. Sign-up runs last, so an invite still
decides the role it was sent with. The role must be one the provision module defines, never the
owner's or a service account's, and a plugin that takes its people from another app opens none.
It is off unless declared: a tenant cannot open it. With `setting`, a non-secret key the provision
module's `envSpec` declares, each install closes or reopens it for itself in its Settings: only
`open` (in any case) or no value lets a newcomer in, so `closed` or a mistyped value keeps sign-up
shut, while whoever is already bound still signs in.

With `rateSetting`, a non-secret key the `envSpec` declares with `kind: "count"`, each install limits how
many new people it lets in a minute, in the same Settings. No value is no limit. `0`, and a value that
is not a whole number, lets nobody in: a mistyped limit never reads as no limit, and Settings refuses
one when it is saved. A newcomer past the limit is answered as when sign-up is closed (401), so nothing
says a limit exists, and only people the app's `admits` lets through spend any of it. The count is held
in the app's identity object's memory: exact while it stays there, and after an eviction the minute starts
again. It is a brake on a flood, not a ledger.

With `admits`, an operation that takes no input, the door runs it as the newcomer before it seats
the role or runs `record`, and a refusal (`permission_denied` or `forbidden`) lets them not in, as if
sign-up were closed: nothing is written and the request is answered 401. The newcomer holds no role
when it runs, so it checks nothing that needs one: declare it `narrows: { reason, checks: [],
unchecked: true }` and read only what is theirs, such as `ctx.verifiedEmail`. That opens sign-up only to the people your own
records expect. Todo's `todo/invited` refuses everyone no pending invite names, so its invite mail,
"sign in with this address", is true and nobody else can let themselves in.

The entry is rendered by the `@substrat-run/model-emit` the project itself depends on, so add it
as a devDependency. The CLI loads it from your `node_modules`, never its own copy. The output is
part of your source, so upgrading model-emit is the change that moves it. Commit the file, and run
`substrat entry --check` in CI so a hand edit or a stale entry fails the build. It refuses (exit 2)
a declaration the modules do not bear out, such as an `ownerRole` no role defines, and a
`src/worker.ts` left beside the generated entry.

It warns, and goes on, about a key under `substrat.entry` that nothing reads, naming the nearest one
that is read, and about connectors your app defines that the generated entry does not mount.
`substrat push` and `substrat serve` print the same warnings.

`substrat push` (and `push --check`) and `substrat serve` make the same check before they build
anything, so a project that declares `substrat.entry` cannot ship or serve an entry that is
missing or behind its declarations: they stop and tell you to run `substrat entry`. The platform's
build makes it again on the revision it builds, with the model-emit your project pins, and refuses
the release the same way. A project that declares no `substrat.entry` keeps its own hand-written
entry, and none of them judges it, with one exception.

**Both scope forms from a hand-written entry.** A scope runs either as one Durable Object or in an
isolate of its own, a facet. A release that carries both forms lets the platform move your scopes from
the first to the second and back. If you keep your own `src/worker.ts`, declare it beside your other
settings, never together with `substrat.entry`:

```json
"substrat": {
  "handWrittenEntry": { "scopes": "new-supervised" }
}
```

and write these three parts in the entry, with `MODULES` and `permissions` imported from the file
`substrat.permissions` names and the rest from `@substrat-run/adapter-cloudflare`:

```ts
export const ScopeDO = defineScopeDO(MODULES, {}, { permissions });
export const SupervisedScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: 'helpdesk' });

// in every host you build
new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) });
```

Import `CloudflareScopeHost` by name in the file that builds the host, and use it only in `new` or as a
type. Give `supervisedScopesFrom` the same `env` that `scope` is read from, and put any other spread
before the two. Import your own files by relative paths: one behind a path alias is not read, and is refused.

`app` is your `substrat.slug`. Do not declare the second class as a store: the push binds it. Your own
Durable Object classes stay as they are. `push` and `serve` read the entry and stop, naming the line
and what to write, when a part is missing or would behave differently in a facet. A push is also refused
by a platform that does not ship facets, and `push --check`, which asks no platform, always refuses
this declaration once the entry itself is right. `scopes` is the only key it takes.

### `client`

```bash
substrat client                  # write the browser client substrat.client declares
substrat client ./apps/helpdesk  # a project in another directory
substrat client --check          # write nothing; exit 1 if the file has drifted or is missing
```

Your app's pages call its API through a client generated from the model: one typed method for each
operation that declares an `http` binding, the entities as interfaces, and `follow` for a paged
read. A path, a parameter or an answer's type is then never written by hand. Declare where the model
is and where the file goes:

```json
"substrat": {
  "client": {
    "model": "spec/model.ts",
    "entities": "deskEntities",
    "operations": "deskOperations",
    "out": "app/src/api.generated.ts",
    "name": "Desk"
  }
}
```

| Field | What it names |
|---|---|
| `model` | the module or modules the model is declared in. An entry that is not a file is a package, which is how the schemas of a published module you compose are reached |
| `entities` | the export, or exports, holding the entities. Optional: without it, a row's type is spelled out where it is used |
| `operations` | the export, or exports, holding the operations. The first one's prefix is dropped from the method names |
| `schemas` | other exported schemas to name, as `"InterfaceName": "exportName"` |
| `types` | a hand-stated type for a schema the printer cannot spell, keyed by the path its refusal prints |
| `out` | the file to write, a `*.generated.ts` inside the project |
| `name` | the interface becomes `<name>Client` |
| `session` | `true`: the app signs in through `@substrat-run/vertical-auth`, so the client gets `me()`, the session read at `/api/me`. It answers the `Session` signed in, a `NeedsSetup` while nobody holds the owner seat, and `null` on a 401. `me<Extra>()` types fields your own session route adds. `{ "unbound": true }`: the route is mounted with `mountSession`'s `unbound`, so `me()` answers `SignedOut` (also on a 401) or `NoAccess` (signed in, no seat here) instead of `null`. `me<Extra, Unbound>()` types the fields your route adds to each |

| `authRoutes` | the export, or exports, holding routes declared with `defineAuthRoutes` (`@substrat-run/contracts`): routes that are not operations, such as a sign-up for a caller with no principal yet. Each gets a typed method named after the route (`claim-owner` → `claimOwner`). None is batched with the reads |

`substrat.client` may also be a list, one entry for each base URL the app serves.

```ts
import { createClient } from './api.generated';

const api = createClient();
const page = await api.listTickets({ status: 'open' });   // page.entries, page.next
```

The file imports nothing, so your web app needs no Substrat package for it. Like the entry, it is
rendered by the `@substrat-run/model-emit` your project depends on, 0.25 or later, and it is part of your source:
commit it, and run `substrat client --check` in CI. A schema it cannot spell is refused by name
(exit 2), never printed as `any`.

#### Fetching an app's client, without its source

An app that declares `substrat.client` serves the file its release holds at `GET /api/client.ts`,
behind the sign-in `/api/openapi.json` is behind, and reveals nothing that document does not. It is
the committed file the platform's build already holds equal to the re-emit, so it always matches the
version that answers. It carries an `ETag`; an app that declares no client answers 404.

```bash
export SUBSTRAT_APP_TOKEN=…     # an access token for the app's API, never an argument
substrat client --from https://desk.example/api --out src/desk.generated.ts
substrat client --from https://desk.example/api --out src/desk.generated.ts --check   # CI: exit 1 on drift
```

The file is left alone when it is the same. The token is sent only over https, or to a local
address. A fetched client grows old when the app moves on: fetch it again to follow.
[Signing in from outside](/guide/signing-in-from-outside) says how to get the token.

### `surface`

```bash
substrat surface                 # write model.json, openapi.json and PERMISSIONS.md from source
substrat surface --check         # write nothing; exit 1 if a file differs from what the source emits, or is missing
```

Three files describe an app's surface for review: `model.json` (the entities, emitted from
`spec/model.ts`, `src/model.ts` or `src/entities.ts`), `openapi.json` (the `API_DOCUMENT` of
`src/api.ts`) and `PERMISSIONS.md` (the permission surface `substrat.permissions` names). Nothing
reads them at run time. They are what a reviewer reads and what the platform records for a version.

A project that declares [`substrat.client`](#client) has that file written and checked by this command
too, and the platform's build holds it to the source the same way. A project pinning a
`@substrat-run/model-emit` older than 0.25 cannot render one, so its client is not compared: this command
and the build both say so and refuse nothing.

**The platform's build holds them to the source.** Every release is built from your source, and
before the build assembles anything it re-emits each of the three files your source declares, and a
declared client, and compares it with yours, byte for byte. If one differs or is missing, the release is refused: nothing is uploaded
and no version is recorded, and the refusal names the file, its first differing line and this
command. Run `substrat surface`, read the diff (`PERMISSIONS.md` is a human checkpoint), commit it
and push again. `substrat surface --check` in CI catches the same thing before a push.

**When your lockfile moves zod**, run `substrat surface` and commit what it changes. Zod decides how a
schema is written out. Where a newer version only spells the same thing differently (a nullable
string as `"type": ["string", "null"]` instead of an `anyOf`, from zod 4.5), the build accepts either
spelling and you need do nothing. Where it changes what your app accepts, the file changes with it
and the release is refused until you commit it: from zod 4.5 an ISO date-time without seconds is no
longer valid, for one, so an `openapi.json` with a `z.iso.datetime()` in it changes.

What is judged, and what is not:

| Your source and your files | What the build does |
|---|---|
| The file is there, and re-emitting gives the same bytes | Holds it |
| The file is there, and only the way a union of plain types is spelled differs | Holds it |
| The file is there, and re-emitting gives other bytes | Refuses the release |
| The file is there, and nothing in the source emits it (an `openapi.json` with no `src/api.ts`) | Refuses the release |
| The file is not there, and your source declares what it describes (a model, `src/api.ts`, `substrat.permissions`) | Refuses the release, naming the missing file |
| The file is not there, and your source declares nothing it would describe | Nothing to judge |
| Your source declares a permission surface, and your project pins no `@substrat-run/model-emit` with a `PERMISSIONS.md` renderer (0.14.0 or later) | Refuses the release: pin one, install, run `substrat surface`, commit |

A project from `npm create substrat` carries `model.json` and `PERMISSIONS.md` from the start, and
pins a model-emit that renders them. A project made before that adds the files with
`substrat surface`, after moving its `@substrat-run/model-emit` devDependency to `^0.14.0` or later.

`PERMISSIONS.md` is rendered by the `@substrat-run/model-emit` in your `node_modules`, never the
CLI's or the platform's copy, so the version you pin decides its bytes and upgrading model-emit is
the change that moves them. `model.json` and `openapi.json` are what your own packages compute,
written as two-space JSON. A checkout with CRLF line endings is read as LF.

### `plan`

```bash
substrat plan                             # the concept delta against the merge-base
substrat plan --why "Owners asked to tag items"   # the reason, in the proposed entry
substrat plan --json                      # the same delta, for an agent
substrat plan --approve 04efc4b846a3 --by "Ada" --why "Owners asked to tag items"
```

The **design gate** of a change, as something an owner can read. Declare the change in
`spec/model.ts` (and its roles), re-emit `model.json` and `PERMISSIONS.md`, then run it: it
compares those artifacts and `openapi.json` in the working tree with the merge-base of your
base branch (`--base <ref>`; by default the changesets `baseBranch`, else `main`, on `origin`
when fetched) and prints:

| Section | What it shows |
|---|---|
| Entities | Each entity added, changed or removed, with what changed in it, and the model as a Mermaid `erDiagram` before and after — the same diagram `concept sync` draws |
| Lifecycles | States added or removed, and every transition added, removed or retargeted, with the operation that triggers it, the key that operation declares it checks (from the Operations section of `PERMISSIONS.md`), and the roles and per-record grant shapes holding that key. An operation that checks in its handler and declares nothing is marked "checked in code, not declared", and one a `PERMISSIONS.md` emitted before that section does not list is named without a key: neither is guessed |
| Permissions | The permission-diff table — key, description, which roles held it before and hold it now — and each change listed for the human checkpoint |
| Spec-version impact | `none`, `patch`, `minor` or `major`, from the [`changeset`](#changeset) classifier, with the changes that set it — so the bump approved is the bump the release is held to |
| Proposed decisions-log entry | The entry approving it writes, and the command that does |

Nothing is written until a person approves. `--approve <digest>` takes the digest the delta was
shown with, `--by` the person who approved it and `--why` their reason; it appends the entry
to the *Decisions log* of `spec/concept.md` and re-syncs the generated sections. A digest that
no longer matches — the model was edited after it was shown — is refused, so an approval
always records the delta that was actually read. `--by` and `--why` must be one line of plain
text, with no `<!--` or `-->`; anything else is refused and the document is left as it was.
The same two trees give the same output and digest on every run. Offline; no login.

What the CLI cannot do is tell a person from an agent. The digest is printed by `--json` as
well as in the rendered delta, so anything that can run `substrat plan` can run
`substrat plan --approve`. "A person approves" is held by the instructions an agent works
under (the playbook's design gate and the plugin's `substrat-plan` skill): the agent passes
`--approve` only after the person has said yes in the conversation, with their name and
reason. The digest guarantees *what* was approved, not *who* approved it.

### `model view`

```bash
substrat model view                       # this directory's model.json
substrat model view ./apps/helpdesk       # a directory, or the model.json itself
substrat model view . --out model.html    # place it deliberately
```

Reads [`model.json`](/concepts/model) and writes **one** HTML file: an ER diagram of the
entities and the `parents` edges permission flows along, then a card per entity listing its
fields with the primary key, the natural key and the `erasable` and `outsideText` fields marked. Declared
lifecycles are rendered too, when the model has any. The path is printed on its own last
line — open it in a browser, or click it in an agent's chat pane.

It reads the **emitted artifact**, not the TypeScript. `model.json` is what
`pnpm lint:model --check` gates, so the view describes what actually shipped, and it stays
correct across a change of authoring notation. Run `lint:model` first if you have just
edited the model.

The page is self-contained — inline CSS and SVG, no script, no CDN — so it opens from a
file path with no server and no network. It writes to a temp file by default rather than
next to your source: a rendered view is something you look at, not something you commit.

The point of it is the **design gate**: approving a diagram of your own domain is a
categorically better checkpoint than approving prose about it, and it needs no login and no
push, so it works before any code exists.

### `changeset`

```bash
substrat changeset                        # write .changeset/<name>.md with the computed bump
substrat changeset --summary "Add tags"   # your own first line above the computed list
substrat changeset --check                # refuse a changeset that declares less (exit 1)
substrat changeset --json                 # the classification, for a script or a status line
```

For an app released with [changesets](https://github.com/changesets/changesets): the bump
is read off the diff of the checked-in artifacts — `model.json`, `openapi.json`,
`PERMISSIONS.md` and `asyncapi.json` — against the merge-base with your base branch (the changesets `baseBranch`,
on `origin` when it is fetched; `--base <ref>` overrides). A breaking change marked `patch`
looks exactly like a green release, so the bump is not left to judgement:

| Change | Bump |
|---|---|
| Something removed or narrowed — an operation, field, entity, state, transition, response or enum value; an input now required, tighter or `readOnly`; an output that may now be omitted, looser or `writeOnly`; a type, key or `operationId` changed | **major** |
| Something added — an operation, field, entity, state or key; an input now optional or looser; a `default` added, changed or dropped | **minor** |
| Only `description`, `title`, `examples`, `$comment`, `deprecated`, `x-*`, an operation's `summary` or `tags`, or `info` | **patch** |
| Any permission change — including an operation now checking a different key, or narrowing its check differently | at least **minor**, and listed for review |
| In `asyncapi.json`: an event sent or received removed or moved to another `schemaVersion`, or a sent event's ordering key, time to live or repeat-safety changed — every receiver relies on what the sender promised | **major** |
| In `asyncapi.json`: an event sent or received added | **minor** |
| In `asyncapi.json`: a subscription's own delivery policy (attempts, backoff, order), or the platform's defaults restated | **patch** |

A change the classifier cannot rank — a schema keyword whose direction it cannot tell, or a
key it does not know — counts as **major**, so an unknown shape can never lower the bump.
When that is wrong for your change, keep the lower bump and say why in the changeset, where a
reviewer reads it:

```md
<!-- bump-override: @acme/helpdesk minor — the removed field was added in this same release -->
```

The override names the package and the level the changeset declares for it, and must give a
reason; `--check` refuses one that does not.

### `login`

```bash
substrat login                     # browser loopback (PKCE) — a per-human session
substrat login --workspace acme-co # …and set the default workspace without being asked
substrat login --token <SERVICE_TOKEN>   # CI: store a service-actor credential
substrat login --cp https://<test console>/api   # sign in to a second control plane too
substrat login --list              # the control planes you are signed in to (no tokens)
substrat login --use https://console.substrat.net/api   # the one used without --cp
substrat logout --cp https://<test console>/api        # forget one of them
```

The browser flow starts a one-shot `127.0.0.1` server, opens the platform's CLI broker, signs
you in through [the platform Auth Server](/concepts/identity), and exchanges a PKCE-bound `code` for a session
token — the token never transits a URL. On success the CLI also resolves your workspace(s) and
stores a default — used by `promote` and `scope pull`; `push` pins its workspace
[per project](#push) instead. With several workspaces it asks which, unless `--workspace <slug>`
(a slug or id) answers first. Everything lands in `~/.substrat/config.json` (mode `0600`).

**Without a terminal** (a coding agent, piped input, CI, Git Bash in its own mintty window) login asks nothing.
The control-plane URL is `--cp`, else the one stored from before, else
`https://console.substrat.net/api`. With several workspaces and no `--workspace`, the session is
saved without a new default; the CLI says how to set one, and an earlier default stays if it is
one of yours. A sign-in completed in the browser is always saved. An unknown `--workspace` is
saved too, then reported with your workspaces listed and a non-zero exit. If the browser does not
open, visit the URL the CLI prints.

**Several environments.** The CLI keeps one login per control plane, keyed by its origin, so you
can be signed in to production and a test environment at once. `substrat login --cp <url>` adds
or replaces only that control plane's login, together with its own default workspace (a
workspace on one control plane is not one on another), and makes it the **current** one: the
one a command uses when neither `--cp` nor `SUBSTRAT_CP_URL` names another. A command given
`--cp` uses the login stored for that control plane, and refuses with `not signed in to …` when
there is none. It never sends another environment's login.

`substrat login --list` prints each stored control plane, which credential it holds and its
default workspace, with `*` on the current one. It never prints a token.
`substrat login --use <url>` makes a stored one current without signing in again. `substrat logout [--cp <url>]`
removes one login (the one `--cp`, then `SUBSTRAT_CP_URL`, then the current one names) and leaves
the rest. It deletes the token from this machine only. The session itself expires at the
control plane on its own schedule.

### `doctor`

```bash
substrat doctor          # check, change nothing; exits 1 when a check fails
substrat doctor --fix    # and turn Windows long paths on
```

It checks the Node version (`push` needs 22 or later, because wrangler 4 does), that the project
has wrangler installed, and on Windows whether long paths are on. `--fix` changes only that last
setting. It is machine-wide and needs an administrator, so Windows shows its own permission
prompt once, and `doctor` reads the setting back before it says it worked. Programs that were
already running keep the old limit until you restart them.

### `dev`

```bash
substrat dev                      # the project's `dev` script, with local request traces
substrat dev --tenant acme-co     # model calls for this workspace instead
substrat dev --no-models          # leave model access out
substrat dev --no-trace           # leave the trace preload out
substrat dev --any-outbound       # let the app call a host it does not declare, in this run
substrat dev --connectors record  # keep every exchange a local connector run makes
substrat dev --connectors replay  # answer a local connector run from that recording
```

It runs `pnpm run dev` in the project and stops the whole process tree on Ctrl-C.

**Workers AI without a Cloudflare token.** A project that declares `"usesModels": true` under
`substrat` in its `package.json` reaches real Workers AI locally through your `substrat login`.
Before the dev script starts, the CLI asks the control plane for model access for one workspace:
`--tenant`, else `SUBSTRAT_TENANT`, else the project's pinned `substrat.tenant`, else your login's
default. The control plane checks that you belong to that workspace, then issues a token that
lasts 15 minutes and is good for model calls in that workspace only. The CLI keeps the token and
starts a relay on `127.0.0.1`, then hands the app two variables, the ones the model host's
`cloudflare` row reads:

| Variable | Set to |
|---|---|
| `CLOUDFLARE_AI_BASE_URL` | the relay, `http://127.0.0.1:<port>/v1` |
| `CLOUDFLARE_AI_API_TOKEN` | a random key that works at that relay only, for this run only |

The relay asks for a new token before the old one expires. Each call goes to the control plane,
which makes the Workers AI call with the platform's own credentials. Your app's process never
holds a Cloudflare credential, your login session or the model token, so `createModelHost({ env:
process.env })` in a local server works as it is. The model must be a Workers AI model (`@cf/…`);
a request asking for more than 8192 output tokens is refused.

**Where the usage goes.** Each call is a line on **that workspace's** model usage ledger (the
dashboard's Billing page), at list price, as any model call the platform serves is. The line
carries the workspace and a scope of its own (`01JZ0000000000000000DEV001`), with version
`substrat-dev`. The app and operation come from what your app's model host sent, such as
`@acme/shop` and `shop/ask`. So local usage is always told apart from what a deployed version
spends. The control plane sets the workspace and scope itself: a workspace or scope the app sends
in its attribution is replaced.

Model access is skipped, with one line saying why, when:

- the project does not declare `usesModels`, or you passed `--no-models`;
- `CLOUDFLARE_AI_BASE_URL` or `CLOUDFLARE_AI_API_TOKEN` is already in your environment or in the
  project's `.env`, so a key you brought keeps working;
- you are not signed in, or the stored credential is a service token: model access is for a
  person, so sign in with `substrat login`;
- you do not belong to the workspace, or the control plane offers no model access.

In every case the dev script still starts.

**Your declared outbound hosts.** The dev script is handed `substrat.outbound` from your
`package.json` as `SUBSTRAT_DEV_OUTBOUND`, the list a push sends (`[]` when you declare none). A
connector you run locally is held to it the way the platform holds it hosted; see
[Running it locally](/connectors/your-own#running-it-locally). If the list is one a push would
refuse, `dev` hands over none and prints one warning, and every host is refused.

Your app's own `fetch` is held to the same list. A call to a host it does not name is not sent: it
gets the 403 the platform answers hosted, marked `x-substrat-egress: refused`, and the first one per
host prints a line naming the host to add. These are always sent: `localhost` and the other names of
your own machine, the platform's own hosts, and the host in `OIDC_ISSUER`.

`--any-outbound` lets every call leave for that run, and a `substrat serve` your dev script starts
follows it. Your declaration, and a connector's hold, stay as they are.

The hold covers the global `fetch` of a process that runs one of your project's own files. An app that
a tool runs inside its own process (a Vite plugin, `wrangler dev`) is not held, nor is a call made with
another HTTP client; [`serve`](#serve) holds every call the worker makes. A redirect is followed
before its target is judged, so a call that ends at an undeclared host is refused after it was sent.

`--connectors record` and `--connectors replay` are handed to the dev script as
`SUBSTRAT_DEV_CONNECTORS`. Your dev server's connector network reads them; see
[Recorded calls](/connectors/your-own#recorded-calls).

### `serve`

```bash
substrat serve                    # the declared entry on :8891, signing in at localhost:8879
substrat serve --port 8878        # or PORT=8878
substrat serve --issuer http://localhost:9000   # or OIDC_ISSUER, or ISSUER_PORT
substrat serve --peer ../crm=8892 # serve another app beside it, and carry peer calls between them
substrat serve --tenant acme-co   # model calls for this workspace instead
substrat serve --no-models        # leave model access out
substrat serve --any-outbound     # let the app call a host it does not declare, in this run
substrat serve --peer ../crm --peer-query-only   # a peer call made as the app reaches only queries
substrat serve --peer ../crm --record-peers      # write each peer call crm answered to .data/peer-recordings
```

It runs the worker entry your project declares (`substrat.runtimeNeeds.entry`, the generated
`src/worker.generated.ts` when you declare `substrat.entry`) in workerd, with your project's own
wrangler and the deploy config `substrat push` derives. So the code that answers locally is the
code that answers hosted, and you write no node server. Put it in your `dev` script beside the
issuer and the web app, as `"server": "substrat serve --port ${PORT:-8891}"`.

The platform's part it does itself, over the entry's `/internal/*` contract, the way a seeded
preview gets it:

1. It provisions one scope, the entry's local dev node, with an owner it keeps in `.data/serve/`.
2. It marks that scope a clean room, as a preview is, and seats the sample world `src/world.ts`
   names: its people and, on the first run, their records. A restart keeps them.
3. It points the scope's sign-in at your dev issuer. Signing in is the full OpenID round-trip a
   deployment makes.
4. It writes each mail the scope sends to `.data/outbox/` (or `MAIL_OUTBOX_DIR`) as an `.eml`
   file, as soon as the request that queued it answers, and once a minute for the rest.

Requests reach the entry through a small proxy on the port, which keeps the `Host` header (the
entry builds its sign-in callback from it) and refuses `/internal/*`, as the router does. The
scope's data lives in `.data/serve/storage`; delete `.data/serve` to start from an empty world.

The static files a push uploads (`runtimeNeeds.assets`, or the `assets` block of a `wrangler.jsonc`
you keep) are served too, after your `build` runs, and routed as the upload routes them: your
worker-first routes, and the platform's own. A file you serve as an asset (a widget script, a
docs renderer) answers locally as it does hosted.

Files your app keeps (its attachments) land in a local bucket under `.data/serve/storage`, bound
under the name the host reads the scope's files by, as the platform binds one per installed
tenant. An upload, a download and a removal through `ScopeHost.attachments` work locally as they
do hosted. A bucket your own `wrangler.jsonc` binds under that name is refused, as a push refuses it.

The scope's owner seat is open until somebody claims it, as on a new install, so the first person
to sign in whom the sample world did not seat takes it. Values the worker reads off its bindings
(a provider credential) go in `.data/serve/.dev.vars`, which wrangler reads beside the config
`serve` writes there.

**Workers AI without a Cloudflare token.** Hosted, a version that declares `"usesModels": true`
is bound the platform's Workers AI as `env.AI`. A served worker has no such binding, so `serve`
gives it the relay [`dev`](#dev) runs: before the worker starts, the CLI asks the control plane for
model access for the same workspace `dev` would pick (`--tenant`, else `SUBSTRAT_TENANT`, else the
project's pinned `substrat.tenant`, else your login's default), and puts the relay's
`CLOUDFLARE_AI_BASE_URL` and `CLOUDFLARE_AI_API_TOKEN` in the worker's vars. A model host that
passes `aiBinding` only when `env.AI` is there then takes the `cloudflare` row over HTTP. The worker
holds the loopback address and a key good at that relay for this run only, never a Cloudflare
credential, your login session or the model token. Usage lands where `dev`'s does: that
workspace's model usage ledger, version `substrat-dev`. Each app you serve with `--peer` that
declares `usesModels` gets a relay of its own.

Model access is skipped, with one line saying why, when the project does not declare
`usesModels`, you passed `--no-models`, the deploy config's `vars` or `.data/serve/.dev.vars` already
set `CLOUDFLARE_AI_BASE_URL` or `CLOUDFLARE_AI_API_TOKEN` (a key you brought keeps working), or for
the reasons `dev` gives: not signed in, a service token, or a workspace you do not belong to. Your
shell's environment and the project's `.env` never reach a served worker, so a key there neither
reaches it nor stops the relay. In every case the worker still starts, without models if it has none.

**Your declared outbound hosts.** Any other request your worker makes is held to `substrat.outbound`,
as the platform holds it and with the exceptions [`dev`](#dev) makes: a call to a host it does not
name gets the platform's 403 and prints one line per host, and each hop of a redirect is judged before
it is sent. A call from inside a Durable Object is held too, which the platform does not do today.
A read made with `publicReadLine` is answered by the same rule, without the platform's budget or cap.
`--any-outbound` turns it off for the run, for the peers as well.

**Peer calls.** `--peer <dir>` serves another app's entry beside yours, on a scope of its own kept
under your `.data/serve/peers/<slug>`, and `--peer <dir>=<port>` serves its screens on that port
too. Repeat it for more apps. A call your app makes to another with `peerClient` then reaches it as
it does hosted: every fetch your worker makes passes through `serve`, which plays the platform's
part. The call is refused unless your `substrat.dependencies` names the target (with the words a push
would teach you), a chain of calls stops at the same depth, and the target's own `peers` declaration,
the contracts it offers and its switch decide what runs, as on the platform. A target you do not
serve answers as an app not installed in the tenant.

`serve` marks calls as the platform's router does. With `--peer-query-only` (or
`PEER_CALLS_QUERY_ONLY=on`, the router's own switch), a call your app makes as itself reaches only an
operation the target declares a query, and anything else is refused before it runs, as it will be
once the platform turns its switch on (D-90). It is off by default, as it is hosted. A call made for
a person is never held this way. And an app answering a call made for a person by another app may
ask that app who the person is, naming the scope the call came from, as a question about a person
alone (D-96).

With `--record-peers`, each peer call a served target answered, made as the calling app, is written to
`.data/peer-recordings/<caller>/<target>.json`, the last answer for each operation and input. That is
the file `substrat environment record <name> <target> <file>` scrubs and gives a named environment
whose target app has no environment of its name (D-83). It holds the target's data, raw: read what
the scrub wrote before you send it. A call made for a person is not recorded, nor is an app's
question about a person (D-96), and a recording already marked scrubbed is never overwritten.

**Contracts.** An app that uses a contract is bound, when `serve` starts, to a served app that offers
it with a fitting shape, read from each project's `model.json`. A plugin is bound to one app that
offers everything it uses. Hosted, a person makes that choice when installing. Here the first app
served that fits is taken, and a line in the output says so when there was more than one, or why a
contract is bound to nothing. Restart `serve` after you emit a new `model.json`.

What it does not do: it runs one scope per app, with no router assertion (the entry's
`ALLOW_DEV_NODE`) and without the platform entry a push puts in front of the bundle. It sends
nothing but mail and peer calls, and as a clean room the scope runs no connector deliveries. `substrat dev`'s
request traces reach a node process; the worker does not read them.

### `recording scrub`

```bash
substrat recording scrub <recording.json> <out.json> [--secret-env <NAME>]…
```

It writes a copy of a recording fit to keep outside `.data/`. Credential headers, query parameters
and body fields are removed, and so are the values of the named environment variables, e-mail
addresses, binary bodies, and tokens it knows by their shape. A credential under a name that does not
say so needs its `--secret-env`, and it cannot tell which other strings are a person's data, so read
the copy before you commit it.

### `whoami`

```bash
substrat whoami
# signed in as you@acme.com
#   Acme Co  [acme-co]  https://app.substrat.net/acme-co-x1y2z3
#   Side Org  [side-org]  https://app.substrat.net/side-org-a4b5c6
```

Prints the signed-in identity and every workspace you can build for — useful before a push if
you're unsure which workspace a project will act as. Each workspace's slug is in brackets,
followed by its dashboard address. The dashboard addresses a team by a slug of its own, so the
address is read from the dashboard with your browser login: with a service token, or a control
plane no dashboard pairs with (`--dashboard <url>` or `SUBSTRAT_DASHBOARD_URL` names one), none
is printed. The [dashboard's addresses](/platform/dashboard#addresses) continue under it.

### `push`

```bash
cd my-vertical && substrat push      # no flags — everything defaults from the project
```

Run from the app's directory (the one with `wrangler.jsonc` + `package.json`) and every
input defaults from the project; flags override each:

| Input | Default | Override |
|---|---|---|
| slug / name | `"substrat": { "slug", "name" }` in `package.json`, else derived from the package name | `--slug`, `--name` |
| version | the registry's latest for the slug, patch-bumped (seeded from `package.json` `version` on the very first push) | `--version` |
| workspace | `"substrat": { "tenant" }` in `package.json` — the **pin** | `--tenant`, `SUBSTRAT_TENANT` |
| UI served? | refuse if `app/index.html` exists and nothing in the manifest would serve it | `--allow-unserved-ui` |
| layer rules | the platform refuses [boundary-lint](/concepts/modules) violations | `--skip-lint` skips only the local preflight |
| schedules run? | refuse if a module declares `schedules` and they would still go unrun: your own `defineScopeSweeperDO` unbound, the platform's `SWEEPER`/`SweeperDO` names taken, or a `@substrat-run/vertical-host` too old for the platform's sweeper | `--allow-unswept-schedules` |
| reviewed surface | the platform build refuses a release whose `model.json`, `openapi.json` or `PERMISSIONS.md` is not what its source emits | none: run [`substrat surface`](#surface) and commit |
| permission surface | derived from `"substrat": { "permissions" }` and shipped in the manifest | check it without pushing: [`--check`](#push-check-the-local-gate-without-pushing) |

#### Push results for tools

`substrat push --promote prod --json` writes one object to stdout and progress and diagnostics
to stderr. The same contract applies to `push --follow <buildId> --json` and to a push without
`--promote`. [`push --check --json`](#push-check-the-local-gate-without-pushing) keeps its
separate permission artifact.

```json
{"outcome":"live","version":"01J00000000000000000000000","needs":[],"review":null}
```

- `version` is the published version ID for `promote --version`, or `null` before publication.
- `live` (exit 0) means the requested channel confirmed that version.
- `waiting` with `--promote` (exit 2) means admission or a human decision is required.
  For pending admission, `needs` is `["admission"]`. For a review, `review` has the same fields
  as `promote --review-only --version <id> --json`, including its text and review binding.
  It also retains acknowledgements and affected apps from the refusal, even if a fresh
  comparison shows no changes or the channel has already moved. Check `review.exportBreaks`
  for installs that still need a decision. When the host reports only counts after serving,
  `review.exportBreakCounts` gives `{eventTypes, apps}` instead. Show the review to the person making the decision. `needs` lists the acknowledgement flags, including
  any additional choice reported by the refusal, such as `--without-copy` or `--ack-entitlement-change`.
  Never apply those flags automatically.
  A promote refused because some installs would get no safety copy is not `waiting`: it fails, and its
  message lists the installs and the `--copy-skipped` command a person runs from their own sign-in.
- Without `--promote`, a successful push exits 0 with `waiting` and `["promotion"]` or
  `["admission"]`. It leaves the channel alone.
- `failed` (exit 1 for build, promotion or review-read errors) means completion could not be
  confirmed. A lost response can follow a successful write. Check the channel before retrying.

Outside a review, `review` is `null`. For `live` and `failed`, `needs` is empty.

**Push refuses a UI that nothing would serve.** A front end ships as native assets: the push
runs your declared `build`, hashes the output and uploads it to the runtime's asset store.
Undeclared, `app/` is never built and never uploaded, and the deployed app answers the
API on `/api/*` and 404s on `/` — a deploy that looks entirely successful. So when
`app/index.html` exists (Vite's own entry marker, and what the scaffold writes) but there is
no `assets` block in either vocabulary — `runtimeNeeds.assets` or a hand-authored
`wrangler.jsonc` — and no inlined-assets module under `src/`, the push stops before uploading
anything. The inlined-assets pattern counts as served whether or not it has been built yet: the
check accepts either an `assets.generated.*` module under `src/`, or source that **imports** one.
The module is usually build output and gitignored, and this check runs before your declared
build, so on a fresh checkout the import is the only evidence there is. The fix for a genuinely
undeclared UI is the declaration it prints:

```json
"runtimeNeeds": {
  "build": "vite build app",
  "assets": {
    "directory": "app/dist",
    "notFoundHandling": "single-page-application",
    "runWorkerFirst": ["/api/*", "/internal/*"]
  }
}
```

`runWorkerFirst` must list **every** worker-owned prefix: with single-page-application
handling, a prefix missing from it answers `index.html`, so the app reports parse errors where
it should report denials. If the app is deliberately not part of this deploy — a mock, a
fixture, or built and deployed elsewhere — `--allow-unserved-ui` says so and the push proceeds.

**An app is one pnpm package.** `app/` belongs to the app's root package: its dependencies
sit in the root `package.json` and it builds with `vite build app`, or it is a member listed in
the app's `pnpm-workspace.yaml`. It never has a lockfile of its own. A `package-lock.json`,
`npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml` or `bun.lock` below the app's root makes
its directory a separate project that the root `pnpm install` leaves empty,
so `push` and `push --check` warn about it now, naming the file, and a later version refuses it. `node_modules` and dot directories are not
read.

**Push runs the layer rules.** Before anything is built, `push` runs
[`boundary-lint`](/concepts/modules) over your source and refuses on a violation — data access
is `ctx.sql`, capabilities come from `ctx`, another module's tables are private, time is
`ctx.now()`, and an error from a published module is caught only inside `ctx.atomic`. These are the rules the
platform states as mechanical, so they run where your code actually reaches production rather
than only in a CI job you may not have wired. It reads the same `boundary-lint.config.json`
the standalone linter does.

Two cases are a **note, not a refusal** — a push whose only fault is an unusual layout has to
stay pushable — and both say what went unchecked, so a partial pass never reads as a clean
one:

- **No module code found.** Nothing was checked; point the linter at your sources with
  `boundary-lint.config.json` (`{ "packages": [{ "src": "src" }] }`).
- **Published modules declared but not resolvable** under `node_modules/@substrat-run`. Everything else
  was checked, but R5 (another module's tables are private) has no ownership map to check
  against, so it passed over your SQL without looking.

`--skip-lint` skips the local preflight. Platform builds still run the authoritative layer checks.

**The platform runs your schedules.** On a hosted deploy, an app's declared `schedules`
need a timer inside its own deployment: a
[`defineScopeSweeperDO`](/reference/adapter-cloudflare) class, bound as a Durable Object.
You no longer write one. When any module declares a schedule, including a published module you compose
whose schedules your own source never names, and your worker entry exports no sweeper, the
platform adds one at upload: the class `SweeperDO`, bound as `SWEEPER`.
`mountPlatformSurface` gives it your worker's scope host, and adds each scope it provisions or
reconciles to the sweeper's list (the roster), and removes each scope it deletes. Upgrade
`@substrat-run/vertical-host` if it predates this; the push says so. Before it uploads, the
push also checks that the control plane it targets says it adds the sweeper. A control plane
that doesn't say so is too old to add one, and the push refuses. The control plane decides
once, when a version is pushed, and records it with the version. Promoting or rolling back a
version reuses that record, so it can never be refused over the sweeper.

A worker that exports its own `defineScopeSweeperDO` keeps it. The push reads the export from
your entry's source, following relative re-exports, and sends its name with the version, and
the platform adds nothing. Keep the class bound as a store
(`{ "binding": "SWEEPER", "class": "SweeperDO" }`) and call `noteScope` from `onProvision`, as
before.

To move from your own sweeper to the platform's, delete the export, its store and the two
hooks, once the control plane you push to supplies one (the push checks). The platform's sweeper has the same class name, so a deployed app keeps its
sweeper's state, its scope list and its scheduled alarm. An app that wired its own under
another class name should keep it: switching would be a class rename, which no upload performs.

The push refuses only where the schedules would still never run: an exported sweeper no store
binds, a `SWEEPER` binding or `SweeperDO` class used for something else, or a vertical-host
too old to hand the platform's sweeper its host. `push --check` makes the same check. If a
sweeper you wired in some other shape already runs them, `--allow-unswept-schedules` says so
and the push proceeds.

**Push judges declared scope stores before it uploads.** A tree that declares `scopeStores` in
`runtimeNeeds` has each one checked against the scope-store **registry** — the drivers the
platform knows — before any upload, so a refusal costs no build. The CLI reads that registry
from the control plane the push goes to, and falls back to the CLI's built-in registry only when
the plane answers `403` (a builder's routes are default-deny) or `404` (a plane without the
route). A network failure, a `5xx` or a malformed answer stops the push instead, since the push
would fail on the same plane a moment later. This is a pre-check: the control plane judges again
on upload and stays the authority. A tree declaring no scope stores asks the plane nothing.

`--store-drivers <file.json>` judges by your own registry instead: a JSON array of registrations,
held to the same schema the plane's are. On a push it replaces the plane's registry, so nothing
is read from the plane; on [`push --check`](#push-check-the-local-gate-without-pushing) it
replaces the built-in one. Use it for a fork or a driver the platform registry does not hold yet.

Before upload, `push` warns on stderr when a module's `entitlementKey` differs from the
bare app slug (`team/todo` expects `todo`). An install can succeed but leave operations
without their required entitlement. Published module keys and tenant-provisioner plan keys
are allowed. The server checks registry collisions and the separate deployment entitlement list.
The warning leaves the exit code unchanged. Push checks literal manifest keys in local imports
of `substrat.permissions` without executing the app. `push --check` also checks computed keys
on the loaded modules, naming the permissions entry when the declaration file is unknown.

**A plugin for inside its host app.** An app whose model says `plugin: true` can have its release carry its module
for the host's own script as well:

```json
"plugin": { "inside": true, "roles": { "member": ["writer"] } }
```

`roles` says what each of the host's roles is worth in this app; a role it does not name gives nothing. The push
packages the module from the `@substrat-run` versions the app pins, and adds it and a small facts file to the
release. It is refused if the app's `rolesFromMaster` maps those roles otherwise, if the app's own files read
`ctx.personProfile`, if the packaged module is over 4 MB, or if the platform does not take one yet. The app itself is served as before. **No host loads
such a module yet**, so there is nothing to gain from declaring it today.

#### `push --check` (the local gate, without pushing)

```bash
substrat push --check           # layer rules + the declared permission surface
substrat push --check --json    # the same surface as data, for a CI diff
```

Checks the tree **locally** and stops there: the layer rules, then your declared
permission surface — resolve `"substrat": { "permissions" }`, import the entry, derive the
registry, print every key with the module that declares it and its description, every role,
every entity-grant shape, and the digest promotion compares. It needs **no login and makes no
registry request**, so it belongs in a pull-request job. Scope stores are judged by the CLI's
built-in registry; `--store-drivers <file.json>` swaps in a registry of your own, which is how a
target plane's validation is reproduced offline. A configured Wrangler build command
still runs locally and may make its own network calls:

It also bundles the Worker entry under workerd export conditions and refuses static, dynamic,
or CommonJS imports of Node builtins that its compatibility flags do not provide. This includes
imports in dependencies and imports behind a `typeof` guard. The error traces the path from the
entry to the builtin. Remove the Node dependency, use a Worker-compatible API, or declare
`nodejs_compat` when the Worker actually requires it. `nodejs_als` permits only
`node:async_hooks`. A single tested Worker crypto fallback in `tweetnacl` has an exact-match
allowance; there is no general guarded-import exception. `push` and `preview` apply the same
check before upload.

```text
permission surface — helpdesk: 19 key(s), 7 role(s), 1 entity-grant shape(s)

keys:
  conversation:read   [@acme/helpdesk]  See every conversation in this desk
  …
digest: 3a1e93e81599723a94ebaaa4d1b356b4  (digests.permission — the promotion checkpoint compares this)
```

Three things break a push and all three are otherwise silent until the moment you deploy: the
pointer is missing or names a file that has moved, the entry stops exporting `permissions`, or
the entry cannot be imported outside your app's runtime (a worker-only import, an
import-time side effect wanting a live host). Each one exits non-zero here with a message
naming the pointer — which is the whole point of having the command: gate the surface with the
CLI, not with a second implementation of the derivation and not by importing the CLI's build
output.

`--json` prints `{ registry, digest }` and nothing else on stdout (the gate's notes and any
configured build command's output move to stderr), so
`substrat push --check --json > permissions.json` is a diffable artifact.

`--check` (and `push`, and `preview`) also reads the worker entry and the modules it imports for
`https://host` literals and `new URL('https://…')`, and warns about each host
`"substrat": { "outbound" }` does not cover, with the file, the line and the line to add — the
egress worker refuses such a call at run time. `--strict` makes it an error. A declared host no
literal names is only a `note:`. It is best effort: a host built at runtime or read from config is
not found. See [declared outbound hosts](/guide/deploying#declared-outbound-hosts).

The CLI POSTs a source snapshot to `{cp}/verticals/{slug}/deploy`, and refuses before that if
the snapshot has no `pnpm-lock.yaml` at its root. The platform persists its revision, runs
`pnpm install --frozen-lockfile`, runs your configured build command and bundles the Worker.
It reads the declared surface and computes the release digests. The slug is
**bare** — the control plane forms the registry id `<workspace>/<slug>` from the workspace you
push as (see [the prefix](/guide/deploying#the-workspace-prefix)). The version lands
**pending**; admission is a separate, human step.

**The first push of a project** has no pin yet, so the CLI asks — once — and offers to write
the answer into `package.json`, where it's reviewable and shared with every teammate and CI:

```
$ substrat push
this project has no pinned workspace. you belong to:
  1. acme-co   (Acme Co)
  2. side-org  (Side Org)
push as [1-2, enter = 1]: 1
pin 'acme-co' in package.json so this project always pushes there? [Y/n]: y
✓ pinned — package.json now carries "substrat": { "tenant": "acme-co" }
authenticating with browser session (workspace acme-co)
pushing acme-co/helpdesk@0.1.0 (Helpdesk) …
```

It never falls back to the workspace stored at login: the first push of a slug **claims** it
for a workspace, so a machine-wide default silently pointing at the wrong one would claim it
for the wrong owner. A non-interactive push (CI) with no pin refuses instead of guessing.

### `promote`

```bash
substrat promote helpdesk --version 01J… --ack-migrations --review 01J…:5f3c…
```

Points **`prod`** at an **admitted** version — a rebind of the live scope(s) to new code, same
data. `prod` is the *only* channel, so `--channel` defaults to it; a promote to anything else is
refused with a pointer at [`preview`](#preview). For an app you own privately this is
self-serve, prod included; a **listed** app's prod promotion is a staff decision (the
marketplace gate). A promote whose permission or migration digest differs from what is live is
refused until you acknowledge the diff (`--ack-permissions` / `--ack-migrations`). The refusal
prints the permission diff and each migration the version adds on top of the live one, with its
SQL, and each Durable-Object class it adds or removes, which cannot be taken back once served, so
the flag answers something you have read. `--review-only` prints the same review without promoting,
and asks for exactly the flags the promote would. A version pushed before migrations were carried
in the manifest says its SQL is not available, and so does one whose push left its SQL out because it
is over what a manifest carries: the platform has no migrations to compare for either, so a promote
to or over it always asks for `--ack-migrations`.

The refusal also prints a `--review <token>`: the review those diffs are, bound to the version prod
pointed at when they were read. Re-run with it. If prod moved since, the promote is refused as
stale and the current diffs are printed with a new token. An acknowledgement of a changed
permission or migration digest without a token is refused; CLI 0.45.0 or later supplies the token. See
[An acknowledgement answers one review](/guide/deploying#acknowledgement-answers-one-review).

A release that changes which entitlement key its installs grant (a key dropped and another added,
as when a declaration moves to the app's own slug) is refused while a workspace it would move
holds only the old key. After such a promote every operation of that workspace's installs would
answer `not_found`. The refusal prints the `substrat entitlements grant <key> --tenant <id>` that
clears each of your workspaces, and counts the others. Grant the key, promote again, then run
`substrat scope provision <scopeId>` for each install. `--ack-entitlement-change` promotes anyway,
for a workspace whose key you cannot grant yourself.

A version that changes the database of a private app is released only after the platform has copied
each install's data, and the promote prints the copies it took. When a copy fails the promote is
refused, nothing has changed, and the refusal prints a command with `--review` and `--without-copy`. The review
must still match the channel, including when nothing serves yet. If the original command had
no review binding, the suggested command drops its earlier acknowledgements. Production may
have moved, so the gate asks again about changes that need approval. The waiver
releases the version without one and is recorded with the acknowledgements. An install whose script
serves a copy that holds none of its data cannot be copied at all: the promote is refused, nothing has
changed, and the refusal lists every such install and prints the command with `--copy-skipped <id,…>`
that names them. Run it yourself, signed in as a person: the control plane refuses that flag from a
push token, and `--without-copy` does not stand in for it. An install not named refuses the promote again.
A release that takes no copy at all (a listed app's, one into an earlier major, or a platform app's past
the number of installs one promote copies) is refused the same way when it changes the database. The
refusal gives two counts, installs and teams, and prints the command with `--no-copy <installs>:<teams>`;
if either count has grown when you run it, it asks again. The release also prints how many installs of
other teams it copied, and how many suspended and archived ones it did not copy (an
app built with `@substrat-run/adapter-cloudflare` older than 0.308.0 may migrate one before it is active again,
without a copy). `--without-copy` covers
your own installs only: other teams' go without a copy when you acknowledge their counts too. See
[a release that changes the database](/guide/deploying#copy-before-the-release).

For a non-production environment — test, canary, a PR preview — you do **not** promote a second
channel; you run the version against a scope with data. See [`preview`](#preview),
[`scope bind`](#scope-bind), and the [Environments & previews](/guide/environments-and-previews)
guide.

### `versions`

```bash
substrat versions helpdesk
# VERSION  ADMISSION  CHANNELS      ID
# 0.2.0    admitted   prod          01J…
# 0.1.0    admitted                 01J…
```

Lists an app's versions (newest first), each one's admission state, and whether `prod` points
at it. The same view is in the dashboard's **Deployments** tab.

### `dashboard`

```bash
substrat dashboard apps                          # this workspace's apps, with their ids
substrat dashboard apps/01J…/members             # one app's members, roles and open invites
substrat dashboard apps/01J…/traffic?hours=24    # its traffic
```

Reads one of the dashboard's team routes (`/api/teams/{teamId}/…` in the dashboard's API) and
prints the answer as JSON, as the person your `substrat login` signed in: what it prints is what
your own dashboard page shows. The team defaults to your workspace (`--tenant` picks another),
and the dashboard to the one paired with your control plane (`--dashboard <url>` or
`SUBSTRAT_DASHBOARD_URL` for any other).

It reads and nothing else: the dashboard refuses any other method with this login, so an
invite, a setting or a retry is made signed in to the dashboard itself. A service token is not
a dashboard login, so the command needs `substrat login`. The Substrat pane in Claude reads an
app's traffic, people and settings this way.

### `preview`

```bash
substrat preview create . --tag pr-42          # push this tree, fork prod, serve the pair
substrat preview create . --tag test --ttl none --empty   # a pinned, source-less environment
substrat preview ls
substrat preview delete --tag pr-42            # reap it (idempotent)
```

Creates a **preview** — a scope with data bound to a version, at its own `--<tag>` hostname. This is
the non-production environment primitive: `create` pushes the working tree, forks the app's prod
scope (or provisions an `--empty` clean-room scope), binds the pushed version, and mints the URL.
Re-running the same `--tag` **rebinds** onto the same fork and **renews** its TTL. On a host with a
per-version resolver, routing between distinct version deployments copies the data before binding;
unchanged routing and co-located incoming versions need no copy. Migrations roll forward on the
same data, but writes during a copy may be lost (see
[what a push copies](/guide/environments-and-previews#previews-the-non-prod-primitive)).
A fork or a copy too large for one request runs in the background: `create` prints its progress
and waits until the preview is ready, for up to six hours. A poll that fails as a gateway or the
network fails, or with a `500` that names no reason, is polled again, up to ten in a row; past
that, `create` stops waiting and says the copy may still be running. If the CLI stops waiting (its CI job is
cancelled, say), the preview is left as it was: a new one is not ready, and one being updated keeps
serving the previous push. Running `create` again pushes a new version, whose copy starts over and
replaces the one left running. A copy that fails, or that a newer push, a refresh or a delete
stops, ends `create` with the reason (a `409`), and `create` never starts the copy over by itself:
only running it again does.
If two creates of the same version reach the same preview before either copy job starts, the
destination keeps the first staged copy. The competing request receives `503` while that first
page is being staged; the CLI retries this transient response. Once the winner's job is visible,
the competing request receives the usual `202` progress answer and polls that job. If the short
`503` retry window ends first, rerun `create` after the active copy finishes. A failed, cancelled
or superseded job discards its own staged copy. A stage whose job record is lost can be reclaimed
only after the six-hour copy limit plus its lease safety margin.
A fresh fork copies prod whole unless told otherwise. `--sample <n>` copies the newest `n` rows of
each table, among those whose parents it copied, and the events, attachments and grants about
them. `--max-rows <n>` counts the rows a fork would copy before it starts, and refuses it (`413`,
with the count and the largest tables) above `n`. With `--max-rows`, `--sample-over-cap <n>` copies
that sample instead of refusing. All three shape a fresh fork only: a push to an existing preview
carries the preview's own data. See
[copying less than all of prod](/guide/environments-and-previews#copying-less-than-all-of-prod).
`--refresh` starts from a clean fork, and stops a copy still running, though not a newer push's:
a refresh of an older version is refused as superseded, as any create of one is. On a named
environment it is refused: a push never replaces one or its data, which go only with
`substrat environment rm <name> --delete-data`. `--ttl` defaults to `72h`; `--ttl none`
**pins** the preview until you delete it. Default preview pushes use a semver *prerelease* label, so
they never advance the release version your repo owns. Because `create` is a push, it takes push's
own overrides: `--skip-lint`, `--allow-unserved-ui` and `--allow-unswept-schedules` mean the same thing here as they do there.
A `--tag` that names one of the app's [environments](/guide/environments-and-previews) is judged by
the permission and migration checkpoints against the version that environment serves: its preview's
bound version, or its own script's once `environment serve` gave it one. A push that changes either
is refused (`409`, `environment_checkpoint`) before anything is copied, and the CLI prints the diffs
and a `--review` token. Answer it with `--version-id <id>`, the version the refusal named, which is
bound without pushing again, plus the `--ack-permissions` / `--ack-migrations` it needs and
`--review <token>`. The acknowledgement counts for that push in that environment alone. A tag that
names no environment takes no acknowledgement.
`--keep-world` is for a seeded preview (its sample world seated, as the builder studio pushes it) whose
world build never recorded its end, which a named environment refuses pushes over rather than discard its
data. It closes that build and keeps every record as it stands, with the people seated again. It builds
nothing, so add what is missing through the app. With no build left open there is nothing to keep: the push
is refused (`409`) and nothing in the preview's world is seated, built or changed, so a preview that was never
seeded is not seeded by it. A new preview is built as any is. A build left open that seated nobody never wrote
a record, so the world is built. It implies `--empty`, and takes neither
`--refresh` nor `--source-scope`. The app must run `@substrat-run/vertical-host` 0.286.0 or later.
Full workflow — sticky-per-PR + per-build URLs,
a long-lived test environment, the release candidate — in
[Environments & previews](/guide/environments-and-previews).

### `environment`

```bash
substrat environment ls                          # production, then each named environment
substrat environment add test                    # name the pinned preview tagged 'test'
substrat environment serve test --version <id>   # serve a version on the environment's own script
substrat environment effects test own-connections   # or 'recorded-connections', or 'none': inert
substrat environment rm test                     # take the name off; the preview stays
substrat environment rm test --delete-data       # reap it, and delete its own script
```

Production is every app's environment and is never stored. A **named environment** is a name over a
pinned preview: create one with `substrat preview create . --tag test --ttl none`, then `add` it.

`serve` serves a version on the environment's own script, in place: the first serve moves the
environment's data there once, and later ones (and `preview create --tag <name>`) move only the
version. A permission or migration change against what the environment serves is refused until
acknowledged on this command (`--ack-permissions`, `--ack-migrations`, `--review <token>`);
production's acknowledgement does not count. `rm --delete-data` reaps the preview first and then
deletes the script the environment served from, which cannot be undone. If another scope, a copy or
a rollback point (one left on a script kept for a newer major included) still needs that script, the
whole removal is refused before anything is reaped; run it again once that is cleared. A script that
cannot go after the reap (storage that could not be wiped) is kept, and the answer names it. Without
`--delete-data`, an environment that serves from its own script keeps its name.

`effects` gives the environment connections of its own (a provider's sandbox account) or takes that
back; it never uses production's. `record <name> <app> <file>|--remove` and
`pair <name> <app> <env>|--remove` decide what the environment's calls to another app reach when
that app has no environment of the same name; both are answered only once the platform switches them on.
`connector-recording <name> <provider> <file>|--remove` keeps a
[scrubbed recording](#recording-scrub) of a connector's calls with the environment, one per
provider and at most 128 KiB each. The headers and bodies your connector sent are not kept, since
nothing reads them back. A recording that was not scrubbed is refused, and production holds
none. With `effects <name> recorded-connections` those recordings answer the environment's connector
calls and nothing is sent to a provider; it too works only once the platform switches it on. Every
subcommand takes `--slug <s>`, defaulting to the project's. The workflow is in [Environments &
previews](/guide/environments-and-previews#named-environments).

### `scope bind`

```bash
substrat scope bind <scopeId> --version <versionId> [--snapshot]
```

Pins **one** scope to a version of the same app — the per-scope rollout primitive. A prod
promote cascades every tenant scope; `scope bind` moves a single one, which is how you canary
*tenant A first* or advance a long-lived test scope on each merge (the generated workflow's
[`SUBSTRAT_TEST_SCOPE_ID`](#init) step). `--snapshot` forks the scope's data before a migration-crossing bind (the rollback
point). A scope that runs on its bound version's own deployment, such as a preview or a test
environment forked from one, has its data copied before binding when routing moves between distinct
version deployments and the host has a per-version resolver. Unchanged routing and co-located
incoming versions need no copy. Writes during a copy may be lost. A pending (unadmitted) version
is refused unless the scope is a preview. The preview of a named environment is judged by that
environment's checkpoints, and `scope bind` sends no acknowledgement, so a bind that changes its
permissions or migrations is refused: push it with `preview create --tag <name>` instead.

### `scope rebind`

```bash
substrat scope rebind <scopeId> --to <vertical> --ack-migrations --review 01J…:5f3c…
```

Moves **one** scope onto a different app's serving version: the data is exported from the
script the scope runs on, restored onto the target's serving script, and then the route and the
version pointer move together. The old copy is deleted once the move is confirmed, so take a
snapshot first if you want a way back. Staff may rebind any scope; a workspace's own credential may rebind
one of its own scopes, between apps it can see (its own, or listed). A CI push token cannot.

The two apps' migration histories are independent. When their migration digests differ, the
rebind is refused and prints what it would apply: each migration the target's serving version
carries over the version the scope is bound to, with its SQL and what it declares it moves or
discards (the SQL only when you own both apps; otherwise it says the digests differ). It also
prints a `--review <token>`. Re-run with `--ack-migrations` and that token. If
either app has been promoted since, the rebind is refused as stale and prints the current
migrations with a new token. `--ack-migrations` without a token is refused; see
[A rebind answers one review](/guide/deploying#a-rebind-answers-one-review).

### `scope domain`

```bash
substrat scope domain <scopeId> --domain test.app.example.com [--surface app]
```

Binds a **custom domain** to any scope you own — not just a prod app, but a preview or a long-lived
test environment. The hostname resolves to the *scope*, and the router serves whatever version that
scope is bound to, so a custom domain on a [pinned test preview](/guide/environments-and-previews#tracking-main)
gives it a stable address like `test.app.example.com`. It walks the same DNS-validation + certificate
issuance as a prod domain (`verifying` → `active`); publish the CNAME/TXT it prints, then
[`substrat hostnames verify <hostname>`](#hostnames) re-polls. A scope carrying a bound domain is
protected from reaping while it resolves.

### `hostnames`

```bash
substrat hostnames helpdesk                    # list an install's hostname bindings
substrat hostnames bind helpdesk --surface app [--domain d] [--scope <id>]
substrat hostnames verify test.app.example.com    # re-poll a custom domain's DNS/cert issuance
substrat hostnames unbind test.app.example.com    # remove a binding
```

The install-addressed view of the hostname map. `hostnames bind` attaches a hostname to a named
install (by app slug, `--scope` to disambiguate); `verify` and `unbind` are hostname-addressed
and work for a hostname on **any** scope, including one attached with [`scope domain`](#scope-domain).
A platform hostname (`--surface` with no `--domain`) is live immediately on the wildcard cert; a
`--domain` custom hostname walks DNS validation. To attach a custom domain to a bare scope id (a
preview, a test env), reach for [`scope domain`](#scope-domain) instead.

### `install` / `update`

```bash
substrat install helpdesk --json                       # {"app_scope_id", "hostname", "status", …}
substrat install helpdesk --name "Support" --config AUTH_PROVIDER=oidc --config OIDC_ISSUER=https://id.example.com
substrat install helpdesk --people-master <scopeId>    # when more than one install could supply its people
substrat install <plugin> --host <scopeId> --use <contract>=<scopeId>
substrat update helpdesk                               # the one install of helpdesk, or name it by scope id
substrat update <scopeId> --ack-export-break
```

Both commands require a personal sign-in with permission to manage apps in the selected workspace.
Owners, admins and members have this permission. Viewers cannot install or update apps.

Choose an app this workspace owns with a `prod` version. The command checks its declared settings.
If it needs you to choose a people provider, plugin host or contract binding, it lists the
available installs and the flag to use. A new install requests an owner seat for your verified address. An app that needs a sign-in
issuer it does not configure itself is refused with the `--config` pair to pass.

A workspace has one install of an app. `install` refuses a second one and names the `update` that
moves the first. If installation stopped before binding the version, rerun `substrat install`
with the same options. The retry finishes the existing install. When it skips provisioning,
`ownerSeat` is `unknown` because the earlier reservation cannot be verified.

`update` moves an install to the version its app's `prod` points at, and says so when it is
already there. A move that would drop something another app reads is refused with that list, as
`promote` refuses; `--ack-export-break` moves it anyway. A slug names the workspace's one install
of that app; with several, name the scope id `substrat installs <slug>` prints.

### `entitlements`

```bash
substrat entitlements list                                  # a workspace's entitlement keys
substrat entitlements grant reports                                  # grant a key
substrat entitlements grant seats --plan pro --quota 10 --expires 2027-01-01T00:00:00Z
substrat entitlements revoke reports                                 # withdraw a key (staff)
```

`--tenant <id-or-slug>` picks the workspace (the default from `substrat login` otherwise). `grant`
and `revoke` print the workspace's resulting keys, with plan, quota and expiry. The rules are the
control plane's, and a refusal is printed as it words it: a workspace credential can grant only keys
an app it can install declares and no plan fields (`--plan`, `--quota`, `--expires` are staff),
and `revoke` is staff-only. A key containing a slash (a legacy `t-…/name` grant) is passed as written.

A grant or revoke changes the workspace's list at once, but a running install reads the keys
projected into its own scope. The platform reconciles each of the workspace's active installs to
deliver the change, right after a grant or revoke made here, and again on its scheduled pass for an
install that was not reached or a change made another way. `substrat scope status <scopeId>` lists
the scope's projected keys next to the workspace's and names any that differ, and
`substrat scope provision <scopeId>` applies them by hand. A preview takes them at its next push.

Its `schema` lines say how many of the running version's migrations the scope has recorded, and
name those it has not. The app is asked for this when the command runs. A scope migrates on its
next use, so a missing migration is not by itself a failure. `unknown` comes with the reason.

### `publish` / `unpublish`

```bash
substrat publish helpdesk      # request a public-marketplace listing — staff reviews
substrat unpublish helpdesk    # remove the listing (staff)
```

`publish` is a **request**: any owner may ask, and a Substrat operator reviews before the
app is listed — once listed, every tenant can install it from the catalog. Flipping the
listing itself is staff-only, so `unpublish` works for staff and is refused for builders.

### `store-driver publish`

```bash
substrat store-driver publish --driver <d> --dir <dir> --entry <driver_x/…/module.py> \
  [--commit <sha>] [--wait <90s|30m|2h>]
```

**Staff only**, and made from a person's sign-in (`substrat login`): the control plane refuses a
service token for a write. It is `store-driver upload`, a wait for approval and `store-driver
rollout` in one command, over the same routes:

1. **Upload** the driver's package from `--dir` (`--entry` names its module; `--commit` defaults
   to the tree's git commit). The release is named by its sha256; identical bytes are the same
   release.
2. **Wait for approval**, polling for up to `--wait` (a number and `s`, `m` or `h`; the default
   is not to wait). The command **never grants an approval**: a staff person approves those bytes
   separately, with `store-driver approve`.
3. **Roll out** to the fleet after a canary. A large fleet takes more than one request; the
   command keeps going, and stops with an error if the rollout walks no further in three requests.

**Waiting for approval is not a successful publish.** If the release is not approved within
`--wait`, nothing is rolled out, the command prints the approval step and exits **2**. Approve
it, then run the same command again. Running it again is always safe: it finds the stored release,
reads the approval, and continues a partial rollout; if the driver already runs those bytes it
says so and exits 0. Any other failure, such as a rollout that ends in a state other than
`good`, exits non-zero.

`upload`, `approve`, `revoke`, `rollout`, `rollback`, `status` and `rebuild` are the individual
steps; `substrat --help` lists their flags.

An approval records facts about the release that stay fixed for those bytes. One of them is its
`--schema`. A driver that rewrites its own level-0 foundation in place when it wakes a store also
records `--foundation`; a driver without a foundation leaves it out. A rollout, rollback or rebuild
that would move a script to a release with a lower schema or foundation than the one it runs is
refused. So is a release whose canary reports a foundation other than the approved one.

### `scope pull`

```bash
substrat scope pull <scopeId> [--full] [--out <dir>] [--tenant <id-or-slug>]
```

Brings a scope's data to your local inner loop ([snapshots](/concepts/snapshots)): downloads
the scope's dump from the control plane and, for a scope without
[scope stores](/concepts/scope-stores), writes a **real SQLite file** —
`.substrat/<tenant>__<scope>.sqlite`, the exact file shape
[`adapter-sqlite`](/reference/adapter-sqlite) stores scopes in, so a local harness runs the
identical app against it. On node < 22.13 (no `node:sqlite`) the dump lands as JSON with
a notice instead.

A full pull of a scope **with** scope stores writes no `.sqlite`: a SQLite file holds only the
scope's tables, so the pull is written as `.substrat/<tenant>__<scope>.dump.json`, and a
`.sqlite` an earlier pull left for the same scope is removed. `substrat scope restore` restores
that file, stores included. A local harness loads it with `adapter-sqlite`'s `importScope`, on a
host whose `scopeStores` binds a runner of the same driver for each store the dump names; a store
the host does not bind is refused before anything is written.

The pull crosses the platform's trust boundary on purpose, so the server side is the gate:

- **Pseudonymized by default** — a column or payload field whose *name* the PII heuristic
  recognises (`email`, `phone`, `postal`, `street`, `city`, `name`, `external_id`) gets a
  deterministic fake value of the same kind, stable across the whole pull so joins and
  timelines still line up. Free text (`note`, `description`, `body`, `comment`, `message`,
  `subject`) and national identifiers (`ssn`, `personnummer`) get the literal `[masked]`
  instead: there is nothing honest to generate for either. A column the heuristic does not
  recognise is not touched, so the file stays personal data — ids and numbers pass through
  too, which is what keeps the copy debuggable. `--full` is the explicit break-glass for
  full fidelity, and the CLI prints a treat-as-production warning.
- **What is not in it** — stored idempotency results and job records; errors, a queued request's
  result, link labels and file names are emptied, and so is every cell holding bytes. A copy loaded from the file runs a repeated
  client call again and has no jobs. Event and request payloads keep every field whose name is
  not recognized. A masked file is for looking, not for putting back.
- **Ids are kept as they are** — the platform's ids, table names and the ids inside references
  (`type:id`). An app that uses an address as an id shows it in a masked file.
- **Not restorable over a live app** — the file carries a `substrat_masked_copy` table saying what
  it is. Restoring it over a live app is refused and nothing changes: ask support, who can see what
  can be restored. It loads into a preview, a named environment or a local world. An install in
  another deployment of the platform (a test plane's app) is a live app there too, so a masked
  file goes into a preview of it.
- **Audited** — every pull writes an access-log entry against your actor.
- **Jurisdiction-checked** — a scope pinned tighter than `global` is refused: pulling would
  move its data outside the pin.

One-way by design: you pull and diverge; nothing syncs back.

## JSON for builder tools

Append `--json` to these commands. On success stdout is one JSON value, with diagnostics
on stderr. Lists are arrays, including `[]` when empty. Credential values are omitted.

- `whoami` returns `{user: {id, email}, tenants: [{id, slug, name, dashboardUrl}]}`.
  An unavailable email or dashboard link is `null`.
- `login --list` returns `[{controlPlaneUrl, defaultTenant, active, kind}]` in origin order.
  The default workspace can be `null`. The current environment has `active: true`.
  Credential kind is `session`, `service`, `both` or `none`. Listing does not test the credentials.
- `installs <slug>` returns `[{scopeId, name, status, hostname, createdAt}]` newest first,
  excluding forks. Filter out `status === "archived"` to hide archived installs.
  The hostname is `null` when no active binding is known. Creation times retain the full timestamp.
- `hostnames <slug>` returns an array of bindings. `hostnames verify <hostname>` and
  `hostnames bind <slug> --surface <surface>` return one binding.
  Each has `{hostname, scopeId, surface, canonical, status, statusNote, validationRecords}`.
  The note can be `null`. Publish the DNS entries in `validationRecords`, an array of
  `{type, name, value, status}` with type `CNAME` or `TXT` and nullable status.
- `entitlements list` returns `[{entitlementKey, plan, quota, expiresAt}]`.
  Unset plan, quota and expiry are `null`.

Exit **3** means no signed-in identity or no configured login. Exit **4** means a stored
browser identity was rejected or expired. If a workspace request returns 401 but the
identity is still valid, the command exits 1. Check the workspace selection with `--tenant`.
The original request is never replayed to check a session. A service token alone has no browser identity.
When the identity endpoint returns no user, `whoami --json` emits `{"user":null,"tenants":[]}`
with the corresponding exit code. A missing login or failed request can leave stdout empty.
Check the exit code before parsing. `login --list --json` succeeds even with no saved logins.

## Auth resolution

At request time the CLI resolves, in order:

- **Credential** — explicit `--token` / `SUBSTRAT_SERVICE_TOKEN` (a service actor, for CI) → the
  stored browser session for the resolved control plane (sent as `Authorization: Bearer`) → its
  stored service token.
- **Control-plane URL** — `--cp` → `SUBSTRAT_CP_URL` → the current stored environment
  (`substrat login --use`). `substrat login` itself defaults to `https://console.substrat.net/api`.
- **Stored login** — the one kept for that URL's control plane (matched by origin, so a path or
  a trailing slash does not matter). A login stored for one control plane is never sent to another.
- **Workspace** (browser session only) — sent as `x-substrat-tenant`. For **push** it is the
  *project's* choice: `--tenant` → `SUBSTRAT_TENANT` → `"substrat": { "tenant" }` in
  `package.json` — never the stored login default, because the first push of a slug **claims**
  `<workspace>/<slug>` for whatever workspace resolved. With no pin, an interactive push lists
  your workspaces and offers to write the pin; a non-TTY push refuses. Other commands
  (`promote`, `scope pull`) fall back to the workspace stored with that control plane's login.

You are always authenticated **as yourself** — a push is attributable to the human or service
that ran it, never a hand-picked actor.

## Config file

`~/.substrat/config.json`, written `0600`, one login per control-plane origin:

```json
{
  "current": "https://console.substrat.net",
  "environments": {
    "https://console.substrat.net": {
      "controlPlaneUrl": "https://console.substrat.net/api",
      "bearerToken": "…",        // a browser session (per-human)
      "defaultTenant": "acme-co" // the workspace promote/scope act for (push pins one per project)
    },
    "https://<test console>": {
      "controlPlaneUrl": "https://<test console>/api",
      "serviceToken": "…"        // a machine credential (CI)
    }
  },
  "controlPlaneUrl": "https://console.substrat.net/api", // the current login again, for
  "bearerToken": "…",                                    // a CLI from before environments
  "defaultTenant": "acme-co"
}
```

The current environment's login is also written at the top level, the only place a CLI from
before environments reads, so an older version pinned in another project keeps working. When
that older CLI signs in, it rewrites the top level and keeps the rest; the next newer command
reads that login back into its environment. A file from before environments is read as one
environment, and the next write adds the `environments` map around it.

It is a home-dir file, never committed to a repo.
