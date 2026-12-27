---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
---

A page behind a scope that keeps failing settles: after three failed signal passes or calls in a row, the scope closes its signal sockets with `poll`, so an open page no longer keeps the object awake on the pass timer.
