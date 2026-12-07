---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A vertical-defined connector's secret field may declare `injectAs` (a bearer token, or the value alone in one named header): how the platform would inject it into an app's request that names it by reference (Track D). `injectionSchemeOf` reads it; a push refuses `injectAs` on a field that is not secret. The credential resolver now answers the scheme a field declares and refuses a field that declares none.
