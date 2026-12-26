---
'@substrat-run/control-plane-api': minor
---

An archive may ask for the app's copy first (`{ backup: true }`): it is taken and checked while the app serves, and a copy that cannot be taken refuses the archive with the app as it was.
