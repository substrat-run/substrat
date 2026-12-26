---
'@substrat-run/adapter-cloudflare': minor
---

Behind `DIRECTORY_REFILL_REMOVE` (off by default), the directory split's refill removes from a tenant's directory object a copy the directory no longer holds: a page names the key ranges it read whole, and the object deletes the other keys there at the page's version, at most 100 a page, never in a family the tenant writes first and never in the shared registry. Each tenant object counts what it removed, per table, in the same transaction (a new table, `directory_mirror_removed`), its mirror status shows that count, and the comparison carries it per owner (`removedByTable`) beside the extra keys by table (`extraByTable`). A removal the object could not write parks, and is retried only after a batch from a directory with the switch on; with it off, the parked removal is dropped and the copy stays.
