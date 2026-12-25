---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A retention for store scripts, switched off (D-100): with `STORE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a (driver, app) store script once its app has nothing left (`storeScriptDeleteRefusal`): never while production or an earlier major serves the app, any scope of it is not reaped, a named environment exists, a backup of a scope the directory names can still be restored, or its backups cannot be read, and only once nothing has held it for 30 days. The window is a directory record (`store_script_quiet`, `HostAdmin.noteStoreScriptQuiet` / `clearStoreScriptQuiet` / `storeScriptQuiet`) that every push and serve clears under the driver's shared hold, and every provision, import, fork, restore, preview delete and reap of a scope of the app clears under the app's shared hold (`withStoreAppHold`, `storeAppHoldKey`; `clearStoreScriptQuiet` takes `{ vertical }` too), so a scope that comes and goes between two passes restarts the window; the delete runs under the driver's and the app's exclusive holds and is audited as `deleteStoreScript` (`HostAdmin.recordStoreScriptDeleted`). `report` only reads and logs what holds each script.
