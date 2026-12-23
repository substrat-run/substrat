---
"@substrat-run/connector-planima": minor
"@substrat-run/control-plane": patch
---

A maintenance plan too large to read in one pass (some 200 facilities or more) now syncs: a pass stops before the platform's ten-minute limit, stores how far it came, and the next one goes on from there. Pages still land as one sync, with `final` on the last. A plan that is already synced lands once more after the upgrade.
