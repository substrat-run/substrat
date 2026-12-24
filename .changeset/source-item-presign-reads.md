---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/model-emit': minor
'@substrat-run/control-plane': patch
---

Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.
