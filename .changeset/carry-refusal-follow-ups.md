---
'@substrat-run/control-plane-client': patch
'@substrat-run/cli': patch
---

A promote that did not move an install onto the new version, because the install's script serves a copy marked as carried away, now finishes and says so: `PromoteResult` carries `installsNotMoved`, and `substrat promote` prints one line per such install. The version is live and the other installs moved.
