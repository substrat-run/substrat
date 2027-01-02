---
'@substrat-run/control-plane-api': minor
---

Provisioning an install again, by the install route or by a platform request for a site or a tenant, is refused (409) before anything is recorded while an earlier major's script holds its rows, and is a 503 while a script cannot say. Where one earlier major's script has all the rows of an install with no script on record, the refusal names the version that script serves, and a bind to it puts the install on record there, with its rows. `ProvisionSiblingDeps` and `ManagedTenantDeps` take `askEarlierMajors`, which is required: null asks nothing.
