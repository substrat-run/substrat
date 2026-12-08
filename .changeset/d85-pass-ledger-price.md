---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

D-85: a container pass is priced at Cloudflare's list price for what its instance holds, times the markup in force (100 % by default, 0 % for a preview); `containerPassCostOf` and `containerPassPriceOf` replace the placeholder `CONTAINER_PASS_RATES`. A subject erasure that ends a pass's run now closes and announces its record (`job.pass-ended`, `lost`), and a scope copy closes the records it carried without announcing them. Behind settings that are off, the control plane serves a tenant's priced passes from the lake (`GET /tenants/:tenantId/container-passes`) and a preview create restores a reaped pass-box application (#4107).
