---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An app that keeps no nonces, such as an auth server, is no longer read as keeping them and stays in dual. The up-call path table moves to `@substrat-run/contracts/wire-up-calls`, so a bundle no longer reads as asking for drains it never asks for.
