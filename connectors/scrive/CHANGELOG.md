# @substrat-run/connector-scrive

## 0.26.1

### Patch Changes

- ad22f70: A withdrawal delivered without the event payload reads the signing instance from the event's entity, and still cancels the document.

## 0.26.0

### Minor Changes

- b1125b5: The connector answers `protocol.signatures-reminded` by asking Scrive to remind the document's unsigned parties, and settles the delivery at once, recording the reason on the row, when Scrive says the document is no longer pending. A server error or a transport failure is retried.

## 0.25.0

### Minor Changes

- d6fddf3: #4703: a signature request party may carry a `signOrder` (a positive integer; equal values are one step). The engine stores it in a new nullable column (`0007-party-sign-order`) and names it on the party in `protocol.signatures-requested` only when the caller gave one; the Scrive connector sends `sign_order` for every signatory when any party has one (a party with none signs in step 1). A request that names no order is unchanged in its rows, events and the provider request.

## 0.24.1

### Patch Changes

- 278aeee: A connector sweep no longer reads a provider for an app that is archived or otherwise not active; it starts again by itself once the app is active.

## 0.24.0

### Minor Changes

- 2149658: A failed `reconcile` answers its status and who refused, as every other Scrive call does, instead of throwing. `runScriveCall` and `scriveReturnCalls` no longer take `rethrow`.

## 0.23.0

### Minor Changes

- 158a4d5: A dispatch reads the origin its callbacks are addressed to from the call's `config` (`callbackBase`, laid under `scriveCallbackPath`), so it is answered from the call alone; `scriveCallConfig` takes it.

## 0.22.0

### Minor Changes

- 49dde95: A first-party dispatch can carry what the platform opened for it, the delivery half of a hop (D-73, #3377). Contracts' `connectorCallOpened` is an optional `opened` on a first-party dispatch: each sealed cell's value beside the cell it came from, and each attachment declared by id, filename, content type and length, its bytes beside the call in the order declared. Scrive serves a dispatch from it when handed no delivery doors, and `scriveDeliveryOpens` names what to open from the event and the ledger, so a redelivery opens nothing. The control plane opens them and carries them behind `CONNECTOR_DELIVERY_IN_CALL=scrive`, which no environment sets. Off, the delivery's doors are handed beside the call, as before.
- 8c43a57: A first-party connector's state can travel in the call instead of beside it, the state half of a hop (D-73, #3377). `withCarriedState` carries the rows a connector names, holds a lease on a call that writes (a routed delivery that finds it held is deferred, spending no attempt), and applies only the writes the call may make, fenced on that lease. A connection's state gains `putFenced`. Scrive's dispatch, activity read and reconcile serve the ledger their call carries and answer their writes when no live ledger is handed (`scriveCallState` names the rows), and the control plane carries it behind `CONNECTOR_STATE_IN_CALL=scrive`, which no environment sets. Off, the ledger is handed live, as before.

### Patch Changes

- 415e795: What a builder's tools write and say uses app and published module instead of vertical and engine (D-75): the `PERMISSIONS.md` text and the generated entry's and client's comments, `model-emit`'s refusals, `boundary-lint`'s rule messages, and the bump classifier's labels. The classifier reads a `PERMISSIONS.md` written in the earlier words as the same surface, so regenerating one ranks as prose only.

## 0.21.0

### Minor Changes

- 43d3b44: connector-scrive: a failed call's answer is read by contracts' `connectorCallFailureOf`, so a platform refusal's answer also carries the permission key it names; the contracts peer floor is now 0.234.0 (#3377).

## 0.20.1

### Patch Changes

- e00783b: A failed dispatch, probe or activity read answers its HTTP status and who refused over the call contract instead of being thrown; a reconcile still throws when its caller asks.

## 0.20.0

### Minor Changes

- c5172a4: The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.

## 0.19.0

### Minor Changes

- f35dee5: The connector call contract has an `activity` role: a console's read of one connection that asks the provider, connection-level like a probe, carrying the console's `source` and `live` switches and answering `connectionActivity` (#3377). Scrive's archive read and its live join are now such calls: `runScriveCall` serves `activity` in process, with the ledger handed beside the call, and reads through the connection the call carries (`ScriveInspection.connection` replaces `open()`). The ledger alone is still read with nothing opened. A vertical-defined connector refuses an `activity` call. What the console shows is unchanged.

## 0.18.1

### Patch Changes

- 0092dbe: A named environment given connections of its own (D-83, #3530 step 6) now sends Scrive's signing requests through a Scrive account of its own, and never the tenant's, which is production's. `ConnectorContext.connection(provider, { own: true })` opens the delivering scope's own connection alone, and `deliveryConnectionOf` and the control plane's Scrive dispatch take the same option. `HostAdmin.connectionSealingKeys` takes the scope the keys are for, and such an environment's scope seals to its own connection of a provider in place of the tenant's (`sealingKeysForReach`), on the pure host's `sealToConnection` and on every projection a hosted scope is handed. The upsert relay stores a Scrive account as the environment's scope's own (`scopeOwned.environmentOwnable`) and still refuses one for an install's scope. `environmentOwnableConnectionDoor` opens Scrive's sweep and callback through the scope the ledger names while it may make effects, and Scrive's door passes that scope (`open({ scopeId })`). An install's sealing, dispatch, sweep and callback do not change.

## 0.18.0

### Minor Changes

- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.

### Patch Changes

- c2f3be6: The header names the suite that drives the node sweep, now that Meridian has no node dev server.

## 0.17.0

### Minor Changes

- 5cbbec6: Scrive runs over the one connector call contract: its probes and dispatch are calls the control plane makes in its own process, and every Scrive function is handed one connection (its credential, a recorded `fetch`, its own state and the doors the call needs) instead of a `ScopeHost`. `registerScriveConnector(host, options)` is gone: a host that runs the connector registers `scriveRegistration(options)` through `registerFirstPartyConnector` from `@substrat-run/control-plane-api`, which also exports the connection doors (`firstPartyConnectionDoor`, `openFirstPartyConnection`, `deliveryConnectionOf`) the sweep, the callback and a reconcile are now handed.

## 0.16.0

### Minor Changes

- 5fd00d8: Engines and connectors take `@substrat-run/kernel` and `@substrat-run/contracts` as peer dependencies (`>=0.213.0 <1.0.0`) instead of their own `^0.x` copy: the vertical installs the one kernel they run in, and a kernel release no longer republishes every engine. A project scaffolded by `create-substrat` already declares both; the scaffold now pins `contracts` on its own version line.

## 0.15.16

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.15.15

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.15.14

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.15.13

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.15.12

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.15.11

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.15.10

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.15.9

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.15.8

### Patch Changes

- Updated dependencies [ec6c0ee]
- Updated dependencies [5244ed9]
- Updated dependencies [ff7fc65]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
- Updated dependencies [a23e0a1]
- Updated dependencies [a6146fc]
  - @substrat-run/kernel@0.206.0
  - @substrat-run/contracts@0.206.0

## 0.15.7

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.15.6

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.15.5

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.15.4

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.15.3

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.15.2

### Patch Changes

- bd3e907: `requestSignatures` accepts a request with a single party. That party is the primary and is invited to sign, so a one-off offer only the customer signs no longer needs the sender named as a second signer. Every party now needs a `contact`, the primary included, and a party without one is refused before the instance freezes. Before, Scrive refused it after the freeze and the instance was left waiting.
- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [eb34bb2]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/kernel@0.200.0

## 0.15.1

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.15.0

### Minor Changes

- d957538: connector-scrive: voiding a protocol or cancelling its signature requests now cancels the Scrive document, settles the dispatch row so the sweep stops polling it, never counts a signature on a cancelled request as recorded, and lets a new request on the same instance go out as a new document.

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0

## 0.14.103

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.14.102

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0

## 0.14.101

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0

## 0.14.100

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0

## 0.14.99

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0

## 0.14.98

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.14.97

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.14.96

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0

## 0.14.95

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.14.94

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.14.93

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0

## 0.14.92

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.14.91

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0

## 0.14.90

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0

## 0.14.89

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0

## 0.14.88

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.14.87

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.14.86

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0

## 0.14.85

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0

## 0.14.84

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0

## 0.14.83

### Patch Changes

- Updated dependencies [8ccf734]
- Updated dependencies [1b2892a]
- Updated dependencies [e3f681a]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [3c97959]
- Updated dependencies [fafa51e]
- Updated dependencies [0afb860]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/kernel@0.177.0

## 0.14.82

### Patch Changes

- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/kernel@0.176.0

## 0.14.81

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0

## 0.14.80

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.14.79

### Patch Changes

- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.14.78

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.14.77

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.14.76

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.14.75

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.14.74

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0

## 0.14.73

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0

## 0.14.72

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0

## 0.14.71

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0

## 0.14.70

### Patch Changes

- 57ecdda: A dispatch that fails after `createDocument` (a failed `setfile`, including a streamed integrity refusal, `update` or `start`) now trashes and deletes the draft it created, best-effort, instead of leaving it at Scrive for every retry to orphan (#2589). A failed cleanup never replaces the original error. Adds `ScriveApi.trash` and `ScriveApi.delete`.
- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/kernel@0.164.0

## 0.14.69

### Patch Changes

- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.14.68

### Patch Changes

- c077363: The Microsoft 365 and Scrive connectors read the files they send as streams (`conn.openAttachmentStream`), so a delivery never holds a whole file (#2514):

  - **Microsoft 365, files into a channel folder**: a file of up to 4 MB is read to its end before the one request that sends it. A larger file goes into its upload session one chunk at a time, so a delivery holds one 3.2 MiB chunk instead of the file. The range that commits the file is sent only once the stream has ended at its length. So bytes that fail their integrity check while they are read are never saved: the session is cancelled, and the delivery retries as any failure does. A redelivery that meets its own earlier file checks the app and the size first, and reads the bytes again for the QuickXorHash only if both match. Nothing is adopted when that read is refused.
  - **Scrive, the bound document**: the document streams into `setfile` inside the multipart body. Bytes that fail their integrity check part-way abort the request before its closing boundary, so Scrive never receives a file from them. No `start` and no ledger row follow. The draft document is left at Scrive, as on any failure after it is created.

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.14.67

### Patch Changes

- Updated dependencies [d52ad61]
- Updated dependencies [7d34c2c]
- Updated dependencies [1e7e16e]
- Updated dependencies [8bb7be5]
- Updated dependencies [2dfc19b]
- Updated dependencies [5279112]
- Updated dependencies [91a5ea1]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/kernel@0.161.0
  - @substrat-run/contracts@0.161.0

## 0.14.66

### Patch Changes

- 763957c: The buffered connector upload is held to a size bound before it is buffered (#2538):

  - **A buffered bound.** `CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES` (16 MiB) is the most a buffered connector upload may carry. It is lower than the stream route's 95 MiB on purpose: that one is a request-size limit, this one a memory limit, since a buffered file is resident several times over at once. The 95 MiB bound stays for streamed uploads.
  - **The multipart route.** `POST /internal/connector-attachment` refuses a `Content-Length` over 16 MiB plus a 16 KiB multipart envelope (`CONNECTOR_ATTACHMENT_MULTIPART_ENVELOPE_BYTES`) with a `413` before it buffers anything. A body with no `Content-Length`, or one that understates it, is cut off at the same count while it is read, and a file part over 16 MiB is refused once parsed. Until now the route read a body of any size into the worker's memory.
  - **The client.** `VerticalClient.connectorUploadAttachment` refuses a buffer over 16 MiB with a `413` and sends nothing.
  - **The sentences.** Each `413` says to use the streaming upload above 16 MiB. The body-level refusals name the request body, not the attachment (`connectorAttachmentBodyRefusal`); the file part and the client use `connectorAttachmentBufferedRefusal`; the stream route's sentence is unchanged.
  - **Connectors.** `connectorUploadBody` (kernel) hands a connector's bytes to an upload as the buffer up to the bound and as a sized stream above it. The Microsoft 365 file sync (files up to 50 MiB) and the Scrive sealed PDF use it, so a file over 16 MiB keeps landing by the streamed route.

  Rollout: on a deployment that predates the streamed route (#2498), a 16–95 MiB upload has no working path until the vertical is re-pushed: the client refuses a buffer that large, and the stream route answers 501 "redeploy". Until then the Microsoft 365 sync holds such a file without its bytes, reports it (`skipped` on the sync result, naming the item, and in its held state), carries on with the rest of the pass, and tries the file again when the drive next presents it. Any other upload failure still stops the pass and retries the page, as before.

  A multipart upload over 16 MiB, which the route accepted until now, is refused. Use a streamed body for a file that large.

- 53e9071: A sealed document too large to hold is no longer downloaded, and a reconcile no longer re-downloads it on every pass (#2552). The connector reads the response's `Content-Length` before the body and skips a file over `SCRIVE_MAX_DOWNLOAD_BYTES` (32 MiB, the most it holds in memory: one resident copy plus the upload path's own, about 64 MiB of a 128 MB isolate) without reading it. A response that declares no length is counted and cut off at that bound, and its body released (through the connection's `deadlineFetch` wrapper, #2518, the cut-off cancels the guarded stream and aborts the call, so the connection is freed whether or not a byte was read); a declared length within the bound sizes the one buffer the body is read into. The reconcile reports the file as skipped ("larger than this connector downloads") and remembers the decision on the dispatch row (`sealedHeld`), and the activity view shows the sealed copy as not stored.

  When a held file is looked at again: a callback or an explicit `reconcileScriveDispatch` clears the hold and tries again, as does a caller passing `honourHeld` once the provider's `mtime` differs. The passive sweep never looks at a held row, because every party is recorded and it skips such rows. A response without `mtime` stays held until a callback or an explicit reconcile. The marker goes when the file lands. Any other failure, including a download that times out, is not held and is retried on the next pass.

  Streaming the provider's download straight through to the upload, which would lift the bound toward the platform's 95 MiB streamed-upload ceiling, is a later step. `ScriveApi.getMainFile` takes an optional byte bound and throws `ScriveFileTooLargeError` above it; `ScriveMock` gains `mtime`, `touch`, `setSealedFile`, `sealedBytesServed` and `sealedCancelled` for tests.

- 9112dd6: A streamed connector response body now times out on idleness, not on total transfer time (#2518). A connection's `fetch` used to hold one `timeoutMs` deadline (default 30 s) over the whole exchange, so a streamed provider file had to arrive in full within it however fast its bytes were flowing, and a large file on a slow link could never land. Now `timeoutMs` bounds the call up to the response headers and any buffered read (`text()`, `json()`, `arrayBuffer()`), as before. Once the body is read as a stream (looking at `body`, or taking it and never reading, releases nothing) that deadline hands over to two limits: the stream errors when the provider sends no byte for `STREAM_IDLE_TIMEOUT_MS` (30 s; an empty chunk is not a byte, and a source that makes no progress, a thousand empty chunks in a row, errors the stream too), and 10 minutes after its first read (`STREAM_MAX_DURATION_MS`) however steadily it flows. A transfer that keeps flowing can outlast `timeoutMs`, but only if it finishes within `STREAM_MAX_DURATION_MS` (10 minutes); a stalled one (idle window or empty-read bound) or one still running at the cap errors with the same `TimeoutError`, the connection is released, and an upload reading it lands no object and no row.

  The kernel exports `deadlineFetch(fetch, timeoutMs, { idleMs, maxStreamMs })` and the two constants. Both hosts wrap the connection `fetch` in it, and take an optional `streamIdleTimeoutMs` so a test can use a short window. The Scrive, Fortnox, Planima and Microsoft 365 connectors use it for their own timed `fetch` in place of `AbortSignal.timeout`.

- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [361136b]
- Updated dependencies [581a697]
- Updated dependencies [dc3b911]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [26db572]
- Updated dependencies [5554dad]
- Updated dependencies [279f8e8]
- Updated dependencies [c304fbd]
- Updated dependencies [69868f3]
- Updated dependencies [5147141]
- Updated dependencies [a06e284]
- Updated dependencies [ee05879]
- Updated dependencies [9112dd6]
- Updated dependencies [78a0c96]
- Updated dependencies [09c081a]
- Updated dependencies [ecbed6e]
- Updated dependencies [d5f2f9a]
- Updated dependencies [bc36021]
- Updated dependencies [286f3b4]
- Updated dependencies [5f75359]
- Updated dependencies [bc629db]
  - @substrat-run/contracts@0.160.0
  - @substrat-run/kernel@0.160.0

## 0.14.65

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0

## 0.14.64

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0

## 0.14.63

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.14.62

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0

## 0.14.61

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0

## 0.14.60

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0

## 0.14.59

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.14.58

### Patch Changes

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.14.57

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.14.56

### Patch Changes

- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/kernel@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.14.55

### Patch Changes

- Updated dependencies [98f09fe]
- Updated dependencies [0292dc0]
- Updated dependencies [b190e40]
- Updated dependencies [eda31d1]
- Updated dependencies [af096c6]
- Updated dependencies [39ccfea]
- Updated dependencies [6f5f12b]
- Updated dependencies [754fc62]
- Updated dependencies [c7eb5fa]
- Updated dependencies [1df1b93]
- Updated dependencies [6c1e359]
- Updated dependencies [439efc1]
- Updated dependencies [e550dec]
- Updated dependencies [4574ab8]
- Updated dependencies [3025154]
- Updated dependencies [9ae6644]
- Updated dependencies [d6ba289]
- Updated dependencies [2e503da]
- Updated dependencies [3608db6]
- Updated dependencies [9ceb545]
  - @substrat-run/kernel@0.149.0
  - @substrat-run/contracts@0.149.0

## 0.14.54

### Patch Changes

- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [7f8c6bf]
- Updated dependencies [d175d87]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0
  - @substrat-run/kernel@0.148.0

## 0.14.53

### Patch Changes

- Updated dependencies [9926c53]
- Updated dependencies [8ff761c]
- Updated dependencies [cb957bc]
- Updated dependencies [cb957bc]
- Updated dependencies [4d14a81]
- Updated dependencies [5b1c20f]
- Updated dependencies [1ce756e]
- Updated dependencies [b854efd]
- Updated dependencies [23840a7]
- Updated dependencies [1ad1426]
- Updated dependencies [b4bb938]
- Updated dependencies [cb957bc]
  - @substrat-run/contracts@0.147.0
  - @substrat-run/kernel@0.147.0

## 0.14.52

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0

## 0.14.51

### Patch Changes

- Updated dependencies [e786ff0]
- Updated dependencies [f49cc49]
- Updated dependencies [6aaf822]
- Updated dependencies [bb4f18d]
- Updated dependencies [2c75a0d]
- Updated dependencies [48e9503]
- Updated dependencies [5554b23]
- Updated dependencies [3782c4c]
- Updated dependencies [fac4f0a]
  - @substrat-run/contracts@0.145.0
  - @substrat-run/kernel@0.145.0

## 0.14.50

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0

## 0.14.49

### Patch Changes

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0

## 0.14.48

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0

## 0.14.47

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0

## 0.14.46

### Patch Changes

- Updated dependencies [35dc72e]
- Updated dependencies [32df62b]
- Updated dependencies [6154fd9]
- Updated dependencies [6d49012]
- Updated dependencies [55e6241]
- Updated dependencies [13a2067]
- Updated dependencies [7b15101]
- Updated dependencies [72f8e92]
- Updated dependencies [100b47c]
- Updated dependencies [d42bb2b]
- Updated dependencies [e5bd928]
- Updated dependencies [b180d3e]
- Updated dependencies [07388df]
- Updated dependencies [ae80b0d]
- Updated dependencies [a1f40e5]
- Updated dependencies [0e3d406]
- Updated dependencies [fed1f3c]
- Updated dependencies [5405401]
- Updated dependencies [655141a]
- Updated dependencies [f1290ea]
- Updated dependencies [ced5130]
  - @substrat-run/kernel@0.140.0
  - @substrat-run/contracts@0.140.0

## 0.14.45

### Patch Changes

- Updated dependencies [d62f6fb]
- Updated dependencies [98492af]
- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [d55b4cd]
- Updated dependencies [48bf765]
  - @substrat-run/kernel@0.139.0
  - @substrat-run/contracts@0.139.0

## 0.14.44

### Patch Changes

- Updated dependencies [d5739ca]
- Updated dependencies [50ce5e0]
- Updated dependencies [59972cb]
- Updated dependencies [6476e71]
- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/kernel@0.138.0
  - @substrat-run/contracts@0.138.0

## 0.14.43

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0

## 0.14.42

### Patch Changes

- Updated dependencies [1af2d47]
- Updated dependencies [fb1f624]
- Updated dependencies [4fdad69]
- Updated dependencies [4964eb8]
- Updated dependencies [30c2cda]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/contracts@0.136.0

## 0.14.41

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0

## 0.14.40

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0

## 0.14.39

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.14.38

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0

## 0.14.37

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.14.36

### Patch Changes

- d827f61: A document sent for signing through Scrive is now titled with a name instead of `<templateKey> v<templateVersion>`. The signatory sees that title in the invitation and in Scrive.

  - `requestSignatures` accepts an optional `title` for the instance, such as a contract number. `protocol.signatures-requested` carries it as `title`, and when no title is given it carries the template's own title.
  - The Scrive connector uses that title for the document and for the attestation sheet it renders when no document is bound. If an event from an older engine has no title, the connector uses the template key. It no longer appends the template version.
  - The title is not part of the content hash.

- 20138d3: A dispatch made before Scrive party ids were stored is now pinned to its parties by position only when the parties' names bear that position out. Until now, the first poll pinned the ids whenever the party count and roles still lined up, and never read a name. Two parties that changed places at Scrive, or two parties renamed at once, were pinned to each other's requests, so each signature was recorded against the other party.

  Pinning now also requires one of two things: every signing party's name is still its dispatched label, or exactly one name differs, its label is on no other signing party, and its new name is not another party's label. Nothing is pinned when two dispatched parties share a label. The sender slot is not compared, because Scrive rewrites it to the account holder. When no ids are pinned, the position fallback now also refuses a party that shows no name, or whose name another signing party also shows. Every refusal is reported under "needs attention" instead of being recorded.

- 2ebcce8: The return path now attributes a Scrive signature by Scrive's own party id, which survives an edit made at Scrive. Before, it matched by list position with the party's name as a cross-check, so correcting a party's name or address at Scrive after sending made every later poll skip that party's signature without any report. The protocol instance stayed `pending_signature` while Scrive showed the document as signed.

  - A dispatch stores each party's `providerPartyId`, read from `start`'s response.
  - A dispatch made before this change gets its ids pinned by the first poll that finds the document still has the shape that was sent. Its stuck signatures are then recorded on that poll.
  - A signature that still cannot be attributed is no longer dropped. It is kept on the ledger row as `needsAttention` and returned from both the reconcile and the sweep. The connection's activity view flags the row as "needs attention" and shows the reason next to the party.
  - @substrat-run/contracts@0.130.1
  - @substrat-run/kernel@0.130.1

## 0.14.35

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.14.34

### Patch Changes

- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0

## 0.14.33

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.14.32

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.14.31

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.14.30

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.14.29

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0

## 0.14.28

### Patch Changes

- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0

## 0.14.27

### Patch Changes

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0

## 0.14.26

### Patch Changes

- a3216e6: Document why no connector records `Connection.expiresAt`: Scrive (OAuth1 personal access credentials), Fortnox (`client_credentials`, 1h access tokens) and Planima (a static token) have no refresh credential with a horizon, so "not reported" is the true answer. Comments and tests only; no behaviour change.
- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.14.25

### Patch Changes

- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.14.24

### Patch Changes

- 84b5fe2: Every connector call now becomes one data point, so connection health has a trend and not only a last line.

  `@substrat-run/kernel` adds `connector-calls.ts`: the `ConnectorCallRecorder` interface, a no-op default, and `analyticsEngineConnectorCallRecorder`, which writes one Analytics Engine point per call and counts the writes it drops. The record is keyed by OpenTelemetry semantic-convention names: `substrat.tenant.id`, `substrat.vertical` (the slug), `substrat.connection.provider`, `error.type`, `http.response.status_code` and `http.client.request.duration` (in seconds). `error.type` is absent on success and otherwise one of a closed enum (`4xx`, `5xx`, `other_status`, `timeout`, `network`, `_OTHER`), so no field can carry a credential, URL, body or error message. `CONNECTOR_CALL_DATA_POINT_LAYOUT` publishes which Analytics Engine position holds each name, and only grows. `recordConnectionUse` also accepts optional `durationMs`, `status` and `timedOut`, and `settleConnectionUse` builds that settlement from a response or a thrown error.

  `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take an optional `connectorCalls` recorder, which defaults to the no-op. Each host records a call where it settles the health line, using the identity on the connection row. The call to the recorder is fire-and-forget: it is never awaited, and a throw is swallowed. The connection's `fetch` now times each call.

  `@substrat-run/control-plane-api` adds `GET /connections/calls?hours=&provider=`, a staff and service read of calls and errors per provider, bucketed and sampling-weighted, for up to seven days. Tenant and builder credentials are refused, and the route answers 501 until `createCfObservabilityReader` is given a `connectorCallsDataset`.

  The Scrive, Fortnox and Planima connectors time the calls they make on their own connections, so those calls carry a duration too.

- Updated dependencies [bc6a6bb]
- Updated dependencies [bb10d6d]
- Updated dependencies [84b5fe2]
- Updated dependencies [929ec09]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/kernel@0.119.0
  - @substrat-run/contracts@0.119.0

## 0.14.23

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.14.22

### Patch Changes

- Updated dependencies [6504a99]
- Updated dependencies [aabc227]
- Updated dependencies [fb37a3e]
- Updated dependencies [44299a1]
- Updated dependencies [4ef164c]
- Updated dependencies [d7eb089]
- Updated dependencies [269fa7a]
- Updated dependencies [105a4c3]
- Updated dependencies [a8c2c64]
- Updated dependencies [02c181a]
- Updated dependencies [2fa5147]
- Updated dependencies [1f223f5]
  - @substrat-run/contracts@0.117.0
  - @substrat-run/kernel@0.117.0

## 0.14.21

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0

## 0.14.20

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0

## 0.14.19

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0

## 0.14.18

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0

## 0.14.17

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0

## 0.14.16

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.14.15

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.14.14

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0

## 0.14.13

### Patch Changes

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

## 0.14.12

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.14.11

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.14.10

### Patch Changes

- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.14.9

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.14.8

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0

## 0.14.7

### Patch Changes

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0

## 0.14.6

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0

## 0.14.5

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.14.4

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0

## 0.14.3

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0

## 0.14.2

### Patch Changes

- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0

## 0.14.1

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0

## 0.14.0

### Minor Changes

- b5e5dcb: The Scrive connector's `baseUrl` is now **required**, with no default.

  It used to fall back to the testbed. That default is right for a developer and wrong for a
  deployment: a production credential sent to the testbed comes back 401, indistinguishable from
  a mistyped key — which is how production called the testbed for weeks. A deployment now names
  its environment in the type system rather than in a comment, and `SCRIVE_TESTBED` /
  `SCRIVE_PRODUCTION` are still exported to name it with.

  A host that registers the connector only so it knows which events are connector deliveries —
  a CP-less vertical, whose dispatching happens on the control plane — calls the new
  `declareScriveConnector(host)` instead of `registerScriveConnector(host, {})`. With no default
  left, "no provider base" is a statement about that host, not an omission.

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.13.10

### Patch Changes

- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0

## 0.13.9

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0

## 0.13.8

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.13.7

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0
  - @substrat-run/kernel@0.91.0

## 0.13.6

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0
  - @substrat-run/kernel@0.90.0

## 0.13.5

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0
  - @substrat-run/kernel@0.89.0

## 0.13.4

### Patch Changes

- Updated dependencies [e401927]
- Updated dependencies [04c61c1]
- Updated dependencies [d4c66ac]
- Updated dependencies [cabd449]
- Updated dependencies [6d71731]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0
  - @substrat-run/kernel@0.88.0

## 0.13.3

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0
  - @substrat-run/kernel@0.87.0

## 0.13.2

### Patch Changes

- @substrat-run/contracts@0.86.0
- @substrat-run/kernel@0.86.0

## 0.13.1

### Patch Changes

- @substrat-run/contracts@0.85.0
- @substrat-run/kernel@0.85.0

## 0.13.0

### Minor Changes

- fabe51d: The Scrive account holder is the sender, never silently a signatory (#852).

  **Scrive binds the author party to the API account holder and silently overwrites the `name` and
  `email` the caller sends on it.** Measured against `api-testbed.scrive.com`, not inferred: a party
  sent as `Not The Account Holder <someone.else@example.com>` with `is_author: true` comes back
  carrying the account's own name and address, with no error. Sending no author party does not avoid
  it — Scrive claims party #1 and overwrites that instead. None of this is in Scrive's documentation,
  which describes `is_author` as read-only and says nothing about identity substitution.

  This connector mapped `signatureKind: 'primary'` → `is_author: true`, so that substitution decided
  who signs for the sender's organisation. Two things followed, both of which reached production:

  - **The wrong person signed.** Egeryds issued an avtal naming one signatory and a different
    person — the Scrive account owner — was invited to sign it. No amount of contact-field plumbing
    could move it, because the address was being discarded at the provider.
  - **That signature could never be recorded.** `reconcileScriveSignatures` refuses to attribute
    when the provider's party name disagrees with the dispatched label — a fail-closed guard doing
    its job — and a substituted name never agrees. The document could not complete.

  ## The change

  The account is sent as a **non-signing author** (`is_author: true`, `is_signatory: false` →
  `signatory_role: "viewer"`), which is what it actually is: the sender. Every party the vertical
  names is an ordinary signatory that keeps its own identity. A named signatory whose address
  happens to equal the account holder's stays a separate signing party rather than folding into the
  author — verified live, because that is the case the design turns on.

  `ScriveDispatchState.senderParty` records that a sender party was sent, because the reconcile
  matches the Nth signatory to provider party N+1. State written before this change has no
  `senderParty`, reads an offset of 0, and reconciles exactly as it did before — so a dispatch
  already in flight is unaffected.

  ## Breaking: every party now needs an address

  The issuing party used to be exempt, on the reasoning that an author is reached as the account
  rather than invited. That exemption is gone with the author, so the rule is the simple one: every
  party signs, so every party must be reachable by email or mobile. A dispatch that cannot invite
  someone is **refused before egress, naming the party** — where Scrive's own answer is `409
Invitation delivery for participant #2 requires valid email field`, a positional index into a list
  the vertical never saw, which cost a production afternoon to read (#841).

  Callers that relied on the exemption must now supply a contact for the issuing party. Meridian
  does: the employer signs its own employment contracts, so the issuing HR user is looked up in the
  employee directory and refused by name when they have no address — and Hedda is seeded as an
  employee in both scopes she administers, because a scope is its own world.

  This also closes README caveat 2's "starts, reports itself sent, delivers to nobody" row, which
  that caveat had asked for as the carrier's companion invariant.

  ## The mock now models the provider

  `ScriveMock` substituted nothing, so every test agreed with a connector that was wrong in
  production — the exact failure mode the README warns about ("the mock _is_ our reading"). It now
  stamps the account holder onto the author party, and closes a document when every **signatory**
  has signed rather than every party, since a viewer never signs.

  **Permission diff:** none. **Migration diff:** none.

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0

## 0.12.0

### Minor Changes

- ca3377d: A connection's grants become readable, and a connector's per-dispatch read stops being a standing one.

  Every other authority in this model is inspectable from where a vertical sits: the permission
  surface is diffed at promote, role tuples are readable from the scope, entitlements and identity
  links are projected and read back locally. A connection's grants were the exception — write-only
  from the deployment, readable only with staff access to the control plane — and they are the
  authority behind the one actor that is not a person.

  That blind spot has a cost on the record. `protocol:attach` was missing from a live Scrive
  connection for months, failing the sealed-copy landing into a `skipped` reason nobody reads, on
  a path whose whole purpose is to bring a legal signature home. It was found by a human reading a
  diff on an unrelated PR (#716). There was no read that could have surfaced it and no alarm that
  would have.

  ## The read

  `ScopeHost.connectionGrantsInScope(tenantId, scopeId)` answers from the scope's **own delivered
  tuples** — the rows the permission checker itself walks — so what it returns is what would
  actually be enforced there, including a scope whose delivery is behind the directory. The
  directory's view is a different fact and stays on `HostAdmin`. `conn.grants()` narrows it to one
  connection inside a dispatch, so a connector can assert its preconditions at the top of a
  delivery instead of meeting a missing grant as a refusal several calls later.

  Both tuple stores are read, and getting that wrong was the near-miss. A scope check consults
  tenant-level tuples too (rule-2 inheritance), and the two adapters split them differently: the
  pure adapter keeps tenant-wide grants in the directory, while a Cloudflare scope holds _projected_
  tenant tuples in its DO and _live_ ones in the control plane. Reading only the scope's own table
  reports a tenant-wide grant absent while it is being enforced — a read-back that disagrees with
  the checker is worse than none, because it is the read an operator would believe. The contract
  suite pins the agreement against real evaluation via the probe operation, not against the rows
  the query happened to select.

  ## The per-dispatch capability (#726 remedy B)

  The check site is entity-aware and the grant site is not. `attachments.open` asks
  `ctx.check(gate.read, { entityType, entityId })`; `connectionGrant.node` is `{ tenantId, scopeId }`
  with no entity leg, so a connection could only ever hold a permission scope-wide. The narrow
  question was being answered by the one model that could not answer it narrowly.

  And the read a signing connector makes is per-dispatch by nature. The event names one
  `documentAttachmentId`; `bindDocument` already refuses to bind an attachment owned by anything
  but the instance being signed; `openAttachment` takes an id rather than a search. So the
  authority becomes the delivery:

  > A connector dispatch may open attachments owned by the entity the delivered event names.

  Nothing new had to be invented to carry it — both facts were already kernel-stamped, and both
  adapters already tracked the delivery as ambient dispatch state (`causedBy`). The entity is
  **derived, never asserted by the caller**: what crosses the hosted `/internal` seam is an event
  id the serving deployment resolves against its own outbox. The platform runs the connector and
  can name any delivery; it cannot name an entity.

  There is no fallback to the permission check, on either a mismatch or an unresolvable id.
  "We could not resolve the delivery, so check the grant instead" is how a narrowing becomes a
  no-op — and a grant would re-widen exactly what this narrows, since `protocol:read` is not a
  keyhole: it also gates `protocol/get`, `list-templates` and `list-for-entity`, none of which a
  connector sending one named document reaches.

  `protocol:read` accordingly leaves the dashboard's Scrive catalog. There is no grant to hold, so
  there is none to miss.

  ## The declaration, and the gate that makes it load-bearing

  Three lists described one fact and nothing checked that they agreed: the connector declared what
  it needed in prose, the dashboard's catalog hardcoded what it would grant, and a vertical passed
  a third list with its own upsert. They did disagree — the catalog still read
  `['protocol:record-signature', 'protocol:attach']` after connector-scrive 0.9.0 shipped needing
  more, so no tenant connecting through the dashboard could be granted what the connector
  required, and that surfaced as an avtal failing to reach Scrive (#841).

  `SCRIVE_CONNECTION_GRANTS` puts the requirement where the knowledge is. `pnpm
lint:connector-grants` (new CI step) fails when no dashboard door can carry one. Standing grants
  only, deliberately: per-dispatch reads are authorized by the delivery now, so they belong in
  neither list; what remains is the return path, which runs top-level with no delivered event
  behind it. It checks a floor rather than an equality, so tightening a connector's needs never
  reds the repo on a stale extra.

  ## What did NOT get built, and why

  No grant-only write route — a button adding a missing grant without re-submitting a working
  credential. It is declined and recorded in `connections.md` §3.5.2: it would hand-patch drift a
  declaration should prevent, put the repair in a console nobody diffs, and ask a tenant to decide
  something that is the vertical's requirement rather than their choice. §3.5.1's law then holds by
  construction — there is no act to launder if there is no act.

  What replaces it is **not in this change**, and the doc says so rather than implying otherwise.
  The right repair is reconcile-to-target — compute the grant set from the declaration, then grant
  and revoke directory rows to match, exactly as `setEntitlementsHandler` already does for a managed
  tenant's entitlements — after which a missing grant is fixed by a push. Today the reconcile only
  delivers grants that ALREADY exist as directory rows (`listConnectionGrants`); it creates none. So
  an existing connection missing a standing grant is now _visible_ and still repairable only through
  the credential upsert. Closed here: the per-dispatch read needs no grant at all, a NEW connection
  gets what the connector declares, and a declaration no door can carry is a red.

  ## Three tests changed behaviour rather than breaking

  That change is the substance, so each was rewritten to pin the new rule from both sides rather
  than deleted:

  - The connector sends the bound document **holding no read grant at all** — and refuses an
    attachment the delivery does not name **while holding the key**.
  - The invariant those tests were really protecting — send NOTHING rather than the wrong paper —
    moves onto the failure that can still happen: a binding whose bytes are gone still
    dead-letters rather than substituting the attestation sheet.
  - The `/internal` seam test now asserts the delivery is carried through, because a dropped
    `eventId` would silently fall back to the grant check — which looks like it works, right up
    until the grant is the one that was removed.

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0
  - @substrat-run/kernel@0.83.0

## 0.11.9

### Patch Changes

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
  - @substrat-run/contracts@0.82.0
  - @substrat-run/kernel@0.82.0

## 0.11.8

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0

## 0.11.7

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.11.6

### Patch Changes

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/kernel@0.79.0

## 0.11.5

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0
  - @substrat-run/kernel@0.78.0

## 0.11.4

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0
  - @substrat-run/kernel@0.77.0

## 0.11.3

### Patch Changes

- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0

## 0.11.2

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/contracts@0.75.0

## 0.11.1

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0
  - @substrat-run/kernel@0.74.0

## 0.11.0

### Minor Changes

- 3b8533d: **zod is now a peer dependency.** Install it alongside these packages:

  ```sh
  npm install zod@^4.4.0
  ```

  Every package here hands out zod schemas that a consumer parses with, composes
  into their own, and that `mountOperations` reads `_zod.def` off to find pinned
  literals. Two copies of zod in one tree means an object made by one is not
  recognised by the other, and the symptom — `expected a Zod schema` — points
  nowhere near the cause. A peer dependency says _use the consumer's copy_.

  The declared range is `^4.4.0` rather than the exact version this repo builds
  against: a peer range should state what the code supports, and pinning it to
  `^4.4.3` would refuse a consumer on 4.4.0 for no reason.

  **A defect this found.** `@substrat-run/contract-tests` shipped **130
  `import("zod")` references in its published `.d.ts` while declaring zod
  nowhere.** It resolved only because contracts had zod as a regular dependency,
  which hoisted a copy into view — not a dependency, a coincidence. It now declares
  it. Two more of the same class turned up when the tree shifted: packages using
  `setTimeout`/`atob`/`btoa` — globals absent from `lib: ES2023` — compiling on an
  ambient `@types/node` nobody had declared.

  That is the general rule now enforced by `pnpm lint:deps`
  (`tools/declared-deps.mjs`) in CI: **every module a package references, in its
  source or its emitted `.d.ts`, must be one it declared.** The `.d.ts` half is the
  sharp one — TypeScript writes the original specifier into declarations however
  the source imported it, so re-exporting `z` through contracts still emits
  `import("zod")` into a dependent's types.

  **Why a lint rather than pnpm's own enforcement**, measured rather than assumed:
  `autoInstallPeers` (pnpm's default) turns a peer conflict into a silent second
  copy — with contracts peer-requiring `^4.4.3` and a consumer declaring `^3.23.0`,
  pnpm reported nothing, and `zod` did not appear once in the peer report even
  under `--strict-peer-dependencies`. And pnpm's peer checking does not reach
  `workspace:` links at all. Full reasoning in `docs/architecture/dependency-policy.md`.

  Internally, shared versions now come from a pnpm `catalog:` so one version is a
  single edit. The `pnpm` settings block moved from `package.json` to
  `pnpm-workspace.yaml`, which is where pnpm 10 reads it — it had been ignored,
  with `overrides` surviving only because they were baked into the lockfile.

  Closes #742.

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0
  - @substrat-run/kernel@0.73.0

## 0.10.0

### Minor Changes

- 9208b4e: A signature request can carry **how a party is reached** — sealed to the
  connector, never readable in the spine (#687 item 1,
  `docs/architecture/signature-contact-carrier.md`).

  Every external signature this platform has ever sent has failed. The reason was
  not the auth level and never was: `connector-scrive` mapped each party to a role
  label — "Beställare" — and no address, so Scrive answered
  `invalid_invitation_delivery_info` and a document started with nobody to deliver
  it to. `ScriveParty.email` was declared, wired into the provider's `fields`
  array, and filled by nothing. This is its producer.

  **Why it took a design.** The obvious carrier — put the address on the event —
  is unavailable: `protocol.signatures-requested` lands in `_substrat_outbox` and
  `_substrat_platform_requests`, kernel rows a vertical may neither write nor
  erase, so anything a hosted vertical emits in plaintext stays plaintext in copies
  it cannot reach. The next obvious one — seal it under the per-subject keys — is
  impossible rather than merely awkward: those keys live in the directory, and a
  sandbox-clean vertical is architecturally on the far side of that boundary
  (§2 of the design derives it). And reading the contact back at egress deadlocks,
  because a connector runs _inside_ the scope's dispatch and re-entering the scope
  actor wedges it.

  What works is the gap in the middle: a scope may never hold a _secret_ key, and
  nothing says that about a _public_ one.

  - **`sealTo` / `openSealed` in the kernel** — the asymmetric sibling of
    `SecretBox`: ECDH P-256 → AES-256-GCM, a fresh ephemeral keypair per seal, and
    an envelope that is a `SealedSecret` so it carries `keyId`. A cell that cannot
    name its key can only ever have one, and every ciphertext already written
    becomes ambiguous the day a second exists. Rotation is deferred; the envelope
    that permits it is not.
  - **A keypair per connection.** The private half is sealed under the host
    `SecretBox` beside the credential and stored **keyId-indexed from day one**,
    even holding one member — widening a column into a set later is a migration
    against live connections. Minted on first ask, so a connection older than this
    feature acquires one by being asked rather than by being reconnected.
  - **The public half is projected into the scope**, on the channel that already
    carries entitlements, identity links and connection grants — not
    `configureInstance`, because a key in the config bag becomes a key in a
    settings form.
  - **`ctx.sealToConnection(provider, plaintext)`** — awaited _before_ `ctx.emit`,
    so `emit` stays synchronous and D-28 is untouched. **Fails closed and legibly**
    when no key has reached the scope: emitting a request with its addresses
    silently dropped is the invisible failure this exists to end.
  - **`conn.unseal(cell)`** at egress, on the connection for the same reason
    `fetch` and `openAttachment` are — key material never crosses into connector
    code.

  `engine-protocol` gains `partyContact { email?, mobile? }` on
  `signatureRequestParty` and migration `0005-party-contact`, which stores **only
  the ciphertext**. There is no plaintext column to clear later and no erasure
  story to write: the address is unreadable to the spine, to its backups and to
  `sealDump`'s output, because the key that opens it is in the directory.
  `piiClass` therefore stays `'none'` — see the migration's own note for why
  `'pseudonymous'` would be actively wrong rather than more honest.

  **No `personalNumber` field, and its absence is the decision.** #687 measured the
  premise and it is false: what a provider validates is that a BankID party _has_
  the field, not that it holds a value. An optional PII field on an engine surface
  is a carrier that exists.

  Two invariants ship with the carrier, both in `requestSignatures`, both refusing
  before anything freezes:

  - **A party that will be invited must be reachable.** Otherwise the provider
    refuses after the instance has already frozen, leaving an avtal that looks sent
    for signature and is not.
  - **A set with no counterparty is refused.** "The declared primary, else the
    FIRST" is a total function, so a one-party request never failed here — it
    failed at the provider, where that party had been made the _author_, and an
    author is never invited. In production that party was the customer.

  Verified against the Scrive **testbed**, not only the mock: a party carrying an
  address no longer draws `invalid_invitation_delivery_info` at either auth level,
  and a document with one starts and reaches `pending`. The connector tolerates an
  absent contact in both skew directions — an older engine sends none, an older
  connector strips the field — so neither combination is worse than today, which is
  that nothing works.

### Patch Changes

- Updated dependencies [f869541]
- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/kernel@0.72.0
  - @substrat-run/contracts@0.72.0

## 0.9.3

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
  - @substrat-run/kernel@0.71.0

## 0.9.2

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0
  - @substrat-run/kernel@0.70.0

## 0.9.1

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0
  - @substrat-run/kernel@0.69.0

## 0.9.0

### Minor Changes

- 4eb532b: The signatory is sent the contract, not an attestation sheet (#711).

  `connector-scrive`'s `create` rendered its own document unconditionally: one page
  naming the template, the parties and the content hash. Honest paper for a
  hash-attestation model, and the wrong paper for a contract — what landed in a
  counterparty's inbox was a list of identifiers, and they were asked to sign it
  with BankID. There was no way for a caller to supply the real one.

  **The seam.** A vertical uploads its rendered document onto the protocol instance
  and names it when binding; the freeze event carries the id; the connector opens it
  and sends those bytes:

  ```ts
  const doc = await attachments.upload({ entity: { entityType: 'protocol', entityId }, … });
  await scope.invoke('protocol/bind-document', { instanceId, contentRef, contentHash,
                                                 documentAttachmentId: doc.id });
  ```

  Bind nothing and today's sheet goes out unchanged, byte for byte — a vertical that
  renders nothing keeps working with no change.

  **By id, never by search.** The return path lands the sealed _signed_ copy on the
  same instance, so a connector that picked "the document on this instance" could
  mail a counterparty their own signed contract to sign again. Naming an id makes
  that unrepresentable rather than merely unlikely, and removes the only real design
  question the issue raised.

  **What the platform was actually missing.** The attachment store has existed since
  #473 and this connector already wrote through it on the return path — but the
  outbound leg needed a read that did not exist, in two different ways:

  - on `adapter-sqlite` a connector runs INSIDE the scope's actor task
    (`dispatchExecutors` is called from within `enqueue`), and every verb of the
    ordinary attachment surface re-enqueues on that actor — so reading from a
    dispatch wedged the scope, silently, forever. `dispatchConnector` does _not_
    enqueue, so a naive implementation works on the routed path and hangs under
    `invoke`/`drainDue`. Pinned in `adapter-sqlite/test/connector-reads.test.ts`.

    The adapter is therefore _told_ which case it is in rather than assuming the
    worse one. Building the read reentrant everywhere would work, and would quietly
    drop the platform-dispatch path out of K-6 serialization: a read on the same
    SQLite connection while another task holds a transaction open sees that task's
    uncommitted rows. There is a test in which the actor is deliberately busy and
    the read must wait for it — that wait is the serialization, made visible.

  - on the hosted Cloudflare path only `upload` crossed the `/internal` connector
    seam, so the control plane held the credential while the vertical held the bytes.

  New in the kernel: **`ScopedConnectorConnection`** — what `ctx.connection(provider)`
  returns inside a dispatch — with **`openAttachment(id)`**: reads only, by id only,
  gated by the target's `readPermission` against that connection's own grants.

  It hangs off the connection rather than the context deliberately, and the first cut
  of this change got it wrong in a way worth recording. Authorizing the read against
  an ambient "the provider this connector is registered under" is a _second name_ for
  the credential the handler already holds, and two names for one fact is how they come
  to disagree: `registerScriveConnector({ id: 'scrive-eu' })` opens its credential as
  `'scrive'` and would have read as `'scrive-eu'` — the egress half kept working while
  every contract's document half failed with `no live 'scrive-eu' connection`. Handing
  the door to whoever holds the credential makes that unrepresentable, and removes the
  ambient-provider plumbing (and a `dispatchConnector` option) entirely. A connection
  reopened _outside_ a dispatch — a credential probe, a poll driver — has no scope to
  read from and stays a plain `ConnectorConnection`, so the type says which is which
  instead of handing out a method that would have to throw.

  `ConnectorDelegation` gains `openAttachment`, backed by
  `GET /internal/connector-attachment/:id` (raw bytes, record in a header — a contract
  is megabytes and base64 in JSON would inflate it for nothing).

  `engine-protocol` gains migration `0004-bound-document` and an optional
  `documentAttachmentId` on `bindDocument`, carried additively onto
  `protocol.content-bound` (with the kernel's own `sha256`), `protocol.signatures-requested`
  and `protocol.signed`. `bindDocument` refuses an attachment that is not on the
  instance being bound — the reconciliation belongs where the document and the hash
  are first named together.

  **Permission diff.** A connection now needs `protocol:read` to send the vertical's
  document. Meridian's `connectScrive` grants it, and also `protocol:attach`, which
  was missing — the sealed-copy landing has been failing there and reporting itself
  as a `skipped` reason rather than an error, so nobody was told.

  **Not a silent fallback.** A named-but-unreadable document is a hard failure. Once
  a vertical has said which bytes its signatory must see, substituting other paper is
  quieter than a refusal and worse, because a document still goes out and someone
  still signs it. The dispatch dead-letters; the ledger row is written only after
  `start`, so the retry after the fix sends the right document.

  `engine-test-kit` gains an opt-in `attachments` option — an engine's declared
  `attachmentTargets` could not be exercised there at all before, because the
  harness's scope had no vertical and so no blob store.

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
- Updated dependencies [4eb532b]
  - @substrat-run/contracts@0.68.0
  - @substrat-run/kernel@0.68.0

## 0.8.2

### Patch Changes

- c8f665c: docs: the document store caveat 4 says is missing has shipped — and this connector uses it

  README caveat 4 stated that rendering the real avtal "needs a document store that does not exist
  yet (`attachmentTargets` is declared in the manifest contract and implemented nowhere)". Both
  halves are false. `attachmentTargets` is implemented in `adapter-sqlite` and `adapter-cloudflare`
  — bytes to the per-tenant blob store, metadata in `_substrat_attachments`, permission-gated per
  declared entity type with a spine event in the same transaction (#473) — and
  `reconcileScriveDispatch` in this package has been landing the sealed signed PDF through it since
  #476 step 2.

  So a caveat meant to record a platform gap was telling readers to wait for something they could
  already use, two functions away from code that uses it. The remaining gap is narrower and belongs
  to this connector: `create` calls `renderPdf` unconditionally and has no way to be handed the
  vertical's rendered document. Raised as R4 on #687.

  Docs and one stale source comment only — no behaviour change.

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
- Updated dependencies [ee95fd6]
  - @substrat-run/contracts@0.67.0
  - @substrat-run/kernel@0.67.0

## 0.8.1

### Patch Changes

- 2d0a2d0: `ScriveMock` applied the delivery rule to the author, which the real Scrive does not — correcting
  what `0.8.0` claimed about what can start

  `0.8.0` said _"no party carries an address, so the real Scrive refuses every document this
  connector builds"_. Not accurate, and the inaccurate half is the dangerous one. Production started
  a document — Scrive `9222115557586247373`, from the Egeryds scope — and the connector's own ledger
  proves it: `create` has exactly one `putConnectorState` and it sits after `await api.start()`, so a
  ledger row means `start` returned 2xx.

  The error text says which participant it means: _"Invitation delivery for **participant #2**
  requires valid email field."_ Participant #1 is the author, and Scrive never invites the author —
  it is the sending account. So the missing carrier (#687 item 1) splits in two, and only one half is
  loud:

  | party set                     | outcome                                                                              |
  | ----------------------------- | ------------------------------------------------------------------------------------ |
  | a real counterparty to invite | refused at `start` — visible, retried, journalled                                    |
  | only the author               | **starts, journals a document id, reports `sent for signature`, delivers to nobody** |

  The second row is reachable without anyone choosing it. `requestSignatures` resolves the issuing
  party unconditionally — the declared one, else the **first** — so a caller naming only `counter`
  parties has one of them silently made the issuer, and this connector maps `primary` to
  `is_author`. That is how production got there.

  `ScriveMock.strictDelivery` now exempts the author, because the rule it was applying to every party
  refused the one case that must not be refused and hid the case that actually hurts. Both rows are
  asserted in `test/dispatch.test.ts`: the refusal names participant #2, and the control case asserts
  today's silent start — so closing it is a deliberate edit rather than a test that quietly goes
  green. A `contact` field alone will not close it: an author is uninvitable whatever address it
  carries, so #687 item 1 needs the companion invariant that no document goes out with nobody to
  deliver to.

  No behaviour change in the connector itself; the mock, the README caveat, and the tests are what
  move.

- Updated dependencies [954668b]
  - @substrat-run/kernel@0.66.0
  - @substrat-run/contracts@0.66.0

## 0.8.0

### Minor Changes

- edd764c: `authLevel: 'strong'` dispatches instead of being refused: Scrive's BankID auth-to-sign wants the
  `personal_number` **field**, not a value

  `0.7.0` refused `strong` before egress, reasoning that Scrive requires a personnummer on the party
  and Substrat may carry none (design rule B6). Probed against the testbed (#687): a party carrying
  `personal_number: ''` draws exactly the same `start` errors as one carrying a real personnummer,
  and a party carrying no such field draws `invalid_authentication_to_sign_info` on top of them. So
  `ScriveApi.update` now sends an empty `personal_number` for every `se_bankid` party — the signatory
  completes it during the BankID ceremony — and `scriveAuthMethod` maps `strong` straight through.
  No PII carrier is needed for the auth level.

  Also: a refused `start` reports several reasons at once, and `asJson` surfaced only the first, so
  fixing one problem revealed the next one delivery at a time. All of `error_details.explanations` is
  now joined into the message an operator reads through the delivery-attempt history (#618).

  `ScriveMock` learned the `start` rules the testbed enforces — a `se_bankid` party with no
  `personal_number` field is refused with Scrive's own error envelope — and gained
  `strictDelivery`, which adds the rule the connector still cannot satisfy: **no party carries an
  address**, so every document it builds is refused with `invalid_invitation_delivery_info`, at
  `basic` as much as at `strong`. That is #687 item 1 and this release does not fix it; it is
  asserted in `test/dispatch.test.ts` so it fails loudly when a contact carrier lands.

  `test/live.test.ts` now covers `start` — the call the suite never made, and the only place the
  production 409 ever lived.

## 0.7.1

### Patch Changes

- Updated dependencies [daae585]
  - @substrat-run/contracts@0.65.0
  - @substrat-run/kernel@0.65.0

## 0.7.0

### Minor Changes

- 181e69b: fix: the signature request chooses how a party authenticates — `se_bankid` is no longer hardcoded

  Every document `connector-scrive` had ever sent was refused by Scrive:

  ```
  scrive start failed: HTTP 409
  Authentication to sign for participant #1 requires valid personal number field.
  ```

  The connector picked the authentication method from the party's `kind` — `se_bankid` for any
  external signatory — and Scrive's BankID auth-to-sign will not start without a `personal_number`
  on the party. Substrat deliberately supplies none: a party's `ref` is an opaque `DataSubjectId`
  because design rule B6 says a personnummer never reaches the kernel, the events or the audit
  trail. So the connector demanded something the caller could neither see nor satisfy, and a
  production tenant lost a fortnight of contracts to it.

  - **`signatureRequestParty.authLevel`** — `basic` (the provider establishes control of a contact
    address) or `strong` (a national eID), defaulting to `basic`. Deliberately _not_ the provider's
    vocabulary: `se_bankid` is Scrive's word and belongs in the connector that speaks to Scrive,
    or an engine serving several providers would be handing verticals one provider's enum. Stored
    nullable (migration `0003-party-auth-level`) so rows written earlier read as the default, and
    resolved onto `protocol.signatures-requested` so no consumer re-derives it.
  - **`ScriveConnectorOptions.defaultAuthMethod`** — what `basic` means for this connection,
    `'standard'` by default. That default is the fix. A deployment that supplies personal numbers
    by other means can set `'se_bankid'` and keep the old behaviour deliberately.
  - **`strong` is refused before any egress**, with a sentence naming why it cannot be satisfied,
    instead of being sent for Scrive to answer with a bare `409` that reached nobody. The
    resolution happens _before_ `documents/new`, so a refusal leaves no orphan draft at the
    provider — the earlier draft of this fix threw while building the `update` body, and a
    retrying delivery would have littered one document per attempt.

  Callers need no change: a party that says nothing gets `basic`, which is what `standard` already
  meant for principals. **What this does not do** is carry a party's contact detail (ask 1 of the
  issue) — that needs a lawful carrier for direct PII from module code to a connector, which does
  not exist and is tracked separately. Until it does, `strong` is reachable only by a deployment
  supplying personal numbers by other means.

### Patch Changes

- 6ac51d1: docs: every package has a README, and the one on npm stops lying about the initializer

  `create-substrat`'s published README said "The initializer is not released yet. This package
  prints a pointer to the docs and exits. It does not scaffold anything." That has been false
  since the template landed — `index.js` copies the full template tree and generates
  `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` and a project README. The
  text on npm was telling readers the entry point to Substrat doesn't work. It also instructed
  `pnpm add … zod`, contradicting the rule the same package's generated `package.json` comment
  states — Zod schemas don't compose across copies, so `z` comes from `@substrat-run/contracts`
  and zod is never installed directly.

  - **Every package now has a README**, including the three that were public on npm without one
    (`vertical-auth`, `oidc-rp`, `psl`) and the monorepo-internal `engine-test-kit` and `ui`.
  - **Every README links substrat.net** — `boundary-lint`, `vertical-host`, `engine-invites` and
    `connector-scrive` each gained the documentation pointer in the shape its README already
    used.
  - **The docs site covers the package list**: new `/reference/vertical-auth`, `/reference/psl`
    and `/reference/create-substrat` pages, all three in the sidebar.

  README-only for the packages listed here; a patch is what carries the corrected text to npm.
  `vertical-host`'s README changed too but is deliberately not bumped — it is in the `fixed`
  group, and a documentation link is not worth a seven-package lockstep release. It ships with
  that group's next version.

- Updated dependencies [c19e371]
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0

## 0.6.1

### Patch Changes

- Updated dependencies [5e71e1c]
  - @substrat-run/kernel@0.63.0
  - @substrat-run/contracts@0.63.0

## 0.6.0

### Minor Changes

- 39807d7: feat: connecting an integration means verified, not stored — and every probe names the provider environment it asked

  **The write path was still claiming more than it knew.** Upserting a credential wrote the row and
  reported success; the console said "Connected", which was a statement about our own database. The
  first evidence the provider disagreed arrived on the next dispatch or sweep — after a signature
  request had already failed.

  The relay now checks the candidate credential with the provider _before_ any write:

  - **Refused** (the provider answers 401/403) → `422`, and nothing is stored. The order is the
    whole point on a rotation: writing first would replace a working credential with a broken one.
    The provider's own message rides the response, so the connect dialog keeps what was typed and
    says what is wrong instead of "couldn't save".
  - **Unreachable** (timeout, 5xx, DNS) → stored, reported unverified. Deliberately _not_ a refusal:
    rejecting during a provider outage would make it look like every tenant's keys had gone bad, and
    would block the rotation someone is attempting because things are broken. `ConnectionProbe.refused`
    is what separates a provider speaking about the credential from a provider that did not answer.
  - **Accepted** → stored, and the successful pre-flight is recorded as health, so a just-verified
    connection reads "last used just now" rather than "connected, not used yet" — the same empty
    claim in different words.

  Both write paths get the gate: the dashboard's connect and a vertical's own admin screen through
  `/internal/connections/upsert`. A provider with no candidate probe registered behaves exactly as
  before — the check is available, never assumed.

  `probeScriveSecret` tests a secret that is not stored yet (no connection opened, no health written
  against the live one), and `ScriveApiError` carries the HTTP status so a 401 is _classified_ rather
  than inferred from a message string.

  **Every probe also names the environment it asked.** A production credential sent to Scrive's
  testbed returns 401 — byte-for-byte what a mistyped key returns — so a verify result that does not
  say which Scrive it called sends an operator to check the wrong thing. It is now the first fact on
  both the success and the failure answer: `production (scrive.com)`, `testbed (api-testbed.scrive.com)`,
  or the bare host.

### Patch Changes

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0
  - @substrat-run/kernel@0.62.0

## 0.5.0

### Minor Changes

- ee491fc: feat: the Integrations detail actually tells you something — which credential is loaded, and the provider's own archive (not just what we sent)

  Three gaps left by #605's first pass, all found by using the screen:

  **"Manage" opened an empty form.** On the account-level Integrations page, a connected provider's
  primary button still went to the connect dialog with four blank fields — which reads as "your
  credentials are gone". It now opens the detail; rotating is one click further in, where replacing
  a credential belongs.

  **Nothing showed which credential was loaded.** The store's write-only rule is right, but with no
  view at all "connected" and "connected with a mistyped token" looked identical, and the only
  repair on offer was to paste all four fields again blind. `GET /tenants/:t/connections/:id/credential`
  now answers a reduced view, produced by the connector — the only party that knows which of its
  fields are identifiers (Scrive's own UI calls two of the four "credentials identifier") and which
  are secrets. Identifiers come back whole; secrets come back as a bullet run plus their last four
  characters, and anything shorter than eight characters is masked entirely rather than mostly
  revealed. Enough to tell two credentials apart by eye, never enough to sign a request. There is
  still no reveal and no edit-in-place: replacing a credential is rotation.

  **Activity only showed our own dispatches.** The ledger is complete for what this platform sent
  and blind to everything else in the provider account — including documents someone created in
  Scrive's own UI, and anything sent before the connection existed. `GET …/activity?source=provider`
  lists the provider's archive instead, marking which rows came from this app (via the
  `substrat_instance` tag the connector already sets). Neither view is a superset of the other, so
  `source` travels in the answer, and the detail view offers both. Unlike the ledger read, the
  provider read refuses rather than degrading on a provider failure: an empty list would read as
  "the account is empty", which is a lie an operator would act on.

  The honesty banner and page subtitle now say what is actually true about what a console can see.

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0
  - @substrat-run/kernel@0.61.0

## 0.4.0

### Minor Changes

- 92e9e03: feat: an integration becomes something you can interrogate — verify a credential against the provider, and read what the connection has actually done

  Connecting Scrive was a leap of faith. The stored credential was never checked (a typo surfaced
  days later as a failed signing dispatch), and afterwards the only trace of an outbound call was
  health — one line, last-write-wins — because `openConnection` is deliberately unaudited: a row
  per outbound HTTP call would drown the log that matters. Everything else lived in the platform
  worker's logs, which a tenant cannot see.

  Two provider-agnostic reads close that. `POST /tenants/:t/connections/:id/verify` asks the
  provider to accept the credential right now and answers whose account it is; a refused key is a
  `200 { ok: false, error }` carrying the provider's own words, because "this feature is disabled"
  and "invalid credentials" send an operator to different places. `GET …/activity` serves the
  connector's dispatch ledger — the only durable record that a call ever happened — with `?live=1`
  joining the provider's current state, and a `live` flag so a console never presents the platform's
  record as the provider's truth.

  Both dispatch through host-injected `connectionInspectors`, keyed by provider (the `sweepers`
  idiom), so `control-plane-api` still imports no connector and an unwired provider 501s honestly.
  The activity view is the connector's own **projection**, never a raw ledger row: Scrive's rows
  carry the callback capability token, so redaction is structural rather than remembered.

  The Scrive connector gains `getProfile` and `listDocuments` (both verified against the live
  testbed — `/api/v2/getprofile`, not `/api/v2/user/getprofile`), `probeScriveConnection`, and
  `scriveConnectionActivity`. The dashboard's Integrations surfaces get a Details view: health,
  the live grants the connection holds (the readable blast radius), the activity list, and a
  Test connection action. Verifying is itself a use, so it refreshes health too.

### Patch Changes

- Updated dependencies [92e9e03]
- Updated dependencies [3ee5903]
  - @substrat-run/contracts@0.60.0
  - @substrat-run/kernel@0.60.0

## 0.3.3

### Patch Changes

- @substrat-run/contracts@0.59.0
- @substrat-run/kernel@0.59.0

## 0.3.2

### Patch Changes

- Updated dependencies [daab0d5]
- Updated dependencies [778f48a]
  - @substrat-run/contracts@0.58.0
  - @substrat-run/kernel@0.58.0

## 0.3.1

### Patch Changes

- Updated dependencies [c9911ea]
  - @substrat-run/contracts@0.57.0
  - @substrat-run/kernel@0.57.0

## 0.3.0

### Minor Changes

- 336352b: Webhook ingress (#96) — the push half of the return path, beside the poll floor. A
  dispatch now mints a 256-bit capability token, remembers it on the dispatch ledger
  row, and registers `${base}/hooks/scrive/{connectionId}/{instanceId}/{token}` as the
  document's callback URL (Scrive's callbacks are unauthenticated, so the minted token
  in the URL is the entire authentication). New `handleScriveCallback` verifies a
  presented token in constant time — uniform rejection, zero provider egress without a
  match — and then runs the same idempotent `reconcileScriveDispatch` the sweep runs:
  a callback is a cache invalidation, never a fact, so no body is ever read and replay
  needs no seen-set. `ScriveMock` can now deliver callbacks (`onCallback`), so the
  full sign → callback → record loop runs offline. Breaking for config only: the
  `callbackUrl` option's argument changed from `instanceId: string` to a
  `ScriveCallbackRef` (`{ connectionId, instanceId, token }`); compose it with the new
  `scriveCallbackPath`, and mount `SCRIVE_CALLBACK_ROUTE` where the deployment serves
  HTTP.

### Patch Changes

- Updated dependencies [4eb90ca]
- Updated dependencies [c1faa15]
  - @substrat-run/contracts@0.56.0
  - @substrat-run/kernel@0.56.0

## 0.2.13

### Patch Changes

- @substrat-run/contracts@0.55.0
- @substrat-run/kernel@0.55.0

## 0.2.12

### Patch Changes

- Updated dependencies [b387919]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0
  - @substrat-run/kernel@0.54.0

## 0.2.11

### Patch Changes

- Updated dependencies [0148b77]
- Updated dependencies [88e2efa]
  - @substrat-run/contracts@0.53.0
  - @substrat-run/kernel@0.53.0

## 0.2.10

### Patch Changes

- Updated dependencies [0e45268]
  - @substrat-run/contracts@0.52.0
  - @substrat-run/kernel@0.52.0

## 0.2.9

### Patch Changes

- @substrat-run/contracts@0.51.0
- @substrat-run/kernel@0.51.0

## 0.2.8

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/contracts@0.50.0
  - @substrat-run/kernel@0.50.0

## 0.2.7

### Patch Changes

- Updated dependencies [a13c8fb]
- Updated dependencies [f11a961]
  - @substrat-run/contracts@0.49.0
  - @substrat-run/kernel@0.49.0

## 0.2.6

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0
  - @substrat-run/kernel@0.48.0

## 0.2.5

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/contracts@0.47.0

## 0.2.4

### Patch Changes

- @substrat-run/contracts@0.46.0
- @substrat-run/kernel@0.46.0

## 0.2.3

### Patch Changes

- Updated dependencies [846af24]
  - @substrat-run/contracts@0.45.0
  - @substrat-run/kernel@0.45.0

## 0.2.2

### Patch Changes

- Updated dependencies [3246681]
  - @substrat-run/kernel@0.44.0
  - @substrat-run/contracts@0.44.0

## 0.2.1

### Patch Changes

- @substrat-run/contracts@0.43.0
- @substrat-run/kernel@0.43.0

## 0.2.0

### Minor Changes

- b0355b4: `ScriveApi.getMainFile(documentId)` — pull the sealed signed PDF. The connector
  recorded the _fact_ of each signature and walked away from the _artifact_: it
  could create, set file, set parties, start, and get, but had no
  `GET /api/v2/documents/{id}/files/main`, so the signed PDF — Scrive's sealed copy
  with the signing evidence attached — lived only at Scrive, reachable only with the
  API credential. The legacy CRM this vertical replaces fetches that file on
  completion and offers "Ladda ned signerat avtal", so it is parity, not polish
  (issue #476, step 1). `ConnectorResponse` gains `arrayBuffer()` for provider
  responses that are a file rather than JSON (web `Response` already has it; the
  declaration only widens the structural surface). Fetch-on-completion into the
  blob store is step 2, which waits on #473.
- b0355b4: Connectors can land attachments; Scrive lands the sealed signed PDF (#476 step 2).

  #473 gave attachment bytes a home, but its `attachments()` surface is minted per
  `PrincipalId` — and a connector's return path acts as a _connection_, not a person,
  so it had no way to store a provider artifact (bytes cannot ride `getConnectorScope`'s
  `invoke` pipe). This adds the missing seam and the first consumer:

  - **`ScopeHost.getConnectorAttachments(connectionId, scopeId)`** — the mirror of
    `getConnectorScope` for bytes: the same `ScopeAttachments` surface, same
    (tenant, vertical, active) door, but every gate checked against the connection's
    `connection:<id>` grants, and `createdBy` attributed to the connection. Implemented
    in both adapters (the Cloudflare ScopeDO threads the connection subject through the
    attachment gate exactly as `invoke` does) and covered on each.
  - **`engine-protocol`** declares an explicit `protocol:attach` write permission on its
    `protocol` attachment target (read stays `protocol:read`). A signing connection is
    granted `protocol:attach` and nothing else — it can land the sealed PDF but not
    browse the scope's attachments. No human role holds it yet.
  - **`connector-scrive`** fetches `files/main` once the document is `closed` and every
    party is recorded, and lands it as a `customer`-visible attachment on the protocol
    instance. Marked in the dispatch ledger (`sealedAttachmentId`) so a re-poll never
    downloads or stores a second copy; a store that is not yet provisioned is reported
    and retried next poll, never allowed to undo a recorded signature.

### Patch Changes

- Updated dependencies [b0355b4]
- Updated dependencies [b0355b4]
  - @substrat-run/kernel@0.42.0
  - @substrat-run/contracts@0.42.0

## 0.1.31

### Patch Changes

- Updated dependencies [d222905]
  - @substrat-run/contracts@0.41.0
  - @substrat-run/kernel@0.41.0

## 0.1.30

### Patch Changes

- Updated dependencies [d96269e]
- Updated dependencies [3c77f64]
- Updated dependencies [d59a515]
  - @substrat-run/kernel@0.40.0
  - @substrat-run/contracts@0.40.0

## 0.1.29

### Patch Changes

- Updated dependencies [3cf4e3b]
  - @substrat-run/contracts@0.39.0
  - @substrat-run/kernel@0.39.0

## 0.1.28

### Patch Changes

- Updated dependencies [5afb162]
  - @substrat-run/contracts@0.38.0
  - @substrat-run/kernel@0.38.0

## 0.1.27

### Patch Changes

- @substrat-run/contracts@0.37.0
- @substrat-run/kernel@0.37.0

## 0.1.26

### Patch Changes

- @substrat-run/contracts@0.36.0
- @substrat-run/kernel@0.36.0

## 0.1.25

### Patch Changes

- Updated dependencies [17eec41]
  - @substrat-run/contracts@0.35.0
  - @substrat-run/kernel@0.35.0

## 0.1.24

### Patch Changes

- Updated dependencies [ab637f0]
  - @substrat-run/contracts@0.34.0
  - @substrat-run/kernel@0.34.0

## 0.1.23

### Patch Changes

- Updated dependencies [6d3429e]
  - @substrat-run/contracts@0.33.0
  - @substrat-run/kernel@0.33.0

## 0.1.22

### Patch Changes

- Updated dependencies [99af6b6]
- Updated dependencies [070f4dc]
  - @substrat-run/contracts@0.32.0
  - @substrat-run/kernel@0.32.0

## 0.1.21

### Patch Changes

- Updated dependencies [fbf0704]
- Updated dependencies [41d01f6]
- Updated dependencies [50d9260]
- Updated dependencies [0e9eba7]
  - @substrat-run/contracts@0.31.0
  - @substrat-run/kernel@0.31.0

## 0.1.20

### Patch Changes

- Updated dependencies [a698959]
- Updated dependencies [67be7c7]
  - @substrat-run/contracts@0.30.0
  - @substrat-run/kernel@0.30.0

## 0.1.19

### Patch Changes

- @substrat-run/contracts@0.29.0
- @substrat-run/kernel@0.29.0

## 0.1.18

### Patch Changes

- @substrat-run/contracts@0.28.0
- @substrat-run/kernel@0.28.0

## 0.1.17

### Patch Changes

- Updated dependencies [6901c16]
  - @substrat-run/contracts@0.27.0
  - @substrat-run/kernel@0.27.0

## 0.1.16

### Patch Changes

- Updated dependencies [2bdd22b]
  - @substrat-run/contracts@0.26.0
  - @substrat-run/kernel@0.26.0

## 0.1.15

### Patch Changes

- Updated dependencies [e612b98]
- Updated dependencies [caedb1c]
- Updated dependencies [f0df69a]
  - @substrat-run/contracts@0.25.0
  - @substrat-run/kernel@0.25.0

## 0.1.14

### Patch Changes

- Updated dependencies [72b1128]
- Updated dependencies [1cfce31]
- Updated dependencies [aa503c2]
- Updated dependencies [5a3ef82]
- Updated dependencies [4c275df]
- Updated dependencies [d4bf108]
  - @substrat-run/contracts@0.24.0
  - @substrat-run/kernel@0.24.0

## 0.1.13

### Patch Changes

- Updated dependencies [6a86837]
  - @substrat-run/contracts@0.23.0
  - @substrat-run/kernel@0.23.0

## 0.1.12

### Patch Changes

- Updated dependencies [bc6d0fa]
  - @substrat-run/contracts@0.22.0
  - @substrat-run/kernel@0.22.0

## 0.1.11

### Patch Changes

- @substrat-run/contracts@0.21.0
- @substrat-run/kernel@0.21.0

## 0.1.10

### Patch Changes

- Updated dependencies [d18d788]
- Updated dependencies [a39a024]
  - @substrat-run/contracts@0.20.0
  - @substrat-run/kernel@0.20.0

## 0.1.9

### Patch Changes

- 83aa7fd: feat: `definePlatformSweeperDO` — the Cloudflare trigger for `runPlatformSweep` (scheduler.md §3.0, the last blocker on the Scrive poll path, #96)

  A singleton Durable Object whose `alarm()` runs one platform-sweep pass and re-arms itself only
  after the pass settles — the workerd analogue of the kernel's `startPlatformSweeper`, with the
  same non-overlap guarantee (a concurrent kick joins the in-flight pass; the next alarm is a gap
  after settle, never a fixed rate; a pass that sinks whole is reported and the loop re-arms). An
  alarm rather than a cron because a hosted vertical is pushed into a Workers-for-Platforms
  dispatch namespace, where `triggers.crons` is not honoured — the alarm self-arms from code
  (`ensureArmed()`, idempotent) and needs no wrangler config; where a cron IS available, point
  `scheduled()` at `ensureArmed()` as the safety net. Exercised end to end in workerd: a real
  alarm drives the real `runPlatformSweep` against live SCOPE/CONTROL_PLANE Durable Objects.

  The Scrive connector's README now points its "schedule the poll" caveat at both shipped
  triggers (node interval / workerd alarm) and names the one remaining deployment gap: a
  control-plane-less vertical has no connection directory to enumerate, so its sweep waits on
  connections becoming reachable from the vertical's runtime.

- Updated dependencies [b4a6bee]
  - @substrat-run/contracts@0.19.0
  - @substrat-run/kernel@0.19.0

## 0.1.8

### Patch Changes

- Updated dependencies [d18a247]
  - @substrat-run/contracts@0.18.0
  - @substrat-run/kernel@0.18.0

## 0.1.7

### Patch Changes

- @substrat-run/contracts@0.17.0
- @substrat-run/kernel@0.17.0

## 0.1.6

### Patch Changes

- Updated dependencies [b23c0a7]
- Updated dependencies [81e9408]
  - @substrat-run/contracts@0.16.0
  - @substrat-run/kernel@0.16.0

## 0.1.5

### Patch Changes

- Updated dependencies [cd32011]
- Updated dependencies [ec89a88]
  - @substrat-run/contracts@0.15.0
  - @substrat-run/kernel@0.15.0

## 0.1.4

### Patch Changes

- cb6131c: docs: point every published package's `homepage` at its substrat.net page and
  swap the stale `substrat.ahlstrand.es` doc links in READMEs for `substrat.net`.
  Add the three missing READMEs (`engine-booking`, `cli`, `control-plane-api`).
  Metadata/docs only — no code or API change; a republish is needed for the
  updated README + homepage to render on npm.
- Updated dependencies [cb6131c]
  - @substrat-run/contracts@0.14.1
  - @substrat-run/kernel@0.14.1

## 0.1.3

### Patch Changes

- Updated dependencies [6a7768a]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
  - @substrat-run/contracts@0.14.0
  - @substrat-run/kernel@0.14.0

## 0.1.2

### Patch Changes

- Updated dependencies [74c9d7b]
  - @substrat-run/kernel@0.13.0
  - @substrat-run/contracts@0.13.0

## 0.1.1

### Patch Changes

- 0572a3b: **Typecheck on the native (Go) TypeScript compiler — `typescript` 5.6 → 7.**

  TypeScript 7 (the native compiler, formerly the `tsgo`/`@typescript/native-preview`
  rewrite) is now GA as `typescript@latest`. The binary is still `tsc`, so every package's
  `tsc -p … --noEmit` script is unchanged — only the toolchain pin moves. No source or
  public API changes; this bumps the published packages solely because their build now runs
  through the native compiler.

  Full-workspace `pnpm -r typecheck` drops to ~3s wall; per-package the native checker is
  roughly an order of magnitude faster (kernel 1.33s → 0.07s, control-plane-api 1.50s →
  0.12s, engine-invoicing 0.91s → 0.06s on this machine).

  Two migration deltas TS7's stricter resolution surfaced (both green on 5.6, red on 7):

  - **CSS side-effect imports (`TS2882`).** `import './ui.css'` in the six Vite app/admin
    surfaces now needs an ambient declaration. Fixed the way `demos/meridian/app` already
    did it — `"types": ["vite/client"]` in each app `tsconfig.json` (vite/client declares
    `*.css`) — rather than adding a stray `vite-env.d.ts`.
  - **`boundary-lint` node globals (`TS2584`/`TS2591`).** The linter CLI's `process`,
    `console`, and `node:fs`/`node:path` imports stopped resolving because the base tsconfig
    leaves `types` unset and TS7 no longer implicitly pulls in `@types/node` here. Added an
    explicit `"types": ["node"]` to `packages/boundary-lint/tsconfig.json`.

  Note: TS7 is a major bump that drops deprecated 5.x behavior. Editors should run their
  TS Server on 7 to keep CLI and IDE diagnostics aligned.

- Updated dependencies [73c0cdb]
- Updated dependencies [1dff2bd]
- Updated dependencies [66e752b]
- Updated dependencies [0572a3b]
  - @substrat-run/contracts@0.12.0
  - @substrat-run/kernel@0.12.0

## 0.1.0

### Minor Changes

- 462e8c9: **Publish `@substrat-run/connector-scrive` — the first released version.**

  The connector is no longer `private`. It has been unpublished-while-incomplete since it was
  written; both halves now exist and are tested — outbound dispatch (verified against the real
  `api-testbed.scrive.com`), and the return path that records a completed signature back into the
  scope through the #97 authority seam (`reconcileScriveDispatch` / `sweepScriveReconciliations`,
  driven by `runPlatformSweep`). So it ships.

  Standard publish config, matching the other packages: `publishConfig.access: public`, `files:
["dist"]`. It stays a `0.x` release, which already signals an unstable surface — two honest
  caveats a consumer should know, both documented in the README:

  - **A deployment must schedule the poll.** The connector provides `sweepScriveReconciliations`;
    the consuming vertical calls it on a timer (`startPlatformSweeper` on node, a Cron / DO alarm on
    Cloudflare). Without that, dispatch works but signatures are never recorded back.
  - **The live BankID signing round-trip is unverified.** `se_bankid`-to-sign is disabled on the
    testbed account, so the outbound lifecycle is proven live but the actual signature (and Scrive's
    real signed-`get` party shape) has only been exercised against `ScriveMock`. The reconcile fails
    closed on a shape mismatch, so a wrong assumption cannot mis-record — it skips, visibly.

## 0.0.2

### Patch Changes

- e4db6ed: **The Scrive return path — a completed signature now records back into the scope (#97).**

  The connector's outbound half was verified against the testbed; the return path — writing a
  signature onto the protocol instance in the _scope_ — could not be written because a signature
  lives in the scope database, `getScope` demands a `PrincipalId`, and a connector is not one.
  #97 (landed in the kernel/adapters) gave a connection its own door and made its authority an
  ordinary permission grant, so this closes the connector's half:

  ```ts
  reconcileScriveDispatch(host, connectionId, instanceId, { fetch });
  ```

  It reads `documents/{id}/get`, maps each signed provider party back to its request, and records
  it by invoking `protocol/record-signature` through `getConnectorScope` — the connection acting
  as itself. It runs as a **top-level operation, outside any dispatch**, which is exactly what a
  poll driver or callback ingress is, and where re-entering the scope is safe (dispatch
  idempotency stays in the directory for the opposite reason). The connection must hold
  `protocol:record-signature` (`grantToConnection`); without it the write fails closed at the
  permission check, and the grant appears in the permission diff like any other.

  - **Idempotent across polls.** Signed requests are remembered in the dispatch ledger, so a
    re-poll of a half-signed set records only what is newly done, and a fully-signed set records
    nothing. The instance transitions to `signed` only when every party has signed.
  - **Fails closed on a party-order mismatch** rather than attributing a signature to the wrong
    request, and skips a signed party the request named no `ref` for (the connector never
    extracts the signer's personnummer).
  - The dispatch ledger grew the fields the driver needs (`vertical`, `contentHash`, and per-party
    `{requestId, kind, ref}`) — none of it derivable from Scrive's document, so it is captured at
    dispatch when the event still carries it.

  `sweepScriveReconciliations(host, connectionId, { fetch })` is the poll driver over it: it
  enumerates the dispatch ledger (`HostAdmin.listConnectorState`, added alongside) and reconciles
  every outstanding instance — skipping ones the ledger already shows complete, and stepping past a
  provider error on any single instance rather than sinking the batch. Idempotent and scoped to one
  connection.

  Verified against `ScriveMock` advanced to `closed`; the outbound live test still passes. What a
  mock cannot prove — Scrive's real `get` shape and party order — waits on a testbed BankID
  round-trip (BankID-to-sign is disabled on the account).

  **Still not publishable:** nothing calls the sweep on a _timer_ (#96, poll path). No cron, queue
  or Durable Object alarm exists in any deployment — the same trigger `drainDue` still lacks — so
  `sweepScriveReconciliations` runs from a test or by hand. That trigger is a deployment concern,
  not connector code, and is the remaining reason the connector stays unpublished.

- Updated dependencies [7e17b16]
- Updated dependencies [858912e]
- Updated dependencies [e4db6ed]
- Updated dependencies [e4db6ed]
  - @substrat-run/kernel@0.11.0
  - @substrat-run/contracts@0.11.0

## 0.0.1

### Patch Changes

- Updated dependencies [9c1f0bb]
- Updated dependencies [113160a]
- Updated dependencies [3fb38da]
- Updated dependencies [2becfd5]
- Updated dependencies [d881f75]
  - @substrat-run/contracts@0.10.0
  - @substrat-run/kernel@0.10.0
