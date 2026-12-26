---
'@substrat-run/adapter-cloudflare': minor
---

The directory's dual-write no longer copies the access log or the admin log into the tenant objects and the registry: each is written once, in the directory, which still ships it to the lake. Verify, the cut-over preflight and the mirror's status name both tables as not mirrored, and a directory that copied them drops their triggers on its next start, sends what was already queued once, and deletes nothing.
