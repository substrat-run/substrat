---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': patch
---

A connection whose provider holds no scope bindings (mail, e-signing) reads its bindings as an empty list instead of a 501, and a binding write to one is refused as a `conflict` with reason `no_scope_bindings` (`NO_SCOPE_BINDINGS_REASON`). `substrat connection bind` and `bindings` say so in words.
