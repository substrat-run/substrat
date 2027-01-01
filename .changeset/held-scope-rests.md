---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

Making a suspended tenant active again now runs the host's `afterScopeReturns` for each of its active scopes, so requests that waited run at once. A scope that is suspended or archived stops asking the platform for them every fifteen minutes.
