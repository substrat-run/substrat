---
"@substrat-run/adapter-cloudflare": patch
---

A snapshot taken inside a deployment (`snapshotScopeLocal`, behind a vertical's `/internal/snapshot`, the copy a promote takes before it moves a scope's schema) is now paged with the #2450 copy verbs: the source serves a page at a time, the fork stages each one and loads the stage in one transaction. A scope too large for one object's memory no longer fails the promote. Writes the source takes while it is read are caught up as a carry's are, and a copy that cannot come true after three attempts is refused with nothing loaded.
