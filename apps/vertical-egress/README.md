# @substrat-run/vertical-egress

The dispatch-namespace **outbound worker** (#442, #303, K-27, D-46). It is the seam every
hosted vertical's outbound `fetch()` passes through before it leaves.

## Why it exists

A vertical calling another vertical's public `*.substrat.run` API is a **same-zone**
subrequest, and a same-zone worker subrequest never re-enters the router — it falls through
to an origin that isn't there and times out at the edge (**522**). That broke OIDC: the
console could not fetch its issuer's JWKS from another vertical on the same zone, so every
valid login 401'd.

And once every subrequest passes through one seam, that seam is where outbound *policy*
lives (#303): egress from a hosted worker runs under the platform's Cloudflare account, so
it is a security surface (SSRF, exfiltration) and a cost/abuse surface. The policy is the
vertical's own **declared outbound surface** — reviewed at the admit checkpoint, enforced
here.

## What it does

Two decisions per subrequest, by **destination hostname**:

- **Platform host** (equals or is a subdomain of a `PLATFORM_BASE_DOMAINS` entry, e.g.
  `substrat.run`) → hand it to `env.ROUTER` (a service binding = direct in-process call) so it
  re-enters the router's `hostname → (tenant, scope, vertical)` resolution + dispatch. The
  router strips inbound `x-substrat-*` and re-asserts the destination's node, so a caller can't
  forge the tenant it lands as. Policy never applies here — the destination vertical's own
  auth is the gate.
- **Everything else** → checked against the dispatched version's declared outbound surface
  (`OUTBOUND_POLICY`, a dispatch parameter the router passes from the resolve): a declared
  host goes to the public internet untouched; an undeclared one is refused with a **403**
  whose body names the host and says what to declare (`package.json substrat.outbound`).
  A version pushed by a pre-#303 CLI carries no list (`hosts: null`) and passes through
  unenforced until its next push.
- **A public read** (D-86), only with `PUBLIC_READ=on`, which no environment sets: a version that
  declares `substrat.publicRead` (`true` or `{ maxBytes }`, carried on `OUTBOUND_POLICY`) may
  also `GET` or `HEAD`, with no body, a public host by name that its list does not declare
  (contracts' `publicReadRefusal`). `authorization`, `proxy-authorization` and `cookie` are
  dropped from the request and `set-cookie` from the response, the body is cut off at the
  declared maximum and the read at the platform's time limit, and the worker follows a redirect
  itself, each hop judged by the same rule and admitted against the budget, at most five
  (`PUBLIC_READ_MAX_REDIRECTS`). Metered as `public-read` (or `capped`) with the bytes as the one double.
  Each (tenant, app) has a daily budget, one `PublicReadBudget` Durable Object per pair holding
  today's reads and bytes (`PUBLIC_READ_DAILY_REQUESTS`, `PUBLIC_READ_DAILY_BYTES`, else the
  platform's defaults): past it a public read is refused with a 429 and `retry-after` to UTC
  midnight, metered as `budget`. A read reserves its maximum when it is admitted and gives back
  what it did not carry when it ends, so reads running at once cannot pass the bytes together.
  With no budget bound, or one that cannot be reached, every public read is refused, metered as
  `unbudgeted`, never as `budget`: a failure is not a spent budget.
- **A container pass's public reads** (D-86, owner decision 2026-12-09) are counted against the
  same budget through the `PassPublicReads` entrypoint (`src/pass-public-reads.ts`, exported from
  `src/index.ts`, the main module). The uploader binds it to a script that carries the pass box
  as `SUBSTRAT_PUBLIC_READS`, the app in the binding's props, only where the control plane names
  this worker's service (`PASS_PUBLIC_READS_SERVICE`); the box calls `admit` before each hop and
  `settle` once it is done. The app comes from the props alone, the tenant and scope from the
  box's run. Not behind `PUBLIC_READ`, and nothing is metered here: the box writes the line.
- **A store script's embeddings** (D-101) go through the model gate, the `ModelGate` entrypoint
  (`MODEL_GATE_ENTRYPOINT`, `src/model-gate-entry.ts`, exported from `src/index.ts`). Its binding's
  props name the app and the driver; the store entry passes the tenant and scope it verified. Only
  with `MODEL_GATE=on`, which no environment sets yet: otherwise every call is `503 not-offered`
  and no provider is called. In order: the model (`embeddingModel`; only Workers AI models priced
  by the bytes sent), then one call to the pair's `ModelBudget` Durable Object (`src/model-budget.ts`),
  which checks the scope on record in an active tenant, its jurisdiction (K-84), its payer's
  serving hold (D-88) and the day's bytes. The daily figure per (tenant, app) is the control
  plane's (`ModelGateCalls.budget`, a raise until its end, else the standing figure), else
  `MODEL_GATE_DAILY_BYTES`, else 4 GB; past it a call is `429 budget` until UTC midnight. The
  call goes to Workers AI over the `AI` binding, through the gateway with the five attribution
  keys, and answers one `Float32Array`. After the answer the gate offers the call's ledger line to
  the control plane (`MODEL_GATE_CALLS`, the `ModelGateCalls` entrypoint) once; a line it did not
  take rides in the settle to the budget object, which records it at a later admit. A driver tells
  `unavailable` (the budget or the directory could not be reached; try again) from `not-offered`
  (switched off, or a model the gate does not call) by `code`: both are 503.

- **The address a connection's customer typed in** (#4846) is admitted beside the declared hosts, on
  the one dispatch the router makes for that connection (`connectionHost` on its policy): that exact
  host, over https on port 443, never an IP address, a private name or one of the platform's own
  domains (`SUBSTRAT_PLATFORM_DOMAINS`; none named refuses every such address). Metered as
  `connection`. No credential is injected into it. The control plane sends it only where its
  `CONNECTION_TYPED_HOSTS` is `on`, which no environment sets yet.

Every verdict — `platform`, `allowed`, `unenforced`, `refused` — writes one Analytics
Engine datapoint (`substrat_egress`: index = vertical slug, blobs = [hostname, verdict,
tenant]). D-30: meter, don't bill — the unenforced tail and any refusal spike are visible
without reading logs.

Transparent on the allowed path: verticals need no SDK and no code change — a plain
`fetch('https://api.example.com/…')` just works once declared.

## Wiring

Bound as the outbound worker on the router's dispatch namespace binding
(`apps/router/wrangler.jsonc` → `dispatch_namespaces[].outbound.service`), with
`parameters: ["OUTBOUND_POLICY"]` declaring the per-dispatch value the router passes at
`DISPATCH.get(ref, {}, { outbound: { OUTBOUND_POLICY } })`. CI deploys this worker
between control-plane and router (it holds a service binding back to the already-live
router).

## Honest limits

- **Durable Object subrequests are not intercepted** — a Cloudflare limitation of outbound
  workers, and Substrat verticals are DO-centric, so a fetch made from inside a vertical's
  own DO bypasses this policy today. Worker-context egress is what is actually policed; the
  declared surface remains the reviewed contract for all of it. (Attaching an outbound
  worker does close one channel entirely: raw TCP `connect()` is disabled for every
  dispatched script.)
- **The control plane's own dispatch binding** is deliberately not behind this worker
  (internal provisioning, not cross-vertical HTTP; wiring it would create a deploy-order
  cycle). Connector egress is platform-side (`ConnectorContext.fetch`) and governed by its
  own policy.
