---
'@substrat-run/adapter-cloudflare': patch
---

A scope rolled back out of a facet, or carried away from one, closes the live-read sockets the supervisor held, so their clients reconnect where the scope is served instead of waiting on an object that will push nothing again.
