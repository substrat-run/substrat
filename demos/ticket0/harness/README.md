# harness

Everything in here runs **outside** an operation: it fetches, it listens on a port, it
calls a model. Module code may do none of those things.

It lives in its own directory rather than beside `src/` because that is the honest way
to say so. `boundary-lint` exempts harness by an allowlist of *filenames* — `seed.ts`,
`server.ts`, `worker.ts` — and adding `assistant.ts` or `kb-ingest.ts` to a list shared
by every vertical would silently stop linting a file that, in somebody else's app, is
genuinely module code. A directory the linter does not walk says the same thing without
making that trade.

| File | What it is |
|---|---|
| `widget-surface.ts` | ticket0's three `/widget/*` routes, mounted on `vertical-host`'s `mountPublicSurface` — which owns the platform half (unauthenticated mount as a declared service, async CORS, the preflight, refusing an unlisted origin before the handler) since #936. It keeps its own per-caller rate limit (`WIDGET_RATE_LIMITS`, #937): a budget per embedding origin on the route that mints a session, and one per session token on the routes that spend money, every key scoped to the desk the host resolved because one script answers for many of them. Bounded, and a live counter is never evicted to make room — that is how a caller buys its own spent budget back. Demo-sized and isolate-local until a platform limiter exists to lift it. |
| `assistant.ts` | The model call — through the platform's model host (`@substrat-run/vertical-host/model`), or an offline extractive fallback — plus the retrieve → record → try-to-send flow. |
| `kb-ingest.ts` | Fetches and parses a documentation corpus into citable articles. |
| `demo-site.ts` | Two fake customer websites, so the widget's calls are genuinely cross-origin. |
| `site.ts` | `pnpm run site`: one of them, Substrat's stand-in page on :5279, embedding the widget from the API `pnpm dev` serves. Its own process, since `substrat serve` serves the vertical and nothing beside it. |
| `invites.ts` | How a second person reaches this desk: mint a principal, grant it a role, hand back a one-time link. Mounted by the generated entry, hosted and under `substrat serve`, and by the invites suite over a node host, because a flow that exists only in a deployment cannot be tested. |
| `dev-invites.ts` | The node half of that — a file-backed pending-invite store and the identity link an acceptance makes, standing in for the worker's identity DO. |

Both `assistant.ts` and `kb-ingest.ts` are **connector-shaped**: they run outside the
scope's transaction and come back in through ordinary operations. Neither is a registered
connector. The worker runs them as plain functions: the assistant under
`executionCtx.waitUntil` once the widget's response has gone out, and the ingest through
`kb-refresh.ts`'s route when someone asks for a re-read. The operations
at either end are identical, which is the point.
