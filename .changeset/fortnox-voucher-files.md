---
"@substrat-run/connector-fortnox": minor
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
---

Fortnox: an invoice binding that declares `voucherFiles: { operation }` also lands the files connected directly to vouchers (`GET /3/voucherfileconnections`), such as a scanned receipt on a manual voucher. Each pass lists the current and the previous financial year, lands each year's whole list through the operation when it changed, when files are still unread, or once a day, and reads from the archive the files the operation answers it lacks. A file gone from the archive, over the attachment limit or failing eight passes is stepped over for good and reported in `voucherFilesSkipped`. The control plane's Fortnox binding options, the binding audit and the merge of a held binding take the new option, and it is refused on a ledger binding.
