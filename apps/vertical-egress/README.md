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
- **A public read** (D-86), for the apps `PUBLIC_READ` admits (below): a version that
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
  A host that cannot be reached answers 502 and one past the time limit 504, marked
  `x-substrat-egress: failed`. No refusal, failure or log line repeats an address: it can be signed.
- **The public-read line** (#4880, contracts' `public-read-line.ts`): a request to
  `public-read.substrat.internal` naming an address in `substrat-public-read-url` is read as a public
  read over https on every hop, even where the version declares that host. The address is in no DNS
  zone, so a Durable Object's request to it fails rather than leaving unjudged.
- **Who may make one**, `PUBLIC_READ`: `on` is every app whose version declares it (TEST); `apps` is only
  those whose slug `PUBLIC_READ_APPS` lists (comma-separated, compared whole to the slug the router
  dispatched), over https on every hop; anything else, or unset, is nobody (production).

  To enable one app in production, set the list first and the switch second, each a secret:
  `wrangler secret put PUBLIC_READ_APPS`, then `wrangler secret put PUBLIC_READ` with `apps`. To turn it
  off: `wrangler secret delete PUBLIC_READ`. Neither needs a release. Never set `on` in production
  without first reading which deployed versions declare `publicRead`: it admits all of them.
- **The time limit is the whole read's.** One limit of ten minutes bounds a public read from its first request to the last byte of its body, redirects included, so 2 GiB needs about 3.6 MB/s from the source for the whole ten minutes. What the app is told when a slower source reaches it: a source that has not answered at all is a `504` problem document; a source still sending when the limit passes ends the app's body stream with an error ("stopped answering this public read before its body ended"), never a clean end, so a file cut short is never taken for a whole one. The bytes carried so far are settled on the day's budget. A host that announces more than the read may carry is a `413` before any byte, and one that sends more than it announced or than the maximum ends the stream with an error the same way.
- **What a full-size read costs** is measured by an opt-in probe, never part of the gate: `SUBSTRAT_PROBE_PUBLIC_READ_2GIB=1 pnpm --filter @substrat-run/vertical-egress exec vitest run test/public-read-2gib.probe.test.ts` streams a generated 2 GiB body through this worker on workerd and prints the time and the resident memory of the workerd it started, beside the checks that every byte arrives, the announced length survives and the day's budget settles at what was carried.
- **A container pass's public reads** (D-86, owner decision 2026-12-09) are counted against the
  same budget through the `PassPublicReads` entrypoint (`src/pass-public-reads.ts`, exported from
  `src/index.ts`, the main module). The uploader binds it to a script that carries the pass box
  as `SUBSTRAT_PUBLIC_READS`, the app in the binding's props, only where the control plane names
  this worker's service (`PASS_PUBLIC_READS_SERVICE`); the box calls `admit` before each hop and
  `settle` once it is done. The app comes from the props alone, the tenant and scope from the
  box's run. Not behind `PUBLIC_READ`, and nothing is metered here: the box writes the line.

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
