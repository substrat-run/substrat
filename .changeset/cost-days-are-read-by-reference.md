---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contracts': patch
---

The directory copy reads the cost days (`_substrat_cost_days`) by reference where `DIRECTORY_BACKUP_BY_REFERENCE` is on, instead of writing a second copy of each row inside the directory. A copy still reading them when a day's rows are replaced is refused, and a new one is taken. The staff readout gives the number of rows that left the log tables as a least number.
