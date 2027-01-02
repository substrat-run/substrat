---
'@substrat-run/cli': patch
---

`substrat push` of an app on the platform's host, to a platform that does not ship the broker's facet for it, no longer says to remove `substrat.entry.broker`, which such an app has to declare.
