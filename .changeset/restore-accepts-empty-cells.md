---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane-client": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/cli": patch
---

A restore of a backup with cells that hold no value names each table and column. Platform staff can load it with `substrat scope restore --accept-empty-cells <reason>` (`acceptEmptyCells` in `RestoreBody`): those cells become `NULL`, and the admin log records the reason and the columns. A column that must hold a value refuses the backup. In a scope store such a cell always refuses the backup.
