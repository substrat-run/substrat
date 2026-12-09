---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/contracts": patch
---

A call from another app reaches the app's home scope when the tenant runs several installs of it, where it was refused as ambiguous (K-64, #3625); a child scope is never the instance a call or a binding reaches. The people binding and event edges keep needing exactly one install.
