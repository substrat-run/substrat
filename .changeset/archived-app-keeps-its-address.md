---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

An archived app keeps its platform address: only its own team can bind the name again. `unbindHostname` now answers `removed`, `kept` or `absent`, and `listHostnames` leaves kept names out unless asked with `held`.
