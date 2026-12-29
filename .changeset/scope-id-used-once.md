---
'@substrat-run/control-plane-api': patch
---

A scope id is used once, and a create under an id that already has a scope goes on only for that same scope. Any other, and an id whose removed scope's copies are still held, is answered 409 (`scope_id_used`).
