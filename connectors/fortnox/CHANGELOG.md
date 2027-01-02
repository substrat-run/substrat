# @substrat-run/connector-fortnox

## 0.19.0

### Minor Changes

- 6c4c9eb: A summary ledger binding takes `years`, off by default, to keep years before the current one up to date. A sweep says in its answer that the current financial year is not open.

## 0.18.3

### Patch Changes

- 92c21ee: A ledger sweep reads the financial year that contains today, or the latest one begun while the new year is not opened, and lands a broken financial year whole. A pass and the connection's activity say when the new year is not opened.

## 0.18.2

### Patch Changes

- 6da24e8: Unchanged books are no longer landed again each day: the content hash leaves out the SIE `#GEN` and `#KSUMMA` lines (each bound year is landed once more after upgrading).

## 0.18.1

### Patch Changes

- 311a623: The supplier-invoice write-back approves an invoice at most once, and never one whose hold Fortnox refused, as a company whose approval flow names its approvers does: that decision fails at the approval, and the approvers finish in Fortnox (#3452).

## 0.18.0

### Minor Changes

- 20d0a32: connector-fortnox: an invoice file of 1 MiB or more, whose response states its length, goes to the app as a stream and is never held whole or copied (#4471). A smaller file, or a response with no stated length or with a `Content-Encoding`, is read whole as before. A deployment that predates the streamed route answers 501 and stores nothing; the file is then fetched again for the buffered route, and the rest of that pass reads whole. `FortnoxApi.archiveFile` is unchanged; `openArchiveFile` is new.

## 0.17.1

### Patch Changes

- 9aa277d: An answer from Fortnox that is not an invoice at all fails the pass and is read again, instead of setting the supplier invoice aside as unreadable.

## 0.17.0

### Minor Changes

- eef773d: A Fortnox supplier invoice the connector cannot read no longer stops the ones after it: it is set aside, named with its field in the failed sync, and tried again each pass until it lands.

## 0.16.3

### Patch Changes

- 5e5d669: A ledger sweep reads a Fortnox SIE4 export as it arrives instead of holding the whole file. Apps that receive the whole file still get it in one call, and only a year that changed is held for that.

## 0.16.2

### Patch Changes

- 7aad3ed: An app taken off a Fortnox connection, or bound to it again, while a sync is running stays as it was left: the running sync no longer writes the old binding back.
- 50f154d: A changed Fortnox export is read a voucher at a time, so landing a year of books no longer holds it many times over in memory.

## 0.16.1

### Patch Changes

- 3a6f2d1: Decoding a SIE4 export holds about the file's own size in memory, not twenty times it.

## 0.16.0

### Minor Changes

- 618cc9b: A failed call answers `ok: false` with its status, who refused and the platform's code (contracts' `connectorCallFailureOf`) and is never thrown: `rethrow` is gone from the call's deps. The contracts peer floor rises to 0.234.0.

## 0.15.0

### Minor Changes

- f96c643: connector-fortnox: a `sweep` call can be one part of a pass over every binding (`FortnoxCallDeps.pass`, from `fortnoxSweepPass()`), spending the pass's one budget of invoice details and one rate window. It answers the scope's part of the pass beside its poll (`swept`). `fortnoxBoundScopes` and `fortnoxSweepResultOf` list a connection's bound scopes and read the calls back as one pass. control-plane: Fortnox's scheduled sweep is one contract `sweep` call per bound scope, with the deployment's hosts and consent set carried in each call (#3377).

## 0.14.0

### Minor Changes

- b38a31b: A first-party connector's `sweep` call may carry the deployment's configuration (`config`), as its probes and its dispatch already may (#3377). Fortnox's poll of one scope on request is now one such call: `runFortnoxCall` serves `sweep` in process, reading its provider hosts and consent set from the call's `config` (`fortnoxCallConfig` builds it), and `sweepFirstPartyScope` opens the connection where the scope's binding says and makes the call. What a poll answers is unchanged.

## 0.13.0

### Minor Changes

- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.

## 0.12.0

### Minor Changes

- 17f36dd: Fortnox runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runFortnoxCall`), opened by the company the connection is keyed on and the scope that owns it, and a stored connection's probe answers what the consent covers as a write of the connection's state, which the platform makes. Every Fortnox function is handed one connection instead of a `ScopeHost`: `bindFortnoxScope` takes a binding door, `sweepFortnoxLedger` and `pollFortnoxScope` the connection's door, `syncFortnoxScope`, `syncFortnoxSieFiles` and `syncFortnoxSupplierInvoices` the opened connection, `listFortnoxBindings`, `unbindFortnoxScope`, `fortnoxConnectionActivity` and `readFortnoxConsent` the connection's state, `probeFortnoxConnection` the credential and a `fetch`, and `fortnoxCredentialSummary` the stored credential. Bindings, cursors, holds, write-back tries, file ledgers, leases and the consent record keep their keys and shape. `@substrat-run/control-plane-api`'s keyed connector spec adds `probeWrites`, the prefix a probe may write, and a connection door's opener takes the scope that owns the connection.

## 0.11.1

### Patch Changes

- 9b70be0: A refused hold is remembered and fails one pass, not every pass. Write-back failures name the step and carry Fortnox's error code, in staff's row and in the tenant's.

## 0.11.0

### Minor Changes

- 5fd00d8: Engines and connectors take `@substrat-run/kernel` and `@substrat-run/contracts` as peer dependencies (`>=0.213.0 <1.0.0`) instead of their own `^0.x` copy: the vertical installs the one kernel they run in, and a kernel release no longer republishes every engine. A project scaffolded by `create-substrat` already declares both; the scaffold now pins `contracts` on its own version line.

## 0.10.0

### Minor Changes

- fdfcc48: A store can now connect its own Fortnox company. When each install of an app is a store that keeps its own books, the app starts the consent round from the store with `owner: 'scope'` (`requestConnectUrl`), and the round ends in that install's own connection, bound to that install alone, so each store lands only its own company's ledger. A re-consent of the same company from the same store rotates its connection, and the same company connected from another store is that store's own. The dashboard lists the connection on its install's Integrations tab, marked as its own, and disconnecting it stops only that store's sync. A Fortnox connection made from the dashboard or a connect link stays the tenant's, as before. In `@substrat-run/control-plane-api`, the connect-url relay takes `owner: 'scope'`, and `POST /tenants/:tenantId/connections/consented` stores and binds a scope's own round after verifying its signed state.

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.9.5

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.9.4

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.9.3

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.9.2

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.9.1

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.9.0

### Minor Changes

- f1325d4: The supplier-invoice write-back works in a company that requires approval before booking: the decision lifts its hold, approves the invoice and books it. `FortnoxApi.approveSupplierInvoice` and `fortnoxErrorCode` are new.

### Patch Changes

- f1325d4: `FortnoxMock` refuses `bookkeep` on a cancelled invoice, the way a Fortnox sandbox did (`2000418`).
- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.8.5

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.8.4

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

## 0.8.3

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.8.2

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.8.1

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.8.0

### Minor Changes

- 7892b6b: A connection probe and a connection's activity can now say what its consent covers (`consent: { granted, missing, checkedAt }`). A non-empty `missing` means the connection needs a new consent round, not new keys.

  Fortnox reads the scopes each token mint names. A consent missing a scope the platform asks for shows as "needs re-consent", never as a refused credential. The probe reports it without refusing, and the sweep fails only the bindings that need the missing scopes, with a readable reason and no 403. `completeFortnoxConsent` returns `grantedScopes`, and its `financialYears` is `null` when the consent has no `bookkeeping` scope.

  The dashboard's connection view shows **Needs re-consent** with the missing scopes and a **Re-consent** button that starts the usual consent round. The consent callback names a shortfall, and passes it back to a vertical as `missing`.

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.7.25

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.7.24

### Patch Changes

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

## 0.7.23

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.7.22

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

## 0.7.21

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.7.20

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0

## 0.7.19

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0

## 0.7.18

### Patch Changes

- 7d95a78: A connector sweep row that says a binding did not land now says why, when the connector can say it in its own words: for Fortnox, the supplier invoice and the field it could not read, or the HTTP status Fortnox answered. The provider's own text still goes only to staff's row under the reference.
- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0

## 0.7.17

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0

## 0.7.16

### Patch Changes

- 316c847: `FortnoxMock` answers supplier-invoice writes the way a Fortnox sandbox did: `bookkeep` on a booked invoice is refused, and with `requireAttest` a company books only attested invoices and locks them against edits.
- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.7.15

### Patch Changes

- 61f7420: A supplier invoice flag Fortnox sends as `"true"`, `"false"` or `""` is read as a boolean instead of failing the invoice landing.

## 0.7.14

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.7.13

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0

## 0.7.12

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.7.11

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.7.10

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0

## 0.7.9

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.7.8

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0

## 0.7.7

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0

## 0.7.6

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0

## 0.7.5

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.7.4

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.7.3

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0

## 0.7.2

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0

## 0.7.1

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0

## 0.7.0

### Minor Changes

- e3f681a: A deployment can ask for an immediate poll of its scope's bindings of one provider (`/internal/connections/sync`, `syncConnections` in vertical-host) and reads what each poll did; Fortnox answers it through `pollFortnoxScope`, and `sweepFortnoxLedger` takes an optional `scopeId`.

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

## 0.6.0

### Minor Changes

- 1e8abe0: Fortnox invoice bindings land each invoice's file on the entity the landing names, carry the balance, comment log and the rest of what a reader needs, and can read further back on their first pass with `options.firstPass`.
- 3630807: Fortnox invoice bindings can write decisions back with `options.writeback`: the sweep asks the vertical what is waiting, keeps undecided invoices from being paid, books the approved ones and adds to the comment log.
- e1ce6d8: A Fortnox ledger binding can land the year's whole SIE4 file with `options.form: 'sie'`, and keep older financial years with `options.years`.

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

## 0.5.8

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0

## 0.5.7

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.5.6

### Patch Changes

- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.5.5

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.5.4

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.5.3

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.5.2

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.5.1

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0

## 0.5.0

### Minor Changes

- 280f175: - A connection binding declares the kind of data it lands, and a Fortnox binding is either a ledger or a supplier-invoice binding; one scope holds one kind, and the ledger sweep reports a supplier-invoice binding as unsupported instead of syncing it (#2706).
  - The automatic landing pass writes a Fortnox or Planima binding after it has validated the declaration, and grants the connection's permission right after (#2706).
  - A store driver registration carries its isolation basis, and every store-driver release reader takes the approved release instead of a compiled pin (#2707, #2713).
  - A mail-sending connection's verified senders are data: the control-plane API lists them (`GET …/connections/:id/senders`, and `mailSenders` on the connection's detail) and sends a test message through the connection (#2714).
  - `ControlPlaneBuilderClient.rollOutStoreDriver` documents that it rolls out an approved release (#2713).
  - The dev issuer answers a refused `/dev/token` request as `application/problem+json` (#2711).
- 7653ce4: A Fortnox supplier-invoice binding now lands supplier invoices, read-only: each sweep lands the invoices changed since the binding's `invoiceSync` cursor as one `fortnoxSupplierInvoicePage` (supplier, dates, total, booked and cancelled state, accounting rows), and moves the cursor only after the landing accepts the page. A binding's first pass reads the last 90 days. Nothing is written to Fortnox (#2715).

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0

## 0.4.68

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0

## 0.4.67

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0

## 0.4.66

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/kernel@0.164.0

## 0.4.65

### Patch Changes

- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.4.64

### Patch Changes

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.4.63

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

## 0.4.62

### Patch Changes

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

## 0.4.61

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0

## 0.4.60

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0

## 0.4.59

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.4.58

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0

## 0.4.57

### Patch Changes

- 6933146: A vertical can now declare how a provider's connections land in it: `connections: [{ provider, operation, permission, options? }]` in a module manifest. The declaration is part of the permission registry, so `PERMISSIONS.md` renders it and the permission digest moves with it. On each connector pass the platform grants every live connection of the provider the declared key on each primary, active install, and binds it through the connector's own checked bind. It writes only what is missing or different. Connections created by Connect, a connect link or the dashboard door now land with no operator step.

  A connector sweep's row now reports what happened instead of `ok` whenever the sweeper returned: `skipped` when the connection has no binding, and `failed`, naming each scope, when a scope could not be landed in or a declared landing could not be granted or bound.

  Fortnox sweeps open the bound company's own connection. A Fortnox binding records the connection's `externalAccountRef`, so a bureau with several companies connected to one vertical no longer fails every company's sweep with "multiple live 'fortnox' connections". The probe and credential summary open the named company too.

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0

## 0.4.56

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0

## 0.4.55

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.4.54

### Patch Changes

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.4.53

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.4.52

### Patch Changes

- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/kernel@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.4.51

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

## 0.4.50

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

## 0.4.49

### Patch Changes

- 7322e07: The platform's Fortnox Connect flow now asks for the `supplierinvoice` scope alongside `bookkeeping` and `companyinformation`. The connector does not choose scopes (its caller passes them in); this release only documents the new default and has its mock return it, and it has no supplier invoice code yet. A company connected before this has to go through Connect again before the new scope applies, and the integration must have the Supplier Invoice permission enabled in the Fortnox Developer Portal.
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

## 0.4.48

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0

## 0.4.47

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

## 0.4.46

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0

## 0.4.45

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

## 0.4.44

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0

## 0.4.43

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0

## 0.4.42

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

## 0.4.41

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

## 0.4.40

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

## 0.4.39

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0

## 0.4.38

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

## 0.4.37

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0

## 0.4.36

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0

## 0.4.35

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.4.34

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0

## 0.4.33

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.4.32

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.4.31

### Patch Changes

- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0

## 0.4.30

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.4.29

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.4.28

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.4.27

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.4.26

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0

## 0.4.25

### Patch Changes

- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0

## 0.4.24

### Patch Changes

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0

## 0.4.23

### Patch Changes

- a3216e6: Document why no connector records `Connection.expiresAt`: Scrive (OAuth1 personal access credentials), Fortnox (`client_credentials`, 1h access tokens) and Planima (a static token) have no refresh credential with a horizon, so "not reported" is the true answer. Comments and tests only; no behaviour change.
- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.4.22

### Patch Changes

- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.4.21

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

## 0.4.20

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.4.19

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

## 0.4.18

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0

## 0.4.17

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0

## 0.4.16

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0

## 0.4.15

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0

## 0.4.14

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0

## 0.4.13

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.4.12

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.4.11

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0

## 0.4.10

### Patch Changes

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

## 0.4.9

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.4.8

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.4.7

### Patch Changes

- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.4.6

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.4.5

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0

## 0.4.4

### Patch Changes

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0

## 0.4.3

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0

## 0.4.2

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.4.1

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0

## 0.4.0

### Minor Changes

- b5a6ca0: The one-time service consent is now completable by a HOSTED flow, not only the local
  script (#1220). `completeFortnoxConsent` exports the exact sequence
  `scripts/connect.mts` ran inline — exchange the authorization code, read
  `companyinformation` for the `DatabaseNumber` no portal page shows, then **prove the
  client-credentials premise** by minting from the assembled triple and reading the
  financial years — so the dashboard's Connect button and the local script are the same
  shipped code. It returns the sealed-ready secret plus the company it names, so a
  connect screen can show WHICH company was just attached (the wrong-company-switcher
  check).

  Also: `fortnoxCredentialSummary` (the masked credential view a console renders —
  identifiers whole, the client secret reduced to its last four), and the mock grows an
  authorization-code branch whose consent code spends on first use exactly as
  Fortnox's does, so the reloaded-callback-tab case is testable offline.

## 0.3.0

### Minor Changes

- 067915b: Fortnox: read SIE4 as PC8/CP437, and tolerate the nulls a real company sends

  The first live run against a real Fortnox company disproved two claims this connector
  had been carrying on documentation alone.

  **The SIE4 export is PC8 (code page 437), not ISO-8859-1.** The file declares it in
  `#FORMAT`; the HTTP response does not. Decoding it as latin1 does not throw and produces
  no replacement character — every byte 0x00–0xFF is a valid latin1 code point — so every
  Swedish letter in every account name came back wrong, silently: `för` arrived as `f”r`.
  The whole package stayed green through this because `FortnoxMock` encoded latin1 too, so
  the reader and the fixture agreed with each other while both disagreed with Fortnox.

  Decoding now lives in `decodeSie`, which reads `#FORMAT` and refuses a charset it does
  not implement rather than guessing. `TextDecoder` is no help here: CP437 is not in the
  WHATWG Encoding registry, and `TextDecoder('iso-8859-1')` is really windows-1252, which
  differs from latin1 in exactly the range CP437 keeps its Swedish letters in — so the
  decoder carries its own table for 0x80–0xFF.

  **`companyinformation` sends explicit `null` for unset text.** `.optional()` permits an
  absent key, not a null one, so the response parse threw for any company with a blank
  address — which would have broken the connect-time probe rather than the sweep, i.e. at
  exactly the moment an operator is trying to verify a new connection. Text fields are now
  null-tolerant, and `DatabaseNumber` normalizes null to undefined because callers test
  `=== undefined` before stringifying it, and `String(null)` is the tenant id `"null"`.

  **Breaking:** `latin1Bytes` is now `pc8Bytes` and encodes CP437. Anything building SIE
  fixtures against the mock encodes the way Fortnox actually does.

  Also adds `pnpm fortnox:seed`, which puts a financial year and balanced vouchers into a
  sandbox so the live suite has something to read. It refuses to write to any company whose
  organisation number is not Fortnox's sandbox marker `555555-5555`: the live suite is
  read-only by design, which is what makes it safe to point at production books, and the
  writing must never move into it.

### Patch Changes

- Updated dependencies [551d0cf]
  - @substrat-run/contracts@0.98.1
  - @substrat-run/kernel@0.98.1

## 0.2.0

### Minor Changes

- 6724512: A Fortnox connector — the first **inbound** one, and the first with no event behind it.

  Every connector so far answers an event: a vertical does something, an engine emits, the connector effects it outside. Accounting runs the other way. Nobody inside a scope asks for last month's bookkeeping the way they ask for a signature; the books change at Fortnox, and the platform finds out by looking. So this connector registers no handler at all. `sweepFortnoxLedger` is a `ConnectorSweeper`, the deployment binds it into the platform sweeper beside Scrive's, and that is the whole trigger surface.

  **The credential is client-credentials, not the authorization-code flow, and that removes a whole class of failure.** Fortnox's refresh tokens are single-use and rotating: two concurrent refreshes race, one wins, the other saves an already-dead token, and the connection is bricked until a human reconnects it. Integrations built that way all end up carrying the same three mitigations — coalescing concurrent refreshes per company, optimistic locking on the token write, a distinct "reconnect" error. Fortnox also supports `grant_type=client_credentials` against a _service_ consent, where an access token is minted on demand from three static values (`clientId`, `clientSecret`, and the company's numeric `DatabaseNumber` as a `TenantId` header) and no refresh token exists. There is no rotating state, so there is no race, no coalescing map, no token table. The cost is a one-time browser consent per company with `account_type=service`; `fortnoxConsentUrl` builds that URL and always sets it.

  **What replaces the event is a binding, and it is verified when it is made.** A sweep has no delivered event, so it has neither a scope to write to nor authority to write with — Scrive gets both from the ledger row it wrote when the event arrived. `bindFortnoxScope` declares them once: which scope, which operation the ledger lands through, which permission that operation checks. It **refuses when the connection does not hold that permission on that scope**, which is the point: without the check the binding is written and the missing grant surfaces on the next sweep, in a background timer nobody is watching, after a year of bookkeeping has already been fetched. That is the shape of #841. `FORTNOX_CONNECTION_GRANTS` is therefore empty rather than absent — the permission belongs to the consuming vertical and cannot be named at this package's build time, so the check moved from build time to bind time rather than disappearing.

  **The connector hands you neutral accounting fact and stops.** A `FortnoxLedgerPage` carries accounts, cost centres, months and debit-positive sums. What a business _means_ by them — which account is `lokal_grundhyra`, which sign normalizes it, which group it rolls into — is vocabulary, and vocabulary is the vertical's layer. A connector that mapped account numbers to row keys would be a vertical wearing a connector's clothes, and the second customer with a different chart of accounts would have to fork it.

  Reading is one SIE4 export per financial year rather than a walk of per-voucher endpoints, and the format carries four traps that produce wrong data rather than an error, each of which is handled and pinned by a test: the response is **ISO-8859-1** and decoding it as UTF-8 silently mangles every å/ä/ö into a corrupted ledger that looks like a working one; the financial year must be picked by **overlap, not containment**, because a newly-acquired company's first year can start mid-month and a containment search reports empty books; amounts are **debit-positive** and are deliberately not normalized here; and `#IB`/`#UB`/`#RES` are the balances the vouchers already sum to, so including them doubles every figure. Cost centres come free — SIE reserves dimension 1 for kostnadsställe, so a per-property breakdown needs no extra call.

  A pass hashes the SIE payload **together with the requested window** before landing anything, so an unchanged year costs no `invoke` at all while a different window is still a different sync — what lands is the payload filtered to the window, so hashing the payload alone would let a January sweep of a July-to-June financial year skip the months a December sweep never covered. The cursor is written only after every page lands, so a mid-way failure retries the whole year instead of resuming into a half-written ledger; and the `syncId` **is** that hash, so every page of one run shares it and a redelivered page cannot double a balance.

  Ships at `0.x` because it is unverified against a real company: `FortnoxMock` is the author's reading of the documentation on both sides of the call, and three claims still rest on that reading — that client-credentials minting works as described, that SIE4 really is latin1, and that the response envelopes are `FinancialYears`/`CompanyInformation`. `test/live.test.ts` checks all three against the real API and skips until a credential is present. It reads only: the data calls are GETs and the one POST is the token mint, which creates no Fortnox record. This connector has no write path to Fortnox at all, so it is safe to run against production books.

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0
