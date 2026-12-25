---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
---

An app-defined connector may declare `oauth`: the platform runs its consent round (PKCE, one exact redirect address on the control plane, the connect state naming the person and the scope) and renews its token before injecting it, one renewal per connection at a time. Behind `APP_CONNECTOR_OAUTH`, set in no environment (#4806).
