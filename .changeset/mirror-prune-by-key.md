---
'@substrat-run/adapter-cloudflare': patch
---

A directory object's tombstone prune deletes by key, so an apply no longer reads the whole version table on Cloudflare.
