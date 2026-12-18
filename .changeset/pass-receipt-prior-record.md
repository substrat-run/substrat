---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: the reconcile parity reading judges each pass receipt's kind from the row before it kept in a record of its own (`pass_receipt_priors`, `HostAdmin.passReceiptPrior`), taken when the receipt is written from each scope's newest receipt or kill-switch row (`scope_reconcile_marks`), caught up in the unit that writes each row, on every start and after a restore, and kept as long as the admin log keeps the receipt. A receipt whose previous row the admin log's window has pruned is judged as before, not read as the install's first.
