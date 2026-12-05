---
'@substrat-run/adapter-cloudflare': patch
---

A scope supervisor forwards only the scope class's written RPC surface (`SCOPE_RPC_METHODS`) and the methods a facet bundle adds. It no longer forwards the class's private helpers, which a surface read off the prototype included. The facet's own door checks the same list. `defineScopeSupervisorDO` refuses a custom `forward` that names a member of the scope class.
