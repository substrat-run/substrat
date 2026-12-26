---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

The wire nonce store keeps one table keyed by `(until_s, nonce)` and reuses expired rows, so a signed call's claim writes one row instead of about 3.3; an existing store's live nonces are carried into it when the scope starts, and its old tables are left in place, unread. The kernel adds `WIRE_NONCE_LEDGER`, `WIRE_NONCE_LEGACY_TABLE_NAMES`, `carryWireNoncesIn`, `claimCarryingWireNonceIn` and `WireNonceMemo`, and deprecates `WIRE_NONCE_PURGE_BATCH`.
