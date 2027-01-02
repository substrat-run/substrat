---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

Calls down go on the wire envelope alone (K-58 step 7): `VerticalClient`'s `platformSecret` is optional, `platformSignedFetch` has no `withhold` setting, and contracts' `wireLegacyWithheldFor`, `WIRE_UNSIGNED_ROUTES` and `wireUnsignedRouteOf` are gone.
