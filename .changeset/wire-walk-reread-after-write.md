---
'@substrat-run/control-plane-api': patch
---

The wire walk reads a script's settings again after 1, 2 and 4 s when the read right after its write still shows the old values, so a write that landed is no longer held as a verify failure.
