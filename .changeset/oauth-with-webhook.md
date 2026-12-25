---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

An app-defined connector may declare both `oauth` and `webhook` (#5269): its signing secret is the one required field besides the access token. The consent round keeps the signing secret when it renews a connection, a typed secret keeps the round's token, and neither write takes the other half from its own input. Behind the existing switches, which are off.
