---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Allow a tenant-alarm copy cleanup probe for one explicit `tenantId:scopeId` pair. Both expired claims and eligible retries stay in that scope. The reserve pass continues to cover all scopes and can finish the selected copy after rollback.
