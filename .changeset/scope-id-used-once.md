---
'@substrat-run/control-plane-api': patch
---

A scope id is used once: a create under the id of another scope, or of a removed one whose copies are still held, is answered 409 (`scope_id_used`). A retried create is answered as before.
