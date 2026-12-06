---
status: proposed
layer: plan
description: "Finish D-86's public read for an app's worker, then let a version bind its public reads to what a person pointed at: a start address a person granted on a platform page, plus the redirects and links the exit itself saw in what it delivered. The app reads any public host and still cannot invent an address. Proposes an amendment to D-86."
---

# RFC: a public read bound to what a person pointed at

> **Status: proposed (2026-12-06).** Nothing here is built. It builds on
> [D-46](../decisions/D-046-a-hosted-vertical-s-outbound-egress-is-a-declared-per-versio.md) (the
> declared allowlist, enforced in `apps/vertical-egress`),
> [D-86](../decisions/D-086-a-public-read-is-an-egress-class-get-and-head-to-any-public-host-without-credentials-capped-and-metered-through-the-one-exit.md)
> (the public read, built for a container pass only), D-61 (Durable-Object egress is observed, never
> refused) and [broker-and-tenant-isolation §8](broker-and-tenant-isolation.md#8-track-d-egress-credentials-and-connectors)
> (the gate and the fence).

## 1. Problem

An audio app (#3752) imports a podcast from the address of its RSS feed. It reads the feed and every
file the feed links to in its own worker, because that is where the read reliably runs. The worker
can reach only `substrat.outbound`, which holds at most 32 hosts. The app filled them with the 32 that
covered the most shows in a sample of 926 public feeds: 598 import end to end. Every other podcast
host, and every less common tracking prefix in front of an enclosure, does not, and a person importing
one is told to ask for the host to be added.

That is the wrong shape for the work. The addresses are the user's, not the app's, and no list
written at push time can name them. D-86 already names the right shape, a public read, but it is
built only for a container pass. This RFC finishes it for the worker and proposes a stricter mode for
it, which closes the gap D-86 leaves open on purpose.

## 2. What exists

- **The fence** (`apps/vertical-egress`) is the dispatch namespace's outbound worker. The router
  hands it `OUTBOUND_POLICY = { slug, tenant, hosts, scope, primary, … }` per dispatch. A host in
  `hosts` passes through untouched, with `redirect: 'manual'` so every hop comes back to be judged.
  Anything else is a 403 naming the host. Every verdict writes one `substrat_egress` datapoint.
- **The cap of 32** is `z.array(outboundHost).max(32)` in `deploy.ts`.
- **D-86's rule** is `publicReadRefusal` in `@substrat-run/contracts/public-read`: `GET` or `HEAD`
  with no body, http or https, no credentials in the address, a host named by DNS (no IP literal, no
  single label, no private suffix), never a platform host. The pass box applies it, strips
  `authorization`, `proxy-authorization`, `cookie` and `set-cookie`, caps the body (100 MiB by
  default, 2 GiB at most), stops a read at 10 minutes and meters `public-read` with the bytes.
- **Not built** (target §8, row 8): the declaration for an app's worker, the daily budget per
  (tenant, app), a hop count on redirects, and the tenant's view of its reads.
- **The honest limit:** an outbound worker does not see a request a Durable Object makes (D-46,
  D-61). Those requests are traced, not refused, until facets point `globalOutbound` at the gate.

## 3. The gap D-86 leaves open

D-86 says it plainly: "A secret the app's own code writes into a URL or another header is not
something the exit can recognise, and it is not blocked." With `GET` to any public host, a version
can send a tenant's data to `https://anything.example/?d=<data>`. A declared host list was the only
part of D-46 that bounded *where* data could go. Leaving out methods, bodies and credentials prevents
the app from acting as the tenant. It does not prevent the app from talking.

What separates an import from an exfiltration is who chose the address. In an import, a person typed
one address, and every other address the app fetches was written by the server at that address. In
an exfiltration, the app's code builds the address. The exit can tell those apart if it knows which
addresses a person granted, and which addresses it has itself delivered to the app.

## 4. Proposal

Two phases. The first ships D-86 as ratified. The second adds a mode a version may choose.

### 4.1 Phase 1: D-86 for an app's worker

- **The declaration.** `package.json` → `substrat.publicRead`: `true`, or
  `{ "maxBytes": <n>, "from": "any" | "grant" }`. `from` defaults to `"any"` in phase 1 and is refused
  as `"grant"` until phase 2 lands. It travels in the deploy manifest beside `outbound`, versioned with
  the code, and the console renders it at admit beside the host list. `outbound` keeps its shape and
  its cap.
- **The router** carries it in `OutboundPolicy` (`publicRead: { maxBytes, from } | null`), joined
  from the version whose code the dispatch runs, as `hosts` is.
- **The fence**, after the declared-host check and before the 403: when the policy has a public read
  and `publicReadRefusal` (with `PLATFORM_BASE_DOMAINS`) admits the request, it strips the D-86
  headers, sends it with `redirect: 'manual'`, strips `set-cookie` from the response, counts the body
  through a `TransformStream` that errors at `maxBytes`, aborts at `PUBLIC_READ_TIMEOUT_MS`, and
  meters `public-read` with the host and bytes. A declared host keeps D-46's untouched path, so a
  version that declares both is unchanged for its declared hosts.
- **The hop count.** The fence is stateless per request, so it cannot count hops on its own. It
  issues each `Location` it passes on with a short-lived HMAC ticket header (`x-substrat-hop:
  <n>.<mac over url and n>`). A request to that `Location` that carries the ticket is hop `n + 1`.
  Past five, it is refused. A request without a ticket is hop zero. Code can drop the ticket, but
  that only restarts its own count. The budget below is what bounds it.
- **The budget.** One `ReadLedger` Durable Object per (tenant, app) in the platform's script (not the
  app's), holding the day's requests and bytes. The fence reserves before it sends and settles the
  bytes after. Past the budget: a teachable 429, metered. The budget values are the platform's, and a
  tenant may lower them (open question 1).
- **The tenant's view.** The console's egress report gets a public-read tab per app: host, requests,
  bytes, refusals, by day. It reads the same datapoints.

### 4.2 Phase 2: `from: "grant"`, a read bound to what a person pointed at

A version that declares `"from": "grant"` may read a public address only if one of these is true:

1. **A person granted it**: the *origin*.
2. **The exit handed it to the app as a redirect** from an admitted read.
3. **The exit delivered it to the app inside a text body** of an admitted read: a URL that appears
   verbatim in a feed, a page or a JSON document the app read under a grant.

Every admitted read still meets phase 1's rule, caps and budget. Only the reachable set shrinks: from
"any public host" to "what a person pointed at, and what that led to".

#### 4.2.1 Granting an origin

The app cannot grant. A grant is made on a page the platform serves, in the same way §8.4 of the
broker RFC captures a credential, and the connect-link relay is the door it reuses:

1. **The app asks.** An operation, after its own `ctx.check`, calls
   `requestPublicReadGrant(ctx, { url, purpose, standing })`. That writes a platform intent (as
   `requestConnectionBind` does), so the kernel stamps the principal and the operation on it. The
   operation's answer carries the link the platform mints: `https://<console>/read-grant/<token>`.
   `purpose` is a code the version declares (`"import-feed"`), never free text.
2. **A person confirms** on the platform's page. It shows the app, the tenant, the person the
   kernel stamped, the exact address, the purpose and the lifetime: *"<App> at <Tenant> wants to
   read `https://feeds.example.com/show.xml` and the files it links to. Requested by <person>.
   [Allow once] [Allow and keep reading] [Cancel]"*. The page is on the platform's origin, so the
   app's code cannot press the button and cannot change what it shows.
3. **The platform records the grant** and sends the person back to the app's `returnTo`, with the
   grant's id. The app's code never needs the id to read: the exit matches by address.

A grant is **once** (24 hours, for an import) or **standing** (until revoked, for a feed the app keeps
reading). The tenant's console lists standing grants per app with who granted them and when, and
revokes them. Granting, confirming, revoking and expiring are control-plane audit events. The
address itself is in the grant record and the audit event, and nowhere else.

#### 4.2.2 Deriving the rest

The exit sees every response it passes on, so it can record what it handed over:

- **Redirects.** A `Location` on an admitted read becomes a derived entry, usable once, for 5 minutes.
- **Links in text bodies.** When an admitted read's response has a text type (`text/*`, `*+xml`,
  `application/xml`, `application/json`), the exit scans it as it streams through for absolute
  `http(s)://` URLs, up to the first 8 MiB, and records each one. The scan runs on the bytes the app
  receives, so the app cannot add a URL to a body it did not get.
- **Lifetime and depth.** A derived entry belongs to its grant, expires with it (24 hours for a
  standing grant, renewed when the origin is read again) and has a depth. An origin is depth 0.
  Something found in it is depth 1, and so on. The version declares the depth it needs (default 1,
  at most 3). A feed needs 1: the feed, then its enclosures and artwork.
- **Matching** is on the normalized address: lowercase scheme and host, default port dropped,
  fragment dropped, path and query exact. Signed CDN addresses therefore match only as written.

The entries live in the (tenant, app) `ReadLedger` from phase 1, as hashes keyed by scope, so the
budget and the grants are judged in one round trip. A feed of 2,000 episodes adds about 4,000 rows,
which a SQLite-backed object holds without trouble. A scope's entries are dropped when its grants
end.

#### 4.2.3 What is left open

- **Choice.** The app can still choose *which* of the addresses it was given to read, and in what
  order and when. That leaks a few bits per read, to a host that wrote the address. It is a covert
  channel, not a pipe.
- **A hostile origin.** A person can grant a feed an attacker serves. The attacker learns what any
  host learns from a reader: the reads, the timing and the source IP (the platform's). The app still
  cannot put data in the addresses.
- **Effects of a GET.** These are unchanged from D-86, and the meter records them by host.
- **Durable Objects.** As in D-61, a read from inside a DO is not seen by the fence. It cannot use a
  grant, and is refused nothing, until facets point `globalOutbound` at the gate (Track B). The
  `ReadLedger` judgment is written against the gate's interface (`judgeEgress`), so it moves there
  unchanged.

### 4.3 The developer's side

- **`fetch` stays plain.** A granted read is `fetch(url)`, as today. A refusal is a 403 problem with
  code `public-read.not-granted` that names the address's host and says to request a grant.
- **The kernel helper** is `requestPublicReadGrant` in `@substrat-run/kernel`, and works on both
  hosts. On the SQLite dev host it records the intent and answers a local confirmation page that the
  dev server mounts, so the flow is the same, click included. A scenario test confirms with
  `confirmPublicReadGrant(host, grantId)`, which is test-only.
- **`substrat push --check`** refuses `from: "grant"` with no declared `purpose`, and a `purpose`
  that no operation passes.

## 5. What the audio app changes

- `substrat.outbound` → `[]` and `substrat.publicRead` → `{ "from": "grant", "depth": 1, "purposes":
  ["import-feed", "sync-feed"] }`. Its host list, and the test that holds it equal to the
  manifest, are deleted, and so is the message that asks for a host to be added.
- The operation that starts an import calls `requestPublicReadGrant` (once, `import-feed`). The import screen sends
  the person to the link and resumes when they come back. A show that is synced from its old feed
  asks for a standing grant (`sync-feed`).
- Its fetch helper becomes a thin wrapper that maps the exit's problem codes to the words the
  person sees. Its own redirect handling stays, because the exit still never follows a redirect.
- Phase 1 alone (`from: "any"`) unblocks every host the day it ships. Phase 2 is a change of one
  field and one step in the import flow.

## 6. Alternatives considered

- **Raise the cap.** A longer list is still a list. A tracking prefix added by a host next month
  breaks imports again, and every addition is a release.
- **A host list per tenant, by consent.** The tenant's admin allows `feeds.example.com` in the
  console. It fixes the hosts but not the gap: once a host is allowed, the app may put anything in a
  path to it. It is also a dialog per host, and a feed's audio usually sits on two or three.
- **Restricting methods only.** `GET` and `HEAD` remove effects and bodies but leave exfiltration
  through the address. That is phase 1, and it is why phase 2 exists.
- **The container pass.** A job that declares `publicRead` can read any public host today (#3792).
  The audio app could move the read back into a job. It gets D-86 as built, without phase 2, and
  brings back the cold start and the job queue it moved its import away from.
  It is a usable stopgap.
- **Hiding the addresses from the app.** The platform reads the feed and hands the app opaque
  handles. The app then cannot parse the feed, which is its domain. The provenance rule gets the same
  protection and still lets the app read what it fetched.

## 7. Open questions

1. **Budget values.** Requests and bytes per (tenant, app) per day, and whether a tenant may raise
   them or only lower them.
2. **Who may confirm a grant.** Proposed: anyone holding the link, with the person the kernel
   stamped shown on the page and recorded in the audit. The alternative is to require a console
   sign-in, which most of an app's users do not have.
3. **Scanning cost.** The fence would scan up to 8 MiB of text per read. Measure the CPU on a large
   feed before settling the limit.
4. **Standing grants and archives.** A standing grant renews its derived entries each time the origin
   is read. A feed that drops old episodes therefore drops their addresses too, which an app that
   re-downloads an old file would meet as a refusal. Should derived entries of a standing grant
   outlive one read?
5. **`from: "any"` for listed apps.** Should a listed app need a human admitter's explicit approval
   before declaring `from: "any"`, as it would for a new host?

## 8. Phases

1. **D-86 for the worker:** the manifest field, the router's policy, the fence's public-read branch
   with caps and hop tickets, the `ReadLedger` budget, and the tenant's view. This unblocks the
   audio app.
2. **Grants:** the intent, the platform's confirmation page, the grant record and its audit, the
   kernel helper on both hosts, and revocation in the console.
3. **Derivation:** redirect and body scanning into the ledger, depth, and `from: "grant"` enforced in
   the fence.
4. **The gate:** when facets point `globalOutbound` at the gate, the same judgment covers
   Durable-Object reads, and D-61's limit closes for public reads.
