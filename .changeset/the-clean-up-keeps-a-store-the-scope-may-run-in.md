---
'@substrat-run/control-plane-api': patch
---

The clean-up of a move that did not finish never wipes a script the scope resolves to, by its pin, its version or its app's slug.
