---
'@substrat-run/vertical-auth': patch
---

An install whose sign-in is still the app's default `oidc` with no issuer answers 503 (no sign-in configured) instead of 500; an `oidc` chosen for the instance with no issuer still answers 500.
