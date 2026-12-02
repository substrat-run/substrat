---
'@substrat-run/contracts': minor
'@substrat-run/dashboard': patch
---

`signInSetupOf` takes an optional `issuerRefusal` rule, so an issuer the running app refuses reads as sign-in not configured; the dashboard passes the app's own rule and no longer calls an app's sign-in builtin when its settings did not load.
