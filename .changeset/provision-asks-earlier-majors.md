---
'@substrat-run/control-plane-api': minor
---

Provisioning an install again, by the install route or by a platform request for a site or a tenant, is refused (409) before anything is recorded while an earlier major's script holds its rows, and is a 503 while a script cannot say. Where one earlier major's script has all the rows of an install with no script on record, the refusal names the version that script serves, and a bind to it puts the install on record there, with its rows. That bind is refused where it would part an install from its parent or child scopes, and for an install in use where people sign in by records that only the newest major's script holds. `ProvisionSiblingDeps` and `ManagedTenantDeps` take `askEarlierMajors`, which is required: null asks nothing.
