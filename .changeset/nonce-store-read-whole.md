---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An app that keeps no nonces, such as an auth server, is no longer read as keeping them and stays in dual. The up-call path table moves to `@substrat-run/contracts/wire-up-calls`, so a bundle built on this release reads as making only the up-calls it can make, not every one.
