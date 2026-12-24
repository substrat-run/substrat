---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A retention for store scripts, switched off (D-99): with `STORE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a (driver, app) store script once its app has nothing left (`storeScriptDeleteRefusal`): never while production or an earlier major serves the app, any scope of it is not reaped, a named environment exists, a backup of its scopes can still be restored, or its backups cannot be read, and only once nothing has held it for 30 days. The window is a directory record (`store_script_quiet`, `HostAdmin.noteStoreScriptQuiet` / `clearStoreScriptQuiet` / `storeScriptQuiet`) that every push and serve clears under the driver's shared hold; the delete runs under its exclusive hold and is audited as `deleteStoreScript` (`HostAdmin.recordStoreScriptDeleted`). `report` only reads and logs what holds each script.
