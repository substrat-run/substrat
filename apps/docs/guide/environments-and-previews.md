# Environments & previews

An app you own has exactly **one channel — `prod`** ([the deploy model](/concepts/deploying#the-one-channel-prod)).
There is no `dev`, no `staging`. That is not a missing feature; it is the point. On most
platforms an *environment* is a second deployment — another machine running other code. Substrat
inverted both halves: code is shared and nearly free (one hibernating Durable Object class per
version), and the isolation boundary is the **scope**. So the thing that separates one
environment from another here is *which scope*, not *which deployment* — and a scope with its
own data already has a name and a URL. A second pointer at the same code would add nothing.

So a non-production environment on Substrat is a **[preview](#previews-the-non-prod-primitive)**:
a scope with data, bound to a version, reachable at its own hostname. This page is how you use
that one primitive to get every workflow the old three-environment ladder gave you — and a few
it couldn't.

## The mental model: an instance is `(scope × version)`

Three primitives, and the whole page falls out of how they compose ([preview & snapshots
RFC](https://github.com/substrat-run/substrat/blob/main/docs/architecture/preview-and-snapshots.md) §2):

| Primitive | Mutability | Git analogy |
|---|---|---|
| **version id** → a `deploymentRef` | **immutable** — a pushed build never changes | a commit **sha** |
| **binding** (`bindScopeVersion`) — the scope’s selected version | **mutable** by design | a **branch ref** |
| **hostname** → resolves to a **scope** | stable; names a scope, never a version | a checkout path |

A running app is a **scope bound to a version**, fronted by a hostname. The router resolves
`hostname → scope`, then uses its production serving pin when present, otherwise its bound version’s
deployment. New previews have no serving pin; older previews may still have one, as described
in the existing-pin warning below. The binding alone is not proof of running code.

This is why **prod is already a moving target**: the prod hostname points at the prod scope, and a
[promote](/guide/deploying#promote-to-prod) rebinds that scope to a new version. "test" and "prod"
are the *same shape* — a stable scope + a stable hostname whose binding moves. The only thing that
differs is **what triggers the rebind, and how gated it is**:

- **prod** — the binding moves on an explicit, acknowledged [promote](/guide/deploying#promote-to-prod);
  across a shared app's tenants it cascades.
- **test** — the binding moves through an explicit preview push or scope bind. CI can run
  that step on every merge to `main`; production promotion does not do it.

<InstanceResolution />

## Previews: the non-prod primitive

A preview is a scope with data bound to a version, at its own `--<tag>` hostname. You create and
manage them with [`substrat preview`](/reference/cli#preview):

```bash
substrat preview create . --tag pr-42          # push this tree, fork prod, serve the pair
# ✓ preview 'pr-42' → https://helpdesk-acme--pr-42.global.substrat.run
substrat preview ls
substrat preview delete --tag pr-42            # reap it (idempotent)
```

`create` pushes the working tree (so the bound version is exactly this code), forks the app's
prod scope, binds the pushed version to the fork, and mints a non-canonical `--<tag>` hostname. Two
properties do the heavy lifting:

- **A preview is idempotent per tag.** Re-running the same `--tag` — what a new push to a PR does —
  **rebinds the new version onto the same fork, and moves the fork's data with it**. Successive
  pushes roll their migrations *forward* on the same data, which is the rehearsal that actually
  de-risks a release: the fork accumulates schema changes exactly the way prod will. `--refresh`
  starts over from a clean fork of prod. While a create for a tag is still forking, a second
  create for that tag answers **409** rather than wiping it. If the first create failed, the retry
  normally forks again at once. If it died without reporting back (or could not record its own
  failure), the tag frees itself 15 minutes after that create started. `--refresh` replaces it sooner, and stops a create still running.
  A **named environment** is never replaced by a push: `--refresh` on one is refused, and so is a push
  while an operator has it suspended or archived. Its data goes only with
  `substrat environment rm <name> --delete-data`.
- **A prerelease label never steals a release coordinate.** A default preview push is labelled
  `<pkg>-<tag>.<n>` (a semver *prerelease*), and the registry's `nextVersion` only counts anchored
  `x.y.z` releases — so preview pushes are free: they never collide with, and never advance, the
  version your repo owns. (Pass `--version` to pin an exact label.)

::: warning Moving between deployments copies data; writes during the copy can be lost
On a host with a per-version resolver, a push that moves an existing preview between distinct
version deployments first copies its data, then switches the URL over. No copy is needed when
routing stays on the same script or the incoming version is co-located. When a copy occurs:

- **Anything written to the preview while the push runs may be lost.** The copy is taken before the
  switch, so a change made in between stays behind on the previous version. `preview create` prints
  a `Data:` line whenever it moved data, as a reminder.
- **Each carry copies the whole preview.** A preview holding a lot of data makes that push slower.
  A copy too large for one request runs in the background: `preview create` prints how far it has
  got and waits, and the preview keeps serving the previous version until the copy is done. A newer
  push to the same preview stops an older one that is still copying, and takes over. A create for
  an older version is refused while a newer push's copy is running or being finished, and for 15
  minutes after that push's last call; after that, an older version can be previewed again.
- **Concurrent creates of the same version share one staged copy.** If both reach the destination
  before a copy job is visible, the second gets a retryable `503` while the first page is staged.
  The CLI retries, then receives the usual `202` progress answer once the first job exists and
  polls it. If the short retry window ends first, run `preview create` again after the copy.
  Failed, cancelled and superseded jobs discard their own stages. If a job record disappears
  entirely, its stage is reclaimable after the six-hour job limit plus the lease safety margin.
- **A copy needs its source to hold still.** It reads the source in pages, so a source that takes a
  write between two pages is copied again from the start. One that keeps changing through three
  attempts is refused (`409`) with nothing moved; re-run the push when it is quieter.
- **A failed copy changes nothing.** The preview stays on the previous version with its data, and
  re-running the push tries again. A background copy that fails ends `preview create` with the
  reason; it is never started over without a new push.

- **The previous version's copy is wiped once the switch lands.** It is emptied rather than
  deleted, so binding the preview back to that version later copies the data into it again.
  The settings delivered there are still in place, but the people are not: everyone signs in or is
  invited again. The sample people of a seeded preview are back with its next push.
- **Two pushes to the same preview at once cannot both switch it.** When a retried CI job runs next
  to a new push, the one that finishes second is refused (`412`), its copy is discarded, and
  re-running it moves the data from wherever the first one left the preview. A push that has
  fallen behind never copies over the version the preview is already being served from.

If a write reaches the previous version's copy while the push runs (a request that was already on
its way there), that copy is kept instead of wiped, because it holds something the new version does
not. A later bind back to that version is then refused until platform staff resolve the kept copy.
They either discard it, or restore it forward over the live preview, which replaces what the
preview took since.

The wipe is best effort. A push that fails after it copied the data, but before the switch or the
wipe completes, can still leave a copy behind. Those copies, and the ones left in earlier versions
by pushes made before the wipe existed, are not removed yet
([#1722](https://github.com/substrat-run/substrat/issues/1722)).
:::

Every preview carries a TTL (`--ttl 72h` by default) so an abandoned one is garbage-collected even
if never deleted — and reuse **renews** the deadline, so an actively-pushed preview never dies under
you. `--ttl none` **pins** it until you delete it (see [the test environment](#tracking-main) below).

::: tip Previews are for an app you own
A preview forks *your own tenant's* scope and serves no install, so a builder may preview an app
they own whether it is **private or listed** — publishing widens who may *install*, not who may
preview their own pending code (#513). What a preview will not do is fork a scope pinned tighter than
`global`-jurisdiction, or fork a first-party app you don't own.
:::

### What a fork carries over, and what it doesn't

A fork copies the app's **data**. A setting from the dashboard's **Env** tab also carries to the
preview when both the source and preview versions declare it non-secret with `previewCarry: true`.
The platform delivers those opted-in values on every push. Other settings are not copied and use
the preview deployment's defaults. The preview's database data is retained across pushes. The
per-install **Identity** choice (`substrat:auth`) is handled separately, as described below.

The app's **service accounts** (`substrat.entry.services`) act on the preview too. On every push the
preview is told which accounts your production app recorded, so it acts as the same ones, with the
roles they hold in the copied data: a role you took from one in production stays taken. An account the
pushed version adds is made for the preview alone. Nothing secret is part of this. Production has to
run a version pushed with a `@substrat-run/vertical-host` that can answer; until it does, the push
says which accounts the preview is missing.

Deleting a preview clears the settings delivered into its current deployment; settings
delivered into an earlier deployment can remain in that deployment's tenant store after a
later push and reap.

The login is handled for you when the app signs in at one of **your team's auth servers**. Each create
and each push registers a client **of the preview's own** at that auth server, delivers it to the
preview, and removes the one the previous push used. Deleting the preview, or letting it expire, removes
it too. Your app's own client is never changed, and it never learns a preview's address.

The same auth server is also told to mint tokens for the preview's [MCP endpoint](../concepts/mcp.md),
`https://<app>--<tag>.<base>/api/mcp`, so an MCP client pointed at the preview gets a login page instead
of `invalid_target`. A token for the preview's endpoint is refused by your app's own endpoint, and the
reverse. Deleting the preview (by `preview delete`, or retiring it from the console or the dashboard) or
letting it expire un-registers the endpoint, and your app's registration is never touched. If the registration fails, the preview's login still works: `preview create` says so, and the
next push registers it again.

Any other login isn't copied. For an **external issuer** (Auth0, Keycloak, Supabase, …), `preview create`
tells you so and prints the preview's callback, `https://<app>--<tag>.<base>/api/auth/callback`. The
dashboard shows the same callback on the preview's row. Registering it at the issuer isn't enough on
its own: the platform never copies your app's client secret to a preview.

For a fork, `preview create` includes this settings line:

```text
  Settings: only non-secret Env tab settings explicitly declared for preview carryover are delivered; other settings use the deployment's defaults.
```

### Connections, and what a preview may cause outside

A fork never carries production's **connections** (a Stripe key, a Microsoft 365 tenant, a Fortnox
company, the customer's own storage), and it never uses them: a preview or a fork is never signed a
link to the customer's storage, to read or to upload. A preview causes no outside effects: no mail sent, no payment
opened, no write-back to a provider, no message handed to another app.

A **named environment** (a pinned preview your app keeps as, say, `test`) can be given connections
**of its own**, such as a provider's sandbox account. The app's owner makes that choice per environment:

```bash
substrat environment effects test own-connections   # its scope may make, bind and use connections it owns
substrat environment effects test none              # inert again
```

With its own connections, the environment reaches only the connections its own scope owns, never the
tenant's or production's. Its messages go through a broker of its own, not production's. Every other
scope stays inert: a fork, a snapshot, any other preview, and an environment nobody has given connections.

A named environment's call to another app of the tenant (a [peer call](/guide/architecture#calling-another-vertical-the-peer-door))
reaches **the same environment of that app**, never its production. Your app's `test` calls the
other app's `test`. The call is served there as an environment, so it causes no outside effects
of its own. When the other app has no environment of that name, the call is refused rather than
sent to production. Any other preview still makes no peer calls.

A **queued** peer call, the kind an operation or a schedule asks the platform to deliver, goes the
same way: the platform delivers it to the same environment of the other app, never to its
production. A queued call from any other preview is settled without being delivered.

When your app uses a contract another app offers, an environment is bound for it the way your
installed app is, to that environment of the other app and never to its production. It is bound only
for the contracts your installed app is bound for, and never takes more personal data, or acts for a
person in more ways, than your installed app does. The binding reaches an environment when its scope is
set up: when you add the environment, push to it, or run `substrat scope provision` on it. Add the
environment to the app that uses the contract first, or provision the other app's environment again
after you do. When you take a contract away from your installed app, narrow what it is bound for, or
move it to a version that takes less, the other app's environments are set up again with it; if one
still answers, run `substrat scope provision` on its scope.

On the hosted platform this needs the platform to set up your team's apps on its own schedule, which
is not yet switched on everywhere. Until it is, an environment is bound for no contract at all: calls,
queued writes and events through a contract stay away from it, your installed app's bindings are
unchanged, and adding or pushing to an environment of an app that takes part in a contract binding
says that its contract bindings wait for that switch.

An environment that you gave connections of its own sends mail through a mail connection it owns,
and only from an address that connection covers. With no such connection, its mail is not sent.
A connection the environment stores itself, such as a Scrive account, takes effect at once.

Some of what an environment can do is being switched on in stages, and each part starts off for
every app:

- **Connector calls answered from a recording.** Give the environment a scrubbed recording of a
  connector's calls, and its connections answer from it instead of the provider:

  ```bash
  substrat environment connector-recording test planima planima.json
  substrat environment effects test recorded-connections
  ```

  The environment still connects an account. Any value serves as its key or token, since nothing is
  sent with it; an address, such as a shop's, has to be the recorded one. A request the recording has no answer for fails and says which one. A provider you
  connect by signing in to it (Fortnox) has to be connected before you choose `recorded-connections`.
- **Calls answered from a recording.** When the other app has no environment of the same name, you
  can give your environment a recording of that app's answers instead:

  ```sh
  substrat environment record test ledger ./ledger-calls.json   # scrubbed before it is sent
  substrat environment record test ledger --remove
  ```

  The file is `{ "version": 1, "scrubbed": false, "calls": [{ "operation", "input", "result" }] }`.
  You need not write it by hand: serve your app beside the other one locally with
  `substrat serve --peer ../ledger --record-peers`, use it, and each call the other app answered is
  written to `.data/peer-recordings/<your app>/ledger.json`, the last answer for each call. Calls made
  for a person are not recorded, since a recording never answers one.
  A call is answered with the `result` of the entry whose operation and input match it exactly.
  A call the recording does not hold is refused, and nothing is ever sent to the other app's
  production. The scrub removes credential fields and e-mail addresses only, so read the file
  before you send it. Until this is on, such a call is refused as described above. A queued
  call is answered from the recording too.
- **Pairing with an environment of another name.** Your environment can call another
  environment of the other app, whatever it is named, in place of the one with the same name:

  ```sh
  substrat environment pair test ledger staging   # test's calls to ledger reach ledger's staging
  substrat environment pair test ledger --remove  # back to ledger's test
  ```

  It is never the other app's production, and when the other app has no environment of that
  name the call is refused, never sent to the one of the same name. Until this is on, a pairing
  cannot be made, and every environment calls the one of its own name.

### Copying less than all of prod

A fork copies every row of prod, and each row copied is several rows written into the preview (it
is staged, then loaded, then indexed). For a large prod that is most of what a preview costs. Two
options make it cheaper:

```bash
substrat preview create . --tag pr-42 --sample 1000            # the newest 1000 rows of each table
substrat preview create . --tag pr-42 --max-rows 200000        # refuse a copy larger than this
substrat preview create . --tag pr-42 --max-rows 200000 --sample-over-cap 1000   # whole while small, a sample once not
```

- **`--sample <n>`** copies the newest `n` rows of each of your tables (and your published modules'), among
  the rows whose parents it copied. A parent is what a column's `REFERENCES` names, so a message
  is copied only with its conversation, and a conversation only with its contact. The spine
  follows: an event, an attachment, a grant or a link about a row the sample left behind is left
  behind too. Everything else (roles, settings, the migration journal) is copied whole. The newest
  rows are fixed when the copy starts, and rows written while it runs are copied too, if their
  parents were.
- **`--max-rows <n>`** counts what the fork would copy before it copies anything. Above `n`, the
  create is refused with the count and the largest tables, and the preview it would have replaced
  is left as it was. With **`--sample-over-cap <n>`** it copies that sample instead, and is
  refused only when the sample is over `n` too. The `Data:` line the create prints says which
  copy you got.

Two edges. A table that refers to itself (a reply to a message) keeps every row whose other
parents were copied, so a reply can point at one the sample left behind. And a reference the
database does not declare (an id held in a plain text column) is not followed. A prod deployment
built before samples refuses `--sample`, and is copied ungated under `--max-rows`.

In the [generated workflow](#sticky-per-pr-and-per-build-urls), the repository variables
`SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` pass
these to the preview step. Unset, a preview copies prod whole.

### An app's *first* environment — the clean room

A fork needs something to fork. A brand-new app has no prod scope yet — exactly when a
throwaway environment is most useful. `--empty` provisions a **clean-room** scope instead of forking:
module tables migrated, version bound, hostname minted, no data.

```bash
substrat preview create . --tag sandbox --empty     # a source-less environment
```

It follows the tenant-app hostname convention (`<vertical>-<tenant>--<tag>.<base>`) since there is no
source URL to derive from; `<base>` is the domain the environment's router answers, so a TEST
preview lands under TEST's own domain. This is the "empty / seed data → clean-room preview" cell of the model —
a first environment before any prod exists (#514).

Production promotion and bulk serving adoption exclude every preview, including clean-room
`test` environments with no expiry. Explicit `adopt-serving` on a preview returns **409**.
Advance a preview with an explicit preview push or `scope bind`; its tag and TTL do not enable
production auto-follow. A test environment created through the dashboard starts empty at the
production version, or the first admitted version if none is in production. The dashboard also
displays existing tagged previews, which may contain copied data. It shows the **bound version**,
not a verification of the code serving the URL.

::: warning Existing production serving pins need a bind or push
A preview adopted before this prevention change may still carry a `servingRef` and serve production
code even while its bound version stays unchanged. A directory version or dashboard label alone
cannot prove what that URL runs. A preview push or `scope bind` now carries the preview's data
from the serving script to the bound version's script before clearing the pin. Binding the
currently bound version is enough to repair a long-lived preview without advancing it. Previews
that are never pushed or bound are repaired by a one-time platform pass that does the same thing
for each (#1724): it carries the data, binds the version the preview already has, and only then
clears the pin, so a preview that fails is left pinned with its data and retried on the next run.
Once a preview's pin is cleared, its copy on the serving script is wiped. Do not clear a pin
without carrying its data.
:::

## Sticky-per-PR **and** per-build URLs

Because a hostname names a *scope*, and the router serves *that scope's current binding*, two URLs on
one scope cannot resolve to two different versions. That single fact dictates the shape of good PR
previews — and it is exactly git's branch-vs-sha discipline:

| URL | Backed by | Behaviour |
|---|---|---|
| **Sticky PR URL** — `…--pr-42.<base>` | one long-lived fork, **rebound every push** | always the latest push on the PR; bookmark it once. The *branch ref*. |
| **Per-build URL** — `…--pr-42-<run>.<base>` | a **fresh** scope per build, **never rebound** | frozen to exactly that build, forever. The *sha*. |

The sticky URL is what a reviewer watches; the per-build URL is what you paste into a comment when a
regression appears in *one specific build* and must stay that build. The moving pointer is only safe
*because* every build is also addressable immutably — you can always de-reference "the bug on the PR
preview" down to a fixed artifact.

The recipe is two `preview create` calls per push:

```bash
substrat preview create . --tag pr-$PR                  # sticky: reused, renews its TTL
substrat preview create . --tag pr-$PR-$RUN --empty --ttl 24h   # per-build: fresh, short-lived
```

You do not have to write that yourself — [`substrat init --ci github`](/reference/cli#init) and the
dashboard's [one-click CI setup](/guide/deploying#deploy-from-ci) generate the same workflow, which
creates the sticky preview on each push to a previewed PR ([which PRs those are](#which-pull-requests-get-a-preview))
and comments the URL back. The per-build call is **opt-in**,
because a frozen scope per build is a real cost: set the repository variable `SUBSTRAT_PER_BUILD_PREVIEW`
to `1` and the same workflow adds it, with the PR comment then naming **both** URLs — the one that
follows the PR and the one frozen to this build.

The per-build preview is deliberately `--empty` rather than a fork: it is thrown away within a day, so
copying prod data into it on every push would be pure cost. If you need a frozen copy *with* data,
that is a snapshot of the sticky preview, not a per-build one.

## Which pull requests get a preview

Hosted builds run **one at a time per app**: a preview build, a deploy from `main` and a
builder-studio turn for the same app queue behind each other. A preview of every push to every PR
puts every one of those builds in front of the merge that deploys prod, and each preview forks prod's
data, which is billed per row written. So the generated workflow has two modes:

| Mode | Which PRs preview | How a PR asks |
|---|---|---|
| **On request** (`on-request`) | only a PR carrying the `preview` label | press **Build preview** in the PR comment, or add the label on GitHub |
| **Every PR** (`every-pr`) | every PR, on every push | nothing to ask: opening the PR is enough |

**Previews are on request unless you ask for every PR.** Choose where the repo is set up (Apps →
**Deploy from GitHub**, pick the repo, **Preview every PR**): updating the deployment commits the workflow
again in the chosen mode. A workflow committed before on-request became the default keeps previewing every
PR until then, and updating it without ticking the box turns that off. `substrat init --ci github` writes
`on-request` unless you pass `--previews every-pr`.

On request, it works like this:

1. **A PR opens.** The platform comments on it: *no preview yet*, with a **Build preview** link. In a
   monorepo, only a PR that changes the app's directory, a workflow, or the root `package.json` or
   `pnpm-lock.yaml` gets the comment: the workflow is filtered to those paths, so any other PR could never
   build a preview, label or not.
2. **Build preview.** The link opens a dashboard page that shows the PR and a button; opening the page
   changes nothing. Pressing the button checks you may deploy this app (the same role that promotes
   it), then the GitHub App adds the `preview` label to the PR, creating the label in the repo if it has
   none. The page says *building…*.
3. **CI builds it.** The label starts the workflow's preview job. When the preview exists, the comment
   shows its URL as it does in every-PR mode, and the page sends you to it.
4. **Every later push** to the labelled PR updates the preview, as in every-PR mode.

Adding the label by hand does the same thing, and is the only way in for a repo whose workflow came from
`substrat init` rather than the dashboard (no GitHub App, so no comment and no button).

**Removing the label stops updating the preview; it does not delete it.** The preview keeps serving the
last build until the PR closes or its TTL lapses, and adding the label again rebuilds it. **Closing the
PR reaps the preview**, labelled or not.

## Named environments

Production is the environment every app has, and it is never stored: an app that runs today *is*
its production environment, with nothing to set up. A **named environment** (`test`, `staging`) is
a name over a pinned preview you keep:

```bash
substrat preview create . --tag test --ttl none   # the pinned preview (forks prod; or --empty)
substrat environment add test                     # name it an environment
substrat environment ls                           # production, then each named one, with its version and URL
```

The dashboard shows them too: named environments follow Production in the app's environment
switcher, with the version each serves, its tables, its dead letters and its logs.

**An environment can serve another version than production, from a script of its own.**

```bash
substrat environment serve test --version <versionId>
```

A scope's data belongs to the script that serves it, so an environment on a different version
cannot share production's script. The first serve uploads the version onto a fresh script and moves
the environment's data there once; later serves (and `substrat preview create --tag test`) move
only the version. The [checkpoints](/concepts/deploying) are judged against **what that environment
serves**, not against production: a permission or migration change is refused until you
acknowledge it on this command (`--ack-permissions`, `--ack-migrations`, with the `--review` token
the refusal prints), and production's acknowledgement does not count.

**An old version may no longer be servable.** The platform keeps each pushed version's bundle for at
least 14 days, and longer while anything runs or names it: production, an environment, a preview,
an unfinished data copy, or one of the last five versions a channel was promoted to (so a backout
target stays). Once a version's bundle has been removed, `environment serve`, `promote` and a
backout to it are refused with a message that says so, and nothing moves. The version and its
history stay. Push the same code again to serve it.

**An environment has settings of its own.** A setting your app declares in its `envSpec`, other than
a model choice, can be given a value for one environment:

```bash
substrat environment set test SUPPORT_EMAIL=qa@example.com   # delivered now, and on every serve
substrat environment set test API_TOKEN                      # a secret: asked for, not shown
substrat environment set test API_TOKEN < token.txt          # from a file: needed for a value of several lines
substrat environment unset test SUPPORT_EMAIL                # no longer delivered
```

It is never production's value, and production never sees it. On every serve the environment gets
it after anything your app carries from production (`previewCarry`), so its own value wins. A key
the version being served does not declare is kept but not delivered, and `substrat environment ls`
lists the keys an environment holds. Unsetting stops the delivery and takes the value off the
running app at once: a key your app carries from production gets production's value, any other key
is removed. Unsetting again asks the app again, and setting a new value replaces it there at once.
A removal covers the settings the app reads through `door.settings`: an app that keeps its own copy
in memory has the old value until it restarts.

A setting your app declares **secret** is given without `=value`, so it stays out of your shell's
history; written as `API_TOKEN=…` it is refused and nothing is stored. It is stored encrypted and no
command or page shows it again: `substrat environment ls` lists its name. Give an environment a
credential made for testing. Production's secrets are never carried to an environment. Unsetting one
removes it from the running app as well; where the app does not confirm that, set a new value or
revoke the old one at its provider.

In the dashboard, pick the environment in the app's switcher and open **Settings**: each setting it
can hold is listed with production's value beside it. **Save** gives the environment its own value,
and **Follow production** stops delivering it and takes it off the running app, as unsetting does:
production's value for a key your app carries from production, otherwise none.
A secret is shown as set or not set, with a field that replaces it and **Remove**, which removes it
here and from the running app. The page says when the app did not confirm a removal.

**Who may change them.** `substrat environment set`, `unset`, `pair`, `record` and
`connector-recording` take a sign-in as a person (`substrat login`), and each change is recorded under
your name. A push token, such as one kept in CI, is refused. They change only an environment built on
an empty preview (`substrat preview create --tag test --empty --ttl none`): one whose preview was
copied from production holds production's data, and is refused, as production itself is.

**Removing one.** `substrat environment rm test` takes the name off and leaves the preview. An
environment that serves from its own script keeps its name until you remove it with its data:
`substrat environment rm test --delete-data` reaps the preview and then **deletes the environment's
own script**. That cannot be undone. If another scope or a copy still needs that script, or a script
the environment left for a newer major still holds a rollback point, the whole removal is refused
*before* anything is reaped: nothing is deleted, and you run it again once what holds the script is
gone (a rollback point once it has expired or been deleted). A script that cannot go even after the
reap, because some of the preview's storage could not be wiped, is kept, and the answer names it.

Everything else is unchanged: `substrat push`, `push --promote prod`, `promote` and `preview create`
take the flags they took before, and a call that names no environment means production.

<a id="a-long-lived-test-environment"></a>

### Tracking `main`

A test environment that always runs the latest `main` is a named environment rebound on every
merge, fronted by a custom domain if you want one:

1. **A durable scope**, created pinned so the GC sweep never reaps it, and named:

   ```bash
   substrat preview create . --tag test --ttl none
   substrat environment add test
   ```

2. **A custom domain on it**, if you want one. A hostname binds to *any* scope you own, not just
   prod. Attach one with [`substrat scope domain`](/reference/cli#scope-domain):

   ```bash
   substrat scope domain <testScopeId> --domain test.app.example.com
   # → verifying — publish the CNAME/TXT it prints; live when active
   ```

   The scope is now protected from reaping while that domain resolves, exactly like a prod scope
   ([the reap guard](/concepts/tenancy) counts any bound hostname).

3. **A serve on every merge.** In the merge-to-`main` job, after the push, serve the version you
   just pushed. This is a step of your own: the generated workflow's `SUBSTRAT_TEST_SCOPE_ID` step
   runs `scope bind` on one scope, not this serve.

   ```bash
   substrat environment serve test --version <justPushedId>
   ```

   The serve moves the environment's data into the version it serves, the same way a push to a
   preview does, with the same caveat: a write made to the environment while it moves may be lost.

   **A merge that adds a migration or changes the permission surface stops here.** The
   environment has its own checkpoints, judged against the version *it* serves, and production's
   acknowledgement does not count for them. The bare serve is refused, the job fails, and the
   environment keeps serving its old version. The refusal prints the diff and a `--review <token>`
   to answer it with. Once someone has read the diff, run the same serve again with the token and
   the acknowledgement for each change it names:

   ```bash
   substrat environment serve test --version <justPushedId> \
     --ack-migrations --review <token-from-the-refusal>   # --ack-permissions for a permission change
   ```

   That is where the migration is rehearsed. Do not put the flags in the merge job itself: an
   acknowledgement written into the job answers every future change unread.

Each merge then makes the environment serve that version; migrations roll forward on its
accumulated data, rehearsing every prod migration a merge earlier; and prod stays behind its gated
promote. Previews, pins and domains are manageable from the
[dashboard](/platform/dashboard#previews-environments) too.

::: info Why "tracks main" stays a CI step, not a platform setting
Substrat *enables* this workflow; it deliberately does not *encode* it. An environment is a name and
the version it serves, and moving that version is your merge job's one line. That composes with any
branching model, and a rule like "this environment follows tag X" would hide the step that changes
what it runs.
:::

## Canary & pinned tenants — per-scope rollout

The same [`scope bind`](/reference/cli#scope-bind) primitive is the whole rollout axis for a **shared**
app with many tenant scopes. A prod promote cascades every tenant to the new version (for a
listed app, every install on the same major version; an install on an earlier major keeps that
major's own serving script). When you want *tenant A first*, bind that one scope ahead:

```bash
substrat scope bind <tenantA-scopeId> --version <next> --snapshot   # canary one tenant
# … watch it, then promote prod to bring the rest along
```

`--snapshot` forks the scope's data before a migration-crossing bind, so a bad version leaves the prior
one still runnable at its correct migration frontier — [fork-before-you-promote](/concepts/deploying#previews-run-a-version-against-a-copy-of-the-data),
applied per scope. A binding drift is native and expected: an install pins "prod-at-the-time", and
`Update to latest` is the per-scope catch-up. The channel was always the *weaker* abstraction here —
it can't express "tenant A first"; the binding can.

## The release workflow: pnpm + changesets

The version your repo owns lives in `package.json`, not in a registry counter — so a merge does **not**
move it, and only a release does. This is the workflow the generated CI encodes, and it maps cleanly
onto the primitives above:

| Moment | Version label | What runs | Where |
|---|---|---|---|
| **PR opened / pushed** | `<next>-pr-<n>.<k>` | `preview create --tag pr-<n>` | sticky `…--pr-<n>`, a fork of prod |
| **Merge to `main`** (changeset lands; version does **not** move) | `<pkg>-test.<run>` | `push`, then `environment serve test` | `test.app.example.com`, the long-lived test env |
| **Version PR** ("chore(release): version packages") | `<next>-pr-<n>.<k>` | nothing special — it is a PR, so it gets a PR preview | that preview **is** the release candidate: the code that is about to become prod, on a fork of prod data, while rejecting it is still free |
| **Version PR merges** (version moves) | `<pkg>` exactly | `push --version <pkg>`, then a tip-guarded `promote` — skipped if `main` already declares a newer version, so a queue that resumes out of order can never point prod at older code | prod |

Note what row 3 does *not* need: a release-candidate channel, an `rc` tag, or any new noun. A
version PR is a pull request, so the ordinary PR preview already runs the release candidate against
forked prod data. The one thing that differs between it and the prod push is the version *label* — the
code is the same tree.

Two disciplines make this safe, and both are already true — this workflow just names them:

- **A non-release push never claims a release coordinate**, because prerelease labels are skipped when
  the registry computes the next version. PR previews, the test env, and the release candidate all push
  freely without punching holes in your version sequence.
- **The release candidate is the one moment** the *exact* artifact that will become prod runs against a
  fork of prod's data *while the change is still a PR* — i.e. while rejecting it costs nothing. It is
  also where the `--ack-permissions` / `--ack-migrations` acknowledgements are *earned* rather than
  typed at the same instant as the deploy.

::: tip Don't hand-roll it
Generate it:

```bash
substrat init --ci github --release changesets
```

[`substrat init`](/reference/cli#init) and the dashboard's
[one-click CI setup](/guide/deploying#deploy-from-ci) render the **same** workflow from the same
generator — merge-to-main release, the test-env rebind, and the PR previews with their comment. The
label discipline and the two-`preview`-per-push recipe are not something you should have to re-derive
per app, and the reason this command exists is that the first workflow we shipped got the label
part wrong: it pushed `--version 0.1.<run number>` on every run, claiming a real registry coordinate
each time and punching holes in the version sequence.
:::

## See also

- [Deploying an app](/guide/deploying) — push, admission, promote prod, serve-in-place.
- [The deploy model](/concepts/deploying) — the concepts behind the one channel and in-place serving.
- [Snapshots & test copies](/concepts/snapshots) — the data-fork machinery a preview is built on.
- [`@substrat-run/cli`](/reference/cli) — `preview`, `scope bind`, `scope domain`, `promote`.
