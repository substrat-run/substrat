---
status: building
layer: plan
description: "Scoped, synchronous presigned reads and uploads for file-source items whose bytes stay at the customer's storage (#4315). An app's operation checks its own key and mints a single-use proof; host code redeems it through the platform, which resolves the binding from its own record, runs the connector as the connection, judges the resolved item and the link itself against the bound folder, caps each link's life and settles one audit row. GET for one item; uploads as a single PUT or a multipart upload with resume, no silent overwrite, limits bound into each link, abandoned parts aborted, and the finished file landed once. Server-side work on an item runs as a call made for the connection. Reads are built first. The owner answered its five questions on 2026-12-24; the read half is built behind a switch that is off, and the upload contracts and the scope's upload session are built with nothing calling them (#4315)."
---

# RFC: presigned reads and uploads for file-source items whose bytes stay at the source

> **Target architecture — read this RFC with the connector contract of the target.** One call
> contract for every connector, placement as a registration fact, credentials injected at the
> platform's exit and a connection's typed address reached only for its own calls are §8 of
> [target-architecture.md](../target-architecture.md#8-egress-credentials-and-connectors). What is
> decided and what is built is there, and only there.

**Status: accepted on 2026-12-24, and built in small PRs, each half off unless its switch (`SOURCE_ITEM_PRESIGN`, `SOURCE_ITEM_UPLOAD`) is on: reads, uploads signed by the platform, the tenant's read or read-write choice per folder, the abort of open uploads, the caps, the folder check and the question before a folder is connected (§13 to §24). What is still missing is §25.** The owner
answered §11's five questions as recommended, with three changes written into the text below:
multipart parts are **16 MiB**, not 64 (§5.2); the platform **never deletes an object it cannot prove
it wrote** (§5.8, §5.11); and §4.17 says how files that are already connected become searchable. §13
records what the first build PR made, what it decided while building, and what it left for later.

It answers
[#4315](https://github.com/substrat-run/substrat/issues/4315). It is a design before code, as the
issue asks, because it decides who can get a working link to a customer's file.

- **Uploads are in scope** (revised 2026-12-24, at the owner's word), because large files are to be
  uploaded to the customer's storage directly.
- **Revised after review the same day.** The platform now judges the link itself, not only the
  connector's report. The open route refuses cross-site requests. Revoke and unbind abort open
  uploads. Server-side work runs as a call made for the connection, so D-98 is not amended.

Everything that is not the owner's to decide is settled in the text. §11 records the five questions
that were, and the owner's answers.

Written against `origin/main` at `1198fdee8`. References are to symbols and files, not lines.

---

## 1. The ask

An app lands a file source's items **without their bytes**. Its customer's storage is an object store
the customer already pays for, and often runs themselves: an S3 service on a NAS, a self-hosted
object server, or a low-cost S3-compatible cloud. Only the folders the tenant marks as backup folders
are copied into the tenant's attachment store. Every other item is listed with no bytes, so that the
platform does not hold a second copy. The app is about to stop keeping copies of files people upload
through it too. It wants those uploads, large ones included, to go to the customer's storage
directly.

What the first versions must give the app:

1. **`GET` for one item** of the scope's own binding, after the app has checked its own read key on
   the file.
2. **Work on the app's server** too. Text extraction, search indexing and previews need the bytes when
   there is no copy.
3. **Uploads, large files included**, straight to the customer's storage. Either a single `PUT` or a
   multipart upload. Resumable, into the bound folder only, and never silently over an existing file.
4. **Self-hosted servers.** The browser opens a link without special CORS settings on the customer's
   server where that is possible. Where it is not, the documentation names exactly what is needed.
5. **Clear refusals**, so the app can tell "the storage is unreachable" from "the file is gone" from
   "not allowed".

The app's connector is an app-defined connector (D-64), so it runs in the app's own worker:

- one non-secret field holds the customer's server address (`reaches: true`, D-98);
- its secret key field is bound to no host (`sentTo: { hosts: [] }`, D-81), because SigV4 signs
  locally and never sends the key.

## 2. What exists today, and what is missing

| Need | On `main` | Gap |
|---|---|---|
| A connector role a request can wait on | The call contract's roles are `probe-candidate`, `probe`, `activity`, `bind`, `sweep`, `reconcile`, `sweep-connection`, `send` and `dispatch`, plus a first-party `checkout` (`connectorCallRequestOf`, contracts' `vertical-connector.ts`). Only the control plane starts a call. It goes through the router's `ConnectorCalls` entrypoint, signed as `router`/`call` with the actor `platform` (K-58, K-66). | No role answers for one item on request. `ConnectorDefinition` (`vertical-host/src/connectors.ts`) has no presign, process or upload member. |
| An app asking the platform and waiting | Five synchronous reads stay after #3374 (K-58 as amended 2026-12-11): `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress`. They send no credential. The egress worker's `relay()` stamps the caller `{vertical, tenantId, scopeId}` from the dispatch, and the control plane's `relay-caller.ts` holds the named scope to it. `syncConnections` already runs an app connector's `sweep` role synchronously. | No end user travels on a relay call; the docs say the app's operation is the authorising act. |
| A proof that an operation checked a key | `ctx.storeProof` (`kernel/src/store-proof.ts`, K-64): checked in the operation, with a row in the scope's spine. The secret is 256 bits, only its hash is stored, it is single use, and it is judged again at redemption. | Not for a connector, and not bound to an item. |
| A link to bytes the platform holds | `ctx.attachments.mintDownloadUrl` (`kernel/src/download-link.ts`, #3139) is minted by a principal in a mutation, and the target's `readPermission` is checked again as the minter on every read. `attachment-serve.ts` serves with `nosniff`, `CSP: default-src 'none'; sandbox`, `Content-Disposition: attachment`, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`, and answers a single `Range` with 206 or 416. K-54's upload link (`ctx.attachments.mintUploadUrl`) takes one file of at most 25 MiB, judges active types, and needs a declared `uploadLinks: { maxBytes, contentTypes? }` rendered into `PERMISSIONS.md`. Both refuse a non-principal minter (`download_link_delegation`, `upload_link_delegation`). | Bytes in R2 only. |
| The typed address | D-98, `switched` in the target. The control plane puts the connection's typed host on the one dispatch made for that connection. The egress worker admits it by `typedHostRefusal` (https, port 443, a public name, not the platform's), and meters it as `connection`, counting requests only. | Reachable only inside a dispatch for the connection. |
| A folder fence | Microsoft 365's file source fences by resolved id. `fence.ts` holds the path grammar (`fencedSegment`, `fencedPath`), which refuses dot segments, separators, percent-encodings and non-NFC names. The walk up `parentReference.id` to the bound folder is a closure named `locate` inside `files.ts`'s sweep. Its write names a conflict rule (`replace`, `rename` or `fail`). `rename` never asks the provider to pick a name; it writes `name (xxxxxxxx).ext`. | Each connector writes its own fence. No app-defined file source has one the platform reads. |
| Writing to a file source | `fileSourceWriteRequest` (contracts' `file-source.ts`): a vertical's event names up to 20 attachments already in R2 (`FILE_SOURCE_MAX_FILE_BYTES` = 50 MiB, `FILE_SOURCE_MAX_WRITE_BYTES` = 100 MiB), and the connector's dispatch copies them out. | Every byte goes through R2 first, which is the copy the customer is avoiding. Nothing for a large file, and no multipart code anywhere. |
| Saying "the bytes stay at the source" | `fileSourceChange.content` is `'follows' \| 'unchanged' \| 'too-large' \| null`, and `null` is used for folders. Delivery is at least once, keyed by `itemId`: a landing operation upserts by the item's id (`file-source.ts`). | No value for an item whose bytes stay at the source. |
| Audit of a connector call | `recordConnectionUse` updates the connection row (`last_ok_at`, `last_error` of up to 2000 characters, and the status) and writes an Analytics Engine point. | No row per call. A connector's thrown message lands in `last_error`, so it could carry a URL. |
| Signing | Header SigV4 in `adapter-cloudflare/src/directory-object-export.ts` (`signV4`), for the platform's own exports. | No query presign anywhere. |
| An agent's call | An operation can be left out of the MCP tools with `mcp: false` (`vertical-host/src/operation-surface.ts`). An `act` capability session is a capability session. | The kernel cannot tell a person's call made through an agent from one made in a browser. |

[file-bearing-sources.md](file-bearing-sources.md) §11 says "no live listing": a screen reads the
mirror. That stays true. This RFC adds a live **read of one item's bytes** and a live **upload of one
file**, not a live listing.

## 3. The flows, on one screen

**Read.**

```
person ── click on the app's page ──▶ app route GET /…/files/<entity id>/open   (same-origin only, §4.12)
   1. operation as the person:  assertAllowed(await ctx.check('files:read', fileRef))
                                proof = await ctx.sourceItems.mintRead({ binding, itemId, entity: fileRef })
   2. presignSourceItem(proof) ── relay call, caller proven by the exit ──▶ control plane
        3. redeem the proof in the scope (spent; key checked again as the minter)
        4. binding, bucket, root and typed host from the platform's own record
        5. connector call, role `presign`, as the connection ──▶ app worker: resolve the item (HEAD), sign
        6. judge the resolved item inside the root, AND parse the link: host, path = bucket/root/path,
           only the expected query parameters with the values the platform chose, life within the cap
        7. settle the proof row (the audit row): outcome, expiry
   ◀── { url, expiresAt } or a refusal
   302 Location: url  (no-store, no-referrer)           browser ── GET/Range ──▶ customer's server
```

**Work on the server** (text, index, preview): the same proof, then `processSourceItem(proof, task)`.
The platform makes a `process` call to the connector for the connection, inside which the typed host
is reachable as D-98 already allows. The results land through the binding's operation (§4.11).

**Upload.**

```
person ── choose file on the app's page ──▶ app route (same-origin only)
   1. operation:  assertAllowed(await ctx.check('files:upload', folderRef))
                  start = await ctx.sourceItems.mintUpload({ binding, directory, name, size, contentType, conflict })
   2. startSourceUpload(start) ──▶ control plane: redeem; caps on open uploads; build the key inside the root;
        HEAD it; plan single or multipart; connector `upload.start` (CreateMultipartUpload);
        record the open upload on the connection — or abort at once if the record cannot be written
   3. per batch of parts: continue proof ──▶ `upload.presignParts` ──▶ part links, each parsed and judged
        browser ── PUT part (exact signed length) ──▶ customer's server
   4. after a dropped connection: continue proof ──▶ `upload.status` (ListParts) ──▶ links for missing parts only
   5. complete proof ──▶ `upload.complete`: ListParts; check every part and the total;
        CompleteMultipartUpload with If-None-Match: *; resolve and judge the item inside the root;
        land it through the binding's operation as the connection; settle the session row
   (abandoned, revoked or unbound: the platform aborts the uploads it recorded; the customer's lifecycle rule is the backstop)
```

## 4. Reads, decision by decision

Each subsection states what is decided, why, and the alternative it turns down.

### 4.1 Reads and uploads in one design; reads built first

**Decided.**

- One design covers `GET` for one item (this section), work on one item by the app's server (§4.11),
  and the upload of one file (§5).
- A read presigns `GET` and `HEAD` for exactly one object. There is no folder, prefix or listing link,
  and no delete. §4.6 is what makes that true of the link itself.
- The build lands reads first (§12, steps 1 to 7). Uploads follow (steps 8 to 14), and are turned on
  for a customer only once the owner's answer to §11 Q2 is met.

**Why one design.** An upload is a presigned `PUT`, or one per part, behind the same proof, relay,
fence, link check and audit rule. Designing it separately would invent each of them twice.

**Why reads first.** A write has more to get right: the conflict rule, the limits the provider
enforces, resume, clean-up and landing (§5). A leaked or forged write link is also worse than a read
link, because it can plant a file in the customer's own storage under their name.

**Rejected:**
- **`GET` only, with `PUT` as a later design of its own.** That was this RFC's first version. The owner
  put uploads in scope, and they share the whole trust path.
- **Copy every upload through R2** (`fileSourceWriteRequest` as it is). That is the copy the customer is
  avoiding, and it is capped at 50 MiB per file and 100 MiB per write.

### 4.2 The permission check, per item, and who the call is made as

**Decided.** The app's **operation** is the check, and it leaves a **proof** the platform redeems.

**The declaration.** Beside the connector binding, the app declares which key reads its items, and on
which entity: `sourceReads: { permission: 'files:read', entity: 'file' }` (the names are the app's).
It is rendered into `PERMISSIONS.md` as `uploadLinks` is (K-54), so a new or widened source read is in
the reviewed permission diff. Uploads have their own declaration (§5.3).

**The mint.** Inside an operation a person called, `ctx.sourceItems.mintRead({ binding, itemId,
entity, audience })` does three things:

1. checks that key on that entity, as the operation's caller;
2. writes one row in the scope's own spine, in the operation's transaction;
3. returns a single-use secret.

It has `ctx.storeProof`'s shape. A rollback takes the row, so a proof from a failed operation redeems
nothing. Only the hash is stored. The secret goes on the invocation's `minted` list, so the kernel's
tripwire refuses it in an event, a table write, a platform intent or a log.

**Who may mint:**

- **Only a principal.** A consumer, a schedule and a capability session (an `act` capability included)
  are refused, as download and upload links refuse them: no person's read stands behind them.
- **Not the app's system door** in v1. A server job with no person runs as the connection, at landing
  or through `process` (§4.11).
- **Not a person's call made through an agent** in v1. A link handed to an agent lands in a model
  provider's context and logs, for its whole life. The kernel cannot tell such a call apart today, so:
  - the routes that mint (§4.12, §5) take only a browser session, and refuse a bearer token;
  - the minting operations are declared `mcp: false`, so they are never MCP tools;
  - the build adds a mark on the invocation for a call that arrived through the MCP surface. The verbs
    refuse it as `forbidden`, with reason `source_link_delegation` (§12, step 2).

**Life and use.** The proof lives 60 seconds and is spent once, by the redemption, whatever the
provider then answers. A retry mints again.

**At redemption** the scope checks the declared key again, as the minter, on the entity, as a download
link does on every read. Taking a person's read away stops their unspent proofs.

**Who the call is made as.** The platform redeems as the app's install (the caller the exit proved),
on behalf of the person the proof names. The connector call itself runs **as the connection**, as
every connector call does: the connection's credential and binding, with the envelope's actor
`platform` (K-66).

**Why.** The relay a page waits on carries no person, and an app's request is no evidence that a check
ran. A proof minted inside the operation binds the check to one item and one person, and the platform
can verify it without trusting the request. It reuses a shape the kernel has twice (store proofs and
download links).

**Rejected:**
- **Trust the relay call, as the five reads do.** The platform could not say who was given a link, and
  an app path that forgot `ctx.check` would hand out links to every file of the binding.
- **The platform checks the person on the router hop (the K-66 actor).** Without the declaration it
  does not know the app's vocabulary, and with it, checking inside the operation is the same check with
  the transaction's guarantees.
- **`ctx.presign` inside the operation.** K-62: no outside call is awaited inside a transaction.

### 4.3 The transport: synchronous calls over the proven-caller relay

**Decided.** `presignSourceItem(proof)` in `@substrat-run/vertical-host` posts to
`/internal/connections/presign` through the exit's relay, exactly as `syncConnections` does:

- no credential is sent;
- the egress worker stamps the caller from the dispatch;
- `checkRelayCaller` holds the scope to the caller's own.

The control plane then calls the app's worker through the router's `ConnectorCalls`, signed with the
K-58 envelope. `processSourceItem` and the upload calls use the same relay, each on its own path.
Whether the platform adds these calls at all is §11 Q1.

**Why.** A page waits for the answer, which is the reason the five reads were kept (K-58, amended
2026-12-11). The caller is proven as it is for those five, and the call down to the connector is the
call contract every connector speaks (D-73).

**Rejected:**
- **The app's host code calls its own connector's signer directly.** Its ordinary code never holds the
  key (D-91), and nothing would resolve the binding, fence the item, check the link or record the call.
- **A deprecated up-call with the shared credential** (#3374), which K-58 step 7 withdraws.
- **An intent in the outbox, answered later.** Right for a write in another app (D-90), useless for a
  click.

The hops are app → exit → control plane → router → app worker, and back. The build measures them
(§12, step 4).

### 4.4 The read role

**Decided.**

```ts
// sketch — names are proposals
interface ConnectorDefinition {
  // …existing members
  presign?(ctx: ScopedConnectionContext, request: PresignRequest): Promise<PresignAnswer>;
  process?(ctx: ScopedConnectionContext, request: ProcessRequest): Promise<ProcessAnswer>;   // §4.11
  upload?: SourceUploader;                                                                    // §5.1
}

interface PresignRequest {
  itemId: string;                 // as the binding's sweep landed it (fileSourceChange.itemId)
  method: 'GET';
  expiresInSeconds: number;       // already capped by the platform (§4.7)
  respond: {                      // chosen by the platform (§4.9); the signature must bind them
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
  path: string;                   // relative to the bucket, as the provider will serve it
  ancestors?: string[];           // for an id-addressed provider: the ids up to its root
  size: number | null;
  contentType: string | null;     // what the provider stores, before §4.9 overrides it
  etag: string | null;
}
```

- **The connector resolves before it signs.** An S3 connector sends one `HEAD` for the key. The fence
  is judged on the resolution (§4.5), and the resolution is what tells "gone" from "unreachable"
  (§4.13).
- **The manifest declares the role.** It carries `presign: { scheme: 's3-sigv4', urlStyle: 'path' |
  'virtual-hosted' }`, next to `sweeps`, `binds` and `dispatches`. The scheme is what the platform
  parses the link by (§4.6). In v1 the only scheme is `s3-sigv4`; a connector declaring another gets no
  link until its check exists.
- **The role is scope-level**, served on `/internal/connector-call`.
- **The answer uses `connectorCallResponse`**, and its `uses` are recorded. For this role, `process`
  and the upload roles, the platform never stores the connector's error text (§4.8).

**Why.** It is the shape the issue proposes, and the one contract D-73 says every connector speaks.

**Rejected: a `read` role that streams bytes back over the call contract.** The answer is JSON capped
at 2 MiB, buffered at every hop, and the bytes would cross the router and the control plane.

### 4.5 The fence: judged on the resolved item, never on a name from the caller

**Decided.**

1. **The root and the bucket come from the platform's record:** the binding stored at
   `vc:binding:<scopeId>`, never the request or the proof. A file-source binding names them in a form
   the platform reads, `fileSourceRoot: { bucket: string, prefix: string, itemId?: string }` in the
   binding's options. The connector's `bind` normalises it, and the platform checks it when it is
   stored.
2. **The item id is held to a grammar before any provider call**, locally in the control plane:
   - no empty, `.` or `..` segment;
   - no backslash, and no percent-encoded separator or dot;
   - no control character;
   - NFC only, at most 1024 bytes.

   These are the rules of the Microsoft 365 grammar (`fencedPath` in `fence.ts`), made the platform's.
   They matter most for self-hosted servers, some of which normalise `..` in a key the bucket treats
   as literal.
3. **The resolved item is judged, not the requested one.**
   - `resolved.path` must lie under the prefix at a segment boundary (`prefix/x`, never `prefixx`).
   - For an id-addressed provider, `resolved.ancestors` must contain the root's `itemId`.
   - `resolved.itemId` must be the item asked for.

   Anything else is refused as `gone` (§4.13), and the link is dropped unseen.
4. **A folder is never presigned.**
5. **The link is then judged against the same record (§4.6)**, so the resolution and the link cannot
   name different objects.

**What it guarantees.** For a connector the platform runs (first-party, or an outside release under
D-73), the checks in §4.5 and §4.6 bind every answer to the binding. For an **app-defined**
connector, its code also holds the signing key. The checks make every link that passes through the
platform exactly what this RFC says it is, but they cannot stop an app from signing a link by itself
outside the platform. That is D-91's statement: a connector is structure, not a security boundary.
Whether that is acceptable, and for what, is §11 Q2.

**Rejected:**
- **Judge the item id the app sends.** It is a name from the caller.
- **Leave the fence to each connector**, as Microsoft 365 does today. Every source would carry rules of
  its own, and nobody could say what they guarantee.
- **A ledger of landed ids**, to refuse an id this binding never saw. It is a record that grows with
  every item of every tenant. The fence already bounds the reach to the bound folder.

### 4.6 The link itself is judged, not only the connector's report

**Decided.** A presigned SigV4 link is fully parseable, so the platform parses every link a connector
returns, by its declared scheme, before anyone sees it. It drops the link as `source_unreachable` (a
connector fault, counted) unless **all** of these hold:

- **Scheme and port.** `https`, with no port or port 443, and no userinfo.
- **Host.** One rule: the connection's typed host for a path-style link, or exactly
  `<bucket from the record>.<typed host>` for a virtual-hosted one, as the connector's `urlStyle`
  declares. Nothing else, and never a host the version declares for other calls.
- **Path.** Decoded once by S3's encoding rules (each segment URI-encoded, `/` kept), it is exactly
  `/<bucket>/<prefix>/<resolved.path>` (path style) or `/<prefix>/<resolved.path>` (virtual-hosted).
  A path that decodes to anything else, or that needs a second decoding, is refused.
- **Query.** It holds only the SigV4 parameters (`X-Amz-Algorithm`, `X-Amz-Credential`, `X-Amz-Date`,
  `X-Amz-Expires`, `X-Amz-SignedHeaders`, `X-Amz-Signature`, and optionally `X-Amz-Security-Token`)
  plus, for each kind of link:
  - a read: exactly `response-content-type` and `response-content-disposition`, with the values the
    platform chose (§4.9), and optionally `x-id=GetObject`, the one extra the JavaScript SDK's
    presigner adds. `x-id` with any other value is refused. The SDK's flexible-checksum parameters
    (`x-amz-sdk-checksum-algorithm`, `x-amz-checksum-*`) are refused on a read, so a connector built on
    the SDK turns flexible checksums off when it presigns;
  - a single `PUT`: nothing more;
  - a part: exactly `partNumber` and `uploadId`, with the planned values.

  Any other parameter refuses the link: `list-type`, `acl`, `policy`, `cors`, `lifecycle`, `tagging`,
  `versionId`, `uploads`, `delete`, and the rest.
- **Signed headers.** `X-Amz-SignedHeaders` is exactly the set the kind of link needs:
  - a read: `host`;
  - a single `PUT`: `host`, `content-length`, `content-type` and `if-none-match`;
  - a part: `host` and `content-length`.

  `x-amz-checksum-sha256` is added to a `PUT` or a part when a checksum was given (§5.6).
- **Life.** `X-Amz-Date` is within 60 seconds of now, and `X-Amz-Date` plus `X-Amz-Expires` is within
  the cap (§4.7). `expiresAt` in the answer must agree.

**Why.** Without it, a link for the bucket with `?list-type=2`, or for `?acl`, `?policy` or `?cors`,
would pass every other check, and so would a `PUT` with `?policy` or `?lifecycle`. "One object, no
listing, no delete" holds only once the link itself is judged.

**Microsoft 365 is not covered for browser links.** Graph's `downloadUrl` has a lifetime Graph sets
(about an hour), binds no response headers, and has no scheme this check can read. Under these rules
it gets no browser link. It still has `process` (§4.11), since that is a call made for the connection.

**Rejected:**
- **Trust the URL because the resolution was judged.** The resolution is the connector's report; the
  link is what a browser uses.
- **Judge the host only.** Every bucket-level operation is the same host.

### 4.7 A short life, capped by the platform, and what a leaked link gives

**Decided.**

- **Life:** 60 seconds by default, 300 at most, for read and upload links alike, against SigV4's 7
  days. The cap is applied to the request and judged again on the link (§4.6).
- **Minted at the click.** A link is minted by the route that redirects to it (§4.12), so the page
  never holds a link waiting to be clicked.

**What a leaked read link gives until it ends**, stated so nobody relies on more:

- **One object, until `expiresAt`.** Anyone holding it can `GET` that one object, and any range of it,
  from anywhere, any number of times. A request already started may finish after `expiresAt`, because
  the provider checks expiry when a request starts.
- **Revoking does not end it early.** Taking the person's key away, unbinding, revoking the connection
  or suspending the tenant stops new links at once, but leaves links already handed out working. Only
  the customer can end one early, by rotating the key at their storage, and the connection's page says
  so.
- **It can travel as a referrer.** `Referrer-Policy: no-referrer` on the redirect governs the redirect
  only. A document opened `inline` from the customer's origin (a PDF with links) can send its own URL,
  signature included, as the referrer of a click, under the customer's server's policy. The cap bounds
  it.
- **Nothing else.** It names no other object, and cannot list or write.

A leaked part link can write only that part of that upload, at its signed length.

**Why 300 and not less.** Media read in ranges keeps asking. The app recovers from an expiry by asking
again (§4.10), so the ceiling trades a new request against a leak's window.

**Rejected:**
- **The provider's own maximum** (7 days).
- **A platform-held revocation list.** The bytes do not pass the platform, so nothing would consult it.

### 4.8 One audit row per presign, and the link in no log and no error

**Decided.**

**The proof row is the audit row.** It lives in the scope's own spine, is written at the mint, and is
settled at the redemption. It holds:

- the person, the entity, the binding and the connection;
- the audience (`browser` or `process`);
- the minted and redeemed times;
- the outcome: `issued`, or a refusal's reason;
- the link's `expiresAt`, and the resolved size;
- the **SHA-256 of the item id**, never the id or the path.

There is one row per presign, issued or refused. **The row says what was issued, not what was used:**
"a link to this file was issued to this person's session at this time". It cannot say the person opened
it, because the bytes never pass the platform. Rows grow inside the scope, not the directory, and are
pruned after a retention period (§11 Q5). An upload has one row of its own (§5.10).

**No spine event per presign.** A read is not a fact the spine records for any other door.

**The link appears nowhere but the one answer.** Not in the proof row, an event, the admin log, an
Analytics Engine point, a problem document, `last_error`, an invocation log line or an outbound-call
line:

- the control plane logs no relay body, and never caches the answer;
- for these roles, a failed use is recorded by class only (`HTTP <status> from <provider>`, or
  `timeout`), never the connector's thrown message;
- a refusal names a reason, never the item, the path or the URL;
- the invocation log drops query strings (`pathOf`), and the outbound-call log records no query
  (`redactOutboundPath`);
- **the route's own URL names the app's entity id, never the provider's item id.** For S3 the item id is
  the key, often a file name and personal data, and the invocation log keeps paths. It drops only query
  strings, so an item id in the path would undo the hashing above;
- the redirect answers `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

**Why.** "Who was given which file, and when" is the question asked after a leak, and the scope is where
the person and the entity are known. A link is a bearer credential for its life.

**Rejected:**
- **A row in the directory's admin log.** It grows with tenants times time (K-70), and it does not know
  the person or the entity.
- **Only the connection's `last_ok_at`.**

### 4.9 Response headers, so that a file cannot run as a page

**Decided.** The platform chooses the headers, the connector signs them into the link (§4.6 checks
they are there with the chosen values), and the platform **verifies that the customer's server
honours them** before it gives a browser link for that connection.

**Disposition:** `attachment`, with the file name as `attachmentDisposition` writes it. It is `inline`
only when the app asks for it **and** the type is on a short list a browser shows rather than runs:
- images other than SVG;
- `application/pdf`;
- audio and video.

`text/plain` is not on the list. A presigned link cannot set `nosniff`, and leaving it off costs a
download instead of a view.

**Type:** chosen by the platform from the file name's extension, from a short passive list (PDF, the
common image formats other than SVG, audio and video), and `application/octet-stream` for every other
name. The stored type is never trusted: whoever uploaded the file set it. As built, the type is chosen
before the connector is called, so the link's values are fixed before anything is signed. A type K-54
calls active (`isActiveContentType`) is never served inline.

**Bound** as the signed query parameters `response-content-type` and `response-content-disposition`.

**Verified, not declared.** Self-hosted S3 servers differ on these overrides, and some ignore them. A
server that ignores them would serve a third party's stored `.html` as HTML on its own origin. So:

- When a connection is tested (its probe) and when a folder is bound, the platform asks the connector
  to presign a read of one file under the root, with distinctive override values. The connector names
  the file through a `presign-sample` role, which may list the folder (it is handed `fetch`) but lands
  nothing; the platform then signs that file through `presign` with a type and a file name no stored
  object carries, both made of a fresh nonce (`application/x-<nonce>`, `<nonce>.bin`) so a server or a
  proxy cannot recognise the check and honour only its values, and judges the resolved item and the
  link as every read link is judged. One sample shows that the server honours the overrides in general,
  which is all this claims.
- The platform then fetches that link itself, `GET` with `Range: bytes=0-0`, after judging it by §4.6.
  It compares the answered `Content-Type` and `Content-Disposition` with the values it chose.
- **That fetch goes through D-98's egress checks, as a connection's own call does.** The link is held to
  `typedHostRefusal` at the moment of sending, the rule the egress worker holds every typed-host request
  to (`https`, port 443, a public DNS name that is not the platform's); the name is resolved by the
  platform's network at the fetch, which refuses a private address, so a name that pointed at a public
  address when it was saved and points at a private one now gets no answer, and so no browser link; and
  no redirect is followed (`redirect: 'manual'`): a server that redirects a signed read does not pass.
  The read has a 10-second limit and its body is cancelled unread.
- The result is recorded on the connection (its connector state, under `vc:source-headers:<link host>`,
  outside the state a connector is handed), against **the host the link names**: the typed host for a
  path-style link, `<bucket>.<typed host>` for a virtual-hosted one. So two bindings of one connection
  to different buckets reach two servers and are checked apart, and a pass earned on one never admits
  links to another, nor a pass from before a connector changed its URL style. The record holds the
  time, that host, and one of
  `verified`, `ignored`, `redirected`, `unreachable`, `no-file` or `refused`. No item, link or header
  value is recorded, and a failure is an outcome, never the runtime's error text.
- **It is checked again when the host a link names changes** (an address, a bucket or a URL style:
  a pass names the host it ran against, so a new one has none), **and after 7 days**: as built, the read that finds no current pass runs the check
  itself before it answers, rather than a sweep. A check that did not pass is not run again by a read
  for 60 minutes, so a read cannot make the platform call a server on every click.
- Testing the connection shows the outcome as a fact, "Files open in a browser".

A connection that has not passed gets no browser link (`source_presign_unsupported`). It keeps
`process`. A folder with no file yet cannot be verified, so it gets no browser link until it has one.

**What cannot be set.** A presigned S3 link cannot set `X-Content-Type-Options` or a CSP. The
disposition and a non-active type are what keep a navigation from rendering a page. The documentation
says why this matters most for a self-hosted server whose S3 service shares an origin with its admin
interface.

**Why.** The bytes are the customer's, but whoever uploaded them may be a third party. The platform
already holds this rule for bytes it serves itself (K-54, `attachment-serve.ts`).

**Rejected:**
- **The connector's declaration alone.** Its failure is a page running on the customer's origin, and
  the platform can check it instead.
- **The stored type and no disposition.**
- **Always `attachment`.**

### 4.10 Range requests

**Decided.** A range is passed through and never interpreted.

- A presigned `GET` admits `Range` (an unsigned header), and the provider answers 206.
- A `<video>` or `<audio>` element sends ranges without CORS.
- When a link expires during playback, the player asks the app's open route again, which mints a fresh
  link. The documentation shows how.

**Why.** The provider already does ranges correctly.

**Rejected: the platform splitting or coalescing ranges.** The bytes do not pass it.

### 4.11 Work on the app's server: a call made for the connection

**Decided.** Text extraction, search indexing, thumbnails and previews on request run as a **`process`
call**: a connector role the platform calls for the connection, as it calls `sweep`.

- **The request.** The app's operation mints the proof with `audience: 'process'`. Host code calls
  `processSourceItem(proof, { task })`, where `task` is a name the app's connector understands, such as
  `extract-text` or `thumbnail`.
- **The platform.** It redeems the proof and reads the binding from its record, as for a presign. It
  holds the item id to the grammar, and calls the connector's `process` role as the connection.
- **The connector.** It reads the item as its sweep reads, inside a dispatch for the connection, where
  D-98 already admits the typed host. It derives what the task asks for (with
  `@substrat-run/attachment-extractors`, for text), and answers with `resolved` and the inputs to land.
  The platform lands them through the binding's own operation, as the connection, as it lands a
  whole-connection sweep (§15).
- **Judged by the same rules.** The platform judges `resolved` inside the root (§4.5). If it is not,
  the call is refused as `gone`, and the landing is refused with it.
- **Recorded the same way.** One audit row, the proof's, with the audience `process`.
- **Bounded.** The call runs within the connector-call time limit and the app worker's memory, reading
  the bytes as a stream. A result is the app's own rows: text, an index entry, a small preview. The
  file's bytes are not copied to R2 unless the app chooses to keep a preview as an attachment.
- **At landing it costs nothing extra.** The same work can run once inside the sweep, which is already a
  call for the connection.

**Why.** D-98 already lets the app's worker reach the typed host inside a call made for the
connection. Indexing and previews are jobs, not clicks, so they need no new egress rule.

**What it cannot do** is stream bytes to a waiting browser. Those are the relayed read and the relayed
upload:
- script reads on a server without CORS;
- a server the browser cannot reach;
- uploads to a server without CORS.

They need the app's own server to reach the typed host outside a call for the connection, which amends
D-98. That waits as a decision of its own, for when a customer cannot set CORS (§10).

**Rejected:**
- **An admission letting the app's server fetch the link** (this RFC's earlier §4.10). It amends D-98
  for the common case that does not need it.
- **A public read (D-86).** A presigned link is a credential in a query string.
- **A read relayed by the control plane.**

### 4.12 Browser delivery, the open route, CORS and servers a browser cannot reach

**Decided.** `mountSourceItemOpen` in `@substrat-run/vertical-host` mounts
`GET /…/<entity id>/open`, named by the app's entity, never the provider's item id (§4.8). It:

- **refuses a cross-site request before anything is minted.** `Sec-Fetch-Site` must be `same-origin`
  or `none` (a typed or bookmarked address). Otherwise it answers 403, `source_open_cross_site`, and
  writes no row. Without this, any page the person visits could load the route as an `<img>` and write
  audit rows in their name, spending their link cap. A browser that sends no `Sec-Fetch-Site` must
  present a one-use token the app's page embeds (`?t=`, below);
- **takes only a browser session**, never a bearer token (§4.2);
- runs the app's minting operation as the signed-in person, and redeems the proof;
- answers `302 Location: <link>` with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

**The one-use token**, for a browser that sends no `Sec-Fetch-Site`. The app's page is rendered for a
signed-in person, and embeds a token `mintSourceOpenToken` makes for one entity:

- it is an HMAC-SHA256 over the entity id, a digest of the person's session, an expiry and a random
  nonce, under a secret the app holds (never the platform's);
- it lives 60 seconds by default and 300 at most;
- the route takes it only for the same entity and the same session, before its expiry, and only once:
  its nonce is claimed in a store the app provides (`SpentTokens`), and a second use is refused;
- an altered, expired, reused, other-entity or other-session token is refused as cross-site is, with no
  row written.

A browser that sends `Sec-Fetch-Site: same-origin` or `none` needs no token. One that sends
`cross-site` or `same-site` is refused, token or not.

**A navigation, a download, an `<img>`, a `<video>` and an `<audio>` element need no CORS**, because
none is a cross-origin read by script. The customer's server needs no setting for opening, downloading,
showing a picture or playing media.

**For a script read** (a PDF viewer, a canvas, `fetch()`), the customer's server must answer CORS. The
documentation names the exact rule, for the app's origin only:
- `Access-Control-Allow-Origin: <the app's origin>`, never `*`;
- methods `GET` and `HEAD`;
- request header `Range`;
- exposed headers `Content-Range`, `Content-Length`, `Accept-Ranges` and `ETag`.

Without it, the app shows such a file by opening it rather than embedding it. Uploads need more (§5.7).

**A server the browser cannot reach**, published for the platform but blocked for the person's network,
gets `process` and no browser bytes in v1 (§10). **A server the platform cannot reach** (a private
address, a name that is not public, a port other than 443) is refused when its address is saved
(D-98), so no binding exists.

**Rejected:**
- **Return the link to the page in JSON.** It would sit in the page until used.
- **Require CORS on every customer's server.** Opening a file does not need it.

### 4.13 Read refusals: unreachable, gone and not allowed, without telling an outsider what exists

**Decided.** The checks run in an order that asks the provider only after everything local has passed:

| Order | Check | Refusal (code, reason) | Told to |
|---|---|---|---|
| 0 | The route: same-origin, a browser session | `forbidden`, `source_open_cross_site` | the browser |
| 1 | The app's own key on its own entity, in the operation | the app's own `permission_denied`, answered by its route as **404**, as `serveAttachment` does (#3295) | the person |
| 2 | The caller is proven, and not a preview or fork | the relay's existing refusals (`PROVEN_CALLER_REFUSAL`, `PREVIEW_CONNECTIONS_REFUSAL`) | the app |
| 3 | The proof is this scope's row, unexpired and unspent, minted by a person whose key still passes | `forbidden`, `source_read_refused` (one reason for every part, as `store_proof_refused`) | the app |
| 4 | The rate caps (§4.14) | `rate_limited`, with `Retry-After` | the app |
| 5 | The binding and the connection are live | `forbidden`, `source_disconnected` | the app |
| 6 | The connector declares the role, a known scheme, and (for a browser link) a connection that passed §4.9 | `conflict`, `source_presign_unsupported` | the app |
| 7 | The item id's grammar | `not_found`, `source_item_gone` | the app |
| 8 | The provider answers: network, DNS, TLS, timeout, 5xx | `unavailable`, `source_unreachable` (with `Retry-After` on 429 or 503) | the app |
| 9 | The provider refuses the credential | `unavailable`, `source_credential_refused` | the app |
| 10 | The item exists, is a file, and resolves under the root | `not_found`, `source_item_gone`: one answer for missing, a folder, and outside the folder | the app |
| 11 | The link passes §4.6 | `unavailable`, `source_unreachable`; the link is dropped, and a connector-fault counter records it | the app |

**The three the app must tell apart:**
- unreachable: `source_unreachable`, or `source_credential_refused`, meaning "reconnect the storage";
- gone: `source_item_gone`;
- not allowed: `source_read_refused`, `source_disconnected`, or the app's own 404.

**An outsider learns nothing.** A person without the key gets the app's 404 before the platform is
asked. A proof that does not verify is refused before any provider call. "Outside the folder" and "does
not exist" are one answer after the same provider call. No refusal carries the item id, a path or a
URL.

Each refusal settles the proof row with its reason. Each new reason gets its page at
`apps/docs/errors/` through `lint:problem-codes`.

**Rejected: a distinct `outside_fence` reason.** It would tell a caller with a valid proof which names
exist outside the folder.

### 4.14 Metering, and caps on links

**Decided.**

**Bytes on the browser path are not metered**, because the platform never sees them. What is counted
is one `connection` request per issued link and per upload session, per (tenant, app). The declared or
resolved size stays on the audit row as an estimate. Nothing is billed in v1 (§11 Q5).

**`process` calls are metered** as the connection's traffic, like a sweep. That needs bytes on the
egress worker's `connection` verdict, which today counts requests only.

**Caps**, with these first numbers for the build to measure:

| Cap | Per person | Per (tenant, app) |
|---|---|---|
| Read links | 120 a minute, 600 an hour | 6 000 an hour |
| `process` calls | 60 a minute, 300 an hour | 3 000 an hour |
| Open upload sessions | 5 | 50 |
| Declared bytes of open upload sessions | 100 GiB | 1 TiB |

Over a cap, the answer is `rate_limited`. Part links count against their session's plan rather than a
cap.

**Why.** Billing a byte the platform did not carry would be a guess. The caps bound a compromised
session walking a folder, or one filling the customer's storage with uploads it never completes (§5.8).

**Rejected: bill the resolved size of every link.** A link may be used for one range, not at all, or
many times.

### 4.15 Providers that cannot presign

**Decided.** A connector without `presign`, or with a scheme the platform cannot judge, gets no browser
link. It is told apart before any provider call (`source_presign_unsupported`), so the app can say
"this storage cannot be opened from here" rather than "unreachable". It keeps `process` if it
implements it, and the backup-folder copy. For writes, `fileSourceWriteRequest` through R2 remains.
Microsoft 365 is such a provider for browser links (§4.6).

**Later, as a design of its own:** a `read` role answering a fetch description, with the URL and a
credential by reference injected at the exit (D-91), for providers whose download needs a bearer token.

**Rejected:** streaming bytes back over the call contract (§4.4); giving the app's server the
credential (D-91).

### 4.16 An explicit `content` value for "the bytes stay at the source"

**Decided.** `fileSourceChange.content` gains `'at-source'`:
`'follows' | 'unchanged' | 'too-large' | 'at-source' | null`, and `null` stays for folders.

- It is additive. A strict older consumer refuses the new value loudly (K-39).
- It ships as a `minor` with its changeset.
- A file landed after an upload (§5.9) carries it too.

**Why.** `null` already means "a folder", so the app should not have to guess.

**Rejected: keep `null`.**

### 4.17 How files that are already connected become searchable

**Decided** (the owner asked for it to be described, 2026-12-24). A connected folder today lands each
file one of three ways, and each has its own road to search:

- **Bytes copied in** (`content: 'follows'`). The file is a kernel attachment, so the kernel's
  extractors (K-43) and its attachment text index already make it searchable. Nothing here changes
  that, and an app that moves to `at-source` keeps the attachments it has: it decides, as it does for
  `replaces`, whether to drop them.
- **Too large to copy** (`content: 'too-large'`), and every file that arrives **`at-source`** from now
  on. The platform holds no bytes, so the kernel cannot index them. They become searchable through
  `process` (§4.11): a call made for the connection reads the bytes at the source and writes the text
  into the app's own rows, which the app's own search reads.
- **Files landed before `process` exists for the connection** are reached by a **backfill the app
  runs over its own rows**: the items it already holds, keyed by `itemId`, each sent to `process`
  once, in pages, paced by the `process` caps (§4.14). It starts from the app's own scope, never from a
  platform walk over every tenant (K-69), and it is resumable because a row that already has its text
  is skipped. A changed file is reached by the next sweep's upsert, which marks its text stale.

**Why.** Search needs the bytes once, and the only path to bytes that stay at the source that the
platform admits is a call made for the connection. The app knows which of its rows still need text; the
platform does not read the app's tables.

**Rejected:**
- **Re-sweep every folder from the start** to deliver every file again. It re-lands rows that are
  already right, and still leaves the text to `process`.
- **A platform-run index of items at the source.** §10 keeps kernel extraction over items at the source
  out of scope.

## 5. Uploads, decision by decision

### 5.1 The upload roles, and the session

**Decided.** An upload is a **session**: one row in the scope's spine from start to end, which is also
its audit row (§5.10). The connector serves five calls. Each is scope-level, and each is made by the
platform as the connection:

```ts
// sketch — names are proposals
interface SourceUploader {
  limits: ProviderUploadLimits;   // declared in the manifest (§5.2)
  conditionalCreate: boolean;     // honours If-None-Match: * on PutObject and CompleteMultipartUpload (§5.4)
  start(ctx, req: { key: string; size: number; contentType: string; plan: UploadPlan }):
    Promise<{ uploadId: string | null }>;                      // CreateMultipartUpload; null for a single PUT
  presignParts(ctx, req: { key: string; uploadId: string | null; contentType: string;
    parts: { number: number; size: number; sha256?: string }[];  // at most 100 a call
    expiresInSeconds: number }):
    Promise<{ parts: { number: number; url: string; expiresAt: string;
                       headers: Record<string, string> }[] }>; // the headers the client must send, all signed
  status(ctx, req: { key: string; uploadId: string | null }):
    Promise<{ parts: { number: number; size: number; etag: string }[] } | { single: ResolvedItem | null }>;
  complete(ctx, req: { key: string; uploadId: string | null;
    parts: { number: number; etag: string }[] }):              // from ListParts (§5.7); If-None-Match: * always
    Promise<{ ok: true; resolved: ResolvedItem } | { ok: false; refused: 'exists' | 'incomplete' | 'unreachable' }>;
  abort(ctx, req: { key: string; uploadId: string }): Promise<void>;   // AbortMultipartUpload; idempotent
}
```

**The app's paths.** The app reaches them through `/internal/connections/upload/{start,parts,status,complete,abort}`.
Each carries a proof its operation minted (§5.3), over the same relay as a read (§4.3). The upload
routes in `@substrat-run/vertical-host` are `POST` routes that refuse a cross-site request as the open
route does (§4.12).

**Every link a call returns is judged by §4.6** before it reaches the app.

**The order at `start`:**

1. Redeem the proof, check the caps (§4.14), build the key (§5.3), `HEAD` it (§5.4), and plan (§5.2).
2. Call `start`. For multipart this is CreateMultipartUpload, which returns the `uploadId`.
3. Write the open-upload record on the connection, `vc:upload:<sessionId>` (§5.8), then the session
   row.

If the record cannot be written after the provider created the upload, the platform aborts that upload
at once and refuses the start. That way no upload exists that nobody recorded and nobody will abort.

**Why.** These are S3's own steps (CreateMultipartUpload, UploadPart, ListParts,
CompleteMultipartUpload, AbortMultipartUpload), named generically. The bytes go only in part links, and
every other step is a small call the platform makes and checks.

**Rejected:**
- **One opaque `upload` role.** The platform could check nothing and clean up nothing.
- **The tus protocol.** The customer's storage does not speak it.
- **Upload to R2, then copy.** That is the copy the customer avoids.

### 5.2 A single PUT beside a multipart upload, and the providers' size limits

**Decided.** The platform chooses the plan from the declared size and the provider's limits.

- **A single `PUT`** up to 16 MiB: one link, one request.
- **Multipart above 16 MiB.** Parts are 16 MiB (the owner's choice, 2026-12-24: a dropped part costs
  less to send again on a slow connection), raised to the smallest size that keeps the count within
  the provider's maximum. Every part but the last is the same size: some S3-compatible providers
  require it, and it costs nothing elsewhere.
- **The provider's limits are the connector's declaration** (`limits` in the manifest). The platform
  plans within them, and refuses a size above them before anything is sent:

  | Limit | AWS S3, as AWS documents it | Declared as |
  |---|---|---|
  | Largest single `PUT` | 5 GiB | `singlePutMaxBytes` |
  | Smallest part, except the last | 5 MiB | `partMinBytes` |
  | Largest part | 5 GiB | `partMaxBytes` |
  | Most parts | 10 000 | `maxParts` |
  | Largest object | as AWS documents it at the time (5 TiB for most of S3's life) | `maxObjectBytes` |
  | Equal parts except the last | not required | `uniformParts` |

  S3-compatible servers differ. Some cap the part count, the object size or a request body lower. Some
  require equal parts. That is why the numbers are the connector's, read from its provider's
  documentation. A declaration that contradicts itself is refused at push.
- **The platform's ceiling is 50 GiB per file in v1.** An app's `sourceWrites.maxBytes` sits under it,
  and a mint may narrow it, never widen it. A team that needs more is a conversation, not a default.

**Why.** Large files need multipart, small ones are faster as one `PUT`, and limits differ by provider.

**Rejected:**
- **Multipart only.**
- **The browser picks the part size.**
- **A presigned `POST` form** with `content-length-range`. It has no multipart form, and support among
  self-hosted servers varies.

### 5.3 Who may write, and where

**Decided.**

- **Uploading has a permission of its own.** The app declares
  `sourceWrites: { permission: 'files:upload', entity: 'folder', maxBytes, contentTypes? }` beside
  `sourceReads`. It is rendered into `PERMISSIONS.md` as K-54's `uploadLinks` is, so a new or widened
  upload door is a reviewed permission diff. Reading a folder never implies writing to it.
- **The operation checks it and mints the start proof.** `ctx.sourceItems.mintUpload({ binding,
  directory, name, size, contentType, conflict, entity })` checks the key as the caller, on the app's
  folder or parent entity, and opens the session row. The minter is held to the same rules as for reads
  (§4.2): only a principal, no system door, and no agent.
- **Every later call is a fresh proof.** Presigning parts, the status, completing and aborting are each
  `ctx.sourceItems.continueUpload(sessionId, step)` in an operation. It checks the key again and
  requires the caller to be the session's minter. An abort is also allowed to a holder of the binding's
  write key. There is no long-lived upload secret.
- **The binding must admit writes.** It records a mode, `read` or `read-write`, chosen by the tenant
  (§11 Q4). A `read` binding refuses every upload call before the provider is asked.
- **The key is built, not taken.** The app names a `directory` (relative to the prefix) and a `name`.
  The platform holds each segment to the grammar (§4.5) and builds `prefix/directory/name` itself. The
  app never passes a key. After `complete`, the resolved item is judged inside the root again (§5.11).

**Why.** Uploading is a different act from reading, often for different people. A key built by the
platform means no name from the caller ever becomes a key at the provider.

**Rejected:**
- **Reuse the read key.**
- **One secret for the whole upload.** It would live for hours.
- **The app passes the full key.**

### 5.4 No silent overwrite of an existing item

**Decided.** v1 has two conflict rules, `fail` and `rename`. There is no `replace`. A later `replace`
needs its own key and an `If-Match` on the etag the person last saw.

**How each rule works:**
- **`fail`:** the platform `HEAD`s the key at `start`, and answers `source_item_exists` before anything
  is uploaded.
- **`rename`:** the platform picks the name, never the provider, as Microsoft 365's write does:
  `name (xxxxxxxx).ext`, where the eight characters come from the session id. It `HEAD`s that name too.

**`If-None-Match: *` is sent where S3 honours it, and nowhere else:**
- on a single `PUT`, signed into its link. A single `PUT` is planned only on a server with conditional
  writes; on one without, every upload is planned as parts (§17);
- on CompleteMultipartUpload, which the platform makes.

UploadPart takes no conditional. Signing one into part links would do nothing at best, and at worst
break every multipart upload on a server that answers 501 to an unsupported conditional.

**What the provider enforces.** With `conditionalCreate: true` (AWS S3 is), the provider refuses an
overwrite atomically. A connector that declares `false` gets every upload as parts, a small file as one
part, and a second `HEAD` just before completing. Nothing reaches the key until the completion, so the
window left is the time between that `HEAD` and the provider applying CompleteMultipartUpload: one round
trip. A file written at the name in that window, by a writer outside the platform or by a second upload
completing at the same moment, is overwritten. The connection's page says so (§11 Q3).

**A conflict at completion keeps the parts.** The session stays open until it expires, so the person can
abandon it.

**Why.** "Never silently overwrite" is the owner's rule, held by the provider's own condition where one
exists.

**Rejected:**
- **`replace` as a default.**
- **A staging key, then a copy.** S3 has no rename, and a copy is a second full write.
- **`If-None-Match` on part links.**

### 5.5 Resume after a dropped connection

**Decided.**

- **A single `PUT`** is sent again with a fresh link. At 16 MiB or less, that is cheaper than tracking
  parts.
- **A multipart upload** resumes from the provider:
  1. The session row keeps the `uploadId`, the key, the plan and the declared size. The `uploadId` is a
     provider handle, not a credential.
  2. `status` runs ListParts.
  3. Only the missing parts get new links.
- **The session id is not a secret**, so it survives a reload. Only the minter can continue it.
- **A session expires** after 24 hours without a call, or 7 days after its start, whichever comes first.
  It is then aborted (§5.8). Long enough to resume a large upload the next day.

**Why.** ListParts is the truth about what arrived, and a browser's memory is lost on reload.

**Rejected:**
- **Resume from the browser's record.**
- **Part links that live for the whole session.**

### 5.6 Size and type limits bound into each link, and what the provider really enforces

**Decided.** Each link is signed with the headers the client must send, and the answer names them.

- **A single `PUT`** signs:
  - the exact `Content-Length`;
  - the declared `Content-Type`, held to the app's `contentTypes` and K-54's active-type rule (an
    active type only by an exact entry);
  - `If-None-Match: *`;
  - `x-amz-checksum-sha256`, when the client gave the file's SHA-256.
- **A part** signs its exact `Content-Length`, plus `x-amz-checksum-sha256` when given.
- **Each link** lives at most 300 seconds. §4.6 checks the signed set.

| Limit | Enforced by | Holds? |
|---|---|---|
| The key | the signature over the path, judged by §4.6 | yes |
| Expiry | the provider, when a request starts | yes; a started part may finish |
| One request's exact length | the signed `Content-Length` | yes |
| The multipart total | **not the provider**: the platform sums ListParts at `complete` and refuses any total other than the declared size | at completion; extra parts are never completed, and are aborted |
| The part count | the plan, and ListParts at `complete` | at completion |
| The `Content-Type` header | the signature on a single `PUT`; the platform at `start` for multipart | the header only |
| That the bytes are that type | nobody | **no**; a read serves them under §4.9's rules |
| The bytes match the client's hash | the signed checksum, when given | yes, when given |
| No overwrite | `If-None-Match: *` on a single `PUT` and at completion | where `conditionalCreate`; otherwise narrowed (§5.4) |
| The provider's own maximums | the provider | yes |
| Open uploads per person and install | the platform's caps (§4.14) | yes, at `start` |

**Why.** A presigned link is the only place a limit can be bound while the bytes never pass the
platform. What a link cannot bind is checked at `complete`.

**Rejected: trust the declared size alone.**

### 5.7 CORS on the customer's own server

**Decided.** **A browser upload straight to the customer's server always needs CORS.** It is a
cross-origin `PUT` from script. The documentation names the rule, for the app's origin only:

- `Access-Control-Allow-Origin: <the app's origin>`, never `*`;
- methods `PUT`, `GET` and `HEAD`;
- request headers:
  - `Content-Type`, for a single `PUT`;
  - `If-None-Match`, for a single `PUT` only. It is the one upload request a browser sends with it; the
    platform sends the completion itself, and part links carry none;
  - `x-amz-checksum-sha256`, when checksums are used;

  The browser sets `Content-Length` itself.
- exposed headers: `ETag`, plus the read set (§4.12);
- `Access-Control-Max-Age` long enough that a 10 000-part upload does not send a preflight for every
  part.

**The exposed `ETag` is recommended, not required.** The S3 API needs each part's `ETag` to complete. A
browser can read it only if the server exposes it. The platform completes from **ListParts**, which it
calls itself, so a server without `ExposeHeaders: ETag` still completes. When the client reports
`ETag`s, they are compared with ListParts, and a mismatch is `source_upload_incomplete`.

**A server without CORS** gets no browser upload in v1. The app keeps `fileSourceWriteRequest` through
R2 for it, and the relayed upload waits (§10).

**Why.** A missing exposed `ETag` is the common misconfiguration, and it breaks a multipart upload only
after the last byte. Completing from ListParts removes it, and with it the trust in a client's list of
parts.

**Rejected:**
- **Require the exposed `ETag`.**
- **`Access-Control-Allow-Origin: *`.**

### 5.8 Clean-up of abandoned parts, and what ends an upload early

**Decided.**

**The platform records what it starts.** An open upload is recorded on the connection,
`vc:upload:<sessionId>` with its expiry, written in the order §5.1 gives. The record lives only while
the upload is open, so it does not grow with time.

**At expiry.** The abort is made as the connection, driven from the connection's own alarm
(`connection-sweep.ts`; K-69: work starts from the owning object, not a walk over every tenant).
AbortMultipartUpload removes the parts, and the session is settled `expired`.

**An abort that fails** keeps its record, and is retried at the connection's next alarm. It is not
settled and forgotten.

**Revoke, unbind and the switch to `read` abort first.** These are the last moments the platform holds
the credential and knows every open `uploadId`. So each of these first aborts the connection's recorded
open uploads (or the binding's), then settles those sessions `aborted`, and only then proceeds:

- revoking the connection;
- unbinding a folder;
- switching a binding to `read`.

The aborts are best effort, bounded by the record. A failed abort does not hold up the revoke, which
must take effect at once for a leaked credential. Whatever remains is left to the customer's lifecycle
rule. This touches the revoke path, so it lands in a PR of its own (§12, step 13).

**It never aborts what it did not start.** Only `uploadId`s the platform recorded are aborted. The
customer's own tools' uploads are left alone.

**It never deletes an object it cannot prove it wrote** (the owner's rule, 2026-12-24). Aborting a
recorded multipart upload deletes no object: an incomplete upload is not one. A finished object is
never deleted by the platform, not at expiry, not on revoke, and not after a refusal at completion
(§5.11). Proving it wrote an object would mean proving that the bytes at the key are the ones its
upload put there and that no later writer replaced them; a storage server gives no such proof that
holds against a second writer, so the platform does not try. What it cannot keep, it leaves, and says so.

**The customer's backstop** is a lifecycle rule that aborts incomplete multipart uploads after 7 days,
on storage that supports one. The documentation asks for it. It is the only clean-up after an abort
that failed during a revoke.

**An abort by the person** is the `abort` call, and it settles the row `aborted`.

**Why.** An incomplete multipart upload is invisible in a listing and still costs the customer storage.
The platform started it, so the platform ends it, including when the connection goes.

**Rejected:**
- **A phase in the scheduled pass over every scope.** The target replaces that pass.
- **Abort every incomplete upload in the bucket.**
- **Leave revoked connections' uploads to the lifecycle rule alone.** That walks away at the one
  moment the platform can still clean up.

### 5.9 How the app learns that the file has landed, with no duplicate item

**Decided.** **Every upload ends with `complete`**, even a single `PUT`.

- **Multipart:** the platform runs ListParts and checks the parts against the plan: numbers contiguous,
  sizes as planned, the total equal to the declared size, and the `ETag`s the client reported, if any.
  It then calls CompleteMultipartUpload with `If-None-Match: *`.
- **Single `PUT`:** a `HEAD` of the key, checked for the size, and for the checksum when one was signed.

Then, in that same call, the platform:

1. resolves the item and judges it inside the root;
2. **lands it through the binding's own landing operation, as the connection**, as a sweep lands a
   change: a `fileSourceChange` upsert with `content: 'at-source'` and the provider's `itemId`;
3. settles the session `completed`, with the final size and the etag's hash;
4. deletes the open-upload record;
5. answers the app with the landed `itemId`.

**No duplicate item.** `fileSourceChange` already promises delivery at least once, keyed by `itemId`,
and a landing operation upserts by it (contracts' `file-source.ts`). This RFC adds nothing to that rule;
the file-source contract suite holds it (§12, step 11).

The race with the next sync is harmless. The completion lands through the binding's operation without
touching the connector's sweep state, so the next sweep sees the key as new and delivers an upsert,
which the same row absorbs. A `delete` comes only from the connector's own state, which a completion
never enters, so there is no deletion race.

**An upload whose browser never calls `complete`:**
- a single `PUT` has created the file already, so the next sync lands it, and the session is settled
  `landed-by-sync`;
- a multipart upload has created nothing, and is aborted at expiry.

**Rejected:**
- **Wait for the next sync.** The person would not see their own upload.
- **The app inserts its own row at completion.**

### 5.10 One audit row per upload

**Decided.** **The session row is the one audit row.** It holds:

- the person, the entity, the binding and the connection;
- the conflict rule, the plan, and the declared size and type;
- the started, last-active and ended times;
- the outcome: `completed`, `aborted`, `expired`, `landed-by-sync`, or a refusal's reason;
- on completion, the final size, and the hashes of the etag and of the key;
- the counts of part links and of resumes.

It never holds a key, a name or a link. The short proofs each call mints are spent and pruned; they are
not further audit rows. The rules of §4.8 keep every link out of every log. Retention is §11 Q5.

**Why.** "Who put this file in our storage" has one answer per file.

**Rejected: a row per part link.**

### 5.11 Upload refusals

After checks 0 to 5 of §4.13, an upload adds:

| Check | Refusal (code, reason) |
|---|---|
| The binding is `read-write`, and the connector declares `upload` | `forbidden`, `source_write_refused`; `conflict`, `source_presign_unsupported` |
| The open-session and open-bytes caps | `rate_limited`, with `Retry-After` |
| The caller is the session's minter (or holds the write key, for an abort), and the session is open | `forbidden`, `source_upload_refused`; `not_found`, `source_upload_expired` |
| The directory and the name hold to the grammar | `validation_failed`, `source_name_refused` |
| The size is within the declaration, 50 GiB, and the provider's limits | `validation_failed`, `source_upload_too_large` |
| The type is admitted | `validation_failed`, `source_type_refused` |
| The name is free (`fail`), at start and at completion | `conflict`, `source_item_exists` |
| At completion, the parts match the plan, and the total matches the size | `conflict`, `source_upload_incomplete`; the session stays open |
| The resolved item is under the root | `not_found`, `source_item_gone`; nothing is landed and nothing is deleted (§5.8). The object stays where the provider put it, the session row records the refusal, and the connection's page says an upload ended outside the folder |
| A link passes §4.6 | `unavailable`, `source_unreachable`; the link is dropped |
| The provider and the credential | `unavailable`, `source_unreachable` or `source_credential_refused` |

`source_item_exists` reveals only a name inside a folder the binding already lists to the app, to a
person who may write there.

## 6. What this does not protect against

- **An app-defined connector holds the signing key** during the platform's call (D-91). It can sign any
  link, a write included, outside the platform. The checks bind every link that goes through the
  platform. §11 Q2 asks whether that is enough, and for what.
- **A leaked link works until it expires**, whatever is revoked (§4.7).
- **The app pairs the item with the entity.** The platform cannot read the app's tables. The fence
  bounds a wrong pairing to the bound folder.
- **Bytes on the browser path are not seen** (§4.14).
- **A file's bytes are not what its type says** unless something else checks them (§5.6).
- **A server that changes behaviour after its header check** serves its stored type until the next
  check, at most 7 days later (§4.9).
- **The audit row records issue, not use** (§4.8).

## 7. What changes, by package (for the build)

| Package | Change |
|---|---|
| `@substrat-run/contracts` | `'at-source'`; the read, process and upload schemas; `ResolvedItem`; `ProviderUploadLimits`; the roles on `connectorCallRequestOf`; `presign`, `process`, `upload` and `conditionalCreate` on the connector declaration; `fileSourceRoot` and the binding's mode; the SigV4 link check (§4.6) as a pure function; the refusal reasons |
| `@substrat-run/kernel` | `ctx.sourceItems.mintRead`, `mintUpload` and `continueUpload`; the proof and session rows (**new spine tables**), redemption, the second check, settlement and pruning; `sourceReads` and `sourceWrites`; the mark on an MCP-surface invocation, and its refusal |
| `@substrat-run/adapter-sqlite`, `@substrat-run/adapter-cloudflare` | The tables and redemption on both hosts, under one contract suite; the connector transport carries the roles |
| `@substrat-run/vertical-host` | `presign?`, `process?` and `upload?` on `ConnectorDefinition` and in `runRole`; `presignSourceItem`, `processSourceItem`, `mountSourceItemOpen` and the upload routes, which refuse cross-site requests and bearer tokens; log redaction |
| `@substrat-run/control-plane-api`, `apps/control-plane` | The relay paths; redemption, the binding, the calls, the link check, the fence, the caps, the plan, landing on completion, settlement; the header verification; the open-upload record, its abort at expiry, and the abort on revoke, unbind and mode change |
| `apps/vertical-egress` | Bytes on the `connection` meter |
| `tools/permission-diff` | `sourceReads` and `sourceWrites`, rendered into `PERMISSIONS.md` |

**Checkpoint notes for the build PRs.** Steps 2 and 9 of §12 add stored tables and permission-surface
declarations. Step 8 adds the binding's stored mode. Step 13 changes the revoke path. Each of these is a
`[CHECKPOINT]` PR and shows its change at the top. No role, key or grant of an existing app changes.

## 8. Alternatives to the whole shape

- **Keep a copy of every file.** That is what the customer is leaving.
- **A platform proxy for every read and upload.** Every byte would become platform traffic, with body
  and duration ceilings, for bytes the customer's server could exchange with the browser itself.
- **The platform signs SigV4 itself.** No app code would hold the key, and the fence would be enforced
  rather than checked. It is D-91's "SigV4 when an app needs it", and it is part of §11 Q2.

## 9. Questions this answers from the earlier RFC

- **File-bearing sources Q2** (where the read-only mode lives) is answered for this path: on the binding
  (§5.3, §11 Q4).
- **Its §8 (write-back by dispatch)** stays the path for writes from bytes already in R2.
- **Its Q5 (revoke)** is touched only for open uploads (§5.8). Its question about runs stays open.

## 10. Later, and not proposed

**Later, each a decision of its own:**
- **The relayed read and upload.** The app's own server reaches the typed host outside a call made for
  the connection, under an admission the platform signs for one exact URL and method. It amends D-98,
  and it is for a customer who cannot set CORS or a server the browser cannot reach. If it comes, the
  link check of §4.6 is what makes the admitted URL safe.
- **`replace`** (§5.4).
- **The fetch-description `read` role** (§4.15).
- **Platform-side signing**, if §11 Q2 does not bring it forward.

**Not proposed:**
- delete, move, listing, or a folder link;
- kernel text extraction and attachment search over items at the source, beyond what `process` lands in
  the app's own rows;
- a ledger of landed item ids (§4.5);
- reaching a server the platform cannot reach;
- any change to `connect-state.ts`, `connect-round.ts`, `/internal/connections/upsert`, or how a typed
  address is saved. The revoke path changes only as §5.8 says.

## 11. The owner's decisions

Five questions, each answerable without the rest of this document.

**Q1. May an app's page ask the platform for a short-lived link to one file in a customer's own
storage, or for links to upload one, and wait for the answer?** Today an app can ask the platform for
five kinds of answer and wait; this would add a few more, made the same way. The app's server would
**not** fetch such links itself. Work on a file's bytes (text, search, previews) would run inside a
call the platform makes for the storage connection, which today's rules already allow.
*Recommendation: yes.* Every link is tied to one person's permission on one file, checked again by the
platform, confined to the connected folder, valid for at most five minutes, and recorded.

**Q2. Who signs the links?** In this design, the app's own connector code holds the storage key, as it
already does for syncing, and signs each link. The platform checks every link it hands out, but cannot
stop an app that signs links by itself. The alternative is for the platform to sign, so the key never
reaches app code.
*Recommendation: the app's connector signs for reads, because nothing widens: it already holds the key.
The platform signs before uploads are turned on for any customer, because a forged or leaked write does
more harm than a read.* Uploads can be built meanwhile, behind a switch.

**Q3. "Never silently overwrite a file": may uploads go to a storage server that cannot refuse an
overwrite by itself?** Such a server cannot refuse to overwrite on its own. The platform checks just
before finishing, which leaves a moment in which someone else writing the same name outside the app
would be overwritten.
*Recommendation: yes, with that moment stated on the connection's page.* It needs a second writer
outside the app, and refusing would shut out many self-hosted servers.

**Q4. Does the tenant choose, per connected folder, whether the app may only read or may also write,
with "read" as the default?**
*Recommendation: yes.* It is a new stored setting on the connected folder, shown and changed by the
tenant, and gets its own reviewed change.

**Q5. Money and records: nothing is billed in the first version, only counted; and the record of who
was given which file, or who uploaded it, is kept for 90 days and then deleted.**
*Recommendation: yes to both.* The platform never sees bytes that go between the browser and the
customer's storage, so a bill would be a guess. Ninety days is long enough to answer "who had this
file" after a leak is found. That record is personal data, so its retention is the owner's word.

**The owner's answers (2026-12-24): yes to all five, as recommended.** Q1: links, and the app's server
does not fetch them. Q2: the app's connector signs reads; the platform signs before uploads reach any
customer. Q3: uploads may go to a server without conditional writes, with the window stated on the
connection's page. Q4: per connected folder, read or read-write, read by default. Q5: not billed in v1;
records kept 90 days. With them, three changes: 16 MiB parts (§5.2), no delete of an object the
platform cannot prove it wrote (§5.8), and §4.17.

## 12. Build plan, in small PRs

Each PR is additive, carries its changesets, and tests each refusal it adds on its own. **Reads come
first.**

**Reads**

1. **Contracts for reads.**
   - Adds: `'at-source'`; the presign and process schemas; `ResolvedItem`; the roles; `fileSourceRoot`;
     the declaration with its scheme; the read refusal reasons and their pages.
   - Adds the **SigV4 link check** as a pure function. Its tests give one case per refused form: another
     host, `bucket.` on a path-style declaration, http, a port, userinfo, a path outside the prefix, a
     double-encoded path, each forbidden query parameter (`list-type`, `acl`, `policy`, `cors`,
     `lifecycle`, `uploads`, `delete`, `versionId`), override values other than the chosen ones, an
     extra signed header, a date out of skew, and a life past the cap.
   - Also tests the item grammar, one case per refused form.
2. **The kernel read proof**, `[CHECKPOINT]`: a spine table, `sourceReads`, and the MCP-surface mark.
   - Tests: refused with no declaration; refused for a consumer, a schedule, a capability session and an
     MCP-surface call; refused when the key is refused (with the denial recorded); nothing redeemable
     after a rollback.
   - At redemption, the same `source_read_refused` when the proof is expired or spent, belongs to
     another scope or tenant, or the key was taken away since the mint.
   - The secret is refused in an event, a table write and a log, and the row holds no item id.
3. **The read and process roles**, with the local transport (D-93).
   - Tests: refused when undeclared; the answer held to its schema; no thrown message kept as the
     error text.
4. **The read relay and process.** `/internal/connections/presign` and `/process`, with the hop
   measured on each call.
   - Tests, one per row of §4.13 from 2 to 11, including a grammar refusal with no provider call (a
     fixture counts calls).
   - A fixture connector that returns, in turn, each link step 1 refuses: each is dropped as
     `source_unreachable`.
   - A `process` result outside the root is not landed.
   - A sweep of every log, problem body, `last_error` and row finds no issued URL.
5. **Header verification and the open route.**
   - The probe and bind check (§4.9). Tests: a fixture server that ignores overrides fails it, and gets
     no browser link; a re-check after an address change.
   - `mountSourceItemOpen`. Tests: cross-site `Sec-Fetch-Site` refused with no row written; a bearer
     token refused; a person without the key gets 404; the route's path holds the entity id, never the
     item id; the headers chosen for each kind of type.
6. **Caps.** Tests: link and `process` caps answer `rate_limited`, per person and per install.
7. **Read documentation.**
   - The concept page; opening and showing without CORS; the CORS rule for script reads; what a leaked
     link gives; the target document's §8 row.
   - Names the versions of `@substrat-run/contracts` and `@substrat-run/vertical-host` an app needs for
     reads.

**Uploads** (steps 8 to 14, built in §16 to §22)

8. **Contracts for uploads**, `[CHECKPOINT]` for the binding's stored mode. Upload schemas,
   `ProviderUploadLimits`, `upload` and `conditionalCreate`, the mode, and the upload reasons.
   - Tests: contradictory limits refused; the plan's arithmetic; the link check extended to single
     `PUT` and part links (signed headers; `partNumber` and `uploadId` as planned; `If-None-Match` on a
     part link refused).
9. **The kernel upload session**, `[CHECKPOINT]`: a spine table and `sourceWrites`.
   - Tests: refused without the declaration; refused for a non-principal or an MCP-surface call;
     refused over the size, or with an active type not named exactly; a continue by another person
     refused; an abort by a write-key holder admitted; expired; the key checked again on each step.
10. **The upload roles**, with a fixture S3-compatible provider that can switch off conditional writes
    and require equal parts.
    - Tests: refused when undeclared; the signed headers on each kind of link.
11. **The upload relay paths, and landing on completion.**
    - Tests, one per row of §5.11.
    - Resume: only missing parts are presigned after a dropped part.
    - Landing: one row, and no second row after the next sync of the same key (the file-source contract
      suite's upsert by `itemId`); a single `PUT` never completed is settled `landed-by-sync`.
    - Neither a provider refusing `If-None-Match` at completion, nor a record write that fails after
      `start`, leaves an unrecorded upload: it is aborted at once.
12. **Clean-up at expiry.**
    - Tests: an expired session is aborted and settled; a failed abort keeps its record and is retried;
      an upload the platform did not start is left alone.
13. **Abort on revoke, unbind and the switch to `read`**, `[CHECKPOINT]`: the revoke path.
    - Tests: each aborts the recorded open uploads first and settles them `aborted`; a failed abort does
      not hold up the revoke.
14. **Upload documentation.** The CORS rule for uploads (the exposed `ETag` recommended, not required),
    the lifecycle rule, and the versions an app needs for uploads.

## 13. What the first build PR made (reads)

Part of #4315. **Built**, off unless `SOURCE_ITEM_PRESIGN=on`: off, the
control plane's `/internal/connections/presign` answers 404:

- **Contracts:** the item grammar, `fileSourceRoot`, `resolvedItem` and the inside-the-root check; the
  `presign` declaration on a connector and its request and answer; the read link check (§4.6, with the
  `x-id` rule); the headers chosen by extension (§4.9); the refusal reasons; `sourceReads` on the
  manifest; `content: 'at-source'`; the relay and redemption wire shapes.
- **Kernel and both hosts:** `ctx.sourceItems.mintRead`, the `_substrat_source_reads` spine table,
  redemption (spent at once, the minter's key checked again, the proof's scope and **tenant** both
  matched: the tenant travels in the redemption body, since a scope's object does not always record
  its tenant), settlement once, 90-day pruning at mint, and a 120-a-minute cap per minter. One contract
  suite runs on SQLite and on the Durable Object.
- **vertical-host:** the `presign` role in `runRole` (an injected connector cannot declare it), the
  redemption routes a deployment serves to the platform, `presignSourceItem`, and
  `mountSourceItemOpen` with its one-use token (§4.12).
- **control-plane-api and the control plane:** the relay, in §4.13's order, and the connector call with
  no state and no fetch.
- **`PERMISSIONS.md`:** a section for `sourceReads`, shown only when an app declares one.

**Decided while building:**
- the type is chosen from the name, before the connector is called (§4.9);
- the tenant is part of redemption, and a scope held by another tenant is refused as any other
  mismatch is;
- `x-id=GetObject` is admitted on a read and every SDK checksum parameter is refused (§4.6).

**Built since this PR:**
- **Header verification** (§4.9): by the second PR (§14).
- **`process`** (§4.11), **per-install caps** (§4.14), **the MCP-surface mark** on a mint and the
  **documentation** (§12 step 7): by the third PR (§15). The presign relay no longer answers a
  `process` audience: it refuses one;
- **uploads**, all of §5: by §16 to §22, the contract shaped to take them beside reads.

## 14. What the second build PR made (the header check)

Part of #4315, on top of §13, with the switch still off. **Built:**

- **A `presign-sample` connector role** and a required `sample` hook beside `sign` on a connector's
  `presign` definition: the id of one file under the bound folder, or none. It is handed `fetch` to
  list the folder, and no landing, invoke or state.
- **The check** (`runSourceHeaderCheck` in control-plane-api), as §4.9 now reads: the sample, the
  check's own header values signed through `presign`, the item and link judged, D-98's rule held at the
  moment of sending, one ranged `GET` with no redirect followed, and the answered headers compared.
- **When it runs:** when a folder is bound, when the connection is tested (on its first bound folder,
  with the outcome shown as a fact), and from a browser read that finds no current pass: never checked,
  an address change, a pass older than 7 days, or a failure older than 60 minutes. A bind or a test is
  never failed by the check.
- **The relay** asks it (`sourceReadHeadersAdmit`) in place of the fixed "not verified" answer. A check
  that throws refuses the link, `source_presign_unsupported`.

Bind and test run it only where `SOURCE_ITEM_PRESIGN=on`, so with the switch off nothing reaches a
customer's server.

**Decided while building:** the sample is the connector's own role rather than an item from the app or
a sweep, because the platform must check before any read and holds no list of a folder's items; the
re-check after 7 days runs from the read rather than a connection's sweep, so that no new work is
added to a scheduled pass, and a read that needs it is the one moment it matters; the stored record lives in the connection's existing connector state, so no table or
column is added; and it is kept per link host, not per connection, because in virtual-hosted style each
bucket is its own server (review of #5193). Not done: a guard that keeps one probe per due window while
several reads find the check due at once; the per-person cap bounds them meanwhile.

## 15. What the third build PR made (`process`, the caps, the MCP mark, the documentation)

Part of #4315, on top of §14, with the switch still off. **Built:**

- **`process`** (§4.11). A connector's `process: { tasks, run }`, declared as `process: { tasks }`, and a
  `process` connector role handed `fetch` and no landing. The mint takes `audience: 'process'`. The
  control plane's `/internal/connections/process`, behind the same switch, redeems the proof, refuses a
  proof minted for a browser and a task the connector does not declare, holds the item to the grammar,
  calls the connector as the connection with no state, judges `resolved` inside the root, and only then
  lands each input through the binding's operation in the scope, as the connection. It settles the row
  `issued` with the size. `processSourceItem` in vertical-host calls it.
- **The presign relay refuses a proof minted for `process`**, as `source_read_refused`, so no proof
  reaches a browser without the header check.
- **The caps** (§4.14). Per person, counted at the mint in the scope for each audience apart, from the
  same rows: 120 read links and 60 `process` calls a minute, and 600 and 300 an hour. The hourly share is
  a tenth of the install's line, so one member cannot close the install's hour for the others; a minute
  cap alone allowed one person 7 200 links an hour against the install's 6 000. Per install (tenant, app) and hour, looked at by the control plane before the
  proof is redeemed and counted once the person's share has admitted the call: 6 000 links, 3 000
  `process` calls, each a fixed window on the quota object the typed-host count uses. Over a cap the
  answer is `rate_limited`; over the install's, no proof is spent.
- **The MCP-surface mark** (§4.2). A mint refuses any call made with a delegation: the MCP surface's
  person exchange, a peer's call, any app or agent acting for the person (`source_link_delegation`).
  An agent using a person's own token reaches the scope as the person, and no mark can tell it apart
  there. For that call the MCP mount withholds a tool answer that holds a proof's secret, whole, with
  an error saying the operation should be `mcp: false`; the proof expires unspent. Declaring the minting
  operation `mcp: false` stays the app's duty (the docs page says so), and the mount's guard is what holds
  when an app forgets.
- **Schema refusals.** A declaration with `presign` is refused when its code holds no secret to sign
  with (`credential: 'injected'`, or every secret field injected), and one with `process` when it does
  not bind.
- **The documentation:** `apps/docs/concepts/files-at-source.md`.

**Decided while building:**
- the connector answers what to land and lands nothing itself, so an item judged outside the folder
  lands nothing (§4.11 said the connector lands, and the platform refuses the landing with the call:
  only the platform landing makes that refusal possible);
- the MCP mark is every delegation, not the MCP surface alone, because each is another app or agent
  the link would reach;
- the install caps use a fixed window, which can let up to twice the line through across the hour's
  edge. They bound a walk, they are not a meter;
- a person's hourly share is counted twice: per scope at the mint, from the scope's rows, and per
  (install, person) at redemption, by the control plane on the quota object, keyed by the minter the
  redemption returns. The second is what stops a person in ten or more scopes from reaching the
  install's line alone. A call over it has spent its proof, and the row is settled
  `source_read_refused`, a reason every deployment already reads, while the caller is answered
  `rate_limited`.
- a call refused for a person is not counted against the install (#4315, after the first build): the
  install's hour is looked at, without counting, before the redemption, and counted after the person's
  share, for links, `process` and upload starts alike. Calls in flight together can each find room
  before any is counted, so the install's hour can pass its line by as many calls as are in flight at
  once, each counted against its person's share.

**Not built:** the **bytes on the egress worker's `connection` verdict** for metering `process` calls
(§4.14): a call's requests are counted as a sweep's are, and its bytes are not (§25).

**Built since this PR:** **uploads**, all of §5, by §16 to §22.

**Before the switch goes on** (the docs page lists the same): every app that mints declares the minting
operation `mcp: false` and its `sourceReads`; the control plane carries typed hosts; the header check has
passed against the first install's storage; and a trial in TEST has opened a file in a browser, refused a
cross-site open, and landed text through `process`.

## 16. What the fourth build PR made (upload contracts and the scope's session, §12 steps 8 and 9)

Part of #4315. **Built**, with nothing in the platform calling it yet: no connector role, relay path or
route reaches an upload, so this part alone uploads nothing, as §11 Q2 requires until the
platform signs.

- **Contracts** (`source-upload.ts`): `providerUploadLimits`, refused at push when it contradicts itself
  (a smallest part over the largest, a part or a single `PUT` over the largest object); the `upload`
  member of a connector's declaration (`limits`, `conditionalCreate`), refused without `presign`;
  `planSourceUpload` (one `PUT` up to 16 MiB, else equal parts of 16 MiB raised to the provider's
  smallest part and then to the smallest size that fits its part count; 50 GiB and the declaration's
  ceiling refuse first); the key the platform builds from grammar segments and the `rename` rule's
  name; `judgeSourceUploadLink` for a single `PUT` and a part, on the read's SigV4 core
  (`judgeSigV4Link`, which the read check now calls too); the headers a client must send; the upload
  reasons and outcomes; `sourceWrites` on the manifest; the redemption and settlement wires.
- **The binding's mode** (§5.3, §11 Q4): `read` unless the tenant chose `read-write`, kept at
  `vc:mode:<scopeId>` beside the binding, with the `boundAt` of the binding it was chosen for.
- **Kernel and both hosts:** `ctx.sourceItems.mintUpload` and `continueUpload`; the
  `_substrat_source_uploads` session table (the one audit row of an upload) and
  `_substrat_source_upload_proofs` (a single-use proof per call); redemption (spent at once, the
  proof minter's key checked again; a start also matched on its directory, name, size, type and
  conflict rule) and settlement (`started`, `activity`, `ended`, each once); the per-person caps of 5
  open uploads and 100 GiB declared, per scope; 90-day pruning at mint. One contract suite runs on
  SQLite and on the Durable Object.
- **`PERMISSIONS.md`:** a section for `sourceWrites`, shown only when an app declares one.

**Decided while building:**
- **The mode is not a field of the binding.** The binding travels on every connector call, and an older
  app's host parses that wire strictly, so a `mode` there would refuse every sweep of a folder set to
  `read-write`. Keyed to the binding's `boundAt`, a choice never carries over to a folder bound again.
- **`x-id` on an upload link** is admitted only as `PutObject` on a single `PUT` and `UploadPart` on a
  part, as `GetObject` is on a read; every other SDK extra is refused.
- **A signed header's value is not in a link**, so the check judges the signed set, and the platform
  hands the client the values it chose (`sourceUploadLinkHeaders`); a link signed over other values
  fails at the provider's own signature check.
- **A refused redemption of a start ends its session** (`source_upload_refused`); a refused later step
  leaves an open session open, since only the platform can abort the provider's upload.
- **An unknown session id** is refused `source_upload_refused`, and an ended or expired one
  `source_upload_expired`.

**Built since this PR:** the upload roles on `ConnectorDefinition` and the call contract, the relay
paths, landing on completion and clean-up at expiry (§12 steps 10 to 12, §17); platform signing, which
§11 Q2 requires (§18); the tenant's door to choose `read-write` (§19); the abort on revoke, unbind and
the switch to `read` (step 13, §20); the documentation (step 14), the per-install caps and the MCP mark
for uploads (§21).

## 17. What the fifth build PR made (the upload roles, the relay, landing and clean-up, §12 steps 10 to 12)

Part of #4315. **Built**, off unless `SOURCE_ITEM_UPLOAD=on`: off, the
control plane's `/internal/connections/upload/{step}` answers 404 and nothing is started. Even with the
switch on, every upload is refused `source_write_refused` until the tenant's door to choose `read-write`
exists, because every folder reads as `read`.

- **The upload role** (§5.1): a connector declares `upload` beside `presign` (`limits`,
  `conditionalCreate`, and one hook per step: `start`, `parts`, `status`, `complete`, `abort`), refused
  by `defineConnectors` without `presign`. The platform calls it as the connection, scoped to the
  binding, on the strict connector-call wire as `role: 'upload'`. Each hook is handed the connection,
  its credential, the scope and `fetch`, never a landing or an invoke, and its answer is held to that
  step's schema (`sourceUploadAnswers`).
- **The relay paths** (§5.1, §5.11): `relaySourceUpload` in control-plane-api, one function per step
  behind the read's gate. The order at a start is: redeem; the connection, the declaration and the
  mode; the plan within the provider's limits and the mint's ceiling; the key built from the stored root;
  the `HEAD`; the provider's start; then the record `vc:upload:<sessionId>`; then the session row.
  Host code reaches each step with `uploadSourceItem(step, …)` (vertical-host), and the app's
  deployment redeems and settles on `/internal/source-upload/{redeem,settle}`.
- **Every link judged** (§4.6, §5.6) with `judgeSourceUploadLink`, and answered with the headers the
  browser must send. One link that fails drops the whole answer, and is counted against the connector.
- **Resume** (§5.5): `status` answers what ListParts says arrived and which parts are missing, and is
  counted as a resume on the session row.
- **Completion and landing** (§5.9): from ListParts (or a `HEAD` for a single `PUT`), never from the
  client's list; client `ETag`s, when given, must match. With `conditionalCreate`, the completion sends
  `If-None-Match: *`; without it, a second `HEAD` refuses a name taken meanwhile. The resolved item is
  judged inside the root and landed through the binding's operation as the connection, an upsert with
  `content: 'at-source'` keyed by the item id relative to the folder, as a sweep of the same key would
  name it. The session is settled `completed` with the hashes of the etag and the key.
- **Clean-up at expiry** (§5.8): `cleanUpExpiredSourceUploads`, run from each connection's own alarm
  (`sweepOwnConnection`'s new `cleanUpUploads`) while the switch is on. An expired multipart upload is
  aborted and settled `expired`; a single `PUT` whose file is there is settled `landed-by-sync`, and one
  that wrote nothing `expired`; a failed abort keeps its record, counts it, and is retried at the next
  alarm. Only recorded uploads are touched, and no object is deleted.

**Decided while building:**
- **The key and the `uploadId` live only on the platform's record**, `vc:upload:<sessionId>` on the
  connection, outside `vc:binding:` and `vc:state:`, so no connector call carries it and the scope's
  audit row still holds neither. A relay request carries neither either: a later step names only its
  session.
- **`rename` takes the name when it is free**, and the platform's `name (xxxxxxxx).ext` only when it is
  taken; a refusal comes only when both are taken.
- **The links live 300 seconds**, the cap, since a 16 MiB part on a slow connection needs longer than a
  read's 60.
- **An abort skips the mode check.** It only ends what the platform started, so a folder switched to
  `read` can still have its open uploads ended.
- **A refused later step leaves the session open**, its record kept for the alarm. Only a start's
  refusal, a completion resolved outside the folder, and a landing that failed end a session early;
  the last leaves the file where it is for the next sync to land.
- **Turning the switch off stops the clean-up too.** Open uploads are then left to the customer's
  lifecycle rule; the switch is meant to be turned off only once none are open.
- **On a server without conditional writes, there is no single `PUT`.** Every upload is planned as
  parts, a small file (or an empty one) as one part, which S3 takes as a last part of any size. A single
  `PUT` writes the key itself, from whenever the browser sends it, so a `HEAD` before completing could
  only see an overwrite afterwards, never refuse it. A multipart upload writes nothing at the key until
  the completion the platform makes right after its last `HEAD`, so the window left on such a server is
  that one round trip (§5.4), and no `PUT` carries a header the server might answer 501 to. A single
  `PUT` always signs `If-None-Match: *`; the `parts` call still says so (`ifNoneMatch`), so one planned
  before a redeploy that dropped conditional writes fails loudly rather than overwrite.
- **A renamed name is held to 255 bytes at mint.** The tag is always eight characters, so under
  `rename` the name it would be renamed to is judged with the name, before any session exists. The key's
  1024 bytes still cannot be judged until the folder's prefix is read, at the start.
- **Redemption compares the proof's minter with the session's.** A later step proved by anyone but the
  person who started the upload is refused and spends nothing, an abort excepted. The continue verb
  already refused to mint such a proof; this holds the same line where the proof is spent.
- **`substrat push` holds `sourceReads` and `sourceWrites` together**: a key no module declares, or a
  provider declared twice, is refused before anything uploads.
- **The method is not yet bound to a link.** A presigned SigV4 URL does not say which method it was
  signed for: the method is part of the signature, which only the server can check. So until the
  platform signs, the relay judges a link's key, query, signed headers and life, and trusts the
  connector to have signed `PUT` (as it trusts a read link to be a `GET`). The method is bound when the
  platform's own signer builds the canonical request (step 1 of the proposal below): it signs `PUT` for
  a part or a single upload, and nothing else.

**Built since this PR:** the tenant's door to choose `read-write`, with the window a server without
conditional writes leaves stated on the connection's page (§11 Q3, Q4; §19); the abort on revoke,
unbind and the switch to `read` (step 13; §20); the documentation (step 14), the per-install caps and
the MCP mark for uploads (§21); and platform signing, as proposed below (§18).

**What platform signing needs (the proposal below was built by §18; §11 Q2).** Signing alone is not enough: SigV4
signs every request with the secret, so the five calls an upload makes besides its part links (`HEAD`,
CreateMultipartUpload, ListParts, CompleteMultipartUpload, AbortMultipartUpload) need the secret too,
and the platform's credential injection, which sets a header, cannot compute a signature. So the platform
takes the whole `s3-sigv4` scheme:

1. **A SigV4 signer in the platform**, a pure function over Web Crypto, held to AWS's published test
   vectors, used for the part and `PUT` links and for the five calls.
2. **The five calls made by the platform**, as the connection, through the egress hop (D-46), to the
   connection's typed host only (D-98), with the same answers the connector's hooks give today, so the
   relay does not change.
3. **A declaration instead of code:** the connector declares which credential fields are the access key
   id, the secret and an optional session token, and the region, each with `injectAs`, so the app's
   code is never handed the key (`injectedConnector`). Its `upload` hooks are then unused for that
   provider, and a push refuses `upload` hooks beside a platform-signed scheme.
4. **For the owner to decide:** whether reads move to the platform's signer at the same time (one
   signer, and a connector that holds no key at all), or stay with the connector as Q2 allows; and
   whether a provider that is not S3-compatible keeps the connector's hooks behind its own scheme, or
   gets no uploads until the platform speaks its protocol.

## 18. What the platform signing PR made (§17's proposal, steps 1 to 3)

Part of #4315. **Built**, off unless `SOURCE_ITEM_UPLOAD=on`; off, nothing is signed
or sent. No new binding, entrypoint or deploy step.

- **The signer** (step 1): `signSigV4Headers` and `presignSigV4` in `@substrat-run/contracts`
  (`sigv4.ts`), pure functions over Web Crypto. They are held to AWS's published test suite, as
  `awslabs/aws-c-auth` carries it (`tests/aws-signing-test-suite/v4`), at every stage (canonical request,
  string to sign, signature) for both the header and the query form: vanilla, unnormalised spaces,
  UTF-8, unreserved characters, a session token, encoded query order, a form body and trimmed header
  values. They are also held to the two S3 examples in AWS's SigV4 documentation (a ranged `GET`
  signed in headers, and a presigned `GET`). A path is encoded once, segment by segment, as S3 wants it.
  A session token is signed inside the query. The payload is `UNSIGNED-PAYLOAD` on a link. Keys with
  spaces, non-ASCII letters, `+` and `%` are signed path-style and virtual-hosted, and every one is
  judged by `judgeSourceUploadLink`. Header values collapse runs of spaces, not tabs; nothing signed
  today carries a tab.
- **The five calls made by the platform** (step 2): `platformS3UploadCalls` in control-plane-api
  (`source-upload-s3.ts`) has the same `call({ op })` the connector's hooks had, so `relaySourceUpload`
  did not change. `start` is CreateMultipartUpload (a single `PUT` needs no call); `parts` presigns
  each link; `status` is a `HEAD` or ListParts, paged up to the 10 000 parts an upload may have;
  `complete` is CompleteMultipartUpload, then a `HEAD` for the resolved item; `abort` is
  AbortMultipartUpload. The XML is parsed strictly (`s3-xml.ts`: no DOCTYPE, comment, CDATA or
  processing instruction, a depth and an element cap). A CompleteMultipartUpload that answers 200 with
  an `<Error>` body is read by its `Code`.
- **One path to a typed host.** Each call is signed in its headers and sent by `sendToTypedHost`
  (`typed-host-fetch.ts`), from the control plane's own `fetch`. The header check (§4.9) now sends by
  the same function, so the platform reaches a connection's storage one way. It holds D-98's rule on
  every request: exactly the typed host, or `<bucket>.<typed host>` in virtual-hosted style, on `https`
  port 443, a public name that is not the platform's (`typedHostRefusal`). It follows no redirect: a
  3xx reads as a provider that did not answer. One deadline (10 seconds for an upload call) covers the
  send and the read of the answer, and is raced by the platform itself, so a `fetch` that ignores the
  abort signal still answers `unreachable` on time. At most 1 MiB of answer is read.
- **A declaration instead of code** (step 3): a connector names its key's fields on its presign
  scheme, `presign.signing` (`accessKeyId`, `secretAccessKey`, an optional `sessionToken`, `region`). The
  key fields are secret and declare `injectAs: { as: 'sigv4' }`, so `credentialForCode` keeps them from
  every hook, as it does any injected field. A sigv4 field is sent nowhere (`sentTo` names no host), and
  no header injection or resolution ever hands it out: `injectionSchemeOf` answers none for it.
- **The method is bound.** The platform builds the canonical request, so a part or single-upload link
  is signed for `PUT` and nothing else. The test server refuses the same link sent as `GET` or
  `DELETE`, or with another length or type.

**Decided while building:**
- **No egress hop for these calls.** D-46 governs the requests of a hosted vertical's code, which pass
  the dispatch egress seam; these calls are the platform's own, made from the control plane, as the
  header check's already were. D-98 asks for the typed host to be judged when it is saved and on every
  request, by one rule; `sendToTypedHost` applies that rule (`typedHostRefusal`) at each send. What a
  hop through the egress worker would have added is a count on the `connection` meter, which the header
  check never had either. So no entrypoint, binding or deploy step was added, and the upload relay's only
  gate stays its switch.
- **The key fields sit on the presign scheme**, not on `upload`. Reads can then move to the platform's
  signer later with no second field. Today only uploads use them, and an `upload` without them is
  refused by `defineConnectors` and at push.
- **No upload code at all.** `defineConnectors` refuses an `upload` that carries hooks, and a push
  refuses an `upload` without `presign.signing`. The refusal says that a provider that does not speak S3
  gets no uploads yet. The connector's `role: 'upload'` call is refused too.
- **A connector's own key is still required for read links.** A field with any `injectAs` is withheld
  from the connector's code, so a sigv4 field does not count as the key a connector signs read links
  with: a connector whose only secrets are platform-signed is refused at push if it declares `presign`.
- **The region is a plain field**, not a secret, and empty signs for `us-east-1`.
- **A conditional conflict is `exists`.** CompleteMultipartUpload answers 409
  `ConditionalRequestConflict` when another conditional write to the same key runs at the same time.
  Another writer has the key, so the completion is answered as a name taken.
- **A completion whose 200 body is cut short reads as `unreachable`**, although the object may now
  exist. A retry is then answered 404 (`incomplete`), the session stays open until the clean-up ends
  it, and the folder's next sync lands the file as it lands any file. Nothing is overwritten.
- **A failure is recorded by class only.** A server's error text can echo a key, so neither the
  connection's uses nor a problem body carries it. A sweep test runs a whole upload through the relay
  and finds the secret in no log line, problem, use, settle event, landed row, state, link or request,
  except as HMAC input.

**Not built:** reads stay with the connector (§25). A connector whose uploads the
platform signs still holds a second key in its own code: it signs its read links with it, and its
sweep, `presign-sample` and `process` list and read the bucket with it. **Moving the read links** to the
platform's signer needs no change to the signer (it takes a `GET`, and a read link adds only its
response overrides to the query), but it removes only the read-link signing from the connector's code.
The key stays until the platform also makes the listing (ListObjectsV2) and the reads (`GET`) for the
sweep, the sample and `process`. On S3, a `HEAD` of an absent key answers 403 to a key that may not list
the bucket, which reads here as a refused credential at every start: the upload key needs
`s3:ListBucket` on the prefix beside the write actions, which the upload documentation states.

**For the owner to decide:** whether the read links move to the platform's signer (a small step, which
leaves the connector's key in place), and whether the platform later makes the listing and the reads
too (which would let a connector hold no key at all); and whether a provider that does not speak S3
ever gets uploads (for now, it is refused at push).

## 19. What the tenant's door PR made (read or read-write per folder, §11 Q3 and Q4)

Part of #4315, off unless `SOURCE_ITEM_UPLOAD=on`. **Built:**

- **The door** (`source-binding-mode.ts` in control-plane-api): `GET` and `PUT
  /tenants/:tenantId/connections/:id/bindings/:scopeId/mode`, tenant-callable on the same pin as taking
  an app off a connection. The control plane serves them only where `SOURCE_ITEM_UPLOAD=on`; elsewhere
  they answer 404, as before the door existed, and the dashboard shows no choice.
- **One stored value, the one §16 made:** `vc:mode:<scopeId>`, with the binding's `boundAt`. No new
  key, column or table. The binding, its mode and the `upload` declaration are read through the same
  `verticalConnectorUploader` the relay reads them through, so the door and an upload cannot disagree.
- **Refused for a provider that cannot upload**: a connector with no `upload`, no key fields for the
  platform to sign with (`presign.signing`, §18), no typed host, or a provider that is no vertical connector answers `source_presign_unsupported`; a folder the connection
  does not bind, or a connection that is not live, `source_disconnected`. The read refuses the same,
  so the page offers no choice the change would refuse.
- **Audited** as a binding change: `recordConnectionBindingChange` with a new optional `mode` field,
  intent then outcome, naming the person whose check passed (`requestedBy`). A change to the mode the
  folder already has writes and records nothing.
- **The dashboard**: the connection's page shows, for a folder whose storage takes uploads, *Read
  files only* or *Read files and upload new ones*, through the shared `RadioGroup`. On a server
  without conditional writes it states the window §5.4 leaves, in plain words. The change is gated by
  `dashboard:manage-integrations`, the key that already gates taking an app off a connection; no
  permission key is added.

**The seam for §12 step 13, and the order.** A switch to `read` writes `read` and records the change
first, then calls `SourceBindingModeOptions.abortOpenUploads(connection, scopeId)`. Once `read` is
written every upload step but an abort is refused, and an abort skips the mode (§17), so the abort after
it still reaches every upload recorded before, and no start can slip in between the abort's listing and
the write. (A revoke aborts first because its credential is about to go; a switch to `read` keeps the
credential, so §5.8's "abort first" applies to a revoke and an unbind, not to this.) The abort PR
implements the seam (§20: abort every recorded open upload of that binding and settle each one the
provider aborted `aborted`; one it refused keeps its record, made due, for the connection's alarm to
retry; it never throws) and passes it where the control plane builds the door's options (`sourceBindingModes` in
`apps/control-plane/src/worker.ts`). A throw from it is logged and the switch still answers. Until it is
passed, a folder switched to `read` keeps its open uploads until their expiry, when the connection's
alarm aborts them (§17), and no step but an abort is served for them meanwhile.

**What the page says.** It names the folder uploads go to (`bucket/prefix` of the binding's root). On a
server without conditional writes it says that another upload, from this app or from anywhere else,
saving the same name between the platform's last check and the completion replaces the earlier file:
the relay holds no claim on a name between a start and its completion, so two uploads through the
platform can meet there too, not only a writer outside it. Switching back to read only asks first.

**The audit row.** A change is recorded under `bindConnectionScope` with `mode` and `requestedBy`, which
every call must give. The dashboard's audit view reads such a row as "set a connected folder to read
only" or "to read and upload", never as a bind; the console's admin log shows its `after` whole.

**A connection shared with the app is widened by its holder alone** (the owner's decision, 2026-12-25,
on the review of #5275). For a tenant connection shared with the scope under D-99, only the person who
connected it may set `read-write`, as only they may share it: the door asks `isConnectionHolder`, the
check `shareConnectionScope` makes, beside `sharedWithScope`, so holding the scope's integrations key is
not enough to make a colleague's account a writer to their storage. Anyone holding that key may still set
`read`, since that only narrows. The read answers `holderOnly` and, for the person it is shown to,
`mayAllowUploads`, so everyone else sees the choice and why. No key, column or stored field is added:
the share list and the connection's `createdBy` are what D-99 already keeps. A tenant connection that is
not on a share list (an `every-install` landing) and a scope's own connection keep the scope's key as
the rule. (§20 changes that for the landing: only a scope's own connection keeps it.)

**Built since this PR:** the abort itself (step 13, §20), the caps and the MCP mark on uploads and the
upload documentation (step 14, §21), and platform signing (§11 Q2, §18).

## 20. What the abort-on-revoke PR made (§12 step 13)

Part of #4315, `[CHECKPOINT]` because it touches the revoke path. **Built**, and running only where
`SOURCE_ITEM_UPLOAD=on`. No migration, stored column, table or permission.

- **One hook on both hosts, `beforeConnectionsEnd`** (kernel `connections-ending.ts`, a host option on
  `SqliteScopeHost` and `CloudflareScopeHost`). A host runs it, outside any storage transaction and in
  the worker rather than the directory's Durable Object, before:
  - **a revoke** (`HostAdmin.revokeConnection`, the one revoke every door calls), with the connection;
  - **a team turning `deleting`** (`setTenantStatus`), with every connection of the team. This is the
    team's reap in practice: from `deleting` on, a team opens no connection (#5272), so by the reap
    itself no abort could be made, and the reap's own revokes find only what was left;
  - **an app's archive** (`archiveScope`, the uninstall), once for that scope and once for each child
    archived with it (#2995), all at once, so an uninstall covers what it archives.

  A team's delete and an archive run it only for a change the directory will admit: the refusals the
  write makes (an unknown or reaped team, a team that still manages others; an unknown scope, one not
  in a state it can be archived from) are judged read-only first and judged again by the write, so a
  refused change ends nothing. It waits at most `BEFORE_CONNECTIONS_END_MS` (15 s), swallows a throw,
  and the change goes ahead whatever happened.
- **The work, `endSourceUploads`** (control-plane-api): the recorded open uploads (`vc:upload:`) of the
  ending connections, narrowed to the scope where one is named. At most `SOURCE_UPLOAD_END_ABORTS` (20)
  provider calls, made at once, none waited for past `SOURCE_UPLOAD_END_MS` (5 s); the settlements are
  bounded by the same time again. An aborted upload, and a single `PUT` (which has nothing to abort), is
  settled `aborted` and its record deleted. One not aborted (a refusal, no answer in time, or past the
  call cap) is settled `source_disconnected`, its record deleted, and counted as left to the customer's
  lifecycle rule (`left`, logged as `source-upload-end`). Only recorded uploads are touched, and no
  object is deleted.
- **What it costs a revoke.** Nothing where no upload is recorded: one read of the connection's records.
  With a provider that hangs, a revoke takes effect at most 10 s later (5 s for the aborts, 5 s for the
  settlements), and never more than the host's 15 s for any hook. The revoke is never undone, so a
  leaked credential stops working at most that long after the revoke is asked for.
- **A start in flight.** An upload whose start records itself after a revoke's hook listed the records
  is aborted by nobody: the revoke then deletes its record with the credential, and the customer's
  lifecycle rule is what removes its parts. The window is one start's provider round trip.
- **Unbind** (`unbindVerticalBinding`, behind both the binder's and the inspector's unbind): the scope's
  open uploads are ended first, while the binding the abort is made through is still there, where the
  control plane passes `settleSourceUpload` (only with the switch on).
- **The switch to `read`** calls `endSourceUploads` with `keep: true`: a failed abort keeps its record,
  made due at once, and the next alarm's clean-up retries it, since the credential and the binding stay.
  Its order is the other way round from the rest: the tenant's door (§19) writes `read` first and then
  calls the abort (its `abortOpenUploads` seam), so no upload can start between the abort's listing and
  the write. That is safe because nothing here needs `read-write`: the abort skips the mode, as the
  person's abort and the clean-up do. The control plane fills that seam at `sourceBindingModes`, as the
  platform's service actor, with the same settlement a revoke uses.
  Revoke, unbind, a team's delete and an app's archive keep aborting first, since each removes what the
  abort is made with.

**Decided while building:**
- **No new outcome.** An upload the platform could not abort is settled `source_disconnected`, a reason
  every deployment's settle wire already reads; a new outcome would be refused by an older app's strict
  parse. The count is in the log line, not the row.
- **A revoke or an unbind does not keep a failed abort for later.** After a revoke the credential is
  gone, and after an unbind there is no binding to call through, so the clean-up could only fail again
  forever. Only the switch to `read` keeps one.
- **The hook is generic** (`ConnectionsEnding`: a tenant, and a connection or a scope), so the kernel knows
  nothing of uploads, and the one revoke function stays the only revoke.
- **A tenant connection landed in every install is widened by its holder alone too** (the strict reading,
  decided on the review of #5275; the owner may change it). §19 asked `isConnectionHolder` only for a
  connection on the scope's share list, so a colleague holding an install's integrations key could make a
  team connection that an `every-install` landing bound there a writer to its holder's storage. The door
  now asks it for every connection that is not the scope's own (`ownerScopeId` other than the scope):
  the share list and the landing alike, and any later way a team connection reaches an install. A scope's
  own connection keeps the scope's key as the rule. Nothing is stored for it.
- **The expiry clean-up stops asking after `SOURCE_UPLOAD_GONE_ATTEMPTS` (3) alarms** for an upload whose
  binding or scope stays gone (an unbind or an archive whose abort did not get through): it is then
  settled `source_disconnected` and left, so no record is retried for ever. A provider that is only down
  is still retried until the credential goes.

## 21. What the caps, MCP mark and documentation PR made (§12 steps 6 and 14, for uploads)

Part of #4315, off unless `SOURCE_ITEM_UPLOAD=on`. **Built:**

- **Caps on starts** (§4.14), by the read caps' own mechanism. Per person in a scope, counted at the mint
  from the session rows (ended ones too, which are kept 90 days): 60 a minute and 1 000 an hour. Per
  install (tenant, app) and hour, looked at by the control plane before the proof of a **start** is
  redeemed and counted after the person's share: 5 000, on the quota object the read caps use. One
  person's share of that hour across the install's scopes, 1 000 (a fifth), counted after the
  redemption; a start it refuses ends the session and is not counted against the install. Over any of them the
  answer is `rate_limited`. Later steps are never counted, so an upload begun is not cut off.
- **Bytes are not counted per hour**, because the read caps count none; the existing per-scope limits of
  5 open uploads and 100 GiB declared stay the bound.
- **The MCP mark.** The kernel already refused a mint, a continue and an abort made with a delegation
  or through the MCP surface (`source_link_delegation`, §16). Uploads carry the delegation mark on both hosts, as reads do, held by the shared contract suite. The mount's guard is a second line: an
  answer carrying an upload proof is withheld whole, as a read proof's is.
- **Documentation** (step 14): `apps/docs/concepts/files-at-source.md` gains the CORS rule for
  uploads, the lifecycle rule, what a leaked upload link gives, and the versions (the next release,
  vertical-host and kernel 0.295.0, contracts 0.285.0: 0.293.0 and 0.294.0 were released without them, checked against the pending changesets), the storage key's permissions (`s3:ListBucket` on the prefix among them), and a lifecycle paragraph that names team delete and app uninstall beside revoke, unbind and the switch to `read`.
- **A ceiling on one session's later steps** (§4.14), with no new column: the per-session ceiling is
  reserved when the proof is written, and complete has one. The proofs already minted for the session
  count (`_substrat_source_upload_proofs`, by session and step), in the transaction that writes the
  next one, so proofs minted in parallel cannot pass it, whether or not they were redeemed or settled.
  The ceiling is on calls, because a call's links are only known at the relay: `parts` takes
  `sourceUploadPartsCallCeiling` (twice the plan's parts, so a client asking one part at a time still gets each, and two more for a resume), `status` 20, `complete` 5, each `rate_limited`. The ceiling bounds calls, not links: a call asks for at most the plan's
  parts, which the relay holds, so a session cannot ask without end. A refused completion
  The per-session ceiling holds for the whole session: the mint's prune of expired proofs skips the
  proofs of a session that is still open (or minted and unexpired), which go when it ends or expires, and
  the ceilings bound how many there are. The count reads the proofs table by session, which has no index
  of its own; the rows are few (a session's ceiling, within the five open sessions a person may hold) and
  an index would be a stored change for a later PR if a scope shows otherwise.
  A refused completion
  leaves the session open, as a failed one does: the person may abort it, and it expires 24 hours
  after its last call and is aborted by the platform. `abort` is never limited.
- **One gate for uploads.** The typed-host sender the upload calls leave by is built when either
  `SOURCE_ITEM_UPLOAD` or `SOURCE_ITEM_PRESIGN` is on (`typedHostSender`); only the latter also runs the
  header check at a bind or a test. `platformS3Host` was `sourceReadLinkHost` and is gone.
- **Every number is a named constant**, so the owner may raise it: the start caps (`SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE`, `…_PER_HOUR` in the kernel; `SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR`, `…_PERSON_PER_HOUR` in contracts) and the two above.

## 22. What the upload-mode PR made (the choice rides with the credential)

Part of #4315, off unless `SOURCE_ITEM_UPLOAD=on`. Where it is on, this changes behaviour at release: a folder
opened for uploads earlier stays open until the connection's first new key. A folder is opened for uploads
only in a submit that carries the connection's credential, because a page an app can send a person to can
also be driven by the app's own server. Cookies and the `Origin` defend against a third site, not against
the app itself. **Built:**

- **The question on the platform's credential form.** When the form takes a key that rotates a connection
  bound in the scope it was asked from, it shows the folder and its mode and asks whether the app may
  upload, with read checked. The connector must declare `upload` and `presign.signing`. Not in a preview or
  a fork, and not for an impersonated requester (the form refuses those already). Not in a scope a tenant
  connection is shared into from another space (D-99); that connection is answered in its own space.
  Whoever types the key in that submit may choose `read-write`, whoever connected the account first; the
  connection's `createdBy` does not move. A button sets the folder to read only without a key. It only
  narrows, so anyone the app sends may press it. It spends nothing.
- **A mode belongs to a binding and a credential.** Every rotation a person or an app makes (the relay's
  rotation, which the form, the relay route and a consent round all go through) raises the connection's
  credential generation, `vc:credential-generation`, before the new credential is written
  (`raiseCredentialGeneration`, a compare-and-set). A stored mode carries the generation it was chosen for, and
  `sourceBindingModeOf` reads `read` for any other. So a rotation without an answer leaves every folder of the
  connection read, a shared one's in other spaces included, and they stay read until a later design says who
  opens them. A token refresh writes the credential naming no one who rotated it, and raises nothing. A mode row
  written before generations existed has none, and counts while the connection keeps none, so it works until
  the first rotation.
- **The choice is recorded for the credential its own store wrote.** The relay tells the form (and nothing
  else: not the relay's HTTP answer) the generation it wrote. The mode write is fenced on exactly that value
  (`putConnectorStateFenced`), so a rotation in between wins and a late write from an earlier submit is never
  recorded for a later key. The dashboard's door fences on the generation it reads.
- **Only a whole key.** `read-write` is recorded only when every field the stored credential holds came from
  that submit. A connector connected by its consent round keeps the token half when a person types its webhook
  secret (#5269), so its typed form offers no upload. A choice inside a consent round is not built.
- **The folder in the connector's words.** A connector may give `bindLabel(options)`, a short text for where a
  binding points. The bind path keeps it at `vc:root-label:<scopeId>` with the binding's `boundAt`. Without one,
  or for an earlier binding, the form shows the binding's own options in key order (`sourceBindingRootText`). The
  sentence on overwriting comes from the connector's `upload.conditionalCreate`.
- **The refusal says where to go.** `source_write_refused` names the credential form of the connection's own
  space, and that a new key sets every folder of the connection back to read.
- **Turning it back.** `SOURCE_ITEM_UPLOAD` off stops every upload: the relay paths and the door answer 404, and
  the form asks nothing. A release rolled back to the code before this one reads a mode written with a
  `generation` as `read`, because its stored shape is strict; a mode written while the connection keeps no
  generation is the shape it already knows and reads as before. It ignores `vc:credential-generation` and
  `vc:root-label:<scopeId>`, and rotations it makes raise no generation, so a `read-write` choice written
  before the rollback and never replaced counts again after a later roll forward, though a key may have
  changed in between.

**Not built here:** a choice inside a consent round (§25); the dashboard's list of every scope's folders was built later (§25);
the question at a connection's first bind was built by §24. The door and the relay still build keys under `fileSourceRoot`, as before.

## 23. What the folder check at completion made (§5.3)

Part of #4315, with `SOURCE_ITEM_UPLOAD` still unset in every environment. **Built:** the upload completes
only into the folder it was started for, checked at completion.

- **The key is fixed at the start** (`prefix/directory/name`, §5.3), so an upload that lasts hours completes
  at that key whatever the app's folder is called by then. A `complete` proof may now carry the folder the app
  derives at that moment (`SourceUploadProof.folder`, `{ directory, name }`); the mount hands the platform
  what the app's operation answered, never a value from the browser.
- **The relay judges it before it asks the provider**: the key must be under the root the binding names now,
  and, when a folder is named, it must be the key that folder builds (or the platform's own `rename` of it).
  Otherwise `source_upload_folder_changed` (code `conflict`), with nothing aborted and the session and its
  record left open: the person's bytes are not the platform's to throw away, and the app may call `abort`.
- **No folder named behaves as before.** The root check is new for every completion: until now the key was
  judged inside the root only after the provider had written it.
- **What remains:** the one provider round trip between the relay's check and the provider applying the
  completion, and an app that derives the folder from a name instead of the folder's id.
- No migration, stored column or permission: the record is unchanged, and the field is optional on the wire.

## 24. The question before the folder is connected (#4315, A2)

Part of #4315, off unless `SOURCE_ITEM_UPLOAD=on`. Where it is on, this changes behaviour at release only for an
app that sends `bindOptions`. **Built:**

- **The app names what it will bind.** `connectCredentialRequest.bindOptions` (contracts `source-bind-options.ts`):
  plain values within bounds a page shows whole (16 values, 3 deep, keys `[A-Za-z0-9_-]` up to 64 and not `__proto__`,
  text up to 200 with nothing `reviewLine` would mark). Refused at the kernel's parse otherwise, on every host alike.
- **The form asks.** For a connector declaring `upload` and `presign.signing`, in a primary scope, when the
  connection keyed as the request keys it is absent or unbound here and not a tenant connection shared in (F4, F5),
  the form shows `bindOptionsLines` and asks, with its own answer field (`_upload_first`).
- **The pending choice** `vc:mode-pending:<scopeId>` (`storedSourceUploadPending`: request, chosen by and at,
  `adoptBefore` = submit + 10 minutes, the options, the generation the store left or null for a create). Written
  after the settle, on the connection the store wrote, only while it is unbound here, re-read at the store (A2-3),
  on the same terms as §22 (B4, C2). Every submit replaces it. The page after the submit takes it back: a waiting
  choice by compare-and-set on its own request's row; one a bind already used, by the marker the bind leaves
  (`storedSourceUploadConsumed`: the request, whether the bind opened the folder, and `opened`, the mode row's
  `boundAt` and `setAt` as the adoption wrote them). While the folder's mode row is still exactly that, it is set back
  to read through the mode door; once anything has written the row since, the folder is somebody's later choice and
  is left as it is, and the page says uploads are allowed. It reads, decides and writes under the scope's state
  lease, the one the bind holds through its adoption, so it never falls between the adoption's steps; a lease
  another holds answers busy, and the person presses again. A marker adopted with no `opened` answers failed. It
  only narrows, and says "not allowed" only for a mode it read back or wrote as read.
- **Adoption** in `bindScope`, under the scope's state lease, which now covers whether the scope was bound, the
  connector's `bind`, the binding's write and the consumption: replaced by compare-and-set with that marker (A2-4), adopted
  through the mode door for the binding just written only when the bind is within the window, the binding is new,
  the generation is unchanged (C3), and both the declared and the stored options canonically equal the shown ones
  (A2-1). A connector whose `bind` rewrites options never adopts.
- **Release order:** the control plane first, then the kernel release that sends the field.
- **Turning it back:** the switch off asks nothing and adopts nothing; the code before this release never reads
  `vc:mode-pending:*`, so a waiting choice is never adopted.

## 25. What is missing

Of #4315, once §13 to §24 are built. Each is its own piece of work and none is needed for an app to read from or
upload to a customer's storage.

- ~~**The dashboard's list of every scope's folders** (§22), for a person who holds several.~~ Built: the team's
  Integrations page lists, per storage connection, the team's apps it is bound into and each folder's mode as it applies
  now, without the folder's name or any binding option (they come from what the app supplied), read when the connection
  is opened (`/tenants/:tenantId/connections/:id/folders`, behind `SOURCE_ITEM_UPLOAD`), at most 200 with the rest counted.
- **A choice inside a consent round** (§22): a connector connected by its consent round keeps a token half and a typed
  half, and its typed form offers no upload. Large, and only for providers that have a round.
- **Bytes on a `process` call** (§4.14, §15): the call's requests are counted, its bytes are not. Small.
- **Moving the read links to the platform's signer** (§18): removes the read-link signing from the connector's code
  and leaves the connector's key in place for the sweep, the sample and `process`. Small, and the owner decides (§18).
