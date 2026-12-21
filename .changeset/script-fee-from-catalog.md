---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/console": patch
---

The Workers for Platforms script fee is counted from the platform's own catalog, not from Cloudflare's list: each day's live archive, serving, environment and unfinished-copy scripts are attributed per tenant and app (`wfp_catalog_script_days`, `CloudflareUsageDay.catalogScripts`, `readCatalogScripts`), the staff platform-costs reading gains `scripts` (catalog and Cloudflare counts per day, the fee beyond the plan's 1,000), and the cost rollup runs without a Cloudflare token. Once a day the namespace's list (`listDispatchScripts`) is compared with the catalog, and a difference over 50 scripts or 5 % is filed as a `cost.script-drift` row the staff failure digest mails. Cloudflare's own list (`wfp_script_days`) is kept as the reconciliation and no longer priced.
