---
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

#4137: seating a role at a scope whose type does not declare it is refused with `reason: role_not_on_scope_type` (`ROLE_NOT_ON_SCOPE_TYPE`, `roleNotOnScopeType` in the kernel), on both hosts. `/internal/reconcile` answers name the version the deployment runs (`x-substrat-running-version`, from `SUBSTRAT_VERSION_ID`). A `provision-reconcile` intent refused for that reason by a deployment stating it runs the due version now ends on its first attempt instead of retrying a hundred times; its error quotes the app's refusal as one capped line. A refusal from a deployment on another version, or one that names none, is retried as before. A reconcile run from the tenant's alarm stops for the same reason instead of backing off. Any other refusal still retries. The failed intent records `{ outcome: 'cannot-reconcile', versionId, reason }`, so the scope does not ask again on that version; the next promote asks afresh.
