---
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

#4137: seating a role at a scope whose type does not declare it is refused with `reason: role_not_on_scope_type` (`ROLE_NOT_ON_SCOPE_TYPE`, `roleNotOnScopeType` in the kernel), on both hosts. A `provision-reconcile` intent the app's deployment refuses for that reason now ends on its first attempt, with a sentence naming the version, the role and the scope type, instead of retrying a hundred times. A reconcile run from the tenant's alarm stops for the same reason instead of backing off. Any other refusal still retries. The failed intent records `{ outcome: 'cannot-reconcile', versionId, reason }`, so the scope does not ask again on that version; the next promote asks afresh.
