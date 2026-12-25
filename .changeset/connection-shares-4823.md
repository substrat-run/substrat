---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

A tenant's connection can be shared with named scopes of its app (#4823, D-99): `PUT /tenants/:tenantId/connections/:id/shares/:scopeId` (only by the person who connected it), `DELETE` to take a scope off, `GET …/shares` to read the list, and `shareConnectionScope`, `unshareConnectionScope` and `listConnectionShares` on the client. A scope on the list binds the connection through its own on-request landing with its own options, as it binds a connection of its own, and the bindings read with `connections: true` answers it under `shared`, label and status only. A scope off the list is answered as if the connection did not exist. Taking a scope off ends its use at once: its landing key and binding are taken back there, and what it landed stays. Each change is a `shareConnectionScope` audit row (`HostAdmin.recordConnectionShareChange`). Nothing is shared by default, and an every-install landing is unchanged.
