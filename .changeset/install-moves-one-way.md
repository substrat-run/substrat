---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

An install is moved between scripts by one move at a time: a second move while one is open is refused with nothing changed. That one rule is for installs: previews and forks are not held to it. `recordScopeScriptCopy` takes `unlessMoving` and answers `movingUntil`.
