---
'@substrat-run/oidc-rp': minor
'@substrat-run/vertical-auth': minor
---

Signing in again within ten minutes of signing out asks the issuer which account to use (`prompt=select_account`), instead of letting a session further up sign the same person straight back in. Logout sets a `sb_signed_out` cookie the page can read.
