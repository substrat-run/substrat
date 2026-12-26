---
'@substrat-run/control-plane-client': patch
'@substrat-run/cli': patch
---

A promote that took no safety copy of an install, because the install's script serves a copy marked as carried away, now says so: `PromoteResult` carries `safetyCopiesSkipped`, and `substrat promote` prints one line per such install, saying it was not copied, why, and that the migration runs on it without a copy.
