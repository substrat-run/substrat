---
'@substrat-run/contracts': minor
---

A failed connector call may name the host a request was sent on to (`hop: { host }`, a host and nothing else), for the platform to judge and, if it admits it, call again with that host admitted. Optional: a failure without it parses and reads as before.
