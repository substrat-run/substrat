---
'@substrat-run/control-plane-api': patch
---

A connection bound to several apps starts each sweep pass at the next one, so one with a long catch-up no longer keeps the others from being fetched at all.
