---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that read one scope (`tables`, `tables/:table`, `query`, `history`, `migrations`, `database-size`, `bookmarks`, `effects`, `dead-letters`, `undrained-events`, `invocation`, `cause`, `facets`, `lifecycle-flow`, `operation-series`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.

A held read keeps no replay record at the supervisor: it changes nothing, so a call that is only a read is not spent once, as the wire gate already treats a safe method.
