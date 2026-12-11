---
'@substrat-run/adapter-cloudflare': patch
---

The delivery broker (as an object and as a facet), its relay and the lake writer reach a scope through the record of the class that serves it, in an app that runs both scope classes. A scope moved into a facet was read at its tombstone, which refuses the broker's reads (a message would be retried until it was a dead letter) and gives the lake writer no events. Nothing changes where only one class is bound.
