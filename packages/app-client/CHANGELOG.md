# @substrat-run/app-client

## 0.3.2

### Patch Changes

- fbced3b: A signal socket the scope closed with `poll` after it had opened is tried once more on the next poll tick, at a random point within 15 s of it, so a page is live again soon after a short outage and pages do not all reopen together.

## 0.3.1

### Patch Changes

- e0e7f2a: An upload completes only into the folder it was started for, checked at completion: a `complete` proof may carry the folder (`directory`, `name`) the app derives now, and the platform refuses with `source_upload_folder_changed`, before the storage is asked and with the session left open, unless it is the folder the upload was started for. A key the binding's root no longer holds is refused the same way. No folder named behaves as before.

## 0.3.0

### Minor Changes

- f308d84: `createSourceUploadQueue` (in `@substrat-run/app-client/source-upload`): many files, at most five uploads open per person and 100 GiB declared, the next started when one ends (#4315).
- 2b9a48b: `@substrat-run/app-client/source-upload`: `uploadSourceFile` uploads a `File` in parts straight to the customer's storage (#4315), retrying and resuming, with no dependency.

### Patch Changes

- 05a2858: The upload queue aborts a refused upload's session only on a reason that says it can never continue (too large, gone or already ended, access withdrawn); any other refusal, and a completion that stays short, ends resumable with its session id. A start refused for the caps with no session waits for `retryAfterSeconds` (else a bounded back-off) and is started again, never because another file finished (#4315).
- cb3a91f: `abortSourceUpload` asks again while only the connection fails, as the clean-up of a cancelled upload does, and returns normally when its `timeoutMs` passes; the queue keeps a releasing item on `clearEnded()` and reads a non-finite `abortTimeoutMs` as the default (#4315).
- b28e304: Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, a peer call's refusal (vertical-host's peer client, the router, the local peer router), the platform email relay's, a vertical's refusal read by the control plane, the CLI's preview poll, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.

  A refused restore now answers one sentence, headline and cause, in `detail`.

  The CLI's hostname and restore refusals, and the email relay's, still fall back to `error` for a control plane that answers it alone (an older one); a restore refusal prints the headline from `error` and the cause from `detail` when they differ, as the control plane's 422 for an unloadable dump sends them.

## 0.2.1

### Patch Changes

- 4f0820d: A re-read a `stale` asked for is named to the scope with `have` even when the answer came back the same, so the scope does not hold the read as owed (#4577).

## 0.2.0

### Minor Changes

- b6ef1ab: app-client: a page opens the signal socket when its scope offers one, asks again for a read its scope says changed, and leaves a read the scope watches fully off the interval. cli: `substrat serve` passes a WebSocket upgrade through to the vertical, and `SUBSTRAT_READ_SIGNALS=on` turns the signals on locally.

## 0.1.0

### Minor Changes

- 5973553: First published release: a page names the declared reads it shows, and the library asks for them together, keeps them fresh and shows a pending write at once. For Lit and React.
