---
'@substrat-run/contract-tests': patch
---

The process suite's lapsed-hold and missed-deadline tests move the clock past the hold instead of waiting for it, so a slow machine no longer fails them.
