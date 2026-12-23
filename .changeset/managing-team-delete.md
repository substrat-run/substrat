---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

A team that manages other tenants can no longer be deleted or reaped while any of them is not deleted; the refusal names them. No tenant can be created or un-deleted under a deleted manager.
