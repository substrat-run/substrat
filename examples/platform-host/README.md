# platform-host fixture

A **test fixture**, not an example to copy. It is an app whose script runs none of its code (RFC §6.4,
scope-facets.md §9): its scopes run in a facet (`substrat.entry.scopes: "supervised"`), its delivery broker in
another (`substrat.entry.broker: "supervised"`), its routes run in
their facet (`substrat.entry.routesFacet`), and the script's main module is the platform's own host
(`substrat.entry.platformHost`), published prebuilt and trusted only by the digest of its bytes. It exists
so a person can push it to TEST under an owned slug and see the app's own route answer from its facet on a
deployed script, with no external account and no customer.

One entity (a note), three operations (two over HTTP) and five routes of its own. It installs from npm and is **not**
a workspace member, so no workspace gate reads it. The worker entry `src/worker.generated.ts` is rendered
by `substrat entry` (`pnpm run entry`), which a push checks too; the workspace's `pnpm lint:entry`, named in its
header, does not read `examples/`. On a push the host takes its place, and the entry's declarations travel as data.

Use a brand-new slug: the scope fence refuses a supervisor over a scope an object already holds.

## Push it (TEST only)

```sh
pnpm install --ignore-workspace
pnpm typecheck
pnpm run push      # renders the entry, then `substrat push` to the plane you are logged in to
```

`substrat push` asks the control plane for the `scope-facet`, `broker-facet`, `routes-facet` and `platform-host`
features and refuses unless it lists each; those are the control plane's `SCOPE_FACETS`, `BROKER_FACETS`,
`ROUTES_FACETS` and `PLATFORM_HOST`. A push sends the source and the platform builds it, so the builder needs
the same switches but `BROKER_FACETS`, which it has none of, or it refuses the build. `substrat push --check` refuses by itself, since nothing offline can say a plane takes
them. Never push to production.

## What to look at

1. Sign in, then `POST /api/notes {text}` and `GET /api/notes`: the declared operations, mounted by the
   host from the app's data, run in the scope's facet.
2. `GET /api/fixture/where`: the app's own route, run in the routes facet. It answers the caller and the
   tenant and scope the platform routed the call to; nobody signed in gets 401.
3. `GET /api/fixture/mail-in`: the app's own route reads the scope's mail-in address through the door handle
   (`door.platform.mailInAddress`). The platform's relay answers that read only for a proven caller, so a 200
   (`{"address":null}` for a scope with no mail-in) shows a call from the door handle reached it as one on the
   deployed dispatch; a 403 whose detail starts `the platform refused to read the mail-in address (403)` shows it
   did not. It writes nothing.
4. `GET /api/fixture/outbound` and `GET /api/fixture/outbound-undeclared`: one call each to the outside, to the host
   `substrat.outbound` names and to one it does not. Each answers what the call got:

   | The environment | declared | undeclared |
   |---|---|---|
   | the app is not in the control plane's `FACET_EGRESS_APPS` | `no network` | `no network` |
   | it is, and was pushed again since; the fence is off | 403 `forbidden` | 403 `undeclared` |
   | and `GATED_FENCE=on` | 200, first line `GNU AFFERO GENERAL PUBLIC LICENSE` | 403 `undeclared` |

5. `GET /api/fixture/outbound-credential`: first connect `GitHub (fixture)` in the workspace with a **made-up** key;
   it is stored unchecked. The route calls `https://api.github.com/zen`, which answers 200 to a request with no key.
   With the fence on, `{"status":401,"code":null}` shows the platform put the key in; with it off, 403.
6. Provision a second install and list its notes: it has none of the first one's.

Its startup is measured when the push builds it (the host beside the app's data), and the push prints the
host build's digest and what this CLI's table says of it.
