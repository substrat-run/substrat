---
"@substrat-run/contracts": minor
"@substrat-run/vertical-host": patch
"@substrat-run/router": patch
---

The router always asks the scope a store call names whether the call's proof is live, and always admits an active child of the dispatched scope (K-64, #2996, #2995). Its settings `STORE_PROOF_CONFIRM` and `CHILD_STORE_CALLS` are gone, and with them `STORE_PROOF_CONFIRM_SETTING` and `storeProofConfirmOn` in `@substrat-run/contracts`. An app built on a `@substrat-run/vertical-host` older than 0.251.0 cannot answer the ask, so its store calls are refused until it is pushed again.
