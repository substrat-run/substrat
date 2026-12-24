---
"@substrat-run/control-plane-api": minor
"@substrat-run/contracts": minor
"@substrat-run/control-plane": patch
---

With the control plane's `STORE_LOADED_ISOLATES` on, a store driver's release is also canaried under the supervised store entry, in `scopeStoreLoadedCanaryScriptName(driver)` beside today's canary, before any app's script moves; the fleet rebuild and a guarded revoke keep it too (D-70, part 3). Off, nothing reads or writes that script.
