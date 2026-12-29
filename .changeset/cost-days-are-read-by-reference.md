---
'@substrat-run/adapter-cloudflare': patch
---

The directory copy reads the cost days (`_substrat_cost_days`) by reference where `DIRECTORY_BACKUP_BY_REFERENCE` is on, instead of writing a second copy of each row inside the directory. The stored copy is the same.
