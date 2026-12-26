---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

A version without the supervisor class (`SupervisedScopeDO`) is refused, with 409 and its reason, at every door that changes what serves a scope while scopes of the app live in facets, are moving into one or rolling back out of one, or cannot be read; the dashboard's promote and rollback say so.
