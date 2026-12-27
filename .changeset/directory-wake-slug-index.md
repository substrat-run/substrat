---
'@substrat-run/adapter-cloudflare': patch
---

The directory builds its slug index only when the one it holds is not the partial one, so a wake writes no row for it.
