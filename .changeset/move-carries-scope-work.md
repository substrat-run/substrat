---
'@substrat-run/adapter-cloudflare': patch
---

A scope moved into a facet, or rolled back out of one, takes its unfinished work along: the delivery mode the control plane told it, its broker handoff's marks and next retry, and the wakes it armed. They live in key-value storage, which the copy does not carry, so a handoff waiting for its retry was forgotten until the scope's next commit.
