---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A queued call from another app may start a process in its target (K-81, proposed, amending K-77; D-90 step 3). The process runs each step as the calling app, with its start key checked again before every step, so a revoked grant stops it at the next one. A synchronous call, or a call asking who a person is, is refused. The door answers the run beside the result, and `POST /internal/vertical-run-status` reads it for that app alone. The control plane's drain keeps a call that started a process pending, follows the run each pass and settles the intent when the run ends.
