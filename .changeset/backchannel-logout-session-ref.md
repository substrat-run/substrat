---
'@substrat-run/oidc-rp': minor
---

`verifySessionEnvelope` says when a session was minted, and `peekSessionRef` reads which session a cookie claims to be. `verifyLogoutToken` refuses a token with no `jti`, a `typ` that is not a string, or an `iat` that is not a date.
