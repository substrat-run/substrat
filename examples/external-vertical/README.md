# external-vertical

A Substrat vertical built **from published packages**, standing in for a repo
outside this monorepo. It depends on `@substrat-run/*` at real semver ranges (no
`workspace:*`) and is **not** a workspace member — installing here resolves
everything from npm, exactly as a real external project would.

That is the whole job of this directory: it is the one place in the repo where
"the published packages still compose into a working vertical" is a thing you can
check rather than assume. No workspace link stands in for a registry resolve, so
the pins below have to be maintained — a caret range on a `0.x` package pins the
minor, and a stale one silently installs code a release has moved past.

## What it is

One vertical, on a **generated** worker entry. You write what exists; the entry is
rendered from it:

- [`spec/model.ts`](spec/model.ts) — **what exists**: a `note` entity, the two
  operations on it (`notes/create`, `notes/list`) with the HTTP route each declares,
  and the composed engine's `workorder/list` at `/api/workorders`
- [`src/notes.ts`](src/notes.ts) — **your own module**, a minimal one: its handlers
  bound to that declaration, its migration and its manifest
- [`src/provision.ts`](src/provision.ts) — the modules the scope runs
  (`@substrat-run/engine-workorder`, a **published engine**, and yours), the one
  `member` role, and the permission surface `substrat push` reads
- [`src/world.ts`](src/world.ts) and [`src/personas.ts`](src/personas.ts) — the
  sample world: Ada, a member, and Bo, signed in and holding no role
- [`public/index.html`](public/index.html) — a tiny buildless page, served as the
  vertical's static asset at `/`
- `src/worker.generated.ts` — **the entry, generated** by `substrat entry` with the
  `@substrat-run/model-emit` this package pins. It mounts the declared operations,
  sign-in (`@substrat-run/vertical-host`'s door, with the tenant's identity
  directory), the scope's Durable Object and the platform's contract. Do not edit
  it: change a declaration and re-emit.

The `substrat` block in [`package.json`](package.json) is the declaration the entry
is rendered from (`entry`) and the runtime needs a push derives the deploy config
from (`runtimeNeeds`), so there is no `wrangler.jsonc` to author.

## Run it

```sh
npm install        # or pnpm install --ignore-workspace, from inside this repo
npm run dev        # the dev issuer on :8879 + `substrat serve` on :8787 — no Cloudflare account needed
```

`substrat serve` runs the generated entry in workerd as the platform runs it: it
provisions one scope, seats the sample world in it (Ada and Bo, each linked to a
principal of their own), and points sign-in at the dev issuer. `PORT` moves the API
and `ISSUER_PORT` the issuer.

Then **open <http://localhost:8787> in your browser**: the page lets you **Sign
in**, add notes, and see them — driving the same API below. Signing in is a real
OpenID Connect round-trip to `@substrat-run/dev-issuer`, whose only shortcut is that
it lists names instead of asking for a password. Pick **Ada** (a member) to write
notes, or **Bo** (signed in, holds no role) to see the permission check refuse.

> **Running from inside this repo:** `examples/` is deliberately **not** a pnpm
> workspace member, so a plain `pnpm install` here would target the whole
> monorepo. Use `pnpm install --ignore-workspace` to install it standalone from
> the registry, the way a real external checkout does. A genuine checkout outside
> the repo just runs `npm install`. Either way the lockfile it writes is
> gitignored: pinning the resolution is exactly what this example must not do.

> **npm is the stricter check of the two.** pnpm downgrades an unmet peer to a
> warning; npm refuses to install at all. So a peer range that has gone stale here
> — `@cloudflare/workers-types` against whatever major current `wrangler` wants —
> is invisible under pnpm and a hard failure under npm. Run the npm one.

### Or drive the API directly

```sh
# a token for a persona, minted by the dev issuer — impersonation lives at the
# issuer, never in the vertical
T=$(curl -s -X POST localhost:8879/dev/token -d '{"sub":"dev|ada"}' | jq -r .access_token)
A="authorization: Bearer $T"
curl -s -H "$A" http://localhost:8787/api/me
curl -s -X POST -H "$A" -H 'content-type: application/json' \
  -d '{"text":"first note"}' http://localhost:8787/api/notes
curl -s -H "$A" http://localhost:8787/api/notes
curl -s -H "$A" http://localhost:8787/api/workorders   # [] — engine registered
```

Both list routes are **paged**. The body is the entries and the walk rides in a
`Link` header, so a client follows a URL rather than assembling a cursor:

```sh
curl -si -H "$A" 'http://localhost:8787/api/notes?limit=2' | grep -i '^link:'
# link: <http://localhost:8787/api/notes?limit=2&cursor=eyJ2…>; rel="next"
```

No `rel="next"` means the walk is over. Notes come newest first.

A refusal is a problem document (RFC 9457) with the status it names: Bo's token
gets `403` and `"detail": "permission denied: notes:write"`, and an empty note a
`400`.

## Deploy it

```sh
npx substrat login     # once
npm run push           # substrat push: the platform builds and serves this vertical
```

A pushed vertical runs behind the platform's router, which names the tenant and
scope each request is for, and signs in at the issuer the tenant's install is
configured with. Nothing here carries a secret or an issuer of its own: the
platform delivers those settings. `npm run check` (`substrat push --check`) runs
the push's whole local gate with no login: the layer rules, the entry still
matching its declarations, the migrations replayed against a populated scope, the
permission surface, and the entry bundled for a Worker.

## The shape to copy

- **Your module** ([`src/notes.ts`](src/notes.ts)) binds its handlers to the
  declaration with `operationsFor`, so a handler whose input or return disagrees
  with `spec/model.ts` is a compile error. Every operation checks a permission
  first, reads the clock as `ctx.now()`, and emits a kernel-stamped event; the list
  is `derive: 'list'`, so the kernel writes its check and its keyset walk.
- **Parsing is the host's job.** The same binding hands the host the declared
  schemas, and the scope parses an invocation against them before the guards and
  the handler run, on every path in (HTTP, test, seed, schedule). Handlers do not
  hand-parse.
- **The entry is generated, not written.** Adding an operation to a declared bag
  needs no re-emit; changing the `substrat.entry` declaration or the provision
  module's exports does: run `npm run entry`. `substrat serve` and `substrat push`
  refuse an entry that no longer matches what the pinned model-emit renders, and
  name that command. Adding another engine is one import plus one entry in
  `MODULES`, and its keys in `NOTES_PERMISSIONS`.
- **People are the door's.** The generated entry resolves the caller in two steps,
  the same two every OIDC-only vertical takes: verify the request against the issuer
  to get a `sub`, then ask the tenant's identity directory which principal that
  subject is. The vertical runs no credential store and never sees a password.

## Keeping it alive

This example is only worth having if it still installs. The pins in
`package.json` are literal semver ranges, `catalog:` does not reach here, and no
PR gate resolves them. The `external-vertical` job in
[`.github/workflows/scaffold.yml`](../../.github/workflows/scaffold.yml) runs the
three commands below against the registry after every release and weekly, so a
pin that no longer installs, compiles or renders the same entry goes red there. It
does not catch a pin that is merely *behind*: a caret on a `0.x` package pins the
*minor*, so a stale pin installs an older release rather than failing. To check by
hand:

```sh
npm install                                # must not error on a peer
npm run typecheck                          # the published surfaces still compile
npm run check                              # …the entry is current, and the push's local gate holds
```

If `npm install` refuses on a peer, or `typecheck` reports a surface that moved,
that is the example doing its job: it is the earliest place an external consumer's
breakage shows up. After bumping `@substrat-run/model-emit`, run `npm run entry`
and commit the re-rendered entry: `check` refuses a stale one.
