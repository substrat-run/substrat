---
'@substrat-run/adapter-cloudflare': patch
---

Directory cut-over (off by default): a cut-over tenant's removed scope takes its lifecycle receipts, asks, failures and failed object-id reads out of the tenant's own directory object too, so the comparison no longer finds them there as extra rows.
