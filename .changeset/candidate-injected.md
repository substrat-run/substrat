---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

A connector field that declares `injectAs` is never handed to the app's code, in any call, a typed credential's trial included. A field without it still is, and the install review says that the app sees it. `injectsConnectionCalls` is accepted and has no effect. `callConnectionFor` no longer takes the role, and `connectCredentialDrainHandler` takes the host and the actor, so a credential that was stored is never reported to the app as refused.
