---
"@substrat-run/contracts": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
"@substrat-run/console": patch
---

The staff cost view prices the Workers for Platforms script fee on the count Cloudflare reports, less the plan's 1,000, not on the platform's catalog, which still counts scripts deleted straight at Cloudflare. Stored days follow at once, since they are priced when read; a day without Cloudflare's count shows no fee. The console's cost chart gains "Not billed", per tenant and beside Cost and Billed. No price changes.
