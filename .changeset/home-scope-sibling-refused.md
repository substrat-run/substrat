---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A sibling beside the home scope of an app that declares scope types is refused (K-64, #2993). `ProvisionScopeInput.sibling` marks a scope another scope of the app asked for beside itself (`provision-sibling`, `POST /tenants/:tenantId/scopes`). For an app with declared types, by the host's own declaration or, on a module-less coordinator, its deployed version's, such a sibling is a second home scope, and both hosts refuse it in the directory write's own unit as they refuse a second install: `conflict` with reason `sibling_of_home` (`SIBLING_OF_HOME_REASON`). A new scope there is a child of the home scope (`provision-child`). The drain settles the refusal `failed` at once, and the scopes route answers it as a 409. An app that declares no types provisions its siblings as before.
