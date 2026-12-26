---
'@substrat-run/kernel': patch
---

The wire-nonce carry looks the pre-ledger table up by name (`pragma_table_info`) instead of searching `sqlite_master`, which read the whole schema at every start of a scope.
