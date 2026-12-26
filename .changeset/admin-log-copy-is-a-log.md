---
'@substrat-run/adapter-cloudflare': patch
---

The directory copy reads the admin log as a log table, not an append-only one: the K-70 prune can remove its rows, and a copy a prune overlapped was refused. A test holds every table a prune can name to the same.
