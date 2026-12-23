---
'@substrat-run/kernel': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/connector-scrive': patch
'@substrat-run/control-plane': patch
---

A connector sweep no longer reads a provider for an app that is archived or otherwise not active; it starts again by itself once the app is active.
