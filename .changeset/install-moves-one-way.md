---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

An install is moved between scripts by one move at a time, and for now one way: a second move while one is open, and a move back onto a script the install ran on, are refused with nothing changed. Previews and forks are not held to it. `recordScopeScriptCopy` takes `unlessMoving` and answers `movingUntil`.
