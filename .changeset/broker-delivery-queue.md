---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": minor
"@substrat-run/dashboard-web": minor
---

The delivery broker's queue can be read: what it still owes each receiver, each receiver's pause or slow-down and when it ends, and the oldest waiting messages with why each waits (due, retry, ordering, paused, slowed, expired). The tenant's owner or admin sees each message's content, the platform's staff do not. The dashboard shows it on an app's Data › Delivery page, above the dead letter.
