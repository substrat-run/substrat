---
'@substrat-run/control-plane-api': patch
---

A scope reap takes its copy unless the body sends `backup: false`; on a plane with no backup store it is refused with `501`. An archive refused for its copy says it was not archived.
