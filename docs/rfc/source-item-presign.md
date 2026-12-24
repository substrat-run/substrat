---
status: proposed
layer: plan
description: "Scoped, synchronous presigned reads and uploads for file-source items whose bytes stay at the customer's storage (#4315). An app's operation checks its own key and mints a single-use proof; host code redeems it through the platform, which resolves the binding from its own record, runs the connector as the connection, judges the resolved item against the bound folder, caps each link's life and settles one audit row. GET for one item; uploads as a single PUT or a multipart upload with resume, no silent overwrite, limits bound into each link, abandoned parts aborted, and the finished file landed once. Reads are built first. Leaves fourteen decisions to the owner."
---

# RFC: presigned reads and uploads for file-source items whose bytes stay at the source

> **Target architecture — read this RFC with the connector contract of the target.** One call
> contract for every connector, placement as a registration fact, credentials injected at the
> platform's exit and a connection's typed address reached only for its own calls are §8 of
> [target-architecture.md](../target-architecture.md#8-egress-credentials-and-connectors). What is
> decided and what is built is there, and only there.

**Status: proposed. Nothing here is agreed or built.** It answers
[#4315](https://github.com/substrat-run/substrat/issues/4315). It is a design before code, as the
issue asks, because it decides who can get a working link to a customer's file. Revised on
2026-12-24 at the owner's word: **uploads are in scope** too, because large files are to be uploaded
to the customer's storage directly. §11 lists the decisions that are the owner's, each with a
recommendation. No code, no contract and no row of the target document change with this document.

Written against `origin/main` at `1198fdee8`. References are to symbols and files, not lines.

---

## 1. The ask

An app lands a file source's items **without their bytes**. Its customer's storage is an object store
the customer already pays for and often runs themselves: an S3 service on a NAS, a self-hosted object
server, or a low-cost S3-compatible cloud. Only the folders the tenant marks as backup folders are
copied into the tenant's attachment store. Every other item is listed with no bytes, so that the
platform does not hold a second copy. The app is about to stop keeping copies of files people upload
through it too, and wants those uploads, large ones included, to go to the customer's storage
directly.

What the first versions must give the app:

1. **`GET` for one item** of the scope's own binding, after the app has checked its own read key on
   the file.
2. **A read on the app's server too.** Text extraction, search and previews need the bytes when there
   is no copy.
3. **Uploads, large files included**, straight to the customer's storage: a single `PUT` or a
   multipart upload, resumable, into the bound folder only, never silently over an existing file.
4. **Self-hosted servers.** The browser opens a link without special CORS settings on the customer's
   server where that is possible, and the documentation names exactly what is needed where it is not.
5. **Clear refusals**, so the app can tell "the storage is unreachable" from "the file is gone" from
   "not allowed".

The app's connector is an app-defined connector (D-64): it runs in the app's own worker. It declares
one non-secret field holding the customer's server address (`reaches: true`, D-98). Its secret key
field is bound to no host (`sentTo: { hosts: [] }`, D-81), because SigV4 signs locally and never
sends the key.

## 2. What exists today, and what is missing

| Need | On `main` | Gap |
|---|---|---|
| A connector role a request can wait on | The call contract's roles are `probe-candidate`, `probe`, `activity`, `bind`, `sweep`, `reconcile`, `sweep-connection`, `send` and `dispatch`, plus a first-party `checkout` (`connectorCallRequestOf`, contracts' `vertical-connector.ts`). Only the control plane starts a call, through the router's `ConnectorCalls` entrypoint, signed as `router`/`call` with the actor `platform` (K-58, K-66). | No role answers for one item on request. `ConnectorDefinition` (`vertical-host/src/connectors.ts`) has no presign or upload member. |
| An app asking the platform and waiting | Five synchronous reads stay after #3374 (K-58 as amended 2026-12-11): `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress`. They send no credential. The egress worker's `relay()` stamps the caller `{vertical, tenantId, scopeId}` from the dispatch, and the control plane's `relay-caller.ts` holds the named scope to it. `syncConnections` already runs an app connector's `sweep` role synchronously. | No end user travels on a relay call; the docs say the app's operation is the authorising act. Nothing presigns. |
| A proof that an operation checked a key | `ctx.storeProof` (`kernel/src/store-proof.ts`, K-64): checked in the operation, with a row in the scope's spine. The secret is 256 bits and only its hash is stored. It is single use and judged again at redemption. | Not for a connector, and not bound to an item. |
| A link to bytes the platform holds | `ctx.attachments.mintDownloadUrl` (`kernel/src/download-link.ts`, #3139) is minted by a principal in a mutation, and the target's `readPermission` is checked again as the minter on every read. `attachment-serve.ts` serves the bytes with `nosniff`, `CSP: default-src 'none'; sandbox`, `Content-Disposition: attachment`, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`, and answers a single `Range` with 206 or 416. K-54's upload link (`ctx.attachments.mintUploadUrl`) takes one file of at most 25 MiB, judges active types, and needs a declared `uploadLinks: { maxBytes, contentTypes? }` that is rendered into `PERMISSIONS.md`. | Bytes in R2 only. |
| The typed address | D-98 (`switched` in the target). The control plane puts the connection's typed host on the one dispatch made for that connection. The egress worker admits it by `typedHostRefusal` (https, port 443, a public name, not the platform's) and meters it as `connection`, counting requests only. | Reachable only inside a dispatch for the connection, never from an app's ordinary request. No bytes on the `connection` meter. |
| A folder fence | The Microsoft 365 file source fences by resolved id. `locate()` in `connectors/microsoft365/src/fence.ts` walks `parentReference.id` up to the bound folder's id. The path grammar (`fencedSegment`, `fencedPath`) refuses dot segments, separators, percent-encodings and non-NFC names. Its write (`files.ts`) names a conflict rule (`replace`, `rename` or `fail`); `rename` never asks the provider to pick a name and writes `name (xxxxxxxx).ext`. | Each connector writes its own fence. No app-defined file source has one the platform reads. |
| Writing to a file source | `fileSourceWriteRequest` (contracts' `file-source.ts`): a vertical's event names up to 20 attachments already in R2 (`FILE_SOURCE_MAX_FILE_BYTES` = 50 MiB, `FILE_SOURCE_MAX_WRITE_BYTES` = 100 MiB), and the connector's dispatch copies them out. | Every byte goes through R2 first, which is the copy the customer is avoiding. Nothing for a large file. No multipart code anywhere. |
| Saying "the bytes stay at the source" | `fileSourceChange.content` is `'follows' \| 'unchanged' \| 'too-large' \| null`, and `null` is used for folders. | No value for an item whose bytes stay at the source. |
| Audit of a connector call | `recordConnectionUse` updates the connection row (`last_ok_at`, `last_error` of up to 2000 characters, and the status) and writes an Analytics Engine point. | No row per call. A connector's thrown message lands in `last_error`, so it could carry a URL. |
| Signing | Header SigV4 in `adapter-cloudflare/src/directory-object-export.ts` (`signV4`), for the platform's own exports. | No query presign anywhere. |

[file-bearing-sources.md](file-bearing-sources.md) §11 says "no live listing": a screen reads the
mirror. That stays true. This RFC adds a live **read of one item's bytes** and a live **upload of one
file**, not a live listing.

## 3. The flows, on one screen

**Read.**

```
person ── click ──▶ app route (host code)
                     │ 1. run the app's operation as the person
                     │      assertAllowed(await ctx.check('files:read', fileRef))      ← the app's key, on its entity
                     │      proof = await ctx.sourceItems.mintRead({ binding, itemId, entity: fileRef, audience })
                     │ 2. presignSourceItem(proof)  ── relay read, caller proven by the exit ──▶ control plane
                     │                                   3. redeem the proof in the scope (spent; key checked again as the minter)
                     │                                   4. binding, root and typed host from the platform's own record
                     │                                   5. connector call, role `presign`, as the connection  ──▶ app worker
                     │                                        resolve the item at the provider (HEAD or id walk), then sign
                     │                                   6. judge the answer: resolved item inside the root,
                     │                                      host, https, life within the cap, response headers bound
                     │                                   7. settle the proof row (the audit row): outcome, expiry
                     │ ◀── { url, expiresAt } or a refusal ──
                     └ 302 Location: url   (no-store, no-referrer)            browser ── GET/Range ──▶ customer's server
```

A server read is the same up to step 7, with `audience: 'server'`. The answer then also carries an
admission that the app's own `fetch` presents at the exit (§4.10).

**Upload.**

```
person ── choose file ──▶ app route
   1. operation: assertAllowed(await ctx.check('files:upload', folderRef))
                 start = await ctx.sourceItems.mintUpload({ binding, directory, name, size, contentType, conflict })
   2. startSourceUpload(start) ──▶ control plane: redeem; build the target key inside the root; HEAD it;
                                    plan single or multipart; connector `upload.start` (CreateMultipartUpload);
                                    open the upload session row; record the open upload on the connection
   3. per batch of parts:  operation mints a continue proof ──▶ `upload.presignParts` ──▶ part URLs
      browser ── PUT part (exact length, type, If-None-Match) ──▶ customer's server
   4. after a dropped connection: continue proof ──▶ `upload.status` (ListParts) ──▶ presign only the missing parts
   5. complete proof ──▶ `upload.complete`: ListParts, check every part and the total, CompleteMultipartUpload
                         with If-None-Match, resolve the item, judge it inside the root,
                         land it through the binding's operation as the connection, settle the session row
   (abandoned: the session expires; the platform aborts the provider's upload and drops its parts)
```

## 4. Reads, decision by decision

Each subsection states what is decided, why, and the alternative it turns down.

### 4.1 Reads and uploads in one design; reads built first

**Decided.** One design covers `GET` for one item (this section) and the upload of one file (§5).
The build lands reads first (§12, steps 1 to 7), because they unblock the app today and carry the
whole trust path (proof, relay, role, fence, audit). Uploads (steps 8 to 13) reuse that path and
add what only a write needs.

A read presigns `GET`, and the `HEAD` a client may send first, for exactly one item. There is no
folder, prefix or listing link, and no delete.

**Why one design.** An upload is a presigned `PUT` (or one per part) behind the same proof, the same
relay, the same fence and the same audit rule. Designing it separately would invent each of them
twice.

**Why reads first.** A write has more to get right: the conflict rule, limits the provider enforces,
resume, clean-up and landing (§5). A leaked write link is also worse than a leaked read link, because
it can plant a file in the customer's own storage under their name. Reads have none of these, and the
app is blocked on them now.

**Rejected:**
- **`GET` only, `PUT` later as its own design.** This was the first version of this RFC. The owner put
  uploads in scope, and they share the whole trust path anyway.
- **Copy every upload through R2** (`fileSourceWriteRequest` as it is). Every byte would go through
  the copy the customer is avoiding, and its caps are 50 MiB per file and 100 MiB per write.

### 4.2 The permission check, per item, and who the call is made as

**Decided.** The app's **operation** is the check, and it leaves a **proof** the platform redeems.

- **The app declares the key.** Beside the connector binding, the app declares which key reads its
  items and on which entity: `sourceReads: { permission: 'files:read', entity: 'file' }` (the names
  are the app's). The declaration is rendered into `PERMISSIONS.md`, as `uploadLinks` is (K-54), so a
  new or widened source read appears in the reviewed permission diff. Uploads have their own
  declaration (§5.3).
- **The operation mints the proof.** Inside an operation a person called,
  `ctx.sourceItems.mintRead({ binding, itemId, entity, audience })` does three things. It checks that
  key on that entity as the operation's caller. It writes one row in the scope's own spine, in the
  operation's transaction. And it returns a single-use secret.
- **The proof has `ctx.storeProof`'s shape:**
  - A rollback takes the row, so a proof from a failed operation redeems nothing.
  - Only the secret's hash is stored.
  - The secret goes on the invocation's `minted` list, so the kernel's tripwire refuses it in an
    event, a table write, a platform intent or a log.
- **Only a principal mints.** A consumer, a schedule and a capability session are refused, as K-54
  and the store proof refuse them: no person's read stands behind them. The app's own system door is
  not offered in v1 (§11, Q7).
- **The proof lives 60 seconds and is spent once**, by the redemption, whatever the provider then
  answers. A retry mints again.
- **At redemption the scope checks the declared key again**, as the minter, on the entity, as a
  download link does on every read. Taking a person's read away stops their unspent proofs.
- **Who the call is made as.** The platform redeems as the app's install (the caller the exit proved),
  on behalf of the person the proof names. The connector call itself runs **as the connection**, as
  every connector call does: the connection's credential, the connection's binding, and the
  envelope's actor `platform` (K-66). The audit row (§4.7) records all three: the person, the app and
  the connection.

**Why.** The relay a page waits on carries no person, and an app's request is no evidence that a
check ran. A proof minted inside the operation binds the check to one item and one person, and the
platform can verify it without trusting the request. The kernel already has this shape twice (store
proofs and download links), so the tripwire, the hashing and the no-oracle refusals are written once.

**Rejected:**
- **Trust the relay call, as the five reads do.** The platform could not say who opened a file, and an
  app path that forgot `ctx.check` would hand out links to every file of the binding.
- **The platform checks the person itself on the router hop (K-66 actor).** The platform does not know
  the app's vocabulary (`files:read` on `file`) without the declaration above. With the declaration,
  checking inside the operation is the same check, with the transaction's guarantees.
- **`ctx.presign` inside the operation.** K-62 says an operation never awaits an outside call inside
  its transaction. The proof is minted inside; host code makes the call after the commit.

### 4.3 The transport: synchronous reads over the proven-caller relay

**Decided (Q1).** `presignSourceItem(proof)` in `@substrat-run/vertical-host` posts to
`/internal/connections/presign` through the exit's relay, exactly as `syncConnections` does:
- no credential is sent;
- the egress worker stamps the caller `{vertical, tenantId, scopeId}` from the dispatch;
- `checkRelayCaller` holds the scope to the caller's own.

The control plane then calls the app's worker through the router's `ConnectorCalls`, signed with the
K-58 envelope, in the new role. Uploads use the same relay with their own paths (§5.1).

**Why.** A page waits for the answer, which is the reason the owner kept the five reads (K-58, amended
2026-12-11). Nothing new has to be trusted: the caller is proven the way it is for those five, and the
call down to the connector is the call contract every connector already speaks (D-73).

**Rejected:**
- **The app's host code calls its own connector's signer directly.** The app's ordinary code never
  holds the key: under D-91, only the platform-made connector call carries a field the platform cannot
  inject. And nothing would resolve the binding, fence the item, cap the life or record the call.
- **A deprecated up-call with the shared credential** (#3374). K-58 step 7 withdraws it.
- **An intent in the outbox, answered later.** Right for a write in another app (D-90), useless for a
  click.

The hops are app → exit → control plane → router → app worker, and back. That is several round trips
for a click. The build measures them (§12, step 4) before the owner decides whether a later version may
place the signer elsewhere (§11, Q8).

### 4.4 The read role

**Decided.** One optional member on `ConnectorDefinition`, and one new role on the call contract:

```ts
// sketch — names are proposals
interface ConnectorDefinition {
  // …existing members
  presign?(ctx: ScopedConnectionContext, request: PresignRequest): Promise<PresignAnswer>;
  upload?: SourceUploader;           // §5.1
}

interface PresignRequest {
  itemId: string;                 // as the binding's sweep landed it (fileSourceChange.itemId)
  method: 'GET';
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

- **The connector resolves before it signs.** An S3 connector sends one `HEAD` for the key; an
  id-addressed provider walks up from the id, as `locate()` does. The fence is judged on the
  resolution (§4.5), and the resolution is what tells "gone" from "unreachable" (§4.12).
- **The platform knows before calling whether the role exists.** The declaration `presigns: true`
  joins `sweeps`, `binds` and `dispatches` on the manifest's connector declaration.
- **The role is scope-level.** `presign` goes to `/internal/connector-call`, with `bind`, `sweep` and
  `dispatch`.
- **The answer uses the normal envelope**, `connectorCallResponse`, with `uses` recorded as for every
  call. One difference: for this role and the upload roles, the platform never stores the connector's
  error text (§4.7).

**Why.** It is the shape the issue proposes, and the one D-73 says every connector speaks. A platform
connector or an outside release can implement it later without a second contract.

**Rejected: a `read` role that streams the bytes back over the call contract.** The answer is JSON,
capped at 2 MiB and buffered at every hop. The bytes would also cross the router and the control
plane, and the target says the control plane runs no provider code. §4.14 keeps a read role for
providers that cannot presign, in a later version, as a fetch description rather than bytes.

### 4.5 The fence: judged on the resolved item, never on a name from the caller

**Decided.**

1. **The root comes from the platform's record**: the binding stored at `vc:binding:<scopeId>`, never
   the request or the proof. A file-source binding names its root in a form the platform reads,
   `fileSourceRoot: { path: string, itemId?: string }` in the binding's options. The connector's
   `bind` normalises it, and the platform checks it when the binding is stored.
2. **The item id is held to a grammar before any provider call**, locally in the control plane:
   - no empty, `.` or `..` segment;
   - no backslash, and no percent-encoded separator or dot;
   - no control character;
   - NFC only, and at most 1024 bytes.

   These are the Microsoft 365 fence's rules (`fencedPath`), made the platform's. The grammar matters
   most for self-hosted servers: some of them normalise `..` in a key that the bucket itself treats as
   literal.
3. **The resolved item is judged, not the requested one.** When the connector answers, the platform
   requires three things:
   - `resolved.path` lies under the root at a segment boundary (`root/x`, never `rootx`);
   - for an id-addressed provider, `resolved.ancestors` contains the root's `itemId`;
   - `resolved.itemId` is the item that was asked for.

   Anything else is refused as `gone` (§4.12), and the URL in the answer is dropped unseen.
4. **A folder is not presigned.** `resolved` must be a file.

**What it guarantees, stated exactly.**
- **A connector the platform runs** (a first-party connector or an outside release, D-73): the
  platform's check binds the connector's answer to the binding.
- **An app-defined connector:** the resolution is reported by the app's own code, which also holds the
  signing key. The fence stops a mistake (a wrong id, a key from another binding, a path trick) and
  makes every presign go through the record. It cannot stop an app that means to sign something else
  with a key it holds. That is D-91's own statement, that a connector is structure and not a security
  boundary, and the install review already shows that the app sees that key. The strong form is the
  platform signing itself (§11, Q8).

**Rejected:**
- **Judge the item id the app sends.** It is a name from the caller. A path trick, or an id from
  another binding, would pass whatever the provider makes of it.
- **Leave the fence to each connector**, as Microsoft 365 does today. Every file source would carry
  its own rules, and the platform could not say what any of them guarantees.
- **Require the item to have been landed by this binding**, through a ledger of landed ids. It would
  be the strongest check against an id the binding never saw, but it is a new record that grows with
  every item of every tenant. It is left as a later option. The fence already bounds the damage to the
  bound folder, which the binding's grant gives the app anyway.

### 4.6 A short life, capped by the platform, and what a leaked link gives

**Decided.** The app asks for a life; the platform caps it. **The default is 60 seconds and the
ceiling 300 seconds** (§11, Q3), against SigV4's 7 days.
- The cap is applied to the request the connector receives, and judged again on the answer: an
  `expiresAt` past the cap is refused and its URL dropped.
- A link is minted at the click, by the route that redirects to it (§4.11). The page never holds a
  link waiting to be clicked, so the life only has to cover the redirect and the start of the
  transfer.

Upload part links follow the same cap (§5.6).

**What a leaked read link gives until it ends**, stated so nobody relies on more:

- Anyone holding it can `GET` that one item, and any byte range of it, from anywhere, any number of
  times, until `expiresAt`. A request already started may finish after it, because the provider checks
  expiry when a request starts.
- **Revoking does not end it early.** Taking the person's key away, unbinding the folder, revoking the
  connection or suspending the tenant stops new links at once: the proof is checked again at
  redemption, and the binding and the connection are read live. None of these touches a link already
  handed out. Only the customer can end one early, by rotating the key at their storage, and the
  platform says so on the connection's page.
- It names no other item. It cannot list and cannot write.

**Why 300 and not less.** A video or a large file read in ranges keeps asking the provider, and a link
shorter than the viewing breaks seeking. The app recovers by asking again (§4.9), so the ceiling trades
a new request against the window a leak stays open.

**Rejected:**
- **The provider's own maximum** (7 days for SigV4). A link from a page, a log or a screenshot would be
  worth a week.
- **A platform-held revocation list.** The bytes do not pass the platform, so nothing would consult it.

### 4.7 One audit row per presign, and the link in no log and no error

**Decided.**

- **The proof row is the audit row.** It lives in the scope's own spine. It is written at the mint and
  settled at the redemption, and it holds:
  - who minted it (the person), the entity, the binding and the connection;
  - the method and the audience;
  - the minted and redeemed times;
  - the outcome: `issued`, or the refusal's reason from §4.12;
  - the link's `expiresAt` when issued, and the resolved size;
  - the **SHA-256 of the item id**, never the id or the path itself.

  There is one row per presign, issued or refused. The rows grow with use inside the scope, not in the
  directory, so they add no table to the one directory the target keeps small. Rows older than a
  retention period are pruned (§11, Q5). An upload has one row of its own (§5.10).
- **No spine event per presign.** A read is not a fact the spine records for any other door (the
  download link's own rule); the row is the record.
- **The link appears nowhere but the one answer.** It is not in the proof row, an event, the admin
  log, an Analytics Engine point, a problem document, `last_error`, an invocation log line or an
  outbound-call line. Concretely:
  - the control plane logs no relay body, and the answer is never cached;
  - for the `presign` and upload roles, the platform records a failed use by its class only
    (`HTTP <status> from <provider>`, or `timeout`), never the connector's thrown message, which could
    carry the URL;
  - a refusal names a reason, and never the item, the path or the URL;
  - the invocation log already drops query strings (`pathOf`), and the outbound-call log records no
    query (`redactOutboundPath`). The server helper (§4.10) also records only the host for a
    source-item fetch, because a provider may carry its signature in the path;
  - the redirect route (§4.11) answers `Cache-Control: no-store` and `Referrer-Policy: no-referrer`,
    so no intermediary stores the link and it is not leaked as a referrer.

**Why.** "Who opened which file, and when" is the question an owner asks after a leak, and the scope
is where the person and the entity are already known. The link itself is a bearer credential for its
life; recording it anywhere makes a log a source of working links.

**Rejected:**
- **A row in the directory's admin log.** It grows with tenants times time, which the target moves out
  of the directory (K-70), and it does not know the person or the entity.
- **Only the connection's `last_ok_at`.** It says that something worked, not who opened what.

### 4.8 Response headers, so that a file cannot run as a page

**Decided.** The platform chooses the headers and the connector signs them into the link. A provider
that cannot bind them gets no browser link.

- **Disposition:** `attachment` with the file name, written as `attachmentDisposition` writes it
  (RFC 6266 and RFC 5987). `inline` only when the app asks for it **and** the type is on a short list a
  browser shows rather than runs: images other than SVG, `application/pdf`, `text/plain`, audio and
  video.
- **Type:** the resolved type when it is not active, and `application/octet-stream` when it is. Active
  means K-54's list (`isActiveContentType`), judged on the type's essence: HTML; XML and every `+xml`
  type, SVG included; the JavaScript types; `text/xsl`; `multipart/x-mixed-replace`; and the types a
  browser sniffs as HTML.
- **How they are bound.** For S3 these are the signed query parameters `response-content-disposition`
  and `response-content-type`. The provider sends them as the response headers and the signature
  covers them, so the holder of the link cannot change them. A connector declares
  `presign: { bindsResponseHeaders: true }` only when its provider honours them. A connector that
  declares nothing gets server reads only (§4.10), and the app's own route then serves the bytes with
  `hardenFileResponse` (`nosniff`, `CSP: default-src 'none'; sandbox`, `attachment`).
- **What cannot be set.** A presigned S3 link cannot set `X-Content-Type-Options` or a CSP. The
  disposition and a non-active type are what keep a navigation from rendering a page. The
  documentation says so plainly, and why it matters most for a self-hosted server: when its S3 service
  shares an origin with its admin interface, a page rendered there would run with that origin.

**Why.** The bytes are the customer's, but whoever uploaded them may be a third party, and the link is
opened from the app's screen. The platform already decided this rule for bytes it serves itself (K-54,
`attachment-serve.ts`). Bytes served by the customer's server deserve the same.

**Rejected:**
- **The provider's stored type and no disposition.** An uploaded `.html` would open as a page on the
  customer's storage origin.
- **Always `attachment`.** A picture or a PDF could not be shown in place. The short list allows that
  without admitting anything that runs.

### 4.9 Range requests

**Decided.** A range is passed through, never interpreted, on every path.

- **Browser:** a presigned `GET` admits `Range` (the header is not signed), and the provider answers
  206. A `<video>` or `<audio>` element sends ranges without CORS. If a link expires during playback,
  the provider refuses the element's next range. The app's player then asks its redirect route again,
  which mints a fresh link, and the documentation shows how.
- **Server:** the server helper (§4.10) forwards one `Range` and `If-Range`, and returns the provider's
  206 or 416 as it came.
- **Relayed to the browser** through the app's own route: the route uses `parseByteRange` and the
  attachment serve's rules (one range; `If-Range` only with a strong etag).

**Why.** Previews, media and large files need ranges, and the provider already handles them correctly.

**Rejected: the platform splitting or coalescing ranges.** The bytes do not pass the platform on the
browser path, and on the server path the provider's answer is already the right one.

### 4.10 The app's own server reads the bytes too

**Decided (Q2).** A server read is a presign with `audience: 'server'`. Beside the URL, the answer
carries an **admission**: a short token signed by the control plane with the K-58 key family (issuer
`platform`). It names:
- the tenant, the app's deployment, the scope and the connection;
- the method, and the SHA-256 of the exact URL;
- the link's expiry.

The app's server fetches the URL with `fetchSourceItem(answer, { range })` from
`@substrat-run/vertical-host`, which sends the admission in one header. The egress worker then:

- verifies the token with the control plane's public key, with no round trip, and checks that its
  tenant and deployment are the caller the dispatch proves;
- admits **only that URL**, by its hash, with that method, until the expiry, and only to the
  connection's typed host as `typedHostRefusal` judges it;
- removes the header and follows no redirect, because a redirect is a new URL with no admission;
- **meters the transfer as `connection`, with its bytes** (§4.13).

The same admission, with `PUT`, carries a relayed upload (§5.8).

Text extraction, search and previews use the server read when there is no copy, in the app's own host
code. The kernel's attachment-text job reads only the tenant's blob store today. Until a later version
gives the kernel another source (§10), search over items at the source is the app's own derivation,
landed in its own rows.

A read that only needs to happen **once, at landing** (a first text extraction, a thumbnail) can run
today inside the sweep, which is already a dispatch for the connection and reaches the typed host. It
needs nothing from this RFC, and the documentation says so.

**Why.** From the platform, a presigned link to the customer's server is reachable only inside a
dispatch for the connection (D-98). The admission extends that by exactly one URL and one method, for
the link's life, for the install the proof was redeemed for. The bytes go provider → exit → app worker,
once, as every other outbound byte does.

**This amends D-98's "per call" rule**, which keeps the typed host to the dispatch it belongs to. The
owner decides it (§11, Q2). If the answer is no, v1 ships the browser path alone, and the server read
and the relayed upload wait.

**Rejected:**
- **A public read (D-86).** A presigned link is a credential in a query string, and D-91 says a
  request that carries a credential is never a public read. Public reads are also off in production
  and budgeted as something else.
- **Adding the typed host to the app's hosts.** D-98 rejected this: every request of the app in that
  tenant would reach the customer's server, long after the call.
- **A read relayed by the control plane.** The bytes would cross the router and the control plane,
  which the target says runs no provider code, and its duration would bound the file size.
- **Only at landing.** Search and previews on request would need the bytes again later.

### 4.11 Browser delivery, CORS, self-hosted servers and endpoints a browser cannot reach

**Decided.** There are two ways to the browser, both documented. The first is the default.

1. **A redirect (direct).** `mountSourceItemOpen` in `@substrat-run/vertical-host` mounts a `GET`
   route the app's screen links to. It runs the app's minting operation as the signed-in person,
   redeems, and answers `302 Location: <link>` with `Cache-Control: no-store` and
   `Referrer-Policy: no-referrer`. **A navigation, a download, an `<img>`, a `<video>` or an `<audio>`
   element needs no CORS**, because none of them is a cross-origin read by script. The customer's
   server needs no setting for this path.
2. **Relayed through the app's own route.** The same route with `deliver: 'relay'` fetches with the
   server read (§4.10) and streams the bytes back from the app's own origin, under
   `hardenFileResponse` and with ranges. This is the path for:
   - **reading the bytes in script** (a PDF viewer, a canvas, `fetch()`), which on the direct path
     would need the customer's server to answer CORS;
   - **a customer's server the browser cannot reach**: one published to the internet for the platform
     but blocked for the person's network, or behind an address allowlist;
   - **a connector that cannot bind response headers** (§4.8).

   The bytes then pass the platform and are metered (§4.13).

**For a script read on the direct path**, the documentation names the exact settings the customer adds
to their server, for the app's origin only:
- `Access-Control-Allow-Origin: <the app's origin>`;
- methods `GET` and `HEAD`;
- the request header `Range`;
- the exposed headers `Content-Range`, `Content-Length`, `Accept-Ranges` and `ETag`.

The platform never asks for `*`. Uploads need more (§5.7).

**A server the platform cannot reach** (a private address, a name that is not public, a port other than
443) is refused when its address is saved (D-98), so no binding exists and no link is offered. A person
on the server's own network could reach it, but the platform can neither list nor resolve its items.
This is out of scope, and the documentation says so.

**Why.** The direct redirect is the cheapest path and asks nothing of the customer's server. The relay
covers every case the redirect cannot, without the customer having to configure CORS.

**Rejected:**
- **Return the link to the page in JSON.** The link would sit in the page and in script memory until
  used, and would need a longer life.
- **Require CORS on every customer's server.** Most self-hosted servers make it hard to set, and the
  common case (open or download a file) does not need it.

### 4.12 Read refusals: unreachable, gone and not allowed, without telling an outsider what exists

**Decided.** The checks run in an order that asks the provider only after everything local has passed.
Each refusal is a problem document with the existing taxonomy and a reason:

| Order | Check | Refusal (code, reason) | Told to |
|---|---|---|---|
| 0 | The app's own key on its own entity, in the operation | the app's own `permission_denied`, which its route answers as **404**, as `serveAttachment` does (#3295) | the person |
| 1 | The caller is proven and not a preview or fork | the relay's existing refusals (`PROVEN_CALLER_REFUSAL`, `PREVIEW_CONNECTIONS_REFUSAL`), unchanged | the app |
| 2 | The proof is this scope's row, unexpired and unspent, minted by a person whose key still passes on the entity | `forbidden`, `source_read_refused`: one reason for every part, as `store_proof_refused` | the app |
| 3 | The binding is live in this scope, and the connection is live | `forbidden`, `source_disconnected` | the app |
| 4 | The connector declares `presigns`, and `bindsResponseHeaders` for a browser link | `conflict`, `source_presign_unsupported` | the app |
| 5 | The item id's grammar | `not_found`, `source_item_gone` | the app |
| 6 | The provider answers: network, DNS, TLS, timeout, 5xx | `unavailable`, `source_unreachable`, with `Retry-After` on 429 or 503 | the app |
| 7 | The provider refuses the connection's credential | `unavailable`, `source_credential_refused` | the app |
| 8 | The item exists, is a file, and its resolved identity is under the root | `not_found`, `source_item_gone`: one answer for missing, a folder and outside the folder | the app |
| 9 | The answer: https, the typed or declared host, a life within the cap, the headers bound | `unavailable`, `source_unreachable`; the URL is dropped and a counter records the connector fault | the app |

- **The three outcomes the app must tell apart:**
  - unreachable: `source_unreachable`, or `source_credential_refused`, which says "reconnect the
    storage";
  - gone: `source_item_gone`;
  - not allowed: `source_read_refused` and `source_disconnected`.
- **An outsider learns nothing.**
  - A person without the key gets the app's 404 before the platform is asked.
  - A request whose proof does not verify is refused at step 2, before any provider call, so its
    answer says nothing about any item.
  - "Outside the folder" and "does not exist" are one answer after the same provider call, so neither
    the answer nor its timing tells them apart.
  - No refusal carries the item id, the path or a URL.
- **Each refusal is recorded.** It settles the proof row with its reason (§4.7), and a provider failure
  is a failed use of the connection, as today.
- **Every new reason gets its page** at `apps/docs/errors/`, through `lint:problem-codes`.

Upload refusals add to this table in §5.11.

**Why.** This is what the issue asks for, and it keeps K-54's "no oracle" rule: the only party told
that an item is gone is one that already holds a valid proof for it.

**Rejected: a distinct `outside_fence` reason.** It would tell a caller with a valid proof which names
exist outside the bound folder.

### 4.13 Metering bytes that never pass the platform

**Decided (Q4).**

- **The browser path's bytes are not metered**, because the platform cannot see them. What is counted
  is the presign: one `connection` request per issued link, per (tenant, app). The resolved size is
  kept on the proof row as an estimate, for the owner to read, and is never billed in v1. Direct
  uploads are counted the same way, by session, with their declared size.
- **Server reads, relayed reads and relayed uploads are metered** as `connection` traffic with their
  bytes, the class D-98 traffic uses. That needs the egress worker's `connection` verdict to carry
  bytes, which today it does not (only `public-read` and `capped` do). There is no cap in the first
  version, as D-98 decided for its traffic.
- **A rate cap on presigns** per person and per (tenant, app) bounds a compromised session walking a
  folder (§11, Q6). Over it, the answer is `rate_limited` with `Retry-After`.

**Why.** Billing a byte the platform did not carry would be a guess, and the customer already pays for
their own storage's traffic. The count of links and their estimated sizes are the evidence for any
later price.

**Rejected: bill the resolved size of every link.** A link may be used for a 1 KiB range, not at all,
or many times.

### 4.14 Providers that cannot presign

**Decided.** A connector without `presign` (or without `upload`) is told apart before any provider call
(`source_presign_unsupported`), so the app can say "this storage cannot be opened (or written) without
a copy" rather than "unreachable". In v1 such a provider keeps today's answers: land a copy through the
backup-folder path, or list only; for writes, `fileSourceWriteRequest` through R2.

**Later, as its own design:** a `read` role that answers a **fetch description** instead of a URL. It
names the URL and a credential **by reference**, which the exit injects (D-91), and the same per-URL
admission (§4.10) admits it. That serves providers whose download needs a bearer token or a header. It
covers the server read and the relay, never a browser link, because the credential cannot go to the
browser. A provider that needs a login session first needs the platform to handle the session before
even that works.

**Rejected:** **streaming the bytes back over the call contract** (§4.4), and **giving the app's server
the credential** (D-91).

### 4.15 An explicit `content` value for "the bytes stay at the source"

**Decided.** `fileSourceChange.content` gains `'at-source'`:
`'follows' | 'unchanged' | 'too-large' | 'at-source' | null`, with `null` kept for folders. It is an
additive change to a published schema. A consumer that parses strictly at an older version refuses the
new value loudly, as K-39 prefers, and the change is released as a `minor` with its changeset. A file
landed after an upload (§5.9) carries it too.

**Why.** `null` already means "a folder"; overloading it makes the app guess. `'at-source'` tells the
app to offer the open route rather than a download of a copy.

**Rejected: keep `null`.** It is the ambiguity the issue reports.

## 5. Uploads, decision by decision

### 5.1 The upload roles, and the session

**Decided.** An upload is a **session**: one row in the scope's own spine from its start to its end,
which is also its audit row (§5.10). The connector serves five calls, all scope-level, each made by the
platform as the connection:

```ts
// sketch — names are proposals
interface SourceUploader {
  /** The provider's real limits, declared in the manifest (§5.2). */
  limits: ProviderUploadLimits;
  /** Whether the provider honours `If-None-Match: *` on a PUT and on completing a multipart upload. */
  conditionalCreate: boolean;
  start(ctx, req: { key: string; size: number; contentType: string; plan: UploadPlan }):
    Promise<{ uploadId: string | null }>;                      // CreateMultipartUpload; null for a single PUT
  presignParts(ctx, req: { key: string; uploadId: string | null; contentType: string;
    parts: { number: number; size: number }[];                 // at most 100 a call
    ifNoneMatch: boolean; expiresInSeconds: number }):
    Promise<{ parts: { number: number; url: string; expiresAt: string;
                       headers: Record<string, string> }[] }>; // the headers the client must send, all signed
  status(ctx, req: { key: string; uploadId: string | null }):
    Promise<{ parts: { number: number; size: number; etag: string }[] } | { single: ResolvedItem | null }>;
  complete(ctx, req: { key: string; uploadId: string | null;
    parts: { number: number; etag: string }[]; ifNoneMatch: boolean }):
    Promise<{ ok: true; resolved: ResolvedItem } | { ok: false; refused: 'exists' | 'incomplete' | 'unreachable' }>;
  abort(ctx, req: { key: string; uploadId: string }): Promise<void>;   // AbortMultipartUpload; idempotent
}
```

The app reaches them through five relay paths, `/internal/connections/upload/{start,parts,status,complete,abort}`,
each with a proof its operation minted (§5.3), the same transport as a read (§4.3).

**Why.** These are the provider's own steps for S3 (CreateMultipartUpload, UploadPart, ListParts,
CompleteMultipartUpload, AbortMultipartUpload), named generically so that another provider with
resumable uploads maps onto them. The bytes go only in the part links. Every other step is a small call
the platform makes, so it can check each one.

**Rejected:**
- **One opaque `upload` role the connector drives end to end.** The platform could not check the
  plan, the parts or the final size, and could not clean up after it.
- **The tus resumable-upload protocol.** The customer's storage does not speak it, so the platform
  would have to carry the bytes.
- **Upload to R2, then copy to the customer's storage.** The copy is what the customer is avoiding,
  and it doubles the traffic.

### 5.2 A single PUT beside a multipart upload, and the providers' size limits

**Decided.** The platform chooses the plan from the declared size and the provider's limits. The
browser does not choose it.

- **Single `PUT`** up to the **single-PUT threshold**, default 64 MiB: one link, one request. Below it,
  a multipart upload costs more calls than it saves.
- **Multipart** above it. The part size is 64 MiB by default, raised to the smallest size that keeps
  the count within the provider's maximum part count. Every part but the last is the same size: some
  S3-compatible providers require that, and it costs nothing elsewhere.
- **The provider's limits are the connector's declaration**, `limits` in the manifest, and the
  platform plans within them and refuses a size above them before anything is sent:

  | Limit | AWS S3, as AWS documents it | What the connector declares |
  |---|---|---|
  | Largest single `PUT` | 5 GiB | `singlePutMaxBytes` |
  | Smallest part, except the last | 5 MiB | `partMinBytes` |
  | Largest part | 5 GiB | `partMaxBytes` |
  | Most parts | 10 000 | `maxParts` |
  | Largest object | as AWS documents it at the time (5 TiB for most of S3's life) | `maxObjectBytes` |
  | Parts of equal size, except the last | not required | `uniformParts` |

  S3-compatible servers differ. Some cap the part count or the object size lower; some require equal
  parts; some self-hosted servers cap a request body below 5 GiB. Those are the reason the numbers are
  the connector's, read from its provider's documentation, and not the platform's guess. A declaration
  that contradicts another (a minimum part above the maximum) is refused at push.
- **The platform's own ceiling sits above the provider's** (§11, Q10): an app's declaration
  (`sourceWrites.maxBytes`, §5.3) is held under it, and a mint may narrow the size, never widen it.

**Why.** Large files need multipart, and a single `PUT` is simpler and faster for the common small file.
The provider's limits differ by provider, so they belong to the code that knows the provider.

**Rejected:**
- **Multipart only.** Three extra calls for every small file.
- **The browser picks the part size.** A client could pick parts too small to complete, or so many
  that a resume never finishes.
- **A presigned `POST` form with a `content-length-range` policy.** It bounds the size on one request
  but has no multipart form, and support among self-hosted servers varies. One mechanism, `PUT` with
  signed headers, covers both plans.

### 5.3 Who may write, and where

**Decided.**

- **Writing has a permission of its own.** The app declares `sourceWrites: { permission: 'files:upload',
  entity: 'folder', maxBytes, contentTypes? }` beside `sourceReads`. It is rendered into
  `PERMISSIONS.md` like K-54's `uploadLinks`: the key, the entity, the ceiling, the types and the
  declaring module. So a new upload door, or a larger or broader one, is a reviewed permission diff.
  Reading a folder never implies writing to it.
- **The operation checks it and mints the start proof.** `ctx.sourceItems.mintUpload({ binding,
  directory, name, size, contentType, conflict, entity })` checks the key as the caller on the entity
  (the app's folder or parent record) and opens the session row. Only a principal mints, as for reads.
- **Every later call is a fresh proof.** Presigning parts, asking the status, completing and aborting
  are each `ctx.sourceItems.continueUpload(sessionId, step)` in an operation, which checks the key again
  as the caller and requires the caller to be the session's minter. There is no long-lived upload
  secret: the session id is a plain id, and a resume after a reload or on another device is the same
  person's new proof (§5.5). An abort is also allowed to a holder of the binding's write key, so that
  an admin can stop another person's upload.
- **The binding must admit writes.** The binding records a mode, `read` or `read-write`, set by the
  tenant when binding (file-bearing sources Q2, answered here for this path as "on the binding"). A
  `read` binding refuses every upload call before the provider is asked. A provider-side read-only key
  is the ceiling beneath it, and the documentation says so.
- **The fence for a write is built, not judged.** The app names a `directory`, relative to the root,
  and a `name`. The platform holds each segment to the read grammar (§4.5) and builds the key itself:
  root, then directory, then name. The app never passes a key. After `complete`, the resolved item is
  judged inside the root as a read's is, and an item outside it is refused and its upload removed
  (§5.11).

**Why.** Uploading is a different act from reading, often for different people, so it gets its own key.
The rest is the read path's proof and fence, plus a key the platform builds, so that no name from the
caller ever becomes a key at the provider.

**Rejected:**
- **Reuse the read key.** Anyone who may open a file could fill the customer's storage.
- **One proof for the whole upload.** A secret that lives for hours is what the short life of
  everything else avoids, and the tripwire would refuse storing it where a resume could find it.
- **The app passes the full key.** That is a name from the caller, which the fence exists to refuse.

### 5.4 No silent overwrite of an existing item

**Decided.** Every upload names its conflict rule. `fail` and `rename` are in v1; `replace` is
explicit and later (§11, Q11).

- **`fail`.** The platform `HEAD`s the key at `start` and answers `source_item_exists` before anything
  is uploaded. Every part link and the completion carry `If-None-Match: *`, signed, so a provider that
  honours it refuses the write if the name appears meanwhile.
- **`rename`.** The platform picks the name, never the provider, as the Microsoft 365 write does:
  `name (xxxxxxxx).ext`, where the eight characters come from the session id. It `HEAD`s that key too,
  and signs `If-None-Match: *` the same way.
- **What the provider enforces.** A provider whose connector declares `conditionalCreate: true` refuses
  a `PUT`, or the completion of a multipart upload, onto an existing key, atomically. AWS S3 does
  (conditional writes). Support among S3-compatible servers varies. For a connector that declares
  `false`, the platform `HEAD`s again just before completing. This narrows the race to writers outside
  the platform but does not close it, and the install review and the documentation say so (§11, Q12).
- **A conflict at completion keeps the parts.** If the name appeared during a long upload, `complete`
  answers `source_item_exists` and the session stays open until it expires. The person can then
  abandon it, or complete it under a new name once `replace` or a rename-at-completion exists. A
  multipart upload's key is fixed at start, so renaming then would mean copying the whole file.
- **`replace`, later.** It needs its own decision: whether it takes its own key, and an `If-Match` on
  the etag the person last saw, so that a replace can never overwrite a version the person has not
  seen.

**Why.** "No silent overwrite" is the owner's rule. The strongest way to hold it is a condition the
provider checks on the write itself; where the provider has none, the platform says how much less it
gives.

**Rejected:**
- **`replace` as the default.** That is the silent overwrite.
- **Upload to a staging key, then copy to the name.** S3 has no rename, and copying a large object is a
  second full write.
- **Refuse uploads to providers without conditional writes.** It shuts out many self-hosted servers to
  close a race only an outside writer can open.

### 5.5 Resume after a dropped connection

**Decided.**

- **Single `PUT`:** there is nothing to resume. The client asks for a fresh link (a new continue proof)
  and sends the file again. At 64 MiB or less this is cheaper than tracking parts.
- **Multipart:** the session row keeps the provider's `uploadId`, the key, the plan and the declared
  size. The `uploadId` is a provider handle, not a credential: without a signed part link it writes
  nothing. To resume, the app's route asks `status`, which runs the connector's ListParts and answers
  the parts already present with their sizes. The client then asks for links for the missing parts
  only.
- **The session survives a reload.** The session id is not a secret, so the app may keep it in its own
  row or in the browser. Anyone can hold it; only the minter can continue it (§5.3).
- **The session's life.** It expires after 24 hours without a call, and never more than 7 days after it
  started (§11, Q13). An expired session is aborted (§5.8).

**Why.** A large upload over a home connection will drop. ListParts at the provider is the truth about
what arrived, so resume trusts it rather than the browser's memory.

**Rejected:**
- **Resume from the browser's own record of finished parts.** It is lost on reload, and it is a claim
  from the client.
- **Keep part links alive for the whole session.** A link lives at most 300 seconds (§5.6); a resume
  presigns again.

### 5.6 Size and type limits bound into each link, and what the provider really enforces

**Decided.** Each part link (or the single `PUT` link) is signed with the headers the client must send,
and the answer names them so the client sends them exactly:

- `Content-Length`: the exact size of that part, from the plan;
- `Content-Type`: the declared type, held to the app's `contentTypes` and to K-54's active-type rule
  (an active type only by an exact entry), single `PUT` and `start` only, since a part has no type;
- `If-None-Match: *` (§5.4);
- `x-amz-checksum-sha256`, when the client supplies the part's SHA-256 before asking for its link
  (optional in v1).

Each link lives at most 300 seconds, like a read link; the provider checks expiry when the request
starts, so a long part may finish after it.

**What the provider really enforces, and what it does not:**

| Limit | Enforced by | Holds? |
|---|---|---|
| The key | the signature covers the path | yes |
| Expiry | the provider, when a request starts | yes; a started part may finish |
| A part's or single `PUT`'s exact length | the signed `Content-Length` | yes, for that request |
| The total size of a multipart upload | **not the provider**: the platform sums ListParts at `complete` and refuses a total other than the declared size | yes, at completion; parts above it are uploaded but never completed, and are aborted |
| The part count | the platform's plan, and ListParts at `complete` | yes, at completion |
| The declared `Content-Type` header | the signature, on a single `PUT` and at `start` | the header only |
| That the bytes **are** that type | nobody | **no**: a provider stores whatever bytes it is sent. A read serves them under §4.8's rules, which is what keeps a mislabelled file from running |
| The bytes are the ones the client hashed | the signed checksum, when given | yes, when given |
| No overwrite | `If-None-Match: *` | yes where `conditionalCreate`; otherwise narrowed only (§5.4) |
| The provider's own maximums | the provider | yes; the plan stays within them anyway |

**Why.** A presigned link is the only place a limit can be bound when the bytes never pass the platform.
What a link cannot bind (the total, the content) is checked at the one call the platform does see:
`complete`.

**Rejected: trust the declared size alone.** A client could upload more parts, or larger ones, than it
declared, at the customer's expense.

### 5.7 CORS on the customer's own server

**Decided.** **A browser upload straight to the customer's server always needs CORS.** It is a
cross-origin `PUT` from script, and no redirect or element avoids that. The documentation names the
exact rule, for the app's origin only:

- `Access-Control-Allow-Origin: <the app's origin>`, never `*`;
- methods `PUT`, plus `GET` and `HEAD` for reads;
- request headers `Content-Type`, `If-None-Match` and `x-amz-checksum-sha256` (the browser sets
  `Content-Length` itself);
- exposed headers `ETag`, plus the read set (§4.11);
- a preflight cache (`Access-Control-Max-Age`) long enough that a 10 000-part upload does not preflight
  every part.

**The exposed `ETag` is recommended, not required.** A browser can read a part's `ETag` from the
response only if the server exposes it, and the S3 API needs every part's `ETag` to complete. Here the
platform completes from **ListParts**, which it calls itself (§5.9), so a server that does not expose
`ETag` still completes. When the client does report `ETag`s, the platform compares them with ListParts
and refuses a mismatch as `source_upload_incomplete`.

**A server whose CORS the customer cannot set, or that the browser cannot reach,** takes the relayed
upload (§5.8).

**Why.** The common misconfiguration is a missing `ExposeHeaders: ETag`, which breaks every multipart
upload after the last byte has arrived. Completing from ListParts removes that failure, and with it the
need to trust a client's list of parts.

**Rejected:**
- **Require the exposed `ETag`.** It fails at the worst moment for no gain once the platform reads the
  parts itself.
- **Ask for `Access-Control-Allow-Origin: *`.** Any site could then drive uploads with a leaked link.

### 5.8 The relayed upload, and the clean-up of abandoned parts

**Decided.**

- **Relayed upload (after Q2).** For a server without CORS, or one the browser cannot reach, the app's
  own route takes each part from the browser and `PUT`s it to its part link through the exit, under a
  `PUT` admission (§4.10). The bytes pass the platform and are metered. A relayed upload is always
  multipart, with parts below the platform's request-body limit, because a worker cannot take a body
  above it.
- **The platform aborts what it started.** At `start` the platform also records the open upload on the
  connection, `vc:upload:<sessionId>` with its expiry, in the connection's own state. That record lives
  only while the upload is open, and is deleted when it ends, so it does not grow with time. When a
  session expires, the abort is made as the connection, from the connection's own alarm (K-69: work
  starts from the owning object, not a walk over every tenant), or at the connection's next sweep where
  no alarm is set. The provider's AbortMultipartUpload removes the parts, and the session row is
  settled `expired`.
- **It never aborts what it did not start.** Only `uploadId`s recorded by its own sessions are aborted.
  An incomplete upload made by the customer's own tools under the same folder is left alone.
- **The customer's backstop.** The documentation asks the customer to set a lifecycle rule that aborts
  incomplete multipart uploads after 7 days, where their storage supports one. It is the only clean-up
  that still works after the connection is revoked, when the platform no longer holds a credential.
- **An abort by the person** is the `abort` call (§5.3), and it settles the row `aborted`.

**Why.** An incomplete multipart upload is invisible in a listing and still costs the customer storage.
The platform started it, so the platform ends it. The lifecycle rule covers the one case the platform
cannot reach.

**Rejected:**
- **A phase in the scheduled pass over every scope.** The target replaces that pass (K-69).
- **List every incomplete upload in the bucket and abort them all.** It would destroy the customer's
  other tools' uploads.

### 5.9 How the app learns that the file has landed, with no duplicate item

**Decided.** **Every upload ends with `complete`**, even a single `PUT`:

- **Multipart:** the platform runs ListParts, checks the parts against the plan (numbers contiguous,
  sizes as planned, total equal to the declared size, and matching any `ETag`s the client reported),
  then calls CompleteMultipartUpload with those parts and `If-None-Match: *`.
- **Single `PUT`:** `complete` is a `HEAD` of the key, checked for the declared size (and checksum, when
  one was signed).

Then, in that same call, the platform:

1. resolves the item and judges it inside the root (§4.5);
2. **lands it through the binding's own landing operation, as the connection**, exactly as a sweep
   lands a change: a `fileSourceChange` upsert with `content: 'at-source'` and the provider's `itemId`;
3. settles the session row `completed`, with the final size and the etag's hash;
4. deletes the open-upload record on the connection;
5. answers the app with the landed `itemId`, so the screen can show the file at once.

**No duplicate item.** The next sync presents the same key, the same `itemId`, as an ordinary change.
The binding's landing operation **upserts by `itemId`**, which the file-source contract suite holds
(§12, step 12), so the sync updates the row the completion landed rather than adding a second one. With
the same etag the change carries `content: 'unchanged'`.

**An upload whose browser never calls `complete`** (the tab was closed after the last byte): a single
`PUT` has already created the file, and the next sync lands it as any new file; the session expires and
is settled `landed-by-sync`. A multipart upload that was never completed has created nothing, and is
aborted at expiry (§5.8).

**Why.** Landing through the same operation, keyed by the same `itemId`, makes the completion and the
sync two deliveries of one fact, which the upsert makes the same row. The app does not have to wait for
a sync to show the file.

**Rejected:**
- **Wait for the next sync.** The person would not see their own upload for minutes.
- **The app inserts its own row at completion.** The sync would then add a second one, unless the app
  rebuilt the upsert itself.

### 5.10 One audit row per upload

**Decided.** **The session row is the upload's one audit row.** It holds:

- who started it (the person), the entity, the binding and the connection;
- the conflict rule, the plan (single or multipart, the part size and count), and the declared size and
  type;
- the started, last-active and ended times;
- the outcome: `completed`, `aborted`, `expired`, `landed-by-sync`, or a refusal's reason;
- on completion, the final size, the hash of the etag and the hash of the final key, never the key, the
  name or a link;
- the counts of part links issued and of resumes.

The short proofs each call mints are spent and pruned. They are not further audit rows, and part links
are counted on the session, not recorded one by one. The same rules as a read keep every link out of
every log and error (§4.7). Retention is a read row's (§11, Q5).

**Why.** "Who put this file in our storage" has one answer per file, so one row per upload.

**Rejected: a row per part link.** A large upload would write thousands of rows that answer nothing the
session row does not.

### 5.11 Upload refusals

After the read checks 1 to 3 of §4.12, an upload adds:

| Check | Refusal (code, reason) |
|---|---|
| The binding is `read-write`, and the connector declares `upload` | `forbidden`, `source_write_refused`; `conflict`, `source_presign_unsupported` |
| The caller is the session's minter (or holds the write key, for an abort), and the session is open | `forbidden`, `source_upload_refused`; `not_found`, `source_upload_expired` |
| The directory and the name hold to the grammar, and the directory is under the root | `validation_failed`, `source_name_refused` |
| The size is within the app's declaration, the platform's ceiling and the provider's limits | `validation_failed`, `source_upload_too_large` |
| The type is admitted | `validation_failed`, `source_type_refused` |
| The name is free (`fail`), at start and at completion | `conflict`, `source_item_exists` |
| At completion, the parts match the plan and the total the declared size | `conflict`, `source_upload_incomplete`; the session stays open for resume |
| The resolved item is under the root | `not_found`, `source_item_gone`; the platform removes what was written |
| The provider and the credential | `unavailable`, `source_unreachable` or `source_credential_refused`, as for a read |

`source_item_exists` tells the app that a name exists inside the bound folder. The caller holds the
write key there, and the binding already lists that folder to the app, so it says nothing new. Each
refusal settles the session row (§5.10).

## 6. What this does not protect against

- **An app-defined connector holds the signing key** during the platform's call (D-91: a key that signs
  cannot be injected). It can sign anything that key reaches, a write included. The platform's fence,
  caps and records bind every link that goes through the platform; they do not stop code that signs
  outside it. The install review already says the app sees the key.
- **A leaked link works until it expires**, whatever is revoked (§4.6). A leaked part link can write
  only that part of that upload, at its signed length.
- **The app pairs the item with the entity.** The proof names both, and the platform cannot read the
  app's tables to see that the entity holds that item. A wrong pairing is bounded by the fence: it can
  reach only items of the bound folder, which the binding already gives the app.
- **Bytes on the browser path are not seen**, so their volume is an estimate (§4.13).
- **A file's bytes are not what its type says** unless something else checks them (§5.6).
- **A provider that ignores the signed response headers or `If-None-Match`** while its connector
  declares that it honours them behaves as the provider does. The declaration is the connector
  author's (§4.8, §5.4).

## 7. What changes, by package (for the build)

| Package | Change |
|---|---|
| `@substrat-run/contracts` | `fileSourceChange.content` gains `'at-source'`. The read and upload request and answer schemas, `ResolvedItem`, the admission, and the declared `ProviderUploadLimits`. The roles on `connectorCallRequestOf`. `presigns`, `bindsResponseHeaders`, `upload` and `conditionalCreate` on the connector declaration. `fileSourceRoot` and the mode on a binding. The refusal reasons |
| `@substrat-run/kernel` | `ctx.sourceItems.mintRead`, `mintUpload` and `continueUpload`. The proof rows and the upload session rows (**new spine tables**), with redemption, the second check, settlement and pruning. `sourceReads` and `sourceWrites` in the permission declaration |
| `@substrat-run/adapter-sqlite`, `@substrat-run/adapter-cloudflare` | The tables and the redemption on both hosts, held by one contract suite. The connector transport carries the roles |
| `@substrat-run/vertical-host` | `presign?` and `upload?` on `ConnectorDefinition`, and in `runRole`. `presignSourceItem`, `fetchSourceItem`, `mountSourceItemOpen`, and the upload route helpers. Log redaction for the routes |
| `@substrat-run/control-plane-api`, `apps/control-plane` | The relay paths: redemption, the binding, the calls, judging each answer, the fence, the plan, landing on completion, settlement, the open-upload record and its abort |
| `apps/vertical-egress` | The admission for `GET` and `PUT` (after Q2), and bytes on the `connection` meter |
| `tools/permission-diff` | `sourceReads` and `sourceWrites`, rendered into `PERMISSIONS.md` |

**Checkpoint notes for the build PRs.** Steps 2 and 9 of §12 each add a stored table to every scope's
spine and a declaration that is part of the permission surface. Each is a `[CHECKPOINT]` PR, with both
shown at the top of its description. The binding's `read-write` mode is a new stored field on a
binding (§12, step 8), a checkpoint too. No role, key or grant of any existing app changes.

## 8. Alternatives to the whole shape

- **Keep a copy of every file.** It is what the app does today, and what its customer is leaving: the
  storage is the customer's precisely to avoid paying for it twice.
- **A platform-run proxy for every read and every upload**, so bytes always pass the platform. Simple to
  reason about, but every byte of every file becomes platform traffic with a request-body and duration
  ceiling, for bytes the customer's server could exchange with the browser itself. It is kept as the
  relay mode (§4.11, §5.8) for the cases that need it.
- **The platform signs SigV4 itself**, so no app code ever holds the key, and the fence is enforced
  rather than checked. The strongest form, and D-91's "SigV4 when an app needs it" (§11, Q8).

## 9. Questions this answers from the earlier RFC

- **File-bearing sources Q2 (where read-only lives)** is answered for this path: on the binding, as
  that RFC recommends (§5.3). That RFC's other questions are untouched.
- **Its §8 (write-back by dispatch)** stays the path for writes the app makes from bytes already in R2.
  Uploads from a person's browser take this RFC's path.

## 10. Not proposed

- Delete, move, listing, or a folder link.
- `replace` in v1 (§5.4, §11 Q11).
- Kernel text extraction and attachment search over items held at the source. The app derives text in
  its own host code until a later design gives the kernel a source other than the blob store.
- A ledger of landed item ids (§4.5).
- Reaching a server the platform cannot reach (§4.11).
- Any change to `connect-state.ts`, `connect-round.ts`, `/internal/connections/upsert`, the revoke
  path, or how a typed address is saved.

## 11. The owner's decisions

Each is open. The recommendation is stated so it can be turned down cleanly.

| | Question | Recommendation |
|---|---|---|
| Q1 | May the platform add synchronous relay calls (`presignSourceItem` and the five upload paths) beside the five reads K-58 keeps, on the same proven-caller relay and with no credential? | **Yes.** A page waits for each answer, which is why the five were kept, and nothing new is trusted. |
| Q2 | May an app's server reach the customer's typed address outside a dispatch for the connection, for one exact URL and one method (`GET` or `PUT`) until the link expires, with an admission the control plane signed? This amends D-98's "per call" rule. | **Yes**, in the release after the browser read. Without it the app cannot extract text, search or preview without a copy, and cannot relay an upload for a server without CORS. If no, the browser read and the direct upload ship alone. |
| Q3 | How long may a link live? | **Default 60 seconds, ceiling 300**, for read links and part links alike. Long enough to start a transfer or a part and to seek in a video; a new request covers the rest. |
| Q4 | What is metered and billed? | **Count issued links and upload sessions; meter server reads and relayed bytes as `connection`; bill nothing in v1.** Keep size estimates on the audit rows. |
| Q5 | How long are the audit rows kept? | **90 days**, then pruned in the scope. Long enough to answer "who opened or uploaded what" after a leak is found, short enough that a busy scope does not grow without end. |
| Q6 | A cap on presigns? | **Yes: 120 read links per person per minute, and 6 000 per (tenant, app) per hour**, with `rate_limited` over it. Part links are counted per session instead, against its plan. The numbers are first guesses for the build to measure. |
| Q7 | May an app's system door (no person) mint a read or an upload, for a server job such as indexing? | **Not in v1.** A server job that needs bytes without a person runs at landing, in the sweep (§4.10). Revisit when an app shows a job that cannot. |
| Q8 | Does the platform sign SigV4 itself, so the key never reaches app code and the fence is enforced rather than checked? | **Not in v1; next**, once the roles exist and the hop is measured. It is D-91's own trigger ("when an app needs it"), and it would let every S3-shaped connector drop its key field. The roles' requests and answers do not change when it comes. |
| Q9 | Is uploading its own permission, declared and rendered in `PERMISSIONS.md`? | **Yes**, `sourceWrites`, separate from `sourceReads` (§5.3). |
| Q10 | The platform's ceiling on one uploaded file. | **50 GiB in v1**, with each app's declaration under it. Large enough for video and drawing sets; a team asking for more is a conversation, not a default. |
| Q11 | Does v1 include `replace`? | **No.** v1 has `fail` and `rename`. `replace` comes with its own key and an `If-Match` on the etag the person saw. |
| Q12 | May an app upload to a provider that does not honour `If-None-Match`? | **Yes**, with the platform's second `HEAD`, and the install review and the documentation saying the race is narrowed, not closed. Refusing would shut out many self-hosted servers. |
| Q13 | How long may an upload session live? | **24 hours without a call, 7 days at most.** Long enough to resume a large upload the next day; abandoned parts are then aborted. |
| Q14 | The binding's mode, `read` or `read-write`, as a new stored field on the binding. | **Yes, on the binding**, chosen by the tenant when binding, `read` by default. This is file-bearing sources Q2's recommended answer. |

## 12. Build plan, in small PRs

Each PR is additive, carries its changesets (a `minor` for each published package it changes), and
tests each refusal it adds on its own. **Reads come first** (steps 1 to 7); uploads build on them
(steps 8 to 13).

**Reads**

1. **Contracts for reads.** `'at-source'`; the presign request, answer and `ResolvedItem`; the role on
   the call contract; `presigns`, `bindsResponseHeaders` and `fileSourceRoot`; the read refusal reasons
   with their problem pages.
   - *Tests:* each schema refuses what it must (an `expiresAt` that is not a date, a method other than
     `GET`, a root with a dot segment); the item grammar, one case per refused form.
2. **The kernel read proof**, `[CHECKPOINT]`: a new spine table and a permission-surface declaration.
   `ctx.sourceItems.mintRead`, `sourceReads` in `PERMISSIONS.md`, redemption, settlement and pruning,
   on both adapters through one `sourceReadProofContractSuite`.
   - *Tests at the mint:* refused with no declaration; refused for a consumer, a schedule and a
     capability session; refused when the key is refused, with the denial recorded; a rollback leaves
     nothing redeemable.
   - *Tests at redemption:* expired, spent, another scope, another tenant, and the key taken away since
     the mint each get the same `source_read_refused`.
   - *Tests of the secret:* refused in an event, a table write and a log; the settled row holds no item
     id or URL.
3. **The read role.** `presign?` on `ConnectorDefinition`, `runRole`, the declaration flag, and the
   local transport (D-93).
   - *Tests:* a role call to a connector without it is refused as unsupported; the answer is held to its
     schema; a thrown message is not returned as the use's error text.
4. **The read relay.** `/internal/connections/presign` and `presignSourceItem`: caller, proof, binding,
   call, judging the answer, fence, settlement. The hop is measured and logged on every call.
   - *Tests, one per row of §4.12:* unproven caller; preview; proof refused; binding gone; connection
     revoked; no `presigns`; a grammar refusal with no provider call (asserted by a fixture that counts
     calls); unreachable (network, timeout, 503 with `Retry-After`); credential refused; missing, folder
     and outside the folder, each `source_item_gone`; an answer to another host, over http, past the cap
     or without bound headers, each dropped.
   - *Test of the link:* a sweep of every log, problem body, `last_error` and audit row for the issued
     URL finds none.
5. **The browser route.** `mountSourceItemOpen`: the 302 with `no-store` and `no-referrer`; the relay
   mode with `hardenFileResponse` and ranges; the invocation-log redaction.
   - *Tests:* a person without the key gets 404; the headers chosen for an active type, for an
     inline-safe type asked inline, and for an unsafe type asked inline; 206 and 416 in relay mode.
6. **The server read** (after Q2). The admission for `GET`, `fetchSourceItem`, the egress check, and
   `connection` bytes.
   - *Tests on workerd:* the admitted URL passes and is metered with its bytes; another path, another
     method, an expired admission, another tenant's dispatch, a forged token and a redirect are each
     refused with nothing sent.
7. **Read documentation.** The concept page, the CORS settings for script reads, what a leaked link
   gives, and the target document's §8 row for what is built. This PR names the versions of
   `@substrat-run/contracts` and `@substrat-run/vertical-host` an app needs for reads.

**Uploads**

8. **Contracts for uploads**, `[CHECKPOINT]` for the binding's stored mode. The upload schemas,
   `ProviderUploadLimits` with its consistency rule, `upload` and `conditionalCreate` on the
   declaration, the binding's `read`/`read-write` mode, and the upload refusal reasons with their pages.
   - *Tests:* contradictory limits refused; a name or directory that breaks the grammar refused; the
     plan's arithmetic (threshold, part size raised to fit `maxParts`, uniform parts, last part).
9. **The kernel upload session**, `[CHECKPOINT]`: a new spine table and `sourceWrites` in the
   permission surface. `mintUpload` and `continueUpload`, with session expiry and settlement, through
   one `sourceUploadSessionContractSuite` on both adapters.
   - *Tests:* refused without the declaration; refused for a non-principal; refused over the declared
     size and for a refused type, including an active type admitted only by an exact entry; a continue
     by another person refused, and an abort by a write-key holder admitted; refused once expired; the
     key checked again on each step.
10. **The upload roles.** `upload?` on `ConnectorDefinition`, the five roles in `runRole`, and the local
    transport, with a fixture S3-compatible provider that can switch off `If-None-Match` and require
    uniform parts.
    - *Tests:* each role refused when undeclared; signed headers present on every part link.
11. **The upload relay paths, and landing on completion.** Start, parts, status, complete and abort;
    the plan; the conflict rule; completing from ListParts; landing through the binding's operation;
    settlement.
    - *Tests, one per row of §5.11:* a `read` binding; no `upload`; another person's continue; an
      expired session; a bad name; too large; a refused type; an existing name with `fail`; `rename`'s
      chosen name; a missing part, a wrong part size and a total above the declared size at completion,
      each `source_upload_incomplete` with the session left open; a client `ETag` mismatch; a resolved
      item outside the root removed; and a provider that refuses `If-None-Match` at completion.
    - *Tests of resume:* after a dropped part, `status` lists only what arrived and only missing parts
      are presigned.
    - *Tests of landing:* completion lands once; the next sync of the same key lands no second row (the
      landing operation's upsert by `itemId`, added to the file-source contract suite); a single `PUT`
      never completed is landed by the sync and settled `landed-by-sync`.
    - *Test of the link:* no link in any log, error or row.
12. **Clean-up.** The open-upload record on the connection, the abort at expiry from the connection's
    alarm or next sweep, and never an abort of an `uploadId` the platform did not record.
    - *Tests:* an expired session is aborted and settled `expired`; an upload the platform did not start
      is left alone; a revoked connection's sessions are settled without a provider call.
13. **Relayed upload and upload documentation** (the relay after Q2). The `PUT` admission and the relay
    route in parts below the request-body limit. The documentation gives the CORS rule for uploads, the
    exposed `ETag` as recommended, and the lifecycle rule for incomplete uploads. This PR names the
    versions an app needs for uploads.
    - *Tests on workerd:* a relayed part is admitted only for its URL and method, and metered with its
      bytes; an oversized body is refused.
