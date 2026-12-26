---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that read one scope (`tables`, `tables/:table`, `query`, `history`, `migrations`, `database-size`, `read-subject`, `bookmarks`, `effects`, `dead-letters`, `undrained-events`, `invocation`, `cause`, `facets`, `lifecycle-flow`, `operation-series`) are held by the supervisor like the other transfer routes: with the signed relay on, each reaches the scope only with the control plane's signed call, for the arguments it was signed for.
