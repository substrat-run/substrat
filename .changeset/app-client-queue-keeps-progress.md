---
'@substrat-run/app-client': patch
---

The upload queue aborts a refused upload's session only on a reason that says it can never continue (too large, gone or already ended, access withdrawn); any other refusal, and a completion that stays short, ends resumable with its session id. A start refused for the caps with no session waits for `retryAfterSeconds` (else a bounded back-off) and is started again, never because another file finished (#4315).
