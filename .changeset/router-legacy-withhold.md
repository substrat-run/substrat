---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/router": patch
---

K-58 step 7: the router's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) sends an app it names every route and call on the envelope alone, with neither shared legacy value, and refuses one it cannot sign. Contracts exports the rollout setting's one reading (`wireRolloutOf`, `wireLegacyWithheldFor`), which control-plane-api's `wireKeysRolloutOf` now is.
