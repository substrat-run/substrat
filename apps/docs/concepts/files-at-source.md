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

::: warning Not switched on yet
Both paths are built behind a platform switch that is off in every environment. Until it is turned on,
the platform answers both routes with `404`. This page describes what an app declares so that it is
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
when the proof is redeemed. A person's hourly share of reads is a tenth of the install's (600 of 6 000 links, 300 of 3 000
`process` calls), so one member cannot use up the install's hour of reads for everyone else, however many
scopes they read in. Upload starts have a person's share of a fifth (1 000 of 5 000), but it does not isolate
members: the install's count is taken first, and a start the person's share then refuses still counts
against the install's hour, so one person starting uploads in many scopes can use up the install's hour
for everyone. The install caps are counted
before a proof is redeemed, so a refused call spends no proof; a call over the person's share across the
install has spent its proof, which shows as refused in the scope's audit row.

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
