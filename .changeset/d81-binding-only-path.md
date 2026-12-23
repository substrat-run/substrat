---
"@substrat-run/control-plane-api": minor
"@substrat-run/contracts": patch
"@substrat-run/control-plane": patch
---

D-81: a serve always refuses a version whose connector binds a secret to no host; the `unboundCredentialServe` option is removed. The control plane enforces every platform connector's credential binding unless `CREDENTIAL_BINDING_OBSERVE` names the provider, which replaces `CREDENTIAL_BINDING_ENFORCE`; leaving the setting out enforces every provider.
