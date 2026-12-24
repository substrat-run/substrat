---
'@substrat-run/cli': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

`substrat.entry.platformHost`: `substrat push` ships the platform's own host the app pins as its main module, with the app's declarations as data and no script of its own, to a plane that lists `platform-host`; the uploader takes it behind its own switch, off by default (RFC §6.4).
