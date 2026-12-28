---
'@substrat-run/control-plane-api': minor
---

The wire readiness report, asked with `bindings: true`, reads each of the page's scripts' settings (one call per script) and says whether signals for reads are bound on it (`readSignalsBound`, by the binding's name, never its value), with a count per page (`readSignals`).
