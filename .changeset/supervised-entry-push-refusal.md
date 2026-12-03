---
'@substrat-run/cli': patch
---

`substrat push`, `substrat preview create` and the platform build refuse an entry that declares `substrat.entry.scopes: "supervised"`, since the platform does not ship its facet yet and every scope call would fail.
