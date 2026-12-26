---
'@substrat-run/control-plane-api': patch
---

A prune of a directory data set is refused unless the lake's retention is declared (`DIRECTORY_LAKE_RETENTION_DAYS`: `none`, or days at least the window plus 30), because a pruned row then lives only in the lake.
