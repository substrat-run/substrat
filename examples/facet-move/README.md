# facet-move fixture

A **test fixture**, not an example to copy. It is a small app for trying a move of a scope's data into a
facet, and back, in TEST before a real app is moved (Track B, #3466,
[`docs/architecture/scope-facets.md`](../../docs/architecture/scope-facets.md) §6). The steps are in
[`RUNBOOK.md`](RUNBOOK.md).

It installs from npm and is **not** a workspace member. Its worker entry (`src/worker.generated.ts`) is
checked in: `substrat entry` renders it, and `typecheck` refuses one that no longer matches.

## The versions

One tree, four versions. `pnpm pick <version>` turns the tree into one of them and renders its entry. The
committed tree is `a`: run `pnpm pick a` before you commit anything.

| Version | Object forms | Migrations | What it is for |
|---|---|---|---|
| `a` | the scope's own object only | 1 | where the scope starts |
| `b` | both: the object and the facet's supervisor (`scopes: 'new-supervised'`) | 1 | the version a scope can move under |
| `b2` | both | 2 | `b` with a migration, to run one inside a facet |
| `c` | the scope's own object only | 2 | lacks the class a facet needs: promoting it must be refused |

Under `b` and `b2` a **new** install starts in a facet. So the scope to move has to be installed on `a`.

## What it holds, and why

One of each thing a move could lose:

- **Rows**: notes (`POST /api/notes`).
- **A file**: put on a note (`POST /api/notes/:id/file`), kept in the attachment store.
- **A schedule**: `moves/beat` counts a run every 2 minutes, so a side that no longer runs it shows.
- **A sign-in**: OIDC, as every app has.
- **A Durable Object class besides the scope's**: the sign-in store (`IdentityDO`, bound as `AUTH`). A move
  copies the scope's own data and leaves this class where it is, so the same person must still be signed in.
- **A child scope** (type `desk`): the same module on data of its own, reached through its parent's door only
  (`POST /api/children`, then `GET /api/children/:id/state` and `POST /api/children/:id/notes`). A move
  takes one scope, so the child is moved by its own call, before or after its parent.

`GET /api/state` says what the scope holds: the number of notes, a `fingerprint` (a hash of every note), the
beats, whether the second migration has run (`stamped`), and the version whose code answered (`release`).
Two readings with the same `notes` and `fingerprint` hold the same notes. The page shows it.

**There is no Durable Object class written for this fixture.** An app that declares `scopes` must ship its
generated entry, and that entry exports the platform's classes only. So no app can have both today, and the
sign-in store is the one class outside the scope that such an app really has.

## What is tested without TEST

`packages/adapter-cloudflare/facet-move-fixture/` builds all four versions as a push builds them, wraps them
with the uploader's own code, and walks the runbook in local workerd:

```sh
pnpm --filter "@substrat-run/adapter-cloudflare..." --filter "@substrat-run/dev-issuer" build
cd packages/adapter-cloudflare
NODE_OPTIONS="$(node ../../tools/vitest/node-options.mjs)" pnpm exec vitest run -c vitest.facet-move-fixture.config.ts
```

The runbook says for each step whether that suite shows it.
