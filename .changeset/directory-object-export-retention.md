---
"@substrat-run/adapter-cloudflare": minor
---

A directory object's export leaves out the dual-write's bookkeeping, and the object deletes its own export 35 days after a newer one replaced it, also when nothing is written any more, always keeping the newest.
