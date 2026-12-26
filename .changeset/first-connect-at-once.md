---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

Two first connects for one account at once (#5269): the second is answered with a 503 to try again, instead of an unexplained error, and the first one's credential is kept whole. Tried again, it renews that connection and keeps both halves.
