---
'@substrat-run/router': patch
---

The router can sign `substrat-wire/2` behind `WIRE_SIGN_VERSION` (off by default, exactly `2` to opt in). Peer calls and broker relays then name the calling app, scope and actor from the dispatch. A call that cannot be signed as version 2 is refused, never sent as version 1.
