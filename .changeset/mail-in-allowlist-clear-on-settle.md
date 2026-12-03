---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A mail-in address request's allowlist is cleared once the request settles (#3374). Every settle (applied, refused, given up, settled inert on a preview, or settled "not carried" by a copy) replaces `allowlist` with the `_substratCleared` marker in the transaction that records the outcome, and keeps `action`. A broker handoff passes it on already cleared. A request with no allowlist is left as written. The list itself stays on the platform's address record. Kernel: `clearSettledIntentIn`, `clearedIntentPayload` and `clearedMailInPayload`, beside the email ones; `clearSettledEmailIn` is unchanged.
