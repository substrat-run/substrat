---
'@substrat-run/adapter-cloudflare': minor
---

A tenant whose directory is cut over keeps its own row (name, status, serving hold) and its apps' bindings first in its own object, and is handed back to the directory before it is reaped (K-68). Off until `DIRECTORY_CUTOVER` is on.
