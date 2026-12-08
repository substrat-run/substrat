---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
---

The router can confirm a store call's proof with the scope it routes to before it signs the call (B5): `confirmStoreProof` in the kernel, `storeProofConfirmLocal` on both scope hosts, `/internal/store-proof-confirm` in vertical-host, the path admitted for the router's signature, and the router's `STORE_PROOF_CONFIRM` setting, off by default. The egress worker passes the dispatch's deployment to the router with each store call.
