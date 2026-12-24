---
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A connection's grant can name one entity of the scope instead of the whole scope (#4857): the connection holds the key on that entity and what lies beneath it, by the walk a person's narrowed grant takes, and is refused everywhere else in the scope. A scope chooses the entity when it binds its own connection. A grant without an entity means what it did. A deployment built before this refuses a narrowed grant rather than seating it scope-wide.
