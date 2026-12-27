---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
---

A load in pieces can keep each row's staged rowid (`keepRowids`) and take rounds of a capture's later changes before its last step (`applyLoadedChanges`), applied exactly by rowid and unique key and kept in a chain; `dumpRowsInsert` takes a `rowid` option.
