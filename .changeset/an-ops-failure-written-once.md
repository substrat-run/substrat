---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

`recordOpsFailure` takes `once`: a row with no tenant is not written again while the ledger holds one with its operation, stage, code, scope, app and version. `problemReasonOf` is exported from `control-plane-api`.
