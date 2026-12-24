---
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A connection's grant can name one entity of the scope instead of the whole scope (#4857): the connection holds the key on that entity and what lies beneath it, by the walk a person's narrowed grant takes, and is refused everywhere else in the scope. The entity's existence is not checked. A grant without an entity means what it did. The directory records a narrowed grant in a table of its own, which older code never reads, so a rollback cannot deliver it as a scope-wide grant, and a reconcile takes off a narrowed key no record holds any more. A scope binds its own connection on one entity through a route of its own, `/internal/connections/bind-entity` (`bindConnectionOnEntity`), which an older platform answers 404 with nothing granted; the scope-wide bind refuses an entity rather than dropping it. The checks before a bind, a sweep or a write-back no longer count a key on one entity as held on the scope.
