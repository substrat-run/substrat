---
'@substrat-run/adapter-cloudflare': patch
---

A scope facet whose signal calls keep throwing closes its signal sockets with `poll` after three failures in a row, so an open page no longer keeps the object awake on the pass timer.
