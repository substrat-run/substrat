---
status: proposed
layer: plan
description: "A scoped, synchronous presign call for a file-source item whose bytes stay at the source (#4315). An app's operation checks its own key on the entity and mints a single-use proof; host code redeems it through the platform, which resolves the binding from its own record, runs the connector's new presign role as the connection, judges the resolved item against the bound folder, caps the link's life, and settles one audit row. GET for one item first; a server read through a per-URL admission at the exit; PUT later. Leaves eight decisions to the owner."
---

# RFC: a scoped presign call for file-source items whose bytes stay at the source

> **Target architecture — read this RFC with the connector contract of the target.** One call
> contract for every connector, placement as a registration fact, credentials injected at the
> platform's exit and a connection's typed address reached only for its own calls are §8 of
> [target-architecture.md](../target-architecture.md#8-egress-credentials-and-connectors). What is
> decided and what is built is there, and only there.

**Status: proposed. Nothing here is agreed or built.** It answers
[#4315](https://github.com/substrat-run/substrat/issues/4315). It is a design before code, as the
issue asks, because it decides who can get a working link to a customer's file. §9 lists the
decisions that are the owner's, each with a recommendation. No code, no contract and no row of the
target document change with this document.

Written against `origin/main` at `1198fdee8`. References are to symbols and files, not lines.

---

## 1. The ask

An app lands a file source's items **without their bytes**. Its customer's storage is an object store
the customer already pays for and often runs themselves (an S3 service on a NAS, a self-hosted
object server, a low-cost S3-compatible cloud). Only the folders the tenant marks as backup folders
are copied into the tenant's attachment store; every other item is listed with no bytes, so that the
platform does not hold a second copy. The app is now about to stop keeping copies of the files people
upload through it as well, and cannot ship that until an item with no copy can be opened.

What the first version must give the app:

1. **`GET` for one item** of the scope's own binding, after the app has checked its own read key on
   the file. `PUT` can wait.
2. **A read on the app's server too.** Text extraction, search and previews need the bytes when there
   is no copy. A URL for the browser alone is enough only if the server may fetch it.
3. **Self-hosted servers.** The browser opens the link without special CORS settings on the
   customer's server, or the documentation says exactly what is needed.
4. **Clear refusals**, so the app can tell "the storage is unreachable" from "the file is gone" from
   "not allowed".

The app's connector is an app-defined connector (D-64): it runs in the app's own worker, it declares
one non-secret field holding the customer's server address (`reaches: true`, D-98), and its secret
key field is bound to no host (`sentTo: { hosts: [] }`, D-81) because SigV4 signs locally and never
sends the key.

## 2. What exists today, and what is missing

| Need | On `main` | Gap |
|---|---|---|
| A connector role a request can wait on | The call contract's roles are `probe-candidate`, `probe`, `activity`, `bind`, `sweep`, `reconcile`, `sweep-connection`, `send`, `dispatch` (and a first-party `checkout`), in `connectorCallRequestOf` (contracts' `vertical-connector.ts`). Only the control plane starts a call, through the router's `ConnectorCalls` entrypoint, signed as `router`/`call` with the actor `platform` (K-58, K-66). | No role answers for one item on request. `ConnectorDefinition` (`vertical-host/src/connectors.ts`) has no presign member. |
| An app asking the platform and waiting | Five synchronous reads stay after #3374 (K-58 as amended 2026-12-11): `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks`, `mailInAddress`. They send no credential: the egress worker's `relay()` stamps the caller `{vertical, tenantId, scopeId}` from the dispatch, and the control plane's `relay-caller.ts` holds the named scope to it. `syncConnections` already runs an app connector's `sweep` role synchronously. | No end user travels on a relay call; the docs say the app's operation is the authorising act. Nothing runs a presign. |
| A proof that an operation checked a key | `ctx.storeProof` (`kernel/src/store-proof.ts`, K-64): checked in the operation, a row in the scope's spine, 256-bit secret, hash stored, single use, re-judged at redemption. | Not for a connector, and not bound to an item. |
| A link to bytes the platform holds | `ctx.attachments.mintDownloadUrl` (`kernel/src/download-link.ts`, #3139): minted by a principal in a mutation, the target's `readPermission` re-checked as the minter on every read, `sbdl_` secret, hash stored, redacted from the invocation log. Served by `attachment-serve.ts` with `nosniff`, `CSP: default-src 'none'; sandbox`, `Content-Disposition: attachment`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, single `Range` with 206/416. | Bytes in R2 only. |
| The typed address | D-98, `switched` in the target: the control plane puts the connection's typed host on the one dispatch made for that connection; the egress worker admits it by `typedHostRefusal` (https, 443, a public name, not the platform's) and meters it as `connection`, requests only. | Reachable only inside a dispatch for the connection, never from an app's ordinary request. No bytes on the `connection` meter. |
| A folder fence | The Microsoft 365 file source fences by resolved id: `locate()` in `connectors/microsoft365/src/fence.ts` walks `parentReference.id` up to the bound folder's id, and the path grammar (`fencedSegment`, `fencedPath`) refuses dot segments, separators, percent-encodings and non-NFC names. | Each connector writes its own. No app-defined file source has one the platform reads. |
| Saying "the bytes stay at the source" | `fileSourceChange.content` is `'follows' \| 'unchanged' \| 'too-large' \| null`, and `null` is used for folders. | No value for an item whose bytes stay at the source. |
| Audit of a connector call | `recordConnectionUse` updates the connection row (`last_ok_at`, `last_error` up to 2000 characters, status) and writes an Analytics Engine point. | No row per call. A connector's thrown message lands in `last_error`, so it could carry a URL. |
| Signing | Header SigV4 in `adapter-cloudflare/src/directory-object-export.ts` (`signV4`) for the platform's own exports. | No query presign anywhere. |

[file-bearing-sources.md](file-bearing-sources.md) §11 says "no live listing": a screen reads the
mirror. That stays true. This RFC adds a live **read of one item's bytes**, not a live listing.

## 3. The flow, on one screen

```
person ── click ──▶ app route (host code)
                     │ 1. invoke the app's operation as the person
                     │      assertAllowed(await ctx.check('files:read', fileRef))      ← the app's key, on its entity
                     │      proof = await ctx.sourceItems.mintRead({ binding, itemId, entity: fileRef, audience })
                     │ 2. presignSourceItem(proof)  ── relay read, caller proven by the exit ──▶ control plane
                     │                                   3. redeem the proof in the scope (spent, key re-checked as the minter)
                     │                                   4. binding, root and typed host from the platform's own record
                     │                                   5. connector call, role `presign`, as the connection  ──▶ app worker
                     │                                        resolve the item at the provider (HEAD / id walk), sign
                     │                                   6. judge the answer: resolved item inside the root,
                     │                                      host, https, life ≤ cap, response headers bound
                     │                                   7. settle the proof row (the audit row): outcome, expiry
                     │ ◀── { url, expiresAt } or a refusal ──
                     └ 302 Location: url   (no-store, no-referrer)            browser ── GET/Range ──▶ customer's server
```

A server read is the same up to step 7 with `audience: 'server'`; the answer then also carries an
admission the app's own `fetch` presents at the exit (§4.10).

## 4. The design, decision by decision

Each subsection states what is decided, why, and the alternative it turns down.

### 4.1 `GET` for one item first; `PUT` later

**Decided.** The first version presigns `GET` (and the `HEAD` a browser or a range client may send
first) for exactly one item. The request names one item; there is no folder, prefix or listing
presign. `PUT` is a later version of the same role, `method: 'PUT'`, refused until it is designed.

**Why.** A read is what blocks the app. A write has open questions the read does not: the conflict
rule (`fileSourceWriteRequest.conflict`, an `If-Match` on the provider's etag), the size cap, the
active-type rule K-54 applies to bytes a third party chooses, the binding's read-only mode
(file-bearing sources Q2, still open), and how the mirror learns of the write (the next sweep lands
it). And a leaked write link is worse than a leaked read link: it can plant or overwrite a file in
the customer's own storage, under their name.

**Rejected: `GET` and `PUT` together.** It would put a write into the customer's storage behind a
link before read-only bindings and write conflicts are decided, to save one later PR.

### 4.2 The permission check, per item, and who the call is made as

**Decided.** The app's **operation** is the check, and it leaves a **proof** the platform redeems.

- The app declares, beside the connector binding, which key reads its items and on which entity:
  `sourceReads: { permission: 'files:read', entity: 'file' }` (names are the app's). The declaration
  is rendered into `PERMISSIONS.md` like `uploadLinks` (K-54), so a new or widened source read is in
  the reviewed permission diff.
- Inside an operation a person called, `ctx.sourceItems.mintRead({ binding, itemId, entity, audience })`
  checks that key on that entity as the operation's caller, writes one row in the scope's own spine in
  the operation's transaction, and returns a single-use secret. It is `ctx.storeProof`'s shape: a
  rollback takes the row, so a proof from a failed operation redeems nothing; only the hash is stored;
  the secret is on the invocation's `minted` list, so the kernel's tripwire refuses it in an event,
  a table write, a platform intent or a log.
- **Only a principal mints.** A consumer, a schedule and a capability session are refused, as K-54 and
  the store proof refuse them: they have no person whose read this is. The app's own system door is
  not offered in v1 (§9 Q7).
- **The proof lives 60 seconds and is spent once**, by the redemption, whatever the provider then
  answers. A retry mints again.
- **At redemption the scope re-checks the declared key as the minter on the entity**, as a download
  link does on every read. Taking a person's read away stops their unspent proofs.
- **Who the call is made as.** The platform redeems as the app's install (the caller the exit proved),
  on behalf of the person the proof names. The connector call itself runs **as the connection**, as
  every connector call does: the connection's credential, the connection's binding, the envelope's
  actor `platform` (K-66). The audit row (§4.7) records all three: person, app, connection.

**Why.** The relay a page waits on carries no person, and an app's request is not evidence that a
check ran. A proof minted inside the operation binds the check to the one item and the one person,
and the platform can verify it without trusting the request. It reuses a shape the kernel has twice
(store proofs, download links), so the tripwire, the hashing and the refusal-without-oracle rules are
written once.

**Rejected:**
- **Trust the relay call, as the five reads do.** The platform could not say who opened a file, and an
  app path that forgot `ctx.check` would hand out links to every file of the binding.
- **The platform checks the person itself on the router hop (K-66 actor).** The platform does not know
  the app's vocabulary (`files:read` on `file`) without the declaration above, and with it, checking
  inside the operation is the same check with the transaction's guarantees.
- **`ctx.presign` inside the operation.** K-62: an operation never awaits an outside call inside its
  transaction. The proof is minted inside; the call is made by host code after the commit.

### 4.3 The transport: a sixth synchronous read over the proven-caller relay

**Decided (Q1).** `presignSourceItem(proof)` in `@substrat-run/vertical-host` posts to
`/internal/connections/presign` through the exit's relay, exactly as `syncConnections` does: no
credential, the caller `{vertical, tenantId, scopeId}` stamped by the egress worker from the
dispatch, the scope held to the caller's own by `checkRelayCaller`. The control plane then calls the
app's worker through the router's `ConnectorCalls`, signed with the K-58 envelope, with the new role.

**Why.** A page waits on the answer, which is the reason the owner kept the five reads (K-58,
amended 2026-12-11). It needs no new trust path: the caller is proven the way those five are, and the
call down to the connector is the call contract every connector already speaks (D-73).

**Rejected:**
- **The app's host code calls its own connector's signer directly.** The app's ordinary code never
  holds the key (D-91: only the platform-made connector call carries a field it cannot inject), and
  nothing would resolve the binding, fence the item, cap the life or record the call.
- **A deprecated up-call with the shared credential** (#3374). Withdrawn by K-58 step 7.
- **An intent in the outbox, answered later.** Correct for a write (D-90), useless for a click.

The hops are app → exit → control plane → router → app worker and back. That is several round trips
for a click; the build measures it (§10 step 4) before the owner decides whether a later version may
place the signer elsewhere (§9 Q8).

### 4.4 The connector role

**Decided.** One optional member on `ConnectorDefinition`, one new role on the call contract:

```ts
// sketch — names are proposals
interface ConnectorDefinition {
  // …existing members
  presign?(ctx: ScopedConnectionContext, request: PresignRequest): Promise<PresignAnswer>;
}

interface PresignRequest {
  itemId: string;                 // as the binding's sweep landed it (fileSourceChange.itemId)
  method: 'GET';                  // 'PUT' later (§4.1)
  expiresInSeconds: number;       // already capped by the platform (§4.6)
  respond: {                      // chosen by the platform (§4.8); the signature must bind them
    contentType: string;
    disposition: 'attachment' | 'inline';
    filename: string;
  };
}

type PresignAnswer =
  | { ok: true; resolved: ResolvedItem; url: string; expiresAt: string }
  | { ok: false; refused: 'gone' | 'unreachable' | 'credential' | 'unsupported' };

interface ResolvedItem {
  itemId: string;                 // the provider's identity after resolution
  path: string;                   // relative to the provider's root, as the provider will serve it
  ancestors?: string[];           // for an id-addressed provider: the ids up to its root
  size: number | null;
  contentType: string | null;     // what the provider stores, before §4.8 overrides it
  etag: string | null;
}
```

- The connector **resolves before it signs**: an S3 connector sends one `HEAD` for the key; an
  id-addressed provider walks up from the id, as `locate()` does. The resolution is what the fence is
  judged on (§4.5) and what tells "gone" from "unreachable" (§4.12).
- The declaration `presigns: true` joins `sweeps`, `binds` and `dispatches` on the manifest's
  connector declaration, so the platform knows before calling whether the role exists.
- The role is scope-level: `bind`, `sweep`, `dispatch` and `presign` go to `/internal/connector-call`.
- The answer passes through the same `connectorCallResponse` envelope, with `uses` recorded as for
  every call, and with one difference: for this role the platform never stores the connector's error
  text (§4.7).

**Why.** It is the shape the issue proposes and the shape D-73 says every connector speaks, so a
platform connector or an outside release can implement it later without a second contract.

**Rejected: a `read` role that streams the bytes back over the call contract.** The answer is JSON
held to 2 MiB, buffered at every hop, and the bytes would cross the router and the control plane,
which the target says runs no provider code. §4.14 keeps a read role for providers that cannot
presign, in a later version, as a fetch description rather than bytes.

### 4.5 The fence: judged on the resolved item, never on a name from the caller

**Decided.**

1. **The root comes from the platform's record**, the binding stored at `vc:binding:<scopeId>`, never
   from the request or the proof. A file-source binding names its root in a form the platform reads:
   `fileSourceRoot: { path: string, itemId?: string }` in the binding's options, normalised by the
   connector's `bind` and checked by the platform when it is stored.
2. **The item id is held to a grammar before any provider call**, locally, in the control plane: no
   empty, `.` or `..` segment, no backslash, no percent-encoded separator or dot, no control character,
   NFC only, at most 1024 bytes. These are the Microsoft 365 fence's rules (`fencedPath`), made the
   platform's. The grammar matters most for self-hosted servers, some of which normalise `..` in a
   key that the bucket itself treats as literal.
3. **The resolved item is judged, not the requested one.** After the connector answers, the platform
   requires that `resolved.path` lies under the root at a segment boundary (`root/x`, never
   `rootx`), that `resolved.ancestors`, when the provider is id-addressed, contains the root's
   `itemId`, and that `resolved.itemId` is the item asked for. Anything else is refused as `gone`
   (§4.12), and the URL in the answer is dropped unseen.
4. **A folder is not presigned.** `resolved` must be a file.

**What it guarantees, stated exactly.** For a connector the platform runs (a first-party connector or
an outside release, D-73), the platform's check binds the connector's answer to the binding. For an
**app-defined** connector the resolution is reported by the app's own code, which also holds the
signing key: the fence stops a mistake (a wrong id, a key from another binding, a path trick) and
makes every presign go through the record, but it cannot stop an app that means to sign something
else with a key it holds. That is D-91's statement — a connector is structure, not a security
boundary — and the install review already shows that the app sees that key. The strong form is the
platform signing itself (§9 Q8).

**Rejected:**
- **Judge the item id the app sends.** It is a name from the caller. A path trick, or an id from
  another binding, would pass whatever the provider makes of it.
- **Leave the fence to each connector**, as Microsoft 365 does today. Every file source would carry
  its own rules, and the platform could not say what any of them guarantees.
- **Require the item to have been landed by this binding** (a ledger of landed ids). It would be the
  strongest check against an id the binding never saw, but it is a new record growing with every item
  of every tenant. Left as a later option; the fence already bounds the damage to the bound folder,
  which the binding's grant gives the app anyway.

### 4.6 A short life, capped by the platform, and what a leaked link gives

**Decided.** The app asks for a life; the platform caps it. **Default 60 seconds, ceiling 300
seconds** (§9 Q3), against SigV4's 7 days. The cap is applied to the request the connector receives
and judged again on the answer: an `expiresAt` later than the cap is refused and the URL dropped. A
link is minted at the click, by the route that redirects to it (§4.11), so the page never holds a link
waiting to be clicked and the life only has to cover the redirect and the transfer's start.

**What a leaked link gives until it ends, stated so nobody relies on more:**

- Anyone holding it can `GET` that one item, and any byte range of it, from anywhere, any number of
  times, until `expiresAt`. A request already started may finish after it (the provider checks expiry
  when a request starts).
- **Revoking does not end it early.** Taking the person's key away, unbinding the folder, revoking the
  connection or suspending the tenant stops new links at once (the proof is re-checked at redemption,
  the binding and the connection are read live), and does nothing to a link already handed out. Only
  the customer can end one early, by rotating the key at their storage; the platform says so on the
  connection's page.
- It names no other item, cannot list, and cannot write.

**Why 300 and not less.** A video or a large file read in ranges keeps asking the provider; a link
shorter than the viewing breaks seeking. The app recovers by asking again (§4.9), so the ceiling
trades a re-ask against the window a leak stays open.

**Rejected:**
- **The provider's own maximum** (7 days for SigV4). A link from a page, a log or a screenshot would
  be worth a week.
- **A platform-held revocation list.** The bytes do not pass the platform, so nothing would consult it.

### 4.7 One audit row per presign, and the link in no log and no error

**Decided.**

- **The proof row is the audit row.** It lives in the scope's own spine, written at the mint and
  settled at the redemption: who minted it (the person), the entity, the binding, the connection, the
  method, the audience, the minted and redeemed times, the outcome (`issued`, or the refusal's reason
  from §4.12), the link's `expiresAt` when issued, the resolved size, and the **SHA-256 of the item
  id**, never the id or path itself. One row per presign, issued or refused. It grows with use inside
  the scope, not in the directory, so it adds no table to the one directory the target keeps small;
  rows older than a retention period are pruned (§9 Q5).
- **No spine event per presign.** A read is not a fact the spine records for any other door (the
  download link's own rule); the row is the record.
- **The link appears nowhere but the one answer.** Not in the proof row, an event, the admin log, an
  Analytics Engine point, a problem document, `last_error`, an invocation log line or an outbound-call
  line. Concretely:
  - the control plane logs no relay body, and the answer is never cached;
  - for the `presign` role the platform records a failed use by class only
    (`HTTP <status> from <provider>`, or `timeout`), never the connector's thrown message, which could
    carry the URL;
  - a refusal names a reason and never the item, the path, the host's path or the URL;
  - the invocation log already drops query strings (`pathOf`), and the outbound-call log records no
    query (`redactOutboundPath`); the server helper (§4.10) additionally records the host alone for a
    source-item fetch, since a provider may carry its signature in the path;
  - the redirect route (§4.11) answers `Cache-Control: no-store` and `Referrer-Policy: no-referrer`,
    so the link is not stored by an intermediary or leaked as a referrer.

**Why.** "Who opened which file, when" is the question an owner asks after a leak, and the scope is
where the person and the entity are already known. The link itself is a bearer credential for its
life; recording it anywhere makes a log a source of working links.

**Rejected:**
- **A row in the directory's admin log.** It grows with tenants times time, which the target moves out
  of the directory (K-70), and it does not know the person or the entity.
- **Only the connection's `last_ok_at`.** It says that something worked, not who opened what.

### 4.8 Response headers, so that a file cannot run as a page

**Decided.** The platform chooses the headers and the connector signs them into the link; a provider
that cannot bind them gets no browser link.

- **Disposition:** `attachment` with the file name (RFC 6266 and RFC 5987, as `attachmentDisposition`
  writes it). `inline` only when the app asks for it **and** the type is on a short list a browser
  shows rather than runs: images other than SVG, `application/pdf`, `text/plain`, audio and video.
- **Type:** the resolved type when it is not active, and `application/octet-stream` when it is. Active
  is K-54's list (`isActiveContentType`: HTML, XML and every `+xml` including SVG, JavaScript types,
  `text/xsl`, `multipart/x-mixed-replace`, the types a browser sniffs as HTML), judged on the essence.
- **How they are bound.** For S3 these are the signed query parameters `response-content-disposition`
  and `response-content-type`, which the provider sends as the response headers and which the
  signature covers, so the holder of the link cannot change them. A connector declares
  `presign: { bindsResponseHeaders: true }` only when its provider honours them; a connector that
  declares nothing gets server reads only (§4.10), where the app's own route serves the bytes with
  `hardenFileResponse` (`nosniff`, `CSP: default-src 'none'; sandbox`, `attachment`).
- **What cannot be set.** `X-Content-Type-Options` and a CSP cannot be set through a presigned S3
  link. The disposition and a non-active type are what keep a navigation from rendering a page. The
  documentation says this plainly, and why it matters most for a self-hosted server: when its S3
  service shares an origin with its admin interface, a page rendered there would run with that
  origin.

**Why.** The bytes are the customer's, but who uploaded them is often a third party, and the link is
opened from the app's screen. The platform already decided this rule for bytes it serves itself (K-54,
`attachment-serve.ts`); bytes served by the customer's server deserve the same.

**Rejected:**
- **The provider's stored type and no disposition.** An uploaded `.html` would open as a page on the
  customer's storage origin.
- **Always `attachment`.** A picture or a PDF could not be shown in place. The short list keeps that
  without admitting anything that runs.

### 4.9 Range requests

**Decided.** Range is passed through, never interpreted, on every path.

- **Browser:** a presigned `GET` admits `Range` (the header is not signed) and the provider answers
  206. A `<video>` or `<audio>` element sends ranges without CORS. When a link expires during playback,
  the element's next range is refused by the provider; the app's player asks its redirect route again
  (the route mints a fresh link), which the documentation shows.
- **Server:** the server helper (§4.10) forwards one `Range` and `If-Range`, and returns the provider's
  206 or 416 as it came.
- **Relayed to the browser** through the app's own route: the route uses `parseByteRange` and the
  attachment serve's rules (one range, `If-Range` with a strong etag only).

**Why.** Previews, media and large files need ranges, and the provider already does them correctly.

**Rejected: the platform splitting or coalescing ranges.** The bytes do not pass the platform on the
browser path, and on the server path the provider's answer is already the right one.

### 4.10 The app's own server reads the bytes too

**Decided (Q2).** A server read is a presign with `audience: 'server'`. The answer carries, beside the
URL, an **admission**: a short token signed by the control plane with the K-58 key family (issuer
`platform`) naming the tenant, the app's deployment, the scope, the connection, the method, the
SHA-256 of the exact URL, and the link's expiry. The app's server fetches the URL with
`fetchSourceItem(answer, { range })` from `@substrat-run/vertical-host`, which sends the admission in
one header. The egress worker:

- verifies the token with the control plane's public key (no round trip) and that its tenant and
  deployment are the caller the dispatch proves;
- admits **only that URL**, by its hash, with that method, until the expiry, and only to the
  connection's typed host as `typedHostRefusal` judges it;
- removes the header, follows no redirect (a redirect is a new URL with no admission), and
  **meters the transfer as `connection` with its bytes** (§4.13).

The server read is what text extraction, search and previews use when there is no copy, in the app's
own host code. The kernel's attachment-text job reads only the tenant's blob store today, so search
over items at the source is the app's own derivation landed in its own rows until a later version
gives the kernel a source for it (§8).

A read that only needs to happen **once, at landing** (a first text extraction, a thumbnail) can be
done today inside the sweep, which is already a dispatch for the connection and reaches the typed
host. That needs nothing from this RFC, and the documentation says so.

**Why.** A presigned link to the customer's server is reachable from the platform only inside a
dispatch for the connection (D-98). The admission extends that by exactly one URL, one method, for the
link's life, for the install the proof was redeemed for. The bytes go provider → exit → app worker,
once, as every other outbound byte does.

**This amends D-98's "per call" rule**, which keeps the typed host to the dispatch it belongs to. The
owner decides it (§9 Q2); if the answer is no, v1 ships the browser path alone and the server read
waits.

**Rejected:**
- **A public read (D-86).** A presigned link is a credential in a query string, and D-91 says a request
  that carries a credential is never a public read. It is also off in production and budgeted as
  something else.
- **Adding the typed host to the app's hosts.** D-98 rejected it: every request of the app in that
  tenant would reach the customer's server, long after the call.
- **A read relayed by the control plane.** The bytes would cross the router and the control plane,
  which the target says runs no provider code, and its duration would bound the file size.
- **Only at landing.** Search and previews on request would need the bytes again later.

### 4.11 Browser delivery, CORS, self-hosted servers and endpoints a browser cannot reach

**Decided.** Two ways to the browser, both documented, with the first as the default:

1. **A redirect (direct).** `mountSourceItemOpen` in `@substrat-run/vertical-host` mounts a `GET`
   route the app's screen links to. It runs the app's minting operation as the signed-in person,
   redeems, and answers `302 Location: <link>` with `Cache-Control: no-store` and
   `Referrer-Policy: no-referrer`. **A navigation, a download, an `<img>`, a `<video>` or an
   `<audio>` element need no CORS**: none of them is a cross-origin read by script. The customer's
   server needs no setting for this path.
2. **Relayed through the app's own route.** The same route, with `deliver: 'relay'`, fetches with the
   server read (§4.10) and streams the bytes back from the app's own origin under
   `hardenFileResponse`, with ranges. This is the path for:
   - **reading the bytes in script** (a PDF viewer, a canvas, `fetch()`), which on the direct path
     would need the customer's server to answer CORS;
   - **a customer's server the browser cannot reach** (published to the internet for the platform,
     but blocked for the person's network, or behind an address allowlist);
   - **a connector that cannot bind response headers** (§4.8).

   The bytes then pass the platform and are metered (§4.13).

**For the direct path in script**, the documentation names the exact settings a customer adds to
their server, for the app's origin only: `Access-Control-Allow-Origin: <the app's origin>`, methods
`GET, HEAD`, request header `Range`, exposed headers `Content-Range, Content-Length, Accept-Ranges,
ETag`. The platform never asks for `*`.

**A server the platform cannot reach** (a private address, a name that is not public, a port other
than 443) is refused when its address is saved (D-98), so no binding exists and no link is offered. A
person on the server's own network could reach it, but the platform can neither list nor resolve its
items; this is out of scope, and the documentation says so.

**Why.** The direct redirect is the cheapest path and asks nothing of the customer's server. The relay
covers every case the redirect cannot, without the customer having to configure CORS.

**Rejected:**
- **Return the link to the page in JSON.** The link would sit in the page and in script memory until
  used, and a longer life would be needed.
- **Require CORS on every customer's server.** Most self-hosted servers make it hard to set, and the
  common case (open or download a file) does not need it.

### 4.12 Refusals: unreachable, gone and not allowed, without telling an outsider what exists

**Decided.** The checks run in an order that asks the provider only after everything local has
passed, and each refusal is a problem document with the existing taxonomy and a reason:

| Order | Check | Refusal (code, reason) | Told to |
|---|---|---|---|
| 0 | The app's own key on its own entity, in the operation | the app's own `permission_denied`, which its route answers as **404**, as `serveAttachment` does (#3295) | the person |
| 1 | The caller is proven and not a preview or fork | the relay's existing refusals (`PROVEN_CALLER_REFUSAL`, `PREVIEW_CONNECTIONS_REFUSAL`), unchanged | the app |
| 2 | The proof: this scope's row, unexpired, unspent, minted by a person whose key still passes on the entity | `forbidden`, `source_read_refused` — one reason for every part, as `store_proof_refused` | the app |
| 3 | The binding is live in this scope and the connection is live | `forbidden`, `source_disconnected` | the app |
| 4 | The connector declares `presigns` (and `bindsResponseHeaders` for a browser link) | `conflict`, `source_presign_unsupported` | the app |
| 5 | The item id's grammar | `not_found`, `source_item_gone` | the app |
| 6 | The provider answers: network, DNS, TLS, timeout, 5xx | `unavailable`, `source_unreachable` (with `Retry-After` on 429/503) | the app |
| 7 | The provider refuses the connection's credential | `unavailable`, `source_credential_refused` | the app |
| 8 | The item exists, is a file, and its resolved identity is under the root | `not_found`, `source_item_gone` — the same answer for missing, a folder and outside the folder | the app |
| 9 | The answer: https, the typed or declared host, life within the cap, headers bound | `unavailable`, `source_unreachable`; the URL is dropped and a counter records the connector fault | the app |

- **The three the app must tell apart** are `source_unreachable` (and `source_credential_refused`, which
  says "reconnect the storage"), `source_item_gone`, and "not allowed" (`source_read_refused`,
  `source_disconnected`).
- **An outsider learns nothing.** A person without the key gets the app's 404 before the platform is
  asked. A request whose proof does not verify is refused at step 2, before any provider call, so its
  answer says nothing about any item. "Outside the folder" and "does not exist" are one answer after
  the same provider call, so neither the answer nor its timing tells them apart. No refusal carries
  the item id, the path or a URL.
- Each refusal settles the proof row with its reason (§4.7), and a provider failure is a failed use of
  the connection, as today.
- Every new reason gets its page at `apps/docs/errors/` through `lint:problem-codes`.

**Why.** This is what the issue asks, and it keeps K-54's "no oracle" rule: the only party told that
an item is gone is one that already holds a valid proof for it.

**Rejected: a distinct `outside_fence` reason.** It would tell a caller with a valid proof which
names exist outside the bound folder.

### 4.13 Metering bytes that never pass the platform

**Decided (Q4).**

- **The browser path's bytes are not metered**, because the platform cannot see them. What is counted
  is the presign: one `connection` request per issued link, per (tenant, app), with the resolved size
  kept on the proof row as an estimate, for the owner to read and never billed in v1.
- **Server reads and the relay are metered** as `connection` traffic with their bytes, the same class
  D-98 traffic uses. That needs the egress worker's `connection` verdict to carry bytes, which today it
  does not (only `public-read` and `capped` do). No cap in the first version, as D-98 decided for its
  traffic.
- **A rate cap on presigns** per person and per (tenant, app) bounds a compromised session walking a
  folder (§9 Q6). Over it, `rate_limited` with `Retry-After`.

**Why.** Billing a byte the platform did not carry would be a guess, and the customer already pays
their own storage's egress. The count of links and their size estimate is the evidence for any later
price.

**Rejected: bill the resolved size of every link.** A link may be used for a 1 KiB range, or not at
all, or many times.

### 4.14 Providers that cannot presign

**Decided.** A connector without `presign` is told apart before any provider call (§4.12 step 4,
`source_presign_unsupported`), so the app can say "this storage cannot be opened without a copy"
rather than "unreachable". For such a provider in v1 the app keeps the existing answer: land a copy
(the backup-folder path) or list only.

**Later, as its own design:** a `read` role that answers a **fetch description** instead of a URL: the
URL and a credential **by reference**, injected at the exit (D-91), admitted by the same per-URL
admission (§4.10). That serves providers whose download needs a bearer or a header; it is the server
read and the relay, never a browser link, since the credential cannot go to the browser. A provider
that needs a login session first needs the session handled by the platform before even that works.

**Rejected:** **streaming the bytes back over the call contract** (§4.4), and **giving the app's
server the credential** (D-91).

### 4.15 An explicit `content` value for "the bytes stay at the source"

**Decided.** `fileSourceChange.content` gains `'at-source'`:
`'follows' | 'unchanged' | 'too-large' | 'at-source' | null`, with `null` kept for folders. It is an
additive change to a published schema; a consumer that parses strictly at an older version refuses
the new value loudly, as K-39 prefers, and the change is released as a `minor` with its changeset.

**Why.** `null` already means "a folder"; overloading it makes the app guess. `'at-source'` tells the
app to offer the open route rather than a download of a copy.

**Rejected: keep `null`.** It is the ambiguity the issue reports.

## 5. What this does not protect against

- **An app-defined connector holds the signing key** during the platform's call (D-91: a key that
  signs cannot be injected). It can sign anything that key reaches. The platform's fence, cap and
  record bind every link that goes through the platform; they do not stop code that signs outside it.
  The install review already says the app sees the key.
- **A leaked link works until it expires**, whatever is revoked (§4.6).
- **The app pairs the item with the entity.** The proof names both, and the platform cannot read the
  app's tables to see that the entity holds that item. A wrong pairing is bounded by the fence: it can
  reach only items of the bound folder, which the binding already gives the app.
- **Bytes on the browser path are not seen**, so their volume is an estimate (§4.13).
- **A customer's server that ignores the signed response headers** while claiming to honour them
  serves its stored type; the declaration is the connector author's (§4.8).

## 6. What changes, by package (for the build)

| Package | Change |
|---|---|
| `@substrat-run/contracts` | `fileSourceChange.content` gains `'at-source'`; the presign request, answer, `ResolvedItem` and admission schemas; the role on `connectorCallRequestOf`; `presigns` and `bindsResponseHeaders` on the connector declaration; `fileSourceRoot` on a binding's options; the refusal reasons |
| `@substrat-run/kernel` | `ctx.sourceItems.mintRead`, the proof row (a **new spine table**), redemption with the re-check, settlement and pruning; `sourceReads` in the permission declaration |
| `@substrat-run/adapter-sqlite`, `@substrat-run/adapter-cloudflare` | the table and the redemption on both hosts, held by one contract suite; the connector transport carries the role |
| `@substrat-run/vertical-host` | `presign?` on `ConnectorDefinition` and `runRole`; `presignSourceItem`, `fetchSourceItem`, `mountSourceItemOpen`; log redaction for the route |
| `@substrat-run/control-plane-api`, `apps/control-plane` | the `/internal/connections/presign` relay read: redemption, binding, the call, the answer's judgement, the fence, settlement |
| `apps/vertical-egress` | the admission (after Q2), bytes on the `connection` meter |
| `tools/permission-diff` | the `sourceReads` declaration rendered into `PERMISSIONS.md` |

**Checkpoint notes for the build PRs.** The kernel PR adds a stored table to every scope's spine and
a declaration that is part of the permission surface; it is a `[CHECKPOINT]` PR and shows both at the
top of its description. No role, key or grant of any existing app changes.

## 7. Alternatives to the whole shape

- **Keep a copy of every file.** It is what the app does today and what its customer is leaving: the
  storage is the customer's precisely to avoid paying for it twice.
- **A platform-run proxy for every read** (bytes always through the platform). Simple to reason about,
  and it makes every open of every file platform traffic with a duration ceiling, for bytes the
  customer's server could hand to the browser itself. Kept as the relay mode (§4.11) for the cases
  that need it.
- **The platform signs SigV4 itself**, so no app code ever holds the key and the fence is enforced
  rather than checked. The strongest form; it is D-91's "SigV4 when an app needs it". §9 Q8.

## 8. Not proposed

- `PUT`, multipart upload, delete, listing or a folder link (§4.1).
- Kernel text extraction and attachment search over items held at the source. The app derives text
  in its own host code until a later design gives the kernel a source that is not the blob store.
- A ledger of landed item ids (§4.5).
- Reaching a server the platform cannot reach (§4.11).
- Any change to `connect-state.ts`, `connect-round.ts`, `/internal/connections/upsert`, the revoke
  path, or how a typed address is saved.

## 9. The owner's decisions

Each is open. The recommendation is stated so it can be turned down cleanly.

| | Question | Recommendation |
|---|---|---|
| Q1 | May the platform add a sixth synchronous read (`presignSourceItem`) to the five K-58 keeps, on the same proven-caller relay and with no credential? | **Yes.** A page waits for the answer, which is why the five were kept, and nothing new is trusted. |
| Q2 | May an app's server reach the customer's typed address outside a dispatch for the connection, for one exact URL, one method, until the link expires, with an admission the control plane signed? (It amends D-98's "per call" rule.) | **Yes**, in the same release as the browser path. Without it the app cannot extract text, search or preview without a copy, which is the issue's second need. If no, ship the browser path alone. |
| Q3 | How long may a link live? | **Default 60 seconds, ceiling 300.** Long enough to start a transfer and to seek in a video; a re-ask through the redirect route covers the rest. |
| Q4 | What is metered and billed? | **Count each issued link; meter server and relayed bytes as `connection`; bill nothing in v1;** keep the size estimate on the audit row. |
| Q5 | How long is the audit row kept? | **90 days**, then pruned in the scope. Long enough to answer "who opened what" after a leak is found; short enough that a busy scope does not grow without end. |
| Q6 | A cap on presigns? | **Yes: 120 per person per minute and 6000 per (tenant, app) per hour**, `rate_limited` over it. Opening files is bursty but not that bursty; a walk over a whole folder is. The numbers are first guesses for the build to measure. |
| Q7 | May an app's system door (no person) mint a source read, for a server job such as indexing? | **Not in v1.** A server job that needs bytes without a person runs at landing, in the sweep (§4.10). Revisit when an app shows a job that cannot. |
| Q8 | Does the platform sign SigV4 itself, so the key never reaches app code and the fence is enforced rather than checked? | **Not in v1; next**, once the role exists and the hop is measured. It is D-91's own trigger ("when an app needs it"), and it would let every S3-shaped connector drop its key field. v1 needs nothing from it, and the role's request and answer do not change when it comes. |

## 10. Build plan, in small PRs

Each PR is additive, carries its changesets (a `minor` for each published package it changes), and
tests each refusal it adds on its own.

1. **Contracts.** `'at-source'`; the presign request, answer and `ResolvedItem`; the role on the call
   contract; `presigns`, `bindsResponseHeaders`, `fileSourceRoot`; the refusal reasons with their
   problem pages. *Tests:* each schema refuses what it must (an `expiresAt` that is not a date, a
   method other than `GET`, a root with a dot segment); the item grammar, one case per refused form.
2. **The kernel proof** — `[CHECKPOINT]`, a new spine table and a permission-surface declaration.
   `ctx.sourceItems.mintRead`, `sourceReads` in `PERMISSIONS.md`, redemption, settlement, pruning, on
   both adapters through one `sourceReadProofContractSuite`. *Tests:* refused with no declaration; for
   a consumer, a schedule and a capability session; when the key is refused (and the denial is
   recorded); a rollback leaves nothing redeemable; at redemption — expired, spent, another scope,
   another tenant, the key taken away since the mint — each the same `source_read_refused`; the
   secret refused in an event, a table write and a log; the settled row holds no item id or URL.
3. **The connector role.** `presign?` on `ConnectorDefinition`, `runRole`, the declaration flag, the
   local transport (D-93). *Tests:* a role call to a connector without it is refused as unsupported;
   the answer is held to its schema; a thrown message is not returned as the use's error text.
4. **The relay read.** `/internal/connections/presign` and `presignSourceItem`: caller, proof, binding,
   call, judgement, fence, settlement; the hop measured and logged per call. *Tests, one per row of
   §4.12:* unproven caller; preview; proof refused; binding gone; connection revoked; no `presigns`;
   grammar refusal without a provider call (asserted by a fixture that counts calls); unreachable
   (network, timeout, 503 with `Retry-After`); credential refused; missing, folder and outside the
   folder each `source_item_gone`; an answer to another host, over http, past the cap or without
   bound headers each dropped; and a sweep of every log, problem body, `last_error` and audit row for
   the issued URL, which must find none.
5. **The browser route.** `mountSourceItemOpen`: the 302 with `no-store` and `no-referrer`, the relay
   mode with `hardenFileResponse` and ranges, the invocation-log redaction. *Tests:* a person without
   the key gets 404; the headers chosen for an active type, an inline-safe type asked inline and an
   unsafe type asked inline; 206 and 416 in relay mode.
6. **The server read** (after Q2). The admission, `fetchSourceItem`, the egress check and `connection`
   bytes. *Tests on workerd:* the admitted URL passes and is metered with its bytes; another path,
   another method, an expired admission, another tenant's dispatch, a forged token and a redirect are
   each refused with nothing sent.
7. **Docs.** The concept page (open a file whose bytes stay at the customer's storage), the exact
   CORS settings for script reads, what a leaked link gives, and the target document's §8 row for the
   parts that are built.

When step 6 (or step 5, if Q2 is no) is released, the PR that completes it names the versions of
`@substrat-run/contracts` and `@substrat-run/vertical-host` an app needs.
