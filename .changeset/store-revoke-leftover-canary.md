---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

A guarded store driver revoke reads the supervised canary script (`scopeStoreLoadedCanaryScriptName(driver)`) whatever the control plane's `STORE_LOADED_ISOLATES` says, and refuses with a 409 while one left behind after the switch was turned off still runs the release being revoked (D-70).
