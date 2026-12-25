---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An upload's part links answer an expiry from the same whole second they are signed at, so the platform's own check no longer refuses them on a clock with milliseconds.
