---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An app's deployment now holds the platform's other scope doors to the tenant they were made for, as it does the revokes: a connection's grant (`/internal/connector-grant`) and revoke (`/internal/connector-revoke`), the schedule kill switch (`/internal/system-switch`) and the capability read (`/internal/capabilities`). A call naming a scope the deployment does not hold for that tenant, or one with no tenant on record yet, is refused with a 409 before anything is written or read. The tenant rides an optional body field (a query parameter on the read), so an app built before it drops it and answers as before, and a control plane built before it is answered as before.
