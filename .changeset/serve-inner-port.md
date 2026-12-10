---
"@substrat-run/cli": patch
---

`substrat serve` no longer now and then fails to start with `EADDRINUSE`: the port it picks for a worker is never one it serves on, a peer's, or the issuer's.
