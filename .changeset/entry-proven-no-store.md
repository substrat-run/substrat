---
'@substrat-run/control-plane-api': patch
---

In `dual`, a platform call whose envelope verified and that only lacks a nonce store reaches the app as a proven call, with the app's own credential value, instead of as it came. An app holding values of its own and no registered scope host is no longer refused its provision, configure and lifecycle calls.
