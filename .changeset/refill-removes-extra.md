---
'@substrat-run/adapter-cloudflare': minor
---

Behind `DIRECTORY_REFILL_REMOVE` (off by default), the directory split's refill removes from a tenant's directory object a copy the directory no longer holds: a page names the key ranges it read whole, and the object deletes the other keys there at the page's version, at most 100 a page, never in a family the tenant writes first and never in the shared registry. The mirror status counts them (`removed`, a new column in the dual-write's state) and the comparison shows extra keys by table.
