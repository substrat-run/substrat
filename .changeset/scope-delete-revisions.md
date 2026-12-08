---
'@substrat-run/adapter-cloudflare': patch
---

Directory split (off by default): a removed scope forgets its lifecycle revision, so the comparison no longer finds it in the tenant's own directory object as an extra row.
