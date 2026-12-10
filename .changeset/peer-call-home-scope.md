---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/contracts": minor
---

A call from another app reaches the app's home scope when the tenant runs several installs of it, where it was refused as ambiguous (K-64, #3625); a child scope is never the instance a call or a binding reaches. A resolution that chose the home scope says how many installs it chose among (`among`). The people binding, event edges and their replay lever keep needing exactly one install.
