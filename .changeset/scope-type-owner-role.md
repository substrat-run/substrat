---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/model-view': minor
---

A scope type may name the role its owner is seated in (`ownerRole` on a scope type declaration, one of the type's own roles). Provisioning and the owner hand-over seat that role on a scope of the type, and `ownerRoleKey` stays the role for a type that names none. The registry carries it only when declared, so no permission digest moves; the permission diff, `PERMISSIONS.md` and the bump classifier show a change to it.
