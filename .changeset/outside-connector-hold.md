---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

An outside connector release is held around every call: a start lease written before the approval is read, a revoke that waits for earlier starts, a script entry that refuses a lapsed lease, and a delivery that keeps the release its first attempt ran until it settles.
