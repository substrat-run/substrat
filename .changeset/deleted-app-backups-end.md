---
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
'@substrat-run/console': patch
---

The backups of a deleted app are deleted 30 days after the delete, and the delete dialog says so. `ScopeBackupStore` gains `endAll`, which a custom store must implement.
