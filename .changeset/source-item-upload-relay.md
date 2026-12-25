---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Uploads straight to the customer's own storage, end to end, behind a switch that is off (#4315). A connector may declare `upload` beside `presign` (its provider's limits, whether it honours conditional writes, and one hook per S3 step: start, parts, status, complete, abort), carried as the new `upload` connector-call role. Host code moves an upload on with `uploadSourceItem`; the platform redeems each step's proof with the app's deployment, builds the key from the bound folder, refuses a folder connected read-only, judges every link it hands back with the headers the browser must send, resumes from what the storage says arrived, completes from ListParts with `If-None-Match: *` where the server takes it (and on a server without conditional writes plans every upload as parts, so nothing reaches the name before its last look), and lands the file through the binding's operation as `content: 'at-source'`. An upload the browser never finishes is aborted from its connection's own alarm; nothing the platform did not record is touched, and no finished file is ever deleted.
