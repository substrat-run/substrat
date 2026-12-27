---
description: "Files kept at the customer's own storage: what an app declares to open them in a browser by a short-lived link, or read them on its server, with no bytes through the platform."
---

# Files at the customer's storage

A connector can land a customer's files without their bytes: the item is recorded with
`content: 'at-source'`, and the file stays on the customer's own server, an S3-compatible bucket at
the address the customer typed in. An app then reads it in one of two ways:

- **In a browser.** A person opens the file. The platform asks the connector to sign a link that reads
  that one object for at most five minutes. The browser fetches it from the customer's server directly.
- **On the app's server.** A job reads the file for the app's own rows: text for search, a thumbnail, a
  preview. The connector reads it inside a call made for the connection, as a sweep does, and the
  platform lands what it answers.

Neither path copies the file to the platform, and neither trusts a name the caller sends. Every read
starts with an operation that checks a key on the app's own entity, made by a person.

::: warning Behind a switch
Both paths are built behind platform switches that are off by default. Where a path's switch is off,
the platform answers its routes with `404`. This page describes what an app declares so that it is
ready when the switch goes on, and [what must hold first](#before-the-switch-goes-on).
:::

## What the app declares

**1. Which key reads the items**, in a module's manifest, as `sourceReads`. It names the connector's
provider, the permission key, and the entity type the key is checked on:

```ts
sourceReads: [{ provider: 'acme.files', permission: 'documents:read', entityType: 'document' }],
```

The key must be one a registered module declares. Each entry appears in the app's `PERMISSIONS.md`, so a
new or wider read shows up in the reviewed permission diff.

**2. A connector that binds a folder.** Its `bind` hook normalises the binding's options and returns
`fileSourceRoot: { bucket, prefix }`. The platform reads that root from the stored binding, never from a
request, and refuses any item outside it. The connector has one field the customer types the address
into (`reaches: true`), and it lands items with `content: 'at-source'`.

**3. For the browser path, `presign` on the connector**:

```ts
presign: {
  scheme: 's3-sigv4',
  urlStyle: 'path', // or 'virtual-hosted'
  // Sign one read link. Handed the connection, its secret and the scope, and nothing it could call.
  async sign(ctx, request) { /* … */ return { ok: true, resolved, url, expiresAt }; },
  // The id of one file under the root, or null. The platform's header check signs and reads it.
  async sample(ctx) { /* list the root with ctx.fetch */ return 'reports/q3.pdf'; },
},
```

A connector declaring `presign` holds the secret it signs with. A connector whose code holds no
credential (`injectedConnector`, or every secret field injected) is refused.

**4. For the server path, `process` on the connector**, with the tasks it understands:

```ts
process: {
  tasks: ['extract-text', 'thumbnail'],
  // Read the item with ctx.fetch, as a sweep does. Answer what you read and what to land.
  async run(ctx, { itemId, task }) {
    /* … */
    return { ok: true, resolved, land: [{ itemId, text }] };
  },
},
```

The connector lands nothing itself. The platform judges `resolved` inside the binding's folder, then
lands each entry of `land` (at most 16) through the binding's own operation, as the connection. If the
item lies outside the folder, nothing lands. A connector with `process` must also bind (`bind`). What a
`land` entry holds is the connector's own word, as with a sweep: the folder check is on the item it says
it read.

**5. An operation that mints the proof**, as the person:

```ts
const proof = await ctx.sourceItems.mintRead({
  provider: 'acme.files',
  connectionId,
  itemId,                            // as the sweep landed it
  entity: { entityType: 'document', entityId },
  inline: true,                      // browser only: show rather than download, where the type allows
  audience: 'process',               // for the server path; the default is 'browser'
});
```

It checks the declared key on the entity, as the caller, and records a single-use proof that lives one
minute. It mints nothing for a consumer, a schedule, a capability session, or a call another app or an
agent makes for the person (the [MCP surface](./mcp.md), a peer): a link would reach that caller, not
the person.

**Declare that operation `mcp: false`.** An agent may also use a person's own token, and the scope cannot
tell that call from the person's. If an MCP tool's answer holds a proof, the MCP mount withholds the whole
answer and says so, and the proof expires unspent. The operation has still run, so declare it off the MCP
surface rather than rely on that.

**6. The worker route.**

- Browser: `mountSourceItemOpen(app, { path: '/api/documents/:entityId/open', person, operation, … })`
  from `@substrat-run/vertical-host`. The path names the app's entity, never the item. The route answers
  `302` to the link, with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. It refuses a
  bearer token and a cross-site request. For a route of your own, call `presignSourceItem` and send the
  person to the link. Never fetch the link from the worker.
- Server: `processSourceItem({ …access, tenantId, scopeId, proof, connectionId, itemId, task })` answers
  `{ landed }`.

## What the customer's storage must do

- **Be reachable over `https` on port 443**, at a name that does not resolve to a private address. A
  redirect is not followed.
- **Honour the response headers a link sets.** A link binds the type and the disposition the platform
  chose, so a file cannot run as a page on the customer's domain. Before any browser link is issued, the
  platform checks this once against the server: when a folder is bound, when the connection is tested
  (shown as **Files open in a browser**), and again after the address, the bucket or the link style changes, or after seven days. Each bucket's server is checked apart. A
  server that ignores the headers gets no browser link. The server path does not need this check.
- **CORS only for script reads.** Opening or showing a file through a link needs no CORS rule. A page
  script that reads the bytes with `fetch` needs the customer's server to allow the app's origin.

## Refusals

A refusal is a problem document whose `reason` names one of these. None names the item, a path or a link.

| Reason | When |
|---|---|
| `source_read_refused` | The proof is spent, expired, altered, for another scope or path, or the minter lost the key |
| `source_disconnected` | The connection is not live, or not bound to the scope |
| `source_presign_unsupported` | The connector cannot sign or does not declare the task, or the server failed the header check |
| `source_item_gone` | The item is outside the binding's folder, or not there |
| `source_unreachable` | The storage did not answer, the link failed the platform's check, or a landing failed |
| `source_credential_refused` | The storage refused the connection's credential |
| `source_link_delegation` | Another app or an agent asked for a person's link |
| `source_open_cross_site` | The open route was loaded from another site |
| `source_write_refused` | The folder is bound `read`, or no module declares the key that uploads to the provider |
| `source_upload_refused` | An upload's proof does not verify, or its caller is not the person who started it |
| `source_upload_expired` | The upload ended, or passed its 24 hours idle or 7 days |
| `source_name_refused` | The directory or the name is outside what the platform writes |
| `source_upload_too_large` | Over the declaration, the platform's 50 GiB, or the storage's limits |
| `source_type_refused` | The type is not admitted, or is active and not named exactly |
| `source_item_exists` | The name is taken, and the app asked `fail` |
| `source_upload_incomplete` | At completion the parts do not match the plan; the upload stays open |
| `source_upload_folder_changed` | At completion the folder is not the one the upload was started for; the upload stays open, and the app may abort it |

## Caps

| | Per person, a minute | Per person, an hour | Per install (tenant, app), an hour |
|---|---|---|---|
| Read links | 120 | 600 | 6 000 |
| `process` calls | 60 | 300 | 3 000 |
| Upload starts | 60 | 1 000 | 5 000 |

Upload starts have two more limits in a scope, held per person: 5 open uploads, and 100 GiB declared
across them. Only a start is counted against the hour. One upload has a small ceiling of its own on later steps, answered `rate_limited`: the per-session
ceiling is reserved when the proof is written, and complete has one. Part-link calls are held to
twice the plan's parts, plus two, resume reads to 20 and completions to 5. Aborting is never limited, so a
large upload is not cut off half way. The platform counts a start whether or not the upload
finishes. Bytes are not counted per hour, as reads' are not: the open-bytes limit is the bound.

**One person has five uploads open at once in a scope** (`SOURCE_UPLOADS_OPEN_PER_PERSON`). An upload
counts as open from the moment its start is minted until it has completed, been aborted or expired. An
app that takes many files at once should send them in a queue, five at a time, and start the next when
one has completed or been aborted. A sixth start while five are open is refused `rate_limited` ("finish
or abort one first"), and the 100 GiB declared across open uploads is refused the same way.

Over a cap, the answer is `rate_limited`. A person's minute and hour are counted in each scope when the
proof is minted, and the platform counts the person's hour once more across every scope of the install
when the proof is redeemed. That share is a tenth of the install's hour for reads (600 of 6 000 links,
300 of 3 000 `process` calls) and a fifth for uploads (1 000 of 5 000 starts), so one member alone cannot
use up the install's hour, however many scopes they work in. A call refused for a person is not counted
against the install. The install's hour is looked at before a proof is redeemed, so a call refused for
the install spends no proof; a call over the person's share across the install has spent its proof,
which shows as refused in the scope's audit row. Calls that arrive together can each find room before
any of them is counted, so the install's hour can pass its line by as many calls as are in flight at
once.

## What a leaked link gives

A link reads one object, by `GET`, until it expires: one minute by default, never more than five. It
cannot list the bucket, write or delete, or read another key. The platform keeps one audit row per read
in the scope (who, which entity, when, the outcome and the size). The row holds no item id, path or
link, and no link appears in a log or an error. A link that has left the browser cannot be revoked
before it expires.

## Uploads to the customer's storage

An app can let a person upload a file straight from the browser to the customer's storage, for a folder
the tenant has set to **read and write** (the default is read). It declares `sourceWrites` beside
`sourceReads`, and starts an upload from an operation of its own that holds the declared key. As with
reads, declare that operation `mcp: false`: an upload proof is for the browser's own session, and the
MCP surface can neither start, continue nor complete an upload. A call made for the person by another
app or an agent is refused `source_link_delegation`, and the MCP mount withholds an answer that carries
an upload proof, as it does a read proof.

### Letting a person allow uploads with the key

A folder starts at read. Besides the connection's page in the dashboard, a folder is opened for uploads
in the one place that takes the connection's key: the platform's credential form. Send the person there
as you do to connect (`requestConnectCredential`). When the key they type replaces the key of a connection
already bound in your app's space, the form shows the folder (in the connector's own words: the text its
`bindLabel` gives for a binding, or the binding's options otherwise) and asks whether the app may upload,
with **read only** checked. Whoever types the key may answer yes. The form also has a button that sets the
folder back to read only without a key.

A new key ends uploads unless the person typing it allows them on that same form. Any other new key (one
your server sends through the connection relay, a consent round, or a form left at read) sets every folder
of the connection back to read, in every space it is bound in. A token the platform refreshes on its own is
not a new key. A connection shared into a space from another space is answered in its own space, and its new
key sets the sharing spaces' folders back to read too. A connector whose consent round writes part of the
key cannot be opened for uploads from the typed form. Whether an upload can replace a file follows the
connector's `upload` declaration. An upload refused with `source_write_refused` says where to go.

A consent round asks nothing: the folder reads read after it, and is opened again from the connection's
details in the dashboard, or from the key form. Connecting again from the dashboard is a new key too, and its
dialog says so. Two new keys for one connection are written one at a time: while one is being stored,
another is refused and can be tried again a moment later. If setting read-write fails after the key was
stored, the form's answer says the folder stays read only.

#### Before the folder is connected

On a first connection there is no folder yet, so the form can only ask about the one the app says it will
connect. Name it in the request: `bindOptions` holds the options your app will bind the connection with in this
space, in the form your connector's `bind` returns them. The form shows each one whole, as the app's own words
for the folder, and asks, with **read only** checked. A yes waits 10 minutes for the space's first bind, and the
folder opens for uploads only if that bind is new, no other key came first, and both the options your app sends
the bind and the options its connector stores are exactly the ones shown: the same keys, text equal character
for character, and a number never equal to text. Anything else leaves the folder read only, and the first bind
uses the choice up whatever it names.

If your connector's `bind` rewrites the options, send them already rewritten, or the folder never opens this way.
Say your connector's `bind` ends every folder with a slash and strips a leading one, so it is sent `prefix: '/team/in'`
and stores `prefix: 'team/in/'`. Then the request carries the stored form:

```ts
// What bind stores, not what a person typed: no leading slash, one trailing slash.
bindOptions: { bucket: 'box', prefix: 'team/in/' }
```

and your app binds with exactly that, `{ bucket: 'box', prefix: 'team/in/' }`. Sending `'team/in'` or
`'/team/in/'` in either place leaves the folder read only. The same holds for a default your `bind` fills in: send
it in both.

The page after the submit says the same in one sentence and has a **Do not allow uploads** button. It only ever
narrows: before the bind it cancels the choice; after a bind that opened the folder with it, it sets the folder back
to read only, as long as nobody has chosen the folder's mode since. If somebody has, it changes nothing and says
uploads are allowed, and the connection's page is where to stop them. While the app is connecting the folder, the
page changes nothing, says so, and the button can be pressed again later; that can take up to a quarter of an hour,
and the connection's page stops uploads without waiting.

`bindOptions` takes plain values only: text up to 200 characters with no invisible or control character, finite
numbers, true and false, in objects at most 3 deep, at most 16 values in all, keys of letters, digits, `_` and
`-` (but not `__proto__`). A request with anything else is refused when your operation writes it, locally as on the platform, so a
person is never shown a value cut short. Not asked in a preview, or in a space a team connection is shared into.

### What the storage key must be allowed

The key the connection holds needs, on the connected prefix only: `s3:PutObject`,
`s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts` and `s3:GetObject` (the platform reads one
object's headers before it finishes), and `s3:ListBucket` on the bucket with the prefix as its
condition. Without `s3:ListBucket` a server answers 403 for a file that is not there, and the platform
cannot tell a free name from a refused key. Reads need only `s3:GetObject`.

The platform HEADs the target key before every start, and S3 answers a HEAD of an absent key with 403,
not 404, when the key may not list the bucket, which reads as a refused credential at every start. When
the platform signs, the key's fields are declared on the `presign` scheme (`presign.signing`, each
field with `injectAs: { as: 'sigv4' }`), not on `upload`, so the app's own code is never handed the key.

### What the customer's server must allow

A browser upload is a cross-origin `PUT` from script, so it always needs CORS on the server, for the
app's origin only:

- `Access-Control-Allow-Origin: <the app's origin>`, never `*`;
- methods `PUT`, `GET` and `HEAD`;
- request headers `Content-Type` and `If-None-Match` (a single `PUT` sends both), and
  `x-amz-checksum-sha256` when the app uses checksums;
- `Access-Control-Max-Age` long enough that a large multipart upload does not preflight every part.

**Exposing `ETag` is recommended, not required.** The platform completes an upload from the server's
own list of the parts it received, never from the browser's, so a server that does not expose `ETag`
still completes. When the browser reports `ETag`s they are compared with that list, and a mismatch is
`source_upload_incomplete`. A server with no CORS gets no browser upload.

**Add a lifecycle rule that aborts incomplete multipart uploads after 7 days.** The platform aborts
the uploads it started when they expire, and when a connection is revoked, a folder is unbound or
switched to read, a team is deleted or the app is uninstalled. An abort can fail, for example at a revoke when the credential is already refused,
and an incomplete multipart upload is invisible in a listing and still costs storage. The rule is the
only clean-up after that. The platform never aborts an upload it did not start, and never deletes a file.

### What a leaked upload link gives

An upload link writes one object, at one key the platform chose, for one `PUT` or one part, until it
expires: at most five minutes. It cannot read, list or delete, and cannot write another key. A single
`PUT` link carries `If-None-Match: *`, so on a server that honours it, it cannot replace a file. A name
that is taken is refused, or renamed when the app asked for that. On a server without conditional writes
the platform checks the name with a last `HEAD` just before it completes the upload, which leaves one
round trip in which another writer outside the app could create the same name and be overwritten. That
needs a second writer at the same moment; the window is stated on the connection's page. A link that has left the browser cannot be revoked before it expires. A person's own session is
the only thing that can start another.

### Sending the file from the browser

`@substrat-run/app-client/source-upload` is the browser half: it slices a `File` with `Blob.slice`, sends
the parts straight to the customer's storage, retries, resumes after a reload, and takes many files
through a queue. It has no dependency and holds no credential. You supply five **steps**, one per call of
the upload, each a route of your own that runs an operation of yours, so the person's own session and the
declared key stand behind every call.

**On the server**, one operation per step. `start` mints, the rest continue (and check the key again):

```ts
// start: checks sourceWrites' key on the entity, opens the session, proves the start
const proof = await ctx.sourceItems.mintUpload({
  provider: 'acme.files',
  connectionId,
  entity: { entityType: 'folder', entityId },
  directory: '', name, size, contentType, conflict: 'rename', // or 'fail'
});
// parts, status, abort
const proof = await ctx.sourceItems.continueUpload(sessionId, 'parts');
```

**The upload completes only into the folder it was started for, checked at completion.** The platform builds
the storage key once, at the start, from the `directory` and `name` you gave. An upload can last hours, and
a folder can be renamed, or another folder can take its old name, in the meantime. So the `complete`
operation says which folder it is completing into now, and the platform refuses unless that is the folder
the upload was started for. The `directory` and `name` must be **derived from the folder's id** (read the
folder by the id you started with, and build its path as you did at the start), never looked up again by the
old name: a lookup by name finds whatever folder holds the name now, and the check then agrees with the
wrong folder. Without it nothing is checked, and the file lands under the key it was started with.

```ts
// complete: answer the proof with the folder as it is now
const proof = await ctx.sourceItems.continueUpload(sessionId, 'complete');
const folder = await folderById(ctx, entityId); // by id, not by name
return { ...proof, folder: { directory: pathOf(folder), name } };
```

A refusal is `source_upload_folder_changed`. It happens before the storage is asked, and the session stays
open with its parts, so the person's bytes are not thrown away: the app decides, and may call the `abort`
step to end it. The browser helper ends that upload `refused`, once (never retried), with the session still
resumable. The same refusal answers an upload whose binding's root no longer holds its key (the prefix is compared; an upload
whose binding moved to another bucket with the same prefix is refused by the storage, which does not know it, and
nothing is written). Adopt the `folder` with the platform release that carries this check: an older platform
refuses a completion it does not know the field of.

Declare each of the five operations `mcp: false`: an upload proof is for the browser's own session, and
the MCP surface can neither start, continue nor complete an upload. Each operation checks its own key;
`mountSourceUpload` adds no permission and no switch.

```ts
import { mountSourceUpload } from '@substrat-run/vertical-host';

mountSourceUpload(app, {
  path: '/api/files/upload/:step', // start, parts, status, complete, abort
  operations: { start: 'files/upload-start', parts: 'files/upload-parts', status: 'files/upload-status', complete: 'files/upload-complete', abort: 'files/upload-abort' },
  person,   // the signed-in person from the browser session, or null
  access,   // how the worker reaches the platform (CONTROL_PLANE_URL)
});
```

Each call runs the step's operation as the person (`start` is handed the body the browser sent, the rest
`{ sessionId }`), hands its proof to the platform with `uploadSourceItem`, and answers the result as JSON
with `Cache-Control: no-store`. The mount holds these rules, so no app writes them five times:

- a browser session only: a request with an `Authorization` header is refused (`source_link_delegation`);
- a cross-site request is refused, and so is one with no `Sec-Fetch-Site`, since a `POST` has no token to
  fall back on: `same-origin` only (`source_open_cross_site`);
- the body is JSON and at most 1 MiB (`maxBodyBytes`), and a `parts` or `complete` body outside the
  platform's shapes is refused before anything is minted;
- a refusal is a problem document with the platform's code and its `source_*` reason, and `Retry-After`
  over a cap, never its detail text or a link.

A route of your own can call `uploadSourceItem(step, { …access, tenantId, scopeId, proof, connectionId,
sessionId, … })` itself and must then hold the same rules, and never log the links `parts` answers.

**In the browser**, wire the five calls once and upload:

```ts
import { createSourceUploadQueue, readStepAnswer, type SourceUploadSteps } from '@substrat-run/app-client/source-upload';

const call = async (step: string, body: unknown, signal: AbortSignal) =>
  readStepAnswer(await fetch(`/api/files/upload/${step}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }));

const stepsFor = (folderId: string): SourceUploadSteps => ({
  start: (file, { signal }) => call('start', { folderId, ...file }, signal) as never,
  parts: (sessionId, parts, { signal }) => call('parts', { sessionId, parts }, signal) as never,
  status: (sessionId, { signal }) => call('status', { sessionId }, signal) as never,
  complete: (sessionId, etags, { signal }) => call('complete', { sessionId, etags }, signal) as never,
  abort: async (sessionId, { signal }) => void (await call('abort', { sessionId }, signal)),
});

const queue = createSourceUploadQueue();
const upload = queue.add(file, stepsFor(folderId), {
  onProgress: ({ loaded, total }) => draw(loaded / total),
  onSession: (session) => localStorage.setItem(`upload:${session.sessionId}`, JSON.stringify(session)),
});
await upload.done; // rejects with a SourceUploadError; upload.cancel() aborts the session
```

`uploadSourceFile(file, steps, options)` is the same for one file. To **resume after a reload**, hand the
saved session back as `resume` with the same file chosen again: the helper checks its name, size and
last-modified time, asks the storage what arrived (`status`), and sends only the missing parts. Remove
what you saved when the upload ends, and call `abortSourceUpload(steps, sessionId)` for one the person
dismisses; a session left open is aborted by the platform when it expires.

**Resume and two tabs.** A resume is checked by name, size and last-modified time. A `Blob` has no
last-modified time, so for one only the name (`options.name`) and the size are checked: resume files the
person chose again, not blobs you built. Two tabs on the same file are not coordinated: both can resume the
session and spend its ceilings, and the second completion is refused. Where that can happen, hold a lock
(`navigator.locks.request(sessionId, …)`) around the resume. Cancelling during `complete` ends as
`cancelled`, but the file may already have landed.

**What it does for you**

- **Parts at once: 3** (`concurrency`). A browser keeps six connections to one host over HTTP/1.1, so three
  leave room for the app's own requests; three 16 MiB parts are 48 MiB in flight at most, the most the page
  holds. Raise it for a fast line. A file up to 16 MiB goes as one `PUT`.
- **Links** are asked for in batches of the concurrency (never over 100) when a part's turn comes, since a
  link lives five minutes. A link with less than 20 s left is not used. Exactly the headers a link answers
  are sent.
- **A failed part** is sent again on a fresh link, four tries in all, after a back-off of 0.5 s doubling
  to 8 s (`maxTries`, `backoffMs`, `maxBackoffMs`). It also keeps inside the per-session ceilings
  (`parts` calls, 20 `status` reads, 5 completions) before the platform has to refuse.
- **Progress** is in bytes of parts known to be at the storage, each counted once and never over the size of
  the file. It falls only when a part is lost (the storage's own list, read when a completion comes up
  short, no longer holds it).
- **A stalled connection** is dropped after 60 s without a byte (`stallMs`, 0 turns it off) and the part is
  sent again. Only the default `XMLHttpRequest` transport can tell; with a `put` of your own, time it out
  there. A storage's `Retry-After` on a part is waited out.
- **ETags** are not sent to `complete` unless you pass `reportEtags: true`: the platform completes from the
  storage's own list of parts, and a storage that does not expose `ETag` still works.

**Which refusals are retried**

| Answer | The helper |
|---|---|
| No answer, a 5xx or 408, or `source_unreachable` | Asks again with back-off, then ends `failed` with the session still open (resumable) |
| A part's link refused by the storage (403), or 408, 429, 5xx | Sends the part again on a fresh link |
| `source_upload_incomplete` (or a bare `conflict`) at completion | Reads `status`, sends the missing parts, completes again |
| `rate_limited` | Ends `refused` with `retryAfterSeconds`; a started session can be resumed once the person has waited. A start refused with no session is waited out by the queue for the time the answer gives (`retryAfterSeconds`, else 5 s doubling to 60 s), at most five times |
| `source_upload_expired`, `source_upload_refused`, `source_upload_too_large`, `source_write_refused`, `source_disconnected`, `source_credential_refused` | Ends `refused` and not resumable: the session can never continue, so the person starts again |
| `source_name_refused`, `source_type_refused`, `source_item_exists`, `source_upload_folder_changed`, `source_item_gone`, `source_presign_unsupported`, and any reason it does not know | Ends `refused`: show it to the person, nothing is retried. A session already started stays open and the error is `resumable`, with its `sessionId`, since the parts already sent are kept |

A `start` is never asked again after an answer it could not read, since it may have counted, and a
`complete` whose answer was lost is not asked again, since the file may have landed: both end `failed`.

**The queue** keeps at most five uploads open (`SOURCE_UPLOADS_OPEN_PER_PERSON`) and 100 GiB declared, in
the order added, and starts the next when one ends. A failed upload keeps its session open on the platform
so that it can resume. That session still counts toward the five until it is resumed, aborted or expires,
so call `abortSourceUpload` for one the person will not resume. It asks up to three times while only the connection fails; with `timeoutMs` it returns normally, not with an error, when the bound passes. The queue aborts a session itself
only when the refusal says it can never continue (the reasons in the table above that end `refused` and not resumable); every
other refusal, and a completion that stays short after it has read the status and sent what was missing, ends
the file `failed` and resumable, so no progress is lost to a session that would have expired on its own. A session it aborts keeps its place until that abort settles (10 s at most, `abortTimeoutMs`), since the platform counts the session until then. A file larger than the queue's byte cap is refused at once as `too-large`, and the rest go on. A subscriber that throws does not stop the queue. A clean-up after a cancel is bounded in the same way (`abortTimeoutMs` on an upload). A file's own `signal` cancels it while it
waits in the queue.

### Connections the app makes in each space

An app that connects the storage from inside itself, one connection per space, says so on the connector:
`connect: 'app-scope'` in its definition. The dashboard's Integrations tab then lists the connections of
the app's spaces instead of offering a Connect of its own: each with the space's name, the folder's mode,
and whether it can be used (usable, must be connected again to upload, or not usable when the connection
no longer answers). An archived space is counted, not named, and a preview is not a space of the app. The
mode, the state, the account, the folder and the archived count show only to someone who may manage
integrations; anyone else who may open the app sees the active spaces' names alone, up to 50, with any past
those given as a number. The list is read only:
a space's connection is managed inside the app.

The field is for display and changes nothing else. Without it, the tab still lists a connection that one of
the app's other spaces owns, under the provider's card, which keeps its Connect for a connection the app
may still need of the team or of its first space. Only the field replaces the card's Connect. A manifest
carrying the field needs a control plane that knows it, so the platform is updated before a CLI that
sends it.

## Before the switch goes on

The platform turns reads at the source on for everyone at once. Before it does, these must hold:

- Each app that mints a proof declares the minting operation `mcp: false`, and its `sourceReads` entry
  names the key that should read the files.
- The control plane carries typed hosts (the address the customer types in), and the header check has
  passed against the storage a first install uses: **Files open in a browser** on its connection.
- A trial in a test environment has opened a file in a browser, refused a link from another site, and
  read text through `process` into the app's own rows.

## Versions

Reads at the source need `@substrat-run/vertical-host` 0.289.0 or later and `@substrat-run/contracts`
0.280.0 or later, the releases after 0.288.0 and 0.279.0: `presign` with `sample`, `process`, `mountSourceItemOpen`, `presignSourceItem`,
`processSourceItem`, and `audience` on the mint. `@substrat-run/kernel` is released with
`vertical-host`, at the same version.

Uploads at the source need `@substrat-run/vertical-host` and `@substrat-run/kernel` 0.295.0 or later, and
`@substrat-run/contracts` 0.285.0 or later: `sourceWrites`, `mintUpload` and `continueUpload`, and
`uploadSourceItem`. An older app host answers no upload, and the caps and the MCP mark above are in
that release too.
