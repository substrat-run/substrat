---
'@substrat-run/adapter-cloudflare': patch
---

Directory cut-over (off by default): a refused scope provision releases the scope id's route that an earlier failed attempt left behind, and the cut-over timer pass drains tenants marked behind before older ones.
