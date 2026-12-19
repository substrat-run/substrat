---
'@substrat-run/control-plane-api': patch
'@substrat-run/cli': patch
'@substrat-run/contracts': patch
'@substrat-run/console': patch
---

Migration state that nothing records is no longer reported as success. `GET /fleet/migrations` answers `501` on a control plane that runs no app modules, so `StaffClient.migrationProgress()` now throws a `501` against the hosted control plane. `substrat scope status` says a hosted app's schema is unknown, and the console drops its Migrations tab and the `Schema 0` row.
