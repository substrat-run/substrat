---
'@substrat-run/vertical-auth': minor
---

The identity directory refuses a login for a person erased in the scope, whatever writes the row. It adds one trigger, `identity_person_erased`, to the directory's store.
