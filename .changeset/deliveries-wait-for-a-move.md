---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A settings delivery to an app, and a change to its people, waits a few seconds while the app is being moved to another script, and is then refused with a 409 to try again. Every settings delivery has a deadline of 45 seconds.
